import { keyRange, sessionPrefix, sourceKey, storedSource, transferSettings } from './sessionKeys.web.ts';
import { appendTake, totalMs, type Timeline } from './continuation.ts';
import { importLibraryMedia as runImport, type ImportSelection } from './libraryImport.ts';
import { renderEditedAudio, unsupportedCodec } from './editedAudio.web.ts';
import { subtitleMediaMessage } from './subtitleMediaErrors.ts';
import { AudioStorageError, subtitleBlobMedia } from './subtitleVideo.ts';
import { withBrowserAudioStage } from './subtitleAudioStage.web.ts';
import { recorderDatabase, transaction } from './browserDatabase.web';
import { defaultM4AFilename } from './audioShareFilename';
import type { RecordingSummary } from './ui/recording-display';

// Only absence of the actual row is permanent. A failed transaction or
// unreadable Blob must remain retryable and must never imply removal.
export class MissingSessionSource extends Error {
  constructor() { super('Session source unavailable.'); }
}

export type VideoSources = { camera: Blob; screen?: Blob };
type AudioEntry = {
  storageKey?: string;
  timeline?: Timeline;
  joined?: { content: Blob; videos?: VideoSources };
  parent?: string;
  pending?: { take: AudioEntry | { name: string }; expected: string };
  originalVideoBytes?: number; videos?: VideoSources; name: string; content: Blob; durationMillis?: number; audioDurationMillis?: number; audioEditPolicy?: 1; audioRecoveryFor?: string; subtitleOffsetMs?: number; subtitleVideoDurationMs?: number; label?: string; recordedAt?: number | null };
