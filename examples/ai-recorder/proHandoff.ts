/** No storage or network. Older Router versions do not report a mapping. */
export type ProPhase = 'reserved' | 'uploading' | 'staged' | 'unconfirmed' | 'protected' |
  'accepted' | 'processing' | 'ready' | 'failed' | 'cancelled' | 'refused' | 'cleanup' | 'removed' | 'unavailable';

export const proPhaseCopy: Record<ProPhase, { title: string; detail: string }> = {
  reserved: { title: 'Upload not confirmed', detail: 'A reservation exists. Check this recording again before sending any other copy.' },
  uploading: { title: 'Receiving audio', detail: 'The service is receiving the recording. Keep the original on this device.' },
  staged: { title: 'Audio received', detail: 'The service has your audio. Acceptance for transcription is still unconfirmed. Don’t resend it.' },
  unconfirmed: { title: 'Processing unconfirmed', detail: 'The service received the upload. Processing may have started. Check this recording again without resending it.' },
  protected: { title: 'Upload on hold', detail: 'The service is preserving this upload for review. Keep your recording and don’t send another copy.' },
  accepted: { title: 'Accepted for transcription', detail: 'The transcription service accepted the recording. Check back here for the result.' },
  processing: { title: 'Transcribing', detail: 'The service is processing the recording. Check back here for the result.' },
  cleanup: { title: 'Service cleanup pending', detail: 'Processing finished. The service copy can’t be downloaded during cleanup. Keep your local recording and any saved transcript.' },
  removed: { title: 'Service copy removed', detail: 'The service no longer has a downloadable transcript. Keep your local recording and any saved transcript.' },
  unavailable: { title: 'Transcript unavailable', detail: 'Processing finished, but the service can’t verify this result. Keep the original and don’t send it again.' },
  ready: { title: 'Transcript ready', detail: 'Save the transcript on this device. After saving, the app requests removal of the service copy.' },
  failed: { title: 'Transcription failed', detail: 'The service reported a failure. Your recording stays on this device.' },
  cancelled: { title: 'Transcription cancelled', detail: 'The service confirmed cancellation. Your recording stays on this device.' },
  refused: { title: 'Request declined', detail: 'The service declined this request before the app sent audio. Check the selected plan and settings.' },
};

export function classifyProStatus(value: unknown, sourceBytes: number): ProPhase | undefined {
  if (!value || typeof value !== 'object' || !Number.isSafeInteger(sourceBytes) || sourceBytes <= 0) return;
  const { state, handoff, stagedBytes, receivedBytes, failureCode } = value as Record<string, unknown>;
  const availability = (value as Record<string, unknown>).transcriptAvailability;
  if (availability !== undefined) {
    if (availability === 'removed' && state === 'CLEANED') return 'removed';
    if (availability === 'removed' && state === 'CANCELLED' && handoff === 'failed') return 'cancelled';
    if (state !== 'COMPLETED') return;
    if (availability === 'cleanup_pending') return 'cleanup';
    if (availability === 'unavailable') return handoff === 'protected' ? 'protected' : 'unavailable';
    if (availability !== 'available' || handoff !== 'accepted') return;
  }
  if (failureCode != null && typeof failureCode !== 'string') return;
  if (failureCode === 'edge_submit_uncertain' && state !== 'QUEUED') return;
  if (state === 'FAILED' || state === 'CANCELLED') {
    // Processing may have failed while the service still owns data. Keep the
    // original binding until the service confirms its final disposition.
    if (handoff === 'protected') return 'protected';
    if (handoff !== undefined && handoff !== 'failed') return;
    return state === 'FAILED' ? 'failed' : 'cancelled';
  }
  if (state === 'RESERVED' || state === 'UPLOADING') {
    if (handoff !== undefined || failureCode || stagedBytes != null) return;
    return state === 'RESERVED' ? 'reserved' : 'uploading';
  }
  if (stagedBytes !== sourceBytes || (receivedBytes !== undefined && receivedBytes !== sourceBytes)) return;
  if (handoff === 'protected' && ['QUEUED', 'STAGED', 'PROCESSING', 'COMPLETED'].includes(String(state)))
    return 'protected';
  if (state === 'QUEUED' || state === 'STAGED') {
    if (state === 'QUEUED' && (handoff === 'unconfirmed' ||
        (handoff === undefined && failureCode === 'edge_submit_uncertain'))) return 'unconfirmed';
    if (failureCode) return;
    if (state === 'QUEUED' && handoff === 'accepted') return 'accepted';
    if (handoff === undefined || handoff === 'staged') return 'staged';
    return;
  }
  if (failureCode || (handoff !== undefined && handoff !== 'accepted')) return;
  if (state === 'PROCESSING') return 'processing';
  if (state === 'COMPLETED') return 'ready';
}

export function canPollFresh(phase: ProPhase | undefined) {
  return phase === 'uploading' || phase === 'staged' || phase === 'accepted' || phase === 'processing';
}

const running = new Set<string>();

/** Serialize across native screen remounts, including slow credential storage. */
export async function withProAction(key: string, task: () => Promise<void>): Promise<boolean> {
  if (running.has(key)) return false;
  running.add(key);
  try {
    await task();
    return true;
  } finally {
    running.delete(key);
  }
}
