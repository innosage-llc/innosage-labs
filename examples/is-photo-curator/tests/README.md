# Photo Curator maintainer verification

This guide contains the technical verification details previously included in the English user README. The user-facing guides are [English](../README.md) and [简体中文](../README.zh-CN.md).

## Verify with synthetic photos

Run from `examples/is-photo-curator` in a clean reviewed checkout. Set `REV` to the full current commit SHA and `DIR` to an isolated user skills directory.

1. Plan an isolated installation with `bash setup.sh --plan --revision REV --skills-dir DIR`, then apply with the same arguments and the printed `--expect-plan TOKEN` in place of `--plan`.
2. Open a folder containing copies or synthetic photos, send `1`, and check that the Classic page opens and the assistant reviews photos. Repeat with `4` for separate photo and video tabs. Review a photo, save a choice, and refresh to verify persistence.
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

## Classic and unified workbench Beta

Keep menu 1 as the default. Use 4 or the `next` launcher on the same folder.
The [routing tests](test_next_workbench.py) check photo use without FFmpeg,
unavailable video modules, shared choices, archive boundaries and opening a
video-only folder without rendering playback copies. A mixed folder starts on
photos and keeps the existing photos-only filing default.

The browser checks below visit both desks on one disposable server. They verify
that the photo side loads neither player, a Classic video visit keeps its own
controls, and edited times survive a trip through Classic. Check the unchanged
photo decisions, feedback and source digests after exporting. No personal
workspace or real account is needed.

## Event Review Beta

Run `python3 -B -m unittest discover -s tests -v` from the example directory on macOS or Windows with the documented runtime and FFmpeg on PATH. On other systems, the suite runs portable checks and skips fixtures that start the local workbench.

[test_event_desk.py](test_event_desk.py) verifies event completion, invalidation after a selection change, cross-event collection export and retry, all three movie styles with a natural-language brief, and restoration without redirecting an older Classic archive. [test_video_export.py](test_video_export.py) checks the SDR output of an HLG preview and excerpt with synthetic media. Run `python3 -B tests/check_video_playback.py chrome --smart` with Playwright available to check Classic and Event Review routing, 8× playback outside highlights, 1× playback during highlights, and enabled sound. Perceived HDR appearance needs a visual check.

## Video review on disposable recordings

Run `python3 -B -m unittest discover -s tests -v` from the example directory with FFmpeg and FFprobe on PATH. Two generators draw eleven small scenes locally. They require no private recordings. Check the long wait, the small light, the camera pan, an actual cut, a short portrait and a variable frame rate with nonzero initial timestamps. Exercise initial preparation, cached preparation, one changed file, failed reads, unavailable evidence, duplicate overrides and combined restore.

For a browser check, prepare a disposable mixed workspace, open both tabs, click a labeled frame, then open the cover and play an individual excerpt at 1×. Check that a highlight already covered by an excerpt has only one row in the player and one range on the ruler. Check seek error within 0.5 seconds, stop, replay, full playback, persistence after refresh and restoration of original paths and hashes. Verify the fixture's existing photo choices separately.

The planner reads the local playback copy's presentation timestamps. It samples approximately three frames per second, refines at most two changes more densely, and adds candidates for quieter changes. At most four candidate centers and two pairs of context frames are eligible per distinct recording. Cut and motion estimates are fallible. The automated timing checks are not a blind test of semantic accuracy. Record any untested device/browser combinations separately. Never publish private indexes, screenshots, recording names or workspace URLs.


## Reproduce the teaching exercise

From the example folder, run `python3 -B tests/quiet_fixtures.py /tmp/curation-exercise.png` with a new output path and open the [guide](../skill/is-photo-curator/references/curation-guide.md). These nine synthetic stills use fixed teaching times. The regression suite independently encodes the clips and measures candidate timing without a people detector. Verify that the smile is nominated, that the mutual glance can survive the earlier moving ball, and that a static face alone never earns a highlight. The tests supply example semantic labels to verify the evidence contract. A human still needs to judge the quality of a selection.

## Feedback and owner verification

The same unittest command includes [workspace feedback](test_feedback.py) and [targeted evidence](test_feedback_evidence.py). They start local disposable workspaces with generated media, exercise the HTTP and CLI boundary, and check conflicts, evidence reuse, timing, acceptance and copy isolation. They do not measure the quality of real-world taste.

For a browser check use a disposable pair of stills and the synthetic 14-second glance clip from `quiet_fixtures.encode('glance', path)`. Use **C** to annotate a photo reason and mark a missed glance around 9.5–11.5 seconds. Submit each comment, refresh, and verify both are listed. Use the [feedback protocol](../skill/is-photo-curator/references/feedback.md) to inspect the second thread and propose a supported range. Check both intervals in the inbox, accept it, reload and confirm that only that highlight changed. Return a different proposal for revision and check that the original choice remains. Never exercise the write path on a user's own media as a test.

## Release checks for optional video review

Run the suite above on disposable files. In a mixed folder check the initial photo-only scope, explicit classic archive, and reviewed video scope. Check that opening the video tab or skipping it does not generate playback copies. Remove a synthetic playback copy after opening confirmation and verify rejection of obsolete choices. Restore the standalone round with the independent shortcut. Check incompatible running services remain untouched, then stop the fixture, update and reopen. These checks establish workflow behavior, not highlight recall or agreement with an individual viewer.

