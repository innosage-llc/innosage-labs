# Watch your events take shape

Choose Event Review Beta and ask Photo Curator to curate a folder. While the local desk prepares the media, browse the groups that are already available. Select a group to enlarge photos or play ready clips. Close the preview to return to the same place. When the checks finish, the desk opens for editing. No original moves until you confirm filing.

## What the assistant shows

- During inventory, groups based on capture time are provisional. A clip may become a Live Photo companion. Groups can split, merge or change their names when the reviewed plan arrives.
- The assistant inspects real local thumbnails. New items, saved recommendations and newly playable videos can animate into the corresponding card. A burst can share one animation. Counts always reflect the latest snapshot.
- When updating old video previews, the existing calendar stays available. A filmstrip indicates work on playback copies. This step preserves previous decisions. It does not request new AI judgments.
- A thumbnail landing in a card represents a change in the virtual view. It never authorizes a file move. Unavailable clips stay pending. Screenshots, screen recordings and uncertain clips retain their separate handling on the review desk.
- Pause motion without pausing the job. Reduced motion and background tabs skip decorative movement. Selecting a group takes precedence over animation.

## Following a live review

For example, ask “帮我用事件整理 Beta 筛选这个文件夹”. Opening option 5 alone resumes the desk without requesting new judgments. During a full Event Review run, an already open calendar follows the run, and option 5, a refresh or a second tab joins it. The file count describes the current step. The cards track recommendations separately from playable previews and your own decisions.

The assistant picks up a local thumbnail when the reported batch changes, uses the magnifier for an individual still and holds two examples when comparing a group. Headphones and a waveform represent audio processing. A filmstrip represents video work. Saved recommendations can trigger a nod and checkmark. A curved flight and a brief count on the destination mark an observed change. When a card is off screen the matching destination appears beside the assistant. Scroll down for a compact progress strip and select it to return. A pause in updates leaves the last known counts visible.

## Engineering contract

The launcher and server read the same curation receipt. Preparation, review, checking, paused and blocked runs keep Event Review read-only. An active filing or recovery journal takes precedence. An old calendar tab cannot submit a new selection or finish a group during the run. A new run supersedes a stale progress page. Preserve the current review if verification finishes with the viewer open. Only a successful `open-curated` publishes ready for a full review.

Use `curation-status --working ID [ID ...]` for the current review batch. The [agent workflow](../skill/is-photo-curator/references/curate.md) describes the protocol. Progress is sampled. Opening a tab establishes a baseline without replaying cached decisions. Rapid updates may combine or skip flights, but counts come from the latest snapshot. There is no per-frame AI request.


Use the existing local progress polls and atomic inventory, review and plan snapshots. Observe published changes by media ID. Do not infer which file an agent is thinking about, manufacture progress on a timer, or split AI batches for animation. Loading the preview cannot mark a group active, change a choice, create another job or publish a plan. Use only local previews and opaque IDs. Keep the regular completion, stale-run and recovery checks. A provisional group can change identity, so resume by a surviving member when possible.

## Acceptance walkthrough

1. Start a fresh mixed review on disposable media. Check the first available groups before analysis ends. Compare counts and inspect a photo without changing the selection or progress journal.
2. Rejoin with menu 5, refresh and open a second calendar tab. Verify the same run ID, no edit controls, a working sticky progress strip and no second scan. Publish a batch and then a new event plan. Check that the cards reconcile, including after a reload. Verify that opening a group never starts a second analysis.
3. Reopen a reviewed folder with older playback copies. Play a ready clip while another is pending. Interrupt the update, verify a retry is available, and check that saved selections and review evidence survive.
4. Complete preparation with a preview open. Keep the preview visible until dismissed, then return to the relevant event. Verify editing and a saved change after reload. Check motion preferences, keyboard dismissal, narrow layouts and tab backgrounding.
5. Measure time to first usable group separately from total processing time. Aim for feedback within two seconds, a first group within ten seconds and cached groups within three on the reference fixture. These are design goals, not completion promises.

## Progress inside one video

The collection counter measures finished items. For a long clip, keep that counter visible and show the current video below the assistant. For example, after two of 25 previews finish, the next clip can show “第 3 条视频 · 正在生成播放预览” and “02:43 / 04:32 · 59%”. The timestamp measures media encoded in this pass. It is not elapsed time or a prediction of total analysis time.

| Local signal | Visible behavior |
| --- | --- |
| File verification and probing | Show the cover while checking the file. Add duration when known. |
| Scene detection | Indicate the search for cuts and quality issues. |
| Frame extraction | Fill the filmstrip with actual completed samples and show the count. Preserve gaps for missing frames. |
| Short preview and full playback copy | Distinguish the two passes. Move the playhead using reported output timestamps and the duration of that pass. |
| Visual analysis | Inspect candidate moments. A local candidate is provisional until reviewed. |
| Speech and ambience | Show the listening animation only for audio work in scope. Skip absent audio. |
| Review and publication | Show reported batches and animate real recommendations. Unlock editing only after verification. |

Use the existing work. Do not decode extra frames, replay cached steps or add model calls for animation. Reuse verified playback and filmstrip assets. The old-preview upgrade must describe playback work without implying a new review. Keep the current step visible while scrolling and respect reduced motion.

For stages without a meaningful fraction, show a label instead of an invented percentage. If the same stage makes no measurable advance for 30 seconds, preserve the last result, stop suggesting forward motion and show how long ago it changed. A repeated timestamp or successful browser poll is not progress. Resume on new evidence. A missed update alone does not mean failure. Show actual failures as needing review and retain the originals. Per-video time estimates and automatic miniature playback are outside this version.

### Verification on disposable media

- Watch an uncached recording long enough to see multiple output timestamps before the collection count advances. Check the playhead, progressive frames, scroll indicator, refresh and reduced motion.
- Compare silent and audio-bearing clips. Check reused previews and a legacy playback refresh. Never show a successful encode for a failed or incomplete file.
- Hold a progress sample past the stale threshold and then advance it. Verify the warning clears. Confirm unchanged choices, recovery records and cache reuse.
