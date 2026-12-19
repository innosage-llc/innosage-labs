# Photo Curator — AI photo workbench

**English** · [简体中文](README.zh-CN.md)

> **Maintenance Mode — Use Photo Curator v2 for New Work:**
> This v1 example is now in maintenance mode (data-safety fixes and legacy `.photo-curator` recovery only).
> For the simplified unified workbench (orthogonal Event / Duplicate / Timeline lenses × Photo / Video filters, always-live Curated Library, and non-locking cleanup without the `一键还原` lock), use **[Photo Curator v2 (`is-photo-curator-v2`)](../is-photo-curator-v2/README.md)**.

Let AI handle the first pass of photo selection, while you decide what to keep. Photo Curator is a local-first skill that opens a photo workbench on your computer.

**Curious what it can do?** Ask `$is-photo-curator` for the menu and reply **4**. Explore examples and test results before choosing a folder.

Open **帮助** in the workbench and choose **English** for [pause, resume and reset instructions](docs/review-help.md). Pause analysis before switching models. Use the resume prompt for remaining work or reassess for new advice.

Menu **2** shows [video coverage by event](docs/short-clip-review.md). After a second look at unmatched clips, open **查看未归组** to see the reasons. Use **设置归属** on eligible shorts to choose a same-day event, create one or keep the clip separate. Preview links leave the originals in place.

## Product demo

Chinese · 66 seconds

https://github.com/user-attachments/assets/67809e9b-31e1-48ab-921a-78ef75c1e810

## Install or update with your agent

### Codex or a compatible local agent

Open Codex (or a compatible local agent) on the computer where you want to use Photo Curator. Start a chat, copy the entire prompt below, and send it to the agent. This is a chat prompt, not a terminal command.

~~~text
Follow the guide below to install or update Photo Curator (is-photo-curator) on this computer. Verify the installation and show me the menu in English.
https://raw.githubusercontent.com/innosage-llc/innosage-labs/main/examples/is-photo-curator/llms.txt
~~~

The agent checks the installation, reports its plan, installs or updates the skill, and verifies it. Existing photo workspaces, selections, and recovery records stay where they are.

### ChatGPT Web + Desktop Commander

Connect Desktop Commander to the computer holding your photos. If your ChatGPT account supports custom skill uploads, paste this prompt into a ChatGPT chat:

~~~text
Follow the ChatGPT Web account-upload route in the guide below to package the complete Photo Curator (is-photo-curator) skill ZIP for upload to my account. Show me the menu in English after I upload it.
https://raw.githubusercontent.com/innosage-llc/innosage-labs/main/examples/is-photo-curator/llms.txt
~~~

Upload or replace the skill in your account using the ZIP supplied by the agent. Invoke the skill and authorize the local photo folder through Desktop Commander when opening the workbench. Updates use the same account-upload route.

## What it does

- **Save time:** group similar photos and duplicates; get AI recommendations with reasons.
- **Make choosing easier:** compare and zoom in on photos, change AI selections, and keep more than one photo in a group.
- **Find space-saving opportunities:** play Live Photos, choose to keep only the original still, and review screenshots and independent videos.
- **Organize with confidence:** review changes before moving originals, and restore their original paths when needed.

## Supported platforms

| Where you use the skill | Requirements |
| --- | --- |
| Codex on macOS or 64-bit Windows | Local file and command access |
| Other compatible local agents | Skill installation, local file and command access, and image tools |
| ChatGPT Web on macOS or 64-bit Windows | An account that supports custom skill uploads, Desktop Commander access to the photo device, and image tools |