Each idle card should have one play icon on its cover and no visible numbered picks. Check the recommendation (such as **精选保留**) and **查看详情** on the right. Click the cover or press Space to open the muted player at 1×. Check the playlist, a numbered pick, a highlight without suggestions and a fallback preview. Verify start, end pause, **重播精选**, **全片播放**, timeline seek and cleanup on Escape. In **C** mode, verify that selecting a numbered pick, representative, highlight or sound interval opens the correct annotation form without starting playback.

With Node, Playwright and the corresponding browser already installed, run `python3 -B tests/check_video_playback.py chrome` and `python3 -B tests/check_video_playback.py webkit` from the example directory. Make the existing Playwright package resolvable through Node's module search path. These optional checks start a temporary workbench, create synthetic clips, and close the browser and server afterward. The last page load varies the generated review response in the browser to exercise a covered highlight and a fallback preview without modifying the stored review.

## Everyday discovery on an existing review

The discovery tests use temporary recordings and saved choices. They check
evidence and interval limits, abstention, scoped feedback, explicit listening,
copy isolation and opt-in level detection. The browser checks above also select
**日常发现**, play two independent suggestions in the expanded player and
check the single mute control. **声音亮点** should temporarily enable sound
for the cue, then restore the previous mute state. The generated tone checks
playback state. Audibility and personal relevance still need human judgment.
Use the [discovery protocol](../skill/is-photo-curator/references/video-review.md#discover-useful-excerpts-without-changing-the-original-review-beta)
for a new set of suggestions.

## Retention advice on disposable clips

Run `python3 -B -m unittest discover -s tests -v`. The retention tests cover
overview reuse and focus ranges, cuts, duplicate safety, missing or changed
sources, stale evidence, ordered action frames and isolated advice changes.
Run both browser checks above for chronological playback, the jump over an
unselected gap, one completed 220 ms dissolve, the reduced-motion cut,
terminal stop, replay, per-pick override, file-choice
independence, and the removal of duplicate advice when no copy is kept.
Do not run the input-changing browser harness on an owner's library.

## Range edits and MP4 export on synthetic clips

Run both browser checks above. On the generated clip, they move the start by
0.1 seconds with an arrow key, drag the end, check replay on release, reopen
after refresh and click **保存精选**. They verify the MP4 duration, unchanged
source hashes and **恢复推荐**. Record the host OS and browser for each run.
These checks establish no native Windows, Safari or ChatGPT Web result.

On disposable fixtures only, also verify the other copy and keep choices stay
unchanged, and no MP4 appears before the explicit save. Check chronological
cuts, a brief visual dissolve across a gap and the first audio track when
present, even with a muted preview. Repeat the save and verify a new filename
under **精选视频** without overwriting the first file.

## Live event groups

Run `python3 -B -m unittest discover -s tests -p test_live_events.py` on macOS or Windows.
With Playwright, Chrome and WebKit already available, run
`python3 -B tests/check_live_events.py chrome` and
`python3 -B tests/check_live_events.py webkit`.
For a fresh-session acceptance check, use a disposable media folder as the Codex workspace. Send only `$is-photo-curator 5`. Verify the assistant launches `curate --menu 5`, reports real review batches and completes the event plan. Compare with `5，帮我按事件筛选这个文件夹` on a fresh copy. Check that `5，只打开` stops at the calendar. The scripted checks exercise launcher behavior with fixed judgments. They cannot verify a new agent's interpretation of a prompt.

These use a temporary local server and synthetic media. The [calendar test](check_event_run.cjs) starts with an editable calendar and runs the actual launcher, scan, working batch, review publication, scene checks, event plan and verified handoff on two synthetic colour samples. It checks menu 5, a reload, another tab, sticky progress and thumbnail arrivals. Decisions are fixed fixture inputs. A separate mixed-media fixture
advances a test progress record and holds the playback refresh request until
a ready clip is playing. It checks read-only browsing, thumbnail animation,
reduced motion, responsive layout and handoff without selection or event writes.
Its timings start with browser navigation to an existing inventory. Measure a
fresh scan separately using the [acceptance walkthrough](../docs/live-event-preview.md).

The [first visit check](check_first_open.cjs) launches the explicit viewing route (`5，只打开`) before the first
inventory is written, reloads it and follows the real local preview button on
three photos and a video. It verifies that only one preparation job is requested
and no curation or event decisions are created.

The [photo comparison check](check_photo_focus.cjs) reports a 30-photo batch,
a specific pair, a scene check in reverse order, a single photo and confirmation.
It checks the eyes, scan beam and raised photo together on both sides.
The video fixture reloads a 130-second-old review and checks the quiet state
after 270 seconds, an explicit pause and a stalled local encode separately.

### Progress inside a video

With local FFmpeg and FFprobe, run `python3 -B -m unittest discover -s tests -p test_video_progress.py -v`.
The tests compare intermediate timestamps during a real encode, exercise timeouts,
and check that silent clips skip audio work and a second pass reuses the cache.
Simulated encoder failures must preserve prior choices for recovery.
The live browser checks above use a controlled progress record to hold a
timestamp for more than 30 seconds, then advance it. Check that the warning
clears and motion resumes. For a real long clip, follow the
[per-video walkthrough](../docs/live-event-preview.md#progress-inside-one-video).
