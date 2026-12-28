import { localMatchPlan, type LocalMatchPlan } from './deviceMatchPlan.ts';
import { completedSpeakerOutcome } from './transcriptCompletion.ts';
import { formatServiceSpeakers } from './speakerTranscript.ts';
import { diagnosticFromObservation, type HandoffDiagnostic } from './handoffDiagnostic.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
export type ProProfile = { key: string; accountScope: string };
export type ProOperation = {
  id: string;
  identifySpeakers: boolean;
  lane: "pro";
  workerURL: string;
  accountScope: string;
  sourceBytes: number;
  // Absent on v67. Account ownership alone cannot grant a new transfer.
  uploadKeyDigest?: string;
};
export type SpeakerResult = {
  requested: boolean;
  status: string;
  transcript?: string;
  localMatch?: LocalMatchPlan;
};
export type TranscriptionResult = {
  state: string;
  outcomeReadOnly?: true;
  uploadBlocked?: true;
  handoffUnconfirmed?: true;
  localHandoffDiagnostic?: HandoffDiagnostic;
  transcript?: string;
  speakerLabeling?: SpeakerResult;
};
type Session = {
  state: string;
  operation: string;
  scope: string;
  sessionId: string;
  routerBaseUrl: string;
  uploadCapability: string;
  controlCapability: string;
  uploadExpiresAt: number;
  controlExpiresAt: number;
  maxBytes: number;
  allowedContentTypes?: string[];
  diarization?: { enabled: boolean };
  speakerResultContract?: string;
  uploadKeyDigest?: string;
};
type Store = {
  speakerTurn?(digest: string, acquire: boolean): Promise<boolean>;
  confirmSpeakerState?(keys: string[], purpose?: "verify" | "rotation" | "publish"): Promise<boolean>;
  forgetSpeakerState?(pointer: string, receipt?: string): Promise<void>;
  speakerAttempt?(digest: string, action: 'begin' | 'check' | 'claim' | 'decide' | 'deciding' | 'continue' |
    'compatible-speaker' | 'compatible-authorization' |
    'deny-speaker' | 'deny-authorization' | 'denied-speaker' | 'denied-authorization'): Promise<boolean>;
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
};
type Upload = (
  url: string,
  file: Blob,
  headers: Record<string, string>,
  signal?: AbortSignal,
) => Promise<void>;
type Http = (url: string, init?: RequestInit) => Promise<Response>;
export class ProServiceError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}
export class SpeakerReservationDenied extends ProServiceError {
  constructor() {
    super("Speaker identification is unavailable. Try again when the service is ready.", "speaker_unavailable");
  }
}
export function deniedSpeakerSetup(fresh: ProOperation | undefined, transferStarted: boolean, error: unknown) {
  if (fresh?.identifySpeakers && !transferStarted && error instanceof SpeakerReservationDenied)
    return { ...fresh, speakerDeniedBeforeUpload: true as const };
}
export class MissingSpeakerSession extends ProServiceError {
  constructor(staleControl = false) {
    super(staleControl
      ? "This session’s status permission was declined. Resume setup to reconnect without sending audio."
      : "There’s no saved session for this request. The upload status is unknown.",
      staleControl ? "recovery_authorization" : "recovery_unavailable");
  }
}
export const PRO_SOURCE_LIMIT = 512 * 1024 * 1024;

function unavailable() {
  return new ProServiceError("Check the original request again. No audio was sent again.", "recovery_unavailable");
}

export function keyDigest(key: string) {
  return bytesToHex(sha256(new TextEncoder().encode(key)));
}

function proSessionKey(recording: string, operationId: string) {
  return "pro.session." + recording + "." + operationId;
}

function speakerSendKey(recording: string, operationId: string) {
  return "pro.speaker-send." + recording + "." + operationId;
}

export function proNoSpeechKey(recording: string, operationId: string, stage: 'pending' | 'cleaned') {
  return proSessionKey(recording, operationId) + '.no-speech-' + stage;
}

export async function forgetProNoSpeech(store: Pick<Store, "deleteItemAsync">, recording: string, operationId: string) {
  await store.deleteItemAsync(proNoSpeechKey(recording, operationId, 'pending'));
  await store.deleteItemAsync(proNoSpeechKey(recording, operationId, 'cleaned'));
}

export async function forgetLocalProSession(store: Pick<Store, "deleteItemAsync">, recording: string, operationId: string) {
  const key = proSessionKey(recording, operationId);
  await forgetProNoSpeech(store, recording, operationId);
  await store.deleteItemAsync(key + ".confirmed-stop");
  await store.deleteItemAsync(key + ".confirmed-cleanup");
  await store.deleteItemAsync(key + ".voice-source");
  await store.deleteItemAsync(speakerSendKey(recording, operationId));
  await store.deleteItemAsync(key);
}

export class ProClient {
  private static readonly speakerTransfers = new Set<string>();
  private static readonly speakerCleanups = new Set<string>();
  private readonly prepared = new WeakSet<ProOperation>();
  private readonly profileKey: string;
  private readonly recoveries = new Map<string, Promise<Session>>();
  private readonly rejectedControls = new Map<string, string>();

  constructor(
    readonly workerURL: string,
    private readonly routerURL: string,
    private readonly http: Http,
    private readonly store: Store,
    private readonly uploadFile: Upload,
    private readonly deviceVoice = false,
    private readonly androidStaging = false,
  ) {
    for (const url of [workerURL, routerURL]) {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" || parsed.origin !== url)
        throw new Error("Invalid Pro service configuration.");
    }
    this.profileKey =
      "recorder.pro." + new URL(workerURL).hostname.replace(/[^\w.-]/g, "_");
  }

