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
