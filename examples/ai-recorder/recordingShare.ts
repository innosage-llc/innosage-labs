import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { Platform } from 'react-native';

import { audioShareFilename } from './audioShareFilename';

export type AudioShareOutcome = 'dismissed' | 'missing' | 'unavailable' | 'no-space' | 'failed';

const retentionMs = 24 * 60 * 60 * 1000;
const leaseName = '.last-share';
const ownerName = '.source-id';
const shareDirectory = /^(?:[a-f0-9]{64}-)?[a-f0-9]{64}$/;

// Serialize staging, the native chooser and removal. A late chooser return
// must never recreate a deleted snapshot or its lease.
let shareTail = Promise.resolve();
function inShareLane<T>(action: () => Promise<T>): Promise<T> {
  const next = shareTail.then(action);
  shareTail = next.then(() => {}, () => {});
  return next;
}

function sourceId(recording: File) {
  return digestStringAsync(CryptoDigestAlgorithm.SHA256, recording.name);
}

function shareKey(recording: File, filename: string) {
  return digestStringAsync(CryptoDigestAlgorithm.SHA256,
    JSON.stringify([recording.name, recording.size, recording.lastModified, filename]));
}

async function matchingShare(directory: Directory, recording: File) {
  // Recompute the original cache key with the staged name. This identifies an
  // older copy even if its optional owner marker was never written.
  for (const entry of directory.list()) {
    if (!(entry instanceof File) || !/\.m4a$/i.test(entry.name)) continue;
    if (entry.size === recording.size && await shareKey(recording, entry.name) === directory.name.split('-').at(-1)) return entry;
  }
}

export function forgetLocalAudioShares(recording: File, label: string) {
  return inShareLane(() => removeShares(recording, label));
}

async function removeShares(recording: File, label: string) {
  const root = new Directory(Paths.cache, 'recording-shares');
  if (!root.exists) return;
  const owner = await sourceId(recording);
  const current = recording.exists ? await shareKey(recording, audioShareFilename(label)) : undefined;
  for (const entry of root.list()) {
    if (!(entry instanceof Directory) || !shareDirectory.test(entry.name)) continue;
    const source = new File(entry, ownerName);
    if (entry.name.startsWith(owner + '-') || entry.name === current || (recording.exists && await matchingShare(entry, recording)) ||
      (source.exists && await source.text().catch(() => undefined) === owner)) {
      entry.delete();
      recentSharesWithoutMarker.delete(entry.name);
    }
  }
}
const recentSharesWithoutMarker = new Map<string, number>();

function discard(directory: Directory) {
  try {
    if (directory.exists) directory.delete();
  } catch {
    // The directory remains in cache for a later cleanup.
  }
}

function discardExpired(root: Directory, currentKey: string) {
  const cutoff = Date.now() - retentionMs;
  for (const [key, lastUsed] of recentSharesWithoutMarker) {
    if (lastUsed < cutoff) recentSharesWithoutMarker.delete(key);
  }
  try {
    for (const entry of root.list()) {
      if (!(entry instanceof Directory) || entry.name === currentKey || !shareDirectory.test(entry.name)) continue;
      const lastUsed = recentSharesWithoutMarker.get(entry.name)
        ?? (new File(entry, leaseName).lastModified || entry.info().modificationTime);
      if (lastUsed && lastUsed < cutoff) discard(entry);
    }
  } catch {
    // Cache maintenance should not prevent a new handoff.
  }
}

async function retainShare(directory: Directory, key: string) {
  const now = Date.now();
  try {
    await new File(directory, leaseName).write(String(now));
    recentSharesWithoutMarker.delete(key);
  } catch {
    // A complete copy is shareable even if the volume cannot write its timestamp.
    recentSharesWithoutMarker.set(key, now);
  }
}

export function shareRecording(recording: File, label: string, owner: File = recording) {
  return inShareLane(() => stageAndShare(recording, label, owner));
}

async function stageAndShare(recording: File, label: string, libraryFile: File): Promise<AudioShareOutcome> {
  const deleting = () => !libraryFile.exists || new File(libraryFile.uri + '.delete-pending').exists;
  let incomplete: Directory | undefined;
  try {
    if (deleting() || !recording.uri.startsWith('file://') || !recording.name.endsWith('.m4a') || !recording.exists) {
      return 'missing';
    }
    const sourceSize = recording.size;
    if (!sourceSize) return 'missing';
    if (!await isAvailableAsync()) return 'unavailable';

    const filename = audioShareFilename(label);
    // Ownership survives rename, render eviction, a missing marker, and restart.
    const ownerId = await sourceId(libraryFile);
    let key = ownerId + '-' + await shareKey(recording, filename);
    const root = new Directory(Paths.cache, 'recording-shares');
    root.create({ idempotent: true });
    discardExpired(root, key);
    let directory = new Directory(root, key);
    let copy = new File(directory, filename);
    // A saved recording is immutable. Reuse the complete snapshot on retry,
    // even when the remaining free space could not hold a second full copy.
    if (!copy.exists || copy.size !== sourceSize) {
      discard(directory);
      const available = Paths.availableDiskSpace;
      // With a full disk, reuse an intact older snapshot rather than invalidating
      // a recipient's existing URI or requiring another full audio copy.
      if (available > 0 && sourceSize > available) {
        for (const previous of root.list()) {
          if (!(previous instanceof Directory) || !shareDirectory.test(previous.name)) continue;
          const priorCopy = await matchingShare(previous, recording);
          if (!priorCopy) continue;
          key = previous.name;
          directory = previous;
          copy = priorCopy;
          break;
        }
        if (!copy.exists || copy.size !== sourceSize) return 'no-space';
      } else {
        directory.create();
        incomplete = directory;
        const pending = new File(directory, '.copying');
        await recording.copy(pending);
        if (pending.size !== sourceSize) return 'failed';
        // A killed copy leaves no complete, reusable filename.
        await pending.move(copy);
      }
    }

    incomplete = undefined;
    const owner = new File(directory, ownerName);
    try {
      if (!owner.exists) await owner.write(ownerId);
    } catch {
      // The current share key also identifies this copy if metadata could not be written.
    }
    await retainShare(directory, key);
    if (deleting() || !recording.exists) return 'missing';
    try {
      // iOS infers audio from the .m4a URL. A declared type can make Expo
      // append .mp4 on iOS and cause Files to save it as video.
      await shareAsync(copy.uri, Platform.OS === 'android' ? { mimeType: 'audio/mp4' } : undefined);
    } finally {
      // Measure the grace period from settlement, including a long-open chooser.
      // Android recipients may still read from the URI after this point.
      await retainShare(directory, key);
    }
    return 'dismissed';
  } catch {
    return 'failed';
  } finally {
    if (incomplete) discard(incomplete);
  }
}
