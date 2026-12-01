import test from 'node:test';
import assert from 'node:assert/strict';
import { services } from './ServiceConfig.ts';
import { localMatchPlan, parseLocalMatchPlan } from './deviceMatchPlan.ts';
import { readableSpeakerTranscript } from './speakerTranscript.ts';
import { deviceReaderAccess, deviceSpeakerMeeting } from './deviceSpeakerMeeting.ts';

test('manual assignments target the same source speaker on every turn and preserve timestamps', () => {
  const original = '[00:00.000 - 00:09.000] First turn. Second turn. Last turn.';
  const source = '[00:00.000] Speaker 1: First turn.\n[00:03.000] Speaker 2: Second turn.\n[00:06.000] Speaker 1: Last turn.';
  const meeting = deviceSpeakerMeeting(original, source);
  assert.deepEqual(meeting.turns.map(row => [row.timestamp, row.speakerId]), [
    ['00:00.000', 'SPEAKER_01'], ['00:03.000', 'SPEAKER_02'], ['00:06.000', 'SPEAKER_01'],
  ]);
  assert.equal(deviceSpeakerMeeting(original, 'Speaker 1: a manually edited line'), undefined);
  const unknown = deviceSpeakerMeeting(original, '[00:00.000] Speaker 1: Hello.\n[00:03.000] Unknown speaker: Goodbye.');
  assert.equal(unknown.turns[1].speakerId, undefined);
});


test('matching picks measured intervals per speaker and preserves numbered transcripts without them', () => {
  const hash = 'a'.repeat(64);
  const source = {
    schema_version: 'draft-speaker-attribution/v1', status: 'completed', duration_ms: 15_000,
    segments: [{ start_ms: 0, end_ms: 3000 }, { start_ms: 3000, end_ms: 6000 },
      { start_ms: 6500, end_ms: 9600 }, { start_ms: 10_000, end_ms: 14_000 }],
    annotations: ['SPEAKER_01', 'SPEAKER_01', 'SPEAKER_02', 'SPEAKER_01'].map((speaker, index) =>
      ({ index, speaker, reason: 'unique_full_coverage' })),
  };
  const plan = localMatchPlan(source, hash);
  assert.deepEqual(plan, { audioSha256: hash, windows: [
    { speaker: 'SPEAKER_01', startMs: 0, endMs: 5000 }, { speaker: 'SPEAKER_02', startMs: 6500, endMs: 9600 },
    { speaker: 'SPEAKER_01', startMs: 10_000, endMs: 14_000 },
  ] });
  assert.deepEqual(parseLocalMatchPlan(JSON.parse(JSON.stringify(plan))), plan);
  assert.equal(localMatchPlan(source, ''), undefined);
  assert.equal(localMatchPlan({ ...source, segments: source.segments.map(({ start_ms }) => ({ start_ms })) }, hash), undefined);
  const overlap = structuredClone(source);
  overlap.segments[1].start_ms--;
  assert.deepEqual(localMatchPlan(overlap, hash), plan);
  const unordered = structuredClone(source);
  [unordered.segments[1], unordered.segments[2]] = [unordered.segments[2], unordered.segments[1]];
  [unordered.annotations[1].speaker, unordered.annotations[2].speaker] =
    [unordered.annotations[2].speaker, unordered.annotations[1].speaker];
  assert.deepEqual(localMatchPlan(unordered, hash), plan);
  assert.equal(localMatchPlan({ ...source, annotations: source.annotations.map(row => ({ ...row, reason: 'overlap' })) }, hash), undefined);
});


