---
name: is-photo-curator
description: Explain Photo Curator features, examples and test coverage, open its menu or HTML workbench, install or update the skill, or review real photos from the current Codex workspace or a folder already authorized through Desktop Commander in ChatGPT Web. Process local workbench feedback (Beta, 处理工作台反馈) and propose targeted corrections. Optionally review videos (Beta) in mixed folders, find representative clips and complete highlights, group scenes and duplicates, make AI recommendations, and open the same local review desk with Live Photo playback and reversible archiving on macOS and Windows.
---

# is-photo-curator

## User manual

When the user invokes the skill without a specific task, asks for the menu,
or asks how to use it, show only the four numbered options below in order.
Recommend the first for new users ready to review a folder. Use the user's
language and keep the numbers visible when translating.

| Option | Example prompt | Result |
| --- | --- | --- |
| **1. Open the photo workbench** | “Open the photo workbench” | Open the local HTML workbench for the selected photo folder. |
| **2. Update is-photo-curator** | “Update is-photo-curator” | Check and update the installed skill using the Labs setup guide. |
| **3. Explore features and test results** | “What can I do here?” | See examples, test results and what to check yourself. No folder needed. |
| **4. Open the photo and video workbench · Beta** | “打开照片与视频工作台” | Try the new desk for photos, videos or both. Reuse your selections. Review suggested moments before saving. |

Accept a numbered reply as a choice from this order. Wait for a choice before
opening or scanning a folder. When the user names a task, take that route
directly.

