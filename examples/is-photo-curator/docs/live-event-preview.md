# Watch your events take shape

Select a media folder and send `$is-photo-curator 2`. While the local desk prepares the media, browse the groups that are already available. Select a group to enlarge photos or play ready clips. Close the preview to return to the same place. When the checks finish, the desk opens for editing. No original moves until you confirm filing.

## What the assistant shows

- During inventory, groups based on capture time are provisional. A clip may become a Live Photo companion. Groups can split, merge or change their names when the reviewed plan arrives.
- The assistant inspects real local thumbnails. New items, saved recommendations and newly playable videos can animate into the corresponding card. A burst can share one animation. Counts always reflect the latest snapshot.
- When updating old video previews, the existing calendar stays available. A filmstrip indicates work on playback copies. This step preserves previous decisions. It does not request new AI judgments.
- A thumbnail landing in a card represents a change in the virtual view. It never authorizes a file move. Unavailable clips stay pending. Screenshots, screen recordings and uncertain clips retain their separate handling on the review desk.
- Pause motion without pausing the job. Reduced motion and background tabs skip decorative movement. Selecting a group takes precedence over animation.

## Opening the calendar and starting work

| Request | What you should see |
| --- | --- |
| `2` or `2，帮我按事件筛选这个文件夹` | Start or resume review. Watch live preparation and actual reported comparisons. Editing opens after verification. |
| Repeat `2` | Follow the current run, resume outstanding judgments or open verified results when the inventory is unchanged. |
| `2，只打开` on a new folder | The assistant appears during inventory. A small folder can finish before the first frame. The calendar opens for manual review. |
| Reopen an idle folder for viewing only | The calendar resumes immediately. “生成本地预览” means the video still needs a playback preview. “继续筛选” resumes manual choices. |
| Choose 生成本地预览 | The calendar switches to the read-only assistant, including real video stages and sampled frames as available. Other visible calendars follow the local job. Close any open preview to return to the same event after processing. |
| Change filing layouts | With an existing round, follow the prompt for 一键还原 and verify restoration before starting the other layout. Only the owner authorizes this action. |

An explicit viewing visit only inventories files and creates thumbnails on first use. The local preview button retains its existing speech setting. Neither path creates a curation run, publishes recommendations or changes selections. Show activity only for work the local server can verify. A calendar with no active task stays still.

## Following a live review

The skill runs `curate --menu 2` for either selection prompt and continues the pending review through verification. `events` remains the calendar launcher for explicit viewing. During a full Event Review run, an already open calendar follows the run, and option 2, a refresh or a second tab joins it. The file count describes the current step. The cards track recommendations separately from playable previews and your own decisions.

The assistant picks up a local thumbnail when the reported batch changes, uses the magnifier for an individual still and holds the reported pair when comparing two photos. Headphones and a waveform represent audio processing. A filmstrip represents video work. Saved recommendations can trigger a nod and checkmark. A curved flight and a brief count on the destination mark an observed change. When a card is off screen the matching destination appears beside the assistant. Scroll down for a compact progress strip and select it to return. A pause in updates leaves the last known counts visible.

## Following a photo comparison

The finished count measures recorded results. A batch of 30 can still need a scene check after every photo has a recommendation. Keep the count steady during that check. Show the current task under the assistant and a compact filmstrip of the reported batch, in review order. Distinguish looking at photos, comparing candidates, checking scene continuity, confirming recommendations and grouping events.

- **One photo.** Look toward the reported preview, lift it and scan that image. Use the magnifier for a close look. A larger batch can stay visible underneath.
- **A specific pair.** Put the first reported photo on the left and the second on the right. Mark the same two positions on the strip. Eyes lead a small head turn, the corresponding hand raises its photo, then a fine beam crosses just that photo. Repeat on the opposite side. Bring both prints closer for a final glance between them. During a reported comparison, repeat this 5.4-second sequence with the same two loaded photos. Identical polls preserve the rhythm. Stop on a new focus, step change, pause or stale report. Enabling motion again can restart the comparison without a new agent report. A scene check with two photos still plays once. Only a saved result can indicate a winner.
- **A larger batch.** If there is no explicit focus, show the batch as a group. Avoid singling out the first two photos. Keep the actual batch size visible, including when only a window of its thumbnails fits. Follow a reported change in focus without restarting on every poll. A missing preview keeps its own place.
- **A result.** A saved recommendation can trigger a nod, stamp and flight to the matching event. Loading a thumbnail, switching focus or reaching the end of a gesture cannot increment a count or trigger a decision. With no current batch, show the phase without reusing an old photo as the current subject.

