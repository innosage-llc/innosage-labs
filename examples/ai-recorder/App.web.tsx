import { useEffect, useReducer, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, useColorScheme, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useMeetingAudio } from './useMeetingAudio.web';
import { readMeetingAudio } from './meetingLibrary.web';
import { ProSettings } from './ProSettings.web';
import { selectedService } from './ProAccess';
import { services } from './ServiceConfig';
import { RootShell } from './ui/RootShell';
import { ActionButton } from './ui/ActionButton';
import { DetailShell } from './ui/DetailShell';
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

function recordingFilename(uri: string): string {
  const slash = uri.lastIndexOf('/');
  const name = slash >= 0 ? uri.slice(slash + 1) : uri;
  return name || 'meeting-recording.webm';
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
  captureLabel: string
): string {
  if (!available) {
    return 'Meeting audio recording is not supported in this browser. Open Recorder in desktop Chrome to record shared tab audio with your headset microphone.';
  }
  if (phase === 'starting') {
    return 'Share the meeting tab with Share tab audio, or a screen if offered with Share system audio, then allow the mic.';
  }
  if (phase === 'recording') {
    return captureLabel || 'Recording shared meeting audio and microphone.';
  }
  if (phase === 'saving') {
    return 'Saving recording on this device…';
  }
  return 'Select your Bluetooth headset as system and browser microphone and output. Click Record, share the meeting tab with Share tab audio, or a screen if offered with Share system audio, then allow the mic.';
}

function SelectedRecordingPlayer({
  recording,
  onBack,
}: {
  recording: RecordingSummary;
  onBack: () => void;
}) {
  const { palette, spacing, typography } = useTheme();
  const [reloadKey, setReloadKey] = useState(0);
  const [audioUrl, setAudioUrl] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const row = recordingRowText(recording.label, recordingDate(recording.createdAt));
  const title = row.title || recording.label;
  const meta = [row.time, knownRecordingDuration(recording.durationSeconds)]
    .filter(Boolean)
    .join(' · ');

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
    <DetailShell title={title} onBack={onBack} backLabel="Back to Library">
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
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
        {!loading && audioUrl ? (
          <View style={{ gap: spacing.lg }}>
            {!error ? (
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
            <View style={{ alignItems: 'flex-start' }}>
              <ActionButton
                title="Download audio"
                variant="tonal"
                fullWidth={false}
                onPress={() => downloadBlobUrl(audioUrl, recordingFilename(recording.uri))}
              />
            </View>
          </View>
        ) : null}
      </ScrollView>
    </DetailShell>
  );
}

function RecorderWebScreen() {
  const { palette, spacing, typography } = useTheme();
  const [destination, setDestination] = useState<RootDestination>('record');
  const [showPro, setShowPro] = useState(false);
  const [notice, setNotice] = useState('');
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
    start,
    stop,
  } = useMeetingAudio();

  const [handoff, dispatchHandoff] = useReducer(handoffReducer, initialHandoff);
  const library = useRef<LibraryViewHandle>(null);

  const [selectedUri, setSelectedUri] = useState<string>();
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
      setNotice('Find your saved recording by its date and time in Library.');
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

  function closePlayback() {
    setSelectedUri(undefined);
  }

  function navigate(next: RootDestination) {
    if (!canSwitchDestination(phase) || next === destination) return;
    dispatchHandoff({ type: 'leave' });
    if (destination === 'library') closePlayback();
    setDestination(next);
    setNotice('');
  }

  function openRecording(uri: string) {
    if (phase !== 'idle') return;
    if (!recordings.some(item => item.uri === uri)) {
      setNotice('This recording is no longer available on this device.');
      return;
    }
    dispatchHandoff({ type: 'leave' });
    setNotice('');
    setSelectedUri(uri);
  }

  function viewSavedRecording() {
    if (phase !== 'idle' || !handoff.savedUri) return;
    if (!recordings.some(item => item.uri === handoff.savedUri)) {
      dispatchHandoff({ type: 'reset' });
      setNotice('This recording is no longer available on this device.');
      return;
    }
    closePlayback();
    dispatchHandoff({ type: 'view' });
    setNotice('');
    setDestination('library');
  }

  function handlePressRecord() {
    if (phase === 'recording') {
      stop();
      return;
    }
    if (!available || phase !== 'idle' || unsaved) return;
    // Invoke synchronously inside the tap callback before any await so browser capture keeps user activation.
    start();
    closePlayback();
    dispatchHandoff({ type: 'reset' });
    setNotice('');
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

  const unsavedMessage =
    (!savedUri && message) || 'Not saved on this device. Download this audio now to keep a copy.';
  const captureMessage = unsaved || (savedUri && !handoff.savedUri) ? '' : message;
  const activeMessage = captureMessage || notice;
  const showSavedFeedback = !unsaved && hasSavedFeedback(phase, handoff.savedUri, activeMessage);
  const showShellNotice = Boolean(
    activeMessage &&
      destination !== 'record' &&
      !selectedRecording &&
      !(showSavedFeedback && destination === 'library')
  );
  const helperText = recordHelperText(available, phase, captureLabel);

  return (
    <RootShell selected={destination} onSelect={navigate} enabled={canSwitchDestination(phase)}>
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
            { backgroundColor: showSavedFeedback ? palette.inverseSurface : palette.errorContainer },
          ]}
        >
          <Text
            accessibilityLiveRegion="polite"
            selectable
            style={{ color: showSavedFeedback ? palette.inverseOnSurface : palette.onErrorContainer }}
          >
            {activeMessage}
          </Text>
          {showSavedFeedback ? (
            <ActionButton
              title="View in Library"
              variant="tonal"
              fullWidth={false}
              onPress={viewSavedRecording}
            />
          ) : null}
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
            onPressRecord={handlePressRecord}
            onViewInLibrary={viewSavedRecording}
          />
        )
      ) : destination === 'settings' ? (
        <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
          <Text accessibilityRole="header" style={[typography.title, { color: palette.text }]}>
            Services and access
          </Text>
          <Text style={[styles.copy, { color: palette.muted }]}>
            Recordings and saved results stay on this device. Services are used only when you request transcription or a summary.
          </Text>
          <View style={[styles.valueCard, { backgroundColor: palette.surface }]}>
            <Text style={[styles.cardTitle, { color: palette.text }]}>Transcription service</Text>
            <Text style={[styles.support, { color: palette.muted }]}>{currentServiceText}</Text>
            <Text style={[styles.support, { color: palette.muted }]}>
              Choose the service for new transcriptions. Existing jobs keep the service they started with.
            </Text>
            <ActionButton
              title="Choose service and manage keys"
              variant="primary"
              disabled={phase !== 'idle'}
              onPress={() => setShowPro(true)}
            />
          </View>
        </ScrollView>
      ) : selectedRecording ? (
        <SelectedRecordingPlayer
          key={selectedRecording.uri}
          recording={selectedRecording}
          onBack={closePlayback}
        />
      ) : (
        <LibraryView
          ref={library}
          recordings={recordings}
          phase={phase}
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
  copy: { fontSize: 16, lineHeight: 24 },
  support: { fontSize: 14, lineHeight: 21 },
  cardTitle: { fontSize: 17, lineHeight: 24, fontWeight: '600' },
  valueCard: { padding: 20, gap: 12, borderRadius: 24 },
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