export type RecordingAudioProof = Pick<AudioEntry, 'name' | 'videos' | 'content' | 'audioEditPolicy'>;
export type RecordingRow = Omit<AudioEntry, 'content'> & { content: Blob | string };
// Keep this private derivative in the existing owner deletion range. A tab
// running an older app version still deletes it with the original. This is
// neither a visible recording nor one of the recognized document suffixes.
export const importedAudioKey = (name: string) => name + '.prepared-audio';
export function verifiedImportedAudio(owner: Pick<AudioEntry, 'name' | 'videos'>, audio?: RecordingRow): audio is AudioEntry {
  return owner.name.startsWith('Import-') && !!owner.videos?.camera?.size &&
    audio?.name === importedAudioKey(owner.name) && audio.content instanceof Blob &&
    !!audio.content.size && (owner.videos.camera.type === 'video/webm' || audio.audioEditPolicy === 1);
}
// WebKit can lose access to an IndexedDB Blob for the rest of the browser
// process if the row is replaced with a reference to the same backing file.
// Stage new takes under their final key. Publishing only swaps the render and
// timeline, never the sources. The pointer contains no media, so discarding it
// doesn't rewrite the last successful render either.
const pendingKey = (name: string) => name + '.pending-session';
const sessionsKey = (name: string) => name + '.joined-sessions';
export function privateRecordingKey(name: string, key: string) {
  return key.startsWith(sessionPrefix(name)) || key === importedAudioKey(name) || key === pendingKey(name) || key === sessionsKey(name);
}
type StoredRow = RecordingRow | Pick<AudioEntry, 'name' | 'pending' | 'timeline' | 'durationMillis' | 'joined'>;
function recordingRows(entries: StoredRow[]): RecordingRow[] {
  const byName = new Map(entries.map(row => [row.name, row]));
  const rows: RecordingRow[] = [];
  for (const entry of entries) {
    if (!('content' in entry)) continue;
    const sessions = byName.get(sessionsKey(entry.name));
    const waiting = byName.get(pendingKey(entry.name));
    rows.push(!sessions && !waiting ? entry : {
      ...entry,
      pending: waiting?.pending ?? entry.pending,
      timeline: sessions?.timeline ?? entry.timeline,
      joined: sessions?.joined ?? entry.joined,
      durationMillis: sessions?.durationMillis ?? entry.durationMillis,
    });
  }
  return rows;
}
function ownerRange(name: string) {
  return IDBKeyRange.bound(name, name + '.\uffff');
}
export async function readRecordingRows(name: string, owner?: string): Promise<RecordingRow[]> {
  // Source and documents are always read together. Bare URIs (for example
  // upload duration checks) can also refer to a hidden session by logical ID.
  const read = async (key: string) => recordingRows(await transaction('files', 'readonly',
    store => store.getAll(ownerRange(key))));
  let key = owner && owner !== name ? sourceKey(owner, name) : name;
  let entries = await read(key);
  if (!entries.some(row => row.name === key)) {
    if (!owner) {
      const keys = await transaction('files', 'readonly', store => store.getAllKeys());
      const located = storedSource(keys, name);
      if (!located || located === key) return [];
      key = located;
    } else {
      key = name;
    }
    entries = await read(key);
  }
  if (key === name) return entries.filter(row => !row.name.startsWith(sessionPrefix(name)));
  return entries.map(row => ({ ...row, name: name + row.name.slice(key.length), storageKey: row.name }));
}
export function effectiveRecording(rows: ReadonlyMap<string, RecordingRow>, name: string): AudioEntry | undefined {
  const row = rows.get(name);
  if (!(row?.content instanceof Blob)) return;
  const original = { ...row, content: row.content };
  const audio = rows.get(importedAudioKey(name));
  if (!verifiedImportedAudio(original, audio)) return original;
  return { ...original, content: audio.content, audioEditPolicy: audio.audioEditPolicy,
    audioDurationMillis: audio.audioDurationMillis, subtitleOffsetMs: audio.subtitleOffsetMs,
    subtitleVideoDurationMs: audio.subtitleVideoDurationMs };
}
export const unverifiedVideoAudio = 'Prepare audio for export from the original video first. Nothing will be uploaded.';
export function canUseSavedAudio(row: RecordingAudioProof) {
  if (!row.content.size) return false;
  return !row.videos || !row.name.startsWith('Import-') ||
    (!!row.videos.camera?.size && (row.videos.camera.type === 'video/webm' || row.audioEditPolicy === 1));
}
export const recordingPrefix = 'recorder-local:/recordings/';
// The original release uses timestamp and UUID names. Imported display names never become keys.
const audioName = /^(?:Recording|Import)-\d+-[a-zA-Z0-9-]+\.(?:m4a|webm|ogg)(?=\.|$)/;
export function recordingName(value: string) { return audioName.exec(value)?.[0]; }
export function fileNameFromURI(uri: string) {
  const name = uri.slice(recordingPrefix.length);
  if (!uri.startsWith(recordingPrefix) || recordingName(name) !== name) throw new Error('Unknown recording.');
  return name;
}
export function meetingFilename(blob: Blob, createdAt: number) {
  const extension = blob.type.startsWith('audio/mp4') ? 'm4a' : blob.type.startsWith('audio/ogg') ? 'ogg' : 'webm';
  return 'Recording-' + createdAt + '-' + crypto.randomUUID() + '.' + extension;
}
export async function saveMeeting(name: string, content: Blob, durationMillis: number, recordedAt: number, videos?: VideoSources) {
  if (!content.size) throw new Error('The browser returned empty audio.');
  // The entire take commits under one key. Only content is exposed as the transcription input.
  if (videos && (!videos.camera.size || videos.screen?.size === 0)) throw new Error('Empty video.');
  const entry: AudioEntry = { name, content, videos, durationMillis, recordedAt, label: defaultM4AFilename(name) };
  await transaction('files', 'readwrite', files => files.add(entry, name));
  return recordingPrefix + name;
}

// Early private builds kept committed or staged sources at independent keys.
// Adopt only an exact parent link, never a title or recording-date match.
// An old tab may delete the owner while bytes are being detached. Read the
// current owner, source and all references again in the write transaction.
async function reconcileOldSources(rows: RecordingRow[], warn: () => void) {
  const names = new Set(rows.map(row => row.name));
  for (const row of rows) {
    const { name: id, parent } = row;
    if (!parent || id === parent || recordingName(id) !== id || recordingName(parent) !== parent ||
        !id.startsWith('Recording-') || !(row.content instanceof Blob) || row.timeline || row.pending || row.joined) continue;
    try {
      const bytes = row.content.size;
      const media = names.has(parent) ? await independentMedia({ content: row.content, videos: row.videos }) : undefined;
      const db = await recorderDatabase();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['files', 'settings'], 'readwrite');
        const files = tx.objectStore('files');
        const all = files.getAll();
        const current = files.get(id);
        current.onsuccess = () => {
          const child: AudioEntry | undefined = current.result;
          if (child?.name !== id || child.parent !== parent || child.timeline || child.pending || child.joined ||
              !(child.content instanceof Blob) || child.content.size !== bytes || child.recordedAt !== row.recordedAt) return;
          const raw: StoredRow[] = all.result;
          const snapshot = recordingRows(raw);
          const owner = snapshot.find(item => item.name === parent);
          const refs = snapshot.filter(item => item.pending?.take.name === id || item.timeline?.takes.some(t => t.id === id));
          const documents = snapshot.filter(item => item.name.startsWith(id + '.'));
          if (documents.some(item => typeof item.content !== 'string') || snapshot.some(item => item.name === sourceKey(parent, id))) return;
          if (owner) {
            if (!media || owner.parent || !(owner.content instanceof Blob) || refs.length !== 1 || refs[0] !== owner) return;
            const name = sourceKey(parent, id);
            files.add({ ...child, ...media, name }, name);
            for (const doc of documents) {
              const key = sourceKey(parent, doc.name);
              files.add({ ...doc, name: key }, key);
            }
          } else if (!child.recordedAt || !child.durationMillis || child.audioRecoveryFor || refs.length ||
              raw.some(item => item.name === parent || item.name.startsWith(parent + '.') ||
                ('parent' in item && item.parent === id) || item.pending?.take.name === id ||
                item.timeline?.takes.some(t => t.id === id))) {
            // Ambiguous or partly present. Do not infer a deletion.
            return;
          }
          // Either the source and its documents were moved above, or the
          // unreferenced old source outlived deletion of its entire owner.
          files.delete(id);
          files.delete(keyRange(id));
          transferSettings(tx.objectStore('settings'), id, owner?.name);
        };
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('Could not update session storage.'));
      });
    } catch {
      // Another tab may have an older version open. Leave an interrupted
      // move intact and keep the rest of the Library usable.
      warn();
    }
  }
}

