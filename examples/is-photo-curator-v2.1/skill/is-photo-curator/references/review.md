# Photo and Live Photo review

Read the [shared editorial rubric (`curation-v3`)](editorial-rubric.md) for judgment principles and visual comparison examples. Use the installed `scripts/workspace.py` with the same `--root` for each command.
Start from the current `curation-begin` result. Inspect every assigned cell on its numbered sheet and adjacent sheets for cross-page continuity. Keep distinct moments. Only group shots with visible evidence of the same subject and continuous action. Respect manual choices.

## Photo selection criteria

1. **Closest-alternative test.** Before recommending discard (`keep: false`), identify the strongest kept alternative of the same moment and ask: *"What would be lost if this shot were removed?"* Never discard a solo memory shot just because it is imperfect.
2. **Keep genuinely distinct moments.** Different poses, reactions, angles, or subjects belong in separate decisions — do not impose an arbitrary keep/discard quota.
3. **Compare repeat takes on concrete visible evidence.** Within a same-scene burst or repeat sequence, compare:
   - **Expression & eyes**: open eyes, natural gaze, peak smile/reaction vs. mid-blink or awkward speech frame.
   - **Focus & sharpness**: crisp subject/eyes vs. focus miss or camera shake (slight motion blur on a moving hand can still win if eyes and interaction are clearest).
   - **Lighting & exposure**: balanced skin/highlight detail vs. clipped highlights, severe underexposure, or harsh shadow across faces.
   - **Composition, framing & occlusion**: clean subject separation and intact framing vs. cut-off heads/limbs, tilted horizon, or intruding passerby/finger.
4. **Honest uncertainty on small cells.** If a 4×4 contact-sheet cell is too small to judge sharp focus, check a closer preview or hold/keep with a clear note rather than guessing. Never infer still sharpness from a Live Photo video-sourced fallback cover (`live_cover_source: "video"`).

## Submission format & `QUALITY` observations

Submit actual observations for every assigned number with `curation-submit`. Example shape for one photo:

```json
{"decisions":[{"numbers":[1],"keep":true,"reason":"Sharp face and a distinct expression","observations":[]},{"numbers":[2],"keep":false,"reason":"Same pose as #1 with eyes closed and slight motion blur","observations":["expression","blur"]}]}
```

- Use `keep: false` only for a weaker duplicate or clearly unusable take, stating the concrete visible difference from its stronger alternative.
- Use `keep: null` only for confirmed unavailable visual evidence, with the reason and **no** `observations` (`[]` or omitted).
- Include the current `review_token` when supplied.
- For `live_review`, use the cues described in [curation-guide.md](curation-guide.md) and cover every assigned number; use `{"number":1,"cue":null}` when no cue warrants retention.

### Controlled `observations` tags (`merge_review.QUALITY`)

`observations` is an **optional** array of controlled tags validated strictly by `scripts/curation_batch.py` and `scripts/merge_review.py` against `QUALITY`. Attach only tags directly visible in the inspected image; omit `observations` or pass `[]` for clean keeps without defects (backward compatible with existing reviews).

| `observations` tag (`QUALITY`) | Visible evidence | Nearest live `--criterion` |
| --- | --- | --- |
| `blur` | Out-of-focus subject, camera shake, or distracting motion blur | `sharpness` |
| `exposure` | Blown highlights, severe underexposure, or harsh backlight loss | `light` |
| `composition` | Cluttered background, unbalanced layout, or weaker framing than peer | `framing` |
| `expression` | Closed/half-closed eyes, awkward mid-speech face, or weaker reaction | `expression` |
| `occlusion` | Passerby, finger, or foreground object blocking the subject | `framing` |
| `framing` | Cropped head/limbs, awkward edge cut, or severe horizon tilt | `framing` |

> **Do not confuse `observations` with `--criterion`.**
> - `decisions[].observations` persists structured per-photo defect/quality tags into `scan-v5.json` (`QUALITY = {'blur', 'exposure', 'composition', 'expression', 'occlusion', 'framing'}`).
> - `curation-begin --criterion` (`sharpness|expression|framing|light|duplicate|action`) is an ephemeral live-progress UI label for `activity.js` during `compare` steps and is never written to `item['observations']`.

## Live Photo sound

For `live_review` with folder sound enabled, inspect each item's supplied `still` and `cues`. Only when present, run its fallback `context` arguments (`video-context live --item PHOTO_ID --show`). Match its still by ID in `grids/index.json`. Compare adjacent exposures and listen for unique exchanges, reactions or environmental details. Very short transcripts may be wrong. Never infer who spoke or use loudness alone. Use the batch number and real `L` cue with `complete` for compelling evidence or `listen` for a worthwhile uncertainty. Use `null` only after checking. Missing or unauthorized evidence must never be presented as reviewed. For manual `video-context review-live FILE` provide the actual `id` and evidence `key`. Keep existing user decisions.

## Before finishing

1. Use `begin.pending_checks` or `review-checks`. The response lists up to ten pending groups and edges combined. Check both remaining counts. Open the indicated sheets. Photo `N` is on grid page `1 + floor((N-1)/16)`.
2. Check the full membership of each group. For each boundary inspect both sides. Correct wrong groupings before recording judgments. Never generate blanket confirmations.
3. Save up to ten observations at a time with `apply-review <file.json>` using a temporary JSON file outside the media folder. Example shape only:

```json
{"scene_coherence":[{"numbers":[1,2],"subject":"Cyclist","continuity":"Same rider approaching the bridge"}],"scene_separations":[{"numbers":[2,3],"reason":"View changes from the bridge to an indoor portrait"}]}
```

4. Use the updated lists returned by each save. If an edit changes the list use the new numbers. When both lists are empty run `curation-step --run <RUN> --begin` and use the returned finish submission command without a file. If rejected, resolve outstanding checks and retry the current task. Do not reset.

## Live Photo 最佳瞬间

During photo review, inspect candidates for Live Photos where motion, blur, closed eyes or timing could hide a better moment. For an already reviewed folder use the same commands on request, without restarting analysis. Use the photo's grid number, never its position in an event. Read the current `grids/index.json` inside `.photo-curator/v2.1/` to map a filename to its number if needed.

1. Run `workspace.py --root "<FOLDER>" live-moments NUMBER`. Inspect both the returned original and the sheet. The `frames` array gives zero-based source frame numbers in left-to-right order. `detail_order` ranks sampled frames by local edge detail, which can also reflect noise or textured backgrounds. Use it only to guide visual inspection. Compare expression, peak action, sharpness, composition and interaction. A video-sourced fallback cover cannot establish original still sharpness.
2. Only if clearly better, run `workspace.py --root "<FOLDER>" live-moments NUMBER --suggest MOTION FRAME "specific visual reason"`. Use the exact motion digest and one observed frame number from this response. Never copy a recommendation across photos. If evidence is missing, keep the original and continue the review.
3. Playback ends on the saved cover or original photo. Pause or scrub the inline **最佳瞬间** filmstrip to preview a candidate. Toggle **对比封面** and **查看候选帧** to compare, then confirm the candidate with **设为静图**. Suggestions never change retention, selection or the saved still. A new frame is a JPEG derived from the motion file and may have fewer pixels. The original pair is never rewritten.