The agent reports a real operation and optionally one or two photo IDs from its current batch. The gaze illustrates the reported comparison. It cannot measure a model's internal attention or where it looked within a picture. Never cycle through invented pairs, claim a specific criterion without evidence, split analysis calls for animation or add model requests. Use existing local thumbnails. Keep pause, reduced motion, the compact scroll indicator and read-only browsing. Leave selections, analysis caches and recovery journals untouched.

### Photo comparison walkthrough

1. On disposable images, report a batch of 30 photos. Check the group label, count and strip. Report a pair away from the beginning, then swap its order. Check both thumbnails, eye direction, hands and beam. Verify that a single close look keeps its batch context.
2. Observe two complete left and right scans while repeating the same report. Refresh, pause and resume motion, open a preview and check a narrow screen. Counts must stay fixed until results are published. Resume with a scene check and no pair. Verify that the old pair disappears.
3. Publish real fixture decisions and verify the arrival and eventual editable handoff. Repeat with the older batch-only protocol and with a video to check compatibility.

## Engineering contract

The launcher and server read the same curation receipt. Preparation, review, checking, paused and blocked runs keep Event Review read-only. An active filing or recovery journal takes precedence. An old calendar tab cannot submit a new selection or finish a group during the run. A new run supersedes a stale progress page. Preserve the current review if verification finishes with the viewer open. Finish outstanding review with `open-curated`. A repeat menu request can also publish ready after checking inventory membership, source metadata and the same final evidence requirements.

Use `curation-status --working ID [ID ...]` for the current review batch. The [agent workflow](../skill/is-photo-curator/references/curate.md) describes the protocol. Progress is sampled. Opening a tab establishes a baseline without replaying cached decisions. Rapid updates may combine or skip flights, but counts come from the latest snapshot. There is no per-frame AI request.


Use the existing local progress polls and atomic inventory, review and plan snapshots. Observe published changes by media ID. Do not infer which file an agent is thinking about, manufacture progress on a timer, or split AI batches for animation. Loading the preview cannot mark a group active, change a choice, create another job or publish a plan. Use only local previews and opaque IDs. Keep the regular completion, stale-run and recovery checks. A provisional group can change identity, so resume by a surviving member when possible.

## Acceptance walkthrough

1. Start a fresh mixed review on disposable media. Check the first available groups before analysis ends. Compare counts and inspect a photo without changing the selection or progress journal.
2. Rejoin with menu 2, refresh and open a second calendar tab. Verify the same run ID, no edit controls, a working sticky progress strip and no second scan. Publish a batch and then a new event plan. Check that the cards reconcile, including after a reload. Verify that opening a group never starts a second analysis.
3. Reopen a reviewed folder with older playback copies. Play a ready clip while another is pending. Interrupt the update, verify a retry is available, and check that saved selections and review evidence survive.
4. Complete preparation with a preview open. Keep the preview visible until dismissed, then return to the relevant event. Verify editing and a saved change after reload. Check motion preferences, keyboard dismissal, narrow layouts and tab backgrounding.
5. Measure time to first usable group separately from total processing time. Aim for feedback within two seconds, a first group within ten seconds and cached groups within three on the reference fixture. These are design goals, not completion promises.

## Progress inside one video

The collection counter measures finished items. For a long clip, keep that counter visible and show the current video below the assistant. For example, after two of 25 previews finish, the next clip can show “第 3 条视频 · 正在生成播放预览” and “02:43 / 04:32 · 59%”. The timestamp measures media encoded in this pass. It is not elapsed time or a prediction of total analysis time.

| Local signal | Visible behavior |
| --- | --- |
| File verification and probing | Show the cover while checking the file. Add duration when known. |
| Playback copy | Show a thin track until the first real sample arrives. Fill the strip progressively during the full encode. Verify the player before scene inspection. |
| Scene detection | Keep the early samples while inspecting the verified player for cuts and quality issues. |
| Frame extraction | Fill the filmstrip with actual completed samples and show the count. Preserve gaps for missing frames. |
| Short preview | Generate the skim from the player. Move the playhead using reported output timestamps and the duration of that pass. |
| Visual analysis | Inspect candidate moments. A local candidate is provisional until reviewed. |
| Speech and ambience | Show the listening animation only for audio work in scope. Skip absent audio. |
| Review and publication | Show reported batches and animate real recommendations. Unlock editing only after verification. |

