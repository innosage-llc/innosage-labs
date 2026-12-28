import { runRecordingSubmit } from './recordingSubmit';
import { assertServiceAllowed } from './serviceEnvironment';
import { useTranscriptUnloadGuard } from './recorderConfirm';
import { confirmRecorderAction } from './recorderConfirm';
import { DraftSummary } from './DraftSummary';
import { SavedRecordingSummary, SavedSummaryReader, TranscriptSummary, useSavedRecordingSummary } from './TranscriptSummary';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, type ScrollViewProps, useWindowDimensions, View } from 'react-native';
import { recordingDurationMillis, supportsProUpload } from './NativeUpload';
import { SafeAreaView } from 'react-native-safe-area-context';
import { readTranscriptSidecar, transferTranscript } from './transcriptTransfer';
import { randomUUID } from 'expo-crypto';
import { draftTranscriptMarkdown, transcriptMarkdown } from './transcriptExport';
import { canExportRecordingSubtitles } from './recordingSubtitles';
import { exportRecordingSubtitles } from './exportRecordingSubtitles';
import { recordingSubtitleTiming } from './recordingSubtitleTiming';
import { File } from './recorderFiles';
import * as SecureStore from './credentialStore';
import { AppHeader } from './ui/AppChrome';
import { DetailShell } from './ui/DetailShell';
import type { ReaderCommand, ReaderControls } from './ui/reader-controls';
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
import { permitsSavedProRecovery, serviceForWorker, type ServiceId } from './ServiceConfig';
import { keyDigest, deniedSpeakerSetup, forgetProNoSpeech, MissingSpeakerSession, SpeakerReservationDenied, proNoSpeechKey, PRO_SOURCE_LIMIT, ProServiceError, type ProOperation } from './ProClient';
import { readableSpeakerTranscript } from './speakerTranscript';
import { NoTranscribedSpeech, completedSpeakerOutcome, identificationNotice, persistTranscriptCompletion, readCommittedTranscript, parseSpeakerResult, type CompletedTranscript, type SpeakerResult } from './transcriptCompletion';
import { connectGateway, gatewayAvailable, GuestSpeakerUnavailable, requestGuestJob, restoreGateway } from './GatewayConnection';
import { freeRecordingLimit, readFreeOperation, type FreeOperation, type LegacyFreeOperation } from './GatewayGuest';
import { diagnosticApplies, snapshotHandoff, type HandoffDiagnostic, type HandoffSnapshot } from './handoffDiagnostic';
import { HandoffDiagnosticButton } from './ui/HandoffDiagnosticButton';
import { confirmRetranscription, InnoSageTranscriptAction, RetranscribeAction, SpeakerIdentificationNotice } from './ui/InnoSageTranscriptAction';
import { KnownServiceFailure, readOperationWithDeadline, retrySavedHandoff, statusRecoveryMessage } from './operationRecovery';
import { readSavedTranscriptEdit, type RecordingDocumentDestination } from './savedRecordingDocuments';
import { knownRecordingDuration, recordingDate, recordingDayLabel, recordingTimeLabel, type RecordingSummary } from './ui/recording-display';
import { DeviceVoiceReader } from './DeviceVoiceScreens';
import { deviceProfilesEnabled } from './DeviceVoice';
import { playableTranscriptTime, transcriptReaderBlocks } from './ui/document-content';
import { MeetingShare } from './ui/MeetingShare';
import { RecordingActionButton, RecordingDetailTabs, RecordingEmptyState, recordingProvenance, type RecordingPane, type RecordingWorkspace } from './ui/recording-workspace';
import { RecordingDeleteAction } from './ui/RecordingDeleteAction';
import { confirmRecordingDeletion } from './ui/recording-delete-confirmation';
import { RecordingMarkers } from './ui/RecordingMarkers';
import { publicStore, stagingInterviewBridge } from './ReleaseMode';
import { recordingDeletionPending } from './recordingDeletion';
import { confirmRecoveryCopyUpload, localAudioRecoveryPolicy } from './localAudioRecoveryPolicy';

const supportsPro = supportsProUpload && !publicStore && !stagingInterviewBridge;
function allowSavedProRecovery(service: ServiceId) {
  const origin = Platform.OS === 'web' ? globalThis.location?.origin : undefined;
  return permitsSavedProRecovery(Platform.OS, origin, service, publicStore);
}
function requireOriginalProSession(operation: ProOperation) {
  return allowSavedProRecovery(serviceForWorker(operation.workerURL));
}
type Job = { state: string; outcomeReadOnly?: true; uploadBlocked?: true; handoffUnconfirmed?: true; localHandoffDiagnostic?: HandoffDiagnostic; transcript?: string; speakerLabeling?: SpeakerResult };
type ObservedStatus = Pick<Job, 'state' | 'handoffUnconfirmed'>;
type StoredProOperation = ProOperation & { authorizationDeniedBeforeUpload?: true; speakerDeniedBeforeUpload?: true };
const stateLabels: Record<string, string> = {
  RESERVED: 'Ready to upload', UPLOADING: 'Uploading', STAGED: 'Preparing audio',
  QUEUED: 'Queued', PROCESSING: 'Transcribing', COMPLETED: 'Complete',
  NO_SPEECH: 'No speech text was returned',
  FAILED: 'Transcription failed', CANCELLED: 'Cancelled', CLEANED: 'Expired', EXPIRED: 'Expired',
};
const pending = new Set(['UPLOADING', 'STAGED', 'QUEUED', 'PROCESSING']);
const terminal = new Set(['NO_SPEECH', 'FAILED', 'CANCELLED', 'CLEANED', 'EXPIRED']);
const speakerUnavailable = (error: unknown) => error instanceof GuestSpeakerUnavailable ||
  (error instanceof ProServiceError && error.code === 'speaker_unavailable');

import { saveRecordingText as saveText } from './saveRecordingText';

type TranscriptProps = {
  recording: File;
  recordingTitle: string;
  audioSubmissionBlocked?: boolean;
  onCopyRecording?: (plainRevision?: string) => Promise<void>;
  editCopy?: boolean;
  recordingSummary?: RecordingSummary;
  backLabel?: string;
  onClose: () => void;
  onDeletionPending?: () => void;
  initialDocument?: RecordingDocumentDestination;
  workspace?: RecordingWorkspace;
};

export function Transcript({ initialDocument, ...props }: TranscriptProps) {
  return initialDocument === 'summary' && !publicStore ? <SavedRecordingSummary {...props} /> : <RecordingTranscript {...props} />;
}

// Each subpage starts at the top. Returning to the saved transcript restores its own reading position.
function TranscriptScroll({ readingPosition, ...props }: ScrollViewProps & { readingPosition?: RefObject<number> }) {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const restoreY = useRef(readingPosition?.current ?? 0);
  return <ScrollView {...props} ref={scroll} scrollEventThrottle={16}
    onContentSizeChange={() => {
      if (restoreY.current > 0) {
        scroll.current?.scrollTo({ y: restoreY.current, animated: false });
        restoreY.current = 0;
      }
    }}
    onScroll={readingPosition ? event => {
      // Web can deliver the previous scroll view's final event after it unmounts.
      if (Platform.OS === 'web' && !scroll.current) return;
      if (restoreY.current === 0) readingPosition.current = Math.max(0, event.nativeEvent.contentOffset.y);
    } : undefined} />;
}

