import { requireNativeModule } from 'expo';
import { randomUUID } from 'expo-crypto';
import { File, Directory, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { appendTake, boundaries, totalMs, type Timeline } from './continuation';
import { interviewAudioFilename, type InterviewVideo } from './ui/interviewLibraryModel';
import type { RecordingSummary } from './ui/recording-display';
import { deleteLocalRecording, deleteLocalVideoData } from './recordingDeletion';

const folder = new Directory(Paths.document, 'recorder-joins');
const audioFolder = new Directory(Paths.document, 'recordings');
const videoAudio = new Directory(Paths.document, 'recorder-interview-audio');
const audio = (name: string) => new File(audioFolder, name);
const receipt = (id: string, suffix: string) => new File(folder, id + suffix);
const joined = (id: string) => receipt(id, id.endsWith('.m4a') ? '.joined.m4a' : '.joined.mp4');
const camera = () => requireNativeModule<{
  savedVideoUri(id: string): Promise<string | null>;
  removeVideo(id: string): Promise<boolean>;
  listVideos(): Promise<InterviewVideo[]>;
}>('RecorderInterview');
export type Attempt = { parent: Timeline; id: string; recordedAt: number };
export type LibraryIndex = {
  timelines: Map<string, Timeline>;
  owners: Map<string, Attempt>;
  pending: Attempt[];
};
function validate(timeline: Timeline) {
  boundaries(timeline);
  for (const take of timeline.takes) {
    if (timeline.mode === 'camera') interviewAudioFilename(take.id);
    else if (timeline.mode !== 'audio' || !take.id.endsWith('.m4a')) throw new Error('Invalid mode.');
  }
}

export function scanContinuations(): LibraryIndex {
  const timelines = new Map<string, Timeline>();
  const owners = new Map<string, Attempt>();
  const pending: Attempt[] = [];
  if (folder.exists) for (const entry of folder.list()) {
    if (!(entry instanceof File) || !entry.name.endsWith('.intent')) continue;
    try {
      const attempt = JSON.parse(entry.textSync()) as Attempt;
      const { id, parent } = attempt;
      if (entry.name !== id + '.intent' || parent.takes.some(take => take.id === id)) continue;
      validate({ ...parent, takes: [...parent.takes, { id, recordedAt: attempt.recordedAt, durationMs: 1 }] });
      owners.set(id, attempt);
      const commit = receipt(id, '.published');
      if (!commit.exists || !joined(id).size) { pending.push(attempt); continue; }
      const timeline: Timeline = JSON.parse(commit.textSync());
      validate(timeline);
      const root = parent.takes[0].id;
      if (timeline.takes[0].id !== root || timeline.takes.at(-1)?.id !== id) continue;
      if ((timelines.get(root)?.takes.length ?? 0) < timeline.takes.length) timelines.set(root, timeline);
    } catch { /* An unreadable journal must never hide the previous generation. */ }
  }
  // Superseded renders can be evicted. Their immutable takes still belong
  // to the latest committed sequence and must never surface as saves to retry.
  return { timelines, owners, pending: pending.filter(({ id, parent }) =>
    !timelines.get(parent.takes[0].id)?.takes.some(take => take.id === id)) };
}

export function sourceTimeline(summary: RecordingSummary, id: string, previous?: Timeline, hasAudio?: boolean): Timeline {
  if (previous) return previous;
  const durationMs = Math.round((summary.durationSeconds ?? 0) * 1000);
  return { mode: summary.videoKind ? 'camera' : 'audio', takes: [{
    id, recordedAt: Math.round(summary.recordedAt ?? summary.createdAt ?? Date.now()), durationMs, hasAudio,
  }] };
}

export function reserveTake(parent: Timeline): Attempt {
  validate(parent);
  folder.create({ idempotent: true });
  const recordedAt = Date.now();
  const stamp = new Date(recordedAt).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const id = parent.mode === 'audio' ? 'Recording-' + recordedAt + '-' + randomUUID() + '.m4a'
    : Platform.OS === 'ios' ? randomUUID().toUpperCase() + '.mp4'
    : 'interview-' + stamp + '-' + randomUUID().slice(0, 8) + '.mp4';
  const value = { parent, id, recordedAt };
  const temp = receipt(id, '.reserve');
  temp.writeSync(JSON.stringify(value));
  temp.moveSync(receipt(id, '.intent'));
  return value;
}

export function playbackFile(timeline: Timeline | undefined) {
  return timeline && timeline.takes.length > 1 ? joined(timeline.takes.at(-1)!.id) : undefined;
}

export function transcriptFile(timeline: Timeline, index: number) {
  const take = timeline.takes[index];
  return timeline.mode === 'audio' ? audio(take.id) : new File(videoAudio, interviewAudioFilename(take.id));
}

export function discardOnStop(id: string) {
  receipt(id, '.discard').create({ overwrite: true });
}
export function wantsDiscard(id: string) { return receipt(id, '.discard').exists; }

export async function abandonTake(attempt: Attempt) {
  const { id, parent } = attempt;
  if (receipt(id, '.published').exists) throw new Error('Already saved.');
  if (parent.mode === 'audio') {
    if (audio(id).exists) await deleteLocalRecording(audio(id), audioFolder);
  } else if (await camera().savedVideoUri(id) && !await camera().removeVideo(id)) {
    throw new Error('Could not remove this attempt.');
  }
  for (const file of [joined(id), receipt(id, '.discard'), receipt(id, '.writing'), receipt(id, '.intent')]) {
    if (file.exists) file.delete();
  }
}

export async function removeContinuations(root: string) {
  const { owners } = scanContinuations();
  for (const { parent, id } of owners.values()) {
    if (parent.takes[0].id !== root) continue;
    if (parent.mode === 'camera') {
      await deleteLocalVideoData(id);
      if (await camera().savedVideoUri(id) && !await camera().removeVideo(id)) {
        throw new Error('Could not remove the video session.');
      }
    } else await deleteLocalRecording(audio(id), audioFolder);
    for (const file of [joined(id), ...['.published', '.writing', '.discard', '.intent'].map(s => receipt(id, s))]) {
      if (file.exists) file.delete();
    }
  }
}

const publishing = new Map<string, Promise<void>>();
export function publishTake(attempt: Attempt): Promise<void> {
  const root = attempt.parent.takes[0].id;
  const current = publishing.get(root);
  if (current) return current.then(() => publishTake(attempt));
  const request = render(attempt).finally(() => publishing.delete(root));
  publishing.set(root, request);
  return request;
}

async function render({ parent, id, recordedAt }: Attempt) {
  const index = scanContinuations();
  const latest = index.timelines.get(parent.takes[0].id) ?? parent;
  if (latest.takes.some(take => take.id === id)) return;
  if (!index.owners.has(id) || wantsDiscard(id) || latest.takes.at(-1)?.id !== parent.takes.at(-1)?.id) {
    throw new Error('Recording changed.');
  }
  const video = parent.mode === 'camera';
  const ids = [...parent.takes.map(take => take.id), id];
  const sources = await Promise.all(ids.map(async name => {
    const uri = video ? await camera().savedVideoUri(name) : audio(name).uri;
    if (!uri || !new File(uri).size) throw new Error('Missing session.');
    return uri;
  }));
  const hasAudio = video ? (await camera().listVideos()).find(clip => clip.id === id)?.hasAudio : true;
  const output = joined(id);
  // Only a failed generation can leave this output without a commit marker.
  if (output.exists) output.delete();
  const media = requireNativeModule<{
    joinRecording(sources: string[], output: string, video: boolean): Promise<number[]>;
  }>('RecorderMediaProbe');
  const lengths = await media.joinRecording(sources, output.uri, video);
  if (!output.size || lengths.length !== ids.length) throw new Error('Incomplete export.');
  const measured = { ...parent, takes: parent.takes.map((take, i) => ({ ...take, durationMs: lengths[i] })) };
  const timeline = appendTake(measured, parent.takes.at(-1)!.id, parent.mode,
    { id, recordedAt, hasAudio, durationMs: lengths.at(-1)! });
  if (totalMs(timeline) <= 0) throw new Error('Empty recording.');
  const writing = receipt(id, '.writing');
  writing.writeSync(JSON.stringify(timeline));
  writing.moveSync(receipt(id, '.published'));
  const previous = playbackFile(parent);
  // Only the superseded export is disposable. Never edit or delete a source.
  try { if (previous?.exists) previous.delete(); } catch { /* Also removed on Library deletion. */ }
}
