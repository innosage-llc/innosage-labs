import type { VoiceWindow } from './deviceMatchPlan';

/** An outcome is a selected local profile ID or a native scorer verdict. */
export type SpeakerMatch = {
  kind: 'suggested' | 'possible' | 'unknown' | 'needs_review';
  profileId?: string;
  excerpts: readonly { window: VoiceWindow; outcome: string }[];
};

export function summarizeMatch(windows: readonly VoiceWindow[], outcomes: readonly string[],
  selected: readonly string[]): Record<string, SpeakerMatch> {
  if (windows.length !== outcomes.length) throw new Error('Incomplete excerpt results.');
  const groups = new Map<string, { window: VoiceWindow; outcome: string }[]>();
  const profiles = new Set(selected);
  for (const [i, window] of windows.entries()) {
    const outcome = outcomes[i];
    if (!profiles.has(outcome) && !['unknown', 'insufficient', 'needs_review'].includes(outcome)) {
      throw new Error('Unexpected excerpt result.');
    }
    const excerpts = groups.get(window.speaker) ?? [];
    excerpts.push({ window, outcome });
    groups.set(window.speaker, excerpts);
  }
  const results: Record<string, SpeakerMatch> = {};
  for (const [speaker, excerpts] of groups) {
    const hits = new Set(excerpts.map(e => e.outcome).filter(id => profiles.has(id)));
    if (hits.size > 1 || excerpts.some(e => e.outcome === 'needs_review')) {
      results[speaker] = { kind: 'needs_review', excerpts };
    } else if (hits.size === 1) {
      const [profileId] = hits;
      const unanimous = excerpts.every(e => e.outcome === profileId);
      results[speaker] = { kind: unanimous ? 'suggested' : 'possible', profileId, excerpts };
    } else {
      results[speaker] = { kind: 'unknown', excerpts };
    }
  }
  return results;
}
