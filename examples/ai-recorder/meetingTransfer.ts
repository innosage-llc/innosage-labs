import { requireNativeModule, requireOptionalNativeModule } from 'expo';
import { Directory, File, Paths } from 'expo-file-system';
import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from 'expo-crypto';
import { Platform } from 'react-native';
import { interviewAudioFilename } from './ui/interviewLibraryModel';
import { PartialSaveError, type Source, type Asset } from './meetingPackage';

type Bridge = {
  meetingFrame(uri: string, millis: number): Promise<string>;
  copyInstructions(text: string): Promise<void>;
  sendFiles(uris: string[], save: boolean, folder: string | null): Promise<string | null | void>;
};
function bridge() { return requireNativeModule<Bridge>('RecorderMediaProbe'); }
export async function openMedia(source: Source) {
  const assets: Asset[] = [];
  const clip = source.clip;
  const recording = clip ? new File(Paths.document, 'recorder-interview-audio', interviewAudioFilename(clip.id))
    : new File(source.uri!);
  if (clip) {
    const uri = await requireOptionalNativeModule<{ savedVideoUri(id: string): Promise<string | null> }>('RecorderInterview')?.savedVideoUri(clip.id);
    if (!uri) throw Error();
    const video = new File(uri);
    if (video.name !== clip.id || !video.exists || !video.size) throw Error();
    assets.push({ kind: 'camera', name: 'camera.mp4', bytes: video.size, uri,
      label: clip.hasAudio === false ? 'Camera · silent' : clip.hasAudio ? 'Camera · includes audio' : 'Camera · may include audio' });
  }
  if (recording.exists && recording.size) assets.push({ kind: 'audio', name: 'audio.m4a',
    label: clip ? 'Extracted audio' : 'Audio', uri: recording.uri, bytes: recording.size });
  if (!assets.length) throw Error();
  return { owner: recording.name, recording, assets };
}
export function watchMeeting(_source: Source, _invalidate: () => void) { return () => {}; }
export function copyGuide(text: string) { return bridge().copyInstructions(text); }
export function frame(asset: Asset, seconds: number) { return bridge().meetingFrame(asset.uri!, Math.round(seconds * 1000)); }

function cache() { return new Directory(Paths.cache, 'meeting-shares'); }
const key = (name: string) => digestStringAsync(CryptoDigestAlgorithm.SHA256, name);
export async function clearMeetingShares(owner?: string) {
  const root = cache();
  if (!root.exists) return;
  if (owner !== undefined) {
    // Explicit recording deletion must surface any cleanup failure.
    const prefix = await key(owner) + '-';
    for (const dir of root.list()) {
      if (dir instanceof Directory && dir.name.startsWith(prefix)) dir.delete();
    }
    return;
  }
  // Age-based cleanup is opportunistic. Retry inaccessible entries on the next sweep.
  const cutoff = Date.now() - 86400000;
  let entries;
  try { entries = root.list(); } catch { return; }
  for (const dir of entries) {
    if (!(dir instanceof Directory)) continue;
    try {
      const modified = dir.info().modificationTime;
      if (modified != null && modified < cutoff) dir.delete();
    } catch { continue; }
  }
}

export async function deliver(owner: string, assets: Asset[], save: boolean, _web?: Source['web']) {
  let folder: string | null = null;
  if (save && Platform.OS === 'android') folder = (await Directory.pickDirectoryAsync()).uri;
  await clearMeetingShares();
  const dir = new Directory(cache(), await key(owner) + '-' + randomUUID());
  dir.create({ intermediates: true });
  try {
    const uris: string[] = [];
    for (const a of assets) {
      const target = new File(dir, a.name);
      if (a.uri) await new File(a.uri).copy(target);
      else if (a.jpeg) await target.write(a.jpeg, { encoding: 'base64' });
      else await target.write(a.text!);
      if (!target.exists || !target.size || target.size !== a.bytes) throw Error();
      uris.push(target.uri);
    }
    const incomplete = await bridge().sendFiles(uris, save, folder);
    if (incomplete) throw new PartialSaveError(incomplete);
    if (save && Platform.OS === 'android') {
      // The provider already committed all files. Cache cleanup cannot undo that result.
      try { dir.delete(); } catch { /* The launch sweep will retry. */ }
    }
  } catch (error) {
    try { if (dir.exists) dir.delete(); } catch { /* Preserve the provider error. Sweep again on launch. */ }
    throw error;
  }
}
