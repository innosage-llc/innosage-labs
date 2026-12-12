# What can Photo Curator do?

Choose **3** in the skill menu to explore these examples without opening a folder.
If you're new, try asking **“How would you choose between two similar travel photos?”** You can ask for an explanation before sharing any media.

Use the established photo workflow on its own. **Video Beta** and **Feedback Beta** are optional. In a mixed folder you can organize photos without preparing video previews. The confirmation defaults to leaving independent clips in place.

**Choose the desk.** Option **1** opens the original photo workbench with basic
video review. Option **4** opens the photo and video workbench · Beta. Use **4**
for the player, everyday moments, sound, timing and export examples below.
Both desks share choices, feedback and recovery. Opening **4** alone does not
run AI or export files. In a mixed folder, switch from photos via **视频 Beta**.
The two entry points and playback were checked with disposable folders in Chrome
and narrow WebKit. Native Windows playback and your own media still need checking.

## Choose a goal

| I want to… | What to try | What was checked | What to check yourself |
| --- | --- | --- | --- |
| Pick the best photo | “Compare these portraits and explain what I'd lose by keeping only one.” Zoom in to compare expressions and focus. | The desk can show recommendations alongside saved choices. | Agreement with your taste is unmeasured. Keep more than one when the expressions tell different stories. |
| Reduce duplicates | “Separate exact copies from similar takes.” | Tests cover identical video copies and keeping an independent choice for each. | Similar photos can show different moments. Check which copy and location you want to keep. |
| Keep a Live Photo together | Play the **LIVE** cover. Choose whether to keep its motion. | Tests cover moving a confirmed pair together and restoring the files. | Check playback on your device. An uncertain pairing needs review. |
| Browse a long recording quickly (Beta) | Click the cover’s play icon to open the muted player. Use **重播精选** to replay picks in order or **全片播放** for the full recording. With no picks, the cover plays a confirmed highlight or short sample. | Playback and seeking were tried in the workbench. Tests include short clips, cuts and variable frame rates. | The sample helps identify the recording. The most meaningful moment might be elsewhere. |
| Find a moment worth replaying (Beta) | Filter **有高光**. A star marks a confirmed highlight in the player. Open **查看详情** on the right to see what changed. | Test clips check whether the sampler captures the frames around a smile or a shared glance. Tests check that supporting frames are ordered in one shot. | The tests supplied the interpretation. How often the assistant finds a moment you care about is unknown. A clip without a highlight can still be worth keeping. |
| Find a use for ordinary clips (Beta) | Ask “找找随手拍里值得留下的细节”. Under **日常发现**, open the player and click a numbered pick to watch one suggestion. **声音亮点** briefly plays a detected rise in volume with sound. | Synthetic checks cover independent suggestions, playback, timing, owner corrections and sustained changes in audio level. | Sampled frames can miss details. Loudness does not identify speech or personal importance. |
| Decide how much to keep (Beta) | Ask “哪些值得整段留，哪些只留几秒？” Try **精选保留**, then click the play icon on a cover. Open **查看详情** for the reasoning and sample times. | Synthetic tests cover action evidence, stale sheets, timing, sequential preview and preserving choices. | Watch the original if context or sound matters. A space estimate assumes only the shorter version at the same average bitrate. |
| Adjust picks and save a video (Beta) | Select a numbered pick. Drag either edge on the original timeline and release to replay. Arrow keys adjust a focused edge by 0.1 seconds. **恢复推荐** resets an edited range. Only your click on **保存精选** exports all current picks for one recording. | Synthetic checks cover saved ranges and MP4 export. Adjustments persist separately for each copy. | Check timing, sound and joins. Each save adds a uniquely named MP4 under **精选视频** and uses extra space. No batch export. |
| Correct a missed moment (Feedback Beta) | Press **C**, drag a range, choose **漏选了**, then say “Process my workbench feedback.” | A browser check covered marking a range, replaying a proposed change and accepting it. Tests also cover rejection, reopening and conflicting edits. | Compare the suggested range with your mark. You decide whether to accept it. For conflicting automatic photo choices, review the filing outcomes and choose whether to sync the checkbox. Manual choices and holds are protected. The skill does not automatically learn a lasting preference. |
| Organize files and undo changes | Review the summary, then use **确认整理** to move files. Use **一键还原** to restore original paths. | Tests on disposable folders cover combined moves, restore and a file changed after scanning. | Check the destination and keep a backup. Restore depends on the files and local records still being available. |

## Example: a family trip

A child runs past the camera. A moment later, two people turn and smile at each other.
A short sample can identify the place. The run may attract the motion detector.
The glance may matter more to you. If the assistant missed it, mark those seconds and
explain what you noticed. A good correction shows the turn and the response, while
leaving your manual keep choice alone.

## How to read the evidence

- **Tests** exercised specific cases on generated or disposable files. **Browser checks** exercised controls in a real browser. Neither measures how often the assistant agrees with you.
- **Unmeasured** means we do not have a reliable estimate. A count of suggested highlights alone cannot tell us how many meaningful moments were missed.
- The local tools find candidates. The assistant needs to inspect actual previews to make visual recommendations. It sees sampled frames and can miss brief changes. It cannot infer a private memory or judge audio from those frames. Optional local sound cues only locate rises in level.
- Adjustments and export run locally without AI and leave originals and keep choices unchanged. The workbench re-encodes picks from the original in time order, with a brief dissolve across gaps and the first audio track when available. Synthetic checks do not establish native Windows, Safari or ChatGPT Web coverage for this workflow.
- Verification baseline [9917ce2](https://github.com/innosage-llc/innosage-labs/tree/9917ce2e5c40f294d42cf220b34cce3715c9f89a/examples/is-photo-curator/tests) ran on macOS. The feedback flow was checked in Chrome and WebKit. Native Safari, Windows and the ChatGPT Web handoff were not verified for that flow.

For more detail, ask how the assistant [compares photos and video moments](curation-guide.md) or [handles feedback](feedback.md).