test('short pauses inside a numbered word timeline permit a sample, while overlap and intervening speakers split it', () => {
  const words = Array.from({ length: 5 }, (_, i) => ({ start_ms: 600 * i, end_ms: 600 * i + 500 }));
  function plan(interruption) {
    const intervals = words.map(word => ({ ...word, speaker: 'SPEAKER_01' }));
    if (interruption) intervals.splice(2, 0, interruption);
    return localMatchPlan({ schema_version: 'draft-speaker-attribution/v1', status: 'completed', duration_ms: 3000,
      segments: intervals, annotations: intervals.map(({ speaker }, index) => ({
        index, speaker, reason: speaker === 'SPEAKER_UNKNOWN' ? 'ambiguous_or_uncovered' : 'unique_full_coverage',
      })),
    }, 'a'.repeat(64));
  }
  assert.deepEqual(plan().windows, [{ speaker: 'SPEAKER_01', startMs: 0, endMs: 2900 }]);
  assert.equal(plan({ start_ms: 1110, end_ms: 1170, speaker: 'SPEAKER_UNKNOWN' }), undefined);
  assert.equal(plan({ start_ms: 1110, end_ms: 1170, speaker: 'SPEAKER_02' }), undefined);
  assert.equal(plan({ start_ms: 1080, end_ms: 1220, speaker: 'SPEAKER_02' }), undefined);
});

test('overlapping same-speaker fragments supply a second meeting with a verified sample', () => {
  const hash = 'b'.repeat(64);
  const source = {
    schema_version: 'draft-speaker-attribution/v1', status: 'completed', duration_ms: 4000,
    segments: [{ start_ms: 100, end_ms: 1500 }, { start_ms: 1400, end_ms: 2600 }],
    annotations: [0, 1].map(index => ({ index, speaker: 'SPEAKER_01', reason: 'unique_full_coverage' })),
  };
  assert.deepEqual(localMatchPlan(source, hash)?.windows, [{ speaker: 'SPEAKER_01', startMs: 100, endMs: 2600 }]);
  for (const speaker of ['SPEAKER_02', 'SPEAKER_UNKNOWN']) {
    for (const endMs of [1800, 2000]) {
      const conflict = structuredClone(source);
      conflict.segments.push({ start_ms: 1800, end_ms: endMs });
      conflict.annotations.push({ index: 2, speaker, reason: speaker === 'SPEAKER_UNKNOWN' ? 'ambiguous_or_uncovered' : 'unique_full_coverage' });
      assert.equal(localMatchPlan(conflict, hash), undefined);
    }
  }
});

for (const environment of ['staging', 'production']) test(environment + ' reader verifies service origin and account scope', () => {
  const scope = '1'.repeat(64);
  const origin = services[environment].workerURL;
  const operation = { id: 'test-job', lane: 'pro', workerURL: origin, accountScope: scope, identifySpeakers: true };
  const numbered = '[67:58.100] Speaker 1: First.\r\n\r\n[68:01.250] Speaker 2: Second.\r\n';
  // Even a convincing manually entered original or revision cannot establish speaker identity.
  const original = '[67:58.100 - 68:04.000] First. Second.';
  const result = { status: 'completed', requested: true, transcript: numbered };
  const access = (op, owner, speakers = result) => deviceReaderAccess(op, environment, owner, false, original, speakers, 'production');
  for (const op of [undefined, { ...operation, lane: 'free' }]) {
    assert.match(access(op, scope).message, /no verified (Staging|Production) Pro origin/);
    assert.equal(access(op, scope).scope, undefined);
  }
  const other = services[environment === 'staging' ? 'production' : 'staging'];
  assert.equal(access({ ...operation, workerURL: other.workerURL }, scope).message,
    `This meeting belongs to ${other.label}. Select that service and its original Pro account in Settings, then reopen this transcript.`);
  assert.match(deviceReaderAccess(operation, undefined, null, false, original, result, 'production').message, /Select that service/);
  if (environment === 'production') assert.match(deviceReaderAccess(operation, 'staging', scope, false, original, result, 'staging').message, /does not support/);
  for (const owner of [null, '2'.repeat(64)]) assert.match(access(operation, owner).message, /restore the (Staging|Production) Pro account/);
  assert.match(access(operation, undefined).message, /Checking/);
  assert.match(access({ ...operation, identifySpeakers: false }, scope).message, /no completed speaker identification/);
  assert.match(access(operation, scope, { ...result, requested: false }).message, /no completed speaker identification/);
  assert.match(access(operation, scope, { ...result, transcript: 'Speaker 1: edited' }).message, /no usable numbered labels/);
  const fromUnsupportedSelection = deviceReaderAccess(operation, undefined, null, false, original, result, 'staging');
  assert.match(fromUnsupportedSelection.message, environment === 'staging' ? /Select that service/ : /does not support/);
  const eligible = access(operation, scope);
  assert.equal(eligible.scope, scope);
  assert.deepEqual(eligible.meeting.turns.map(t => [t.timestamp, t.speakerId]), [
    ['67:58.100', 'SPEAKER_01'], ['68:01.250', 'SPEAKER_02'],
  ]);
  assert.equal(result.localMatch, undefined);
  assert.equal(eligible.meeting.readable, readableSpeakerTranscript(original, numbered));
});

