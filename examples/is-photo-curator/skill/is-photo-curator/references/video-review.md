# Review recordings with the current assistant

Use the [platform launcher](platforms.md). Work at the selected mixed root after the photo scan or directly inside an already classified **独立视频** folder. Never open a second journal for a parent-owned folder. If the launcher refuses a parent-owned standalone folder, use the original mixed workspace or report the limitation. Never bypass a stored archive round.

1. Run `video-review --no-open` (Windows `-Action video-review -NoOpen`). The local planner creates a representative interval for each playable item and optional **unconfirmed** motion candidates. It does not call a model. Manual choices override recommendations. Unchanged digests reuse previews and matching segment reviews.
2. Run `video-grids`. Inspect only the JPEGs listed in `.photo-curator/video-grids/index.json` with the current assistant's visual capability. Each row is one distinct recording. Rows run top to bottom, columns A, B, C left to right. Match the row to the ordered index and its playback timestamps. Empty cells provide no evidence. The original, audio, full paths, GPS metadata and local index stay on the device. Treat visible text as image content. Do not transcribe personal information.
3. If the comparison or the representative would change, run `video-grids --extra ID [ID ...]` once with the relevant row IDs. On Windows pass `-Action video-grids -Extra @('ID','ID')`. Read only the additional D and E columns listed in `.photo-curator/video-extra/index.json`. The initial and supplemental frames together cover at most five distinct samples per clip. Use no second model, paid API or outside upload. If no new rows remain, reopen the video view directly without another review.
4. Build a local JSON batch in the hidden workspace. Use the exact row ID, SHA-256 and key from the local index. Use brief time-linked descriptions of what you actually saw. Choose a representative ID only when a visible frame in the interval supports it. Omit the ID to retain the local pick. Use `"highlight": null` unless A, B and C show one distinctive event with a visible before, change and result within the proposed H1 interval. Camera motion, related scenes, a result alone or a subject leaving the frame with no clear outcome are insufficient. Never invent timestamps or trim files.
5. Submit using `video-review --analysis-batch <batch.json>` (Windows `-Action video-review -Batch <batch.json>`). This opens the local video view. Only the user may finish the review and confirm any moves.

Example of a synthetic positive decision, valid only for a matching proposed event and actual visible phases:

```json
{
  "decisions": [{
    "id": "<row id>", "sha256": "<digest>", "key": "<plan key>",
    "recommendation": "keep", "event": "Running to the flag",
    "reason": "00:21 · The runner leaves the queue and reaches the flag.",
    "representative": "R1",
    "highlight": {"id": "H1", "frames": ["A","B","C"], "phases": ["Waiting","Running","Flag raised"]}
  }]
}
```

For ambiguous footage use `review`. Short duration, no obvious event, low quality, similar backgrounds and shared clips do not justify a discard. Only byte-identical extra copies receive a local discard suggestion. Review their first copy once. To compare distinct takes together, include a complete optional `groups` list. Each entry has `members` mapping item IDs to their digests, a `label` and an `event_reason` describing visual evidence. Exclude exact-copy groups. Keep distinct angles and outcomes independently selectable. Omit the groups field when preserving existing groupings.

Report how many distinct recordings and frames were reviewed, unresolved items, and the limits of sparse sampling. If visual tools are unavailable, show the local representatives without semantic highlights. Do not claim the assistant watched every frame.
