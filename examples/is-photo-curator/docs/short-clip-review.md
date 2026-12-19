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

## Five acceptance criteria

1. **Camera recognition.** At scan time, require a readable video stream, audio, a zoned camera time, no pairing or embedded asset ID, no matching still stem and no explicit Live Photo format markers for the short camera rule. The standard Apple and Android paths require the absence of timed metadata. A narrowly scoped additional profile accepts a duration over 4 and at most 15 seconds, Apple iPhone or iPad tags, playback intent zero or one, both AAC and APAC tracks and a readable QuickTime movie header without a still-image-time or content-identifier key. Skip video payloads and bound header inspection to 128 boxes and 8 MiB. This is a heuristic. Missing evidence stays conservative. Existing inventories are not bulk reclassified.
2. **Context.** Provide up to three same-day neighbors, signed offsets, and available local still previews. Compare people, action and surroundings with sampled frames. Time alone cannot establish a match.
3. **Second look.** In guided review, persist the first map with pending holds, retire the first claim and issue a separate events batch. Resample only the held candidates at 10, 35, 55, 70 and 90 percent, with new numbers and previous reasons. Require the plan-bound retry token and reuse the accepted groups and links. Final verification must reject outstanding retries. One additional review is sufficient. Remaining uncertainty needs an explicit per-file reason. An older verified map with unresolved candidates gets the same second look on resume. The manual event-plan command still accepts fully reviewed plans.
4. **Short-only events.** Store preview-only groups in `clip_events` apart from the regular scene partition. Require a nonempty title, one or more same-day clips and one decision per candidate across both lists and holds. Use the first chronological clip as cover. Keep ordinary scene choices, event progress and archive eligibility independent. A folder containing only candidate clips can use an empty regular event list.
5. **Coverage and owner correction.** After review, display the number grouped, total, percentage and a shortcut to unresolved reasons. For a reviewed hold, **设置归属** offers existing same-day groups, a new titled event or keeping the clip separate. Without a reliable date only the last choice is available. Protected files still require type confirmation. Reject stale tokens, changed sources and writes during live review or after filing. Calendar links never authorize moves.

The target for representative mixed folders is at least 95% grouped, alongside 100% explained exceptions. This is a quality signal, never a completion gate. The numerator counts independent event videos and unique linked shorts. The denominator adds every unresolved file in the type tray, including protected exceptions. Exclude paired motion assets and separately routed screen recordings. Suppress the ratio for zero videos. Report automatic and owner-corrected results separately in evaluations. A scripted fixture checks accounting and cannot establish the real-world match rate.

## Review protocol

1. Resume with the same menu, scope and audio permissions. Check the current event map against the photo and independent video inventory. Recheck short-clip coverage separately, including on a previously completed folder. A legacy map remains readable while missing decisions return to the events task.
2. Begin the events batch. In addition to numbered scene items, return candidates in local capture order, with an independent numbering space. Up to three nearby same-day items provide signed time offsets. A close timestamp by itself cannot establish the activity. Modification time never supplies a day.
3. Sample five positions across the current source. Publish only successfully decoded frames with their corresponding times on a local sheet. Release the desk writer lock during decoding and respect pause checkpoints between clips. No full playback copy is generated for this matching step. Frame failures are explicit. Inspect actual evidence, using further frames when needed, before choosing. The local validator checks coverage, identity and shape. It cannot verify a model's visual judgment.
4. Follow the [guided and manual formats](../skill/is-photo-curator/references/events.md#matching-short-clips). The guided begin stamp binds the source inventory and prior reusable plan. Offer reuse only when the prior groups already meet the final review requirements for summaries, themes on non-daily events and scene advice. Incomplete manual plans require a full submission. Reuse keeps the original scene membership and replaces clip dispositions. A new independent round must form its own initial groups. Only the retry can reuse its first pass. On a complete plan write, validate first and persist decisions together. Reject duplicates, missing candidates, stale source hashes, cross-day links, blank reasoning and invalid replay boundaries.
5. Show linked shorts in time order and outside the selectable media count. The extras tray shows held clips with their reasons. Prior event completion survives changes to links alone. Related and held originals remain in place, outside selection, library, export and filing. Only the usual user-confirmed independent-video flow can file them.
6. Recompute coverage at final verification. An empty candidate set requires no extra work. A failed write preserves the prior plan. Resume a damaged or interrupted review without resetting or moving any originals.

## Verification

Run from the example directory with local media tools installed. Browser checks need Playwright and the chosen browser. They generate disposable synthetic media and use scripted judgments, never a personal collection.

```sh
python3 -B -m unittest discover -s tests -v
python3 -B tests/check_short_clips.py chrome
python3 -B tests/check_short_clips.py webkit
```

The volume fixture uses 11 MOVs and 3 MP4s. It starts with an older plan, opens actual frame sheets, binds 11 links and three holds, recovers two on a second batch, then verifies 13/14 after reopen. It keeps the final clip separate and then manually creates a short-only event, checks 14/14 after reload and compares original digests. Negative fixtures cover complete omission, duplicate claims, stale content, mixed dates, missing time, protected pairings and unsafe replay intervals. Native Windows behavior and the subjective quality of model matches require separate evaluation.
