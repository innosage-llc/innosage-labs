import { NoTranscribedSpeech } from './transcriptCompletion.ts';
import { ProServiceError } from './ProClient.ts';

export class KnownServiceFailure extends Error {}

/** A status read must release the screen even when the connection stops responding. */
export function readOperationWithDeadline<T>(
  read: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
  timeoutMillis = 30_000,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  let onAbort: () => void;
  const result = new Promise<T>((resolve, reject) => {
    function cancel(reason: unknown) {
      reject(reason);
      controller.abort(reason);
    }

    onAbort = () => cancel(signal.reason);
    if (signal.aborted) {
      onAbort();
      return;
    }

    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      const error = new Error('The transcription status check timed out.');
      error.name = 'TimeoutError';
      cancel(error);
    }, timeoutMillis);
    void Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return read(controller.signal);
    }).then(resolve, reject);
  });
  return result.finally(() => {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  });
}

export function statusRecoveryMessage(error: unknown): string {
  if (error instanceof KnownServiceFailure || error instanceof ProServiceError || error instanceof NoTranscribedSpeech) return error.message;
  return 'Could not check this operation. Its status is still unknown. Check your connection and try this same operation again.';
}

function recoveryDelay(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const onAbort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Read the saved operation across an existing Router maintenance cycle. Never dispatch. */
export async function retrySavedHandoff<T extends { handoffUnconfirmed?: boolean }>(
  read: (signal: AbortSignal) => Promise<T>, signal: AbortSignal,
  pause: (ms: number, signal: AbortSignal) => Promise<void> = recoveryDelay,
): Promise<T> {
  for (const delay of [0, 4_000, 7_000]) {
    if (delay) await pause(delay, signal);
    signal.throwIfAborted();
    try {
      const observation = await readOperationWithDeadline(read, signal, 4_000);
      if (!observation.handoffUnconfirmed || delay === 7_000) return observation;
    } catch (error) {
      signal.throwIfAborted();
      if (delay === 7_000 || error instanceof ProServiceError || error instanceof KnownServiceFailure) throw error;
    }
  }
  throw new Error('Could not check the saved transcription.');
}
