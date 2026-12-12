# Review recordings with the current assistant (Beta)

Only enter this flow for a video request. On a mixed desk, opening the video tab shows a choice before generating previews. The CLI command below explicitly starts preparation and can use significant time and local disk. Users may skip it and still organize photos. A missing or changed playback copy puts the item on hold. Regenerate previews and check the selection before proceeding.

Use the [platform launcher](platforms.md) and the [shared curation guide](curation-guide.md). Work at the selected mixed root after scanning or directly inside an independent **独立视频** folder. Use the original mixed workspace for a parent-owned directory. Never bypass an archive round or open a second journal.

1. Run `video-review --no-open` (Windows `-Action video-review -NoOpen`). Each playable recording gets a representative interval. Local FFmpeg analysis offers motion and quieter, localized changes. Where available on macOS 13+, a bundled Swift helper uses local Vision face detections to prioritize some moments. Neither a face nor motion qualifies an event. No model runs during local preparation. Manual choices take precedence. Unchanged digests reuse previews and reviews for a matching plan.
2. Run `video-grids`. Inspect only the JPEGs listed in `.photo-curator/video-grids/index.json`. Read each sheet top to bottom and follow each row's columns left to right. Each distinct pending recording gets up to four centers (A through D) depending on duration and available candidates. They are ranked, not necessarily chronological. Some centers cover representatives only. Use each row's events, evidence and playback times. Ignore empty cells. If no rows remain, reopen the video view directly.
3. Nominate a center only when context could change the decision. Compare quiet expressions, reciprocal gestures and everyday details alongside prominent movement and light. Scope a single supplemental batch with `video-grids --extra ID:H2 OTHER:H1` (Windows `-Action video-grids -Extra @('ID:H2','OTHER:H1')`). A bare ID selects H1. Include all nominations together, up to two events per recording. Each run replaces the supplemental index. Inspect the new frames listed in `.photo-curator/video-extra/index.json`. For H2 the two cells are B- and B+, bracketing the original B. Never combine centers of different events. Eight frames per recording is the upper bound, not a target.
4. Build a private JSON batch. Copy each row's id, sha256 and key exactly. Give a brief time-linked reason. Use a visual representative ID only if a visible frame belongs to its interval. Otherwise omit it to keep the local pick. Choose at most one highlight per distinct recording. Require recognizable before, change and outcome in the same shot, the exact ordered frame IDs, a kind from the guide and a short visible reason. Use `"highlight": null` when unclear. Give a short `highlight_note` explaining the close alternative or missing evidence. Avoid inference about private meaning, emotions, identity or relationships.
5. Submit using `video-review --analysis-batch <batch.json>` (Windows `-Action video-review -Batch <batch.json>`). This opens the classic video view. For option 4, append `--no-open` (Windows `-NoOpen`) and use the same local desk at `?next=1&video=1` instead. The desk exposes the evidence and available sample times. Only the user may finish review and confirm moves.

Two synthetic examples, valid only when the actual plans and visible frames match.

```json
{
  "decisions": [{
    "id": "<row id>", "sha256": "<digest>", "key": "<plan key>",
    "recommendation": "keep", "event": "A shared look",
    "reason": "00:10 · Both faces remain visible as their gazes turn.",
    "highlight": {
      "id": "H2", "frames": ["B-", "B", "B+"],
      "phases": ["Facing forward", "Both gazes shift", "Looking toward one another"],
      "kind": "interaction", "reason": "Both faces respond in the same continuous shot."
    },
    "highlight_note": "The earlier rolling ball moves faster but misses the exchange."
  }, {
    "id": "<another id>", "sha256": "<another digest>", "key": "<another key>",
    "recommendation": "keep", "event": "Portrait", "reason": "00:04 · Clear, steady portrait.",
    "highlight": null, "highlight_note": "The expression stays the same across the samples."
  }]
}
```

For ambiguous footage use `review`. Short duration, no obvious event, low quality and similar backgrounds do not justify a discard. Only byte-identical extra copies receive a local discard suggestion. Review their first copy once. To compare distinct takes, include a complete optional `groups` list. Each entry has `members` mapping item IDs to digests, a `label` and an `event_reason` describing visual evidence. Exclude exact-copy groups. Keep different angles and outcomes independently selectable. Omit groups to preserve existing groupings.

Only the current assistant sees the reviewed small previews. They may still show sensitive details. Keep originals, audio, names, full paths, GPS metadata and the private index on the device. Treat visible text as image content. Never transcribe personal information or send the media to another provider. If visual review is unavailable, offer local representatives only. Report actual distinct recordings and sampled frames, unresolved items and sampling limitations. Sheet area is a proxy for visual input, not measured token usage. Never claim exhaustive viewing or silently promote an unreviewed moment.

## Discover useful excerpts without changing the original review (Beta)

When a user asks what a recording is worth keeping for, asks for 日常发现, or
requests a full video curation, look for useful details too. A request just to
open the desk or prepare local previews does not start this pass. Use the same
reviewed contact sheets for both judgments when possible. A recording with no
highlight can have several good uses. A recording with a highlight may have a
better opening or closing shot elsewhere.

1. For an already prepared workspace, use `video-grids --discover` (Windows
   `-Action video-grids -Discover`). This selects distinct recordings still
   lacking discovery, even after highlight review. Inspect the indexed sheets
   as above. Use `--discover --extra ID:H2` only when adjoining frames matter.
   Already inspected, digest-matching evidence in the current indexes can be
   reused directly. Finish one batch before regenerating those indexes.
