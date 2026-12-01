import type { VoiceWindow } from './deviceMatchPlan';

// Both native scorers receive these release thresholds from the same call site.
export const matchPolicy = { minimumCosine: 0.75, minimumLead: 0.05 } as const;

export function formatSimilarity(score: number) {
  const rounded = score.toFixed(3);
  return score < matchPolicy.minimumCosine && Number(rounded) === matchPolicy.minimumCosine
    ? '<' + rounded : '≈' + rounded;
}

/** An outcome is a selected local profile ID or a native scorer verdict. */
type Excerpt = { window: VoiceWindow; outcome: string; scores?: [string, number][] };
export type SpeakerMatch = {
  kind: 'suggested' | 'possible' | 'unknown' | 'needs_review';
  profileId?: string;
  excerpts: readonly Excerpt[];
};

export function summarizeMatch(windows: readonly VoiceWindow[], outcomes: readonly string[],
  selected: readonly string[]): Record<string, SpeakerMatch> {
  if (windows.length !== outcomes.length) throw new Error('Incomplete excerpt results.');
  const groups = new Map<string, Excerpt[]>();
  const profiles = new Set(selected);
  for (const [i, window] of windows.entries()) {
    let outcome = outcomes[i];
    let scores: Excerpt['scores'];
    if (outcome.startsWith('{')) {
      const decoded = JSON.parse(outcome);
      if (decoded.outcome !== 'unknown' || !decoded.scores || typeof decoded.scores !== 'object') throw new Error('Invalid match scores.');
      scores = Object.entries(decoded.scores).map(([id, score]): [string, number] => {
        if (!profiles.has(id) || typeof score !== 'number' || !Number.isFinite(score) || Math.abs(score) > 1) throw new Error('Invalid match score.');
        return [id, score];
      }).sort((a, b) => b[1] - a[1]);
      outcome = decoded.outcome;
    }
    if (!profiles.has(outcome) && !['unknown', 'insufficient', 'needs_review'].includes(outcome)) {
      throw new Error('Unexpected excerpt result.');
    }
    const excerpts = groups.get(window.speaker) ?? [];
    excerpts.push({ window, outcome, ...(scores ? { scores } : {}) });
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