  private async request(url: string, init: RequestInit = {}, initialSpeakerSetup = false) {
    const timeout = AbortSignal.timeout(30_000);
    const signal = init.signal
      ? AbortSignal.any([init.signal, timeout])
      : timeout;
    signal.throwIfAborted();
    const response = await this.http(url, {
      ...init,
      signal,
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) {
      if (url.endsWith("/speakers") && (response.status === 409 || response.status === 404)) {
        const detail = await response.json().catch(() => ({}));
        if ((response.status === 409 && detail?.error === "speaker_result_unavailable") ||
            (response.status === 404 && detail?.error === "session_not_found")) {
          throw new ProServiceError("The service speaker result is unavailable.", "speaker_result_unavailable");
        }
      }
      if (response.status === 401 || response.status === 403)
        throw new ProServiceError(
          "Pro authorization is unavailable or expired. Check your API key.",
          this.androidStaging && initialSpeakerSetup ? "first_reservation_denied" : "authorization",
        );
      if (response.status === 413)
        throw new Error("This recording exceeds the supported file size.");
      if (response.status === 422) {
        const value = await response.json().catch(() => ({}));
        if (this.androidStaging && value?.error === "speaker_unavailable") {
          if (initialSpeakerSetup && value.success === false) throw new SpeakerReservationDenied();
          throw new ProServiceError("Speaker identification is unavailable. Check the original request again later.", "recovery_unavailable");
        }
        if (value?.error === "speaker_unavailable")
          throw new ProServiceError(
            "Speaker identification is unavailable. Turn it off and start a new transcription.",
            "speaker_unavailable",
          );
        throw new Error(
          "This recording or speaker identification is unavailable.",
        );
      }
      throw new Error(
        "Transcription could not continue. Retry to resume the same operation.",
      );
    }
    return response;
  }

  async profile(): Promise<ProProfile | undefined> {
    const saved = await this.store.getItemAsync(this.profileKey);
    if (saved === null) return undefined;
    const profile = JSON.parse(saved);
    if (this.androidStaging && (typeof profile?.key !== 'string' || !profile.key ||
        /\s/.test(profile.key) || profile.key.length > 8192 ||
        typeof profile.accountScope !== 'string' || !/^[a-f0-9]{64}$/.test(profile.accountScope)))
      throw unavailable();
    return profile;
  }

  async identity(key: string, signal?: AbortSignal): Promise<string> {
    const response = await this.request(
      this.workerURL + "/api/transcriptions/identity",
      {
        headers: { Authorization: `Bearer ${key}` },
        signal,
      },
    );
    const value = await response.json();
    if (value.success !== true || !/^[a-f0-9]{64}$/.test(value.accountScope))
      throw new Error("Pro validation returned an invalid response.");
    return value.accountScope;
  }

  async configure(key: string) {
    const normalized = key.trim();
    if (!normalized || /\s/.test(normalized) || normalized.length > 8192)
      throw new Error("Enter a valid Pro API key.");
    if (/^sk-(proj|svcacct)-/.test(normalized))
      throw new Error("Choose OpenAI to use an OpenAI API key.");
    const accountScope = await this.identity(normalized);
    await this.store.setItemAsync(
      this.profileKey,
      JSON.stringify({ key: normalized, accountScope }),
    );
  }

  async remove() {
    await this.store.deleteItemAsync(this.profileKey);
  }

  private sessionKey(recording: string, operation: ProOperation) {
    return proSessionKey(recording, operation.id);
  }

  private async reserve(
    operation: ProOperation,
    recording: string,
    signal?: AbortSignal,
    initialSetup = false,
    expected?: { key: string; session?: Session; beginDecision?: () => Promise<void> },
  ): Promise<Session> {
    if (expected && !expected.session) await this.checkpointTransfer(operation, recording);
    const profile = await this.profile();
    if (
      operation.workerURL !== this.workerURL ||
      !profile ||
      (expected && profile.key !== expected.key) ||
      (this.androidStaging && profile.accountScope !== operation.accountScope) ||
      (await this.identity(profile.key, signal).catch(error => {
        // This identity check precedes the first reserve POST. An identical
        // failure while reconnecting or rotating cannot settle the request.
        if (this.androidStaging && initialSetup && expected && !expected.session &&
            operation.identifySpeakers && error instanceof ProServiceError && error.code === "authorization")
          throw new ProServiceError(error.message, "first_reservation_denied");
        throw error;
      })) !== operation.accountScope
    )
      throw new Error(
        "Restore the Pro key for this recording’s original account and environment.",
      );
    if (expected) {
      // Rotation invalidates the previous control immediately. Never risk
      // it when even the existing receipt cannot be written to disk.
      if (expected.session) await this.checkpointTransfer(operation, recording, expected.session, "rotation");
      if (!await this.canSendOnce(operation, recording)) throw unavailable();
      await this.checkBinding(operation, recording, expected.key, signal, expected.session);
      // Identity and local validation cannot create a reservation. Cross
      // the durable uncertainty boundary only at the first POST.
      if (expected.beginDecision) await expected.beginDecision();
    }
    const response = await this.request(
      this.workerURL + "/api/transcriptions/reserve",
      {
        method: "POST",
        signal,
        headers: {
          Authorization: `Bearer ${profile.key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          idempotencyKey: operation.id,
          diarization: { enabled: operation.identifySpeakers },
        }),
      },
      initialSetup && operation.identifySpeakers,
    );
    const value = await response.json();
    if (
      !["created", "idempotent"].includes(value.decision) ||
      value.routerBaseUrl !== this.routerURL ||
      !/^tx_[A-Za-z0-9_-]+$/.test(value.sessionId) ||
      typeof value.uploadCapability !== "string" ||
      value.uploadCapability.length < 16 ||
      typeof value.controlCapability !== "string" ||
      value.controlCapability.length < 16 ||
      !Array.isArray(value.allowedContentTypes) ||
      !value.allowedContentTypes.includes("audio/mp4") ||
      !Number.isSafeInteger(value.uploadExpiresAt) ||
      !Number.isSafeInteger(value.controlExpiresAt) ||
      !Number.isSafeInteger(value.maxBytes) ||
      value.maxBytes <= 0 ||
      (operation.identifySpeakers
        ? value.diarization?.enabled !== true ||
          value.speakerResultContract !== "draft-speaker-attribution/v1"
        : value.diarization !== undefined)
    )
      throw new Error("The Pro reservation returned an invalid response.");
    const session: Session = {
      ...value,
      operation: operation.id,
      scope: operation.accountScope,
      ...(this.androidStaging && operation.identifySpeakers ? {uploadKeyDigest: operation.uploadKeyDigest} : {}),
    };
    if (expected?.session && (value.decision !== 'idempotent' || session.sessionId !== expected.session.sessionId))
      throw unavailable();
    // Once the Router rotates a receipt, the previous control is invalid.
    // Keep the reply even if Back or a key change now prohibits dispatch.
    // Never overwrite a newer operation, receipt or confirmed stop.
    if (expected) await this.checkControlBinding(operation, recording, expected.session);
    else signal?.throwIfAborted();
    await this.store.setItemAsync(
      this.sessionKey(recording, operation),
      JSON.stringify(session),
    );
    if (expected) {
      // Keep checking all three slots on an eligible dispatch. An absent
      // transfer proof cannot prevent a control-only receipt from being saved.
      const permit = speakerSendKey(recording, operation.id);
      let proof: string | null = null;
      try { proof = await this.store.getItemAsync(permit); } catch { /* Control-only recovery. */ }
      await this.checkpoint(["transcription." + recording, ...(proof === this.sendProof(operation) ? [permit] : []),
        this.sessionKey(recording, operation)]);
      if (await this.store.getItemAsync(this.sessionKey(recording, operation)) !== JSON.stringify(session))
        throw unavailable();
      this.rejectedControls.delete(this.sessionKey(recording, operation));
      signal?.throwIfAborted();
      if (proof !== this.sendProof(operation)) throw unavailable();
    }
    return session;
  }

  private async session(
    operation: ProOperation,
    recording: string,
    signal?: AbortSignal,
    forceRecovery = false,
  ): Promise<Session> {
    if (operation.workerURL !== this.workerURL)
      throw new Error("This operation belongs to another environment.");
    const saved = await this.store.getItemAsync(
      this.sessionKey(recording, operation),
    );
    if (saved) {
      const value: Session = JSON.parse(saved);
      if (
        value.operation !== operation.id ||
        value.scope !== operation.accountScope ||
        value.routerBaseUrl !== this.routerURL
      )
        throw new Error("This session belongs to another operation.");
      if (!forceRecovery && value.controlExpiresAt * 1000 > Date.now() + 5000)
        return value;
    }
    const deadline = /^recorder-transcription-v2-([0-9]{10})-/.exec(
      operation.id,
    );
    if (
      !forceRecovery &&
      (!deadline || Number(deadline[1]) * 1000 <= Date.now())
    ) {
      // A client deadline is not proof an already-reserved service operation
      // finished, particularly if a previous speaker handoff was ambiguous.
      if (this.androidStaging && saved && operation.identifySpeakers) throw new ProServiceError(
        "The saved operation can no longer be checked with this permission. No audio was sent again.",
        "control_expired",
      );
      throw new ProServiceError(
        "This operation has expired.",
        "operation_expired",
      );
    }
    const recoveryKey = this.sessionKey(recording, operation);
    let recovery = this.recoveries.get(recoveryKey);
    if (!recovery) {
      recovery = this.reserve(operation, recording, signal, saved === null && !forceRecovery).finally(() => {
        this.recoveries.delete(recoveryKey);
      });
      this.recoveries.set(recoveryKey, recovery);
    }
    return recovery;
  }

  private path(session: Session) {
    return `${session.routerBaseUrl}/v1/sessions/${session.sessionId}`;
  }

  private async status(session: Session, signal?: AbortSignal) {
    const status = await (
      await this.request(this.path(session), {
        headers: { Authorization: `Bearer ${session.controlCapability}` },
        signal,
      })
    ).json();
    if (this.androidStaging && (status?.sessionId !== undefined && status.sessionId !== session.sessionId ||
        !['RESERVED','UPLOADING','STAGED','QUEUED','PROCESSING','COMPLETED','FAILED','CANCELLED','CLEANED','EXPIRED'].includes(status?.state)))
      throw unavailable();
    return status;
  }

  private async observed(
    operation: ProOperation,
    recording: string,
    signal?: AbortSignal,
  ) {
    let session = await this.session(operation, recording, signal);
    try {
      return { session, status: await this.status(session, signal) };
    } catch (error) {
      // Only a Router capability rejection reaches this branch. Worker key
      // authorization happens before it, in session recovery.
      if (!(error instanceof ProServiceError) || error.code !== "authorization")
        throw error;
      session = await this.session(operation, recording, signal, true);
      return { session, status: await this.status(session, signal) };
    }
  }

  async read(
    operation: ProOperation,
    recording: string,
    signal?: AbortSignal,
  ): Promise<TranscriptionResult> {
    if (this.androidStaging && operation.identifySpeakers)
      return this.readExistingOperation(operation, recording, signal);
    let observation;
    try {
      observation = await this.observed(operation, recording, signal);
    } catch (error) {
      if (
        error instanceof ProServiceError &&
        error.code === "operation_expired"
      )
        return { state: "EXPIRED" };
      throw error;
    }
    return this.readResult(operation, recording, observation, signal);
  }

  private eligibleForSetup(operation: ProOperation) {
    const match = /^recorder-transcription-v2-([0-9]{10})-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.exec(operation.id);
    const remaining = Number(match?.[1]) * 1000 - Date.now();
    return this.androidStaging && operation.lane === "pro" && operation.identifySpeakers === true &&
      !("speakerDeniedBeforeUpload" in operation) && !("authorizationDeniedBeforeUpload" in operation) &&
      operation.workerURL === this.workerURL && /^[a-f0-9]{64}$/.test(operation.accountScope) &&
      Number.isSafeInteger(operation.sourceBytes) && operation.sourceBytes > 0 && operation.sourceBytes <= PRO_SOURCE_LIMIT &&
      typeof operation.uploadKeyDigest === 'string' && /^[a-f0-9]{64}$/.test(operation.uploadKeyDigest) &&
      remaining > 0 && remaining <= 86_400_000 + 300_000;
  }

  private async originalKeyMatches(operation: ProOperation) {
    // The Router control receipt remains readable without upload permission.
    const profile = await this.profile().catch(() => undefined);
    return !!profile?.key && profile.accountScope === operation.accountScope &&
      operation.uploadKeyDigest === keyDigest(profile.key);
  }

  private sendProof(operation: ProOperation) {
    return JSON.stringify([operation.id, operation.workerURL, operation.accountScope,
      operation.uploadKeyDigest, operation.sourceBytes]);
  }

  private async canSendOnce(operation: ProOperation, recording: string, deciding = false) {
    const key = speakerSendKey(recording, operation.id);
    try {
      await this.checkSavedOperation(operation, recording);
      return await this.store.getItemAsync(key) === this.sendProof(operation) &&
        await this.store.speakerAttempt?.(keyDigest(operation.id), deciding ? 'deciding' : 'check') === true;
    } catch {
      return false;
    }
  }

  // The process-local set only serializes this JS runtime. Keep an OS lock
  // across the full read / rotate / persist / claim sequence. Process death
  // releases the lock, but leaves durable decision and spent markers intact.
  private async withSpeakerTurn<T>(operation: ProOperation, work: () => Promise<T>) {
    const digest = keyDigest(operation.id);
    if (!this.store.speakerTurn || await this.store.speakerTurn(digest, true) !== true) throw unavailable();
    try {
      return await work();
    } finally {
      await this.store.speakerTurn(digest, false);
    }
  }

  // A prior process can die after saving a successful first reply but
  // before releasing the decision barrier. Require a live RESERVED read,
  // the original permit, a checked matching receipt and no competing owner.
  private async releaseAcceptedDecision(operation: ProOperation, recording: string, session: Session,
    signal?: AbortSignal) {
    if (!await this.canSendOnce(operation, recording, true)) return false;
    return this.withSpeakerTurn(operation, async () => {
      this.requireUploadFields(session, operation);
      await this.checkpointTransfer(operation, recording, session);
      if (!await this.canSendOnce(operation, recording, true)) return false;
      signal?.throwIfAborted();
      return await this.store.speakerAttempt?.(keyDigest(operation.id), "continue") === true;
    });
  }

  private async checkpoint(keys: string[], purpose: "verify" | "rotation" | "publish" = "verify") {
    try {
      if (await this.store.confirmSpeakerState?.(keys, purpose) === true) return;
    } catch { /* A missing or failing native bridge cannot prove persistence. */ }
    throw unavailable();
  }

  private async checkpointTransfer(operation: ProOperation, recording: string, session?: Session,
    purpose: "verify" | "rotation" | "publish" = "verify") {
    await this.checkpoint(["transcription." + recording, speakerSendKey(recording, operation.id),
      ...(session ? [this.sessionKey(recording, operation)] : [])], purpose);
    await this.checkControlBinding(operation, recording, session);
  }

  /** Recover the first refusal even if the process died before the screen
   * saved its copy. An attempted upload has a different native marker. */
  async savedRefusal(operation: ProOperation, recording: string): Promise<"speaker" | "authorization" | undefined> {
    if (!this.androidStaging || !operation.identifySpeakers || !operation.uploadKeyDigest ||
        operation.workerURL !== this.workerURL) return;
    const pointer = "transcription." + recording;
    const permit = speakerSendKey(recording, operation.id);
    const proof = this.sendProof(operation);
    const raw = await this.store.getItemAsync(pointer);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved?.lane !== "pro" || saved.identifySpeakers !== true || this.sendProof(saved) !== proof) return;
    const screen = saved.speakerDeniedBeforeUpload === true ? "speaker" :
      saved.authorizationDeniedBeforeUpload === true ? "authorization" : undefined;
    if (("speakerDeniedBeforeUpload" in saved && screen !== "speaker") ||
        ("authorizationDeniedBeforeUpload" in saved && screen !== "authorization")) return;
    const receipt = this.sessionKey(recording, operation);
    if (await this.store.getItemAsync(receipt) !== null ||
        await this.store.getItemAsync(receipt + ".confirmed-stop") !== null ||
        await this.store.getItemAsync(receipt + ".confirmed-cleanup") !== null ||
        await this.store.getItemAsync(proNoSpeechKey(recording, operation.id, "pending")) !== null ||
        await this.store.getItemAsync(proNoSpeechKey(recording, operation.id, "cleaned")) !== null) return;
    const value = await this.store.getItemAsync(permit);
    const retired = value === "authorization:" + proof ? "authorization" :
      value === "speaker:" + proof ? "speaker" : undefined;
    if ((!retired && value !== proof) || (retired && screen && retired !== screen)) return;
    const digest = keyDigest(operation.id);
    const encrypted = retired ?? screen;
    for (const reason of ["speaker", "authorization"] as const) {
      try {
        if (await this.store.speakerAttempt?.(digest, `denied-${reason}`) === true)
          return !encrypted || encrypted === reason ? reason : undefined;
      } catch { /* A resync failure does not invalidate an independently checked refusal. */ }
    }
    if (!encrypted) return;
    await this.checkpoint(screen ? [pointer] : [pointer, permit]);
    if (await this.store.getItemAsync(pointer) !== raw || await this.store.getItemAsync(permit) !== value) return;
    try {
      if (await this.store.speakerAttempt?.(digest, `compatible-${encrypted}`) === true) return encrypted;
    } catch { /* The pre-reservation lock can independently exclude a competing claim. */ }
    if (await this.store.speakerAttempt?.(digest, 'deciding') === true) return encrypted;
  }

  private async retireRefusal(operation: ProOperation, recording: string, reason: "speaker" | "authorization") {
    const digest = keyDigest(operation.id);
    const permit = speakerSendKey(recording, operation.id);
    const proof = this.sendProof(operation);
    await this.checkControlBinding(operation, recording);
    if (await this.store.getItemAsync(permit) !== proof) throw unavailable();
    try {
      if (await this.store.speakerAttempt?.(digest, `deny-${reason}`) === true) return;
    } catch { /* Creation, sync or just its reply may have failed. */ }
    if (await this.savedRefusal(operation, recording) === reason) return;
    // The decision lock was synced before the network request. It remains
    // held on refusal, including across a crash before this fallback write.
    await this.checkControlBinding(operation, recording);
    if (await this.store.getItemAsync(permit) !== proof) throw unavailable();
    try {
      await this.store.setItemAsync(permit, reason + ":" + proof);
    } catch { /* Check for a lost write response below. */ }
    try {
      if (await this.savedRefusal(operation, recording) === reason) return;
    } catch { /* The primary operation may still be independently writable. */ }
    // Let the caller checkpoint the original screen marker when only the
    // permit write failed. Recheck that there is still no competing outcome.
    await this.checkControlBinding(operation, recording);
    const current = await this.store.getItemAsync(permit);
    if ((current !== proof && current !== reason + ":" + proof) ||
        await this.store.speakerAttempt?.(digest, 'deciding') !== true) throw unavailable();
  }

  /** Only an explicit setup confirmation may create or reconnect the original reservation.
   * Never call this from a poll, Retry recovery, or an upload. */
  async resumeSetup(operation: ProOperation, recording: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const key = this.sessionKey(recording, operation);
    if (!this.eligibleForSetup(operation) || !await this.canSendOnce(operation, recording) ||
        await this.store.getItemAsync(key + ".confirmed-stop") !== null)
      throw new ProServiceError("Check the saved request before continuing.", "recovery_unavailable");
    signal.throwIfAborted();
    const profile = await this.profile();
    if (!profile?.key || profile.accountScope !== operation.accountScope ||
        operation.uploadKeyDigest !== keyDigest(profile.key)) throw unavailable();
    signal.throwIfAborted();
    const raw = await this.store.getItemAsync(key);
    const rejected = this.rejectedControls.get(key);
    if (raw === null ? rejected !== undefined : rejected !== keyDigest(raw)) throw unavailable();
    const session = raw === null ? undefined : await this.originalSession(operation, recording);
    if (session) {
      if (JSON.stringify(session) !== raw) throw unavailable();
      this.requireUploadFields(session, operation);
    }
    let setup = this.recoveries.get(key);
    if (!setup) {
      if (ProClient.speakerTransfers.has(recording)) throw unavailable();
      ProClient.speakerTransfers.add(recording);
      setup = this.withSpeakerTurn(operation, async () => {
        if (!await this.canSendOnce(operation, recording)) throw unavailable();
        return this.reconnect(operation, recording, signal, profile.key, session);
      })
        .finally(() => {
          this.recoveries.delete(key);
          ProClient.speakerTransfers.delete(recording);
        });
      this.recoveries.set(key, setup);
    }
    await setup;
    return this.readExistingOperation(operation, recording, signal);
  }

  private async reconnect(operation: ProOperation, recording: string, signal: AbortSignal,
    key: string, session?: Session) {
    if (!session) return this.reserve(operation, recording, signal, false, {key});
    // A denial belongs to one control capability. A healthy receipt, a
    // changed binding or an uncertain check must never rotate credentials.
    await this.checkBinding(operation, recording, key, signal, session);
    try {
      await this.status(session, signal);
    } catch (error) {
      if (error instanceof ProServiceError && error.code === "authorization" &&
          this.rejectedControls.get(this.sessionKey(recording, operation)) === keyDigest(JSON.stringify(session)))
        return this.renewSpeaker(operation, recording, key, session, signal);
      throw error;
    }
    throw unavailable();
  }

  /** Recover only the saved Router session; never acquire upload authority. */
  private async originalSession(operation: ProOperation, recording: string): Promise<Session> {
    const raw = await this.store.getItemAsync(this.sessionKey(recording, operation));
    if (raw === null && this.androidStaging && operation.identifySpeakers) {
      if (this.eligibleForSetup(operation) && await this.canSendOnce(operation, recording) &&
          await this.originalKeyMatches(operation)) {
        await this.checkpointTransfer(operation, recording);
        throw new MissingSpeakerSession();
      }
      throw new ProServiceError(
        "The original upload permission cannot be verified. Keep this recording and app data for support. No audio was sent again.",
        "recovery_unavailable",
      );
    }
    let session: Session | null;
    try { session = raw ? JSON.parse(raw) : null; }
    catch { throw unavailable(); }
    if (!session || session.operation !== operation.id || session.scope !== operation.accountScope ||
        session.routerBaseUrl !== this.routerURL || typeof session.sessionId !== 'string' ||
        !/^tx_[A-Za-z0-9_-]+$/.test(session.sessionId) ||
        typeof session.controlCapability !== "string" || session.controlCapability.length < 16)
      throw new ProServiceError("The original session could not be verified. Your audio was not sent again.", "recovery_unavailable");
    if (!Number.isSafeInteger(session.controlExpiresAt) || session.controlExpiresAt * 1000 <= Date.now())
      throw new ProServiceError("Permission to check the original transcription has expired. Your recording stays on this device.", "control_expired");
    return session;
  }

  private requireUploadFields(session: Session, operation: ProOperation) {
    if (!this.eligibleForSetup(operation) || session.uploadKeyDigest !== operation.uploadKeyDigest ||
        session.state !== 'RESERVED' ||
        typeof session.uploadCapability !== 'string' || session.uploadCapability.length < 16 ||
        !Number.isSafeInteger(session.uploadExpiresAt) || session.uploadExpiresAt <= 0 ||
        !Number.isSafeInteger(session.maxBytes) || session.maxBytes < operation.sourceBytes ||
        !Array.isArray(session.allowedContentTypes) || !session.allowedContentTypes.includes('audio/mp4') ||
        session.diarization?.enabled !== true || session.speakerResultContract !== 'draft-speaker-attribution/v1')
      throw unavailable();
  }

  async readExistingOperation(
    operation: ProOperation, recording: string, signal?: AbortSignal,
  ): Promise<TranscriptionResult> {
    if (operation.workerURL !== this.workerURL)
      throw new ProServiceError("This transcription is not available for recovery here.", "recovery_unavailable");
    const key = this.sessionKey(recording, operation);
    if (await this.store.getItemAsync(key + ".confirmed-stop") === operation.accountScope) {
      try {
        await this.confirmStopped(operation, recording);
      } catch {
        // A visible cancellation remains useful even if its durability
        // cannot be re-established. Do not release the operation for reuse.
        await this.checkSavedOperation(operation, recording);
        if (await this.store.getItemAsync(key + ".confirmed-stop") !== operation.accountScope) throw unavailable();
        return { state: "CANCELLED", outcomeReadOnly: true };
      }
      return { state: "CANCELLED" };
    }
    const session = await this.originalSession(operation, recording);
    signal?.throwIfAborted();
    try {
      const status = await this.status(session, signal).catch(async error => {
        if (error instanceof ProServiceError && error.code === "authorization" &&
            this.eligibleForSetup(operation) && session.state === 'RESERVED' &&
            session.uploadKeyDigest === operation.uploadKeyDigest &&
            await this.canSendOnce(operation, recording) && await this.originalKeyMatches(operation)) {
          this.requireUploadFields(session, operation);
          await this.checkpointTransfer(operation, recording, session);
          signal?.throwIfAborted();
          this.rejectedControls.set(key, keyDigest(JSON.stringify(session)));
          throw new MissingSpeakerSession(true);
        }
        throw error;
      });
      this.rejectedControls.delete(key);
      this.assertNotExpiredReceipt(status.state);
      if (status.state === 'RESERVED' && this.androidStaging && operation.identifySpeakers) {
        // Control permission is sufficient for observation, never for transfer.
        if (!operation.uploadKeyDigest || session.uploadKeyDigest !== operation.uploadKeyDigest ||
            !await this.originalKeyMatches(operation))
          return { state: 'RESERVED', uploadBlocked: true };
        try {
          if (!await this.canSendOnce(operation, recording) &&
              !await this.releaseAcceptedDecision(operation, recording, session, signal))
            return { state: 'RESERVED', uploadBlocked: true };
          this.requireUploadFields(session, operation);
          await this.checkpointTransfer(operation, recording, session);
        } catch {
          return { state: 'RESERVED', uploadBlocked: true };
        }
      }
      if (status.state === "CANCELLED" && (!this.androidStaging || !operation.identifySpeakers)) await this.rememberStopped(operation, recording);
      return await this.readResult(operation, recording, { session, status }, signal);
    } catch (error) {
      if (error instanceof ProServiceError) {
        if (error.code === "authorization")
          throw new ProServiceError("The service no longer accepts permission for this original transcription. Your recording stays on this device.", "recovery_authorization");
        // An admission denial during a *read* is never evidence that the
        // saved attempt ended. Only the original status can unlock it.
        if (error.code === "speaker_unavailable")
          throw new ProServiceError("The service could not check this original transcription. Your audio was not sent again.", "recovery_unavailable");
      }
      throw error;
    }
  }

  private async readResult(operation: ProOperation, recording: string,
    { session, status }: { session: Session; status: Awaited<ReturnType<ProClient["status"]>> },
    signal?: AbortSignal): Promise<TranscriptionResult> {
    if (this.androidStaging && operation.identifySpeakers && status.state === "CANCELLED") {
      await this.rememberStopped(operation, recording);
    }
    if (status.state !== "COMPLETED") {
      if (status.state !== "QUEUED" || status.failureCode !== "edge_submit_uncertain") return { state: status.state };
      const localHandoffDiagnostic = diagnosticFromObservation(operation, session, status, Date.now());
      return { state: status.state, handoffUnconfirmed: true,
        ...(localHandoffDiagnostic ? { localHandoffDiagnostic } : {}) };
    }
    const headers = { Authorization: `Bearer ${session.controlCapability}` };
    const transcript = await (
      await this.request(this.path(session) + "/transcript", {
        headers,
        signal,
      })
    ).text();
    if (!transcript.trim()) return { state: 'NO_SPEECH' };
    const summary = status.speakerLabeling;
    let speakers: SpeakerResult | undefined = summary;
    if (operation.identifySpeakers && summary?.requested === true && summary.status === "completed") {
      let response: Response;
      try {
        response = await this.request(this.path(session) + "/speakers", { headers, signal });
      } catch (error) {
        if (!(error instanceof ProServiceError) || error.code !== "speaker_result_unavailable") throw error;
        return { state: "COMPLETED", transcript, speakerLabeling: { requested: true, status: "unavailable" } };
      }
      // Transport errors can be retried before local commit or service cleanup.
      const payload = await response.json().catch((error: unknown) => {
        if (error instanceof SyntaxError) return undefined;
        throw error;
      });
      const attributed = formatServiceSpeakers(payload);
      speakers = attributed ? { requested: true, status: "completed", transcript: attributed }
        : { requested: true, status: "invalid" };
      if (attributed && this.deviceVoice) {
        const proof = await this.store.getItemAsync(this.sessionKey(recording, operation) + ".voice-source").catch(() => null);
        if (proof) {
          const [scope, sourceSession, hash] = proof.split("/");
          if (scope === operation.accountScope && sourceSession === session.sessionId) speakers.localMatch = localMatchPlan(payload, hash);
        }
      }
    }
    return { state: "COMPLETED", transcript, speakerLabeling: completedSpeakerOutcome(operation.identifySpeakers, speakers) };
  }

  private async checkSavedOperation(operation: ProOperation, recording: string) {
    const saved = JSON.parse(await this.store.getItemAsync("transcription." + recording) ?? "null");
    if (saved?.lane !== 'pro' || saved.id !== operation.id ||
        saved.accountScope !== operation.accountScope || saved.workerURL !== operation.workerURL ||
        saved.uploadKeyDigest !== operation.uploadKeyDigest ||
        saved.sourceBytes !== operation.sourceBytes || saved.identifySpeakers !== true ||
        'speakerDeniedBeforeUpload' in saved || 'authorizationDeniedBeforeUpload' in saved) throw unavailable();
  }

  private async checkControlBinding(operation: ProOperation, recording: string, session?: Session) {
    const name = this.sessionKey(recording, operation);
    await this.checkSavedOperation(operation, recording);
    if (await this.store.getItemAsync(name + ".confirmed-stop") !== null ||
        await this.store.getItemAsync(name + ".confirmed-cleanup") !== null ||
        await this.store.getItemAsync(proNoSpeechKey(recording, operation.id, 'pending')) !== null ||
        await this.store.getItemAsync(proNoSpeechKey(recording, operation.id, 'cleaned')) !== null ||
        (session && session.uploadKeyDigest !== operation.uploadKeyDigest) ||
        await this.store.getItemAsync(name) !== (session ? JSON.stringify(session) : null))
      throw unavailable();
  }

  private async checkBinding(operation: ProOperation, recording: string, key: string,
    signal?: AbortSignal, session?: Session) {
    signal?.throwIfAborted();
    if (!this.eligibleForSetup(operation) || operation.uploadKeyDigest !== keyDigest(key) ||
        (session && session.controlExpiresAt * 1000 <= Date.now())) throw unavailable();
    await this.checkControlBinding(operation, recording, session);
    const profile = await this.profile();
    signal?.throwIfAborted();
    if (!profile || !key || profile.key !== key || profile.accountScope !== operation.accountScope)
      throw unavailable();
  }

  private async verifyUploadPermission(operation: ProOperation, key: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const scope = await this.identity(key, signal).catch(() => {
      signal?.throwIfAborted();
      // A reservation already exists. Never treat this as a first refusal.
      throw unavailable();
    });
    if (scope !== operation.accountScope) throw unavailable();
  }

  private async renewSpeaker(operation: ProOperation, recording: string, key: string,
    session: Session, signal?: AbortSignal) {
    try {
      return await this.reserve(operation, recording, signal, false, {key, session});
    } catch {
      signal?.throwIfAborted();
      // Neither an identity failure nor a refused renewal undoes a reservation.
      throw unavailable();
    }
  }

  private async initializeSpeaker(operation: ProOperation, recording: string) {
    const permit = speakerSendKey(recording, operation.id);
    if (!this.eligibleForSetup(operation) || await this.store.getItemAsync(permit) !== null ||
        await this.store.getItemAsync(this.sessionKey(recording, operation)) !== null ||
        await this.store.speakerAttempt?.(keyDigest(operation.id), "begin") !== true) throw unavailable();
    await this.store.setItemAsync(permit, this.sendProof(operation));
  }

  // Prepare the two operation-specific proofs before publishing the pointer.
  // A crash can leave an unreachable proof, never a visible half-created job.
  async prepareSpeakerOperation(operation: ProOperation, recording: string, signal: AbortSignal) {
    signal.throwIfAborted();
    await this.initializeSpeaker(operation, recording);
    const permit = speakerSendKey(recording, operation.id);
    await this.checkpoint([permit]);
    if (await this.store.getItemAsync(permit) !== this.sendProof(operation) ||
        !await this.originalKeyMatches(operation)) throw unavailable();
    signal.throwIfAborted();
    this.prepared.add(operation);
  }

  // Only the original confirmation can make the first reservation. Resume
  // requires the durable receipt and cannot silently turn into setup.
  private async sendSpeakerAudio(operation: ProOperation, recording: string, file: Blob,
    hash: () => Promise<string>, signal?: AbortSignal, onTransfer?: () => void,
    initial?: { key: string }) {
    const profile = await this.profile();
    const key = initial?.key ?? profile?.key;
    const permit = speakerSendKey(recording, operation.id);
    if (initial) {
      if (!key) throw unavailable();
      await this.checkBinding(operation, recording, key, signal);
      if (!this.prepared.delete(operation)) await this.initializeSpeaker(operation, recording);
      const digest = keyDigest(operation.id);
      let deciding = false;
      const beginDecision = async () => {
        if (await this.store.speakerAttempt?.(digest, "decide") !== true) throw unavailable();
        deciding = true;
      };
      let refused = false;
      try {
        await this.reserve(operation, recording, signal, true, { key, beginDecision });
      } catch (error) {
        if (error instanceof SpeakerReservationDenied ||
            (error instanceof ProServiceError && error.code === "first_reservation_denied")) {
          refused = true;
          // A refused identity GET also needs a durable refusal barrier
          // before attempting either local copy of the reason.
          if (!deciding) await beginDecision();
          const reason = error instanceof SpeakerReservationDenied ? "speaker" : "authorization";
          await this.retireRefusal(operation, recording, reason);
        }
        throw error;
      } finally {
        // Only the caller that acquired the decision can release it. An
        // observed transport interruption still permits explicit setup.
        // A dead process or definitive refusal leaves a durable barrier.
        if (deciding && !refused && await this.store.speakerAttempt?.(digest, "continue") !== true) throw unavailable();
      }
    }
    let session = await this.originalSession(operation, recording);
    const first = await this.readExistingOperation(operation, recording, signal);
    if (first.state !== "RESERVED") return first;
    if (!key || first.uploadBlocked) throw unavailable();
    this.requireUploadFields(session, operation);
    await this.checkBinding(operation, recording, key, signal, session);
    const digest = await hash();
    await this.checkBinding(operation, recording, key, signal, session);
    if (session.uploadExpiresAt * 1000 <= Date.now() + 5000) {
      session = await this.renewSpeaker(operation, recording, key, session, signal);
      if (session.state !== "RESERVED") return this.readExistingOperation(operation, recording, signal);
    }
    if (this.deviceVoice) {
      await this.store.setItemAsync(this.sessionKey(recording, operation) + ".voice-source",
        [operation.accountScope, session.sessionId, digest].join("/")).catch(() => {});
    }
    // Hashing or refreshing an expiring receipt can outlast the reservation.
    // Observe progress before requesting a grant for the first transfer.
    await this.checkBinding(operation, recording, key, signal, session);
    await this.verifyUploadPermission(operation, key, signal);
    const latest = await this.readExistingOperation(operation, recording, signal);
    if (latest.state !== "RESERVED") return latest;
    if (latest.uploadBlocked) throw unavailable();
    // A status + identity pair is not a transfer grant. The Worker checks
    // entitlement and the Router rotates the *same* session's capability
    // together with its state under one transaction. Never do this to retry
    // a possible upload. Only a proven first dispatch may obtain this grant.
    if (!await this.canSendOnce(operation, recording)) throw unavailable();
    session = await this.renewSpeaker(operation, recording, key, session, signal);
    if (session.state !== "RESERVED") return this.readExistingOperation(operation, recording, signal);
    await this.checkBinding(operation, recording, key, signal, session);
    if (!await this.canSendOnce(operation, recording)) throw unavailable();
    // Burn the proof before the native call. A crash or timeout from here
    // on must leave only control access, even if the Router still says RESERVED.
    // SecureStore can read a cached value after a failed disk commit.
    // The Android exclusive file claim and both fsyncs must succeed first.
    if (await this.store.speakerAttempt?.(keyDigest(operation.id), "claim") !== true) throw unavailable();
    await this.store.setItemAsync(permit, "attempted");
    // This write can replace the entire encrypted file. Require a fresh
    // checked sync of the operation, permit and control before native upload.
    await this.checkpointTransfer(operation, recording, session, "publish");
    if (await this.store.getItemAsync(permit) !== "attempted") throw unavailable();
    await this.checkBinding(operation, recording, key, signal, session);
    this.requireUploadFields(session, operation);
    if (session.uploadExpiresAt * 1000 <= Date.now() + 5000 ||
        session.controlExpiresAt * 1000 <= Date.now() + 5000 || file.size !== operation.sourceBytes)
      throw unavailable();
    signal?.throwIfAborted();
    onTransfer?.();
    await this.uploadFile(this.path(session) + "/upload", file, {
      Authorization: `Bearer ${session.uploadCapability}`, "Content-Type": "audio/mp4",
      "Content-Length": String(file.size), "X-Content-SHA256": digest,
    }, signal);
    return this.readExistingOperation(operation, recording, signal);
  }

  async upload(
    operation: ProOperation,
    recording: string,
    file: Blob,
    hash: () => Promise<string>,
    signal?: AbortSignal,
    onTransfer?: () => void,
    initial?: { key: string },
  ) {
    if (file.size !== operation.sourceBytes || file.size > PRO_SOURCE_LIMIT)
      throw new Error("This source exceeds 512 MiB or has changed.");
    if (this.androidStaging && operation.identifySpeakers) {
      if (ProClient.speakerTransfers.has(recording)) throw unavailable();
      ProClient.speakerTransfers.add(recording);
      try {
        return await this.withSpeakerTurn(operation, () =>
          this.sendSpeakerAudio(operation, recording, file, hash, signal, onTransfer, initial));
      } finally {
        ProClient.speakerTransfers.delete(recording);
      }
    }
    let observation;
    try {
      observation = await this.observed(operation, recording, signal);
    } catch (error) {
      if (
        error instanceof ProServiceError &&
        error.code === "operation_expired"
      )
        return { state: "EXPIRED" };
      throw error;
    }
    let { session, status } = observation;
    if (status.state === "RESERVED") {
      if (file.size > session.maxBytes)
        throw new Error("This source exceeds the service limit.");
      const sha256 = await hash();
      if (session.uploadExpiresAt * 1000 <= Date.now() + 5000)
        session = await this.reserve(operation, recording, signal);
      if (this.deviceVoice && operation.identifySpeakers) {
        // Missing optional matching evidence must never prevent ordinary transcription.
        await this.store.setItemAsync(this.sessionKey(recording, operation) + ".voice-source",
          [operation.accountScope, session.sessionId, sha256].join("/")).catch(() => undefined);
      }
      onTransfer?.();
      await this.uploadFile(
        this.path(session) + "/upload",
        file,
        {
          Authorization: `Bearer ${session.uploadCapability}`,
          "Content-Type": "audio/mp4",
          "Content-Length": String(file.size),
          "X-Content-SHA256": sha256,
        },
        signal,
      );
    }
    return this.read(operation, recording, signal);
  }

  private assertNotExpiredReceipt(state: string) {
    if (state === "EXPIRED" || state === "CLEANED")
      throw new ProServiceError("The service no longer has a recoverable result for the original transcription. Your recording stays on this device.", "recovery_unavailable");
  }

  private async rememberStopped(operation: ProOperation, recording: string) {
    // A server-confirmed terminal state remains usable once the original capability expires.
    await this.store.setItemAsync(this.sessionKey(recording, operation) + ".confirmed-stop", operation.accountScope);
    await this.confirmStopped(operation, recording);
  }

  private async confirmStopped(operation: ProOperation, recording: string) {
    if (!this.androidStaging || !operation.identifySpeakers) return;
    const key = this.sessionKey(recording, operation) + ".confirmed-stop";
    await this.checkpoint(["transcription." + recording, key]);
    await this.checkSavedOperation(operation, recording);
    if (await this.store.getItemAsync(key) !== operation.accountScope) throw unavailable();
  }

  // A confirmation can outlive the refusal or terminal state that enabled
  // it. Check the old request without issuing a grant or touching its data.
  async assertSpeakerRestart(operation: ProOperation, recording: string, state: string,
    refusal: "speaker" | "authorization" | undefined, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.androidStaging || !operation.identifySpeakers || operation.workerURL !== this.workerURL)
      throw unavailable();
    const pointer = "transcription." + recording;
    const before = await this.store.getItemAsync(pointer);
    const key = this.sessionKey(recording, operation);
    if (refusal) {
      if (state !== "FAILED" || await this.savedRefusal(operation, recording) !== refusal ||
          await this.store.getItemAsync(key) !== null) throw unavailable();
    } else {
      await this.checkSavedOperation(operation, recording);
      if (state === "CANCELLED") {
        await this.confirmStopped(operation, recording);
      } else if (state === "NO_SPEECH") {
        const cleaned = proNoSpeechKey(recording, operation.id, "cleaned");
        await this.checkpoint([pointer, cleaned]);
        if (await this.store.getItemAsync(cleaned) !== "1") throw unavailable();
      } else if (state === "FAILED") {
        const original = await this.originalSession(operation, recording);
        signal.throwIfAborted();
        if ((await this.status(original, signal)).state !== state ||
            await this.store.getItemAsync(key) !== JSON.stringify(original)) throw unavailable();
      } else throw unavailable();
    }
    if (await this.store.getItemAsync(pointer) !== before) throw unavailable();
    signal.throwIfAborted();
  }

  // A queued observation can be stale before a cancellation reaches the
  // Router. Reject even a previously captured action until the service can
  // condition cancellation on an unconfirmed handoff in the same transaction.
  async stopUnconfirmedSpeakerHandoff(_operation: ProOperation, _recording: string, _signal: AbortSignal): Promise<never> {
    throw new ProServiceError("Processing may already have started. Check the original status instead.", "stop_unavailable");
  }

  async cleanup(operation: ProOperation, recording: string, existingOnly = false, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!this.androidStaging || !operation.identifySpeakers)
      return this.cleanupSession(operation, recording, existingOnly, signal);
    if (ProClient.speakerCleanups.has(recording)) throw unavailable();
    ProClient.speakerCleanups.add(recording);
    try {
      await this.cleanupSession(operation, recording, existingOnly, signal);
    } finally {
      ProClient.speakerCleanups.delete(recording);
    }
  }

  private async cleanupSession(operation: ProOperation, recording: string, existingOnly: boolean, signal?: AbortSignal) {
    // Cleanup cannot justify minting another upload capability, even when
    // the caller only knows that a transcript was saved locally.
    const key = this.sessionKey(recording, operation);
    const saved = await this.store.getItemAsync(key);
    if (this.androidStaging && operation.identifySpeakers) {
      if (operation.workerURL !== this.workerURL) throw unavailable();
      const proof = key + ".confirmed-cleanup";
      const binding = JSON.stringify([operation.id, operation.workerURL, operation.accountScope]);
      const confirmed = await this.store.getItemAsync(proof);
      if (confirmed !== binding) {
        if (!saved || confirmed !== null) throw unavailable();
        const original = await this.originalSession(operation, recording);
        if (JSON.stringify(original) !== saved) throw unavailable();
        await this.checkSavedOperation(operation, recording);
        signal?.throwIfAborted();
        const response = await this.request(this.path(original) + "/cleanup", {
          method: "POST", signal,
          headers: { Authorization: `Bearer ${original.controlCapability}` },
        });
        if (response.status !== 200 || (await response.json()).state !== "CLEANED") throw unavailable();
        if (await this.store.getItemAsync(key) !== saved) throw unavailable();
        await this.store.setItemAsync(proof, binding);
      }
      // A crash between the confirmed cleanup and deleting the local receipt
      // must not require another remote call, even after control expires.
      await this.checkpoint([proof]);
      if (await this.store.getItemAsync(proof) !== binding || await this.store.getItemAsync(key) !== saved)
        throw unavailable();
      await this.checkSavedOperation(operation, recording);
      signal?.throwIfAborted();
      await this.store.forgetSpeakerState?.("transcription." + recording, key);
      if (!saved) return;
      await this.checkSavedOperation(operation, recording);
      signal?.throwIfAborted();
      if (this.deviceVoice) await this.store.deleteItemAsync(key + ".voice-source");
      if (this.deviceVoice) await this.checkSavedOperation(operation, recording);
      signal?.throwIfAborted();
      await this.store.deleteItemAsync(key);
      return;
    }
    if (!saved) return;
    let session: Session = JSON.parse(saved);
    if (
      session.operation !== operation.id ||
      session.scope !== operation.accountScope ||
      session.routerBaseUrl !== this.routerURL ||
      operation.workerURL !== this.workerURL
    )
      throw new Error("Invalid cleanup binding.");
    if (session.controlExpiresAt * 1000 <= Date.now() + 5000) {
      if (existingOnly) throw new ProServiceError("Verified original remains saved; remote cleanup could not be confirmed.", "control_expired");
      signal?.throwIfAborted();
      session = await this.session(operation, recording, signal, true);
    }
    if (session.state !== "CLEANED") {
      try {
        await this.request(this.path(session) + "/cleanup", {
          method: "POST", signal,
          headers: { Authorization: `Bearer ${session.controlCapability}` },
        });
      } catch (error) {
        if (
          existingOnly || !(error instanceof ProServiceError) ||
          error.code !== "authorization"
        )
          throw error;
        signal?.throwIfAborted();
        session = await this.session(operation, recording, signal, true);
        if (session.state !== "CLEANED")
          await this.request(this.path(session) + "/cleanup", {
            method: "POST", signal,
            headers: { Authorization: `Bearer ${session.controlCapability}` },
          });
      }
    }
    signal?.throwIfAborted();
    if (this.deviceVoice) await this.store.deleteItemAsync(key + ".voice-source");
    signal?.throwIfAborted();
    await this.store.deleteItemAsync(key);
  }
}