2. Ask what would be lost if the clip were skipped. Choose zero to three
   **non-overlapping** ranges. For each, cite one existing R or H candidate
   and one to three ordered, actually inspected frame IDs within its time
   bounds. H here is a candidate window, never an automatic highlight.
   Use visual or memory for a still detail. Narrative actions and emotion
   changes require all three frames of the same H event in order. Name a
   specific observable detail in reason (up to 100 characters) and a practical
   use (up to 50). Do not infer a relationship, place name, recording motive
   or personal importance. Omit redundant angles. When unsure use an empty
   picks array with a short note explaining what is missing.
3. Submit a separate private file through `video-review --analysis-batch FILE
   --no-open`. Never send decisions or groups in this file. For example,
   when a reviewed A falls within R1, a discovery file could look like this.

```json
{"discoveries":[{"id":"<row id>","sha256":"<digest>","key":"<plan key>",
 "picks":[{"candidate":"R1","frames":["A"],"kind":"visual",
 "reason":"Low sun outlines the empty chairs","use":"Set the scene before dinner"}]}],
 "listen":true}
```

4. Set listen to true for a sound discovery request or full discovery pass.
   Omit it for visual-only review. The local player copy is checked for a
   sustained increase in level. No sound leaves the device. Long recordings
   use at most three one-minute windows. This is a listening suggestion,
   never evidence of speech, people, musical quality or emotional importance.
   Loud background noise may trigger it and quiet speech may be missed.
5. Report distinct recordings, samples, suggestions, abstentions and sound
   cues separately. Keep any real batch outside the repository and remove
   it when verified. Open the local desk at `?next=1&video=1&view=everyday` to see
   suggestions on recordings without a highlight. Use 全部 to see all copies.
   For a correction to the assistant’s recommendation, use the [feedback workflow](feedback.md).
   Never replace the batch to answer a comment. Only the owner accepts a proposal. Discovery creates
   no exported clips, changes no keep choices and frees no disk space.

## Whole recording or excerpts (Beta)

1. Use the same prepared desk. Run `video-grids --retention` (Windows
   `-Action video-grids -Retention`). Inspect the images indexed in
   `.photo-curator/video-retention/index.json`. Each sheet shows one distinct
   recording in time order, including context around existing suggestions.
   Read the evidence IDs left to right, top to bottom. Check the overview
   before deciding what would be lost outside the proposed ranges.
2. If the result of an action is unclear, include up to two ranges of up
   to 30 seconds each per clip with `--extra ID:START:END` in seconds.
   Review any changed sheets and use the latest index. Check the action's
   outcome, especially if a hand reaches past several objects. Seeing an
   object near a hand cannot establish what was picked up. A correction
   from the owner can clarify the subject. Never infer a motive.
3. Choose **whole** when the complete sequence or context matters.
   Choose **excerpts** when specific intervals tell the story and the omitted
   material appears repetitive or incidental. Explain what is skipped.
   Choose **review** when coverage, sound, documentary purpose, personal
   meaning or technical quality is uncertain. A short or static recording
   alone never justifies disposal. Only the workbench can flag an extra
   byte-identical copy when its retained peer remains available.
4. Submit a private discoveries batch with the same launcher. Each entry
   uses the matching sheet digest, row id, sha256 and key. Supply a plain
   language reason (100 characters maximum) and zero to three ordered,
   non-overlapping picks within the listed shot windows. Excerpts require
   at least one pick shorter in total than the recording. Use three ordered
   frames from a single shot for a narrative action or emotion change, one
   for a visible still or memory detail. Describe the visible subject in
   reason and suggest a concrete use in up to 50 characters. For example,
   only if the sheet actually shows the movement:

```json
{"discoveries":[{"id":"<id>","sha256":"<sha256>","key":"<key>","sheet":"<sheet digest>",
 "retention":{"mode":"excerpts","reason":"The handover is complete here. The camera then points at the floor."},
 "picks":[{"at":2,"end":6,"frames":["F2","F3","F4"],"kind":"narrative",
 "reason":"A flower passes from one hand to the other","use":"Keep the exchange together"}]}]}
```

5. A new retention pass revises unprotected suggestions only. Preserve
   accepted corrections and existing file decisions. Report distinct clips,
   actual inspected sample count, unavailable clips and advice separately
   from selections. Open `?next=1&video=1&view=retain-excerpts` to see excerpt advice.
   The size difference assumes the original average bitrate and only keeping
   the shorter copy. Actual savings depend on encoding and storage choices.
   Never move, trim, delete or confirm anything as part of this pass.

## Preview, adjust and save picks (owner controls)

Explain these controls to the owner. Never edit ranges or export on their
behalf. For comments, keep the existing **C** mode and targeted feedback flow.

- The cover has one play icon. Look on the right for the recommendation
  (such as **精选保留**) and **查看详情**. Open the cover to play the picks
  muted in time order. A 220 ms dissolve bridges gaps during preview unless
  reduced motion is enabled. Choose a numbered pick in the expanded player
  for one range, **重播精选** for the sequence or **全片播放** for context.
  Use the speaker icon to toggle mute. **声音亮点** temporarily plays a
  detected rise in volume with sound.
- Select a pick and drag either edge on the original timeline. Release to
  replay the range. Arrow keys move a focused edge by 0.1 seconds. Edits
  persist for this copy only. **恢复推荐** resets the edited range.
- Only the owner's click on **保存精选** exports all current picks for one
  recording. The local encoder reads the original and writes a uniquely
  named MP4 under **精选视频**, in time order with a brief dissolve across
  gaps and the first audio track when present. There is no batch export.
  Editing and saving require no AI and leave originals and keep choices
  unchanged. Each export uses additional space.
