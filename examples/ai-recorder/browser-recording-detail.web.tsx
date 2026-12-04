import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Text, View } from 'react-native';
import type { File } from 'expo-file-system';
import { audioShareFilename } from './audioShareFilename';
import { openBrowserRecording } from './browserRecording.web';
import { readMeetingAudio } from './meetingLibrary.web';
import { Transcript } from './Transcript';
import { ActionButton } from './ui/ActionButton';
import { DetailShell } from './ui/DetailShell';
import { RecordingDeleteAction } from './ui/RecordingDeleteAction';
import type { RecordingSummary } from './ui/recording-display';
import { CompactRecordingPlayer, recordingProvenance } from './ui/recording-workspace';
import { useTheme } from './ui/theme';

export function downloadRecordingBlob(url: string, filename: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try { link.click(); }
  finally { link.remove(); }
}

export function BrowserRecordingDetail({ recording, disabled, deleting, message, editCopy, onBack, onCopy, onDelete }: {
  recording: RecordingSummary; disabled: boolean; deleting: boolean; message: string; editCopy?: boolean;
  onBack: () => void; onCopy: (revision?: string) => Promise<void>; onDelete: () => void;
}) {
  const { palette, spacing, typography } = useTheme();
  const [file, setFile] = useState<File>();
  const [fileError, setFileError] = useState('');
  const [mediaError, setMediaError] = useState('');
  const [fileAttempt, setFileAttempt] = useState(0);
  const [audioAttempt, setAudioAttempt] = useState(0);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState<number>();
  const [playing, setPlaying] = useState(false);
  const [downloadUrl, setDownloadUrl] = useState<string>();
  const audio = useRef<HTMLAudioElement | undefined>(undefined);
  const seekValue = useRef(0);
  const title = recording.label;

  useEffect(() => {
    let current = true;
    void openBrowserRecording(recording.uri).then(value => {
      if (current) setFile(value);
    }, error => {
      if (current) setFileError(error instanceof Error ? error.message : 'Could not open this recording for transcription.');
    });
    return () => { current = false; };
  }, [recording.uri, fileAttempt]);

  useEffect(() => {
    let current = true;
    let url: string | undefined;
    const player = new Audio();
    audio.current = player;
    player.preload = 'metadata';
    player.onloadedmetadata = () => {
      if (Number.isFinite(player.duration) && player.duration > 0) setDuration(player.duration);
    };
    player.ontimeupdate = () => setPosition(player.currentTime);
    player.onplaying = () => setPlaying(true);
    player.onpause = player.onended = () => setPlaying(false);
    player.onerror = () => setMediaError('This browser could not play the audio. Download it to play in another app.');
    void readMeetingAudio(recording.uri).then(blob => {
      if (!current) return;
      url = URL.createObjectURL(blob);
      player.src = url;
      setDownloadUrl(url);
    }, () => { if (current) setMediaError('Could not load the recording from browser storage.'); });
    return () => {
      current = false;
      audio.current = undefined;
      player.onloadedmetadata = player.ontimeupdate = player.onplaying = player.onpause = player.onended = player.onerror = null;
      player.pause();
      player.removeAttribute('src');
      player.load();
      if (url) URL.revokeObjectURL(url);
    };
  }, [recording.uri, audioAttempt]);

  function close() {
    audio.current?.pause();
    onBack();
  }
  function seekTo(value: number) {
    const player = audio.current;
    if (!player || !duration || !Number.isFinite(value)) return;
    player.currentTime = Math.min(Math.max(value, 0), duration);
    setPosition(player.currentTime);
  }
  function toggle() {
    const player = audio.current;
    if (!player || !downloadUrl || disabled || deleting) return;
    if (!player.paused) player.pause();
    else void player.play().catch(() => setMediaError('Could not play the recording. Try again or download it.'));
  }
  function download() {
    if (!downloadUrl) return;
    const stored = recording.uri.slice(recording.uri.lastIndexOf('/') + 1);
    const filename = stored.endsWith('.m4a') && /\.m4a$/i.test(title) ? audioShareFilename(title) : stored;
    downloadRecordingBlob(downloadUrl, filename);
  }
  function remove() {
    audio.current?.pause();
    onDelete();
  }
  function retryAudio() {
    setMediaError('');
    setDownloadUrl(undefined);
    setPosition(0);
    setDuration(undefined);
    setPlaying(false);
    setAudioAttempt(attempt => attempt + 1);
  }
  const pending = disabled || deleting;
  const player = <CompactRecordingPlayer title={title} playing={playing} duration={recording.durationSeconds}
    disabled={pending || !downloadUrl || !!mediaError} onToggle={toggle}
    seek={duration === undefined ? undefined : {
      value: position, max: duration, onValueChange: value => { seekValue.current = value; },
      onValueChangeFinished: () => seekTo(seekValue.current),
    }} />;
  if (file) {
    return <Transcript recording={file} recordingTitle={title} recordingSummary={recording} editCopy={editCopy}
      onCopyRecording={onCopy} onClose={close} backLabel="Back to Library" workspace={{
        player: <>{player}{mediaError ? <View style={{ marginHorizontal: spacing.xl }}>
          <ActionButton title="Retry playback" fullWidth={false} variant="text" onPress={retryAudio} />
        </View> : null}</>,
        duration, seekTo: duration === undefined ? undefined : seekTo, pause: () => audio.current?.pause(),
        share: { label: 'Download audio', disabled: pending || !downloadUrl, onPress: download },
        remove, disabled: pending, message: message || mediaError,
      }} />;
  }
  return <Modal onRequestClose={close}>
    <DetailShell title={title} compactBack compactRecording backLabel="Back to Library" onBack={close} backDisabled={deleting}>
      <Text style={[typography.dayLabel, { color: palette.secondary, marginHorizontal: spacing.xl, marginBottom: spacing.sm }]}>
        {recordingProvenance(recording)}
      </Text>
      {player}
      <View style={{ padding: spacing.xl, gap: spacing.md }}>
        {fileError ? <>
          <Text accessibilityLiveRegion="polite" style={[typography.body, { color: palette.onSurface }]}>{fileError}</Text>
          <ActionButton title="Try again" variant="tonal" onPress={() => {
            setFileError('');
            setFileAttempt(attempt => attempt + 1);
            if (mediaError) retryAudio();
          }} />
          <ActionButton title="Download audio" variant="text" disabled={!downloadUrl} onPress={download} />
          <RecordingDeleteAction label={title} disabled={pending} onDelete={remove} />
        </> : <ActivityIndicator color={palette.primary} accessibilityLabel="Opening recording" />}
        {message || mediaError ? <Text accessibilityLiveRegion="polite" style={{ color: palette.onSurface }}>{message || mediaError}</Text> : null}
      </View>
    </DetailShell>
  </Modal>;
}