test('quoted speaker labels and timestamps inside a turn cannot create assignment targets', () => {
  const original = '[00:00.000 - 00:05.000] First.\n[00:03.000] Speaker 2: Second.';
  const attributed = '[00:00.000] Speaker 1: First. [00:03.000] Speaker 2: Second.';
  const { turns } = deviceSpeakerMeeting(original, attributed);
  assert.deepEqual(turns, [{ timestamp: '00:00.000', text: 'First.\n[00:03.000] Speaker 2: Second.', speakerId: 'SPEAKER_01' }]);
});

test('matches retain verified excerpt bounds and separate weak evidence from conflicting names', async () => {
  const { summarizeMatch } = await import('./deviceMatchEvidence.ts');
  const spans = [0, 5000].map(startMs => ({ speaker: 'SPEAKER_02', startMs, endMs: startMs + 5000 }));
  for (const [scores, kind, profileId] of [
    [['B', 'unknown'], 'possible', 'B'], [['insufficient', 'B'], 'possible', 'B'],
    [['A', 'B'], 'needs_review'], [['needs_review', 'B'], 'needs_review'],
    [['unknown', 'insufficient'], 'unknown'], [['B', 'B'], 'suggested', 'B'],
  ]) {
    const result = summarizeMatch(spans, scores, ['A', 'B']).SPEAKER_02;
    assert.equal(result.kind, kind);
    assert.equal(result.profileId, profileId);
    assert.deepEqual(result.excerpts, spans.map((window, i) => ({ window, outcome: scores[i] })));
  }
  const multiple = summarizeMatch([spans[0], { ...spans[1], speaker: 'SPEAKER_01' }], ['A', 'B'], ['A','B']);
  assert.equal(multiple.SPEAKER_02.profileId, 'A');
  assert.equal(multiple.SPEAKER_01.profileId, 'B');
  assert.throws(() => summarizeMatch(spans, ['A'], ['A']));
  assert.throws(() => summarizeMatch(spans, ['A', 'B'], ['A']));
});

test('below-threshold scores rank only selected profiles without suggesting a name', async () => {
  const { summarizeMatch, formatSimilarity } = await import('./deviceMatchEvidence.ts');
  assert.equal(formatSimilarity(0.7499), '<0.750');
  assert.equal(formatSimilarity(0.748), '≈0.748');
  const windows = [{ speaker: 'SPEAKER_01', startMs: 0, endMs: 5000 }];
  const verdict = scores => JSON.stringify({ outcome: 'unknown', scores });
  const result = summarizeMatch(windows, [verdict({ A: 0.3, B: 0.71 })], ['A','B']).SPEAKER_01;
  assert.equal(result.kind, 'unknown');
  assert.deepEqual(result.excerpts[0].scores, [['B', 0.71], ['A', 0.3]]);
  assert.throws(() => summarizeMatch(windows, [verdict({ C: 0.6 })], ['A']));
});
