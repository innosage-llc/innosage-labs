import { isReviewedAudio } from './browserVoiceAudio.web';

/** Review counts only after playback reaches the verified end. */
export async function playReviewedExcerpt(uri: string, signal: AbortSignal) {
  if (signal.aborted || !isReviewedAudio(uri)) throw new Error('Preview unavailable.');
  const audio = new Audio(uri);
  let cancel: (() => void) | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      cancel = () => reject(new Error('Preview stopped.'));
      signal.addEventListener('abort', cancel, { once: true });
      audio.onended = () => resolve();
      audio.onerror = () => reject(new Error('This browser could not play the excerpt.'));
      timeout = setTimeout(() => reject(new Error('Preview timed out.')), 15000);
      if (signal.aborted) cancel();
      else void audio.play().catch(reject);
    });
  } finally {
    clearTimeout(timeout);
    if (cancel) signal.removeEventListener('abort', cancel);
    audio.onended = null; audio.onerror = null;
    audio.pause(); audio.removeAttribute('src'); audio.load();
  }
}