Follow the [verified player workflow](video-preparation.md) for independent recordings. Use the existing work. Do not decode extra frames, replay cached steps or add model calls for animation. Reuse verified playback and filmstrip assets. The old-preview upgrade must describe playback work without implying a new review. Keep the current step visible while scrolling and respect reduced motion.

For stages without a meaningful fraction, show a label instead of an invented percentage. If a local processing stage makes no measurable advance for 30 seconds, preserve the last result, stop suggesting forward motion and show how long ago it changed. A repeated timestamp or successful browser poll is not progress. Resume on new evidence. A missed update alone does not mean failure. Show actual failures as needing review and retain the originals. Per-video time estimates and automatic miniature playback are outside this version.

### Quiet video review batches

A local encoding pass has a media clock. Agent review reports discrete operations, such as checking a sheet of video frames, reviewing moments, checking sound, comparing takes or confirming recommendations. A quiet 25-video batch does not imply a pause. Label a representative filmstrip as an example unless the agent reported a particular clip. Show the time since the last report and explain that counts change when results arrive. Repeating an identical report or polling the server cannot advance that time.

The assistant can breathe and blink between reports. Leave the playhead, counts and transfer animation still. After four minutes without a report, identify the last reported task and suggest checking the conversation. The browser cannot tell whether the agent is still running. A paused run, blocked run or connection loss has its own explicit state. Reopening the calendar must reconstruct this distinction.

### Verification on disposable media

- Watch an uncached recording long enough to see multiple output timestamps before the collection count advances. Check the playhead, progressive frames, scroll indicator, refresh and reduced motion.
- Compare silent and audio-bearing clips. Check reused previews and a legacy playback refresh. Never show a successful encode for a failed or incomplete file.
- Hold a progress sample past the stale threshold and then advance it. Verify the warning clears. Confirm unchanged choices, recovery records and cache reuse.

## Live checklist and timing report

Start or resume Event Review with `$is-photo-curator 2` on a selected folder. Under the buddy, **整理进度** shows elapsed time, the active phase, and the most specific reported operation. Expand a previous phase for its accumulated times. Manual expansion takes precedence over automatic following. Closing the checklist or pausing motion leaves processing and timing alone.

| Phase | What the time covers |
| --- | --- |
| 读取素材 | Inventory and video covers |
| 准备预览与线索 | Local preview passes, cache reuse when reported, and visual or audio evidence |
| 复核照片与视频 | Reported batches and comparisons, including intervals between judgments |
| 整理事件 | Content grouping and plan review |
| 核验并开放编辑 | Final checks and time waiting for verified handoff |

Once verified, open **查看本轮用时报告** on the event calendar. Expand a phase to inspect its breakdown. This is the latest run in the workspace. A new run can replace it. The calendar and the CLI summary use the same frozen total for a timed run. Reopening a completed legacy run cannot turn idle time into a new report. Viewing only, old receipts without timing and standalone preview upgrades do not manufacture a report.

### What the numbers mean

- Times use minutes and seconds. The local coordinator records a single foreground activity per interval on the existing progress receipt. Repeated actions accumulate. Phase totals include their children. Each displayed duration rounds down separately. Total time sums the original intervals before rounding.
- An assistant interval measures time between observable state changes. It can include thinking, tools, network waits, sleep and time away from the conversation. It cannot establish model compute time or per-file cost inside a batch. Media position, last report age and estimated time remaining are separate signals.
- A quiet batch keeps accumulating elapsed time in the last reported state. A stale warning qualifies that state. Only explicit pauses and blocks receive separate intervals. An earlier unmeasured span on a legacy run is unclassified. No action history is inferred from counts. Clock changes may affect wall time.
- Timings store action categories and durations locally. No new model calls, media decoding, extra polling or changes to selections, filing or recovery are needed. Preserve the original completion checks even when the timing data is missing.

### Acceptance

1. Start menu 2 on disposable photos and videos. Follow a playback pass, then a comparison. Confirm the file counter can stay fixed while elapsed time increases.
2. Expand a different phase, wait for a poll, refresh and join from another tab. Confirm one run, advancing totals and no duplicate work. Pause motion and check keyboard navigation.
3. Repeat an operation, pause the task explicitly and resume. Compare aggregate durations with the local intervals. Verify skipped or limited evidence is not described as successful listening.
4. Finish the real judgments and verification. Open the report, reload the calendar and confirm the frozen total. Reopen a legacy workspace and verify existing choices remain intact.

