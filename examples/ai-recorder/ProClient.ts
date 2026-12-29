import { PRIVATE_PRO_MAX_BYTES, verifiedPrivatePro, type PrivatePro } from './privatePro.ts';
import { services } from './ServiceConfig.ts';
import { classifyProStatus, type ProPhase } from './proHandoff.ts';
import { localMatchPlan, type LocalMatchPlan } from './deviceMatchPlan.ts';
import { completedSpeakerOutcome } from './transcriptCompletion.ts';
import { formatServiceSpeakers } from './speakerTranscript.ts';
import { diagnosticFromObservation, type HandoffDiagnostic } from './handoffDiagnostic.ts';
export type ProProfile = { key: string; accountScope: string };
export type ProOperation = {
  id: string;
  identifySpeakers: boolean;
  lane: "pro";
  privateEpoch?: number;
  workerURL: string;
  accountScope: string;
  sourceBytes: number;
};
export type SpeakerResult = {
  requested: boolean;
  status: string;
  transcript?: string;
  localMatch?: LocalMatchPlan;
};
export type TranscriptionResult = {
  state: string;
  proPhase?: ProPhase;
  handoffUnconfirmed?: true;
  localHandoffDiagnostic?: HandoffDiagnostic;
  transcript?: string;
  speakerLabeling?: SpeakerResult;
};
type Session = {
  state: string;
  decision: 'created' | 'idempotent';
  operation: string;
  scope: string;
  sessionId: string;
  routerBaseUrl: string;
  uploadCapability: string;
  controlCapability: string;
  uploadExpiresAt: number;
  controlExpiresAt: number;
  maxBytes: number;
};
type Store = {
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
export const PRO_SOURCE_LIMIT = 512 * 1024 * 1024;

function proSessionKey(recording: string, operationId: string) {
  return "pro.session." + recording + "." + operationId;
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
  await store.deleteItemAsync(key + ".voice-source");
  await store.deleteItemAsync(key);
}

export class ProClient {
  private readonly profileKey: string;
  private readonly recoveries = new Map<string, Promise<Session>>();

  constructor(
    readonly workerURL: string,
    private readonly routerURL: string,
    private readonly http: Http,
    private readonly store: Store,
    private readonly uploadFile: Upload,
    private readonly deviceVoice = false,
    private readonly allowHandoffStop = false,
    readonly privateRoute?: PrivatePro,
  ) {
    if (privateRoute) {
      const route = verifiedPrivatePro(privateRoute.origin, privateRoute.epoch);
      if (workerURL !== services.staging.workerURL || routerURL !== route.origin || allowHandoffStop)
        throw new Error('Invalid internal Staging route.');
      this.privateRoute = route;
    }
    for (const url of [workerURL, routerURL]) {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" || parsed.origin !== url)
        throw new Error("Invalid Pro service configuration.");
    }
    this.profileKey =
      "recorder.pro." + new URL(workerURL).hostname.replace(/[^\w.-]/g, "_");
  }

  private requireRoute(operation: ProOperation) {
    if (operation.privateEpoch !== this.privateRoute?.epoch || (this.privateRoute && (
        operation.workerURL !== services.staging.workerURL || operation.identifySpeakers !== false ||
        operation.sourceBytes > PRIVATE_PRO_MAX_BYTES || !Number.isSafeInteger(operation.sourceBytes) ||
        operation.sourceBytes < 1 || !/^recorder-transcription-v2-[0-9]{10}-[a-f0-9-]{36}$/.test(operation.id) ||
        Number(operation.id.split('-')[3]) - 86400 < this.privateRoute.epoch)))
      throw new ProServiceError('This earlier request is on a different Staging connection. Keep the original. No audio was sent.', 'recovery_unavailable');
  }

  private async request(url: string, init: RequestInit = {}, firstReservation = false) {
    const timeout = AbortSignal.timeout(30_000);
    const signal = init.signal
      ? AbortSignal.any([init.signal, timeout])
      : timeout;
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
          "authorization",
        );
      if (firstReservation) {
        // Draft distinguishes explicit refusals from an upstream timeout or lost
        // response. A status code alone cannot release the saved intent.
        const detail = await response.json().catch(() => null);
        const declined = (response.status === 409 && detail?.decision === 'busy') ||
          (detail?.success === false && (
            (response.status === 422 && detail.error === 'speaker_unavailable') ||
            (response.status === 503 && detail.error === 'transcription_capacity_unavailable')));
        if (declined)
          throw new ProServiceError("The service declined this request before upload.", "reservation_refused");
        throw new ProServiceError("The reservation is unconfirmed. Keep this recording.", "recovery_unavailable");
      }
      if (response.status === 413)
        throw new Error("This recording exceeds the supported file size.");
      if (response.status === 422) {
        const value = await response.json().catch(() => ({}));
        if (value.error === "speaker_unavailable")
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
    return saved ? JSON.parse(saved) : undefined;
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
    firstReservation = false,
    sourceDigest?: string,
  ): Promise<Session> {
    this.requireRoute(operation);
    if (this.privateRoute) {
      if (!firstReservation || !sourceDigest || !/^[a-f0-9]{64}$/.test(sourceDigest))
        throw new ProServiceError('Only new Staging recordings can use this connection.', 'recovery_unavailable');
      const response = await this.request(this.privateRoute.origin + '/ready/recorder-pro', { signal });
      const status = await response.json();
      if (status?.ready !== true || status.epoch !== this.privateRoute.epoch || status.maxBytes !== PRIVATE_PRO_MAX_BYTES)
        throw new ProServiceError('The private Staging service is unavailable. Keep your recording.', 'recovery_unavailable');
    }
    const profile = await this.profile();
    if (
      operation.workerURL !== this.workerURL ||
      !profile ||
      (await this.identity(profile.key, signal)) !== operation.accountScope
    )
      throw new Error(
        "Restore the Pro key for this recording’s original account and environment.",
      );
    const response = await this.request(
      (this.privateRoute?.origin ?? this.workerURL) + "/api/transcriptions/reserve",
      {
        method: "POST",
        signal,
        headers: {
          Authorization: `Bearer ${profile.key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          idempotencyKey: operation.id,
          ...(this.privateRoute ? { epoch: this.privateRoute.epoch, sourceDigest,
            sourceBytes: operation.sourceBytes, accountScope: operation.accountScope } : {}),
          diarization: { enabled: operation.identifySpeakers },
        }),
      },
      firstReservation,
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
      (this.privateRoute && (value.maxBytes !== PRIVATE_PRO_MAX_BYTES ||
        value.epoch !== this.privateRoute.epoch || value.accountScope !== operation.accountScope ||
        value.sourceDigest !== sourceDigest || value.sourceBytes !== operation.sourceBytes ||
        !/^tx_[A-Za-z0-9_-]{32}$/.test(value.sessionId))) ||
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
    };
    await this.store.setItemAsync(
      this.sessionKey(recording, operation),
      JSON.stringify(session),
    );
    return session;
  }

  private async session(
    operation: ProOperation,
    recording: string,
    signal?: AbortSignal,
    forceRecovery = false,
  ): Promise<Session> {
    this.requireRoute(operation);
    if (this.privateRoute || operation.workerURL !== this.workerURL)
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
      if (this.allowHandoffStop && saved && operation.identifySpeakers) throw new ProServiceError(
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
      recovery = this.reserve(operation, recording, signal).finally(() => {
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
    return (
      await this.request(this.path(session), {
        headers: { Authorization: `Bearer ${session.controlCapability}` },
        signal,
      })
    ).json();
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
    if (this.allowHandoffStop && operation.identifySpeakers && operation.workerURL === this.workerURL) {
      const confirmed = await this.store.getItemAsync(this.sessionKey(recording, operation) + ".confirmed-stop");
      if (confirmed === operation.accountScope) return { state: "CANCELLED" };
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
    return this.readResult(operation, recording, observation, signal);
  }

  /** Recover only the saved Router session; never acquire upload authority. */
  async readExistingOperation(
    operation: ProOperation, recording: string, signal?: AbortSignal,
    mode: 'result' | 'status' | 'save' = 'result',
  ): Promise<TranscriptionResult> {
    this.requireRoute(operation);
    if (this.privateRoute && mode === 'result')
      throw new ProServiceError('Check the saved Staging request first.', 'recovery_unavailable');
    const strict = mode !== 'result';
    if (operation.workerURL !== this.workerURL)
      throw new ProServiceError("This transcription is not available for recovery here.", "recovery_unavailable");
    const key = this.sessionKey(recording, operation);
    if (!strict && await this.store.getItemAsync(key + ".confirmed-stop") === operation.accountScope)
      return { state: "CANCELLED" };
    const raw = await this.store.getItemAsync(key);
    const session: Session | null = raw ? JSON.parse(raw) : null;
    if (!session || session.operation !== operation.id || session.scope !== operation.accountScope ||
        session.routerBaseUrl !== this.routerURL || !/^tx_[A-Za-z0-9_-]+$/.test(session.sessionId) ||
        typeof session.controlCapability !== "string" || session.controlCapability.length < 16)
      throw new ProServiceError("The original session could not be verified. Your audio was not sent again.", "recovery_unavailable");
    if (strict && (!/^tx_[A-Za-z0-9_-]{32}$/.test(session.sessionId) ||
        typeof operation.identifySpeakers !== 'boolean' || !operation.accountScope ||
        !/^[A-Za-z0-9._~-]+$/.test(session.controlCapability)))
      throw new ProServiceError("The saved session is incomplete. Keep your recording.", "recovery_unavailable");
    if (!Number.isSafeInteger(session.controlExpiresAt) || session.controlExpiresAt * 1000 <= Date.now() + (strict ? 5000 : 0))
      throw new ProServiceError("Permission to check the original transcription has expired. Your recording stays on this device.", "control_expired");
    signal?.throwIfAborted();
    try {
      const status = await this.status(session, signal);
      if (!strict || status.state !== 'CLEANED' || status.transcriptAvailability !== 'removed')
        this.assertNotExpiredReceipt(status.state);
      if (strict) {
        signal?.throwIfAborted();
        const proPhase = classifyProStatus(status, operation.sourceBytes);
        if (!proPhase || await this.store.getItemAsync(key) !== raw)
          throw new ProServiceError("The service could not verify this saved transcription.", "recovery_unavailable");
        const stillAuthorized = () => {
          signal?.throwIfAborted();
          if (session.controlExpiresAt * 1000 <= Date.now() + 5000)
            throw new ProServiceError("Permission to check this transcription has expired.", "control_expired");
        };
        stillAuthorized();
        if (proPhase === 'ready' && mode === 'save') {
          const result = await this.readResult(operation, recording, { session, status }, signal);
          if (await this.store.getItemAsync(key) !== raw)
            throw new ProServiceError("The saved session changed. Reopen the recording.", "recovery_unavailable");
          stillAuthorized();
          return result;
        }
        const ambiguous = proPhase === 'unconfirmed' || proPhase === 'protected';
        const diagnostic = ambiguous ? diagnosticFromObservation(operation, session, status, Date.now()) : undefined;
        const state = proPhase === 'ready' ? 'RESULT_READY' : proPhase === 'protected' ? 'PROTECTED'
          : proPhase === 'cleanup' ? 'CLEANUP_PENDING' : proPhase === 'removed' ? 'RESULT_REMOVED'
          : proPhase === 'unavailable' ? 'RESULT_UNAVAILABLE' : status.state;
        return { state, proPhase,
          ...(ambiguous ? { handoffUnconfirmed: true as const } : {}),
          ...(diagnostic ? { localHandoffDiagnostic: diagnostic } : {}) };
      }
      if (status.state === "CANCELLED" && (!this.allowHandoffStop || !operation.identifySpeakers)) await this.rememberStopped(operation, recording);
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
    if (this.allowHandoffStop && operation.identifySpeakers && status.state === "CANCELLED") {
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

  /** Only for a newly persisted iPhone intent. A saved session is never a transfer grant. */
  async sendNewRecording(
    operation: ProOperation, recording: string, file: Blob, hash: () => Promise<string>,
    signal: AbortSignal | undefined, beforeTransfer: () => Promise<void>,
  ): Promise<TranscriptionResult> {
    signal?.throwIfAborted();
    if (file.size !== operation.sourceBytes || !file.size || file.size > PRO_SOURCE_LIMIT)
      throw new Error("The source is unavailable or has changed.");
    const key = this.sessionKey(recording, operation);
    if (await this.store.getItemAsync(key) !== null || this.recoveries.has(key))
      throw new ProServiceError("Check the saved transcription before continuing.", "recovery_unavailable");
    this.requireRoute(operation);
    const digest = this.privateRoute ? await hash() : undefined;
    if (this.recoveries.has(key) || await this.store.getItemAsync(key) !== null || this.recoveries.has(key))
      throw new ProServiceError("This recording already has a request.", "recovery_unavailable");
    signal?.throwIfAborted();
    const task = this.reserve(operation, recording, signal, true, digest);
    this.recoveries.set(key, task);
    const session = await task.finally(() => this.recoveries.delete(key));
    const check = () => this.readExistingOperation(operation, recording, signal, 'status');
    // A repeated key might already have been used. Observe it without issuing a PUT.
    if (session.decision !== 'created' || session.state !== 'RESERVED') return check();
    if (file.size > session.maxBytes) throw new Error("This source exceeds the service limit.");
    const observation = await check();
    if (observation.proPhase !== 'reserved') return observation;
    const sha256 = digest ?? await hash();
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error("Could not verify the recording.");
    if (this.deviceVoice && operation.identifySpeakers)
      await this.store.setItemAsync(key + ".voice-source",
        [operation.accountScope, session.sessionId, sha256].join("/")).catch(() => undefined);
    await beforeTransfer();
    signal?.throwIfAborted();
    if (await this.store.getItemAsync(key) !== JSON.stringify(session) ||
        Math.min(session.uploadExpiresAt, session.controlExpiresAt) * 1000 <= Date.now() + 5000)
      throw new ProServiceError("Upload permission changed. Check this transcription again.", "recovery_unavailable");
    signal?.throwIfAborted();
    await this.uploadFile(this.path(session) + "/upload", file, {
      Authorization: `Bearer ${session.uploadCapability}`,
      "Content-Type": "audio/mp4", "Content-Length": String(file.size), "X-Content-SHA256": sha256,
    }, signal);
    return check();
  }

  async upload(
    operation: ProOperation,
    recording: string,
    file: Blob,
    hash: () => Promise<string>,
    signal?: AbortSignal,
    onTransfer?: () => void,
  ) {
    if (file.size !== operation.sourceBytes || file.size > PRO_SOURCE_LIMIT)
      throw new Error("This source exceeds 512 MiB or has changed.");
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
  }

  /** User-confirmed abandonment, not a retry. Never reserve, upload or replay here. */
  async stopUnconfirmedSpeakerHandoff(operation: ProOperation, recording: string, signal: AbortSignal): Promise<TranscriptionResult> {
    const saved = await this.store.getItemAsync(this.sessionKey(recording, operation));
    const session: Session | null = saved ? JSON.parse(saved) : null;
    if (!this.allowHandoffStop || !operation.identifySpeakers || operation.workerURL !== this.workerURL || !session ||
        session.operation !== operation.id || session.scope !== operation.accountScope ||
        session.routerBaseUrl !== this.routerURL || !/^tx_[A-Za-z0-9_-]+$/.test(session.sessionId) ||
        !Number.isSafeInteger(session.controlExpiresAt) || session.controlExpiresAt * 1000 <= Date.now() + 5000)
      throw new ProServiceError("Check the original operation’s status again before stopping it.", "stop_unavailable");
    const current = await this.status(session, signal);
    this.assertNotExpiredReceipt(current.state);
    // The screen may have been open at the confirmation dialog while work advanced.
    // A completed result follows the ordinary read/persist-before-cleanup path.
    if (current.state !== "QUEUED" || current.failureCode !== "edge_submit_uncertain")
      return this.readResult(operation, recording, {session, status: current}, signal);
    signal.throwIfAborted();
    const response = await this.request(this.path(session) + "/cancel", {
      method: "POST", headers: { Authorization: `Bearer ${session.controlCapability}` }, signal,
    });
    if ((await response.json()).state !== "CANCELLED")
      throw new ProServiceError("The service has not confirmed cancellation. Check status before starting again.", "stop_unconfirmed");
    await this.rememberStopped(operation, recording);
    return { state: "CANCELLED" };
  }

  async cleanup(operation: ProOperation, recording: string, existingOnly = false) {
    this.requireRoute(operation);
    if (this.privateRoute && !existingOnly)
      throw new ProServiceError('Use the original saved request for cleanup.', 'recovery_unavailable');
    const key = this.sessionKey(recording, operation);
    const saved = await this.store.getItemAsync(key);
    if (!saved) return;
    let session: Session = JSON.parse(saved);
    if (
      session.operation !== operation.id ||
      session.scope !== operation.accountScope ||
      session.routerBaseUrl !== this.routerURL ||
      operation.workerURL !== this.workerURL
    )
      throw new Error("Invalid cleanup binding.");
    if (existingOnly && (!Number.isSafeInteger(session.controlExpiresAt) ||
        !/^tx_[A-Za-z0-9_-]+$/.test(session.sessionId) || typeof session.controlCapability !== 'string' ||
        session.controlCapability.length < 16 || await this.store.getItemAsync(key) !== saved))
      throw new ProServiceError("Original cleanup could not be verified.", "recovery_unavailable");
    if (session.controlExpiresAt * 1000 <= Date.now() + 5000) {
      if (existingOnly) throw new ProServiceError("Verified original remains saved; remote cleanup could not be confirmed.", "control_expired");
      session = await this.session(operation, recording, undefined, true);
    }
    if (session.state !== "CLEANED") {
      try {
        await this.request(this.path(session) + "/cleanup", {
          method: "POST",
          headers: { Authorization: `Bearer ${session.controlCapability}` },
        });
      } catch (error) {
        if (
          existingOnly || !(error instanceof ProServiceError) ||
          error.code !== "authorization"
        )
          throw error;
        session = await this.session(operation, recording, undefined, true);
        if (session.state !== "CLEANED")
          await this.request(this.path(session) + "/cleanup", {
            method: "POST",
            headers: { Authorization: `Bearer ${session.controlCapability}` },
          });
      }
    }
    if (existingOnly && await this.store.getItemAsync(key) !== saved)
      throw new ProServiceError("The original session changed. Reopen the recording.", "recovery_unavailable");
    if (this.deviceVoice) await this.store.deleteItemAsync(key + ".voice-source");
    await this.store.deleteItemAsync(key);
  }
}