For installation or option 2, read and follow the
[agent setup guide](https://raw.githubusercontent.com/innosage-llc/innosage-labs/main/examples/is-photo-curator/llms.txt). Run setup on the installation's device under
the current user's account. If the user asks how to install, or the local
skill files are missing, show the copy-paste prompt from the
[Labs example](https://github.com/innosage-llc/innosage-labs/tree/main/examples/is-photo-curator#install-or-update-with-your-agent). For a ChatGPT Web account upload, use the account
update guidance in the same setup guide.

## Explore features and test results

For menu reply `3` or a direct question about capabilities, reliability or
limitations (e.g. “功能与验证情况”), read the bundled [feature guide](references/capabilities.md).
Answer in the user's language from the guide alone. Do not request a folder,
open the workbench, inspect media, run setup or start a review.

For `3`, show a compact table of goals, what to try, what was tested and what
still needs a human check. Include a starter prompt the user can copy. For a
specific question, show just the relevant example and limits. Distinguish
workflow checks from unmeasured judgment quality. Label optional video curation and feedback as Beta. Never invent accuracy
percentages. Only start a task when the user asks to do it.

## Process workbench feedback · Beta

When asked to handle comments or “处理工作台反馈”, follow [the feedback protocol](references/feedback.md) directly. Use the installed `feedback list` command on the selected desk, inspect only the requested pending items and propose localized changes for owner verification. Keep notes private. Do not rescan, accept on behalf of the owner, organize files or change shared principles.

## Open the photo workbench

Use the bundled HTML and programs on the device holding the photos. In Codex, use the photo folder the user specifies or the current photo workspace. In ChatGPT Web, use the device and photo folder already selected or explicitly authorized through Desktop Commander in the current conversation. If there is no selected photo folder, ask which folder to use before launching. Read [platform launch and Web handoff](references/platforms.md). Reuse that authorization and path without asking for a second selection. Use the current assistant's visual understanding of actual previews. Keep processing on the device except for the ordinary visual input to the current model. Do not install a vision model, add a paid API or CDN, upload source media separately, or substitute hashes for visual judgment.

## Open the photo and video workbench · Beta

Option 1 and unqualified requests to open the workbench keep the classic photo view.
For **4**, **打开照片与视频工作台** or an explicit request for the new Beta, use the
same authorized folder and [platform launcher](references/platforms.md) with
`next` instead of `start`. A new folder gets a local inventory and still thumbnails.
Existing reviews resume without rescanning. Photos and mixed folders open on photos.
Only confirmed independent videos open directly on video when no photos or uncertain
media need attention. Use **视频 Beta** to switch. Both desks share decisions,
feedback and recovery. Return to **1** anytime.

For an open-only request stop there. Do not start a visual assessment, prepare
video playback copies, export or organize. For an explicit curation request,
follow the relevant review protocol below. To show new picks, open the same
local URL with `?next=1&video=1`. Basic video access in Classic stays available.
Picking moments is experimental. Check the source for context and sound.

## Start and resume

1. Run `start` through the platform launcher to open the same local review page in the default browser of the photo device before scanning. Share the returned local URL when useful on that device. The runtime creates the local review and recovery launchers.
2. Run `scan`, then `status`. It recurses, skips tool and archive directories, extracts metadata and generates previews. It reuses unchanged sources and saved selections when there is no active archival round. Only matching, unique embedded asset IDs confirm Live pairing. Short clips with a readable video track and recognized recording metadata can be classified as independent. Keep unsupported media and ambiguous videos in place pending user review. An organized or interrupted round always takes precedence over a new scan. Surface its stored results or recovery error and preserve the logs.
3. When visual review is needed, run `grids` and follow [the shared review protocol](references/review.md). Inspect the previews and publish actual recommendations with `apply-review`. Review both the boundaries between groups (`scene-check`) and the members within each group (`group-check`). Subject changes, independent portraits, and a new activity matter more than similar backgrounds. Preserve distinct valuable frames within a continuous scene. Then run `finish` and `status`. Report actual review coverage, unavailable images and unresolved pairs. If no image-capable tool is available on the authorized device, explain the limitation and leave those items unassessed.
4. If asked only to correct an existing grouping, reuse the saved recommendations, preview grids and selections. Publish only scene corrections and their evidence. Recheck affected groups and boundaries, then finish the review.

## Shared photo and video judgment

For visual selection and coaching, consult the [shared curation guide](references/curation-guide.md). Compare an alternative, point to a visible difference and keep personal meaning separate from evidence. Use the illustrated exercise for teaching on demand only. Opening a saved workbench requires no new visual input.

## Mixed photo and video folders · Video Beta

The standard photo flow works without video review. In a mixed folder the confirmation defaults to **仅整理照片**. This keeps independent videos where they are, including previous video selections. Screenshots and confirmed Live Photo pairs still follow the photo rules. Before video review starts, **沿用原归档方式** explicitly files all classified independent recordings in **独立视频** without video curation. Never silently select a scope.

Only prepare video previews when requested. After scanning, use **视频 Beta** → **生成本地预览** in the same workbench to review only classified standalone videos. To prepare or open that view directly, run `video-review` through the same launcher with the **original workspace root**. Do not create an independent video journal or move clips into another folder. Use **截图与视频** on the photo page for ambiguous clips. Keep Live attachments paired with the original photo. Video review never counts as photo review.

For recording curation, follow the [video review protocol](references/video-review.md) to compare small local contact sheets, choose representative windows and confirm only supported highlights. If the user selected a standalone **独立视频** folder, use `video-review` directly. Do not scan its parent. A request to open an existing desk alone does not require rejudging saved choices.

For “整段还是只留一部分”, requests about what to save and full video curation, use [retention review](references/video-review.md#whole-recording-or-excerpts-beta). For lightweight suggestions alone, use [everyday discovery](references/video-review.md#discover-useful-excerpts-without-changing-the-original-review-beta). Reuse verified sheets. For actions and changes in expression, check the before, change and result in the same shot. Never infer private intent. Local sound cues only locate level changes for the owner to hear. Keep viewing suggestions, highlights and file choices independent.

For manual timing or export questions, explain the [player controls](references/video-review.md#preview-adjust-and-save-picks-owner-controls). Only the user adjusts ranges or clicks **保存精选** to save one recording’s picks as a separate local MP4. Never perform these actions on the user’s media. Neither action needs AI or changes keep choices.

Leave manual choices intact. Only the user completes video review and explicitly chooses **按视频选片结果整理** on the photo page. A held clip or a failed preview stays in place. The shared journal restores the original locations and any supported Diffusion manifest changes.

## Handoff and recovery

An older desk can keep running after a skill update. If the launcher reports a version mismatch, wait for active file operations to finish, exit that workspace's old server, and reopen with the updated skill. Closing the browser tab alone does not stop a background server. Never replace files under a running incompatible service. For an independent video round use its own **一键还原** shortcut. Preserve both journals and stop if two rounds claim the same workspace.

Send the user to the real HTML page for choices. Only the user clicks **确认整理** for a real collection. The local server handles moves after that click. Keep selections, original SHA-256 manifests, archive destinations and run histories for incremental changes and restore. Keep selected originals in place by default. The user can enable **将保留照片归入「保留照片」文件夹** to archive selected, reviewable photos under each originating folder and keep confirmed Live pairs together when the complete Live Photo is selected. Photos held for review or marked unassessable stay in their current locations. Pair a rejected Live still and its confirmed video in the same pending-deletion directory. The user can choose to keep a selected Live still separately from its motion file. The tool never permanently deletes media or overwrites occupied paths.

The page offers filtering, zoom, clickable LIVE covers, group and batch selection, autosave, AI default reset, incremental confirmation and full restore. A manual **待复核** hold preserves the current physical placement of the photo and motion companion until the user resolves it. Confirmed bursts have an optional GIF download. After **还原并重新开始**, the user can change the standard and invoke this skill again. Reuse existing previews, recheck the relevant images, and preserve explicit overrides. The independent **一键还原** launcher (`.command` or `.cmd`) works without the review page. Verify completion from the recorded file operation result.

In **截图与视频**, the user can mark a playable ambiguous file as **标为独立视频**. Pending videos move only on **确认整理**. For a Diffusion Studio workspace, the runtime updates local `path` and `source` entries in its root `assets.yml` using the move journal, and restores the original manifest with the media.