export async function listMeetings(onUpgradeFailure?: () => void): Promise<RecordingSummary[]> {
  const entries = recordingRows(await transaction('files', 'readonly', files => files.getAll()));
  await reconcileOldSources(entries, onUpgradeFailure ?? (() => {}));
  return entries.filter((row): row is AudioEntry => row.content instanceof Blob && !('parent' in row && row.parent) && recordingName(row.name) === row.name)
    .map(entry => {
      const { name, label, durationMillis } = entry;
      const storageTime = Number(name.split('-')[1]);
      const recordedAt = entry.recordedAt ?? undefined;
      const videoKind: RecordingSummary['videoKind'] = entry.videos ? (entry.videos.screen ? 'screen-camera' : 'camera') : undefined;
      return { uri: recordingPrefix + name, videoKind,
        smallerVideo: !!videoKind && !!entry.originalVideoBytes,
        ...(entry.audioRecoveryFor ? { recoveryAudioCopy: true } : {}),
        label: videoKind && name.startsWith('Import-') && label ? label
          : videoKind === 'screen-camera' ? 'Screen + camera' : videoKind === 'camera' ? 'Camera video'
          : label || new Date(storageTime).toLocaleString(),
        createdAt: storageTime, recordedAt,
        durationSeconds: durationMillis === undefined ? undefined : durationMillis / 1000 };
    }).sort((a, b) => b.createdAt - a.createdAt);
}
export async function readMeetingEntry(uri: string, { playback = false, owner }: { playback?: boolean; owner?: string } = {}): Promise<AudioEntry> {
  const name = fileNameFromURI(uri);
  const rows = await readRecordingRows(name, owner);
  const entry = effectiveRecording(new Map(rows.map(row => [row.name, row])), name);
  if (owner && owner !== name && !rows.some(row => row.name === name)) throw new MissingSessionSource();
  if (!(entry?.content instanceof Blob) || (!entry.content.size && !(playback && entry.videos))) {
    throw new Error('This recording is unavailable in this browser.');
  }
  return playback && entry.joined ? { ...entry, ...entry.joined } : entry;
}

// A recording ID names immutable media. A publication adds a new generation
// with a different ordered list of take IDs. Never hand an old render to the
// browser after a different generation has replaced it.
export function mediaIdentity(entry: AudioEntry) {
  const description = (blob?: Blob) => blob && [blob.size, blob.type];
  return JSON.stringify([entry.name, entry.recordedAt, entry.timeline?.takes.map(take => take.id),
    description(entry.content), description(entry.videos?.camera), description(entry.videos?.screen)]);
}
export class RecordingChanged extends Error {}
export class IncompleteSession extends Error {}

