import { MeetingShare } from './MeetingShare';
import { useEffect, useRef, useState } from 'react';
import { Image, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ActionButton } from './ActionButton';
import { deleteLocalVideoData } from '../recordingDeletion';
import { RecordingDeleteAction } from './RecordingDeleteAction';
import { DetailShell } from './DetailShell';
import { RecorderGlyph } from './RecorderGlyph';
import { formatRecordingTime, recordingTimeLabel } from './recording-display';
import { useTheme } from './theme';
import type { InterviewVideo } from './interviewLibraryModel';

export type SavedVideoService = {
  removeVideo(id: string): Promise<boolean>;
  listVideos(): Promise<InterviewVideo[]>;
  videoPoster(id: string): Promise<string | null>;
  playVideo(id: string): Promise<boolean>;
  shareVideo(id: string): Promise<boolean>;
  savedVideoUri(id: string): Promise<string | null>;
};

export function InterviewDetail({ clip, close, service, prepareAudio, onRemoved }: {
  clip: InterviewVideo; close: () => void; service: SavedVideoService;
  onRemoved: () => void;
  prepareAudio?: (clip: InterviewVideo, source: string) => Promise<void>;
}) {
  const [sending, setSending] = useState(false);
  const [image, setImage] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const mounted = useRef(true);
  const action = useRef(false);
  const { palette, typography, spacing } = useTheme();
  useEffect(() => {
    mounted.current = true;
    void service.videoPoster(clip.id).then(result => { if (mounted.current && result) setImage(result); }).catch(() => {});
    return () => { mounted.current = false; };
  }, [clip.id, service]);
  const when = new Date(clip.createdAt);
  async function openAudio() {
    if (!prepareAudio || clip.hasAudio === false || action.current) return;
    action.current = true;
    setBusy(true);
    setNote('');
    try {
      const source = await service.savedVideoUri(clip.id);
      if (!source) throw new Error('This local video is not available.');
      if (mounted.current) await prepareAudio(clip, source);
    } catch (error) {
      if (mounted.current) setNote(error instanceof Error ? error.message : 'Could not prepare audio. Try again.');
    } finally {
      action.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function remove() {
    if (action.current || !mounted.current) return;
    action.current = true;
    setBusy(true);
    setNote('');
    try {
      await deleteLocalVideoData(clip.id);
      if (!await service.removeVideo(clip.id)) throw new Error();
      if (mounted.current) onRemoved();
    } catch {
      if (mounted.current) setNote('Could not finish deleting this recording. Try deleting it again.');
    } finally {
      action.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  function run(share: boolean) {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    setNote('');
    const work = share ? service.shareVideo(clip.id) : service.playVideo(clip.id);
    void work.then(ok => {
      if (mounted.current && !ok) setNote(share ? 'Could not share this local MP4.' : 'Could not play this local MP4.');
    }).catch(() => {
      if (mounted.current) setNote('This local video is not available.');
    }).finally(() => { action.current = false; if (mounted.current) setBusy(false); });
  }
  const closeDetail = () => { if (!action.current) close(); };
  return <Modal onRequestClose={closeDetail}>
    <DetailShell title="Camera video" backLabel="Back to Library" compactBack onBack={closeDetail} backDisabled={busy}>
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        <Pressable style={styles.poster} accessibilityRole="button" accessibilityLabel="Play video" disabled={busy}
          testID="interview-play" onPress={() => run(false)}>
          {image && <Image source={{ uri: image }} resizeMode="contain" style={StyleSheet.absoluteFill} />}
          <View style={styles.play}><RecorderGlyph name="play_arrow" color="#FFFFFF" /></View>
        </Pressable>
        <Text style={[typography.body, { color: palette.onSurfaceVariant }]}>
          Original MP4 · On this device · {formatRecordingTime(clip.durationMs / 1000)}
        </Text>
        <Text style={[typography.dayLabel, { color: palette.muted }]}>{when.toLocaleDateString()} · {recordingTimeLabel(when, 'second')}</Text>
        {note ? <Text accessibilityLiveRegion="polite" style={[typography.body, { color: palette.onErrorContainer }]}>{note}</Text> : null}
        <ActionButton title="Play video" icon="play_arrow" variant="tonal" disabled={busy} onPress={() => run(false)} />
        <ActionButton title="Share video" icon="share" variant="tonal" disabled={busy} onPress={() => run(true)} />
        <ActionButton title="Send to AI" variant="tonal" disabled={busy} onPress={() => setSending(true)} />
        <Text accessibilityRole="header" style={[typography.title, { color: palette.onSurface }]}>Transcript</Text>
        <Text style={[typography.body, { color: palette.onSurfaceVariant }]}>
          {clip.hasAudio === false ? 'No audio to transcribe.' : prepareAudio
            ? 'Prepare audio on this device. Only audio is sent when you confirm. The original MP4 stays here.'
            : 'Transcription is unavailable in this build.'}
        </Text>
        {prepareAudio && clip.hasAudio !== false ?
          <ActionButton title="Transcribe audio" variant="primary" disabled={busy} onPress={() => { void openAudio(); }} /> : null}
        <RecordingDeleteAction label="Camera video" disabled={busy} onDelete={() => { void remove(); }} />
      </ScrollView>
    </DetailShell>
    {sending && <MeetingShare source={{ clip, duration: clip.durationMs / 1000 }} close={() => setSending(false)} />}
  </Modal>;
}

const styles = StyleSheet.create({
  play: { width: 52, height: 52, alignItems: 'center', justifyContent: 'center', borderRadius: 26, backgroundColor: 'rgba(0,0,0,0.68)' },
  poster: { width: '100%', aspectRatio: 16 / 9, backgroundColor: '#171717', overflow: 'hidden',
    borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
});
