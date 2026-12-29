import { shareAsync } from 'expo-sharing';
import { playbackFile, transcriptFile, removeContinuations } from '../nativeContinuation';
import type { Timeline } from '../continuation';
import { useEvent } from 'expo';
import { useVideoPlayer, VideoView } from 'expo-video';
import { File, Paths, Directory } from 'expo-file-system';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Image, Modal, StyleSheet, Text, View } from 'react-native';
import { PlaybackSeek } from '../PlaybackSeek';
import { Transcript } from '../Transcript';
import { deleteLocalVideoData } from '../recordingDeletion';
import { recordingPlayhead } from '../recordingMarkers';
import { SmallerVideo, videoSize } from './SmallerVideo';
import { PlayButton, VideoFullscreenButton } from './RecordingDetailControls';
import { formatRecordingTime } from './recording-display';
import { recordingProvenance } from './recording-workspace';
import { useTheme } from './theme';
import { interviewAudioFilename, interviewSummary, type InterviewVideo } from './interviewLibraryModel';

export type PrepareInterviewAudio = (clip: InterviewVideo, source: string, signal: AbortSignal) => Promise<File>;

export type SavedVideoService = {
  importVideo?(cacheName: string, label: string): Promise<InterviewVideo | null>;
  createSmallerVideo(id: string, bits: number): Promise<InterviewVideo | { error: string }>;
  smallerVideoProgress(id: string): number;
  cancelSmallerVideo(id: string): void;
  removeVideo(id: string): Promise<boolean>;
  listVideos(): Promise<InterviewVideo[]>;
  videoPoster(id: string): Promise<string | null>;
  playVideo(id: string): Promise<boolean>;
  shareVideo(id: string): Promise<boolean>;
  savedVideoUri(id: string): Promise<string | null>;
};