// Use the same serialization point as deletion. Schedule the final synchronous
// browser action from the read callback. Encoding, ZIP preparation and system
// choosers must never be awaited while holding this transaction open.
export async function withSavedMedia<T>(uri: string, expected: string, use: (entry: AudioEntry) => T | Promise<T>,
  source?: string): Promise<T> {
  const name = fileNameFromURI(uri);
  const db = await recorderDatabase();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction('files', 'readonly');
    const files = tx.objectStore('files');
    const owner = files.get(name);
    const generation = files.get(sessionsKey(name));
    const prepared = name.startsWith('Import-') ? files.get(importedAudioKey(name)) : undefined;
    const child = source && source !== name ? files.get(sourceKey(name, source)) : undefined;
    const earlier = child ? files.get(source!) : undefined;
    tx.onabort = () => reject(tx.error ?? new Error('Could not check the recording.'));
    (earlier ?? prepared ?? generation).onsuccess = () => {
      try {
        const rows = recordingRows([owner.result, generation.result, prepared?.result].filter(Boolean));
        const entry = effectiveRecording(new Map(rows.map(row => [row.name, row])), name);
        if (!entry || entry.parent) throw new RecordingChanged();
        const playback = entry.joined ? { ...entry, ...entry.joined } : entry;
        if (mediaIdentity(playback) !== expected) throw new RecordingChanged();
        if (source && (child || entry.timeline)) {
          // A usable render does not prove that a selected source is still
          // available. Check every required component at the point of release.
          const take = child ? child.result ?? earlier?.result : entry;
          const key = child?.result ? sourceKey(name, source) : source;
          const timeline = entry.timeline;
          if (!timeline?.takes.some(item => item.id === source)) throw new RecordingChanged();
          const present = (blob: unknown) => blob instanceof Blob && blob.size > 0;
          if (take?.name !== key || (child && take.parent !== name) || !present(take.content) ||
              (timeline.mode !== 'audio' && !present(take.videos?.camera)) ||
              (timeline.mode === 'screen-camera' && !present(take.videos?.screen))) throw new IncompleteSession();
        }
        resolve(use(playback));
      } catch (error) { reject(error); }
    };
  });
}

function mode(entry: AudioEntry): Timeline['mode'] {
  return entry.videos?.screen ? 'screen-camera' : entry.videos ? 'camera' : 'audio';
}
function last(entry: Pick<AudioEntry, 'name' | 'timeline'>) {
  return entry.timeline?.takes.at(-1)?.id ?? entry.name;
}

// The owner, current generation and exact attempt must still agree after
// encoding. Requests in this transaction are ordered even across tabs.
async function updateOwner(uri: string, id: string,
  change: (owner: AudioEntry, files: IDBObjectStore, child?: AudioEntry) => void) {
  const name = fileNameFromURI(uri);
  if (recordingName(id) !== id || id === name) throw new Error('Invalid session.');
  await transaction('files', 'readwrite', files => {
    const request = files.getAll(ownerRange(name));
    const child = files.get(sourceKey(name, id));
    child.onsuccess = () => {
      try {
        const entry = recordingRows(request.result).find(row => row.name === name);
        if (!entry || entry.parent || !(entry.content instanceof Blob)) throw new Error('Unknown recording.');
        change({ ...entry, content: entry.content }, files, child.result);
      } catch { files.transaction.abort(); }
    };
    return request;
  });
}

export async function saveFollowUp(uri: string, name: string, content: Blob, durationMillis: number, recordedAt: number,
  videos?: VideoSources) {
  const take = { name, content, durationMillis, recordedAt, videos };
  if (!content.size || videos?.camera.size === 0 || videos?.screen?.size === 0) throw new Error('Incomplete session.');
  await updateOwner(uri, name, (owner, files) => {
    if (owner.timeline?.takes.some(item => item.id === name)) return;
    if (mode(owner) !== mode(take) || (owner.pending && owner.pending.take.name !== name)) throw new Error('Session conflict.');
    if (owner.pending) return;
    const storage = sourceKey(owner.name, name);
    files.add({ ...take, name: storage, parent: owner.name }, storage);
    const key = pendingKey(owner.name);
    files.add({ name: key, pending: { take: { name }, expected: last(owner) } }, key);
  });
}

// Only old previews embedded pending media in the owner. To physically remove
// it without persisting another reference to the replaced row, detach every
// surviving stream before opening the transaction. A read failure changes nothing.
async function independentMedia({ content, videos }: NonNullable<AudioEntry['joined']>) {
  return {
    content: await snapshotBlob(content),
    ...(videos ? { videos: {
      camera: await snapshotBlob(videos.camera),
      ...(videos.screen ? { screen: await snapshotBlob(videos.screen) } : {}),
    } } : {}),
  };
}

