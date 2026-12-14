export type LocalAudioCopy = 'reserved' | 'unconfirmed';

/** Web-only presentation. Unknown status never grants permission to replace
 * audio, abandon a job, or contact a provider. A copy is entirely local. */
export function localAudioRecoveryPolicy(input: {
  unverified: boolean; loading: boolean; bound: boolean; openAI: boolean;
  earlierService: boolean; statusUnknown: boolean; terminal: boolean;
  complete: boolean; unsavedResult: boolean; state?: string;
}): { blocked: boolean; copy?: LocalAudioCopy } {
  const settled = input.terminal || input.complete;
  const blocked = input.loading || input.statusUnknown || input.unsavedResult ||
    (!settled && (input.bound || input.earlierService));
  if (!input.unverified || input.loading || input.unsavedResult || settled) return { blocked };
  // OpenAI does not expose per-request status. An earlier saved binding is
  // still unsafe to replay; the offline copy does not say it failed.
  if (input.earlierService || (input.bound && input.openAI)) return { blocked: true, copy: 'unconfirmed' };
  if (input.bound && !input.statusUnknown && input.state === 'RESERVED') return { blocked: true, copy: 'reserved' };
  return { blocked };
}

export function confirmRecoveryCopyUpload(copied: boolean, operationId: string | undefined, operationEnded: boolean, openAI: boolean) {
  return copied && (!operationId || operationEnded || openAI);
}
