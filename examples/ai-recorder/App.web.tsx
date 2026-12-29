import { useEffect, useReducer, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, useColorScheme, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { ShareSource } from './captureDevices.web';
import { useCaptureSetup } from './useCaptureSetup.web';
import { VideoSession, mobileCamera } from './videoSession.web';
import { ModeBar, VideoCapture } from './ui/VideoCapture.web';
import { useMeetingAudio } from './useMeetingAudio.web';
import {
  copyMeetingForTranscription,
  deleteMeeting,
  importLibraryMedia,
  pickBrowserFile,
  saveImportedVideo,
  saveFollowUp,
  finishFollowUp,
  type saveMeeting,
} from './meetingLibrary.web';
import { libraryImportAction } from './libraryImport';
import { DeviceVoiceSettings } from './DeviceVoiceScreens';
import { ProSettings } from './ProSettings.web';
import { BrowserRecordingDetail, downloadRecordingBlob } from './browser-recording-detail.web';
import { selectedService } from './ProAccess';
import { services } from './ServiceConfig';
import { RootShell } from './ui/RootShell.web';
import { ActionButton } from './ui/ActionButton';
import { SettingsRow } from './ui/SettingsRow';
import { CaptureOptions } from './ui/CaptureOptions.web';
import { WebLibraryWorkspace, type WebLibraryHandle } from './ui/library-workspace.web';
import type { WebRecordingNavigation } from './ui/recording-workspace';
import { RecordView } from './ui/record-view';
import { handoffReducer, initialHandoff, locateRecording } from './ui/libraryHandoff';
import { hasSavedFeedback } from './ui/recordFeedback';
import { canSwitchDestination, type CapturePhase, type RootDestination } from './ui/navigation';
import {
  formatRecordingTime,
  type RecordingSummary,
} from './ui/recording-display';
import { ThemeProvider, useTheme } from './ui/theme';

const detailHistoryKey = 'recorderLibraryDetail';

type LocalNotice = {
  text: string;
  tone: 'info' | 'error' | 'success';
};

function recordHelperText(
  available: boolean,
  phase: CapturePhase,
  captureLabel: string,
  surface: ShareSource
): string {
  if (!available) {
    return 'Meeting audio recording is not supported in this browser. Open Recorder in desktop Chrome to record shared tab audio with your headset microphone.';
  }
  if (phase === 'starting') {
    return surface === 'browser'
      ? 'Choose the meeting Chrome Tab with Share tab audio enabled, then allow microphone access.'
      : 'Choose Entire Screen with Also share system audio enabled (or switch to Chrome Tab with Share tab audio), then allow microphone access.';
  }
  if (phase === 'recording') {
    return captureLabel || 'Recording shared meeting audio and microphone.';
  }
  if (phase === 'saving') {
    return 'Saving recording on this device…';
  }
  return 'For a video with both views, choose Screen + camera.';
}

function RecorderWebScreen() {
  const { palette, spacing, typography } = useTheme();
  const [destination, setDestination] = useState<RootDestination>('record');
  const [showPro, setShowPro] = useState(false);
  const [notice, setNotice] = useState('');
  const [noticeForLibrary, setLibraryNotice] = useState<LocalNotice>();
  const [detailError, setDetailError] = useState('');
  const [serviceLabel, setServiceLabel] = useState<string>();
  const [serviceState, setServiceState] = useState<'loading' | 'ready' | 'error'>('loading');

  const {
    phase,
    message,
    durationMillis,
    savedUri,
    recordings,
    libraryStatus,
    available,
    captureLabel,
    unsaved,
    acknowledgeDownloadedCopy,
    refresh,
    start,
    stop,
    upgradeIncomplete,
  } = useMeetingAudio();
  const libraryNotice: LocalNotice | undefined = noticeForLibrary ?? (upgradeIncomplete ? {
    text: 'Some earlier sessions could not be updated. Close older Recorder tabs, check free space and reload before deleting a recording.',
    tone: 'error',
  } : undefined);
  const [, renderVideo] = useReducer(n => n + 1, 0);
  const [video] = useState(() => new VideoSession(mobileCamera(), renderVideo, () => {
    void refresh().catch(() => setLibraryNotice({ text: 'Could not refresh Library status.', tone: 'error' }));
  }));
  const [videoMode, setVideoMode] = useState(video.mobile);
  const [continuing, setContinuing] = useState<RecordingSummary>();
  const discard = useRef(false);

  function returnToRecording() {
    video.publisher = undefined;
    video.continuationMode = undefined;
    video.reset();
    setContinuing(undefined);
    setVideoMode(video.mobile);
    setDestination('library');
  }

  function continueRecording(recording: RecordingSummary) {
    if (video.locked || unsaved || phase !== 'idle' || !detailNavigation.current?.canSwitch()) return;
    discard.current = false;
    video.continuationMode = recording.videoKind;
    video.reset();
    setVideoMode(!!recording.videoKind);
    setContinuing(recording);
    const publish: typeof saveMeeting = async (name, blob, duration, recordedAt, videos) => {
      if (!discard.current) {
        // The durable pending take is recoverable even if the browser closes
        // mid-encode. It is never published as a second Library item.
        await saveFollowUp(recording.uri, name, blob, duration, recordedAt, videos);
        try { await finishFollowUp(recording.uri, name); }
        catch { /* Detail offers Retry and Discard from the persisted take. */ }
      }
      await refresh().catch(() => {});
      returnToRecording();
      return recording.uri;
    };
    video.publisher = publish;
    setDestination('record');
  }

  function cancelContinuation() {
    discard.current = true;
    if (video.active) void video.stop();
    else if (phase === 'recording') stop();
    else if (video.stage === 'failed' || video.stage === 'incomplete') {
      video.acknowledgeBackup();
      returnToRecording();
    } else returnToRecording();
  }
  const setup = useCaptureSetup(available && !videoMode);
  useEffect(() => {
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (video.locked) { e.preventDefault(); e.returnValue = true; }
    };
    const leave = () => video.leave();
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, [video]);

  function changeMode(next: boolean) {
    if (continuing || videoMode === next || video.locked || phase !== 'idle' || unsaved || video.mobile) return;
    video.reset();
    setVideoMode(next);
    setNotice('');
    dispatchHandoff({ type: 'reset' });
  }

  const [handoff, dispatchHandoff] = useReducer(handoffReducer, initialHandoff);
  const library = useRef<WebLibraryHandle>(null);
  const detailNavigation = useRef<WebRecordingNavigation | undefined>(undefined);
  const detailHistoryClosing = useRef(false);
  const [detailControls, setDetailControls] = useState({ label: 'Back to Library', disabled: false, locked: false });
  const originRow = useRef<string | undefined>(undefined);
  const returnFocus = useRef<string | null | undefined>(undefined);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [selectedUri, setSelectedUri] = useState<string>();
  const [editDetailCopy, setEditDetailCopy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const importAttempt = useRef<AbortController | null>(null);
  useEffect(() => () => importAttempt.current?.abort(), []);
  const deletingRef = useRef(false);
  const selectionRequest = useRef(0);

  const [unsavedUrl, setUnsavedUrl] = useState<string>();
  const [downloadedUnsavedCopy, setDownloadedUnsavedCopy] = useState(false);

  const selectedRecording = destination === 'library' && selectedUri
    ? recordings.find(item => item.uri === selectedUri)
    : undefined;

  useEffect(() => {
    if (!savedUri) return;
    dispatchHandoff({ type: 'saved', uri: savedUri });
  }, [savedUri]);

  useEffect(() => {
    let current = true;
    void selectedService()
      .then(id => {
        if (!current) return;
        setServiceLabel(services[id].label);
        setServiceState('ready');
      })
      .catch(() => {
        if (!current) return;
        setServiceLabel(undefined);
        setServiceState('error');
      });
    return () => { current = false; };
  }, [showPro]);

  useEffect(() => {
    setDownloadedUnsavedCopy(false);
    if (!unsaved) {
      setUnsavedUrl(undefined);
      return;
    }
    dispatchHandoff({ type: 'reset' });
    const url = URL.createObjectURL(unsaved.blob);
    setUnsavedUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [unsaved]);

  useEffect(() => {
    const request = handoff.request;
    if (destination !== 'library' || !request || request.located) return;
    return locateRecording(() => {
      if (!library.current?.locateRecording(request.uri)) return false;
      dispatchHandoff({ type: 'located', id: request.id });
      return true;
    }, () => {
      dispatchHandoff({ type: 'expire', id: request.id });
      setLibraryNotice({
        text: 'Find your saved recording by its date and time in Library.',
        tone: 'info',
      });
    });
  }, [destination, recordings, handoff.request]);

  useEffect(() => {
    const request = handoff.request;
    if (!request?.located) return;
    const timer = setTimeout(() => dispatchHandoff({ type: 'expire', id: request.id }), 5000);
    return () => clearTimeout(timer);
  }, [handoff.request]);

  // Keep the original row mounted in single-pane layouts. Focus restores after the
  // detail leaves the render tree; do not scroll a row that never left the window.
  useEffect(() => {
    if (selectedUri || returnFocus.current === undefined || destination !== 'library') return;
    const uri = returnFocus.current;
    returnFocus.current = undefined;
    if (uri === null) {
      library.current?.focusList();
      return;
    }
    return locateRecording(() => library.current?.focusRecording(uri) ?? false, () => library.current?.focusList());
  }, [selectedUri, destination]);

  useEffect(() => {
    if (!detailHistoryClosing.current && window.history.state?.[detailHistoryKey]) {
      // A reload resets the in-memory selection. Return to the original
      // workspace entry so Back does not first land on a duplicate URL.
      detailHistoryClosing.current = true;
      window.history.back();
    }
  }, []);

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      if (detailHistoryClosing.current) {
        detailHistoryClosing.current = false;
        return;
      }
      if (!selectedUri) {
        if (event.state?.[detailHistoryKey]) {
          const state = { ...event.state };
          delete state[detailHistoryKey];
          window.history.replaceState(state, '');
        }
        return;
      }
      if (!event.state?.[detailHistoryKey]) {
        // Reuse the same guarded Back action. If the user keeps a draft or a job
        // is busy, there is still one detail entry above the list.
        window.history.pushState({ ...event.state, [detailHistoryKey]: true }, '');
        detailNavigation.current?.back();
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [selectedUri]);

  const currentServiceText = serviceState === 'ready' && serviceLabel
    ? serviceLabel
    : serviceState === 'loading' ? 'Loading…' : 'Unavailable';

  const libraryActionBusy = importing || deleting;

  function registerDetailNavigation(navigation: WebRecordingNavigation) {
    detailNavigation.current = navigation;
    const next = { label: navigation.backLabel, disabled: navigation.backDisabled, locked: !navigation.canSwitch() };
    setDetailControls(value => value.label === next.label && value.disabled === next.disabled && value.locked === next.locked ? value : next);
    return () => { if (detailNavigation.current === navigation) detailNavigation.current = undefined; };
  }

  function closePlayback({ restoreFocus = true, reload = true } = {}) {
    ++selectionRequest.current;
    if (selectedUri && restoreFocus) returnFocus.current = originRow.current;
    originRow.current = undefined;
    setDetailError('');
    setSelectedUri(undefined);
    setEditDetailCopy(false);
    if (selectedUri && window.history.state?.[detailHistoryKey]) {
      detailHistoryClosing.current = true;
      window.history.back();
    }
    if (selectedUri && reload) void refresh().catch(() => setLibraryNotice({ text: 'Could not refresh Library status.', tone: 'error' }));
  }

  function navigate(next: RootDestination) {
    if (continuing || video.locked || !canSwitchDestination(phase) || libraryActionBusy || next === destination || (selectedUri && !detailNavigation.current?.canSwitch())) {
      return;
    }
    dispatchHandoff({ type: 'leave' });
    if (destination === 'library') closePlayback({ restoreFocus: false });
    if (destination === 'record') video.reset();
    setDestination(next);
    setNotice('');
    setLibraryNotice(undefined);
  }

  function openRecording(uri: string) {
    if (phase !== 'idle' || libraryActionBusy || detailHistoryClosing.current || selectedUri === uri
      || (selectedUri && !detailNavigation.current?.canSwitch())) return;
    if (!recordings.some(item => item.uri === uri)) {
      setLibraryNotice({
        text: 'This recording is no longer available on this device.',
        tone: 'error',
      });
      return;
    }
    showRecording(uri);
  }

  function showRecording(uri: string) {
    ++selectionRequest.current;
    dispatchHandoff({ type: 'leave' });
    setNotice('');
    setDetailError('');
    originRow.current = uri;
    setDetailControls({ label: 'Back to Library', disabled: false, locked: false });
    if (!selectedUri) {
      if (!window.history.state?.[detailHistoryKey]) window.history.pushState({ ...window.history.state, [detailHistoryKey]: true }, '');
    }
    setEditDetailCopy(false);
    setSelectedUri(uri);
  }

  function viewSavedRecording() {
    if (phase !== 'idle' || libraryActionBusy || selectedUri || !handoff.savedUri) return;
    if (!recordings.some(item => item.uri === handoff.savedUri)) {
      dispatchHandoff({ type: 'reset' });
      setNotice('This recording is no longer available on this device.');
      return;
    }
    closePlayback();
    dispatchHandoff({ type: 'view' });
    setNotice('');
    setLibraryNotice(undefined);
    setDestination('library');
  }

  function handlePressRecord() {
    if (phase === 'recording') {
      stop();
      return;
    }
    if (videoMode || !available || phase !== 'idle' || unsaved || libraryActionBusy || (!continuing && selectedUri) || !setup.canStart()) return;
    // Invoke synchronously inside the tap callback before any await so browser capture keeps user activation.
    start({ surface: setup.surface, microphoneId: setup.microphoneId }, video.publisher);
    if (!continuing) closePlayback();
    dispatchHandoff({ type: 'reset' });
    setNotice('');
    setLibraryNotice(undefined);
  }

  function handleDownloadUnsaved() {
    if (!unsaved || !unsavedUrl) return;
    downloadRecordingBlob(unsavedUrl, unsaved.filename);
    setDownloadedUnsavedCopy(true);
  }

  function handleAcknowledgeUnsavedCopy() {
    setDownloadedUnsavedCopy(false);
    acknowledgeDownloadedCopy();
    if (continuing) returnToRecording();
  }

  async function handleVideoImport() {
    if (phase !== 'idle' || importAttempt.current || deletingRef.current ||
        (selectedUri && !detailNavigation.current?.canSwitch())) return;
    const controller = new AbortController();
    importAttempt.current = controller;
    setImporting(true);
    setLibraryNotice(undefined);
    try {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm';
      const file = await pickBrowserFile(input, controller.signal);
      if (!file || controller.signal.aborted) return;
      setLibraryNotice({ text: 'Saving the original video in this browser…', tone: 'info' });
      const uri = await saveImportedVideo(file, controller.signal);
      try { await refresh(); }
      catch {
        setLibraryNotice({ text: 'Video saved. Reopen Library to refresh the list.', tone: 'info' });
        return;
      }
      setLibraryNotice(undefined);
      showRecording(uri);
    } catch (error) {
      setLibraryNotice(controller.signal.aborted ? undefined : {
        text: error instanceof Error ? error.message : 'Could not import this video.', tone: 'error',
      });
    } finally {
      importAttempt.current = null;
      setImporting(false);
    }
  }

  async function handleImportPress() {
    const input = fileInputRef.current;
    if (!input || phase !== 'idle' || deletingRef.current || (selectedUri && !detailNavigation.current?.canSwitch())) return;
    setLibraryNotice(undefined);
    const result = await importLibraryMedia({
      attempt: importAttempt, input,
      uuid: () => crypto.randomUUID(), setBusy: setImporting,
    });
    if (!result || result.kind === 'cancelled') return;
    if (result.kind === 'saved') {
      try { await refresh(); }
      catch { setLibraryNotice({ text: 'Audio imported. Reopen Library to refresh the list.', tone: 'info' }); return; }
    }
    setLibraryNotice({ text: result.message, tone: result.kind === 'saved' ? 'success' : 'error' });
  }

  async function openSmallerVideo(uri: string) {
    const requestId = ++selectionRequest.current;
    try { await refresh(); }
    catch {
      setLibraryNotice({ text: 'Smaller video saved. Reopen Library to refresh the list.', tone: 'info' });
      return;
    }
    if (requestId !== selectionRequest.current) return;
    setLibraryNotice({ text: 'Smaller video saved as a new recording.', tone: 'success' });
    showRecording(uri);
  }

  async function copyRecordingForTranscript(ownerUri: string, sourceUri: string, plainRevision?: string) {
    const requestId = ++selectionRequest.current;
    const newUri = await copyMeetingForTranscription(sourceUri, plainRevision, ownerUri);
    await refresh();
    if (requestId !== selectionRequest.current) return;
    setSelectedUri(newUri);
    setDetailError('');
    setEditDetailCopy(plainRevision !== undefined);
  }

  async function handleDeleteRecording(recording: RecordingSummary) {
    if (phase !== 'idle' || deletingRef.current || selectedUri !== recording.uri) return;
    const requestId = ++selectionRequest.current;
    deletingRef.current = true;
    setDeleting(true);
    setDetailError('');
    try {
      await deleteMeeting(recording.uri);
      await refresh();
      if (requestId !== selectionRequest.current) return;
      closePlayback({ restoreFocus: false, reload: false });
      returnFocus.current = null;
      deletingRef.current = false;
      setDeleting(false);
      setLibraryNotice({
        text: 'Recording deleted from this device.',
        tone: 'success',
      });
    } catch (error) {
      if (requestId !== selectionRequest.current) return;
      setDetailError(
        error instanceof Error && error.message
          ? error.message
          : 'Could not delete this recording. Try again.'
      );
    } finally {
      if (requestId === selectionRequest.current) {
        deletingRef.current = false;
        setDeleting(false);
      }
    }
  }

  const unsavedMessage =
    (!savedUri && message) || 'Not saved on this device. Download this audio now to keep a copy.';
  const captureMessage = unsaved || (savedUri && !handoff.savedUri) ? '' : message;
  const activeMessage = captureMessage || notice;
  const showSavedFeedback = !unsaved && hasSavedFeedback(phase, handoff.savedUri, activeMessage);
  const showShellNotice = Boolean(
    activeMessage &&
      destination !== 'record' &&
      !selectedRecording &&
      !showSavedFeedback
  );
  const showLibraryNotice = Boolean(
    libraryNotice && destination === 'library'
  );
  const libraryImport = destination === 'library'
    ? libraryImportAction(importing ? 'importing' : phase, deleting || (!!selectedUri && detailControls.locked),
        handleImportPress, () => importAttempt.current?.abort())
    : undefined;
  const helperText = recordHelperText(available, phase, captureLabel, setup.surface);
  const recordDisabled = phase === 'idle' && (setup.checking || setup.disconnected);

  const libraryNoticeBackground =
    libraryNotice?.tone === 'success'
      ? palette.inverseSurface
      : libraryNotice?.tone === 'error'
        ? palette.errorContainer
        : palette.surfaceContainer;
  const libraryNoticeInk =
    libraryNotice?.tone === 'success'
      ? palette.inverseOnSurface
      : libraryNotice?.tone === 'error'
        ? palette.onErrorContainer
        : palette.onSurface;

  return (
    <RootShell
      selected={destination}
      onSelect={navigate}
      enabled={!continuing && !video.locked && canSwitchDestination(phase) && !libraryActionBusy && (!selectedUri || !detailControls.locked)}
      libraryImport={libraryImport}
      compactDetailBack={selectedRecording ? { ...detailControls, onPress: () => detailNavigation.current?.back() } : undefined}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/mp4,.m4a,video/mp4,.mp4,video/quicktime,.mov"
        aria-hidden="true"
        tabIndex={-1}
        style={{ display: 'none' }}
      />
      {showPro ? <ProSettings onClose={() => setShowPro(false)} /> : null}
      {phase === 'recording' && destination !== 'record' ? (
        <View
          style={[
            styles.recordingBanner,
            {
              backgroundColor: palette.liveContainer,
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderBottomColor: palette.outlineVariant,
            },
          ]}
        >
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text
              accessibilityLiveRegion="polite"
              style={{
                color: palette.onLiveContainer,
                fontWeight: '700',
                fontVariant: ['tabular-nums'],
              }}
            >
              Recording · {formatRecordingTime(durationMillis / 1000)}
            </Text>
            {captureLabel ? (
              <Text
                numberOfLines={1}
                style={[typography.caption, { color: palette.onLiveContainer }]}
              >
                {captureLabel}
              </Text>
            ) : null}
          </View>
          <ActionButton
            title="Return"
            fullWidth={false}
            variant="text"
            onPress={() => navigate('record')}
          />
        </View>
      ) : null}
      {unsaved && destination !== 'record' ? (
        <View
          style={[
            styles.unsavedBanner,
            {
              backgroundColor: palette.errorContainer,
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderBottomColor: palette.outlineVariant,
              paddingHorizontal: spacing.lg,
              paddingVertical: spacing.md,
              gap: spacing.sm,
            },
          ]}
        >
          <Text
            accessibilityLiveRegion="polite"
            style={[typography.body, { color: palette.onErrorContainer, fontWeight: '600' }]}
          >
            {unsavedMessage}
          </Text>
          <View style={[styles.unsavedActions, { gap: spacing.sm }]}>
            <ActionButton
              title="Download unsaved audio"
              variant="primary"
              fullWidth={false}
              disabled={!unsavedUrl}
              onPress={handleDownloadUnsaved}
            />
            {downloadedUnsavedCopy ? (
              <ActionButton
                title="I saved my copy"
                variant="tonal"
                fullWidth={false}
                onPress={handleAcknowledgeUnsavedCopy}
              />
            ) : null}
          </View>
        </View>
      ) : null}
      {showShellNotice ? (
        <View
          style={[
            styles.notice,
            { backgroundColor: palette.errorContainer },
          ]}
        >
          <Text
            accessibilityLiveRegion="polite"
            selectable
            style={{ color: palette.onErrorContainer }}
          >
            {activeMessage}
          </Text>
        </View>
      ) : null}
      {continuing && <View style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: spacing.xs }}>
        <Text style={[typography.body, { color: palette.onSurface }]}>Continue recording · {continuing.label}</Text>
        <Text style={[typography.caption, { color: palette.onSurfaceVariant }]}>
          {formatRecordingTime(continuing.durationSeconds ?? 0)} · {continuing.videoKind === 'screen-camera'
            ? 'Screen + camera' : continuing.videoKind ? 'Camera' : 'Audio'}
        </Text>
        {!unsaved && <ActionButton title={video.locked || phase === 'recording' ? 'Discard this attempt' : 'Cancel'}
          fullWidth={false} variant="text" disabled={video.stage === 'saving' || phase === 'saving' || phase === 'starting'}
          onPress={cancelContinuation} />}
      </View>}
      {destination === 'record' ? (
        videoMode ? <VideoCapture session={video} changeMode={changeMode} /> : unsaved ? (
          <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
            <View
              style={[
                styles.errorBox,
                {
                  backgroundColor: palette.errorContainer,
                  padding: spacing.lg,
                  gap: spacing.md,
                },
              ]}
            >
              <Text
                accessibilityRole="header"
                style={[typography.title, { color: palette.onErrorContainer }]}
              >
                Recording not saved
              </Text>
              <Text
                accessibilityLiveRegion="polite"
                selectable
                style={[typography.body, { color: palette.onErrorContainer }]}
              >
                {unsavedMessage}
              </Text>
              <Text style={[typography.caption, { color: palette.onErrorContainer }]}>
                {downloadedUnsavedCopy
                  ? 'Confirm your download finished, download again if needed, or select I saved my copy to clear this notice and record again.'
                  : 'New recording is paused until you download this audio and confirm you saved your copy.'}
              </Text>
              <View style={[styles.unsavedActions, { gap: spacing.sm }]}>
                <ActionButton
                  title="Download unsaved audio"
                  variant="primary"
                  fullWidth={false}
                  disabled={!unsavedUrl}
                  onPress={handleDownloadUnsaved}
                />
                {downloadedUnsavedCopy ? (
                  <ActionButton
                    title="I saved my copy"
                    variant="tonal"
                    fullWidth={false}
                    onPress={handleAcknowledgeUnsavedCopy}
                  />
                ) : null}
              </View>
            </View>
          </ScrollView>
        ) : (
          <>
            {phase === 'idle' && (
              <div className="capture-audio">
                <ModeBar session={video} changeMode={changeMode} video={false} />
              </div>
            )}
            <h1 className="capture-audio-heading">Meeting audio</h1>
            {phase === 'idle' && available && <p className="capture-audio-lead">Record shared sound and your microphone.</p>}
            <RecordView
              phase={phase}
              message={activeMessage}
              durationMillis={durationMillis}
              savedUri={handoff.savedUri}
              savedRecording={recordings.find(item => item.uri === handoff.savedUri)}
              readyAccessory={phase === 'idle' && available ? <strong className="capture-audio-label">Record audio</strong> : undefined}
              helperText={helperText}
              captureOptions={available && phase === 'idle' ? <CaptureOptions setup={setup} /> : undefined}
              recordDisabled={recordDisabled}
              onPressRecord={handlePressRecord}
              onViewInLibrary={viewSavedRecording}
            />
          </>
        )
      ) : destination === 'settings' ? (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm }}
        >
          <View
            style={[
              styles.settingsGroup,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <DeviceVoiceSettings
              key={String(showPro)}
              recordings={recordings}
              busy={phase !== 'idle' || showPro}
            />
            <SettingsRow
              title="Transcription service"
              value={currentServiceText}
              disclosure
              disabled={phase !== 'idle'}
              onPress={() => setShowPro(true)}
            />
          </View>
          <Text
            style={[
              typography.caption,
              { color: palette.onSurfaceVariant, paddingHorizontal: spacing.lg },
            ]}
          >
            Recordings and saved results stay on this device. Services are used only when you choose to transcribe or summarize a recording.
          </Text>
        </ScrollView>
      ) : (
        <WebLibraryWorkspace
          ref={library} recordings={recordings} status={libraryStatus}
          phase={importing || deleting ? 'importing' : phase}
          highlightedUri={handoff.request?.located ? handoff.request.uri : undefined}
          selectedUri={selectedRecording?.uri} importAction={libraryImport} onImportVideo={handleVideoImport}
          rowChangesBlocked={!!selectedUri && detailControls.locked}
          onOpenRecording={openRecording} onRecord={() => navigate('record')}
          recordEnabled={phase === 'idle' && !libraryActionBusy}
          onRetry={() => { void refresh().catch(() => {}); }}
          notice={showLibraryNotice && libraryNotice ? <View style={[styles.notice, { backgroundColor: libraryNoticeBackground }]}>
            <Text accessibilityLiveRegion="polite" selectable style={{ color: libraryNoticeInk }}>{libraryNotice.text}</Text>
          </View> : undefined}
          detail={selectedRecording ? <BrowserRecordingDetail key={selectedRecording.uri} recording={selectedRecording}
            disabled={phase !== 'idle' || importing} deleting={deleting} message={detailError} editCopy={editDetailCopy}
            onContinue={() => continueRecording(selectedRecording)}
            onBack={closePlayback} onVideoSaved={openSmallerVideo} onLibraryRefresh={refresh} registerNavigation={registerDetailNavigation}
            onCopy={(file, revision) => copyRecordingForTranscript(selectedRecording.uri, file.uri, revision)}
            onDelete={() => { void handleDeleteRecording(selectedRecording); }} /> : undefined}
        />
      )}
    </RootShell>
  );
}

export default function App() {
  const scheme = useColorScheme();
  const mode = scheme === 'dark' ? 'dark' : 'light';
  return (
    <SafeAreaProvider>
      <ThemeProvider mode={mode}>
        <RecorderWebScreen />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  settingsGroup: {
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  recordingBanner: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  unsavedBanner: {
    alignSelf: 'stretch',
  },
  unsavedActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
  },
  notice: { padding: 16, gap: 8 },
  errorBox: { borderRadius: 12, borderCurve: 'continuous' },
});
