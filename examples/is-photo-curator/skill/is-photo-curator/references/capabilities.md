# What can Photo Curator do?

Choose **3** in the skill menu to explore these examples without opening a folder.
If you're new, try asking **“How would you choose between two similar travel photos?”** You can ask for an explanation before sharing any media.

Say “帮我筛选这个文件夹” to prepare the selection before entering the desk. The progress page shows local preparation, AI reviews and event grouping. It estimates the current step from completed work. Missing optional audio capabilities are reported separately. Only the finished results open automatically. Say “重新打开” to resume a desk immediately. Explicitly asking for photos only or videos only limits the review.

Use the established photo workflow on its own. **Video Beta** and **Feedback Beta** are optional. In a mixed folder you can organize photos without preparing video previews. The confirmation defaults to leaving independent clips in place.

**Choose the desk.** Option **1** starts or resumes Classic photo selection, including paired Live Photos. Say **“review photos and videos separately”** to start or resume separate tabs. Use this mode
for the player, everyday moments, sound, timing and export examples below.
Both desks share choices, feedback and recovery. Say “照片与视频分别筛选，只打开” for a viewing visit without starting AI review. On that visit, click **视频 Beta · 生成本地预览** on the photo page to generate playback copies locally. This takes time and disk space. Return via **视频 Beta** to use existing previews. During preparation, the video page shows the current stage, counts and an estimate once available. You may switch to photos and return without restarting. The page updates on its own when the task ends. Failed items stay in place. Use **重新生成预览** to retry.
The two entry points and playback were checked with disposable folders in Chrome
and narrow WebKit. Native Windows playback and your own media still need checking.

The photo and Beta video pages show folder-wide totals above the filters. Click a decision count to view that set. Choose **全部照片** to find **实况原声** or **截图与视频**. **批量操作** affects all photos in the folder. Open **更多** for photo settings and recovery. Use **反馈** to annotate or see saved feedback.

## 事件整理 Beta

Choose **2** to start or resume live event curation. Photos, Live Photos and independent videos share a timeline within each event. All comparison groups are expanded. The assistant reviews the evidence, proposes groups and opens verified results. Say “2，只打开” to browse saved or preliminary groups without new judgments. Check time sources, scene boundaries and any private meaning yourself. Group completion and deferral save progress. The event library shows selections from completed events, with a local movie preview on request. The final all-files confirmation is separate. Return to options **1** or **4** for the original desks and recovery.

## 精选素材库

Use the third tab after making selections. Photos and videos keep their own selection pages. The video list shows original filenames, shooting dates and times, and labels any fallback to filename or modification time. The library uses each clip’s start time within its original. It collects reviewed or manually kept photos and the current highlights of kept videos, even without saved excerpt copies. With no cuts, **整段可用** adds a single original-speed reference to a retained, reviewed recording. Pending material, duplicate suggestions and manually cleared picks do not produce whole references. A Live Photo contributes its still.

Click a tile to preview it or use the arrows to move through the event. Search by date, event, filename, tag or description. Results show complete events. Nearby photos can join a video event within 90 seconds. A gap over 10 minutes separates unmatched photos. A gap over 30 minutes or a different date separates recordings in the same video group. Check the grouping when clocks differ.

Check photos, whole videos and individual excerpts in any events. **全选** on the right selects all items in one event including collapsed ones. Clearing the selection affects only the movie. Search and collapsing a group preserve checks until the page is closed or reloaded. Use **一键成片** in the fixed footer. Pick a style to generate one local 1920 × 1080, 30 fps SDR preview. The title overlays the first images with the event and date, or VLOG and the date range across events. Omit file modification times from titles. The duration depends on the selection. There is no fixed 30-second target.

All styles can speed up explicitly reviewed journeys while including their entire route. Check the estimate before preview. Type “保留原速” under **一句话补充** to turn off this treatment. The source, smart skim and saved excerpts keep their own playback behavior.

- **回忆电影** keeps full selected excerpts. Stills drift gently and dissolve into adjacent shots. A local piano score recedes under source sound.
- **精彩集锦** times photo bursts to a rhythmic instrumental. Long, eligible visual-only picks use about four seconds around the reviewed moment. Manual or adjusted cuts, dialogue, ambience and screen highlights keep their selected length. This shortens only the preview. A recorded line missing from the analysis may still be cut.
- **原声日记** uses only the chosen clips’ sound. A selected still immediately following a suitable dialogue clip within the same event and 90 seconds can cover the final 1.6 seconds while audio continues. Manual edits are protected. With no marked dialogue, other sounds still play. For photos alone or known silent clips choose either music style.