AI recommendations require the agent to inspect actual photo previews. See [system requirements](#system-requirements) below.

## Quick start

In a fresh local Codex chat, select **$is-photo-curator**. In ChatGPT Web, invoke your uploaded skill. Choose a menu option by number, or ask the agent directly:

| Option | When to choose it | What the AI does |
| --- | --- | --- |
| **1. Automatic photo selection · Classic** | You want to sort photos only | Compares similar shots, recommends the best ones and keeps Live Photos paired |
| **2. Automatic selection by event · Beta** | Trips, gatherings and family memories | Groups photos and videos by date and event, then recommends photos and video highlights |
| **3. Update Skill** | You want the latest features | Checks and updates the Skill on this device |
| **4. Features and test results** | You want to understand the tools and their limits | Shows examples, test results and known limitations |
| **5. Check installed version** | You want to verify your installation | Shows the short commit hash and a GitHub link |

Reply with a number to start, for example `2, organize the Guilin trip folder on my desktop`.

[Features and test results](skill/is-photo-curator/references/capabilities.md) · [Watch your events take shape](docs/live-event-preview.md). Select a media folder and send **`$is-photo-curator 2`**. This starts the same review as “2，帮我按事件筛选这个文件夹”. The assistant prepares previews, compares photos, reviews video and groups events. Repeating the number follows an active review, resumes missing work or opens verified results. You decide when to file originals.

To browse without new AI review, say **“2, open only”**. On a first visit the calendar inventories the folder. **生成本地预览** prepares local playback on demand. You can also add “open only” to 1 or “review photos and videos separately”.

[Resume or diagnose a review](docs/reliable-curation.md). When preparation finishes, the assistant waits for the first inspection report. With no task claimed, the page shows the wait after 30 seconds, offers **复制继续指令** at one minute and suggests diagnostics at two minutes. If the original chat ended, select the same folder and paste the copied instruction. Choose **导出诊断** in the progress page or feedback menu to save a local ZIP. If the page is offline, send `$is-photo-curator export diagnostics`. Inspect it before sharing.

[Live checklist and timing report](docs/live-event-preview.md#live-checklist-and-timing-report). Expand any phase under the assistant. After verification, choose **查看本轮用时报告** on the calendar. Elapsed times include waiting between reports.

[Follow a photo comparison](docs/live-event-preview.md#following-a-photo-comparison). The assistant holds the reported pair in order and looks at each photo in turn. A batch overview shows a contact sheet. The gesture illustrates the comparison and cannot reveal where a model is looking.

[Follow a long video](docs/live-event-preview.md#progress-inside-one-video). The filmstrip shows sampled frames. The timestamp and percentage track the current pass, such as creating the short preview or the full playback copy. When a local pass has no new reading for 30 seconds, the assistant pauses and shows when progress last changed. During agent review, you can see the last reported batch and keep browsing while results arrive.

Switching between Classic (1) and Event Review (2) opens an editable desk. If you already filed originals in the other mode, click **一键还原** on the photo page when prompted. After verification, switch with your saved choices intact. Ask to view results only to browse without restoring.

Option **1** reviews photos. Independent videos remain accessible for manual review. Say **“review photos and videos separately”** for the new player and excerpt controls below. Both views use the same local selections, feedback and recovery history. A new folder gets an inventory and still thumbnails. Mixed folders start on photos. Switch via **视频 Beta**. Confirmed video-only folders start on video. An explicit viewing request skips AI review, video preparation and export. Check suggested moments against the original.

1. **Choose a folder.** Tell the agent which photos to organize. It opens the local workbench and scans the folder.
2. **Review AI suggestions.** Inspect the recommended photos and reasons. Click a photo to zoom in, click a **LIVE** cover to play its motion, or choose to keep only its still image. Change selections freely; your choices save automatically.
3. **Review screenshots and videos.** Use **截图与视频** (Screenshots and videos). If an ambiguous clip is actually a standalone video, choose **标为独立视频** (Mark as standalone video).
4. **Confirm organization.** Click **确认整理** (Confirm organization) to move files. Kept photos stay in their original folders by default. Enable **将保留照片归入「保留照片」文件夹** (Archive kept photos) to group them in a **保留照片** subfolder under each originating folder. Rejected photos go to a pending-deletion folder. Items marked **待复核** (Hold for review) or unavailable for visual review stay in place.
5. **Use the result.** After verification, click **打开精选素材库** (Open curated media library) to browse picks. Choose **继续调整** (Continue adjusting) to edit and confirm another change. Find **一键还原** (Restore) under **更多** (More) to recover original paths.

## Review a library by event (Beta)

Choose **2** to review dates, events and daily snapshots. Smart preview plays selected highlights at 1× and the remaining footage at 8× by default, with sound on. Complete each event, then confirm filing originals into **保留**, **待删除**, **截图**, and **录屏**. Restore an existing Classic round before starting a new Event Review filing round.

The event library stays virtual until you export. Select material across completed events to export a collection or make a local movie. Choose **回忆电影**, **精彩集锦**, or **原声日记**, and optionally add a one-sentence editing brief. See the [Event Review guide](skill/is-photo-curator/references/events.md) and [movie brief guide](skill/is-photo-curator/references/movie-brief.md).

## Choose videos alongside photos (Beta)

**Photos work on their own.** In a mixed folder **仅整理照片** is the default. Independent videos stay put. Screenshots and Live Photos keep their usual behavior. Before starting video review, **沿用原归档方式** can still file all classified recordings under **独立视频** without generating previews.

**Watch the video.** In the new workbench, click the cover to start **智能速览** with sound. Picks play at 1× and everything else at 8× by default. For a slower skim, choose 2× or 4×. Choose **原速播放** to watch the full recording at normal speed or **精选连播** for just the picks. Click a filmstrip frame to jump to that moment. The speaker icon toggles sound.

A star marks a confirmed highlight in the player. The assistant looks for a beginning, a change and an outcome in the same shot. Filter by **有高光**, then open **查看详情** on the right to check the sample times and reasons. Learn the criteria with the [illustrated photo and video guide](skill/is-photo-curator/references/curation-guide.md) (Chinese). Filter personal moments when other kinds of highlights are also present. Optional local Vision face cues on macOS 13+ help choose where to look without identifying people or inferring emotions. Localized change detection also works without Vision.

Try “Compare these videos by event and show me moments worth revisiting.” The local planner works without a model. The current assistant can review small contact sheets to refine the picks. Sparse samples may miss an event. A missing highlight never triggers rejection. Only extra byte-identical copies get automatic discard suggestions.

**Find everyday moments.** Ask the assistant to look for quieter moments worth revisiting, even when a video has no clear highlight. Check the suggested ranges and the reasons under **查看详情**. Press **C** and select a suggestion to comment on it.

**Keep the whole recording or just a few seconds?** The card shows how many excerpts the assistant found under **局部精彩**. Use **保留原片** to decide whether to keep the recording. You can change a suggested range independently of this choice.

**Adjust a pick.** In the player, select a numbered pick and drag either edge of its range on the original timeline. Release to replay it. With an edge focused, use the arrow keys for 0.1-second steps. Adjustments persist for this copy only. Choose **恢复推荐** to reset the edited range.

**Export your picks.** Open **精选素材库** in the mixed workbench, check the clips you want and click **导出精选集**. Each selected range becomes a separate normal-speed MP4 under **精选集**, with source audio when available. The standalone video editor also offers **立即另存** to combine the current picks from one recording into a single MP4 under **精选片段**. These local exports use extra disk space and leave originals and keep choices unchanged.

Open the original folder once and select **视频 Beta**. Choose **生成本地预览** to build filmstrips and seekable previews. This takes time and disk space. Your photo selections stay saved. Confirm a keeper, uncheck an unwanted clip or leave it pending. Use **完成复核，返回照片页** to review the combined counts. To include reviewed videos, choose **按视频选片结果整理** and confirm. Kept videos go to **独立视频**, rejects to **待删除视频** under their respective source folders. Held and unplayable clips stay put. Restore both views from the photo page. Earlier photo-only archive rounds retain their original behavior until restored.

If the old workbench is still running after an update, let any move or restore finish, exit the old local service and reopen with the updated skill. Closing the tab alone may leave it running. For a separate video-only archive, its own restore shortcut works even without the browser.

## Review a specific decision (Feedback Beta)

1. Click **批注** or press **C**. Click an item, the AI reason or a numbered excerpt row. Mark a spot on a photo or pause a video and drag a range. **I** and **O** set the start and end. Replay the range to check it.
2. Choose a quick reaction or write a comment. For a missed moment, use **漏选了** even if there is no highlight. You can select a second item to explain a preference.
3. Save, then tell your agent **“Process the workbench feedback”**. It reviews just those items. Open **反馈 Beta → 待我验证** to compare the original and suggested judgments, replay a proposed interval, accept it or send it back. Reopening preserves the last accepted decision.

If a proposal conflicts with an automatic photo selection, compare both filing outcomes and choose whether to update the checkbox. Feedback becomes read-only during an archive round until restoration. Comments stay in the local workspace. The agent uses relevant notes and selected previews for review. Accepting a recommendation preserves manual choices and never moves the originals. See the [review protocol](skill/is-photo-curator/references/feedback.md).

## How large photo folders are handled

- Scan folders and reuse unchanged file records and previews when eligible.
- Generate local JPEG previews with a longest edge of up to 1,200 px; keep original files untouched.
- Use local SHA-256 and dHash/time signals to find exact duplicates and likely similar-photo or burst candidates.
- Arrange previews into chronological 4×4 contact sheets, with up to 16 photos per sheet, for visual review.
- Let the agent check actual images, group membership, and scene boundaries; keep uncertain photos unassessed rather than guessing.
- Keep the workbench and file operations local. Nothing moves until you confirm, and changes can be restored.

A contact sheet helps batch visual review; it does not guarantee a 16× reduction in model tokens. See [Token usage, caching, and large-folder processing](docs/token-usage-and-caching.md) for the detailed processing explanation, token accounting, measured cache observation, and optimization guidance.

## Token usage and caching: one observed sample

One API Usage dashboard sample associated with the founder's 50-photo test showed the following for the selected December 8, 2026 UTC data point:

| Metric | Observed |
| --- | ---: |
| Input tokens | 2,192,412 |
| **Input cache hits** | **2,049,728 (93.49%)** |
| Cache-write input tokens | 141,994 |
| Uncached input tokens | 690 |
| Output tokens | 10,968 |
| Output cache hits | Not applicable — Prompt Caching reuses input prefixes, not generated output |
| Total tokens | 2,203,380 |

The same API key was used for Skill installation, folder-permission troubleshooting, and the successful workbench run. These figures are an aggregate for that test process, not usage isolated to the 50-photo visual analysis. The 93.49% value is a token-weighted input-cache share, not a guarantee for every run and not the percentage of total task cost saved.

For the detailed explanation and measurement limits, see [Token usage, caching, and large-folder processing](docs/token-usage-and-caching.md).

## Privacy and file safety

- The workbench, preview generation, file moves and recovery records run on the device holding the photos.
- AI recommendations use visual previews through the agent's enabled image tools; those previews may be sent to the model. Local-first does not mean all AI analysis is offline.
- Originals are moved only after you confirm. Photo Curator does not permanently delete media or overwrite occupied paths. Moving files into a pending-deletion folder alone does not free disk space.
- Keep the hidden **.photo-curator** directory in your photo folder; it stores previews, selections and recovery records. You can also use the independent restore launcher if the workbench is closed.

## System requirements

- Local skill setup requires Git and Bash. The managed skill and bundled runtime are installed under **~/.agents/skills/is-photo-curator/**.
- **macOS:** Python 3.9 or newer, Swift command-line tools. Folders with video or Live Photo motion files also need FFmpeg and ffprobe.
- **Windows (64-bit):** use Git Bash for setup and PowerShell for the launcher. On first use the launcher downloads and verifies a private Python/media runtime; it does not require an administrator install or global PATH changes.
- **ChatGPT Web:** the authorized photo device needs the corresponding platform runtime and an image-capable tool for AI review.

For details, see the [agent setup guide](llms.txt), [platform reference](skill/is-photo-curator/references/platforms.md), and [maintainer verification guide](tests/README.md).
