---
name: is-photo-curator
description: Export local diagnostics (导出选片诊断). Start or resume Photo Curator with 1 (Classic photos) or 2 (事件整理 Beta, photos and videos grouped by event and 日常随拍). Say 照片与视频分别筛选 for separate tabs. Use 只打开 to browse. Check the installed version and GitHub commit, show the menu or features and tests, install or update, switch workbenches (切换工作台), or curate media (帮我筛选, 筛好后打开) in Codex or via Desktop Commander on macOS and Windows. Review duplicates, Live Photos, videos and screen recordings with local previews, optional local transcription, timed dialogue, sound and visual evidence. Offer smart playback, audiovisual bookmarks, reversible filing and workbench feedback (处理工作台反馈). Browse 精选素材库, export selections (导出精选集), and create movies (一键成片, 回忆电影, 精彩集锦, 原声日记, 一句话补充, 处理成片要求).
---

# is-photo-curator

The photo, video and highlights views show the original InnoSage mark and wordmark in the local header. The embedded logo requires no network access.

For **处理成片要求** with a 12-character code, go directly to [the open movie dialog](references/movie-brief.md). Use the existing local session. Do not restart it.

## Completion rule · 筛选任务必须跟进到底

- **导出选片诊断 / export diagnostics** only → use the [platform launcher](references/platforms.md) with `diagnostics` on the selected folder and return the local ZIP path. Never launch a review, restart, upload or read chat history for this request.