export type VideoContinuation = { timeline?: Timeline; start: () => void };
export function InterviewDetail({ clip, close, service, prepareAudio, onCreated, onRemoved, continuation }: {
  continuation?: VideoContinuation;
  clip: InterviewVideo; close: () => void; service: SavedVideoService;
  onRemoved: () => void;
  onCreated: (copy: InterviewVideo) => void;
  prepareAudio?: PrepareInterviewAudio;
}) {
  const timeline = continuation?.timeline;
  const combined = playbackFile(timeline)?.uri;
  const [converting, setConverting] = useState(false);
  const [image, setImage] = useState<string>();
  const [source, setSource] = useState<string>();
  const [firstFrame, setFirstFrame] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [scrub, setScrub] = useState<number>();
  const seekTarget = useRef<number>(undefined);
  const mounted = useRef(true);
  const action = useRef(false);
  const view = useRef<VideoView>(null);
  const { palette, spacing, typography } = useTheme();
  const derivative = useMemo(() => new File(
    new Directory(Paths.document, 'recorder-interview-audio'), interviewAudioFilename(clip.id),
  ), [clip.id]);
  const summary = { ...interviewSummary(clip), uri: derivative.uri };
  const player = useVideoPlayer(source ?? null, instance => {
    instance.timeUpdateEventInterval = 0.2;
  });
  const { isPlaying } = useEvent(player, 'playingChange', { isPlaying: player.playing });
  const timeUpdate = useEvent(player, 'timeUpdate');
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  const duration = player.duration || clip.durationMs / 1000;
  const position = recordingPlayhead(scrub ?? timeUpdate?.currentTime ?? player.currentTime, duration);
  const elapsed = formatRecordingTime(position);
  const total = formatRecordingTime(Math.round(duration));
  const playable = status === 'readyToPlay' && duration > 0;

  useEffect(() => {
    mounted.current = true;
    let current = true;
    void service.videoPoster(clip.id).then(result => { if (current && result) setImage(result); }).catch(() => {});
    void service.savedVideoUri(clip.id).then(uri => {
      if (!current) return;
      if (uri?.startsWith('file://')) setSource(combined ?? uri);
      else setNote('This local video is not available.');
    }).catch(() => { if (current) setNote('This local video is not available.'); });
    return () => { current = false; mounted.current = false; };
  }, [clip.id, service, combined]);

  async function remove() {
    if (action.current || !mounted.current) return;
    action.current = true;
    setBusy(true);
    setNote('');
    player.pause();
    try {
      await removeContinuations(clip.id);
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

  function share() {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    setNote('');
    void (combined ? shareAsync(combined, { mimeType: 'video/mp4', UTI: 'public.mpeg-4' }).then(() => true)
      : service.shareVideo(clip.id)).then(ok => {
      if (mounted.current && !ok) setNote('Could not share this local video.');
    }).catch(() => {
      if (mounted.current) setNote('This local video is not available.');
    }).finally(() => { action.current = false; if (mounted.current) setBusy(false); });
  }

  function toggle() {
    if (!playable || busy) return;
    if (player.playing) player.pause();
    else {
      if (player.currentTime >= duration) player.currentTime = 0;
      player.play();
    }
  }

  function seek(seconds: number) {
    if (!playable || busy) return;
    player.currentTime = recordingPlayhead(seconds, duration);
  }

  function openFullscreen() {
    void view.current?.enterFullscreen().catch(() => setNote('Could not open fullscreen.'));
  }

  const video = <View style={{ marginHorizontal: spacing.lg, marginVertical: 6 }}>
    <View style={[styles.poster, { backgroundColor: palette.inverseSurface }]}>
      {source ? <VideoView ref={view} style={StyleSheet.absoluteFill} player={player}
        contentFit="contain" nativeControls={fullscreen} fullscreenOptions={{ enable: true }}
        surfaceType="textureView" onFirstFrameRender={() => setFirstFrame(true)}
        onFullscreenEnter={() => setFullscreen(true)} onFullscreenExit={() => setFullscreen(false)} /> : null}
      {image && !firstFrame ? <Image accessible={false} resizeMode="contain"
        source={{ uri: image }} style={StyleSheet.absoluteFill} /> : null}
      <View style={styles.center} pointerEvents="box-none">
        <PlayButton title="video" overlay playing={isPlaying} disabled={busy || !playable} onPress={toggle} />
      </View>
      <View style={styles.transport}>
        <View style={{ flex: 1 }}>
          {duration > 0 ? <PlaybackSeek video enabled={playable && !busy} label="Video playback position"
            value={position} max={duration} onValueChange={value => {
              seekTarget.current = value;
              setScrub(value);
            }} onValueChangeFinished={() => {
              if (seekTarget.current !== undefined) seek(seekTarget.current);
              seekTarget.current = undefined;
              setScrub(undefined);
            }} /> : null}
          <View pointerEvents="none" style={styles.timeRow}>
            <Text accessibilityLabel={`Elapsed ${elapsed}`} style={[typography.caption, styles.time]}>{elapsed}</Text>
            <Text accessibilityLabel={`Duration ${total}`} style={[typography.caption, styles.time]}>{total}</Text>
          </View>
        </View>
        <VideoFullscreenButton onPress={openFullscreen} disabled={!playable || busy} />
      </View>
    </View>
  </View>;

  if (converting) return <Modal onRequestClose={() => { if (!busy) setConverting(false); }}>
    <SmallerVideo clip={clip} service={service} close={() => { if (!busy) setConverting(false); }}
      onCreated={onCreated} busy={busy} setBusy={setBusy} />
  </Modal>;

  const unavailable = clip.hasAudio === false ? 'No audio to transcribe.'
    : !prepareAudio ? 'Transcription is unavailable in this build.' : undefined;
  const metadata = clip.originalVideoBytes && clip.sizeBytes ? [
    'Smaller MP4', recordingProvenance(summary),
    videoSize(clip.originalVideoBytes) + ' → ' + videoSize(clip.sizeBytes),
    Math.round(100 * (1 - clip.sizeBytes / clip.originalVideoBytes)) + '% smaller',
  ].join(' · ') : undefined;
  return <Transcript recording={derivative} recordingTitle={summary.label} recordingSummary={summary}
    backLabel="Back to Library" onClose={() => { player.pause(); close(); }} audioSubmissionBlocked={!!unavailable}
    workspace={{
      continueRecording: continuation?.start,
      sessions: timeline && {
        timeline, files: timeline.takes.map((_, i) => transcriptFile(timeline, i)),
        audioForVideo: index => {
          const take = timeline.takes[index];
          const file = transcriptFile(timeline, index);
          return {
            unavailable: take.hasAudio === false ? 'No audio to transcribe.'
              : !prepareAudio ? 'Transcription is unavailable in this build.' : undefined,
            prepareAudio: prepareAudio && take.hasAudio !== false ? async (signal, bound) => {
              const uri = await service.savedVideoUri(take.id);
              if (!uri || (bound && !file.exists)) throw new Error('The audio for this session is missing.');
              return prepareAudio({ id: take.id, createdAt: take.recordedAt, durationMs: take.durationMs,
                hasAudio: take.hasAudio }, uri, signal);
            } : undefined,
          };
        },
      },
      clip, player: video, pause: () => player.pause(), duration, seekTo: playable ? seek : undefined,
      share: { label: 'Share video', onPress: share, disabled: busy },
      remove: () => { void remove(); }, disabled: busy,
      message: note || (status === 'error' ? 'Could not play this local video.' : undefined),
      native: {
        metadata, position, currentPosition: () => player.currentTime,
        available: () => !action.current && !!source && new File(source).exists,
        smaller: source && !combined ? { label: 'Smaller video', recordingAction: 'smaller', onPress: () => {
          player.pause();
          setConverting(true);
        }} : undefined,
        video: {
          unavailable,
          prepareAudio: prepareAudio && !unavailable ? async (signal, resumeBoundAudio) => {
            if (!source) throw new Error('This local video is not available.');
            if (resumeBoundAudio && !derivative.exists) {
              throw new Error('The audio for this upload is missing. Check its status before starting again.');
            }
            return prepareAudio(clip, source, signal);
          } : undefined,
        },
      },
    }}
  />;
}

const styles = StyleSheet.create({
  poster: { width: '100%', aspectRatio: 16 / 9, overflow: 'hidden', borderRadius: 12 },
  center: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  transport: {
    position: 'absolute', bottom: 0, start: 0, end: 0, flexDirection: 'row', alignItems: 'flex-end',
    paddingStart: 10, paddingEnd: 4, backgroundColor: '#000000B3',
  },
  timeRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: -9, paddingBottom: 6 },
  time: { color: '#FFFFFF', fontVariant: ['tabular-nums'] },
});
