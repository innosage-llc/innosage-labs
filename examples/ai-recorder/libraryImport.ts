import { AudioStorageError, extractSubtitleAudio, type AudioStage, type SubtitleMedia } from './subtitleVideo.ts';
import { subtitleMediaMessage } from './subtitleMediaErrors.ts';
import type { CapturePhase } from './ui/navigation';

export type ExtractedAudio = Awaited<ReturnType<typeof extractSubtitleAudio>>;
export type ImportSelection = {
  name: string;
  media: SubtitleMedia;
  // Native pickers may render a sample-accurate edit into this same private
  // stage. An undefined result keeps packet copy; a failed render never falls back.
  withAudioStage<T>(use: (stage: AudioStage, render?: (signal: AbortSignal) => Promise<ExtractedAudio | undefined>)
    => Promise<T>, signal: AbortSignal): Promise<T>;
  // Decode a bounded sample independently of the user's player. If supplied,
  // inspect the remuxed M4A and preserve its movie timing when committing.
  probe(video: ExtractedAudio | undefined, signal: AbortSignal): Promise<{ decoded: boolean; durationMillis?: number }>;
  commit(id: string, video: ExtractedAudio | undefined, durationMillis: number | undefined, signal: AbortSignal): Promise<void>;
  dispose?(): void;
};

export const importSaved = 'Audio imported to this device.';
const errors = {
  unsupported: 'Choose a non-empty M4A, MP4 or MOV file.',
  unavailable: 'Could not read this media file. Choose a supported file and try again.',
  malformed: 'Choose a playable audio-only M4A file.',
  videoTrack: 'Choose an audio-only M4A file. This file contains video or has no audio track.',
  saveFailed: 'Could not import the audio. Check available storage and try again.',
  invalidVideo: 'Choose a playable MP4 video.',
  videoSaveFailed: 'Could not import the video. Check available storage and try again.',
};
export type ImportResult =
  | { kind: 'saved'; id: string; message: string }
  | { kind: 'videoSaved'; id: string; message: '' }
  | { kind: 'cancelled'; message: '' }
  | { kind: keyof typeof errors | 'videoError'; message: string };

export type LibraryPickerAction = { disabled: boolean; onPress: () => void; progressLabel?: string };

export function libraryImportAction(phase: CapturePhase, blocked: boolean, start: () => void, cancel: () => void) {
  const importing = phase === 'importing';
  // The active import locks the surrounding detail. That lock must not disable cancellation.
  const disabled = !importing && (blocked || phase !== 'idle');
  return {
    label: importing ? 'Cancel import' : 'Import audio',
    importing, disabled, onPress: () => { if (!disabled) (importing ? cancel : start)(); },
  };
}
export type LibraryImportAction = ReturnType<typeof libraryImportAction>;

async function checkM4a(media: SubtitleMedia, signal: AbortSignal) {
  const header = await media.read(0, Math.min(media.size, 12));
  if (String.fromCharCode(...header.slice(4, 8)) !== 'ftyp') return 'malformed';
  const { Input, CustomSource, MP4, EncodedPacketSink } = await import('mediabunny');
  const source = new CustomSource({
    getSize: () => media.size,
    read: (start, end) => { signal.throwIfAborted(); return media.read(start, end); },
  });
  const input = new Input({ formats: [MP4], source });
  try {
    const audio = await input.getPrimaryAudioTrack();
    if ((await input.getVideoTracks()).length) return 'videoTrack';
    if (!audio || !(await new EncodedPacketSink(audio).getFirstPacket())) return 'malformed';
  } catch {
    signal.throwIfAborted();
    return 'malformed';
  } finally { input.dispose(); }
}

type ImportOptions<Selection extends ImportSelection> = {
  attempt: { current: AbortController | null };
  pick(signal: AbortSignal): Promise<Selection | undefined>;
  saveVideo?(selection: Selection): Promise<{ id: string } | null>;
  uuid(): string;
  setBusy(busy: boolean): void;
};

// Claim before opening the picker, including before React can render again.
// The adapter's commit is the point of no return. A late cancel cannot undo it.
export async function importLibraryMedia<Selection extends ImportSelection>({
  attempt, pick, saveVideo, uuid, setBusy,
}: ImportOptions<Selection>): Promise<ImportResult | undefined> {
  if (attempt.current) return;
  const controller = new AbortController();
  const { signal } = controller;
  attempt.current = controller;
  let selection: Selection | undefined;
  let saveError: 'saveFailed' | 'videoSaveFailed' | undefined;
  const cancelled = { kind: 'cancelled', message: '' } as const;
  try {
    setBusy(true);
    selection = await pick(signal);
    if (!selection || signal.aborted) return cancelled;
    const { name, media } = selection;
    const extension = /\.(m4a|mp4|mov)$/i.exec(name)?.[1].toLowerCase();
    if (!media.size || !extension || (saveVideo && extension === 'mov')) {
      return { kind: 'unsupported', message: saveVideo ? 'Choose a non-empty M4A or MP4 file.' : errors.unsupported };
    }
    if (saveVideo && extension === 'mp4') {
      signal.throwIfAborted();
      saveError = 'videoSaveFailed';
      const video = await saveVideo(selection);
      return video ? { kind: 'videoSaved', id: video.id, message: '' }
        : { kind: 'invalidVideo', message: errors.invalidVideo };
    }
    const selected = selection;
    const save = async (video?: ExtractedAudio): Promise<ImportResult> => {
      signal.throwIfAborted();
      const evidence = await selected.probe(video, signal);
      signal.throwIfAborted();
      if (!evidence.decoded) return { kind: 'malformed', message: errors.malformed };
      const id = 'Import-' + Date.now() + '-' + uuid() + '.m4a';
      saveError = 'saveFailed';
      await selected.commit(id, video, evidence.durationMillis, signal);
      return { kind: 'saved', id, message: importSaved };
    };
    if (extension === 'm4a') {
      const issue = await checkM4a(media, signal);
      signal.throwIfAborted();
      if (issue) return { kind: issue, message: errors[issue] };
      return await save();
    }
    saveError = 'saveFailed';
    return await selected.withAudioStage<ImportResult>(async (stage, render) => {
      let video: ExtractedAudio;
      try { video = await render?.(signal) ?? await extractSubtitleAudio(media, stage, signal); }
      catch (error) {
        if (error instanceof AudioStorageError) throw error;
        return signal.aborted ? cancelled : { kind: 'videoError', message: subtitleMediaMessage(error) };
      }
      return save(video);
    }, signal);
  } catch {
    if (signal.aborted) return cancelled;
    const kind = saveError ?? 'unavailable';
    return { kind, message: errors[kind] };
  } finally {
    try { selection?.dispose?.(); } catch { /* A picker cache error cannot change the commit outcome. */ }
    attempt.current = null;
    setBusy(false);
  }
}