**一句话补充** is optional. Try “多留笑脸，节奏轻快，30 秒以内” or “标题叫《池边》，不要配乐”. The desk lists recognized rules and estimates count and duration per style. It uses the selected items and existing descriptions only. A time limit or topic filter can omit items from a movie. No photo or clip selection is modified. Unsupported wording may be ignored in a mixed request. If no rule is recognized, change the request or use **交给 ChatGPT 编排**.

For an optional narrative plan, send the copied **处理成片要求** instruction to the current conversation and leave the window open. The agent can then read the request and selected annotations including event titles, descriptions, tags and clip metadata, without original files or full transcripts. It can choose a subset, order, title, pace, duration and music level. The temporary code expires after 30 minutes or upon cancellation. No additional model installation is required. See the [movie request guide](movie-brief.md).

Use the style buttons below the preview to generate another version or replay a completed one. Each is produced on demand with local FFmpeg using the current selection and existing review metadata. The local render does not call a model, download music or automatically export. Check transitions and speech by ear. **下载 MP4** saves the active version through the browser. Temporary media requires local disk space. Close the dialog to release all its previews. An abandoned preview expires after three minutes without contact. After restarting the desk, use the newly opened page. Keep the source folder and its hidden desk data together.

## Choose a goal

| I want to… | What to try | What was checked | What to check yourself |
| --- | --- | --- | --- |
| Pick the best photo | “Compare these portraits and explain what I'd lose by keeping only one.” Zoom in to compare expressions and focus. | The desk can show recommendations alongside saved choices. | Agreement with your taste is unmeasured. Keep more than one when the expressions tell different stories. |
| Reduce duplicates | “Separate exact copies from similar takes.” | Tests cover identical video copies and keeping an independent choice for each. | Similar photos can show different moments. Check which copy and location you want to keep. |
| Keep a Live Photo together | Play the **LIVE** cover. Choose whether to keep its motion. | Tests cover moving a confirmed pair together and restoring the files. | Check playback on your device. An uncertain pairing needs review. |
| Hear what a Live Photo adds (Beta) | Ask to compare sound and stills. Open **实况原声** and click **听原声**. | Tested local paired-clip transcription, evidence matching, sound-only suggestions and preservation of earlier choices. | Short utterances can be incorrect. The local speech and environment models are optional. A recording without recognized words may still matter. |
| Browse a long recording quickly (Beta) | **智能速览** plays the entire source at variable speed. Current picks play at 1×. Everything else plays at 8× by default, adjustable to 2× or 4×. If 8× stalls the affected video can switch to 4×. A frozen preview automatically retries once in place. **原速播放** keeps the source position. **精选连播** plays just the selected ranges. The cover starts from zero. A frame or label plays from its time through to the end. | Windows browser checks cover playback positions, speed changes and manual mute. | Check moments with special meaning. Speed is for playback only. Sound is on by default. Accelerated speech can be hard to understand. |
| Find a moment worth replaying (Beta) | Choose **有高光** under **全部视频**. A star marks a confirmed highlight in the player. Open **查看详情** on the right to see what changed. | Test clips check whether the sampler captures the frames around a smile or a shared glance. Tests check that supporting frames are ordered in one shot. | The tests supplied the interpretation. How often the assistant finds a moment you care about is unknown. A clip without a highlight can still be worth keeping. |
| Search and save dialogue (Beta) | With a configured local speech engine, prepare previews with dialogue or select **转写对白** under **更多**. Import SRT/VTT under **查看详情**. Expand **查找对白** or **查找字幕** in the player to search, listen, add a line and download SRT. | Synthetic test coverage includes pagination, timestamp conversion, source changes, empty recommendations and manual picks. | Recognition varies. Only a reviewed line can be promoted. Reviewed dialogue enters the sequence once with its video. Protected edits and queued copies are preserved. The expanded player has optional preview captions and a remove action for each pick. |
| Find meaningful sound or pictures (Beta) | Ask “请综合复核视频，结合画面、对白、环境声写回建议和精选”。 Search candidates and picks by text or tag. | Tested subtitles, time alignment, synthetic candidates, close-up evidence and protection of previous choices. | Local candidates need assistant review. Audio model accuracy is unmeasured. A quiet remark may deserve its own pick. |
| Find steps in a screen recording (Beta) | Choose 自动判断 or 录屏, check the UI changes, explanations and outcome. | Checked an actual recording and synthetic UI changes, repeats, subtitles and static periods. | OCR keeps common action words from up to eight candidate windows. It can miss a change. Verify small details from enlarged frames. |
| Decide how much to keep (Beta) | Ask “哪些值得整段留，哪些只留几秒？” Read the overview, then use **智能速览**. Original and excerpt choices are independent. Open **查看详情** for the reasoning and sample times. | Synthetic tests cover action evidence, stale sheets, timing, sequential preview and preserving choices. | Watch the original if context or sound matters. A space estimate assumes only the shorter version at the same average bitrate. |
| Unified timeline (Beta) | Use **记下这一刻** for picture and sound. In the player, match the numbered color labels to their detailed reasons. Click the waveform to listen, drag or select a cue, preview and choose **加入精选**. Click **移除** beside a pick. The last add or removal can be undone. | Synthetic tests cover audio alignment, overlaps, empty selections and undo. | Works without a speech model. Words require speech recognition or subtitles. Removing the last pick clears its copy request. |
| Export a selection | Choose tiles, then **导出精选集** in the footer. | Sample photos, Live pairs, audio cuts, reuse and post-filing exports. | Check the date and event under **精选集**. |
| Correct a missed moment (Feedback Beta) | Press **C**, drag a range, choose **漏选了**, then say “Process my workbench feedback.” | A browser check covered marking a range, replaying a proposed change and accepting it. Tests also cover rejection, reopening and conflicting edits. | Compare the suggested range with your mark. You decide whether to accept it. For conflicting automatic photo choices, review the filing outcomes and choose whether to sync the checkbox. Manual choices and holds are protected. The skill does not automatically learn a lasting preference. |
| Organize files and undo changes | Finish all events and check the final summary. Photos and videos share **保留** or **待删除**. Screenshots and screen recordings are filed separately. | Reversible moves with disposable source files. | Check held items and Live pairs before confirming. |

