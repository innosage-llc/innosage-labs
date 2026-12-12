# Photo Curator maintainer verification

This guide contains the technical verification details previously included in the English user README. The user-facing guides are [English](../README.md) and [简体中文](../README.zh-CN.md).

## Verify with synthetic photos

Run from `examples/is-photo-curator` in a clean reviewed checkout. Set `REV` to the full current commit SHA and `DIR` to an isolated user skills directory.

1. Plan an isolated installation with `bash setup.sh --plan --revision REV --skills-dir DIR`, then apply with the same arguments and the printed `--expect-plan TOKEN` in place of `--plan`.
2. Open a folder containing copies or synthetic photos, select menu option 1, and check that the bundled page opens in the default browser. Review a photo, save a choice, and refresh to verify persistence.
3. Confirm organization on the copies, then restore them and verify the original paths. Select menu option 2 and verify that setup reports reuse for the same revision or update for a newer revision.
4. With an organized test workspace, enable retained-photo archiving and mark an ambiguous clip as independent. Confirm that the original files stay in place until **确认整理**, then check **保留照片** and **独立视频**. For a Diffusion Studio workspace, check both `path` and `source` in `assets.yml` after confirmation and after restoration.

The local automated regression test is [test_incremental_archive.py](test_incremental_archive.py).

## Advanced integration

In a Diffusion Studio workspace, organization incrementally updates both local path fields (`path` and `source`) in the root `assets.yml`. Restore recovers the original paths and manifest contents. See the [skill contract](../skill/is-photo-curator/SKILL.md).

## Historical verification

The previous README records verification on macOS with an isolated skill installation and a synthetic JPEG in Chrome: fresh install, reuse, update, preview, choice persistence, organization, and byte-for-byte restoration passed. This is a historical result, not a new test run for the documentation change.

Windows has since been tested according to founder feedback; no new platform test was run as part of this documentation change. The repository provides a ChatGPT Web account-upload and Desktop Commander route, but this documentation change does not establish a new end-to-end verification result for it.

This Labs example is based on the supplied Photo Curator V2 skill. The bundled workbench and journal format are shared across supported platforms.

See the [agent setup guide](../llms.txt) and [platform reference](../skill/is-photo-curator/references/platforms.md).

## Video review on disposable recordings

Run `python3 -B -m unittest discover -s tests -v` from the example directory with FFmpeg and FFprobe on PATH. Two generators draw eleven small scenes locally. They require no private recordings. Check the long wait, the small light, the camera pan, an actual cut, a short portrait and a variable frame rate with nonzero initial timestamps. Exercise initial preparation, cached preparation, one changed file, failed reads, unavailable evidence, duplicate overrides and combined restore.

For a browser check, prepare a disposable mixed workspace, open both tabs, click a labeled frame, then test overlapping representative and visually verified highlight controls at 1×. Check seek error within 0.5 seconds, stop, replay, full playback, persistence after refresh and restoration of original paths and hashes. Verify the user's existing photo choices separately.

The planner reads the local playback copy's presentation timestamps. It samples approximately three frames per second, refines at most two changes more densely, and adds candidates for quieter changes. At most four candidate centers and two pairs of context frames are eligible per distinct recording. Cut and motion estimates are fallible. The automated timing checks are not a blind test of semantic accuracy. Record any untested device/browser combinations separately. Never publish private indexes, screenshots, recording names or workspace URLs.


## Reproduce the teaching exercise

From the example folder, run `python3 -B tests/quiet_fixtures.py /tmp/curation-exercise.png` with a new output path and open the [guide](../skill/is-photo-curator/references/curation-guide.md). These nine synthetic stills use fixed teaching times. The regression suite independently encodes the clips and measures candidate timing without a people detector. Verify that the smile is nominated, that the mutual glance can survive the earlier moving ball, and that a static face alone never earns a highlight. The tests supply example semantic labels to verify the evidence contract. A human still needs to judge the quality of a selection.

## Feedback and owner verification

The same unittest command includes [workspace feedback](test_feedback.py) and [targeted evidence](test_feedback_evidence.py). They start local disposable workspaces with generated media, exercise the HTTP and CLI boundary, and check conflicts, evidence reuse, timing, acceptance and copy isolation. They do not measure the quality of real-world taste.

For a browser check use a disposable pair of stills and the synthetic 14-second glance clip from `quiet_fixtures.encode('glance', path)`. Use **C** to annotate a photo reason and mark a missed glance around 9.5–11.5 seconds. Submit each comment, refresh, and verify both are listed. Use the [feedback protocol](../skill/is-photo-curator/references/feedback.md) to inspect the second thread and propose a supported range. Check both intervals in the inbox, accept it, reload and confirm that only that highlight changed. Return a different proposal for revision and check that the original choice remains. Never exercise the write path on a user's own media as a test.

## Release checks for optional video review

Run the suite above on disposable files. In a mixed folder check the initial photo-only scope, explicit classic archive, and reviewed video scope. Check that opening the video tab or skipping it does not generate playback copies. Remove a synthetic playback copy after opening confirmation and verify rejection of obsolete choices. Restore the standalone round with the independent shortcut. Check incompatible running services remain untouched, then stop the fixture, update and reopen. These checks establish workflow behavior, not highlight recall or agreement with an individual viewer.

For the video controls, start with an idle card and click its representative once. Without another gesture, verify expanded 1× playback at the selected start and a pause at its end. Switch to the highlight within the same dialog. Close it and confirm playback stops. Repeat from a paused inline preview, including a second card. Compare the centered play and pause controls and check closing with Escape. In annotation mode, selecting a segment should still open the annotation form.

With Node, Playwright and the corresponding browser already installed, run `python3 -B tests/check_video_playback.py chrome` and `python3 -B tests/check_video_playback.py webkit` from the example directory. Make the existing Playwright package resolvable through Node's module search path. These optional checks start their own temporary workbench, create synthetic clips, and close the browser and server afterward.
