# Short clips in Event Review

## Scope and acceptance

Someone reviewing a day of photos should find a brief action beside the scene it belongs to. Earlier versions could save a complete event map with 14 candidate clips and zero decisions about them. The final check counted only photos and independent videos. Duration alone is a poor measure of what matters.

For menu 2, verification requires both full regular scene coverage and one current decision per eligible short clip. A decision is either a same-day link with a title and concrete advice or an explicit reason to hold the clip separately. Association does not authorize filing. The workbench continues to use the existing event cards, time-ordered short-clip player and type-confirmation tray. Classic and separate review retain their own completion criteria.

## Recognition and ownership

| Evidence | Result |
| --- | --- |
| Unique matching embedded Live identifiers | Keep the paired motion asset attached to its still. Never review or count it a second time. |
| Existing manual independent choice, supported recording or screen-capture rules | Keep established routing. Screen recordings stay separate. |
| Short camera recording with corroborating evidence | Route through independent video analysis, including the existing playback and highlight workflow. |
| Unresolved playable clip without an embedded Live identifier, pairing or screen marker | Consider it for a read-only link. Weak or missing capture time permits a hold only. |
| Missing video stream, missing source digest, or unmatched Live identifier | Leave outside the candidate list for type or source confirmation. |

The extra camera rule applies at scan time to positive durations up to 15 seconds. It requires a video stream, audio, confirmed absence of timed metadata, a capture timestamp with a timezone, no still sharing the stem, no pairing and no Live markers. The camera signature comes from Apple device and playback-intent tags or Android version and capture frame rate. A timestamp, extension or filename alone cannot promote a short recording. Missing stream facts in earlier inventories remain conservative. No bulk reclassification is required on upgrade.

## Review protocol

1. Resume with the same menu, scope and audio permissions. Check the current event map against the photo and independent video inventory. Recheck short-clip coverage separately, including on a previously completed folder. A legacy map remains readable while missing decisions return to the events task.
2. Begin the events batch. In addition to numbered scene items, return candidates in local capture order, with an independent numbering space. Up to three nearby same-day items provide signed time offsets. A close timestamp by itself cannot establish the activity. Modification time never supplies a day.
3. Sample five positions across the current source. Publish only successfully decoded frames with their corresponding times on a local sheet. Release the desk writer lock during decoding and respect pause checkpoints between clips. No full playback copy is generated for this matching step. Frame failures are explicit. Inspect actual evidence, using further frames when needed, before choosing. The local validator checks coverage, identity and shape. It cannot verify a model's visual judgment.
4. Follow the [guided and manual formats](../skill/is-photo-curator/references/events.md#matching-short-clips). The guided begin stamp binds the source inventory and prior reusable plan. Offer reuse only when the prior groups already meet the final review requirements for summaries, themes on non-daily events and scene advice. Incomplete manual plans require a full submission. Reuse keeps the original scene membership and replaces clip dispositions. A new independent round gets no reuse shortcut. On a complete plan write, validate first and persist decisions together. Reject duplicates, missing candidates, stale source hashes, cross-day links, blank reasoning and invalid replay boundaries.
5. Show linked shorts in time order and outside the selectable media count. The extras tray shows held clips with their reasons. Prior event completion survives changes to links alone. Related and held originals remain in place, outside selection, library, export and filing. Only the usual user-confirmed independent-video flow can file them.
6. Recompute coverage at final verification. An empty candidate set requires no extra work. A failed write preserves the prior plan. Resume a damaged or interrupted review without resetting or moving any originals.

## Verification

Run from the example directory with local media tools installed. Browser checks need Playwright and the chosen browser. They generate disposable synthetic media and use scripted judgments, never a personal collection.

```sh
python3 -B -m unittest discover -s tests -v
python3 -B tests/check_short_clips.py chrome
python3 -B tests/check_short_clips.py webkit
```

The volume fixture uses 11 MOVs and 3 MP4s. It starts with an older plan, opens actual frame sheets, binds 13 links and one hold, verifies completion, reopens, checks calendar and detail counts and compares original digests. Negative fixtures cover complete omission, duplicate claims, stale content, mixed dates, missing time, protected pairings and unsafe replay intervals. Native Windows behavior and the subjective quality of model matches require separate evaluation.