export async function finishFollowUp(uri: string, id: string, discard = false) {
  const name = fileNameFromURI(uri);
  const owner = (await readRecordingRows(name)).find(entry => entry.name === name);
  if (!owner || owner.parent || !(owner.content instanceof Blob)) throw new Error('Unknown recording.');
  if (owner.timeline?.takes.some(item => item.id === id)) return;
  const pending = owner.pending;
  if (!pending || pending.take.name !== id || last(owner) !== pending.expected) throw new Error('Recording changed.');
  const legacy = 'content' in pending.take;
  const retained = legacy && await independentMedia({ content: owner.content, videos: owner.videos });
  const previous = legacy && discard && owner.joined ? await independentMedia(owner.joined) : undefined;
  const commit = (publication?: { timeline: Timeline; joined: NonNullable<AudioEntry['joined']>; child?: AudioEntry }) =>
    updateOwner(uri, id, (entry, files, child) => {
      if (entry.pending?.take.name !== id || entry.pending.expected !== pending.expected ||
          ('content' in entry.pending.take) !== legacy || last(entry) !== pending.expected ||
          entry.timeline?.takes.some(take => take.id === id)) throw new Error('Recording changed.');
      const storage = sourceKey(name, id);
      if (retained) {
        files.put({ ...entry, ...retained, pending: undefined, joined: previous }, name);
        if (publication?.child) files.add({ ...publication.child, name: storage, parent: name }, storage);
      } else {
        if (discard && child === undefined) {
          // A tab running the first preview could expose the staged source
          // to deletion. Retire only the exact reference the user discarded,
          // after checking both possible source locations in this transaction.
          const earlier = files.getKey(id);
          earlier.onsuccess = () => {
            if (earlier.result !== undefined) { files.transaction.abort(); return; }
            files.delete(pendingKey(name));
          };
          return;
        }
        if (child?.parent !== name || child.name !== storage) throw new Error('Missing session.');
        files.delete(pendingKey(name));
        if (!publication) { files.delete(storage); files.delete(keyRange(storage)); }
      }
      if (publication) {
        const { timeline, joined } = publication;
        const key = sessionsKey(name);
        files.put({ name: key, timeline, joined, durationMillis: totalMs(timeline) }, key);
      }
    });
  if (discard) return commit();

  const take = 'content' in pending.take ? pending.take : await readMeetingEntry(recordingPrefix + id, { owner: name });
  if (!legacy && take.parent !== name) throw new Error('Missing session.');
  const source = { ...owner, content: owner.content };
  const parent = owner.timeline ?? { mode: mode(source), takes: [{ id: name,
    recordedAt: owner.recordedAt ?? Number(name.split('-')[1]), durationMs: owner.durationMillis ?? 0 }] };
  const sources = await Promise.all(parent.takes.map(async ({ id }) => {
    if (id === name) return source;
    const saved = await readMeetingEntry(recordingPrefix + id, { owner: name });
    if (saved.parent !== name) throw new Error('Missing session.');
    return saved;
  }));
  const { joinRecording } = await import('./joinedRecording.web');
  const { clocks, ...joined } = await joinRecording([...sources, take]);
  const measured = { ...parent, takes: parent.takes.map((take, i) => ({ ...take, durationMs: clocks[i] })) };
  const timeline = appendTake(measured, pending.expected, mode(take),
    { id, recordedAt: take.recordedAt!, durationMs: clocks.at(-1)! });
  const child = legacy ? { ...take, ...await independentMedia(take) } : undefined;
  await commit({ timeline, joined, child });
}

export async function readMeetingAudio(uri: string) {
  const row = await readMeetingEntry(uri);
  if (!canUseSavedAudio(row)) throw new Error(unverifiedVideoAudio);
  return row.content;
}

