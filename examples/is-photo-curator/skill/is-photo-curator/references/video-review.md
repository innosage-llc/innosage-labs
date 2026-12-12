# Review recordings with the current assistant (Beta)

Only enter this flow for a video request. On a mixed desk, opening the video tab shows a choice before generating previews. The CLI command below explicitly starts preparation and can use significant time and local disk. Users may skip it and still organize photos. A missing or changed playback copy puts the item on hold. Regenerate previews and check the selection before proceeding.

Use the [platform launcher](platforms.md) and the [shared curation guide](curation-guide.md). Work at the selected mixed root after scanning or directly inside an independent **独立视频** folder. Use the original mixed workspace for a parent-owned directory. Never bypass an archive round or open a second journal.

1. Run `video-review --no-open` (Windows `-Action video-review -NoOpen`). Each playable recording gets a representative interval. Local FFmpeg analysis offers motion and quieter, localized changes. Where available on macOS 13+, a bundled Swift helper uses local Vision face detections to prioritize some moments. Neither a face nor motion qualifies an event. No model runs during local preparation. Manual choices take precedence. Unchanged digests reuse previews and reviews for a matching plan.
2. Run `video-grids`. Inspect only the JPEGs listed in `.photo-curator/video-grids/index.json`. Read each sheet top to bottom and follow each row's columns left to right. Each distinct pending recording gets up to four centers (A through D) depending on duration and available candidates. They are ranked, not necessarily chronological. Some centers cover representatives only. Use each row's events, evidence and playback times. Ignore empty cells. If no rows remain, reopen the video view directly.
3. Nominate a center only when context could change the decision. Compare quiet expressions, reciprocal gestures and everyday details alongside prominent movement and light. Scope a single supplemental batch with `video-grids --extra ID:H2 OTHER:H1` (Windows `-Action video-grids -Extra @('ID:H2','OTHER:H1')`). A bare ID selects H1. Include all nominations together, up to two events per recording. Each run replaces the supplemental index. Inspect the new frames listed in `.photo-curator/video-extra/index.json`. For H2 the two cells are B- and B+, bracketing the original B. Never combine centers of different events. Eight frames per recording is the upper bound, not a target.
4. Build a private JSON batch. Copy each row's id, sha256 and key exactly. Give a brief time-linked reason. Use a visual representative ID only if a visible frame belongs to its interval. Otherwise omit it to keep the local pick. Choose at most one highlight per distinct recording. Require recognizable before, change and outcome in the same shot, the exact ordered frame IDs, a kind from the guide and a short visible reason. Use `"highlight": null` when unclear. Give a short `highlight_note` explaining the close alternative or missing evidence. Avoid inference about private meaning, emotions, identity or relationships.
5. Submit using `video-review --analysis-batch <batch.json>` (Windows `-Action video-review -Batch <batch.json>`). This opens the local video view. The desk exposes the evidence and available sample times. Only the user may finish review and confirm moves.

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
