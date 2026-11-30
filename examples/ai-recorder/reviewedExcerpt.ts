import { createAudioPlayer } from 'expo-audio';
import { getCaptureSession } from './captureOwner';

/** Resolves only when the bounded local audio has actually finished playing. */
export async function playReviewedExcerpt(audio: string, signal: AbortSignal) {
  if (signal.aborted || getCaptureSession().getSnapshot().phase !== 'idle') throw new Error('Preview unavailable.');
  const player = createAudioPlayer(audio, { updateInterval: 100 });
  let stop: (() => void) | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let removeListener: (() => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      stop = () => reject(new Error('Preview stopped.'));
      signal.addEventListener('abort', stop);
      const sub = player.addListener('playbackStatusUpdate', status => {
        if (status.error) reject(new Error('Preview failed.'));
        else if (status.didJustFinish) resolve();
      });
      removeListener = () => sub.remove();
      timeout = setTimeout(() => reject(new Error('Preview timed out.')), 15000);
      if (signal.aborted) stop();
      else player.play();
    });
  } finally {
    clearTimeout(timeout);
    if (stop) signal.removeEventListener('abort', stop);
    removeListener?.();
    try { player.pause(); } finally { player.release(); }
  }
}