// A muted, detached decoder keeps the current Library player untouched.
export async function probeAudio(file: Blob, signal: AbortSignal) {
  const player = new Audio();
  player.muted = true;
  const url = URL.createObjectURL(file);
  try {
    return await new Promise<{ decoded: boolean; durationMillis?: number }>(resolve => {
      function finish(decoded: boolean) {
        clearTimeout(timer);
        clearInterval(poll);
        signal.removeEventListener('abort', abort);
        resolve({ decoded, durationMillis: decoded ? Math.round(player.duration * 1000) : undefined });
      }
      const abort = () => finish(false);
      let autoplayBlocked = false;
      const check = () => {
        const bytes = (player as HTMLAudioElement & { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount;
        // Autoplay permission is separate from decoding. When playback is blocked,
        // preloading must still supply a frame, with decoded bytes where reported.
        if ((autoplayBlocked || player.currentTime > 0) && player.readyState >= player.HAVE_CURRENT_DATA &&
            (bytes === undefined || bytes > 0) && Number.isFinite(player.duration) && player.duration > 0) finish(true);
        else if (player.ended || player.error) finish(false);
      };
      const timer = setTimeout(abort, 12000);
      const poll = setInterval(check, 50);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) return abort();
      player.onended = check;
      player.onerror = abort;
      player.preload = 'auto';
      player.src = url;
      void player.play().then(check, error => {
        if (error?.name !== 'NotAllowedError') return abort();
        autoplayBlocked = true;
        check();
      });
    });
  } finally {
    player.onended = player.onerror = null;
    player.pause();
    player.removeAttribute('src');
    player.load();
    URL.revokeObjectURL(url);
  }
}

// Web Audio has no streaming decoder. Remux a few seconds at a time so a
// browser without AudioDecoder must still decode the end of the recording.
// Nothing is played, and no full-length uncompressed buffer is allocated.
async function verifyWithWebAudio(track: import('mediabunny').InputAudioTrack, signal: AbortSignal) {
  const { EncodedPacketSink, EncodedAudioPacketSource, Output, Mp4OutputFormat,
    WebMOutputFormat, BufferTarget } = await import('mediabunny');
  const codec = await track.getCodec();
  const config = await track.getDecoderConfig();
  if (!config || (codec !== 'aac' && codec !== 'opus')) return false;
  const decoder = new OfflineAudioContext(1, 1, 48000);
  const group: import('mediabunny').EncodedPacket[] = [];
  let duration = 0, bytes = 0, verified = false;
  async function decode() {
    const target = new BufferTarget();
    const format = codec === 'aac' ? new Mp4OutputFormat() : new WebMOutputFormat();
    const output = new Output({ target, format });
    const source = new EncodedAudioPacketSource(codec!);
    output.addAudioTrack(source);
    await output.start();
    try {
      const start = group[0].timestamp;
      for (const packet of group) {
        signal.throwIfAborted();
        await source.add(packet.clone({ timestamp: packet.timestamp - start }),
          packet === group[0] ? { decoderConfig: config! } : undefined);
      }
      source.close();
      await output.finalize();
      const buffer = await decoder.decodeAudioData(target.buffer!);
      // A decoder may return just the intact prefix instead of throwing.
      return buffer.length > 0 && buffer.duration + 0.075 >= duration;
    } finally {
      if (output.state === 'started') await output.cancel();
    }
  }
  for await (const packet of new EncodedPacketSink(track).packets()) {
    if (signal.aborted || packet.byteLength > 512 * 1024 || !packet.data.some(value => value !== 0)) return false;
    duration += packet.duration;
    bytes += packet.byteLength;
    group.push(packet);
    if (duration >= 4 || group.length >= 256 || bytes >= 512 * 1024) {
      if (!await decode()) return false;
      verified = true;
      group.length = 0;
      duration = bytes = 0;
    }
  }
  return !signal.aborted && (group.length ? await decode() : verified);
}

// A valid MP4 header does not guarantee that its AAC samples can be decoded.
// Read the standalone mix incrementally and release each frame immediately.
export async function canTranscribeVideoAudio(file: Blob, signal: AbortSignal) {
  if (!file.size || signal.aborted) return false;
  const { Input, BlobSource, MP4, WEBM, OGG, AudioSampleSink } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(file), formats: [MP4, WEBM, OGG] });
  try {
    const tracks = await input.getAudioTracks();
    if (tracks.length !== 1 || (await input.getVideoTracks()).length) return false;
    // Some browsers support media playback but don't expose WebCodecs.
    if (!await tracks[0].canDecode()) return await verifyWithWebAudio(tracks[0], signal);
    let decoded = false;
    for await (const sample of new AudioSampleSink(tracks[0]).samples()) {
      if (sample.numberOfFrames > 0) decoded = true;
      sample.close();
      if (signal.aborted) return false;
    }
    return decoded;
  } finally { input.dispose(); }
}

function selectedMedia(file: globalThis.File, rendered?: Awaited<ReturnType<typeof renderEditedAudio>>): ImportSelection {
  let content = rendered?.audio ?? file.slice(0, file.size, 'audio/mp4');
  return {
    // The coordinator verifies the derived M4A, not the original movie.
    name: rendered ? 'rendered.m4a' : file.name,
    media: subtitleBlobMedia(rendered?.audio ?? file),
    withAudioStage: (run, signal) => withBrowserAudioStage(audio => { content = audio; }, run, signal),
    probe: (_video, signal) => probeAudio(content, signal),
    async commit(name, video, durationMillis, signal) {
      const entry: AudioEntry = {
        name, content, durationMillis, label: file.name, recordedAt: null,
        subtitleOffsetMs: (rendered ?? video)?.offsetMs, subtitleVideoDurationMs: (rendered ?? video)?.durationMs,
      };
      await transaction('files', 'readwrite', files => files.add(entry, name), signal);
    },
  };
}