function RecordingTranscript({ audioSubmissionBlocked, onCopyRecording, editCopy, recording, recordingTitle, recordingSummary, backLabel = 'Back to library', onClose, onDeletionPending, workspace }: TranscriptProps) {
  const { palette, spacing, typography } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const nativeDetail = workspace?.native;
  const videoDetail = nativeDetail?.video;
  const [pane, setPane] = useState<RecordingPane>('transcript');
  const [showInfo, setShowInfo] = useState(false);
  const [openSavedInDraft, setOpenSavedInDraft] = useState(false);
  const summaryPosition = useRef(0);
  const [connecting, setConnecting] = useState(true);
  const [freeOperation, setFreeOperation] = useState<FreeOperation | LegacyFreeOperation>();
  const [operation, setOperation] = useState<string>();
  const [paidOperation, setPaidOperation] = useState<StoredProOperation>();
  const [service, setService] = useState<ServiceId>(() => stagingInterviewBridge ? 'staging' : initialService());
  const [serviceReady, setServiceReady] = useState(false);
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [earlierServiceJob, setEarlierServiceJob] = useState(false);
  const isOpenAI = service === 'openai';
  const proClient = isOpenAI ? undefined : clientForService(service);
  const [unsavedOpenAI, setUnsavedOpenAI] = useState<string>();
  const [openAIConfigured, setOpenAIConfigured] = useState(false);
  const [usePro, setUsePro] = useState(false);
  const [proAvailable, setProAvailable] = useState(false);
  const [proUploadBinding, setProUploadBinding] = useState<{ accountScope: string; uploadKeyDigest: string }>();
  const [proDenied, setProDenied] = useState(false);
  const submission = useRef<AbortController | null>(null);
  const [identifySpeakers, setIdentifySpeakers] = useState(false);
  const [job, setJob] = useState<Job>();
  const [handoffSnapshot, setHandoffSnapshot] = useState<HandoffSnapshot>();
  const [{ text, tone, observedStatus }, setFeedback] = useState<{
    text: string; tone: 'info' | 'error' | 'success'; observedStatus?: ObservedStatus;
  }>({
    text: '', tone: 'info',
  });
  const message = !observedStatus || (job?.state === observedStatus.state && job.handoffUnconfirmed === observedStatus.handoffUnconfirmed) ? text : '';
  const setMessage = useCallback((text: string, tone: 'info' | 'error' | 'success' = 'error', status?: ObservedStatus) => {
    const observedStatus = status && { state: status.state, handoffUnconfirmed: status.handoffUnconfirmed };
    setFeedback({ text, tone, observedStatus });
  }, []);
  const [busy, setBusy] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [retryingHandoff, setRetryingHandoff] = useState(false);
  const recoveryInProgress = useRef(false);
  const [retryBlocked, setRetryBlocked] = useState(false);
  const [missingSetup, setMissingSetup] = useState<string>();
  const [cleanupRetryNeeded, setCleanupRetryNeeded] = useState(false);
  const restoreLifetime = useRef<AbortController | null>(null);
  const statusRead = useRef<{ controller: AbortController; result: Promise<Job> } | null>(null);
  const manualStatusCheck = useRef(false);
  const [statusUnknown, setStatusUnknown] = useState(false);
  const [summaryLocked, setSummaryLocked] = useState(false);
  const [draft, setDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const copying = useRef(false);
  const [preparingCopy, setPreparingCopy] = useState(false);
  useTranscriptUnloadGuard(dirty || busy || preparingCopy || summaryLocked || !!unsavedOpenAI);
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
  const summaryLoad = useSavedRecordingSummary(publicStore ? undefined : recording, showSummaryTools || summaryLocked);
  const summaryAvailable = summaryLoad.state.status === 'ready';
  const summaryNeedsRecovery = summaryLoad.state.status === 'error';
  const beforeEdit = useRef('');
  const [draftRevision, setDraftRevision] = useState(0);
  const showDraftEditor = hasDraftEditor && (!publicStore || draftRevision > 0);
  const needsPlainCopy = draftRevision > 0 && !hasDraftEditor;
  const exportPending = useRef(false);
  const android = Platform.OS === 'android';
  const sameOperationRecovery = allowSavedProRecovery(service);
  const ios = Platform.OS === 'ios';
  const readingPosition = useRef(0);
  const freshPosition = useRef(0);
  const recordingUri = recording.uri;
  const [sending, setSending] = useState(false);
  const original = new File(recording.parentDirectory, recording.name + '.original.txt');
  const summaryFile = new File(recording.parentDirectory, recording.name + '.summary.json');
  const revision = new File(recording.parentDirectory, recording.name + '.revision.txt');
  const speakerFile = new File(recording.parentDirectory, recording.name + '.speakers.json');
  const operationKey = 'transcription.' + recording.name;
  function canAccessRecording() {
    if (!recordingDeletionPending(recording)) return true;
    onDeletionPending?.();
    return false;
  }
  function assertRecordingAvailable() {
    if (!canAccessRecording() || !recording.exists) {
      throw new KnownServiceFailure('The recording is being deleted or is no longer available.');
    }
  }
  const completionFiles = {
    assertRecordingAvailable,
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

  async function showCompletion(committed: CompletedTranscript, owner?: AbortSignal) {
    if (owner?.aborted) return;
    if (!seededRevision.current) {
      try {
        const { document, revisionNumber, text: savedRevision } = await readSavedTranscriptEdit(recording);
        if (owner?.aborted) return;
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
        if (owner?.aborted) return;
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
    setHandoffSnapshot(undefined);
    let active = true;
    async function restore() {
      if (!canAccessRecording()) return;
      let originalFailure: unknown;
      const committed = await committedResult().catch(error => { originalFailure = error; return undefined; });
      if (!active || lifetime.signal.aborted || !canAccessRecording()) return;
      if (committed) {
        await showCompletion(committed, lifetime.signal);
      } else {
        // Older recordings can retain a committed edit after losing their original.
        // Open the edit without contacting a service or synthesizing an original.
        try {
          const edit = await readSavedTranscriptEdit(recording);
          if (!active || lifetime.signal.aborted || !canAccessRecording()) return;
          if (edit.text !== undefined) {
            setDraftDocument(edit.document);
            setDraft(edit.text);
            setRevisionOnly(true);
            return;
          }
        } catch {
          if (active && !lifetime.signal.aborted) {
            setRevisionOnly(true);
            setRevisionReadFailed(true);
            setMessage('The saved revision could not be read. Reopen this recording to retry.');
          }
          return;
        }
      }
      if (!active || lifetime.signal.aborted || !canAccessRecording()) return;
      if (originalFailure) throw originalFailure;
      if (publicStore && committed) {
        setServiceReady(true);
        return;
      }
      if (!publicStore && !stagingInterviewBridge && android) await SecureStore.restoreSpeakerState?.(operationKey);
      if (!active || lifetime.signal.aborted || !canAccessRecording()) return;
      const savedOperation = await SecureStore.getItemAsync(operationKey);
      if (!active || lifetime.signal.aborted) return;
      // Persisted jobs take precedence over the new-job preference, including old Free UUIDs.
      const saved = savedOperation?.startsWith('{') ? JSON.parse(savedOperation) : savedOperation;
      let paid: StoredProOperation | undefined = saved?.lane === 'pro' ? saved : undefined;
      const free = saved && saved.lane !== 'openai' && !paid ? readFreeOperation(saved) : undefined;
      if (stagingInterviewBridge && saved && (free?.service !== 'staging' || free.identifySpeakers)) {
        if (active && !lifetime.signal.aborted) setMessage('This older transcription belongs to another service. No audio was sent.');
        return;
      }
      if (publicStore && saved && (free?.service !== 'production' || free.identifySpeakers)) {
        if (!active || lifetime.signal.aborted) return;
        setEarlierServiceJob(true);
        setMessage('This unfinished transcription belongs to an earlier service or build. You can transcribe a copy with Production Free.', 'info');
        return;
      }
      const restoredService = paid ? serviceForWorker(paid.workerURL) : free ? free.service
        : stagingInterviewBridge ? 'staging' : saved?.lane === 'openai' ? 'openai' : await selectedService();
      if (!active || lifetime.signal.aborted || !canAccessRecording()) return;
      if (saved) {
        setIdentifySpeakers(free?.identifySpeakers ?? saved.identifySpeakers);
        setOperation(free?.id ?? saved.id);
      }
      assertServiceAllowed(restoredService);
      setService(restoredService);
      setFreeOperation(free);
      setUsePro(!!paid);
      const noSpeech = !committed && paid ? await readNoSpeech(paid) : undefined;
      if (!committed && !noSpeech && android && restoredService === 'staging' && paid?.uploadKeyDigest) {
        const refusal = await clientForService(restoredService).savedRefusal(paid, recording.name);
        if (refusal) {
          // The native retirement survives a lost or cache-only screen write.
          paid = refusal === 'speaker' ? { ...paid, speakerDeniedBeforeUpload: true }
            : { ...paid, authorizationDeniedBeforeUpload: true };
        } else if (paid.speakerDeniedBeforeUpload || paid.authorizationDeniedBeforeUpload) {
          // Contradictory native evidence (including a spent permit) must
          // never unlock Free or a new setup from the screen marker alone.
          const { speakerDeniedBeforeUpload, authorizationDeniedBeforeUpload, ...locked } = paid;
          paid = locked;
        }
        if (await SecureStore.getItemAsync(operationKey) !== savedOperation) throw new Error();
      }
      if (!active || lifetime.signal.aborted || !canAccessRecording()) return;
      setPaidOperation(paid);
      // These outcomes and their cleanup belong to the saved operation.
      // A failure reading settings cannot replace them with a network error.
      if (paid && noSpeech) {
        const result: Job = { state: 'NO_SPEECH', ...(noSpeech === 'read-only' ? {outcomeReadOnly:true} : {}) };
        setJob(result);
        setMessage(result.outcomeReadOnly ? 'No speech text was returned. Check local storage before restarting.'
          : new NoTranscribedSpeech().message, 'error', result);
        if (noSpeech === 'pending') void cleanupNoSpeech(paid, lifetime.signal);
      } else {
        if (!committed && paid?.speakerDeniedBeforeUpload === true && paid.identifySpeakers) {
          setStatusUnknown(false);
          setJob({ state: 'FAILED' });
          setMessage('Speaker identification was unavailable. No audio was sent. Start again when the service is ready.');
        }
        if (!committed && paid?.authorizationDeniedBeforeUpload === true) {
          setStatusUnknown(false);
          setJob({ state: 'FAILED' });
          setProDenied(true);
          setMessage('Pro authorization is unavailable or expired. Check your API key.');
        }
      }
      if (committed) {
        setServiceReady(true);
        if (paid) cleanupCompleted(paid, lifetime.signal);
        return;
      }
      if (restoredService === 'openai') {
        const configured = await openAIAccess.profile();
        if (active && !lifetime.signal.aborted) { setOpenAIConfigured(configured); setServiceReady(true); }
      } else {
        let profileReadFailed = false;
        const profile = supportsPro ? await clientForService(restoredService).profile().catch(error => {
          if (!paid) throw error;
          profileReadFailed = true;
          return undefined;
        }) : undefined;
        if (!active || lifetime.signal.aborted || !canAccessRecording()) return;
        // Bind confirmation to the profile shown before lock acquisition.
        if (android && restoredService === 'staging') setProUploadBinding(profile?.key
          ? { accountScope: profile.accountScope, uploadKeyDigest: keyDigest(profile.key) }
          : undefined);
        setProAvailable(!!profile);
        setUsePro(!!paid || (!saved && !!profile));
        const canReadOriginal = android && restoredService === 'staging' && paid?.identifySpeakers === true &&
          !noSpeech && !paid.speakerDeniedBeforeUpload && !paid.authorizationDeniedBeforeUpload;
        const savedRefusal = android && restoredService === 'staging' && !noSpeech &&
          paid?.identifySpeakers === true && paid.authorizationDeniedBeforeUpload === true;
        setServiceReady(!profileReadFailed || canReadOriginal || savedRefusal);
      }
    }
    void restore().catch(error => {
      if (active && !lifetime.signal.aborted) setMessage(error instanceof Error && error.message === 'The original transcript needs recovery. It has not been changed.'
        ? error.message : 'Could not connect. Retry when online.');
    })
      .finally(() => { if (active && !lifetime.signal.aborted) setConnecting(false); });
    return () => {
      active = false;
      lifetime.abort();
      submission.current?.abort();
      statusRead.current?.controller.abort();
    };
  }, [operationKey, restoreAttempt]);

  async function assertSavedProBinding(paid: ProOperation, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const raw = await SecureStore.getItemAsync(operationKey);
    const saved: StoredProOperation | undefined = raw?.startsWith('{') ? JSON.parse(raw) : undefined;
    signal?.throwIfAborted();
    if (saved?.lane !== 'pro' || saved.authorizationDeniedBeforeUpload || saved.speakerDeniedBeforeUpload ||
        saved.id !== paid.id || saved.workerURL !== paid.workerURL ||
        saved.accountScope !== paid.accountScope || saved.identifySpeakers !== paid.identifySpeakers ||
        saved.sourceBytes !== paid.sourceBytes || saved.uploadKeyDigest !== paid.uploadKeyDigest)
      throw new ProServiceError('Reopen this recording to check its latest saved transcription. Your audio wasn’t sent again.', 'recovery_unavailable');
  }

  async function fetchJob(free: FreeOperation | LegacyFreeOperation | undefined, upload: File | undefined, signal: AbortSignal | undefined, paid: ProOperation | undefined, onTransfer?: () => void, initial?: { key: string }): Promise<Job> {
    signal?.throwIfAborted();
    assertRecordingAvailable();
    if (paid) {
      if (publicStore || (upload && !supportsPro)) throw new Error('Pro uploads are unavailable on this device.');
      const operationClient = clientForOperation(paid);
      if (upload) return operationClient.upload(paid, recording.name, upload, () => hashRecording(upload, signal), signal, onTransfer, initial);
      if (!requireOriginalProSession(paid)) return operationClient.read(paid, recording.name, signal);
      await assertSavedProBinding(paid, signal);
      try {
        return await operationClient.readExistingOperation(paid, recording.name, signal);
      } catch (error) {
        if (!signal?.aborted) setMissingSetup(error instanceof MissingSpeakerSession ? paid.id : undefined);
        throw error;
      }
    }
    if (!free) throw new KnownServiceFailure('Could not recover this recording’s Free operation.');
    const guest = await restoreGateway(free).catch(() => {
      throw new KnownServiceFailure('Could not restore Free access for this recording’s original operation.');
    });
    signal?.throwIfAborted();
    assertRecordingAvailable();
    return requestGuestJob(guest, { ...free, accountScope: guest.accountScope }, upload, signal);
  }

  function cleanupCompleted(paid: ProOperation, lifetime: AbortSignal | undefined) {
    if (lifetime?.aborted || !canAccessRecording()) return;
    void clientForOperation(paid).cleanup(paid, recording.name, requireOriginalProSession(paid), lifetime).catch(async () => {
      if (lifetime?.aborted) return;
      if (requireOriginalProSession(paid)) {
        try { await assertSavedProBinding(paid, lifetime); }
        catch { return; }
      }
      if (!lifetime?.aborted) setCleanupRetryNeeded(true);
    });
  }

  async function readNoSpeech(paid: ProOperation) {
    const pending = proNoSpeechKey(recording.name, paid.id, 'pending');
    const cleaned = proNoSpeechKey(recording.name, paid.id, 'cleaned');
    const stage = await SecureStore.getItemAsync(cleaned) === '1' ? 'cleaned'
      : await SecureStore.getItemAsync(pending) === '1' ? 'pending' : undefined;
    if (stage && android && paid.identifySpeakers && requireOriginalProSession(paid)) {
      const key = stage === 'cleaned' ? cleaned : pending;
      let verified = false;
      try { verified = await SecureStore.confirmSpeakerState([operationKey, key]) === true; }
      catch { /* Display a surviving outcome without granting cleanup or restart. */ }
      if (await SecureStore.getItemAsync(key) !== '1') throw new Error();
      if (!verified) return 'read-only';
    }
    return stage;
  }

  async function saveNoSpeech(paid: ProOperation, stage: 'pending' | 'cleaned') {
    assertRecordingAvailable();
    const key = proNoSpeechKey(recording.name, paid.id, stage);
    // The primary operation slot is never written from a status callback. A
    // completed cleanup marker takes precedence over any concurrent pending write.
    await SecureStore.setItemAsync(key, '1');
    if (android && paid.identifySpeakers && requireOriginalProSession(paid) &&
        (await SecureStore.confirmSpeakerState([operationKey, key]) !== true ||
         await SecureStore.getItemAsync(key) !== '1')) throw new Error();
    const raw = await SecureStore.getItemAsync(operationKey);
    const saved: StoredProOperation | null = raw ? JSON.parse(raw) : null;
    if (!canAccessRecording() || !recording.exists || saved?.lane !== 'pro' || saved.id !== paid.id) {
      await SecureStore.deleteItemAsync(key);
      throw new KnownServiceFailure('Reopen this recording to read its latest transcription result.');
    }
  }

  async function cleanupNoSpeech(paid: ProOperation, lifetime: AbortSignal | undefined) {
    if (lifetime?.aborted || !canAccessRecording()) return;
    setCleanupRetryNeeded(true);
    try {
      await clientForOperation(paid).cleanup(paid, recording.name, requireOriginalProSession(paid), lifetime);
      if (lifetime?.aborted) return;
      await saveNoSpeech(paid, 'cleaned');
      if (!lifetime?.aborted) setCleanupRetryNeeded(false);
    } catch {
      // The durable outcome retains this operation for cleanup on reopen.
    }
  }

  async function finishObservation(result: Job, free: FreeOperation | LegacyFreeOperation | undefined, paid: ProOperation | undefined, signal: AbortSignal | undefined) {
    signal?.throwIfAborted();
    assertRecordingAvailable();
    const lifetime = restoreLifetime.current?.signal;
    if (paid && requireOriginalProSession(paid)) await assertSavedProBinding(paid, signal);
    lifetime?.throwIfAborted();
    signal?.throwIfAborted();
    const { localHandoffDiagnostic, ...ordinaryResult } = result;
    setHandoffSnapshot(snapshotHandoff({ recording: recording.name, service, operation: paid }, localHandoffDiagnostic));
    result = ordinaryResult; // The reference belongs only to the selected failure UI.
    if (result.state === 'COMPLETED') {
      result = { ...result, speakerLabeling: completedSpeakerOutcome((paid ?? free)?.identifySpeakers === true, result.speakerLabeling) };
    }
    if (result.state === 'COMPLETED' && typeof result.transcript === 'string' && !result.transcript.trim()) {
      result = { state: 'NO_SPEECH' };
    }
    if (paid && result.state === 'NO_SPEECH') await saveNoSpeech(paid, 'pending');
    const local = await persistResult(result, signal ?? lifetime);
    lifetime?.throwIfAborted();
    signal?.throwIfAborted();
    if (local.outcomeReadOnly) {
      setMessage('Cancellation recorded. Check local storage before restarting.', 'info', local);
      return local;
    }
    if (local.state === 'NO_SPEECH') {
      setMessage(new NoTranscribedSpeech().message, 'error', local);
      if (paid) void cleanupNoSpeech(paid, lifetime);
    } else if (paid && result.state === 'COMPLETED') cleanupCompleted(paid, lifetime);
    return local;
  }

  async function request(free: FreeOperation | LegacyFreeOperation | undefined, upload: File | undefined, signal: AbortSignal | undefined, paid: ProOperation | undefined, onTransfer?: () => void, initial?: { key: string }) {
    const result = await fetchJob(free, upload, signal, paid, onTransfer, initial);
    return finishObservation(result, free, paid, signal);
  }

  async function persistResult(result: Job, owner?: AbortSignal): Promise<Job> {
    // When a previous screen finished saving and cleaning up the same operation,
    // its local receipt takes precedence over a remote terminal status.
    const committed = result.state === 'COMPLETED'
      ? await persistTranscriptCompletion(original.uri, completionFiles, { state: 'COMPLETED', transcript: result.transcript, speakerLabeling: result.speakerLabeling })
      : terminal.has(result.state) ? await committedResult() : undefined;
    owner?.throwIfAborted();
    if (committed) {
      await showCompletion(committed, owner);
      return committed;
    }
    setJob(current => current?.state === 'COMPLETED' ? current : result);
    return result;
  }

  const complete = job?.state === 'COMPLETED';
  const videoTimingUri = videoDetail && complete ? recordingUri : undefined;
  const [videoTiming, setVideoTiming] = useState<{ uri: string; offsetMs: number }>();
  useEffect(() => {
    if (!videoTimingUri) return;
    let current = true;
    void recordingSubtitleTiming(recording).then(timing => {
      if (current) setVideoTiming(timing && { uri: videoTimingUri, offsetMs: timing.offsetMs });
    }, () => { if (current) setVideoTiming(undefined); });
    return () => { current = false; };
  }, [recording, videoTimingUri]);
  const canGenerateSummary = !publicStore && !stagingInterviewBridge && complete && original.exists;
  const operationEnded = !job?.outcomeReadOnly && terminal.has(job?.state ?? '');
  async function readCommittedRevision() {
    if (revisionReadFailed) throw new Error('The saved transcript is not ready.');
    return (await readSavedTranscriptEdit(recording)).text;
  }
  function readStatus() {
    // Checking now can reuse a poll already reading this recording's operation.
    if (statusRead.current && !statusRead.current.controller.signal.aborted) return statusRead.current;
    const controller = new AbortController();
    if (restoreLifetime.current?.signal.aborted) controller.abort();
    const result = readOperationWithDeadline(
      signal => fetchJob(freeOperation, undefined, signal, paidOperation), controller.signal,
    ).then(async observation => {
      const signal = controller.signal;
      if (!paidOperation || !requireOriginalProSession(paidOperation))
        return finishObservation(observation, freeOperation, paidOperation, signal);
      let local: Job | undefined;
      const held = await runRecordingSubmit(operationKey, paidOperation.id, async () => {
        local = await finishObservation(observation, undefined, paidOperation, signal);
      });
      if (!held || !local) throw new KnownServiceFailure('Another tab is checking or changing this recording. Reopen it to see its latest transcription.');
      return local;
    }).finally(() => {
      if (statusRead.current?.controller === controller) statusRead.current = null;
    });
    const read = { controller, result };
    statusRead.current = read;
    return read;
  }

  useEffect(() => {
    if ((!freeOperation && !paidOperation) || connecting || !serviceReady || busy || retryingHandoff || complete || statusUnknown || operationEnded || job?.outcomeReadOnly) return;
    const owner = restoreLifetime.current;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (!active || owner?.signal.aborted || owner !== restoreLifetime.current || recoveryInProgress.current) return;
      const { controller, result } = readStatus();
      try {
        const observation = await result;
        if (active && !controller.signal.aborted && !owner?.signal.aborted &&
            owner === restoreLifetime.current && pending.has(observation.state)) timer = setTimeout(poll, 3000);
      } catch (error) {
        if (active && !controller.signal.aborted && !owner?.signal.aborted &&
            owner === restoreLifetime.current && !manualStatusCheck.current) {
          const denied = speakerUnavailable(error);
          if (denied) setJob({ state: 'FAILED' });
          setStatusUnknown(!denied);
          setMessage(statusRecoveryMessage(error));
        }
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [freeOperation, connecting, serviceReady, busy, retryingHandoff, complete, paidOperation, statusUnknown, operationEnded, job?.outcomeReadOnly]);

  async function checkOperationStatus() {
    const owner = restoreLifetime.current;
    if ((!freeOperation && !paidOperation) || busy || submission.current || manualStatusCheck.current || owner?.signal.aborted) return;
    if (job?.outcomeReadOnly && job.state === 'NO_SPEECH') {
      setRestoreAttempt(attempt => attempt + 1);
      return;
    }
    manualStatusCheck.current = true;
    setCheckingStatus(true);
    setMessage('');
    const { controller, result } = readStatus();
    // readStatus releases its controller before this continuation. Back can
    // still abort the screen while the committed result starts cleanup.
    let replaced = false;
    const active = () => !replaced && !controller.signal.aborted && !owner?.signal.aborted &&
      owner === restoreLifetime.current;
    try {
      const observation = await result;
      if (!active()) return;
      if (observation.state === 'COMPLETED' && paidOperation?.identifySpeakers && requireOriginalProSession(paidOperation)) {
        try { await assertSavedProBinding(paidOperation, owner?.signal); }
        catch { replaced = true; return; }
        if (!active()) return;
      }
      setStatusUnknown(false);
      // The completed reader already shows the result and any local recovery warning.
      if (observation.state === 'COMPLETED' || observation.state === 'NO_SPEECH' || observation.outcomeReadOnly) return;
      if (observation.handoffUnconfirmed) {
        setMessage('The service still cannot confirm the upload handoff.', 'info', observation);
      } else if (pending.has(observation.state)) {
        const message = observation.state === 'QUEUED'
          ? 'Still queued. You can return to the recording and check again later.'
          : 'Still in progress. You can return to the recording and check again later.';
        setMessage(message, 'info', observation);
      } else if (observation.uploadBlocked) {
        setMessage('Reserved. Upload permission cannot be verified. Keep this recording and check status only.', 'info', observation);
      } else if (observation.state === 'RESERVED') {
        setMessage(workspace?.web?.audioNeedsProof
          ? 'This upload cannot resume with unverified audio. Create a verified audio copy on this device.'
          : 'This operation is ready to retry.', 'info', observation);
      } else {
        setMessage('This operation has ended.', 'error', observation);
      }
    } catch (error) {
      if (!active()) return;
      const denied = speakerUnavailable(error);
      if (denied) setJob({ state: 'FAILED' });
      setStatusUnknown(!denied);
      setMessage(statusRecoveryMessage(error));
    } finally {
      manualStatusCheck.current = false;
      if (active()) setCheckingStatus(false);
    }
  }

  async function submit() {
    if (!canAccessRecording() || job?.outcomeReadOnly || (audioSubmissionBlocked && !unsavedOpenAI)) return;
    if (job?.state === 'NO_SPEECH' && paidOperation && cleanupRetryNeeded) {
      const owner = restoreLifetime.current?.signal;
      if (!owner || owner.aborted) return;
      try {
        await runRecordingSubmit(operationKey, paidOperation.id, async () => {
          await assertSavedProBinding(paidOperation, owner);
          if (await readNoSpeech(paidOperation) === 'pending') await cleanupNoSpeech(paidOperation, owner);
        });
      } catch {
        if (!owner.aborted) setMessage('Reopen this recording to check the saved outcome.');
      }
      return;
    }
    const lifetime = restoreLifetime.current;
    async function submitWithLock() {
      if (!lifetime || lifetime.signal.aborted || lifetime !== restoreLifetime.current ||
          submission.current || busy || manualStatusCheck.current) return;
      // Lock acquisition itself can suspend. Back and unmount must see and
      // cancel this attempt before any storage read or callback can run.
      const controller = new AbortController();
      submission.current = controller;
      setBusy(true);
      const active = () => submission.current === controller && !controller.signal.aborted &&
        lifetime === restoreLifetime.current && !lifetime.signal.aborted;
      try {
        const held = await runRecordingSubmit(operationKey, operation, async () => {
          if (active()) await submitCurrent(controller);
        });
        if (!held && active()) {
          setMessage('Reopen this recording to check its latest saved transcription.', 'info');
          setRestoreAttempt(value => value + 1);
        }
      } catch (error) {
        if (active()) setMessage(error instanceof Error ? error.message : 'Could not open the saved transcription.');
      } finally {
        if (submission.current === controller) {
          submission.current = null;
          if (lifetime === restoreLifetime.current && !lifetime.signal.aborted) setBusy(false);
        }
      }
    }
    if (!unsavedOpenAI && confirmRecoveryCopyUpload(!!recordingSummary?.recoveryAudioCopy, operation, operationEnded, isOpenAI)) {
      confirmRecorderAction('Start a separate transcription?',
        'The earlier submission may have succeeded. Sending this copy can duplicate the work or incur another charge. The earlier submission is not changed.',
        'Send audio', () => { void submitWithLock(); });
      return;
    }
    await submitWithLock();
  }
  async function submitCurrent(controller: AbortController) {
    if (controller.signal.aborted || job?.outcomeReadOnly || connecting || !serviceReady || workspace?.disabled) return;
    if (usePro && paidOperation?.identifySpeakers && android && service === 'staging' && !proUploadBinding) return;
    if (!canAccessRecording()) return;
    if (publicStore && (service !== 'production' || usePro || identifySpeakers)) return;
    if (stagingInterviewBridge && (service !== 'staging' || usePro || identifySpeakers)) return;
    if (!supportsPro && (usePro || (service === 'production' && !gatewayAvailable('production')))) return;
    const terminalJob = !!job && terminal.has(job.state);
    if (isOpenAI ? !openAIConfigured && !unsavedOpenAI
      : statusUnknown || job?.uploadBlocked || (!!operation && job?.state !== 'RESERVED' && !terminalJob)) return;
    const startingPro = !isOpenAI && usePro && (!operation || terminalJob);
    setMessage('');
    let openAIRequestStarted = false;
    let serviceRequestStarted = false;
    let freshPaid: ProOperation | undefined;
    let initial: { key: string } | undefined;
    let paidTransferStarted = false;
    async function restartStillAllowed() {
      if (!terminalJob || !paidOperation?.identifySpeakers || !android || service !== 'staging') return true;
      const reason = paidOperation.authorizationDeniedBeforeUpload ? 'authorization'
        : paidOperation.speakerDeniedBeforeUpload ? 'speaker' : undefined;
      try {
        if (!proClient || paidOperation.id !== operation || !job) throw new Error();
        await proClient.assertSpeakerRestart(paidOperation, recording.name, job.state, reason, controller.signal);
        return !controller.signal.aborted;
      } catch {
        if (!controller.signal.aborted) {
          setProDenied(false);
          setJob(undefined);
          setStatusUnknown(true);
          setServiceReady(false);
          setMessage('Reopen this recording to check its latest saved request. No audio was sent.');
        }
        return false;
      }
    }
    async function saveRefusal(paid: ProOperation, reason: 'speaker' | 'authorization') {
      await assertSavedProBinding(paid, controller.signal);
      const refused: StoredProOperation = reason === 'speaker' ? { ...paid, speakerDeniedBeforeUpload: true }
        : { ...paid, authorizationDeniedBeforeUpload: true };
      const marker = JSON.stringify(refused);
      try {
        await SecureStore.setItemAsync(operationKey, marker);
        if (paid.uploadKeyDigest && await SecureStore.confirmSpeakerState([operationKey]) !== true) throw new Error();
        if (await SecureStore.getItemAsync(operationKey) !== marker) throw new Error();
        if (paid.uploadKeyDigest && await proClient?.savedRefusal(paid, recording.name) !== reason) throw new Error();
      } catch {
        // Re-confirm the independently synced refusal on this screen too.
        // A stale screen may not unlock a changed operation.
        if (!paid.uploadKeyDigest || await proClient?.savedRefusal(paid, recording.name) !== reason)
          throw new Error();
        const current = await SecureStore.getItemAsync(operationKey);
        if (current !== marker && current !== JSON.stringify(paid)) throw new Error();
      }
      controller.signal.throwIfAborted();
      setPaidOperation(refused);
    }
    try {
      const alreadySaved = await committedResult();
      controller.signal.throwIfAborted();
      const native = workspace?.native;
      const prepareVideoAudio = native?.video?.prepareAudio;
      if (prepareVideoAudio && !native.available()) {
        throw new KnownServiceFailure('This local video is not available.');
      }
      if (!prepareVideoAudio || recording.exists) assertRecordingAvailable();
      if (alreadySaved) {
        await showCompletion(alreadySaved, controller.signal);
        return;
      }
      // The recording lock is held. Validate before any Pro or guest setup,
      // then again after preparation, immediately before replacing the pointer.
      if (!await restartStillAllowed()) return;
      controller.signal.throwIfAborted();
      // Keep the same operation key when a confirmed submission prepares video audio.
      const prepare = prepareVideoAudio ?? workspace?.web?.prepareAudio;
      const audio = prepare && !unsavedOpenAI ? await prepare(controller.signal, !!operation && !terminalJob) : recording;
      controller.signal.throwIfAborted();
      assertRecordingAvailable();
      if (audio.uri !== recording.uri || (prepare && !unsavedOpenAI && !audio.size)) {
        throw new Error('Reopen the recording before transcribing.');
      }
      if (isOpenAI) {
        if (!unsavedOpenAI && (audio.size <= 0 || audio.size >= openAIMaxBytes)) {
          throw new Error('Choose a non-empty M4A recording smaller than 25 MB.');
        }
        const id = operation ?? randomUUID();
        await SecureStore.setItemAsync(operationKey, JSON.stringify({ id, identifySpeakers: false, lane: 'openai' }));
        controller.signal.throwIfAborted();
        assertRecordingAvailable();
        setOperation(id);
        openAIRequestStarted = !unsavedOpenAI;
        const transcript = unsavedOpenAI ?? await openAIAccess.transcribe(audio, controller.signal);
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
        // Check the audio, never the size or timeline of its source movie.
        // The service still owns unknown durations and per-session limits.
        if (audio.size > PRO_SOURCE_LIMIT) throw new KnownServiceFailure('This recording is larger than the Pro limit of 512 MiB.');
        const duration = await recordingDurationMillis(audio).catch(() => undefined);
        controller.signal.throwIfAborted();
        if (duration !== undefined && Number.isFinite(duration) && duration > 4 * 60 * 60_000) {
          throw new KnownServiceFailure('This recording is longer than the Pro limit of 4 hours.');
        }
        const profile = await proClient.profile();
        if (!profile) throw new Error('Configure your InnoSage Pro API key first.');
        controller.signal.throwIfAborted();
        assertRecordingAvailable();
        const bindUpload = android && service === 'staging' && identifySpeakers;
        if (bindUpload && (proUploadBinding?.uploadKeyDigest !== keyDigest(profile.key) ||
            proUploadBinding.accountScope !== profile.accountScope))
          throw new KnownServiceFailure('Pro access changed. Reopen this recording before confirming a transcription.');
        if (!await restartStillAllowed()) return;
        controller.signal.throwIfAborted();
        const accountScope = await proClient.identity(profile.key, controller.signal);
        controller.signal.throwIfAborted();
        if (bindUpload) {
          const current = await proClient.profile();
          controller.signal.throwIfAborted();
          if (current?.key !== profile.key || current.accountScope !== accountScope || profile.accountScope !== accountScope)
            throw new KnownServiceFailure('Pro access changed. Reopen this recording before confirming a transcription.');
        }
        paid = { lane: 'pro', id: `recorder-transcription-v2-${Math.floor(Date.now() / 1000) + 86400}-${randomUUID()}`,
          identifySpeakers, workerURL: proClient.workerURL, accountScope, sourceBytes: audio.size,
          ...(bindUpload ? { uploadKeyDigest: proUploadBinding?.uploadKeyDigest } : {}) };
        freshPaid = paid;
        initial = { key: profile.key };
      } else if (!paid) {
        if (!gatewayAvailable(service)) throw new KnownServiceFailure('Free transcription is unavailable for this environment in this build.');
        const sizeLimit = freeRecordingLimit(audio.size);
        if (sizeLimit) throw new KnownServiceFailure(sizeLimit);
        const limit = freeRecordingLimit(audio.size, await recordingDurationMillis(audio).catch(() => undefined));
        if (limit) throw new KnownServiceFailure(limit);
        const existing = terminalJob ? undefined : freeOperation;
        controller.signal.throwIfAborted();
        assertRecordingAvailable();
        if (!await restartStillAllowed()) return;
        controller.signal.throwIfAborted();
        const guest = existing ? await restoreGateway(existing) : await connectGateway(service, controller.signal, restartStillAllowed);
        controller.signal.throwIfAborted();
        free = { lane: 'free', id: existing?.id ?? randomUUID(), identifySpeakers: existing?.identifySpeakers ?? identifySpeakers,
          service: guest.service, accountScope: guest.accountScope };
      }
      const next = paid ?? free;
      if (!next) throw new KnownServiceFailure('Could not recover the transcription operation.');
      assertRecordingAvailable();
      if (paid && !startingPro && paid.identifySpeakers && android && service === 'staging') {
        // Never write a stale screen's copy over the durable operation.
        await assertSavedProBinding(paid, controller.signal);
      } else {
        if (paid?.uploadKeyDigest && startingPro && proClient && android && service === 'staging') {
          const previous = await SecureStore.getItemAsync(operationKey);
          const previousId = previous?.startsWith('{') ? JSON.parse(previous).id : previous;
          if ((previousId ?? undefined) !== operation) throw new KnownServiceFailure('Reopen this recording to check its latest request.');
          try {
            await proClient.prepareSpeakerOperation(paid, recording.name, controller.signal);
          } catch {
            controller.signal.throwIfAborted();
            throw new KnownServiceFailure('Could not prepare this request. Check local storage and Pro settings. No audio was sent.');
          }
          if (await SecureStore.getItemAsync(operationKey) !== previous) throw new KnownServiceFailure('Reopen this recording to check its latest request.');
          controller.signal.throwIfAborted();
          assertRecordingAvailable();
        }
        if (!await restartStillAllowed()) return;
        controller.signal.throwIfAborted();
        assertRecordingAvailable();
        await SecureStore.setItemAsync(operationKey, JSON.stringify(next));
        // A v67 terminal speaker request has no key digest. Its replacement
        // must still be durable before Free or ordinary Pro can send.
        if (terminalJob && android && service === 'staging' && paidOperation?.identifySpeakers) {
          if (await SecureStore.confirmSpeakerState([operationKey]) !== true ||
              await SecureStore.getItemAsync(operationKey) !== JSON.stringify(next)) throw new Error();
          controller.signal.throwIfAborted();
          await SecureStore.forgetSpeakerState?.(operationKey, 'pro.session.' + recording.name + '.' + paidOperation.id);
          controller.signal.throwIfAborted();
          if (await SecureStore.getItemAsync(operationKey) !== JSON.stringify(next)) throw new Error();
          controller.signal.throwIfAborted();
        }
      }
      if (job?.state === 'NO_SPEECH' && paidOperation && paidOperation.id !== next.id) {
        await forgetProNoSpeech(SecureStore, recording.name, paidOperation.id).catch(() => {});
      }
      controller.signal.throwIfAborted();
      setPaidOperation(paid);
      setFreeOperation(free);
      setOperation(next.id);
      setJob({ state: 'RESERVED' });
      if (startingPro) setProDenied(false);
      controller.signal.throwIfAborted();
      const timeout = paid ? undefined : setTimeout(() => controller.abort(), 60_000);
      try {
        serviceRequestStarted = true;
        await request(free, audio, controller.signal, paid, () => { paidTransferStarted = true; }, initial);
        controller.signal.throwIfAborted();
        setStatusUnknown(false);
      } finally {
        clearTimeout(timeout);
      }
    } catch (error) {
      if (controller.signal.aborted && (usePro || !serviceRequestStarted || restoreLifetime.current?.signal.aborted)) return;
      const failure = error instanceof Error ? error.message : undefined;
      const openAIDefinitiveFailure = error instanceof NoTranscribedSpeech || !!failure && /^(OpenAI rejected this API key\.|Check that your OpenAI project key|Check your OpenAI project quota|OpenAI rejected the recording size\.|Choose a non-empty M4A recording|Enter an OpenAI Platform API key\.)/.test(failure);
      const knownServiceFailure = error instanceof NoTranscribedSpeech || error instanceof KnownServiceFailure || error instanceof ProServiceError || !!failure && /^(This recording exceeds the supported file size\.|This recording or speaker identification is unavailable\.|This source exceeds 512 MiB or has changed\.|This source exceeds the service limit\.)/.test(failure);
      const firstRefusal = error instanceof ProServiceError && error.code === 'first_reservation_denied';
      const proAuthorizationDenied = usePro && (firstRefusal || error instanceof ProServiceError && error.code === 'authorization');
      const mayOfferFreeAfterDenial = proAuthorizationDenied && startingPro && !paidTransferStarted &&
        (!freshPaid?.uploadKeyDigest || firstRefusal);
      const deniedSetup = deniedSpeakerSetup(freshPaid, paidTransferStarted, error);
      const needsSpeakerCheck = usePro && error instanceof ProServiceError &&
        (['recovery_unavailable','recovery_authorization','control_expired'].includes(error.code) ||
          (error instanceof SpeakerReservationDenied && !deniedSetup));
      if (isOpenAI) {
        setStatusUnknown(false);
        setMessage(openAIRequestStarted && !openAIDefinitiveFailure
          ? 'OpenAI transcription may have completed, but its status cannot be checked here. Confirm before retrying to avoid duplicate submission; the original audio remains on this device.'
          : failure ?? 'Could not save the transcript.');
      } else {
        const mustRecoverPaid = proAuthorizationDenied && !mayOfferFreeAfterDenial;
        const uncertainOperation = needsSpeakerCheck || (serviceRequestStarted && (!knownServiceFailure || mustRecoverPaid));
        setStatusUnknown(uncertainOperation);
        if (uncertainOperation) {
          setMessage(needsSpeakerCheck ? 'Check the original request again later. Its status is still unknown.' : mustRecoverPaid
            ? 'Pro authorization is unavailable or expired. Restore access and check the same operation before retrying.'
            : 'Connection interrupted. Status is unknown. Check this same operation before retrying; your original audio remains on this device.');
        } else setMessage(failure ?? 'Could not submit the recording.');
      }
      if (deniedSetup && freshPaid) {
        // A new reservation was refused before transfer. Keep the operation
        // but don't poll a session that was never issued after reopening.
        try {
          await saveRefusal(freshPaid, 'speaker');
          setJob({ state: 'FAILED' });
          setMessage('Speaker identification was unavailable. No audio was sent. Start again when the service is ready.');
        } catch {
          if (controller.signal.aborted) return;
          setStatusUnknown(true);
          if (deniedSetup.uploadKeyDigest) setServiceReady(false);
          setMessage('The request was declined before upload. Its saved status is unknown. Check this same request again.');
        }
      } else if (!needsSpeakerCheck && speakerUnavailable(error)) setJob({ state: 'FAILED' });
      if (mayOfferFreeAfterDenial) {
        if (freshPaid) {
          try {
            await saveRefusal(freshPaid, 'authorization');
            setJob({ state: 'FAILED' });
            setProDenied(true);
          } catch {
            if (controller.signal.aborted) return;
            setStatusUnknown(true);
            if (freshPaid.uploadKeyDigest) setServiceReady(false);
            setMessage('Could not save the authorization result. Check the same operation when access is available.');
          }
        } else setProDenied(true);
      }
    }
  }

  function confirmSetup() {
    const lifetime = restoreLifetime.current?.signal;
    const paid = paidOperation;
    if (!android || service !== 'staging' || !sameOperationRecovery || !paid || missingSetup !== paid.id ||
        !statusUnknown || !lifetime || lifetime.aborted || !canAccessRecording()) return;
    confirmRecorderAction('Resume setup?',
      'Use the original account and request to reconnect or reserve a session. No audio will be sent. You’ll confirm separately if an upload is needed.',
      'Resume setup', async () => {
        if (lifetime.aborted || busy || submission.current || manualStatusCheck.current || !canAccessRecording()) return;
        manualStatusCheck.current = true;
        setCheckingStatus(true);
        setMessage('');
        try {
          const held = await runRecordingSubmit(operationKey, paid.id, async () => {
            await assertSavedProBinding(paid, lifetime);
            const local = await committedResult();
            lifetime.throwIfAborted();
            if (local) return showCompletion(local, lifetime);
            assertRecordingAvailable();
            if (recording.size !== paid.sourceBytes) throw new KnownServiceFailure('The original audio size has changed.');
            const result = await readOperationWithDeadline(
              signal => clientForOperation(paid).resumeSetup(paid, recording.name, signal), lifetime);
            await finishObservation(result, undefined, paid, lifetime);
            lifetime.throwIfAborted();
            setMissingSetup(undefined);
            setRetryBlocked(false);
            setStatusUnknown(false);
          });
          if (!held && !lifetime.aborted) setMessage('Reopen this recording to check the latest saved request.');
        } catch (error) {
          // A refusal now cannot settle what happened to an earlier request.
          if (!lifetime.aborted) {
            // The receipt may have changed before the status read timed out.
            // Recheck the original session before offering setup again.
            setMissingSetup(undefined);
            setMessage(statusRecoveryMessage(error));
          }
        } finally {
          manualStatusCheck.current = false;
          if (!lifetime.aborted) setCheckingStatus(false);
        }
      });
  }

  async function retryHandoff() {
    const lifetime = restoreLifetime.current?.signal;
    if (!sameOperationRecovery || !paidOperation || (!job?.handoffUnconfirmed && !statusUnknown) ||
        retryBlocked || !lifetime || lifetime.aborted || busy || submission.current || manualStatusCheck.current ||
        !canAccessRecording()) return;
    manualStatusCheck.current = true;
    recoveryInProgress.current = true;
    const previousRead = statusRead.current;
    previousRead?.controller.abort();
    setRetryingHandoff(true);
    setMessage('');
    try {
      const held = await runRecordingSubmit(operationKey, paidOperation.id, async () => {
        const result = await readOperationWithDeadline(async signal => {
          await previousRead?.result.catch(() => {});
          await assertSavedProBinding(paidOperation, signal);
          const local = await committedResult();
          signal.throwIfAborted();
          if (local) {
            await showCompletion(local, lifetime);
            return;
          }
          return retrySavedHandoff(attempt => fetchJob(undefined, undefined, attempt, paidOperation), signal);
        }, lifetime, 24_000);
        if (!result || lifetime.aborted) return;
        const observed = await finishObservation(result, undefined, paidOperation, lifetime);
        if (lifetime.aborted) return;
        setStatusUnknown(false);
        if (observed.handoffUnconfirmed) setMessage(
          'We still couldn’t confirm the original upload. Your audio wasn’t sent again. Try recovery later.',
          'info', observed);
      });
      if (!held && !lifetime.aborted) throw new ProServiceError(
        'Another tab is checking or changing this recording. Reopen it to see its latest transcription.', 'recovery_unavailable',
      );
    } catch (error) {
      if (!lifetime.aborted) {
        const permanent = error instanceof ProServiceError && ['control_expired', 'recovery_authorization', 'recovery_unavailable', 'speaker_unavailable'].includes(error.code);
        setRetryBlocked(permanent);
        setStatusUnknown(true);
        setMessage(permanent ? statusRecoveryMessage(error)
          : 'We couldn’t reconnect to the original transcription. Your audio wasn’t sent again. Try recovery when you’re back online.');
      }
    } finally {
      recoveryInProgress.current = false;
      manualStatusCheck.current = false;
      if (!lifetime.aborted) setRetryingHandoff(false);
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
    if (busy || copying.current || exportPending.current || summaryLocked || revisionReadFailed || dirty) return;
    exportPending.current = true;
    setBusy(true);
    setMessage('');
    try {
      const { filename, markdown } = await readTranscriptMarkdown();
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

  async function exportSubtitles() {
    if (!canExportSubtitles || subtitleActionsDisabled || copying.current || exportPending.current) return;
    exportPending.current = true;
    setBusy(true);
    setMessage('');
    try {
      const result = await exportRecordingSubtitles(recording, recordingTitle, originalText);
      if (result === 'incomplete') setMessage('The destination may contain an incomplete subtitle file. Save again with a new filename.');
      if (result === 'occupied') setMessage('That document already contains data. Save again with a new filename.');
      if (result === 'saved') setMessage('Subtitle file saved.', 'success');
    } catch {
      setMessage(ios ? 'Could not share the subtitles. Try again.' : 'Could not save the subtitles. Try again.');
    } finally {
      exportPending.current = false;
      setBusy(false);
    }
  }

  function readTranscriptMarkdown() {
    return transcriptMarkdown(recordingTitle, recording.name, {
      readDraft: async () => {
        // Android can retain a Draft document even when the optional editor is disabled.
        if (!android) return undefined;
        if (!draftDocument) throw new Error('The saved Draft revision is unavailable.');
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
  }

  async function prepareCopy(plainRevision?: string) {
    if (!onCopyRecording || copying.current || exportPending.current || busy || summaryLocked || dirty || editingReader || showOriginal || showSummaryTools || workspace?.disabled) return;
    copying.current = true;
    setPreparingCopy(true);
    setMessage('');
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
    if (copying.current || exportPending.current || submission.current || !canGoBack || workspace?.disabled) return;
    const goBack = () => {
      if (showInfo) setShowInfo(false);
      else if (showSummaryTools) {
        setShowSummaryTools(false);
        setOpenSavedInDraft(false);
      }
      else if (showOriginal) setShowOriginal(false);
      else if (editingReader) {
        if (dirty) {
          setDraft(beforeEdit.current);
          setDirty(false);
        }
        setEditingReader(false);
      } else {
        // Native dismissal can precede React teardown by a full request.
        // Cancel pending setup before another awaited check can post a grant.
        restoreLifetime.current?.abort();
        statusRead.current?.controller.abort();
        workspace?.pause();
        onClose();
      }
    };
    if (dirty) {
      confirmRecorderAction('Discard unsaved revision?', 'Your saved transcript will not change.', 'Discard', goBack, 'Keep editing', true);
    } else goBack();
  }

  // Web can switch an inspector or handle browser Back without bypassing the existing
  // transcription and unsaved-revision guards. Native keeps its modal/navigation.
  const webBackLabel = showInfo ? 'Back to recording' : showSummaryTools && pane === 'summary' ? 'Back to summary'
    : showOriginal || editingReader || showSummaryTools ? 'Back to transcript' : backLabel;
  const webBackDisabled = !canGoBack || !!workspace?.disabled || editingDraft;
  useEffect(() => workspace?.web?.registerNavigation({
    back: () => {
      // Draft's editor owns a separate unsaved document and its own guarded close.
      if (editingDraft) return;
      if (showSavedSummary) setShowSavedSummary(false);
      else requestClose();
    },
    backLabel: webBackLabel,
    backDisabled: webBackDisabled,
    canSwitch: () => !webBackDisabled && !dirty && !submission.current
      && !copying.current && !exportPending.current && !showSavedSummary,
  }));

  function selectPane(next: RecordingPane) {
    if (next === pane || (next === 'summary' && !nativeDetail && (publicStore || stagingInterviewBridge))
      || exportPending.current || !canGoBack || dirty || workspace?.disabled) return;
    if (!nativeDetail && pane === 'transcript') workspace?.pause();
    setPane(next);
  }

  const canChooseSpeakers = !stagingInterviewBridge && !busy && (!operation || operationEnded);
  const canUseFree = !isOpenAI && gatewayAvailable(service);
  const canChangeInnoSagePlan = canUseFree && canChooseSpeakers && (proAvailable || proDenied);
  const retryService = () => {
    setMessage('');
    setConnecting(true);
    setRestoreAttempt(attempt => attempt + 1);
  };
  const exportDisabled = busy || preparingCopy || dirty || revisionReadFailed || summaryLocked;
  const hasSavedTranscriptEdit = !revisionReadFailed && (draftRevision > 0 || revision.exists);
  const input = { color: palette.onSurface, backgroundColor: palette.surfaceContainerLow, borderColor: palette.outline, borderWidth: 1, borderRadius: 10, padding: spacing.md };
  const originalText = job?.transcript ?? '';
  const canExportSubtitles = useMemo(() => canExportRecordingSubtitles(originalText), [originalText]);
  const subtitleActionsDisabled = busy || preparingCopy || summaryLocked || !!workspace?.disabled;
  const identificationMessage = identificationNotice((paidOperation ?? freeOperation)?.identifySpeakers === true, job?.speakerLabeling);
  const readerText = showOriginal ? originalText
    : seededRevision.current ? draft : readableSpeakerTranscript(originalText, job?.speakerLabeling?.transcript);
  function renderTimeCue(start?: string, end?: string, trusted = true) {
    if (!start) return null;
    const label = end ? `${start} – ${end}` : start;
    // Native video transcript cues use the extracted audio clock. Markers and
    // the player already use the movie clock.
    const videoOffset = videoTiming?.uri === recordingUri ? videoTiming.offsetMs : undefined;
    const offsetMs = videoDetail ? videoOffset : 0;
    const time = trusted && !showOriginal && offsetMs !== undefined
      ? playableTranscriptTime(start, workspace?.duration, offsetMs) : undefined;
    const seek = workspace?.seekTo;
    const caption = <Text style={[typography.caption, { color: palette.onTertiaryContainer, fontWeight: '600', fontVariant: ['tabular-nums'] }]}>{label}</Text>;
    if (time === undefined || !seek) return <View style={{
      alignSelf: 'flex-start', backgroundColor: palette.tertiaryContainer,
      paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: 6,
    }}>{caption}</View>;
    return <Pressable accessibilityRole="button" accessibilityLabel={`Seek to ${start}`}
      disabled={workspace?.disabled} onPress={() => seek(time)} style={({ pressed }) => ({
        alignSelf: 'flex-start', minHeight: 48, minWidth: 48, justifyContent: 'center',
        paddingHorizontal: spacing.sm, borderRadius: 6,
        backgroundColor: pressed ? palette.secondaryContainer : palette.tertiaryContainer,
      })}>{caption}</Pressable>;
  }
  const plainReader = complete ? (
    <View style={{ gap: spacing.lg }}>
      {!readerText.trim() ? <Text style={[typography.body, { color: palette.onSurfaceVariant }]}>This revision is empty.</Text> : null}
      {transcriptReaderBlocks(readerText).map((block, index) => (
        <View key={index} style={{ gap: spacing.xs }}>
          {renderTimeCue(block.timestamp, block.endTimestamp, showOriginal || !hasSavedTranscriptEdit)}
          {block.text ? <Text selectable style={[typography.body, { color: palette.onSurface, fontSize: 17, lineHeight: 26 }]}>{block.text}</Text> : null}
        </View>
      ))}
    </View>
  ) : null;
  const numberedReader = deviceProfilesEnabled && !showOriginal
    ? <DeviceVoiceReader operation={paidOperation} restoring={connecting} recordingName={recording.name} uri={recording.uri}
        original={originalText} speakers={job?.speakerLabeling} hasSavedEdit={hasSavedTranscriptEdit}
        renderTimestamp={workspace ? renderTimeCue : undefined} pauseRecording={workspace?.pause}>{plainReader}</DeviceVoiceReader>
    : plainReader;
  const recordedOn = recordingDate(recordingSummary?.createdAt);
  const recordingTime = (ios || android) && recording.name.startsWith('Recording-') ? recordingSummary?.label : undefined;
  const recordingMeta = recordedOn
    ? [recordingDayLabel(recordedOn, new Date()), recordingTime ? undefined : recordingTimeLabel(recordedOn, 'minute')]
    : [];
  const readerMeta = [
    ...recordingMeta,
    editingReader ? undefined : complete ? 'Saved on this device' : knownRecordingDuration(recordingSummary?.durationSeconds),
  ].filter(Boolean).join(' · ');
  const screenTitle = showOriginal ? 'Original transcript'
    : editingReader ? 'Edit transcript' : showSummaryTools ? 'Summary setup'
      : complete || revisionOnly ? 'Transcript' : operation ? 'Transcription status' : 'Transcribe';
  const iosEditing = ios && editingReader;
  const openEditor = () => {
    workspace?.pause();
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
  const readerOpen = complete && !editingReader && !showOriginal && !showSummaryTools;
  const canGenerateSubtitleTiming = !!onCopyRecording && (readerOpen || (revisionOnly && !revisionReadFailed))
    && !canExportSubtitles && recording.exists && (recording.size > 0 || !!workspace?.web?.prepareAudio);
  const originalAvailable = hasSavedTranscriptEdit || revisionReadFailed || readerText !== originalText || !!job?.speakerLabeling?.transcript;
  const reservedAudioBlocked = job?.state === 'RESERVED' && !!workspace?.web?.audioNeedsProof;
  const missingProBinding = usePro && paidOperation?.identifySpeakers && android && service === 'staging' && !proUploadBinding;
  const statusOnly = job?.uploadBlocked || (job?.state === 'RESERVED' && missingProBinding);
  const checkedMessage = statusOnly && !statusUnknown
    ? 'Upload permission cannot be verified. Keep this recording and check status only.'
    : reservedAudioBlocked
    ? 'This upload cannot resume with unverified audio. Create a verified audio copy on this device.'
    : observedStatus && tone === 'info' && operation && !isOpenAI && !complete ? message : undefined;
  let readerControls: ReaderControls | undefined;
  const showSavedSummaryAction = (summaryAvailable || summaryNeedsRecovery) && (readerOpen || revisionOnly || (!complete && !workspace));
  if (readerOpen || revisionOnly || showSavedSummaryAction) {
    readerControls = { more: [], bottom: [] };
    if (!publicStore && (readerOpen || revisionOnly)) {
      readerControls.share = { label: 'Share transcript', disabled: exportDisabled, onPress: () => { void exportTranscript(false); } };
      if (Platform.OS === 'web') readerControls.readShareMarkdown = readTranscriptMarkdown;
    }
    if (readerOpen) {
      readerControls.bottom.push({
        label: needsPlainCopy ? 'Edit a copy' : 'Edit', accessibilityLabel: needsPlainCopy ? 'Edit a plain-text copy' : 'Edit transcript',
        disabled: busy || preparingCopy || summaryLocked || revisionReadFailed || (showDraftEditor && !draftDocument)
          || (needsPlainCopy && !onCopyRecording), onPress: openEditor,
      });
      if (originalAvailable) {
        readerControls.more.push({ label: 'View original', disabled: busy || preparingCopy, onPress: () => {
          workspace?.pause();
          setShowOriginal(true);
        } });
      }
    }
    const summaryOptions = () => { if (!exportPending.current) setShowSummaryTools(true); };
    if (showSavedSummaryAction || (readerOpen && canGenerateSummary && summaryLoad.state.status === 'empty')) {
      readerControls.bottom.push({
        label: showSavedSummaryAction ? 'Open summary' : 'Summarize', disabled: busy || summaryLocked || preparingCopy,
        onPress: showSavedSummaryAction ? () => { if (!exportPending.current) setShowSavedSummary(true); } : summaryOptions,
      });
      if (readerOpen && canGenerateSummary && showSavedSummaryAction) {
        readerControls.more.push({ label: 'Summary options', disabled: busy || preparingCopy || summaryLocked, onPress: summaryOptions });
      }
    }
    if (!publicStore && android && (readerOpen || revisionOnly)) {
      readerControls.more.push({ label: 'Save Markdown file', disabled: exportDisabled, onPress: () => { void exportTranscript(true); } });
    }
    if (readerOpen && canExportSubtitles) {
      readerControls.more.push({ label: (ios ? 'Share ' : 'Save ') + (hasSavedTranscriptEdit ? 'original speech subtitles (.srt)' : 'subtitles (.srt)'),
        disabled: subtitleActionsDisabled, onPress: () => { void exportSubtitles(); } });
    } else if (canGenerateSubtitleTiming) {
      readerControls.more.push({ label: 'Generate subtitle timing', disabled: subtitleActionsDisabled,
        onPress: () => confirmRecorderAction('Generate subtitle timing',
          'This adds a copy to Library and keeps the original recording and transcript. ' + (publicStore
            ? 'Transcribe the copy with InnoSage to generate subtitle timing.'
            : 'Choose InnoSage in Settings under Transcription service before transcribing the copy.'),
          'Make copy', () => { void prepareCopy(); }) });
    }
    if (readerOpen && onCopyRecording && !canGenerateSubtitleTiming && !publicStore) {
      readerControls.more.push({ label: 'Transcribe again', disabled: busy || summaryLocked || preparingCopy,
        onPress: () => confirmRetranscription(() => { void prepareCopy(); }) });
    }
  }
  const workspaceVisible = !!workspace && !editingReader && !showOriginal && !showSummaryTools && !showInfo;
  const nativeDocumentActions: ReaderCommand[] = [];
  if (workspaceVisible && workspace && nativeDetail) {
    if (pane === 'transcript' && readerControls) {
      const edit = readerControls.bottom.find(command => command.accessibilityLabel?.startsWith('Edit'));
      if (edit) nativeDocumentActions.push({ ...edit, label: edit.accessibilityLabel ?? edit.label });
      if (readerControls.share) nativeDocumentActions.push(readerControls.share);
      nativeDocumentActions.push(...readerControls.more.filter(command => command.label !== 'Summary options'));
    }
    const share = { ...workspace.share, disabled: workspace.share.disabled || !canGoBack || workspace.disabled };
    readerControls = {
      menuLabel: 'More recording actions', more: [
        { label: 'Send to AI', recordingAction: 'send', disabled: share.disabled,
          onPress: () => { workspace.pause(); setSending(true); } },
      ], bottom: [], share,
    };
    if (nativeDetail.smaller) readerControls.more.push({
      ...nativeDetail.smaller, disabled: nativeDetail.smaller.disabled || !canGoBack || workspace.disabled,
    });
    if (workspace.remove) {
      const deletion = { label: recordingTitle, disabled: !!share.disabled, onDelete: workspace.remove };
      readerControls.more.push({
        label: 'Delete recording', recordingAction: 'delete', disabled: deletion.disabled,
        onPress: () => confirmRecordingDeletion(deletion),
      });
    }
  } else if (workspaceVisible && workspace) {
    const existing = readerControls;
    const narrow = width <= 340 || (width < 390 && fontScale >= 1.3);
    const audio = { ...workspace.share, disabled: workspace.share.disabled || !canGoBack || workspace.disabled };
    const info = { label: 'Recording info', disabled: !canGoBack, onPress: () => { workspace.pause(); setShowInfo(true); } };
    readerControls = { menuLabel: 'More recording actions', more: [info], bottom: [], share: workspace.web || narrow ? undefined : audio };
    readerControls.more.push({ label: 'Send to AI', disabled: audio.disabled,
      onPress: () => { workspace.pause(); setSending(true); } });
    const browserShare = pane === 'transcript' && existing?.share && existing.readShareMarkdown;
    if (browserShare && existing?.share) {
      if (narrow) readerControls.overflowShare = { label: existing.share.label, disabled: existing.share.disabled, readMarkdown: browserShare };
      else {
        readerControls.share = existing.share;
        readerControls.readShareMarkdown = browserShare;
      }
    }
    if (!workspace.web && (narrow || browserShare)) readerControls.more.push(audio);
    if (pane === 'transcript' && existing) {
      const edit = existing.bottom.find(command => command.accessibilityLabel?.startsWith('Edit'));
      if (edit) readerControls.more.push({ ...edit, label: edit.accessibilityLabel ?? edit.label });
      if (existing.share && !browserShare) readerControls.more.push(existing.share);
      readerControls.more.push(...existing.more.filter(command => command.label !== 'Summary options'));
    }
    if (pane === 'summary' && canGenerateSummary && (summaryAvailable || summaryNeedsRecovery)) readerControls.more.push({
      label: 'Summary options', disabled: summaryLocked, onPress: () => setShowSummaryTools(true),
    });
  }
  const emptyWorkspace = workspaceVisible && !workspace?.disabled && !complete && !original.exists && !revisionOnly
    && !hasSavedTranscriptEdit && !revisionReadFailed && !connecting && !operation && !job && !earlierServiceJob
    && !statusUnknown && !checkingStatus && !proDenied && canGoBack && !busy && !preparingCopy && !unsavedOpenAI;
  const notices = (!canGoBack || (message && !checkedMessage)) ? <View style={{ gap: spacing.sm }}>
    {!canGoBack ? <Text accessibilityLiveRegion="polite" style={{ color: palette.onSurfaceVariant }}>
      {unsavedOpenAI ? 'Save the transcript before leaving.' : 'Keep this page open until this step finishes.'}
    </Text> : null}
    {message && !checkedMessage ? <View style={{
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
  </View> : null;
  const OpenAIActionButton = workspaceVisible ? RecordingActionButton : ActionButton;
  const openAIAction = isOpenAI && operation && !unsavedOpenAI && workspace?.web?.audioNeedsProof
    ? <Text style={[typography.body, { color: palette.text }]}>The earlier OpenAI request has no verifiable status here. Create a verified audio copy on this device instead of retrying that request.</Text>
    : isOpenAI ? <>
    {unsavedOpenAI ? <Text style={[typography.body, { color: palette.text }]}>Your transcript is ready. Retry saving it to this device.</Text> : <>
      <Text style={[typography.body, { color: palette.text }]}>Send this M4A to OpenAI using your project quota. The recording must be under 25 MB.</Text>
      <Text style={[typography.dayLabel, { color: palette.muted }]}>If the connection drops, OpenAI can’t confirm the status here. Retrying may send the audio twice.</Text>
    </>}
    {busy || connecting ? <ActivityIndicator color={palette.primary} accessibilityLabel="Connecting to OpenAI" /> : (openAIConfigured || unsavedOpenAI) ? (
      <OpenAIActionButton title={unsavedOpenAI ? 'Retry save' : operation ? 'Retry transcription' : 'Transcribe'}
        variant="primary" onPress={submit} />
    ) : (
      <Text style={{ color: palette.text }}>Verify and save your OpenAI API key in Transcription service.</Text>
    )}
  </> : null;
  const confirmOpenAITranscription = () => confirmRecorderAction(
    'Transcribe audio?',
    videoDetail
      ? 'Send only this video’s audio to OpenAI using your project quota. The video stays on this device. The audio must be under 25 MB.'
      : 'Send a copy of this audio to OpenAI using your project quota. The original stays on this device. The audio must be under 25 MB.',
    'Send audio and transcribe', () => { void submit(); },
  );
  const content = (
    <KeyboardAvoidingView behavior={ios ? 'padding' : 'height'} style={{ flex: 1 }}>
      {readerControls && notices ? <View style={{ alignSelf: 'center', width: '100%', maxWidth: 680,
        paddingHorizontal: spacing.xl, paddingVertical: spacing.sm }}>{notices}</View> : null}
      <TranscriptScroll key={screenTitle}
        readingPosition={readerOpen || (workspaceVisible && revisionOnly) ? readingPosition : workspaceVisible ? freshPosition : undefined}
        nativeID={readerControls ? 'saved-transcript-reader' : undefined} testID="transcript-scroll" keyboardShouldPersistTaps="handled" contentContainerStyle={{
        alignSelf: 'center', width: '100%', maxWidth: 680, paddingHorizontal: spacing.xl,
        paddingTop: workspaceVisible ? spacing.md : spacing.xxl, paddingBottom: workspaceVisible ? spacing.xl : spacing.xxxl,
        flexGrow: emptyWorkspace ? 1 : undefined, gap: spacing.xl,
      }}>
        {!workspaceVisible ? <View style={{ gap: spacing.xs, paddingBottom: spacing.xl, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.outlineVariant }}>
          <Text accessibilityRole="header" style={[typography.title, { color: palette.onSurface }]}>
            {recordingTime ? `Recording at ${recordingTime}` : recordingTitle}
          </Text>
          {readerMeta ? <Text style={[typography.dayLabel, { color: palette.onSurfaceVariant }]}>{readerMeta}</Text> : null}
        </View> : null}
        {readerControls ? null : notices}
        {(complete || job?.state === 'NO_SPEECH') && cleanupRetryNeeded ? <Text accessibilityLiveRegion="polite" style={[typography.body, { color: palette.muted }]}>
          {complete ? 'Saved locally. Service cleanup will retry when reopened.' : 'This transcription is finished. Reopen the recording to retry service cleanup.'}
        </Text> : null}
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
              {numberedReader}
              {!publicStore && !showOriginal && identificationMessage ? <SpeakerIdentificationNotice message={identificationMessage} /> : null}
            </>}
            {canGenerateSummary && showSummaryTools ? showDraftEditor ? <DraftSummary key={recordingUri} recordingUri={recordingUri} original={original}
              openSavedInDraft={openSavedInDraft}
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
          </>
        ) : audioSubmissionBlocked && !unsavedOpenAI &&
          (!operation || operationEnded || job?.state === 'RESERVED' || earlierServiceJob || isOpenAI) ? (
          videoDetail?.unavailable ? <RecordingEmptyState kind="transcript" mobile video unavailable={videoDetail.unavailable} /> : null
        ) : earlierServiceJob ? (
          onCopyRecording ? <RetranscribeAction earlierService disabled={busy || preparingCopy} onPress={() => prepareCopy()} /> : null
        ) : isOpenAI ? (
          emptyWorkspace ? <RecordingEmptyState kind="transcript" mobile={!!nativeDetail} video={!!videoDetail}
            onAction={nativeDetail && openAIConfigured ? confirmOpenAITranscription : undefined}>
            {nativeDetail && openAIConfigured ? null : openAIAction}
          </RecordingEmptyState> : openAIAction
        ) : (
          <InnoSageTranscriptAction
            loading={connecting}
            serviceReady={serviceReady}
            proTransferBlocked={!!(operationEnded && missingProBinding)}
            canUseFree={canUseFree}
            supportsPro={supportsPro}
            publicMode={publicStore}
            stagingAudioOnly={stagingInterviewBridge}
            showEmptyState={emptyWorkspace}
            webLibrary={!!workspace?.web}
            nativeDetail={!!nativeDetail}
            importedVideo={!!videoDetail || !!workspace?.web?.prepareAudio}
            usePro={usePro}
            canChoosePro={canChangeInnoSagePlan}
            proDenied={proDenied}
            isProduction={service === 'production'}
            hasOperation={!!operation}
            jobState={statusOnly ? 'Reserved · status only' :
              reservedAudioBlocked ? 'Original upload reserved' : job && (stateLabels[job.state] ?? job.state)}
            operationEnded={operationEnded}
            operationPending={!!operation && (!job || pending.has(job.state))}
            statusUnknown={statusUnknown}
            identifySpeakers={identifySpeakers}
            canChooseSpeakers={canChooseSpeakers}
            busy={busy}
            checkingStatus={checkingStatus}
            retryingRecovery={retryingHandoff}
            onResumeSetup={android && service === 'staging' && sameOperationRecovery && paidOperation &&
              statusUnknown && missingSetup === paidOperation.id ? confirmSetup : undefined}
            onRetryRecovery={sameOperationRecovery && paidOperation && !retryBlocked
              ? retryHandoff : undefined}
            confirmRestart={operationEnded && (stagingInterviewBridge || (sameOperationRecovery && !!paidOperation))}
            handoffUnconfirmed={job?.handoffUnconfirmed === true}
            checkedMessage={checkedMessage}
            handoffDiagnostic={job?.handoffUnconfirmed && !publicStore && !stagingInterviewBridge && paidOperation &&
              diagnosticApplies(handoffSnapshot, { recording: recording.name, service, operation: paidOperation })
              ? <HandoffDiagnosticButton key={JSON.stringify([operationKey, service, paidOperation.id,
                paidOperation.workerURL, paidOperation.accountScope, paidOperation.identifySpeakers, paidOperation.sourceBytes])}
                diagnostic={handoffSnapshot.diagnostic} /> : undefined}
            onUsePro={value => { setUsePro(value); setProDenied(false); setMessage(''); }}
            onIdentifySpeakers={setIdentifySpeakers}
            onRetryService={retryService}
            onCheckStatus={checkOperationStatus}
            statusOnlyHandoff={android && !publicStore && service === 'staging' && paidOperation?.identifySpeakers}
            onTranscribe={submit}
          />
        )}
        {nativeDocumentActions.length ? <View style={{ alignItems: 'flex-start' }}>
          {nativeDocumentActions.map(command => <ActionButton key={command.label} title={command.label}
            accessibilityLabel={command.accessibilityLabel} variant="text" fullWidth={false}
            disabled={command.disabled} onPress={command.onPress} />)}
        </View> : null}
      </TranscriptScroll>
    </KeyboardAvoidingView>
  );
  const summaryContent = <TranscriptScroll key="summary" readingPosition={summaryPosition}
    keyboardShouldPersistTaps="handled" contentContainerStyle={{
      width: '100%', maxWidth: 680, alignSelf: 'center', flexGrow: 1, paddingHorizontal: spacing.xl,
      paddingVertical: spacing.md, gap: spacing.md,
    }}>
    {summaryAvailable || summaryNeedsRecovery ? <>
      {summaryAvailable && canGenerateSummary && showDraftEditor ? <ActionButton title="Open in Draft" fullWidth={false} variant="tonal" onPress={() => {
        setOpenSavedInDraft(true);
        setShowSummaryTools(true);
      }} /> : null}
      <SavedSummaryReader load={summaryLoad} recordingTitle={recordingTitle} onClose={() => selectPane('transcript')} inline />
      {nativeDetail && canGenerateSummary ? <ActionButton title="Summary options" variant="text" fullWidth={false}
        disabled={summaryLocked} onPress={() => setShowSummaryTools(true)} /> : null}
    </> : summaryLoad.state.status === 'loading' || (connecting && !complete)
      ? <ActivityIndicator accessibilityLabel="Opening summary" color={palette.primary} />
    : canGenerateSummary ? <ActionButton title="Summarize" variant="primary" onPress={() => setShowSummaryTools(true)} />
    : <RecordingEmptyState kind="summary" mobile={!!nativeDetail} onAction={() => selectPane('transcript')} />}
  </TranscriptScroll>;
  const infoContent = <ScrollView contentContainerStyle={{ padding: spacing.xl, gap: spacing.md }}>
    <Text accessibilityRole="header" selectable style={[typography.title, { color: palette.onSurface }]}>{recordingTitle}</Text>
    <Text style={[typography.body, { color: palette.secondary }]}>{recordingProvenance(recordingSummary)}</Text>
    {workspace?.remove ? <RecordingDeleteAction label={recordingTitle}
      disabled={!canGoBack || !!workspace.disabled || !!workspace.share.disabled} onDelete={workspace.remove} /> : null}
    {workspace?.message ? <Text accessibilityLiveRegion="polite" style={{ color: palette.onErrorContainer, backgroundColor: palette.errorContainer }}>{workspace.message}</Text> : null}
  </ScrollView>;
  const sendSheet = sending && workspace ? <MeetingShare source={{
    uri: videoDetail && !recording.exists ? undefined : recording.uri, clip: workspace.clip,
    duration: workspace.clip ? workspace.clip.durationMs / 1000 : recordingSummary?.durationSeconds ?? workspace.duration }}
    close={() => setSending(false)} /> : null;
  if (workspace?.web) {
    return <>
      {sendSheet}
      {workspace.web.renderDetail({
        title: workspaceVisible ? recordingTitle : showInfo ? 'Recording info' : screenTitle,
        onBack: requestClose, backLabel: webBackLabel, backDisabled: webBackDisabled,
        readerControls: showInfo ? undefined : readerControls,
        localAudioOperation: workspace.web.prepareAudio ? {
          id: operation, ...localAudioRecoveryPolicy({
            unverified: !!workspace.web.audioNeedsProof, loading: connecting || busy, bound: !!operation,
            openAI: isOpenAI, earlierService: earlierServiceJob, statusUnknown, terminal: operationEnded,
            complete, unsavedResult: !!unsavedOpenAI, state: job?.state,
          }),
        } : undefined,
        workspaceHeader: workspaceVisible ? {
          metadata: recordingProvenance(recordingSummary, 'web-library'),
          player: pane === 'transcript' ? workspace.player : null,
          share: { ...workspace.share, disabled: workspace.share.disabled || !canGoBack || workspace.disabled },
        } : undefined,
        children: workspaceVisible ? <>
          {workspace.web.renderTabs({ pane, summary: !publicStore, disabled: !canGoBack || !!workspace.disabled, onSelect: selectPane })}
          {workspace.message ? <Text accessibilityLiveRegion="polite" style={[typography.body, {
            color: palette.onErrorContainer, backgroundColor: palette.errorContainer, marginHorizontal: spacing.xl, padding: spacing.sm,
          }]}>{workspace.message}</Text> : null}
          <View nativeID="recorder-document-panel" accessibilityRole="tabpanel" aria-labelledby={'recorder-tab-' + pane}
            style={{ flex: 1, minHeight: 0 }}>
            {pane === 'transcript' ? content : summaryContent}
          </View>
        </> : showInfo ? infoContent : content,
      })}
      {showDraftEditor && editingDraft && draftDocument ? <RecorderDraftHost document={draftDocument} title={recordingTitle}
        initial={draft} onClose={() => setEditingDraft(false)} onCommitted={snapshot => {
          setDraftRevision(snapshot.revision);
          setDraft(draftText(snapshot));
        }} /> : null}
      {!publicStore && showSavedSummary ? <SavedSummaryReader load={summaryLoad} recordingTitle={recordingTitle} backLabel="Back to transcript"
        onClose={() => setShowSavedSummary(false)} /> : null}
    </>;
  }
  return (
    <Modal onRequestClose={requestClose}>
      {sendSheet}
      {iosEditing ? <SafeAreaView style={{ flex: 1, backgroundColor: palette.background }}>
        <AppHeader title={screenTitle} onBack={requestClose} backLabel="Cancel editing" backDisabled={!canGoBack}
          leadingText="Cancel" confirmAction={{ label: 'Save', accessibilityLabel: 'Save revision',
            onPress: () => { void save(); }, disabled: busy || revisionReadFailed || !dirty }} />
        {content}
      </SafeAreaView> : <DetailShell title={workspaceVisible ? recordingTitle : showInfo ? 'Recording info' : screenTitle}
        compactBack quietTitle={!workspaceVisible} compactRecording={workspaceVisible}
        onBack={requestClose} readerControls={showInfo ? undefined : readerControls}
        backDisabled={!canGoBack || workspace?.disabled}
        backLabel={showInfo ? 'Back to recording' : showSummaryTools && pane === 'summary' ? 'Back to summary'
          : showOriginal || editingReader || showSummaryTools ? 'Back to transcript' : backLabel}>
        {workspaceVisible && workspace ? <>
          <Text style={[typography.dayLabel, { color: palette.secondary, marginHorizontal: spacing.xl }]}>
            {nativeDetail?.metadata ?? recordingProvenance(recordingSummary)}
          </Text>
          {nativeDetail ? workspace.player : null}
          <RecordingDetailTabs pane={pane} summary={!!nativeDetail || (!publicStore && !stagingInterviewBridge)}
            markers={!!nativeDetail} disabled={!canGoBack || !!workspace.disabled} onSelect={selectPane} />
          {!nativeDetail && pane === 'transcript' ? workspace.player : null}
          {workspace.message ? <Text accessibilityLiveRegion="polite" style={[typography.body, {
            color: palette.onErrorContainer, backgroundColor: palette.errorContainer, marginHorizontal: spacing.xl, padding: spacing.sm,
          }]}>{workspace.message}</Text> : null}
          {pane === 'markers' && nativeDetail ? <RecordingMarkers recording={recording} position={nativeDetail.position}
            currentPosition={nativeDetail.currentPosition} duration={workspace.duration ?? recordingSummary?.durationSeconds}
            disabled={!canGoBack || !!workspace.disabled} available={nativeDetail.available} seekTo={workspace.seekTo} />
            : pane === 'summary' ? summaryContent : content}
        </> : showInfo ? infoContent : content}
      </DetailShell>}
      {showDraftEditor && editingDraft && draftDocument ? <RecorderDraftHost document={draftDocument} title={recordingTitle}
        initial={draft} onClose={() => setEditingDraft(false)} onCommitted={snapshot => {
          setDraftRevision(snapshot.revision);
          setDraft(draftText(snapshot));
        }} /> : null}
      {!publicStore && showSavedSummary ? <SavedSummaryReader load={summaryLoad} recordingTitle={recordingTitle} backLabel="Back to transcript"
        onClose={() => setShowSavedSummary(false)} /> : null}
    </Modal>
  );
}