### Per-video and photo batch history

In Event Review (menu 2), a person watching video 3 should be able to open **查看历史记录（2）**, find video 2 above video 1, and inspect either recording independently. Keep the current action first even while earlier work is open. No new agent reports, polling routes or prompts are needed.

1. **Current work.** Show the inventory video number or photo grid page, current reported action, elapsed time in this interval and cumulative time for this subject within this phase. Show the last two closed intervals for this subject in muted text, most recent first. **其余步骤** reveals its older work. Retain quiet and stale labels. Never predict the next action or infer completion from a duration.
2. **Earlier items.** One row per other observed video or photo batch in the phase. Order by most recent activity, including revisits, independent of the numeric ordering. A previously prepared video may appear again when sound processing starts. A history row indicates observed work only. It does not imply successful selection. Opening it shows all measured steps in reverse order with individual durations, including retries, failures and subsecond intervals. No filler rows for skipped steps.
3. **Interaction.** Use the existing nested disclosure pattern. The history heading, each numbered row and its steps sit at progressively deeper indentation. Enter, Space and click operate the native controls. Keep focus and independent expansion when polling or prepending new rows. Remember user choices for phases, history and item rows in tab-local session storage scoped to the run and surface. Storage failures never block live rendering. Do not store media names or selections there.
4. **Report.** After verification the calendar retains the phase shares, bars and total. **按视频和照片批次查看** combines all attributed intervals for each subject across phases and labels preparation and review separately. Item totals are a second view of the same time. Never add them back to the run total. Unattributed intervals such as general waits, scans and explicit pauses remain in the phase report. Older receipts only show what was measured.
5. **Photos.** Use the claimed grid page, even when claim numbers advance after a pause or only a subset remains. Start billing to the page at the first reported photo action. A grid is one batch regardless of how many photos are in focus. A multi-video example without a specific focus, a photo report without a known page and periods before work begins stay unassigned.

#### Data and recovery

The local coordinator closes an interval whenever its action **or** subject changes. A polling tick alone cannot create another interval. The existing atomic progress receipt keeps phase totals plus an optional active item and chronological closed triples (subject, action, elapsed seconds). Subject keys contain only a kind, ordinal and optional inventory generation. No path, filename, thumbnail or review decision enters this history. Preserve separate attempts at the same action. Use original inventory ordinals for filtered display and audio passes. Close the final recording before processing Live Photo audio. Live Photo preparation counts toward the phase only, including time before the first speech callback. Its item count still advances. A changed inventory during re-preparation starts a distinct numbering generation. A new run starts with a clean clock.

Keep the same run's clock across a restart of preparation. Acknowledging a pause closes the active item and resuming closes the pause interval. An unexpected interruption may leave elapsed time in the last reported activity until a new report arrives. No attempt is made to infer compute time or reconstruct old per-item durations from aggregate totals or rotating diagnostics. Freeze the result at verified completion. Missing history must never block curation or change any decision.

#### Reproduction and release checks

- Run the timing unit tests with three recordings, a repeated action across recording boundaries, a pause, re-entry, an inventory change and consecutive photo pages. Compare the item projection to exclusive phase totals.
- Run the live browser fixtures in Chrome and WebKit. Check order 3 / 2 / 1, keyboard focus, a new item above an expanded record, tab-local restoration, mixed report totals and a verified calendar report from a real photo submission.
- Use a disposable folder with three independent videos and at least 33 eligible stills for a manual check. Open history as the third item runs. Open both preceding items, wait for a refresh and reload the page. Check that the phase timer still advances. After verification compare phase and item views. A warm cache may skip short-lived actions.

### Reading the plan

**整理进度** owns the run clock. Numbered phases sit one level inside it. The current action, both clocks and recent history sit one level deeper beside a short vertical guide. Phase numbers show plan order, not a time estimate. Planned stages are plain text until they have details to reveal. Click anywhere on a disclosure heading or press Enter or Space to toggle it. **展开** and **收起** replace triangular markers. Timing help follows the plan.

If the local service stops responding, preserve the last observed values and mark them **上次报告** until the next successful poll. A connection loss alone cannot establish whether the worker paused. To test this, interrupt only the progress response in a browser fixture, observe the frozen snapshot, then restore the response. Check that expanded history remains open and the active state returns.
