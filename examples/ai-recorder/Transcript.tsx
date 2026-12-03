import { runRecordingSubmit } from './recordingSubmit';
import { assertServiceAllowed } from './serviceEnvironment';
import { useTranscriptUnloadGuard } from './recorderConfirm';
import { confirmRecorderAction } from './recorderConfirm';
import { DraftSummary } from './DraftSummary';
import { SavedRecordingSummary, TranscriptSummary } from './TranscriptSummary';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { recordingDurationMillis, supportsProUpload } from './NativeUpload';
import { SafeAreaView } from 'react-native-safe-area-context';
import { readTranscriptSidecar, transferTranscript } from './transcriptTransfer';
import { randomUUID } from 'expo-crypto';
import { draftTranscriptMarkdown, transcriptMarkdown } from './transcriptExport';
import { File } from './recorderFiles';
import * as SecureStore from './credentialStore';
import { AppHeader } from './ui/AppChrome';
import { ActionButton } from './ui/ActionButton';
import { RecorderGlyph } from './ui/RecorderGlyph';
import { canEditTranscript, canLeaveTranscript } from './ui/navigation';
import { useTheme } from './ui/theme';
import { draftEditorIsBundled, createDraftDocument } from './draftDocumentStore';
import { draftText } from './draftDocumentModel';
import { RecorderDraftHost } from './RecorderDraftHost';

import { initialService, clientForService, clientForOperation, selectedService, hashRecording } from './ProAccess';
import { openAIAccess } from './OpenAIAccess';
import { openAIMaxBytes } from './OpenAIClient';
import { services, serviceForWorker, type ServiceId } from './ServiceConfig';
import { ProServiceError, type ProOperation } from './ProClient';
import { readableSpeakerTranscript } from './speakerTranscript';
import { completedSpeakerOutcome, identificationNotice, persistTranscriptCompletion, readCommittedTranscript, parseSpeakerResult, type CompletedTranscript, type SpeakerResult } from './transcriptCompletion';
import { connectGateway, gatewayAvailable, GuestSpeakerUnavailable, requestGuestJob, restoreGateway } from './GatewayConnection';
import { freeRecordingLimit, readFreeOperation, type FreeOperation, type LegacyFreeOperation } from './GatewayGuest';
import { InnoSageTranscriptAction, RetranscribeAction, SpeakerIdentificationNotice } from './ui/InnoSageTranscriptAction';
import { KnownServiceFailure, readOperationWithDeadline, statusRecoveryMessage } from './operationRecovery';
import { readSavedRecordingSummary, readSavedTranscriptEdit, type RecordingDocumentDestination } from './savedRecordingDocuments';
import { knownRecordingDuration, recordingDate, recordingDayLabel, recordingTimeLabel, type RecordingSummary } from './ui/recording-display';
import { DeviceVoiceReader } from './DeviceVoiceScreens';
import { deviceProfilesEnabled } from './DeviceVoice';
import { transcriptReaderBlocks } from './ui/document-content';
import { publicStore } from './ReleaseMode';
import { recordingDeletionPending } from './recordingDeletion';

const supportsPro = supportsProUpload && !publicStore;
type Job = { state: string; handoffUnconfirmed?: true; transcript?: string; speakerLabeling?: SpeakerResult };
type StoredProOperation = ProOperation & { authorizationDeniedBeforeUpload?: true };
const stateLabels: Record<string, string> = {
  RESERVED: 'Ready to upload', UPLOADING: 'Uploading', STAGED: 'Preparing audio',
  QUEUED: 'Queued', PROCESSING: 'Transcribing', COMPLETED: 'Complete',
  FAILED: 'Transcription failed', CANCELLED: 'Cancelled', CLEANED: 'Expired', EXPIRED: 'Expired',
};
const pending = new Set(['UPLOADING', 'STAGED', 'QUEUED', 'PROCESSING']);
const terminal = new Set(['FAILED', 'CANCELLED', 'CLEANED', 'EXPIRED']);
const speakerUnavailable = (error: unknown) => error instanceof GuestSpeakerUnavailable ||
  (error instanceof ProServiceError && error.code === 'speaker_unavailable');

import { saveRecordingText as saveText } from './saveRecordingText';

type TranscriptProps = {
  recording: File;
  recordingTitle: string;
  onCopyRecording: (plainRevision?: string) => Promise<void>;
  editCopy?: boolean;
  recordingSummary?: RecordingSummary;
  backLabel?: string;
  onClose: () => void;
  initialDocument?: RecordingDocumentDestination;
};

export function Transcript({ initialDocument, ...props }: TranscriptProps) {
  return initialDocument === 'summary' && !publicStore ? <SavedRecordingSummary {...props} /> : <RecordingTranscript {...props} />;
}

