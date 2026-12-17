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
