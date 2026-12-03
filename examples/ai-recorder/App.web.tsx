import type { ChangeEvent } from 'react';
import { useEffect, useReducer, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, useColorScheme, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { File } from 'expo-file-system';
import { audioShareFilename } from './audioShareFilename';
import type { ShareSource } from './captureDevices.web';
import { useCaptureSetup } from './useCaptureSetup.web';
import { useMeetingAudio } from './useMeetingAudio.web';
import {
  copyMeetingForTranscription,
  deleteMeeting,
  importMeeting,
  readMeetingAudio,
} from './meetingLibrary.web';
import { openBrowserRecording } from './browserRecording.web';
import { DeviceVoiceSettings } from './DeviceVoiceScreens';
import { ProSettings } from './ProSettings.web';
import { Transcript } from './Transcript';
import { selectedService } from './ProAccess';
import { services } from './ServiceConfig';
import { RootShell } from './ui/RootShell';
import { ActionButton } from './ui/ActionButton';
import { DetailShell } from './ui/DetailShell';
import { SettingsRow } from './ui/SettingsRow';
import { CaptureOptions } from './ui/CaptureOptions.web';
import { LibraryView, type LibraryViewHandle } from './ui/library-view';
import { RecordView } from './ui/record-view';
import { handoffReducer, initialHandoff, locateRecording } from './ui/libraryHandoff';
import { hasSavedFeedback } from './ui/recordFeedback';
import { canSwitchDestination, type CapturePhase, type RootDestination } from './ui/navigation';
import {
  formatRecordingTime,
  knownRecordingDuration,
  recordingDate,
  recordingRowText,
  type RecordingSummary,
} from './ui/recording-display';
import { ThemeProvider, useTheme } from './ui/theme';

type LocalNotice = {
  text: string;
  tone: 'info' | 'error' | 'success';
};

type TranscriptRoute = {
  uri: string;
  file: File;
  title: string;
  editCopy?: boolean;
};

function recordingFilename(uri: string): string {
  const slash = uri.lastIndexOf('/');
  const name = slash >= 0 ? uri.slice(slash + 1) : uri;
  return name || 'meeting-recording.webm';
}

function recordingDisplayTitle(recording: RecordingSummary): string {
  const row = recordingRowText(recording.label, recordingDate(recording.recordedAt));
  return row.title || recording.label;
}

function downloadBlobUrl(url: string, filename: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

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
  return surface === 'browser'
    ? 'Click Start, choose the meeting Chrome Tab with Share tab audio enabled, then allow the mic.'
    : 'Click Start, choose Entire Screen with Also share system audio enabled (or pick Chrome Tab with Share tab audio), then allow the mic.';
}

function SelectedRecordingPlayer({
  recording,
  disabled,
  openingTranscript,
  deleting,
  actionError,
  onBack,
  onOpenTranscript,
  onDelete,
}: {
  recording: RecordingSummary;
  disabled: boolean;
  openingTranscript: boolean;
  deleting: boolean;
  actionError: string;
  onBack: () => void;
  onOpenTranscript: () => void;
  onDelete: () => void;
}) {
  const { palette, spacing, typography } = useTheme();
  const [reloadKey, setReloadKey] = useState(0);
  const [audioUrl, setAudioUrl] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const storageName = recordingFilename(recording.uri);
  const downloadName = storageName.endsWith('.m4a') && /\.m4a$/i.test(recording.label)
    ? audioShareFilename(recording.label) : storageName;
  const row = recordingRowText(recording.label, recordingDate(recording.recordedAt));
  const title = row.title || recording.label;
  const meta = [row.time, knownRecordingDuration(recording.durationSeconds)]
    .filter(Boolean)
    .join(' · ');
  const transcriptActionLabel = openingTranscript
    ? 'Opening…'
    : recording.hasSavedTranscript
      ? 'Open transcript'
      : 'Transcribe';

  useEffect(() => {
    let active = true;
    let objectUrl: string | undefined;
    setAudioUrl(undefined);
    setError('');
    setLoading(true);
    void readMeetingAudio(recording.uri)
      .then(blob => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setAudioUrl(objectUrl);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setError('Could not load this recording from browser storage.');
        setLoading(false);
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [recording.uri, reloadKey]);

  return (
    <DetailShell
      title={title}
      onBack={onBack}
      backLabel="Back to Library"
      backDisabled={openingTranscript || deleting}
    >
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
      >
        {meta ? (
          <Text style={[typography.body, { color: palette.onSurfaceVariant }]}>
            {meta}
          </Text>
        ) : null}
        {loading ? (
          <Text
            accessibilityLiveRegion="polite"
            style={[typography.body, { color: palette.onSurfaceVariant }]}
          >
            Loading recording…
          </Text>
        ) : null}
        {error ? (
          <View
            style={[
              styles.errorBox,
              {
                backgroundColor: palette.errorContainer,
                padding: spacing.md,
                gap: spacing.sm,
              },
            ]}
          >
            <Text
              accessibilityLiveRegion="polite"
              selectable
              style={[typography.body, { color: palette.onErrorContainer }]}
            >
              {error}
            </Text>
            <ActionButton
              title="Try again"
              variant="tonal"
              fullWidth={false}
              onPress={() => setReloadKey(k => k + 1)}
            />
          </View>
        ) : null}
        {actionError ? (
          <View
            style={[
              styles.errorBox,
              {
                backgroundColor: palette.errorContainer,
                padding: spacing.md,
              },
            ]}
          >
            <Text
              accessibilityLiveRegion="polite"
              selectable
              style={[typography.body, { color: palette.onErrorContainer }]}
            >
              {actionError}
            </Text>
          </View>
        ) : null}
        {!loading && audioUrl && !error ? (
          <audio
            key={audioUrl}
            controls
            preload="metadata"
            src={audioUrl}
            aria-label="Recording audio"
            onError={() =>
              setError('This browser could not play this audio. Download it to play in another app.')
            }
            style={{ width: '100%', display: 'block' }}
          />
        ) : null}
        <View style={[styles.detailActions, { gap: spacing.sm }]}>
          <ActionButton
            title={transcriptActionLabel}
            icon="article"
            variant="primary"
            fullWidth={false}
            disabled={disabled || openingTranscript || deleting}
            onPress={onOpenTranscript}
          />
          {!loading && audioUrl ? (
            <ActionButton
              title="Download audio"
              icon="download"
              variant="tonal"
              fullWidth={false}
              disabled={deleting}
              onPress={() => downloadBlobUrl(audioUrl, downloadName)}
            />
          ) : null}
        </View>
        <View
          style={[
            styles.deleteSection,
            {
              paddingTop: spacing.md,
              borderTopColor: palette.outlineVariant,
            },
          ]}
        >
          <ActionButton
            title={deleting ? 'Deleting…' : 'Delete recording'}
            accessibilityLabel={`Delete ${title}`}
            variant="outlined"
            fullWidth={false}
            disabled={disabled || openingTranscript || deleting}
            onPress={onDelete}
          />
        </View>
      </ScrollView>
    </DetailShell>
  );
}

function RecorderWebScreen() {
  const { palette, spacing, typography } = useTheme();
  const [destination, setDestination] = useState<RootDestination>('record');
  const [showPro, setShowPro] = useState(false);
  const [notice, setNotice] = useState('');
  const [libraryNotice, setLibraryNotice] = useState<LocalNotice>();
  const [detailError, setDetailError] = useState('');
  const [serviceLabel, setServiceLabel] = useState<string>();
  const [serviceState, setServiceState] = useState<'loading' | 'ready' | 'error'>('loading');

  const {
    phase,
    message,
    durationMillis,
    savedUri,
    recordings,
    available,
    captureLabel,
    unsaved,
    acknowledgeDownloadedCopy,
    refresh,
    start,
    stop,
  } = useMeetingAudio();
  const setup = useCaptureSetup(available);

  const [handoff, dispatchHandoff] = useReducer(handoffReducer, initialHandoff);
  const library = useRef<LibraryViewHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [selectedUri, setSelectedUri] = useState<string>();
  const [transcriptRoute, setTranscriptRoute] = useState<TranscriptRoute>();
  const [importing, setImporting] = useState(false);
  const [openingTranscript, setOpeningTranscript] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const importingRef = useRef(false);
  const openingTranscriptRef = useRef(false);
  const deletingRef = useRef(false);
  const selectionRequest = useRef(0);

  const [unsavedUrl, setUnsavedUrl] = useState<string>();
  const [downloadedUnsavedCopy, setDownloadedUnsavedCopy] = useState(false);

  const selectedRecording = destination === 'library' && selectedUri
    ? recordings.find(item => item.uri === selectedUri)
    : undefined;
  const transcriptSummary = transcriptRoute
    ? recordings.find(item => item.uri === transcriptRoute.uri)
    : undefined;
  const transcriptTitle = transcriptSummary
    ? recordingDisplayTitle(transcriptSummary)
    : transcriptRoute?.title ?? '';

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

  const currentServiceText = serviceState === 'ready' && serviceLabel
    ? serviceLabel
    : serviceState === 'loading' ? 'Loading…' : 'Unavailable';

  const libraryActionBusy = importing || deleting || openingTranscript;

  function closePlayback() {
    ++selectionRequest.current;
    openingTranscriptRef.current = false;
    setOpeningTranscript(false);
    setDetailError('');
    setSelectedUri(undefined);
  }

  function navigate(next: RootDestination) {
    if (!canSwitchDestination(phase) || libraryActionBusy || transcriptRoute || next === destination) {
      return;
    }
    dispatchHandoff({ type: 'leave' });
    if (destination === 'library') closePlayback();
    setDestination(next);
    setNotice('');
    setLibraryNotice(undefined);
  }

  function openRecording(uri: string) {
    if (phase !== 'idle' || libraryActionBusy || transcriptRoute || selectedUri === uri) return;
    if (!recordings.some(item => item.uri === uri)) {
      setLibraryNotice({
        text: 'This recording is no longer available on this device.',
        tone: 'error',
      });
      return;
    }
    ++selectionRequest.current;
    dispatchHandoff({ type: 'leave' });
    setNotice('');
    setLibraryNotice(undefined);
    setDetailError('');
    setSelectedUri(uri);
  }

  function viewSavedRecording() {
    if (phase !== 'idle' || libraryActionBusy || transcriptRoute || !handoff.savedUri) return;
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
    if (!available || phase !== 'idle' || unsaved || libraryActionBusy || transcriptRoute || !setup.canStart()) return;
    // Invoke synchronously inside the tap callback before any await so browser capture keeps user activation.
    start({ surface: setup.surface, microphoneId: setup.microphoneId });
    closePlayback();
    dispatchHandoff({ type: 'reset' });
    setNotice('');
    setLibraryNotice(undefined);
  }

  function handleDownloadUnsaved() {
    if (!unsaved || !unsavedUrl) return;
    downloadBlobUrl(unsavedUrl, unsaved.filename);
    setDownloadedUnsavedCopy(true);
  }

  function handleAcknowledgeUnsavedCopy() {
    setDownloadedUnsavedCopy(false);
    acknowledgeDownloadedCopy();
  }

  function handleImportPress() {
    if (phase !== 'idle' || importingRef.current || deletingRef.current || selectedRecording || transcriptRoute) {
      return;
    }
    const input = fileInputRef.current;
    if (!input) return;
    input.value = '';
    input.click();
  }

  async function handleImportFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (phase !== 'idle' || importingRef.current || deletingRef.current) return;
    importingRef.current = true;
    setImporting(true);
    setLibraryNotice(undefined);
    try {
      await importMeeting(file);
      await refresh();
      setLibraryNotice({
        text: 'Audio imported to this device.',
        tone: 'success',
      });
    } catch (error) {
      setLibraryNotice({
        text:
          error instanceof Error && error.message
            ? error.message
            : 'Could not import the audio. Check available storage and try again.',
        tone: 'error',
      });
    } finally {
      importingRef.current = false;
      setImporting(false);
    }
  }

  async function openTranscriptFor(recording: RecordingSummary) {
    if (phase !== 'idle' || openingTranscriptRef.current || deletingRef.current || transcriptRoute) {
      return;
    }
    const requestId = ++selectionRequest.current;
    openingTranscriptRef.current = true;
    setOpeningTranscript(true);
    setDetailError('');
    try {
      const file = await openBrowserRecording(recording.uri);
      if (requestId !== selectionRequest.current) return;
      setTranscriptRoute({
        uri: recording.uri,
        file,
        title: recordingDisplayTitle(recording),
      });
    } catch (error) {
      if (requestId !== selectionRequest.current) return;
      setDetailError(
        error instanceof Error && error.message
          ? error.message
          : 'Could not open this recording for transcription.'
      );
    } finally {
      if (requestId === selectionRequest.current) {
        openingTranscriptRef.current = false;
        setOpeningTranscript(false);
      }
    }
  }

  async function copyRecordingForTranscript(sourceUri: string, plainRevision?: string) {
    const requestId = ++selectionRequest.current;
    const newUri = await copyMeetingForTranscription(sourceUri, plainRevision);
    const [file] = await Promise.all([
      openBrowserRecording(newUri),
      refresh(),
    ]);
    if (requestId !== selectionRequest.current) return;
    setSelectedUri(newUri);
    setDetailError('');
    setTranscriptRoute({
      uri: newUri,
      file,
      title: file.name,
      editCopy: plainRevision !== undefined,
    });
  }

  function closeTranscript() {
    setTranscriptRoute(undefined);
    void refresh().catch(() => {
      setLibraryNotice({
        text: 'Could not refresh Library status.',
        tone: 'error',
      });
    });
  }

  async function handleDeleteRecording(recording: RecordingSummary) {
    if (phase !== 'idle' || deletingRef.current || openingTranscriptRef.current || transcriptRoute) {
      return;
    }
    const title = recordingDisplayTitle(recording);
    if (
      !window.confirm(
        `Delete "${title}"? This removes the recording and any saved transcript from this browser.`
      )
    ) {
      return;
    }
    const requestId = ++selectionRequest.current;
    deletingRef.current = true;
    setDeleting(true);
    setDetailError('');
    try {
      await deleteMeeting(recording.uri);
      await refresh();
      if (requestId !== selectionRequest.current) return;
      setSelectedUri(undefined);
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
    libraryNotice && destination === 'library' && !selectedRecording && !transcriptRoute
  );
  const showLibraryImport =
    destination === 'library' && !selectedRecording && !transcriptRoute;
  const libraryImport = showLibraryImport
    ? {
        importing,
        disabled: phase !== 'idle' || importing || deleting,
        onPress: handleImportPress,
      }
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
      enabled={canSwitchDestination(phase) && !libraryActionBusy && !transcriptRoute}
      libraryImport={libraryImport}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/mp4,.m4a"
        aria-hidden="true"
        tabIndex={-1}
        style={{ display: 'none' }}
        onChange={event => {
          void handleImportFileChange(event);
        }}
      />
      {showPro ? <ProSettings onClose={() => setShowPro(false)} /> : null}
      {transcriptRoute ? (
        <Transcript
          key={`transcript:${transcriptRoute.uri}`}
          recording={transcriptRoute.file}
          recordingTitle={transcriptTitle}
          recordingSummary={transcriptSummary}
          editCopy={transcriptRoute.editCopy}
          backLabel="Back to recording details"
          onCopyRecording={plainRevision =>
            copyRecordingForTranscript(transcriptRoute.uri, plainRevision)
          }
          onClose={closeTranscript}
        />
      ) : null}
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
      {showLibraryNotice && libraryNotice ? (
        <View
          style={[
            styles.notice,
            { backgroundColor: libraryNoticeBackground },
          ]}
        >
          <Text
            accessibilityLiveRegion="polite"
            selectable
            style={{ color: libraryNoticeInk }}
          >
            {libraryNotice.text}
          </Text>
        </View>
      ) : null}
      {destination === 'record' ? (
        unsaved ? (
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
          <RecordView
            phase={phase}
            message={activeMessage}
            durationMillis={durationMillis}
            savedUri={handoff.savedUri}
            savedRecording={recordings.find(item => item.uri === handoff.savedUri)}
            helperText={helperText}
            captureOptions={available && phase === 'idle' ? <CaptureOptions setup={setup} /> : undefined}
            recordDisabled={recordDisabled}
            onPressRecord={handlePressRecord}
            onViewInLibrary={viewSavedRecording}
          />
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
      ) : selectedRecording ? (
        <SelectedRecordingPlayer
          key={`recording:${selectedRecording.uri}`}
          recording={selectedRecording}
          disabled={phase !== 'idle'}
          openingTranscript={openingTranscript}
          deleting={deleting}
          actionError={detailError}
          onBack={closePlayback}
          onOpenTranscript={() => {
            void openTranscriptFor(selectedRecording);
          }}
          onDelete={() => {
            void handleDeleteRecording(selectedRecording);
          }}
        />
      ) : (
        <LibraryView
          ref={library}
          recordings={recordings}
          phase={importing || deleting ? 'importing' : phase}
          highlightedUri={handoff.request?.located ? handoff.request.uri : undefined}
          onOpenRecording={openRecording}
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
  detailActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
  },
  deleteSection: {
    borderTopWidth: StyleSheet.hairlineWidth,
    alignItems: 'flex-start',
  },
  notice: { padding: 16, gap: 8 },
  errorBox: { borderRadius: 12, borderCurve: 'continuous' },
});