function RecordingTranscript({ onCopyRecording, editCopy, recording, recordingTitle, recordingSummary, backLabel = 'Back to library', onClose }: TranscriptProps) {
  const { palette, spacing, typography } = useTheme();
  const [connecting, setConnecting] = useState(true);
  const [freeOperation, setFreeOperation] = useState<FreeOperation | LegacyFreeOperation>();
  const [operation, setOperation] = useState<string>();
  const [paidOperation, setPaidOperation] = useState<ProOperation>();
  const [service, setService] = useState<ServiceId>(initialService);
  const [serviceReady, setServiceReady] = useState(false);
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [earlierServiceJob, setEarlierServiceJob] = useState(false);
  const isOpenAI = service === 'openai';
  const proClient = isOpenAI ? undefined : clientForService(service);
  const [unsavedOpenAI, setUnsavedOpenAI] = useState<string>();
  const [openAIConfigured, setOpenAIConfigured] = useState(false);
  const [usePro, setUsePro] = useState(false);
  const [proAvailable, setProAvailable] = useState(false);
  const [proDenied, setProDenied] = useState(false);
  const submission = useRef<AbortController | null>(null);
  const [identifySpeakers, setIdentifySpeakers] = useState(false);
  const [job, setJob] = useState<Job>();
  const [{ text: message, tone }, setFeedback] = useState<{ text: string; tone: 'info' | 'error' | 'success' }>({
    text: '', tone: 'info',
  });
  const setMessage = useCallback((text: string, tone: 'info' | 'error' | 'success' = 'error') => {
    setFeedback({ text, tone });
  }, []);
  const [busy, setBusy] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [cancellingStalled, setCancellingStalled] = useState(false);
  const cancelAttempt = useRef<AbortController | null>(null);
  const restoreLifetime = useRef<AbortController | null>(null);
  const statusRead = useRef<{ controller: AbortController; result: Promise<Job> } | null>(null);
  const manualStatusCheck = useRef(false);
  const [statusUnknown, setStatusUnknown] = useState(false);
  const [summaryLocked, setSummaryLocked] = useState(false);
  const [draft, setDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  useTranscriptUnloadGuard(dirty || busy || summaryLocked || !!unsavedOpenAI);
  const seededRevision = useRef(false);
  const [revisionReadFailed, setRevisionReadFailed] = useState(false);
  const [revisionOnly, setRevisionOnly] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const hasDraftEditor = useMemo(draftEditorIsBundled, []);
  const [draftDocument, setDraftDocument] = useState<Awaited<ReturnType<typeof createDraftDocument>>>();
  const [editingDraft, setEditingDraft] = useState(false);
  const [editingReader, setEditingReader] = useState(false);
  const [showSummaryTools, setShowSummaryTools] = useState(false);
  const [showSavedSummary, setShowSavedSummary] = useState(false);
  const [summaryAvailable, setSummaryAvailable] = useState(false);
  const beforeEdit = useRef('');
  const [draftRevision, setDraftRevision] = useState(0);
  const showDraftEditor = hasDraftEditor && (!publicStore || draftRevision > 0);
  const needsPlainCopy = draftRevision > 0 && !hasDraftEditor;
  const exportPending = useRef(false);
  const android = Platform.OS === 'android';
  const ios = Platform.OS === 'ios';
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= 1.3;
  const recordingUri = recording.uri;
  const original = new File(recording.parentDirectory, recording.name + '.original.txt');
  const summaryFile = new File(recording.parentDirectory, recording.name + '.summary.json');
  const revision = new File(recording.parentDirectory, recording.name + '.revision.txt');
  const speakerFile = new File(recording.parentDirectory, recording.name + '.speakers.json');
  const operationKey = 'transcription.' + recording.name;
  const completionFiles = {
    assertRecordingAvailable: () => {
      if (!recording.exists || recordingDeletionPending(recording)) {
        throw new KnownServiceFailure('The recording is being deleted or is no longer available.');
      }
    },
    readOriginal: async () => original.exists ? original.text() : undefined,
    readSpeakers: async () => {
      if (!speakerFile.exists) return;
      try { return parseSpeakerResult(JSON.parse(await speakerFile.text())); } catch { return; }
    },
    writeOriginal: (text: string) => saveText(original, text),
    writeSpeakers: async (speakers: SpeakerResult | undefined) => {
      if (speakers) await saveText(speakerFile, JSON.stringify(speakers));
      else if (speakerFile.exists) await speakerFile.delete();
    },
  };
  const committedResult = () => readCommittedTranscript(original.uri, completionFiles);

  async function showCompletion(committed: CompletedTranscript) {
    if (!seededRevision.current) {
      try {
        const { document, revisionNumber, text: savedRevision } = await readSavedTranscriptEdit(recording);
        // Once editors can accept input, even a replay with a clean draft cannot reseed the view.
        if (!seededRevision.current) {
          seededRevision.current = true;
          setDraftDocument(document);
          setDraftRevision(revisionNumber);
          setRevisionReadFailed(false);
          const text = savedRevision ?? readableSpeakerTranscript(committed.transcript, committed.speakerLabeling?.transcript);
          setDraft(text);
          if (editCopy && revisionNumber === 0) {
            beforeEdit.current = text;
            setEditingReader(true);
          }
        }
      } catch {
        if (!seededRevision.current) {
          setRevisionReadFailed(true);
          setMessage('The original is saved. Reopen this recording to recover its saved revision before editing.');
        }
      }
    }
    // Reaching a durable local completion is sufficient to release the in-memory OpenAI retry lock.
    setUnsavedOpenAI(undefined);
    setJob(committed);
  }

  useEffect(() => {
    const lifetime = new AbortController();
    restoreLifetime.current = lifetime;
    let active = true;
    async function restore() {
      let originalFailure: unknown;
      const committed = await committedResult().catch(error => { originalFailure = error; return undefined; });
      if (!active) return;
      if (committed) {
        await showCompletion(committed);
      } else {
        // Older recordings can retain a committed edit after losing their original.
        // Open the edit without contacting a service or synthesizing an original.
        try {
          const edit = await readSavedTranscriptEdit(recording);
          if (!active) return;
          if (edit.text !== undefined) {
            setDraftDocument(edit.document);
            setDraft(edit.text);
            setRevisionOnly(true);
            return;
          }
        } catch {
          if (active) {
            setRevisionOnly(true);
            setRevisionReadFailed(true);
            setMessage('The saved revision could not be read. Reopen this recording to retry.');
          }
          return;
        }
      }
      if (originalFailure) throw originalFailure;
      if (publicStore && committed) {
        setServiceReady(true);
        return;
      }
      const savedOperation = await SecureStore.getItemAsync(operationKey);
      // Persisted jobs take precedence over the new-job preference, including old Free UUIDs.
      const saved = savedOperation?.startsWith('{') ? JSON.parse(savedOperation) : savedOperation;
      const paid: StoredProOperation | undefined = saved?.lane === 'pro' ? saved : undefined;
      const free = saved && saved.lane !== 'openai' && !paid ? readFreeOperation(saved) : undefined;
      if (publicStore && saved && (free?.service !== 'production' || free.identifySpeakers)) {
        if (!active) return;
        setEarlierServiceJob(true);
        setMessage('This unfinished transcription belongs to an earlier service or build. You can transcribe a copy with Production Free.', 'info');
        return;
      }
      const restoredService = paid ? serviceForWorker(paid.workerURL) : free ? free.service
        : saved?.lane === 'openai' ? 'openai' : await selectedService();
      if (!active) return;
      if (saved) {
        setIdentifySpeakers(free?.identifySpeakers ?? saved.identifySpeakers);
        setOperation(free?.id ?? saved.id);
      }
      assertServiceAllowed(restoredService);
      setService(restoredService);
      setPaidOperation(paid);
      setFreeOperation(free);
      setUsePro(!!paid);
      if (!committed && paid?.authorizationDeniedBeforeUpload === true) {
        setJob({ state: 'FAILED' });
        setProDenied(true);
        setMessage('Pro authorization is unavailable or expired. Check your API key.');
      }
      if (committed) {
        setServiceReady(true);
        if (paid) cleanupCompleted(paid, lifetime.signal);
        return;
      }
      if (restoredService === 'openai') {
        const configured = await openAIAccess.profile();
        if (active) { setOpenAIConfigured(configured); setServiceReady(true); }
      } else {
        const profile = supportsPro ? await clientForService(restoredService).profile() : undefined;
        if (active) {
          setProAvailable(!!profile);
          setUsePro(!!paid || (!saved && !!profile));
          setServiceReady(true);
        }
      }
    }
    void restore().catch(error => {
      if (active) setMessage(error instanceof Error && error.message === 'The original transcript needs recovery. It has not been changed.'
        ? error.message : 'Could not connect. Retry when online.');
    })
      .finally(() => { if (active) setConnecting(false); });
    return () => {
      active = false;
      lifetime.abort();
      cancelAttempt.current?.abort();
      submission.current?.abort();
      statusRead.current?.controller.abort();
    };
  }, [operationKey, restoreAttempt]);

  async function fetchJob(free: FreeOperation | LegacyFreeOperation | undefined, upload: boolean, signal: AbortSignal | undefined, paid: ProOperation | undefined, onTransfer?: () => void): Promise<Job> {
    if (paid) {
      if (publicStore || (upload && !supportsPro)) throw new Error('Pro uploads are unavailable on this device.');
      const operationClient = clientForOperation(paid);
      return upload
        ? await operationClient.upload(paid, recording.name, recording, () => hashRecording(recording, signal), signal, onTransfer)
        : await operationClient.read(paid, recording.name, signal);
    }
    if (!free) throw new KnownServiceFailure('Could not recover this recording’s Free operation.');
    const guest = await restoreGateway(free).catch(() => {
      throw new KnownServiceFailure('Could not restore Free access for this recording’s original operation.');
    });
    signal?.throwIfAborted();
    return requestGuestJob(guest, { ...free, accountScope: guest.accountScope }, upload ? recording : undefined, signal);
  }

  function cleanupCompleted(paid: ProOperation, lifetime: AbortSignal | undefined) {
    void clientForOperation(paid).cleanup(paid, recording.name).catch(() => {
      if (!lifetime?.aborted) setMessage('Saved locally. Service cleanup will retry when reopened.', 'info');
    });
  }

  async function finishObservation(result: Job, free: FreeOperation | LegacyFreeOperation | undefined, paid: ProOperation | undefined, signal: AbortSignal | undefined) {
    signal?.throwIfAborted();
    const lifetime = restoreLifetime.current?.signal;
    if (result.state === 'COMPLETED') {
      result = { ...result, speakerLabeling: completedSpeakerOutcome((paid ?? free)?.identifySpeakers === true, result.speakerLabeling) };
    }
    const local = await persistResult(result);
    if (paid && result.state === 'COMPLETED') cleanupCompleted(paid, lifetime);
    return local;
  }

  async function request(free: FreeOperation | LegacyFreeOperation | undefined, upload: boolean, signal: AbortSignal | undefined, paid: ProOperation | undefined, onTransfer?: () => void) {
    const result = await fetchJob(free, upload, signal, paid, onTransfer);
    return finishObservation(result, free, paid, signal);
  }

  async function persistResult(result: Job): Promise<Job> {
    // When a previous screen finished saving and cleaning up the same operation,
    // its local receipt takes precedence over a remote terminal status.
    const committed = result.state === 'COMPLETED'
      ? await persistTranscriptCompletion(original.uri, completionFiles, { state: 'COMPLETED', transcript: result.transcript, speakerLabeling: result.speakerLabeling })
      : terminal.has(result.state) ? await committedResult() : undefined;
    if (committed) {
      await showCompletion(committed);
      return committed;
    }
    setJob(current => current?.state === 'COMPLETED' ? current : result);
    return result;
  }

  const complete = job?.state === 'COMPLETED';
  const operationEnded = terminal.has(job?.state ?? '');
  useEffect(() => {
    if (publicStore || !complete || summaryLocked) return;
    let current = true;
    void readSavedRecordingSummary(recording).then(
      saved => { if (current) setSummaryAvailable(!!saved); },
      () => { if (current) setSummaryAvailable(false); },
    );
    return () => { current = false; };
  }, [complete, recordingUri, summaryLocked]);
  async function readCommittedRevision() {
    if (revisionReadFailed) throw new Error('The saved transcript is not ready.');
    return (await readSavedTranscriptEdit(recording)).text;
  }
  function readStatus() {
    // Checking now can reuse a poll already reading this recording's operation.
    if (statusRead.current && !statusRead.current.controller.signal.aborted) return statusRead.current;
    const controller = new AbortController();
    const result = readOperationWithDeadline(
      signal => fetchJob(freeOperation, false, signal, paidOperation), controller.signal,
    ).then(observation => finishObservation(observation, freeOperation, paidOperation, controller.signal)).finally(() => {
      if (statusRead.current?.controller === controller) statusRead.current = null;
    });
    const read = { controller, result };
    statusRead.current = read;
    return read;
  }

  useEffect(() => {
    if ((!freeOperation && !paidOperation) || connecting || !serviceReady || busy || cancellingStalled || complete || statusUnknown || operationEnded) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const { controller, result } = readStatus();
      try {
        const observation = await result;
        if (active && !controller.signal.aborted && pending.has(observation.state)) timer = setTimeout(poll, 3000);
      } catch (error) {
        if (active && !controller.signal.aborted && !manualStatusCheck.current) {
          const denied = speakerUnavailable(error);
          if (denied) setJob({ state: 'FAILED' });
          setStatusUnknown(!denied);
          setMessage(statusRecoveryMessage(error));
        }
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [freeOperation, connecting, serviceReady, busy, cancellingStalled, complete, paidOperation, statusUnknown, operationEnded]);

  async function checkOperationStatus() {
    if ((!freeOperation && !paidOperation) || busy || submission.current || cancelAttempt.current || manualStatusCheck.current) return;
    manualStatusCheck.current = true;
    setCheckingStatus(true);
    setMessage('');
    const { controller, result } = readStatus();
    try {
      const observation = await result;
      if (controller.signal.aborted) return;
      setStatusUnknown(false);
      if (observation.handoffUnconfirmed) {
        setMessage('The service still cannot confirm the upload handoff.', 'info');
      } else if (pending.has(observation.state)) {
        const message = observation.state === 'QUEUED'
          ? 'Still queued. You can return to the recording and check again later.'
          : 'Still in progress. You can return to the recording and check again later.';
        setMessage(message, 'info');
      } else if (observation.state === 'COMPLETED') {
        setMessage('Transcript recovered from the same operation.', 'success');
      } else if (observation.state === 'RESERVED') {
        setMessage('This operation is ready to retry.', 'info');
      } else {
        setMessage('This operation has ended.');
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const denied = speakerUnavailable(error);
      if (denied) setJob({ state: 'FAILED' });
      setStatusUnknown(!denied);
      setMessage(statusRecoveryMessage(error));
    } finally {
      manualStatusCheck.current = false;
      if (!controller.signal.aborted) setCheckingStatus(false);
    }
  }

  function confirmCancelStalled() {
    confirmRecorderAction(
      'Cancel this transcription?',
      'The service will discard its uploaded copy. The original recording stays in Library and you can start another transcription.',
      'Cancel transcription', () => { void cancelStalled(); }, 'Keep transcription', true,
    );
  }

  async function cancelStalled() {
    if (!paidOperation || !job?.handoffUnconfirmed || busy || submission.current || cancelAttempt.current || manualStatusCheck.current) return;
    const controller = new AbortController();
    cancelAttempt.current = controller;
    statusRead.current?.controller.abort();
    setCancellingStalled(true);
    setMessage('');
    let sent = false;
    try {
      await readOperationWithDeadline(signal =>
        clientForOperation(paidOperation).cancelStalled(paidOperation, recording.name, signal, () => {
          sent = true;
          submission.current = controller;
          setBusy(true);
        }), controller.signal);
      setJob({ state: 'CANCELLED' });
      setStatusUnknown(false);
      setMessage('Transcription cancelled. The original recording stays in Library.', 'info');
    } catch (error) {
      if (controller.signal.aborted) return;
      setMessage(error instanceof ProServiceError ? error.message : sent
        ? 'Cancellation could not be confirmed. Check this operation again before starting a new one.'
        : 'Could not check this operation before cancelling. Check its status and try again.');
    } finally {
      if (cancelAttempt.current === controller) {
        cancelAttempt.current = null;
        if (!controller.signal.aborted) setCancellingStalled(false);
      }
      if (sent) {
        submission.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }

  async function submit() {
    try {
      if (!await runRecordingSubmit(operationKey, operation, submitCurrent)) {
        setMessage('This recording already has a transcription in another tab. Checking its saved status.', 'info');
        setRestoreAttempt(value => value + 1);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not open the saved transcription.');
    }
  }
  async function submitCurrent() {
    if (connecting || !serviceReady || submission.current || busy) return;
    if (publicStore && (service !== 'production' || usePro || identifySpeakers)) return;
    if (!supportsPro && (usePro || (service === 'production' && !gatewayAvailable('production')))) return;
    const terminalJob = !!job && terminal.has(job.state);
    if (isOpenAI ? !openAIConfigured && !unsavedOpenAI
      : statusUnknown || (!!operation && job?.state !== 'RESERVED' && !terminalJob)) return;
    const startingPro = !isOpenAI && usePro && (!operation || terminalJob);
    setBusy(true);
    setMessage('');
    const controller = new AbortController();
    submission.current = controller;
    let openAIRequestStarted = false;
    let serviceRequestStarted = false;
    let freshPaid: ProOperation | undefined;
    let paidTransferStarted = false;
    try {
      const alreadySaved = await committedResult();
      if (alreadySaved) {
        await showCompletion(alreadySaved);
        return;
      }
      if (isOpenAI) {
        if (recording.size <= 0 || recording.size >= openAIMaxBytes) {
          throw new Error('Choose a non-empty M4A recording smaller than 25 MB.');
        }
        const id = operation ?? randomUUID();
        await SecureStore.setItemAsync(operationKey, JSON.stringify({ id, identifySpeakers: false, lane: 'openai' }));
        setOperation(id);
        openAIRequestStarted = !unsavedOpenAI;
        const transcript = unsavedOpenAI ?? await openAIAccess.transcribe(recording, controller.signal);
        setUnsavedOpenAI(transcript);
        try {
          await persistResult({ state: 'COMPLETED', transcript });
        } catch {
          throw new Error('Transcription is ready. Retry saving before closing this screen.');
        }
        setUnsavedOpenAI(undefined);
        return;
      }
      let paid = terminalJob ? undefined : paidOperation;
      let free: FreeOperation | undefined;
      if (startingPro) {
        if (!supportsPro) throw new Error('Pro uploads are unavailable on this device.');
        if (!proClient) throw new Error('Pro is not configured for this build.');
        const profile = await proClient.profile();
        if (!profile) throw new Error('Configure your InnoSage Pro API key first.');
        const accountScope = await proClient.identity(profile.key, controller.signal);
        controller.signal.throwIfAborted();
        paid = { lane: 'pro', id: `recorder-transcription-v2-${Math.floor(Date.now() / 1000) + 86400}-${randomUUID()}`,
          identifySpeakers, workerURL: proClient.workerURL, accountScope, sourceBytes: recording.size };
        freshPaid = paid;
      } else if (!paid) {
        if (!gatewayAvailable(service)) throw new KnownServiceFailure('Free transcription is unavailable for this environment in this build.');
        const sizeLimit = freeRecordingLimit(recording.size);
        if (sizeLimit) throw new KnownServiceFailure(sizeLimit);
        const limit = freeRecordingLimit(recording.size, await recordingDurationMillis(recording).catch(() => undefined));
        if (limit) throw new KnownServiceFailure(limit);
        const existing = terminalJob ? undefined : freeOperation;
        const guest = existing ? await restoreGateway(existing) : await connectGateway(service);
        controller.signal.throwIfAborted();
        free = { lane: 'free', id: existing?.id ?? randomUUID(), identifySpeakers: existing?.identifySpeakers ?? identifySpeakers,
          service: guest.service, accountScope: guest.accountScope };
      }
      const next = paid ?? free;
      if (!next) throw new KnownServiceFailure('Could not recover the transcription operation.');
      await SecureStore.setItemAsync(operationKey, JSON.stringify(next));
      setPaidOperation(paid);
      setFreeOperation(free);
      setOperation(next.id);
      setJob({ state: 'RESERVED' });
      if (startingPro) setProDenied(false);
      controller.signal.throwIfAborted();
      const timeout = paid ? undefined : setTimeout(() => controller.abort(), 60_000);
      try {
        serviceRequestStarted = true;
        await request(free, true, controller.signal, paid, () => { paidTransferStarted = true; });
        setStatusUnknown(false);
      } finally {
        clearTimeout(timeout);
      }
    } catch (error) {
      const failure = error instanceof Error ? error.message : undefined;
      const openAIDefinitiveFailure = !!failure && /^(OpenAI rejected this API key\.|Check that your OpenAI project key|Check your OpenAI project quota|OpenAI rejected the recording size\.|Choose a non-empty M4A recording|Enter an OpenAI Platform API key\.)/.test(failure);
      const knownServiceFailure = error instanceof KnownServiceFailure || error instanceof ProServiceError || !!failure && /^(This recording exceeds the supported file size\.|This recording or speaker identification is unavailable\.|This source exceeds 512 MiB or has changed\.|This source exceeds the service limit\.)/.test(failure);
      const proAuthorizationDenied = usePro && error instanceof ProServiceError && error.code === 'authorization';
      const mayOfferFreeAfterDenial = proAuthorizationDenied && startingPro && !paidTransferStarted;
      if (isOpenAI) {
        setStatusUnknown(false);
        setMessage(openAIRequestStarted && !openAIDefinitiveFailure
          ? 'OpenAI transcription may have completed, but its status cannot be checked here. Confirm before retrying to avoid duplicate submission; the original audio remains on this device.'
          : failure ?? 'Could not save the transcript.');
      } else {
        const mustRecoverPaid = proAuthorizationDenied && !mayOfferFreeAfterDenial;
        const uncertainOperation = serviceRequestStarted && (!knownServiceFailure || mustRecoverPaid);
        setStatusUnknown(uncertainOperation);
        if (uncertainOperation) {
          setMessage(mustRecoverPaid
            ? 'Pro authorization is unavailable or expired. Restore access and check the same operation before retrying.'
            : 'Connection interrupted. Status is unknown. Check this same operation before retrying; your original audio remains on this device.');
        } else setMessage(failure ?? 'Could not submit the recording.');
      }
      if (speakerUnavailable(error)) setJob({ state: 'FAILED' });
      if (mayOfferFreeAfterDenial) {
        if (freshPaid) {
          try {
            const denied: StoredProOperation = { ...freshPaid, authorizationDeniedBeforeUpload: true };
            await SecureStore.setItemAsync(operationKey, JSON.stringify(denied));
            setJob({ state: 'FAILED' });
            setProDenied(true);
          } catch {
            setMessage('Could not save the authorization result. Retry this operation when access is available.');
          }
        } else setProDenied(true);
      }
    } finally {
      if (submission.current === controller) submission.current = null;
      setBusy(false);
    }
  }

  async function save() {
    if (busy || !dirty || draft === beforeEdit.current || draftRevision > 0) return;
    setBusy(true);
    try {
      // A formatted document can also have been saved since this editor opened.
      if (await draftDocument?.recover()) {
        setMessage('The saved revision changed. Reopen the recording to edit it.');
        return;
      }
      await saveText(revision, draft);
      setDirty(false);
      setEditingReader(false);
      setMessage('Revision saved on this device.', 'success');
    } catch {
      setMessage('Could not save the revision.');
    } finally {
      setBusy(false);
    }
  }

  async function exportTranscript(saveFile: boolean) {
    if (busy || exportPending.current || summaryLocked || revisionReadFailed || dirty) return;
    exportPending.current = true;
    setBusy(true);
    setMessage('');
    try {
      const { filename, markdown } = await transcriptMarkdown(recordingTitle, recording.name, {
        readDraft: async () => {
          // The on-disk page can outlive a build's optional editor assets.
          if (!draftDocument) throw new Error();
          const snapshot = await draftDocument.recover();
          return snapshot && { text: draftTranscriptMarkdown(snapshot), revision: snapshot.revision };
        },
        readLegacy: () => readTranscriptSidecar(revision),
        readOriginal: async () => {
          const saved = await readCommittedTranscript(original.uri, {
            readOriginal: () => readTranscriptSidecar(original),
            readSpeakers: completionFiles.readSpeakers,
          });
          return saved && { text: saved.transcript, attribution: saved.speakerLabeling?.transcript };
        },
      });
      const result = await transferTranscript(filename, markdown, saveFile, recording.name);
      if (result === 'incomplete') setMessage('The destination may contain an incomplete file. Save again with a new filename, then check the last line.');
      if (result === 'occupied') setMessage('That document already contains data. Save again with a new filename.');
      if (result === 'saved') setMessage('Markdown file saved.', 'success');
    } catch {
      setMessage('Could not export the saved transcript. Check the saved revision and destination, then retry.');
    } finally {
      exportPending.current = false;
      setBusy(false);
    }
  }

  const copying = useRef(false);
  const [preparingCopy, setPreparingCopy] = useState(false);
  async function prepareCopy(plainRevision?: string) {
    if (copying.current || busy || summaryLocked || dirty || editingReader || showOriginal || showSummaryTools) return;
    copying.current = true;
    setPreparingCopy(true);
    try {
      await onCopyRecording(plainRevision);
    } catch {
      setMessage('Could not prepare the recording. Check available storage and try again.');
    } finally {
      copying.current = false;
      setPreparingCopy(false);
    }
  }
  const canGoBack = !preparingCopy && canLeaveTranscript(busy, summaryLocked, !!unsavedOpenAI);
  function requestClose() {
    if (copying.current || submission.current || !canGoBack) return;
    const goBack = () => {
      if (showSummaryTools) setShowSummaryTools(false);
      else if (showOriginal) setShowOriginal(false);
      else if (editingReader) {
        if (dirty) {
          setDraft(beforeEdit.current);
          setDirty(false);
        }
        setEditingReader(false);
      } else {
        cancelAttempt.current?.abort();
        statusRead.current?.controller.abort();
        onClose();
      }
    };
    if (dirty) {
      confirmRecorderAction('Discard unsaved revision?', 'Your saved transcript will not change.', 'Discard', goBack, 'Keep editing', true);
    } else goBack();
  }

  const canChooseSpeakers = !busy && (!operation || ['FAILED', 'CANCELLED', 'CLEANED', 'EXPIRED'].includes(job?.state ?? ''));
  const canUseFree = !isOpenAI && gatewayAvailable(service);
  const canChangeInnoSagePlan = canUseFree && canChooseSpeakers && (proAvailable || proDenied);
  const retryService = () => {
    setMessage('');
    setConnecting(true);
    setRestoreAttempt(attempt => attempt + 1);
  };
  const exportDisabled = busy || dirty || revisionReadFailed || summaryLocked;
  const hasSavedTranscriptEdit = !revisionReadFailed && (draftRevision > 0 || revision.exists);
  const exportActions = !publicStore ? <>
    {dirty ? <Text style={{ color: palette.muted }}>Save your revision to export it.</Text> : null}
    <ActionButton title="Share transcript (.md)" icon="share" disabled={exportDisabled}
      onPress={() => { void exportTranscript(false); }} />
    {android ? <ActionButton title="Save Markdown file" icon="download" variant="outlined" disabled={exportDisabled}
      onPress={() => { void exportTranscript(true); }} /> : null}
  </> : null;
  const input = { color: palette.onSurface, backgroundColor: palette.surfaceContainerLow, borderColor: palette.outline, borderWidth: 1, borderRadius: 10, padding: spacing.md };
  const originalText = job?.transcript ?? '';
  const identificationMessage = identificationNotice((paidOperation ?? freeOperation)?.identifySpeakers === true, job?.speakerLabeling);
  const readerText = showOriginal ? originalText
    : seededRevision.current ? draft : readableSpeakerTranscript(originalText, job?.speakerLabeling?.transcript);
  const plainReader = complete ? (<View style={{ gap: spacing.lg, marginVertical: spacing.lg }}>
                  {!readerText.trim() ? <Text style={[typography.body, { color: palette.onSurfaceVariant }]}>This revision is empty.</Text> : null}
                  {transcriptReaderBlocks(readerText).map((block, index) => (
                    <View key={index} style={{ gap: spacing.xs }}>
                      {block.timestamp ? <View style={{
                        alignSelf: 'flex-start',
                        backgroundColor: palette.tertiaryContainer,
                        paddingHorizontal: spacing.sm,
                        paddingVertical: 2,
                        borderRadius: 6,
                      }}>
                        <Text style={[typography.caption, { color: palette.onTertiaryContainer, fontWeight: '600', fontVariant: ['tabular-nums'] }]}>
                          {block.endTimestamp ? `${block.timestamp} – ${block.endTimestamp}` : block.timestamp}
                        </Text>
                      </View> : null}
                      {block.text ? <Text selectable style={[typography.body, { color: palette.onSurface }]}>{block.text}</Text> : null}
                    </View>
                  ))}
                </View>) : null;
  const numberedReader = deviceProfilesEnabled && !showOriginal
    ? <DeviceVoiceReader operation={paidOperation} restoring={connecting} recordingName={recording.name} uri={recording.uri}
        original={originalText} speakers={job?.speakerLabeling} hasSavedEdit={hasSavedTranscriptEdit}>{plainReader}</DeviceVoiceReader>
    : plainReader;
  const recordedOn = recordingDate(recordingSummary?.createdAt);
  const recordingMeta = recordedOn
    ? [recordingDayLabel(recordedOn, new Date()), recordingTimeLabel(recordedOn, 'minute')]
    : [];
  const readerMeta = [
    ...recordingMeta,
    editingReader ? undefined : complete ? 'Saved on this device' : knownRecordingDuration(recordingSummary?.durationSeconds),
  ].filter(Boolean).join(' · ');
  const screenTitle = showOriginal ? 'Original transcript'
    : editingReader ? 'Edit transcript' : showSummaryTools ? 'Summary setup'
      : !complete && operation ? 'Transcription status' : 'Transcript';
  const iosEditing = ios && editingReader;
  const openEditor = () => {
    if (showDraftEditor) setEditingDraft(true);
    else if (needsPlainCopy) confirmRecorderAction('Edit a plain-text copy?', 'A new recording in Library will hold your plain-text edits. The formatted revision stays with this recording.', 'Make copy', () => prepareCopy(draft));
    else {
      beforeEdit.current = draft;
      setMessage('');
      setEditingReader(true);
    }
  };
  const messageBackground = tone === 'success' ? palette.inverseSurface
    : tone === 'error' ? palette.errorContainer : palette.surfaceContainer;
  const messageInk = tone === 'success' ? palette.inverseOnSurface
    : tone === 'error' ? palette.onErrorContainer : palette.onSurface;
  const headerProps = iosEditing ? {
    leadingText: 'Cancel',
    confirmAction: {
      label: 'Save',
      accessibilityLabel: 'Save revision',
      onPress: () => { void save(); },
      disabled: busy || revisionReadFailed || !dirty,
    },
  } : {};
  return (
    <Modal onRequestClose={requestClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: palette.background }}>
        <AppHeader title={screenTitle} quietTitle onBack={requestClose}
          backLabel={iosEditing ? 'Cancel editing' : (showOriginal || editingReader || showSummaryTools) ? 'Back to transcript' : backLabel}
          backDisabled={!canGoBack}
          {...headerProps} />
        <KeyboardAvoidingView behavior={ios ? 'padding' : 'height'} style={{ flex: 1 }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: ios ? spacing.lg : spacing.xxl, gap: spacing.md }}>
          <Text accessibilityRole="header"
            style={[typography.title, { color: palette.onSurface }]}>{recordingTitle}</Text>
          {readerMeta ? <Text style={[typography.dayLabel, { color: palette.onSurfaceVariant }]}>{readerMeta}</Text> : null}
          {!canGoBack ? <Text accessibilityLiveRegion="polite" style={{ color: palette.onSurfaceVariant }}>Finish the current operation or save its result before leaving.</Text> : null}
          {!publicStore && ((!android && (complete || isOpenAI)) || (isOpenAI && !complete)) ? <View style={!android ? [styles.serviceCard, { backgroundColor: palette.surfaceContainer }] : { gap: spacing.xs }}>
            <Text style={{ color: palette.onSurface, fontWeight: '600' }}>{services[service].label}</Text>
            {isOpenAI ? <>
              <Text style={{ color: palette.onSurfaceVariant }}>Transcription sends this M4A recording directly to OpenAI Platform and uses your project quota.</Text>
              <Text style={{ color: palette.onSurfaceVariant }}>Limit: M4A under 25 MB.</Text>
            </> : null}
          </View> : null}
          {isOpenAI && !complete ? <Text style={{ color: palette.onSurfaceVariant }}>{operation ? 'This job keeps its original service.' : 'Change the default in Transcription service, then reopen this recording.'}</Text> : null}
          {message ? <View style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            backgroundColor: messageBackground,
            borderRadius: 12,
            borderCurve: 'continuous',
            paddingHorizontal: spacing.md,
            paddingVertical: spacing.sm,
          }}>
            {tone === 'success' || tone === 'error' ? (
              <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
                <RecorderGlyph name={tone === 'success' ? 'check' : 'error'} color={messageInk} />
              </View>
            ) : null}
            <Text accessibilityLiveRegion="polite" selectable style={[typography.body, { color: messageInk, flexShrink: 1 }]}>{message}</Text>
          </View> : null}
          {preparingCopy ? <Text accessibilityLiveRegion="polite" style={{ color: palette.text }}>Preparing recording…</Text> : complete ? (
            <>
              {showSummaryTools ? null : editingReader ? <>
                <Text accessibilityLiveRegion="polite" style={[typography.dayLabel, { color: dirty ? palette.onSurface : palette.muted, fontWeight: dirty ? '600' : '400' }]}>
                  {dirty ? 'Unsaved changes' : hasSavedTranscriptEdit ? 'Saved revision' : 'New revision'}
                </Text>
                <TextInput accessibilityLabel="Transcript text" multiline editable={!revisionReadFailed && canEditTranscript(showOriginal, busy)}
                  value={draft} onChangeText={value => { setDraft(value); setDirty(value !== beforeEdit.current); }}
                  style={[input, typography.body, { minHeight: ios ? 200 : 180, textAlignVertical: 'top' }]} />
                {!ios ? <ActionButton title="Save revision" icon="check" variant="primary" disabled={busy || revisionReadFailed || !dirty} onPress={save} /> : null}
              </> : <>
                {!publicStore && !showOriginal ? <RetranscribeAction disabled={busy || summaryLocked || preparingCopy} onPress={() => prepareCopy()} /> : null}
                {!publicStore && !showOriginal && identificationMessage ? <SpeakerIdentificationNotice message={identificationMessage} /> : null}
                {ios && !showOriginal ? (
                  <View style={{ flexDirection: largeText ? 'column' : 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                    <ActionButton
                      title={needsPlainCopy ? 'Edit a plain-text copy' : 'Edit transcript'}
                      variant="primary"
                      fullWidth={largeText}
                      disabled={busy || revisionReadFailed || (showDraftEditor && !draftDocument)}
                      onPress={openEditor}
                    />
                    <ActionButton
                      title="View original"
                      variant="tonal"
                      fullWidth={largeText}
                      disabled={busy}
                      onPress={() => setShowOriginal(true)}
                    />
                  </View>
                ) : null}
                {numberedReader}
                {!showOriginal ? <>
                  {!ios ? <>
                    <ActionButton title="View original" variant="text" fullWidth={false} disabled={busy} onPress={() => setShowOriginal(true)} />
                    <ActionButton title={needsPlainCopy ? 'Edit a plain-text copy' : 'Edit transcript'} variant="text" fullWidth={false}
                      disabled={busy || revisionReadFailed || (showDraftEditor && !draftDocument)}
                      onPress={openEditor} />
                  </> : null}
                  {!publicStore && summaryAvailable ? <ActionButton title="Open summary" icon="article" variant="text" fullWidth={false}
                    disabled={busy || summaryLocked}
                    onPress={() => { if (!exportPending.current) setShowSavedSummary(true); }} /> : null}
                  {!publicStore ? <ActionButton title={summaryAvailable ? 'Summary options' : 'Summarize'} variant="text" fullWidth={false}
                    disabled={busy || summaryLocked}
                    onPress={() => { if (!exportPending.current) setShowSummaryTools(true); }} /> : null}
                </> : null}
                {exportActions}
              </>}
              {!publicStore && showSummaryTools ? showDraftEditor ? <DraftSummary key={recordingUri} recordingUri={recordingUri} original={original}
                output={summaryFile} hasRevision={hasSavedTranscriptEdit} readRevision={readCommittedRevision}
                readRevisionWithId={async () => {
                  if (revisionReadFailed) throw new Error('The saved transcript is not ready.');
                  const saved = await readSavedTranscriptEdit(recording);
                  return saved.revisionNumber > 0
                    ? { text: saved.text ?? '', sourceRevision: saved.revisionNumber }
                    : { text: saved.text ?? '' };
                }}
                save={saveText} onLockChange={setSummaryLocked} /> : <TranscriptSummary original={original} hasRevision={hasSavedTranscriptEdit}
                readRevision={readCommittedRevision} output={summaryFile} save={saveText} onLockChange={setSummaryLocked}
                startOpen /> : null}
            </>
          ) : revisionOnly ? (
            <>
              {!revisionReadFailed ? <>
                <Text style={{ color: palette.muted }}>Saved edit on this device. The original transcript is unavailable.</Text>
                <Text selectable style={[typography.body, { color: palette.text }]}>{draft}</Text>
              </> : null}
              {exportActions}
            </>
          ) : earlierServiceJob ? (
            <RetranscribeAction earlierService disabled={busy || preparingCopy} onPress={() => prepareCopy()} />
          ) : isOpenAI ? (
            <>
              <Text style={{ color: palette.muted }}>M4A under 25 MB. OpenAI transcription uses your project quota. If the connection drops during submission, this app cannot check OpenAI job status; retrying may submit the recording again.</Text>
              {busy || connecting ? <ActivityIndicator color={palette.primary} accessibilityLabel="Connecting to OpenAI" /> : (openAIConfigured || unsavedOpenAI) ? (
                <ActionButton title={unsavedOpenAI ? 'Retry save' : operation ? 'Retry transcription' : 'Transcribe'} variant="primary" onPress={submit} />
              ) : (
                <Text style={{ color: palette.text }}>Verify and save your OpenAI API key in Transcription service.</Text>
              )}
            </>
          ) : (
            <InnoSageTranscriptAction
              serviceLabel={services[service].label}
              loading={connecting}
              serviceReady={serviceReady}
              canUseFree={canUseFree}
              supportsPro={supportsPro}
              publicMode={publicStore}
              usePro={usePro}
              canChoosePro={canChangeInnoSagePlan}
              proDenied={proDenied}
              isProduction={service === 'production'}
              hasOperation={!!operation}
              jobState={job && (stateLabels[job.state] ?? job.state)}
              operationEnded={operationEnded}
              operationPending={!!operation && (!job || pending.has(job.state))}
              statusUnknown={statusUnknown}
              identifySpeakers={identifySpeakers}
              canChooseSpeakers={canChooseSpeakers}
              busy={busy}
              checkingStatus={checkingStatus}
              cancellingStalled={cancellingStalled}
              onCancelStalled={paidOperation && job?.handoffUnconfirmed ? confirmCancelStalled : undefined}
              onUsePro={value => { setUsePro(value); setProDenied(false); setMessage(''); }}
              onIdentifySpeakers={setIdentifySpeakers}
              onRetryService={retryService}
              onCheckStatus={checkOperationStatus}
              onTranscribe={submit}
            />
          )}
        </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
      {showDraftEditor && editingDraft && draftDocument ? <RecorderDraftHost document={draftDocument} title={recordingTitle}
        initial={draft} onClose={() => setEditingDraft(false)} onCommitted={snapshot => {
          setDraftRevision(snapshot.revision);
          setDraft(draftText(snapshot));
        }} /> : null}
      {!publicStore && showSavedSummary ? <SavedRecordingSummary recording={recording} recordingTitle={recordingTitle} backLabel="Back to transcript"
        onClose={() => setShowSavedSummary(false)} /> : null}
    </Modal>
  );
}

const styles = {
  serviceCard: { padding: 16, gap: 8, borderRadius: 12, borderCurve: 'continuous' as const } as const,
};
