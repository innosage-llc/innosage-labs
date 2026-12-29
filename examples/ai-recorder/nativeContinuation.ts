import { requireNativeModule } from 'expo';
import { randomUUID } from 'expo-crypto';
import { File, Directory, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { appendTake, boundaries, totalMs, type Timeline } from './continuation';
import { interviewAudioFilename, type InterviewVideo } from './ui/interviewLibraryModel';
import type { RecordingSummary } from './ui/recording-display';
import { forgetLocalAudioShares } from './recordingShare';
import { forgetLocalCapture, hasStoppedCapture, restoreStoppedCapture } from './finalizedCapture';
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
export type PendingChoice = { attempt: Attempt; latest: Timeline; discarding: boolean; capturedAt: number };
export type LibraryIndex = {
  timelines: Map<string, Timeline>;
  owners: Map<string, Attempt>;
  pending: Attempt[];
  ambiguous: Set<string>;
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
  const ambiguous = new Set<string>();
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
      const other = timelines.get(root);
      if (other && !prefix(other, timeline) && !prefix(timeline, other)) ambiguous.add(root);
      if (!other || other.takes.length < timeline.takes.length) timelines.set(root, timeline);
    } catch { /* An unreadable journal must never hide the previous generation. */ }
  }
  // Superseded renders can be evicted. Their immutable takes still belong
  // to the latest committed sequence and must never surface as saves to retry.
  return { timelines, owners, ambiguous, pending: pending.filter(({ id, parent }) =>
    !timelines.get(parent.takes[0].id)?.takes.some(take => take.id === id)) };
}

export function sourceTimeline(summary: RecordingSummary, id: string, previous?: Timeline, hasAudio?: boolean): Timeline {
  if (previous) return previous;
  const durationMs = Math.round((summary.durationSeconds ?? 0) * 1000);
  return { mode: summary.videoKind ? 'camera' : 'audio', takes: [{
    id, recordedAt: Math.round(summary.recordedAt ?? summary.createdAt ?? Date.now()), durationMs, hasAudio,
  }] };
}

function prefix(earlier: Timeline, later: Timeline) {
  return earlier.mode === later.mode && earlier.takes.every((take, i) => take.id === later.takes[i]?.id);
}

// The immutable intent identifies a reservation. Its timestamp can be a day
// earlier than Record. Use the same clock for recovery UI and publication.
function captureTime({ id, parent, recordedAt }: Attempt, clip?: InterviewVideo): number {
  try {
    let clock: number | null | undefined;
    if (parent.mode === 'camera') {
      // iOS creates the movie at Record. Android creates the MP4 after Stop.
      clock = Platform.OS === 'ios' ? clip?.createdAt : receipt(id, '.started').lastModified;
    } else {
      const metadata = new File(audioFolder, id + '.capture.json');
      if (metadata.exists) clock = JSON.parse(metadata.textSync()).recordedAt;
    }
    if (typeof clock === 'number' && Math.round(clock) > 0 && Number.isFinite(new Date(clock).getTime())) {
      return Math.round(clock);
    }
  } catch { /* Older captures may lack readable timing metadata. */ }
  return recordedAt;
}

function stoppedAudio(id: string) {
  return audio(id).exists || (Platform.OS === 'ios' && hasStoppedCapture(id));
}

// An intent by itself may be a cancelled permission prompt. A stopped iOS
// file can still be in ExpoAudio if the move failed before Library refresh.
export function pendingChoices(index: LibraryIndex, videos: readonly InterviewVideo[] = []): PendingChoice[] {
  return index.pending.filter(({ id, parent }) => wantsDiscard(id) || (parent.mode === 'audio'
    ? stoppedAudio(id) : videos.some(video => video.id === id)))
    .map(attempt => ({
      attempt, latest: index.timelines.get(attempt.parent.takes[0].id) ?? attempt.parent,
      discarding: wantsDiscard(attempt.id),
      capturedAt: captureTime(attempt, videos.find(video => video.id === attempt.id)),
    }))
    .sort((a, b) => b.capturedAt - a.capturedAt || a.attempt.id.localeCompare(b.attempt.id));
}