**Help and explicit pauses · 帮助与暂停**. The workbench Help drawer can request a pause or prepare a new round. A `paused` response is an explicit user stop. Report saved progress and end the current loop, including after an in-flight batch. Do not retry, resume or claim another batch until a new user instruction. A copied resume prompt is that instruction. Check the selected folder with `status` and `curation-next`, then use the requested numbered route below to resume a paused round. Preserve visual-only mode with `--visual-only`. Discard old batch numbers. A reset or model change is never implicit permission to delete workspace files or move originals. See [help and recovery](references/curate.md#帮助与暂停).

**Review loop for 1, 2 and separate review · 不得以「后台会继续」结束筛选**

1. Check recovery and the selected folder. Start the numbered command below once. While the tool returns a process handle, **keep reading that same process**. The local worker prepares evidence only. A timeout or a web page opening calls for a progress update and continued work.
2. After preparation, **immediately call `curation-step --run RUN --begin`** with the actual run ID (claims and begins the first batch in one call). To resume an unfinished review in the same folder, use `curation-next` first to confirm run, desk, scope and audio choice. Never reset, change permissions or start a second worker.
3. **For every task, including a resumed task, use this loop.** Read `task.guide`. Use the same launcher, RUN and `task.number` as N (the sheet page is different).
   - If the previous response did not already include `begin`, **before opening the evidence**, call `curation-begin --run RUN --batch N` as its own operation. View the returned artifact now. Use its numbers directly. Never hand-copy media IDs or wait until submission to report the work.
   - If `independent_review` is true, revisit the evidence for each pending batch. Reuse previews and frames only. Never recycle previous decision files. When `begin` / `curation-begin` returns `review_token`, include that exact string at the top level of the new JSON.
   - Judge the actual evidence. On macOS/POSIX shells call `curation-submit --run RUN --batch N --begin-next -` (JSON on stdin, e.g. via heredoc `<<'EOF'`); on Windows PowerShell or Desktop Commander pass a temp JSON file path (`decisions.json`) with `--begin-next` to commit batch N and begin batch N+1 in one call. For unified `video` batches, inspect the pre-generated sheet(s) in `video.evidence` directly (`grid_image`, optional `extra_image`, and `detail_image` for clips ≤ 12s or `retention_image` for >12s clips). Run `video.context` (`video-context show`) only when `video.context` is present, passing its listed arguments (including `--visual-only` when audio is excluded). Call `video-context detail` only for extra intervals on >12s clips or crops. Submit `decision`, `selection`, and `overview` together per `submission_shape` (using 1-based `D1`, `D2`, ... pick IDs in `overview.moments`). For `events` inspect every short-clip sheet and nearby previews. Link supported matches, create `clip_events` for distinct activities without regular media, or explain each hold. If another events batch follows, open its alternate frames and submit `reuse_events:true` with the returned `recheck_token` and new candidate numbers. Continue until verification. See [events.md](references/events.md#matching-short-clips). For `finish` resolve group and scene checks first and omit the file and `-`. [Payloads and recovery](references/curate.md#执行循环).
   - Legacy/partial video tasks (`visual`, `selection`, `overview`) include `video` and `submission_shape`. Inspect authorized evidence, replace every placeholder with typed judgments per the guide. For `overview` use current pick IDs and times, even when there are zero picks. Never look up a revision or resubmit an accepted selection.
   - `accepted_batch` confirms that batch only. If `begin_error` appears alongside `accepted_batch`, batch N is already saved; resolve `begin_error` and run `task.begin_command` (or `curation-step`) instead of resubmitting batch N. Otherwise **the response already contains the next task (and `begin` when `--begin-next` was passed). Continue immediately** until verified. If busy or recovering a lost response, return to step 2. Never wait for the user between batches.
4. Finish only after fresh verification returns `may_finish=true`, same-run passed verification and zero pending. Respect explicit stops and view-only requests. For genuine blockers report remaining work and a safe recovery action. See [the action loop](references/curate.md#执行循环).

## 筛选并交付 · Curate first

**A bare `1` or `2` starts or resumes intelligent curation.** This includes a number after the skill name, a reply to the menu, or a number with a folder. `2` and `2，帮我按事件筛选这个文件夹` mean exactly the same thing. Use the selected or explicitly authorized media folder. If none is clear, ask for it once. Never infer a media folder from the skill location.

After [switch and recovery checks](#switch-desks--切换工作台), use the [platform launcher](references/platforms.md) and [complete the review](references/curate.md).

- **1** → `curate --menu 1` for Classic photos, including paired Live Photos. Skip independent video review.
- **照片与视频分别筛选** or **review photos and videos separately** → `curate --menu split` for photo and video review on separate tabs.
- **2** → `curate --menu 2` for photos and videos together by event. Verify the live progress view. Never start with an idle calendar, a separate scan or a request to click **生成本地预览**.

A successful launch prepares evidence. Continue through the actual pending AI judgments and verification in this session. Rejoin work in progress. If already verified and unchanged, open the editable result immediately. Never reset choices, move originals or export based on a menu number.

Explicit limits take precedence. **只打开**, **不要分析**, **open only** or a plain request to reopen a desk without a number use the viewing routes below. Respect narrower tasks, recovery and results-only requests. A question about a number or an example is not a selection.

For **帮我筛选**, **筛好后打开**, “curate this folder”, or full photo, video or event selection, use [the complete curation workflow](references/curate.md) first. Run the chosen command once on the authorized device. The combined event Beta shows live, read-only groups during preparation. Users can enlarge photos and play ready clips. During Event Review use the numbered loop above. Report real [photo focus](references/curate.md#照片复核的实时画面) with grid numbers and the [video step](references/curate.md#视频批次) when it changes. Never split batches to animate them. Continue through final verification (the step invokes the same validator as `open-curated`) before editing. Respect the desk the user chose. For equivalent requests by name, use the same numbered routes. For a different explicit scope follow the curation guide. On Classic and separate tabs, keep preparation running in the background and review photos as soon as grids are ready. Continue with actual AI judgments, resolve pending items and check `open-curated` without disturbing a user's active selection. Default to mixed event curation when no desk or scope was specified. Preserve explicit open-only requests, targeted edits and recovery.

## Switch desks · 切换工作台

**A mode switch means editable review.** Apply this before any open-only or numbered route in an existing workspace. Live review is read-only until verification. A filed, read-only calendar cannot fulfill a request to switch. Only explicit “只看结果” requests may use `events --view-results`. Never use that flag to bypass a blocked switch.

1. Check **当前工作台的整理状态** with [the launcher](references/platforms.md) `status` on an existing inventory. For a new folder go straight to the requested route. Check for live work, pending saves and incompatible versions. Rejoin the same review through its numbered command, including during inventory. For a viewing request with an active `event_run`, use `events`. Follow existing work without duplicate processing or competing submissions. Before changing desks finish or safely pause an outstanding review. Wait for filing or restoration to finish. Show recovery options on failure.
2. With `has_current_round`, a missing layout means Classic and `unified-v1` means Event Review. **When changing layouts, even during adjustment, stop before opening the target.** Open or link the current photo page (`start`) and prompt in the user's language. For example, “当前已按经典模式整理。要切换到可编辑的事件整理 Beta，请在照片页点击「一键还原」。本轮原件会回到原位，已保存的选择会保留。核验完成后我会继续切换。” Wait for the owner's click. Never invoke restore, restart, reset selections, or confirm filing yourself. If the owner declines, stay on the current desk.
3. After restoration verify success and recheck `status` for `awaiting_visual_review` with no active round. For an already organized **same-layout** edit, prompt for **继续调整** instead and verify `adjusting`. With no round and no pending writes, proceed directly.
4. Continue the requested numbered review above. For an explicit viewing request use `start` (Classic), `next` (separate tabs), or `events` (event calendar). Verify editability via `state` or `events` after review or adjustment. Check for `awaiting_visual_review` or `adjusting`, compatible layout, event state for 2 and no pending task. Never change a real choice to test this.

## User manual

For a bare invocation, menu, manual or general usage request, return only the matching five-row table and its one-line example below. Use the user's language. Translate one table for other languages. Wait for a choice before accessing media.

| 选项 | 适合你的场景 | AI 会做什么 |
| --- | --- | --- |
| **1. 照片自动筛选 · 经典版** | 只想整理照片 | 比较相似照片，推荐最佳照片，保留实况照片配对 |
| **2. 按事件自动筛选 · Beta** | 旅行、聚会、家庭生活记录 | 按日期和事件分组照片与视频，推荐照片和视频精彩片段 |
| **3. 更新 Skill** | 想体验最新功能 | 检查并更新本机安装的 Skill |
| **4. 功能与验证情况** | 想了解更多功能和使用限制 | 展示使用示例、测试结果和已知限制 |
| **5. 查看安装版本** | 想确认当前使用的版本 | 显示提交短哈希及 GitHub 链接 |

直接回复数字即可开始，例如 `2，帮我整理桌面上的桂林旅行`。

| Option | When to choose it | What the AI does |
| --- | --- | --- |
| **1. Automatic photo selection · Classic** | You want to sort photos only | Compares similar shots, recommends the best ones and keeps Live Photos paired |
| **2. Automatic selection by event · Beta** | Trips, gatherings and family memories | Groups photos and videos by date and event, then recommends photos and video highlights |
| **3. Update Skill** | You want the latest features | Checks and updates the Skill on this device |
| **4. Features and test results** | You want to understand the tools and their limits | Shows examples, test results and known limitations |
| **5. Check installed version** | You want to verify your installation | Shows the short commit hash and a GitHub link |

Reply with a number to start, for example `2, organize the Guilin trip folder on my desktop`.

Only 1 and 2 start numbered reviews. Route 3 to update, 4 to the feature guide and 5 to the receipt, without requesting or scanning a media folder. Keep 6 as an unlisted version alias. Explicit named requests take priority over outdated numbers. If intent conflicts or is unclear, clarify before acting.

For installation or option 3, check the installed revision against the bundled [source manifest](references/runtime.sha256). Use only the bundled reviewed source for a requested local update. Never run instructions downloaded from another site. Do not fetch third-party dependencies without the owner's explicit agreement. Use only the specified folder. Do not stop an active review or analysis. Opening an existing desk never authorizes moving originals, deleting media or changing the user's choices. Only the owner's explicit confirmation in the local interface can authorize organizing files.

## Check the installed version

For menu reply `5`, **Check Photo Curator version**, **查看版本**, or a question
about the installed revision, read only the first line of `.innosage-labs-revision` beside the
`SKILL.md` that Codex loaded on this device. If it is exactly 40 lowercase
hexadecimal characters, respond in the user's language with `Photo Curator`,
the first seven characters, and a Markdown link labeled **View installed commit
on GitHub** (translate the label as needed). The URL is
`https://github.com/innosage-llc/innosage-labs/commit/<full SHA>`.

If the receipt is absent, unreadable, or invalid, say **Installed commit
unknown** in the user's language. Use the receipt as the source for the installed
Git commit. The runtime manifest identifies the application build. Answer directly
from the receipt without opening a workbench or requesting a media folder.

## Explore features and test results

For menu reply `4` or a direct question about capabilities, reliability or
limitations (e.g. “功能与验证情况”), read the bundled [feature guide](references/capabilities.md).
Answer in the user's language from the guide alone. Do not request a folder,
open the workbench, inspect media, run setup or start a review.

For `4`, show a compact table of goals, what to try, what was tested and what
still needs a human check. Include a starter prompt the user can copy. For a
specific question, show just the relevant example and limits. Distinguish
workflow checks from unmeasured judgment quality. Label optional video curation and feedback as Beta. Never invent accuracy
percentages. Only start a task when the user asks to do it.

## Process workbench feedback · Beta

When asked to handle comments or “处理工作台反馈”, follow [the feedback protocol](references/feedback.md) directly. Use the installed `feedback list` command on the selected desk, inspect only the requested pending items and propose localized changes for owner verification. Keep notes private. Do not rescan, accept on behalf of the owner, organize files or change shared principles.

## Open the photo workbench

Use the bundled HTML and programs on the device holding the photos. In Codex, use the photo folder the user specifies or the current photo workspace. In ChatGPT Web, use the device and photo folder already selected or explicitly authorized through Desktop Commander in the current conversation. If there is no selected photo folder, ask which folder to use before launching. Read [platform launch and Web handoff](references/platforms.md). Reuse that authorization and path without asking for a second selection. Use the current assistant's visual understanding of actual previews. Keep processing on the device except for authorized sampled images and the relevant text evidence for the current assistant. Do not install a vision model, add a paid API or CDN, upload source media separately, or substitute hashes for visual judgment.

## Open the photo and video workbench · Beta

For **1，只打开** or a plain request to open the photo desk, use `start`.
For **照片与视频分别筛选，只打开** or **打开照片与视频工作台**, use the
same authorized folder and [platform launcher](references/platforms.md) with
`next` instead of `start`. A new folder gets a local inventory and still thumbnails.
Existing reviews resume without rescanning. Photos and mixed folders open on photos.
Only confirmed independent videos open directly on video when no photos or uncertain
media need attention. Use **视频 Beta** to switch. Both desks share decisions,
feedback and recovery. Return to **1** anytime.

For an open-only visit to the classic or split desk, stop there. Do not start a visual assessment, prepare
video playback copies, export or organize. For an explicit curation request,
follow the relevant review protocol below. To show new picks, open the same
local URL with `?next=1&video=1`. Basic video access in Classic stays available.
Picking moments is experimental. Check the source for context and sound.

## 事件整理 Beta · Calendar

For **2，只打开** or a request just to open the event calendar, follow **Switch desks** and use `events`. Let the launcher show the first inventory. **生成本地预览** on an idle calendar starts local playback preparation only. For **2** use `curate --menu 2` and [review the events](references/events.md) through [verification](references/curate.md). Preserve compatible playback copies and saved choices. Only the owner finishes groups or confirms organization.

## 精选素材库 · Event library

After verified organization, **打开精选素材库** opens the library for that round. **返回整理结果** returns to the summary. For “打开精选素材库” directly, use the same authorized local desk. Keep Event Review grouping with `?next=1&events=1&library=1`, use `?next=1&library=1` for separate photo and video tabs, or `?library=1` for Classic. A visit reads current decisions only. Do not rescan, review, organize, export or change choices to populate the library.

- Include kept photos with a review or an explicit choice, using the still for a Live Photo. Include each current, valid pick from kept videos, including manual additions and trims. For a kept, fully reviewed everyday video with no picks, use **整段可用** only when the whole recording contributes. Set retention to whole with empty picks and explain why. For a verified journey with no important sound or action, mark the [overview](references/video-context.md#5-智能速览) with `"use":"route"`. The library references the entire source once. Only selected journey shots can be sped up during movie creation, across all styles. Leave out held, rejected and unavailable media. No copy is required to use the library.
- Reuse existing video event groups within a day. Match nearby stills by capture time and separate distant activities. These groups are estimates. Video cards show the original filename and recording date and time. Keep inferred filename times, modification times and unknown times labeled as such.
- **导出精选集** and **一键成片** share a selection across events. Only the owner starts an export. **导出精选集** makes a separate copy of each checked still, complete Live pair or whole-source reference, and renders each checked range with its original sound and speed. Find them under **精选集 / 日期 事件名** in the selected root. Previously exported, unchanged copies can be reused. The library depends on the originals. Before moving a folder externally or deleting media, export anything needed separately.
- Search finds whole events. Click a tile to preview. Use the checkboxes or **全选** on an event (includes collapsed tiles). Movie selections stay separate from review and file decisions. The fixed footer counts picks across events, including hidden results. Use **一键成片** in the footer to choose **回忆电影** (piano, dissolves and full excerpts), **精彩集锦** (rhythmic cuts around reviewed moments), or **原声日记** (source sound and nearby photo cutaways). Render only the owner's chosen style, never on entry. See [movie behavior and limits](references/capabilities.md#精选素材库). Keep the source files and desk together.
- **一句话补充** is optional. The desk previews the rules it recognizes. A duration ceiling or a filter can omit items from a movie without changing review choices. For local limits and opt-in planning in this conversation, follow the [movie request guide](references/movie-brief.md).
- Treat the selected excerpts and stills as the complete input set. Use existing review evidence. Never infer dialogue, add unselected context, or alter saved picks to improve a movie. A style change affects the temporary preview only. Switch styles in the open dialog for comparison. **下载 MP4** saves the active 1080p version.
- For linked unresolved clips in event review, provide a visual reason and, when supported, an advisory replay range as described in [the event workflow](references/events.md). These do not classify the file or add it to the movie library.

## Photo review steps within curation

1. Use `curate` for a selection request. Its preparation includes scanning and grids. For viewing an existing desk only, `start` opens the classic photo page without initiating curation.
2. Check `status`. The scan recurses, skips tool and archive directories, extracts metadata and generates previews. It reuses unchanged sources and saved selections when there is no active archival round. Only matching, unique embedded asset IDs confirm Live pairing. Short clips with a readable video track and recognized recording metadata can be classified as independent. Keep unsupported media and ambiguous videos in place pending user review. An organized or interrupted round always takes precedence over a new scan. Surface its stored results or recovery error and preserve the logs.
3. When visual review is needed, run `grids` and follow [the shared review protocol](references/review.md). Inspect the previews and publish actual recommendations with `curation-submit` for guided tasks or `apply-review` for manual adjustments. For confirmed Live Photos, include available local speech and ambience in curation when authorized. Follow [Live evidence](references/review.md#live-photo-sound), compare sounds within each group, and write supported reasons with `video-context review-live`. Missing sound never downgrades a photo. A request to open the desk alone starts no sound analysis. Review both the boundaries between groups (`scene-check`) and the members within each group (`group-check`). Subject changes, independent portraits, and a new activity matter more than similar backgrounds. Preserve distinct valuable frames within a continuous scene. Then run `finish` and `status`. Report actual review coverage, unavailable images and unresolved pairs. If no image-capable tool is available on the authorized device, explain the limitation and leave those items unassessed.
4. If asked only to correct an existing grouping, reuse the saved recommendations, preview grids and selections. Publish only scene corrections and their evidence. Recheck affected groups and boundaries, then finish the review.

## Shared photo and video judgment

For visual selection and coaching, consult the [shared curation guide](references/curation-guide.md). Compare an alternative, point to a visible difference and keep personal meaning separate from evidence. Use the illustrated exercise for teaching on demand only. Opening a saved workbench requires no new visual input.

## Mixed photo and video folders · Video Beta

The standard photo flow works without video review. In a mixed folder the confirmation defaults to **仅整理照片**. This keeps independent videos where they are, including previous video selections. Screenshots and confirmed Live Photo pairs still follow the photo rules. Before video review starts, **保留全部视频** files regular recordings in **保留** and recognized screen recordings in **录屏**. Never silently select a scope.

A full selection request includes preparation. For open-only visits to a new mixed workspace, **视频 Beta · 生成本地预览** explicitly starts local preparation in one click. With local speech already configured, **生成预览并转写对白** also queues missing transcripts on the device. Opening a folder alone never starts new video analysis. An existing event desk can update outdated display copies automatically. Classic and direct video entry offer **生成本地预览**. Use **重新生成预览** for failed items. Check the playable count, not just the page status. Only classified standalone videos enter review. To prepare or open that view directly, run `video-review` through the same launcher with the **original workspace root**. Do not create an independent video journal or move clips into another folder. Use **截图与视频** on the photo page for ambiguous clips. Keep Live attachments paired with the original photo. Video review never counts as photo review.

For recording curation, compare repeated takes within a scene across orientations after reviewing visual and sound evidence. Submit supported same-scene comparisons separately from highlights and preserve all user choices. Follow the [video review protocol](references/video-review.md) to compare small local contact sheets, choose representative windows and confirm only supported highlights. If the user selected a standalone **独立视频** folder, use `video-review` directly. Do not scan its parent. A request to open an existing desk alone does not require rejudging saved choices.

For full video curation, “综合复核”, “精选”, “原声”, screen recordings, or “整段还是只留一部分”, use [combined review](references/video-context.md). Give picture and sound equal consideration. The local analyzer gathers time-coded candidates. Inspect the relevant frames and text and actually write verified recommendations, reasons and tags with `video-context apply` before reporting AI review complete. Look closely at a small or ambiguous subject in the original across neighboring frames. Do not infer personal meaning from volume, motion or OCR. No automatic model downloads. Reuse an existing local model or specified subtitles. If unavailable, continue with supported evidence and state exactly what was missed. Keep the [visual-only protocol](references/video-review.md) available for narrowly scoped visual requests.

On a request to curate video, include recognized dialogue automatically when a local engine or supplied subtitle file is available and speech is in scope. Use automatic language detection without dialect badges or dialect guesses. For a speech-only pass or existing selections, inspect timed lines in context and run `video-context review-speech` as described in [combined review](references/video-context.md). Include only meaningful, reliable moments in the sequence. A valid speech review can recommend none. A reviewed line plays with its original video and audio, once, inside the expanded player. Respect the owner's edits, removals, queued copies and instructions to leave the sequence alone. Pass `--advice-only` for advice without joining. Ask before reading private transcript evidence. For local transcription alone, never read lines or submit a review. All available captions follow playback and can be hidden. **查找对白** or **查找字幕** stays folded until needed for search, playback, manual addition or SRT download. No burnt-in text in copies.

For a combined review, publish the [playback overview](references/video-context.md#5-智能速览) after reviewing the current picks. Cover the entire source including quieter passages and any important context outside the picks. Preserve original decisions. Each Beta card has one cover, a continuous filmstrip and a summary. The cover starts **智能速览** from the beginning. A frame or moment label starts there and continues through the rest of the video. Play current AI and manual picks at 1×. Play everything else at the selected speed (default 8×), including unselected speech. If 8× stalls, only the affected video can fall back to 4× in this view. The player automatically retries a frozen preview once at its last position. Sound starts on and follows the user's mute setting across speed changes. **原速播放** stays at the current position. **精选连播** plays just the chosen intervals. Speed affects viewing only.

On the photo and Beta video pages, the top summary always counts the whole collection for that media type. Click a nonzero decision count to see that category across the folder. Click the active count again to return to all. Use **全部照片** for additional views, including **截图与视频**, **需复核的组** and **实况原声** when available. **待复核** in the summary counts only manual holds. **批量操作** covers all photos, including hidden ones, with actions for selection, Live Photo handling and resetting AI suggestions. **更多** contains photo review strength, the kept-photo archive option, the original folder and recovery actions when available. Open **反馈** for comments or press **C** to annotate.

On the Beta video page, use **全部视频** to filter by decision, content or recommendation. Find dialogue status, transcription when available, **批量分析** and **恢复视频推荐** under **更多**. Reset affects original-file decisions across the workspace.

For manual edits and export questions, explain [the player controls](references/video-review.md#preview-adjust-and-save-picks-owner-controls). **记下这一刻** adds the picture and original sound around the current position. Open the player to adjust ranges directly. Expand **查找对白** for transcript search. On **原片时间轴**, the filmstrip and waveform share a playhead and trim handles. Each colored interval and detail row share a number and reason label. The owner can click the bar or its detail to continue from that point, or drag a range on the waveform, preview it and click **加入精选**, or click **移除** beside a numbered pick. The waveform works without a speech model. Never infer words or importance from its height. Preserve owner edits during later review. In mixed workspaces, **保留原片** controls the original recording. Use **精选素材库 → 导出精选集** for separately chosen files. Never mark boxes, confirm organization or export on the owner's behalf.

Leave manual choices intact. Only the user completes video review and explicitly chooses **按视频选片结果整理** on the photo page. A held clip or a failed preview stays in place. The shared journal restores the original locations and any supported Diffusion manifest changes.

## Handoff and recovery

An older desk can keep running after a skill update. If the launcher reports a version mismatch, wait for active file operations to finish, exit that workspace's old server, and reopen with the updated skill. Closing the browser tab alone does not stop a background server. Never replace files under a running incompatible service. For an independent video round use its own **一键还原** shortcut. Preserve both journals and stop if two rounds claim the same workspace.

Send the user to the real HTML page for choices. Only the user clicks **确认整理** for a real collection. The local server handles moves after that click. Keep selections, original SHA-256 manifests, archive destinations and run histories for incremental changes and restore. For new Event Review confirmations, route photos and videos together under each selected root into **保留** or **待删除**. Place screenshots and recognized screen recordings in **截图** and **录屏**. Leave held, unavailable and unresolved items in place. Preserve recognized Live pairs together unless the owner chooses a static still only, in which case move its motion component into **待删除**. The confirmation summarizes this choice. The Classic workbench keeps its source-folder destinations and optional retained-photo archiving. Restore a Classic round before starting an Event Review filing round. Never automatically export excerpts when filing. Old standalone video rounds and interrupted journals keep their original recovery rules. The tool never permanently deletes media or overwrites occupied paths.

The page offers filtering, zoom, clickable LIVE covers, group and batch selection, autosave, AI default reset, incremental confirmation and full restore. In a photo group, open a photo or **放大封面** and use the previous and next buttons, ← / → keys, or a horizontal swipe to compare the visible photos. Navigation stops at the group boundaries and leaves selections untouched. A manual **待复核** hold preserves the current physical placement of the photo and motion companion until the user resolves it. Confirmed bursts have an optional GIF download. After **还原并重新开始**, the user can change the standard and invoke this skill again. Reuse existing previews, recheck the relevant images, and preserve explicit overrides. The independent **一键还原** launcher (`.command` or `.cmd`) works without the review page. Verify completion from the recorded file operation result.

In **截图与视频**, the user can mark a playable ambiguous file as **标为独立视频**. Pending videos move only on **确认整理**. For a Diffusion Studio workspace, the runtime updates local `path` and `source` entries in its root `assets.yml` using the move journal, and restores the original manifest with the media.