// Classify before the fast path: even a sub-packet trim could expose
// hidden sound if packet-copied. One picker, cancellation owner and commit.
export async function importLibraryMedia({ input, ...options }: Omit<Parameters<typeof runImport>[0], 'pick'> & {
  input: HTMLInputElement;
}): ReturnType<typeof runImport> {
  let reason: unknown;
  const result = await runImport({ ...options, pick: async signal => {
    const file = await pickBrowserFile(input, signal);
    if (!file || !file.size || !/\.(mp4|mov)$/i.test(file.name)) return file && selectedMedia(file);
    try { return selectedMedia(file, await renderEditedAudio(file, signal)); }
    catch (error) { reason = error; throw error; }
  } });
  if (result?.kind !== 'unavailable' || !reason) return result;
  if (reason instanceof AudioStorageError || (reason instanceof DOMException && reason.name === 'QuotaExceededError')) {
    return { kind: 'saveFailed', message: 'Could not import the audio. Check available storage and try again.' };
  }
  const message = reason instanceof Error && reason.message === unsupportedCodec ? unsupportedCodec : subtitleMediaMessage(reason);
  return { kind: 'videoError', message };
}

export function pickBrowserFile(input: HTMLInputElement, signal: AbortSignal) {
  return new Promise<globalThis.File | undefined>((resolve, reject) => {
    const cleanup = () => {
      input.removeEventListener('change', change);
      input.removeEventListener('cancel', cancel);
      signal.removeEventListener('abort', cancel);
      input.value = '';
    };
    const change = () => {
      const file = input.files?.[0];
      cleanup();
      resolve(file);
    };
    const cancel = () => { cleanup(); resolve(undefined); };
    input.value = '';
    input.addEventListener('change', change);
    input.addEventListener('cancel', cancel);
    signal.addEventListener('abort', cancel);
    try { input.click(); }
    catch (error) { cleanup(); reject(error); }
  });
}

// Accept a video only after the browser has loaded an actual picture. Keep
// the original container and its embedded sound under one Library key.
export async function saveImportedVideo(file: globalThis.File, signal: AbortSignal) {
  const extension = file.name.split('.').pop()?.toLowerCase();
  const mime = extension === 'mp4' ? 'video/mp4' : extension === 'mov' ? 'video/quicktime'
    : extension === 'webm' ? 'video/webm' : undefined;
  const invalid = 'Choose a playable MP4, MOV or WebM video.';
  if (!file.size || !mime) throw new Error(invalid);
  signal.throwIfAborted();
  const player = document.createElement('video');
  const url = URL.createObjectURL(file);
  let durationMillis: number | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      function fail() {
        cleanup();
        reject(new Error(invalid));
      }
      function cleanup() {
        clearTimeout(timer);
        signal.removeEventListener('abort', fail);
        player.onloadeddata = player.onerror = null;
      }
      const timer = setTimeout(fail, 20000);
      player.muted = true;
      player.playsInline = true;
      player.preload = 'auto';
      player.onloadeddata = () => {
        if (!player.videoWidth || !player.videoHeight) return fail();
        cleanup();
        if (Number.isFinite(player.duration)) durationMillis = Math.round(player.duration * 1000);
        resolve();
      };
      player.onerror = fail;
      signal.addEventListener('abort', fail, { once: true });
      player.src = url;
    });
  } finally {
    player.removeAttribute('src');
    player.load();
    URL.revokeObjectURL(url);
  }
  signal.throwIfAborted();
  // A File or a slice of it can retain a path to the picker file even after
  // IndexedDB commits. Snapshot bounded pieces so moving it cannot break playback.
  return saveVideoItem(file.name, await snapshotBlob(file, mime, signal), durationMillis, signal);
}

async function snapshotBlob(file: Blob, type = file.type, signal?: AbortSignal) {
  const parts: Blob[] = [];
  const chunkSize = 4 * 1024 * 1024;
  for (let start = 0; start < file.size; start += chunkSize) {
    signal?.throwIfAborted();
    const bytes = await file.slice(start, start + chunkSize).arrayBuffer();
    parts.push(new Blob([bytes]));
  }
  signal?.throwIfAborted();
  const copy = new Blob(parts, { type });
  if (copy.size !== file.size) throw new Error('Could not read the entire recording. Try again.');
  return copy;
}