export function reserveTake(parent: Timeline): Attempt {
  validate(parent);
  const root = parent.takes[0].id;
  const index = scanContinuations();
  if (index.ambiguous.has(root) || index.pending.some(item => item.parent.takes[0].id === root &&
    (wantsDiscard(item.id) || parent.mode === 'audio' && stoppedAudio(item.id)))) throw new Error('Finish the previous session first.');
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

function commitDiscard(id: string) {
  const marker = receipt(id, '.discard');
  if (!marker.exists) marker.create();
}

export function discardOnStop(id: string) {
  const item = scanContinuations().owners.get(id);
  if (!item) throw new Error('Recording changed.');
  verifyAttempt(item);
  commitDiscard(id);
}

const deleting = (id: string) => new File(audioFolder, id + '.delete-pending');
export function wantsDiscard(id: string) {
  // An interrupted discard by an older build may have only the audio marker.
  return receipt(id, '.discard').exists || (id.endsWith('.m4a') && deleting(id).exists);
}

// Snapshot the selection that was actually displayed. Never resolve an action
// by list position, even after a restart or another successful save.
function verifyAttempt(attempt: Attempt, choice?: PendingChoice) {
  const { id, parent } = attempt;
  const root = parent.takes[0].id;
  const index = scanContinuations();
  const current = index.owners.get(id);
  const latest = index.timelines.get(root) ?? (parent.takes.length === 1 ? parent : undefined);
  if (!current || JSON.stringify(current) !== JSON.stringify(attempt) ||
      (choice && JSON.stringify(choice.attempt) !== JSON.stringify(attempt)) ||
      !latest || index.ambiguous.has(root) || !prefix(parent, latest) ||
      receipt(id, '.published').exists || index.owners.has(root) ||
      [...index.owners.values()].some(other => other.parent.takes.some(take => take.id === id)) ||
      (parent.mode === 'audio' && (!audio(root).exists || deleting(root).exists)) ||
      (choice && (JSON.stringify(choice.latest) !== JSON.stringify(latest) ||
        choice.discarding !== wantsDiscard(id)))) throw new Error('Recording changed.');
  return latest;
}

const operations = new Map<string, Promise<void>>();
function inOwnerLane(root: string, run: () => Promise<void>): Promise<void> {
  const prior = operations.get(root) ?? Promise.resolve();
  const next = prior.then(run, run).finally(() => {
    if (operations.get(root) === next) operations.delete(root);
  });
  operations.set(root, next);
  return next;
}

export function abandonTake(attempt: Attempt, choice?: PendingChoice) {
  return inOwnerLane(attempt.parent.takes[0].id, () => discardAttempt(attempt, choice));
}

async function discardAttempt(attempt: Attempt, choice?: PendingChoice) {
  const { id, parent } = attempt;
  verifyAttempt(attempt, choice);
  if (parent.mode === 'audio') {
    if (choice && !wantsDiscard(id) && !stoppedAudio(id)) throw new Error('Recording changed.');
    if (audio(id).exists && Platform.OS === 'ios' && hasStoppedCapture(id)) throw new Error('Recording changed.');
    // Commit *before* touching files or secure storage. Once committed this
    // intent can only finish cleanup, even if the next write fails.
    commitDiscard(id);
    if (audio(id).exists || deleting(id).exists) await deleteLocalRecording(audio(id), audioFolder);
    else forgetLocalCapture(id);
  } else {
    const uri = await camera().savedVideoUri(id);
    if (choice && ((!uri && !wantsDiscard(id)) || !await camera().savedVideoUri(parent.takes[0].id))) {
      throw new Error('Recording changed.');
    }
    verifyAttempt(attempt, choice);
    commitDiscard(id);
    if (uri && !await camera().removeVideo(id)) throw new Error('Could not remove this attempt.');
  }
  // The intent is removed before its tombstone. There is no retryable save
  // between deleting the source and finishing an interrupted cleanup.
  for (const file of [joined(id), receipt(id, '.started'), receipt(id, '.writing'), receipt(id, '.intent'), receipt(id, '.discard')]) {
    if (file.exists) file.delete();
  }
}

export function removeContinuations(root: string) {
  return inOwnerLane(root, () => removeOwnedTakes(root));
}

// Resolve a child marker under its *owner's* lock before generic deletion
// takes a file completion lock. Whole-recording deletion always wins and
// explicitly deletes each child, irrespective of directory enumeration order.
removeContinuations.recoverChild = async (id: string): Promise<boolean> => {
  const index = scanContinuations();
  const attempt = index.owners.get(id);
  if (!attempt) {
    if (receipt(id, '.intent').exists || receipt(id, '.published').exists ||
        [...index.timelines.values()].some(t => t.takes.slice(1).some(take => take.id === id))) {
      throw new Error('Recording ownership is unclear.');
    }
    return false;
  }
  const root = attempt.parent.takes[0].id;
  await inOwnerLane(root, async () => {
    const marker = deleting(id);
    if (!marker.exists || deleting(root).exists) return;
    const current = scanContinuations();
    if (JSON.stringify(current.owners.get(id)) !== JSON.stringify(attempt) || current.ambiguous.has(root)) {
      throw new Error('Recording changed.');
    }
    if (current.timelines.get(root)?.takes.some(take => take.id === id)) {
      // Legacy conflict: a failed child discard was followed by a successful
      // append. Clear only stale cleanup markers, never the committed source.
      const discard = receipt(id, '.discard');
      if (discard.exists) discard.delete();
      marker.delete();
      return;
    }
    await discardAttempt(attempt);
  });
  return true;
};

async function removeOwnedTakes(root: string) {
  const { owners } = scanContinuations();
  for (const { parent, id } of owners.values()) {
    if (parent.takes[0].id !== root) continue;
    if (parent.mode === 'camera') {
      await deleteLocalVideoData(id);
      if (await camera().savedVideoUri(id) && !await camera().removeVideo(id)) {
        throw new Error('Could not remove the video session.');
      }
    } else {
      // Earlier builds keyed shares to each render, even after eviction.
      const generation = joined(id);
      await forgetLocalAudioShares(generation, generation.name);
      await deleteLocalRecording(audio(id), audioFolder);
      forgetLocalCapture(id);
    }
    for (const file of [joined(id), ...['.published', '.writing', '.discard', '.started', '.intent'].map(s => receipt(id, s))]) {
      if (file.exists) file.delete();
    }
  }
}

export function publishTake(attempt: Attempt, choice?: PendingChoice): Promise<void> {
  return inOwnerLane(attempt.parent.takes[0].id, () => render(attempt, choice));
}

async function render(attempt: Attempt, choice?: PendingChoice) {
  const { id } = attempt;
  const root = attempt.parent.takes[0].id;
  if (!choice && scanContinuations().timelines.get(root)?.takes.some(take => take.id === id)) return;
  const parent = verifyAttempt(attempt, choice);
  // Only a fresh, explicit "Append after latest session" action can rebase
  // an older stopped take. Existing sessions and their offsets stay intact.
  if (wantsDiscard(id) || (!choice && parent.takes.length !== attempt.parent.takes.length)) {
    throw new Error('Recording changed.');
  }
  if (parent.mode === 'audio') {
    if (!audio(id).exists) await restoreStoppedCapture(id);
    else if (Platform.OS === 'ios' && hasStoppedCapture(id)) throw new Error('Recording changed.');
  }
  const video = parent.mode === 'camera';
  const ids = [...parent.takes.map(take => take.id), id];
  const sources = await Promise.all(ids.map(async name => {
    const uri = video ? await camera().savedVideoUri(name) : audio(name).uri;
    if (!uri || !new File(uri).size) throw new Error('Missing session.');
    return uri;
  }));
  const clip = video ? (await camera().listVideos()).find(clip => clip.id === id) : undefined;
  const hasAudio = video ? clip?.hasAudio : true;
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
    { id, recordedAt: captureTime(attempt, clip), hasAudio, durationMs: lengths.at(-1)! });
  if (totalMs(timeline) <= 0) throw new Error('Empty recording.');
  const writing = receipt(id, '.writing');
  writing.writeSync(JSON.stringify(timeline));
  verifyAttempt(attempt, choice);
  if (wantsDiscard(id)) throw new Error('Recording changed.');
  writing.moveSync(receipt(id, '.published'));
  const previous = playbackFile(parent);
  // Only the superseded export is disposable. Never edit or delete a source.
  try { if (previous?.exists) previous.delete(); } catch { /* Also removed on Library deletion. */ }
}