## Example: a family trip

A child runs past the camera. A moment later, two people turn and smile at each other.
A short sample can identify the place. The run may attract the motion detector.
The glance may matter more to you. If the assistant missed it, mark those seconds and
explain what you noticed. A good correction shows the turn and the response, while
leaving your manual keep choice alone.

## How to read the evidence

- **Tests** exercised specific cases on generated or disposable files. **Browser checks** exercised controls in a real browser. Neither measures how often the assistant agrees with you.
- **Unmeasured** means we do not have a reliable estimate. A count of suggested highlights alone cannot tell us how many meaningful moments were missed.
- The local tools find candidates. The assistant needs to inspect actual previews to make visual recommendations. It sees sampled frames and can miss brief changes. It cannot infer a private memory or judge audio from those frames. Local analysis and AI review have separate statuses. Automatic screen detection and video playback need no audio models. A user-specified SRT or VTT transcript works without downloads. Optional local dialogue recognition uses a compatible existing model or a one-time multilingual model download of about 148 MB plus the program. Ambient classification is separate (about 41 MB including dependencies on the bundled x64 Windows runtime). Each is opt-in. Base-model Cantonese uses Chinese mode and needs an owner check. The assistant can review authorized time-coded text and sampled images. Missing audio recognition is reported and never inferred from loudness.
- Export runs locally. Each selected range is encoded separately from the original, retaining its first audio track when present. Whole recordings are copied at their original speed. Only the owner confirms filing or starts an export.
- Verification baseline [9917ce2](https://github.com/innosage-llc/innosage-labs/tree/9917ce2e5c40f294d42cf220b34cce3715c9f89a/examples/is-photo-curator/tests) ran on macOS. The feedback flow was checked in Chrome and WebKit. Native Safari, Windows and the ChatGPT Web handoff were not verified for that flow.

For more detail, ask how the assistant [compares photos and video moments](curation-guide.md) or [handles feedback](feedback.md).