// Each generated file has its own immutable movie, document namespace and
// local audio slot. A copy never inherits a transcript or an upload operation.
export async function saveVideoItem(label: string, camera: Blob, durationMillis: number | undefined,
  signal: AbortSignal, originalVideoBytes?: number, sourceUri?: string) {
  const name = 'Import-' + Date.now() + '-' + crypto.randomUUID() + '.m4a';
  const entry: AudioEntry = {
    name, label, recordedAt: null, durationMillis, videos: { camera }, originalVideoBytes,
    content: new Blob([], { type: 'audio/mp4' }),
  };
  try {
    await transaction('files', 'readwrite', files => {
      if (sourceUri) requireStoredSource(files, fileNameFromURI(sourceUri));
      return files.add(entry, name);
    }, signal);
  } catch {
    throw new Error('Could not save the video in this browser. Check available storage and try again.');
  }
  return recordingPrefix + name;
}

// A conversion or copy can finish after deletion. Validate the original
// in the transaction that would create the new Library item.
function requireStoredSource(files: IDBObjectStore, name: string, parent?: string) {
  const request = files.get(name);
  request.onsuccess = () => {
    if (!(request.result?.content instanceof Blob) || request.result.parent !== parent) files.transaction.abort();
  };
}
export async function copyMeetingForTranscription(uri: string, plainRevision?: string, ownerUri = uri) {
  const source = await readMeetingEntry(uri);
  const owner = ownerUri === uri ? source : await readMeetingEntry(ownerUri);
  const take = owner.timeline?.takes.find(item => item.id === source.name);
  if (owner.parent || (owner.timeline && owner.timeline.takes[0]?.id !== owner.name)
    || (source !== owner && (source.parent !== owner.name || !take))) {
    throw new Error('This session does not belong to the recording.');
  }
  if (!canUseSavedAudio(source)) throw new Error(unverifiedVideoAudio);
  const name = 'Recording-' + Date.now() + '-' + crypto.randomUUID() + source.name.slice(source.name.lastIndexOf('.'));
  // A copy must outlive the selected take, including on WebKit.
  const content = await snapshotBlob(source.content);
  await transaction('files', 'readwrite', files => {
    const copy: AudioEntry = {
      name, content, recordedAt: source.recordedAt ?? null,
      durationMillis: source.audioDurationMillis ?? take?.durationMs ?? source.durationMillis,
      label: source.label || new Date(Number(source.name.split('-')[1])).toLocaleString(),
    };
    requireStoredSource(files, owner.name);
    if (source !== owner) requireStoredSource(files, source.storageKey ?? source.name, owner.name);
    const added = files.add(copy, name);
    if (plainRevision !== undefined) {
      const revision = name + '.revision.txt';
      files.add({ name: revision, content: plainRevision }, revision);
      for (const suffix of ['.original.txt', '.speakers.json']) {
        const request = files.get((source.storageKey ?? source.name) + suffix);
        request.onsuccess = () => {
          if (!request.result) return;
          const copiedName = name + suffix;
          files.add({ name: copiedName, content: request.result.content }, copiedName);
        };
      }
    }
    return added;
  });
  return recordingPrefix + name;
}
export async function deleteMeeting(uri: string) {
  const name = fileNameFromURI(uri);
  const db = await recorderDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['files', 'settings'], 'readwrite');
    const files = tx.objectStore('files');
    const settings = tx.objectStore('settings');
    function remove(key: string) {
      files.delete(key);
      files.delete(keyRange(key));
      settings.delete('value:transcription.' + key);
      const sessionPrefix = 'value:pro.session.' + key + '.';
      settings.delete(IDBKeyRange.bound(sessionPrefix, sessionPrefix + '\uffff'));
    }
    const request = files.getAll(ownerRange(name));
    request.onsuccess = () => {
      const owner = recordingRows(request.result).find(row => row.name === name);
      if (owner?.parent) { tx.abort(); return; }
      const children = owner?.timeline?.takes.slice(1).map(take => take.id) ?? [];
      if (owner?.pending && !('content' in owner.pending.take)) children.push(owner.pending.take.name);
      for (const id of children) {
        const child = files.get(id);
        child.onsuccess = () => { if (child.result?.parent === name) remove(id); };
      }
      remove(name);
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Could not delete the recording.'));
  });
  try {
    const channel = new BroadcastChannel('recorder-local-deletions');
    channel.postMessage(name);
    channel.close();
  } catch { /* Committed deletion succeeds even when notifications are unavailable. */ }
}
