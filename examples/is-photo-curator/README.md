# Photo Curator — AI photo workbench

**English** · [简体中文](README.zh-CN.md)

Let AI handle the first pass of photo selection, while you decide what to keep. Photo Curator is a local-first skill that opens a photo workbench on your computer.

## Product demo

Chinese · 66 seconds

https://github.com/user-attachments/assets/67809e9b-31e1-48ab-921a-78ef75c1e810

## What it does

- **Save time:** group similar photos and duplicates; get AI recommendations with reasons.
- **Make choosing easier:** compare and zoom in on photos, change AI selections, and keep more than one photo in a group.
- **Find space-saving opportunities:** play Live Photos, choose to keep only the original still, and review screenshots and independent videos.
- **Organize with confidence:** review changes before moving originals, and restore their original paths when needed.

## How large photo folders are handled

Photo Curator keeps scanning, preview generation, the workbench, and file operations on the computer that holds the photos. Visual judgment comes from the current agent's enabled image tool.

1. **Incremental local scan.** The scanner skips hidden folders, its own working data, archive folders, and symlinks. On an eligible rescan, unchanged files can reuse their existing records and previews. It checks file size and modification time, and uses SHA-256 when timestamps have changed.
2. **Lightweight previews.** It creates orientation-corrected JPEG previews with a longest edge of up to 1,200 px and extracts available capture metadata. The original files are not resized or overwritten.
3. **Local duplicate candidates.** SHA-256 identifies byte-identical files. A perceptual difference hash (dHash), together with capture-time proximity, proposes near-duplicate and burst candidates. These are review leads, not final keep/reject decisions.
4. **Batched visual review.** Previews are ordered chronologically into 4×4 contact sheets, with up to 16 photos per sheet. **index.json** maps each numbered cell back to its photo ID and path. The agent reviews actual images and checks both group membership and scene boundaries. If a photo cannot be judged reliably, it can remain for review rather than receiving a guessed decision.
5. **Reversible organization.** Selections and file-operation records are stored locally. Nothing moves until you click **Confirm organization**. Moves can be restored, and Photo Curator does not permanently delete media.

**Token-cost note:** 4×4 sheets make visual review easier to batch, but do not guarantee a 16× reduction in model tokens. Image tokenization and cost depend on the agent, model, image detail, and provider.

Implementation references: [scanner](skill/is-photo-curator/scripts/scan.py), [preview generation](skill/is-photo-curator/scripts/preview.swift), [Windows image processing](skill/is-photo-curator/scripts/portable_images.py), [contact sheets](skill/is-photo-curator/scripts/grids.swift), and [visual review protocol](skill/is-photo-curator/references/review.md).

## Observed API usage (one test window; not a product benchmark)

In one founder-run test window (December 2–8, 2026 UTC), the API Usage dashboard filtered to one API key and **gpt-6.2-sol** showed:

| Metric | Observed |
| --- | ---: |
| Input tokens | 2,192,412 |
| Cached input tokens | 2,049,728 |
| Cached-input share | **93.49%** |
| Cache-write input tokens | 141,994 |
| Uncached input tokens | 690 |
| Output tokens | 10,968 |
| Total tokens | 2,203,380 |

The same API key was used during skill setup, folder-permission troubleshooting, and the successful workbench run. These figures are aggregated across that test window, not isolated to the 50-photo visual analysis. The 93.49% figure is a cached-input share for this sample—not a guaranteed Photo Curator cache-hit rate or a per-run expectation.

API prompt caching is provided by the model provider; Photo Curator does not implement a separate API cache. Actual usage varies with the agent, prompts, model, and provider settings. Check your own API Usage and Spend records for your run.

## Supported platforms

| Where you use the skill | Requirements |
| --- | --- |
| Codex on macOS or 64-bit Windows | Local file and command access |
| Other compatible local agents | Skill installation, local file and command access, and image tools |
| ChatGPT Web on macOS or 64-bit Windows | An account that supports custom skill uploads, Desktop Commander access to the photo device, and image tools |

AI recommendations require the agent to inspect actual photo previews. See [system requirements](#system-requirements) below.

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

## Quick start

In a fresh local Codex chat, select **$is-photo-curator**. In ChatGPT Web, invoke your uploaded skill. Choose a menu option by number, or ask the agent directly:

| Option | What it does |
| --- | --- |
| **1. Open the photo workbench** | Open the workbench for a photo folder in the photo device's browser. Recommended for first use. |
| **2. Update is-photo-curator** | Check and update the installed skill and bundled runtime. |

1. **Choose a folder.** Tell the agent which photos to organize. It opens the local workbench and scans the folder.
2. **Review AI suggestions.** Inspect the recommended photos and reasons. Click a photo to zoom in, click a **LIVE** cover to play its motion, or choose to keep only its still image. Change selections freely; your choices save automatically.
3. **Review screenshots and videos.** Use **截图与视频** (Screenshots and videos). If an ambiguous clip is actually a standalone video, choose **标为独立视频** (Mark as standalone video).
4. **Confirm organization.** Click **确认整理** (Confirm organization) to move files. Kept photos stay in their original folders by default. Enable **将保留照片归入「保留照片」文件夹** (Archive kept photos) to group them in a **保留照片** subfolder under each originating folder. Rejected photos go to a pending-deletion folder. Items marked **待复核** (Hold for review) or unavailable for visual review stay in place.
5. **Adjust or restore.** Click **继续调整** (Continue adjusting) to change selections and confirm the new changes, or **一键还原** (Restore) to restore original paths.

## Privacy and file safety

- The workbench, preview generation, file moves and recovery records run on the device holding the photos.
- AI recommendations use visual previews through the agent's enabled image tools; those previews may be sent to the model. Local-first does not mean all AI analysis is offline.
- Originals are moved only after you confirm. Photo Curator does not permanently delete media or overwrite occupied paths. Moving files into a pending-deletion folder alone does not free disk space.
- Keep the hidden **.photo-curator** directory in your photo folder; it stores previews, selections and recovery records. You can also use the independent restore launcher if the workbench is closed.

## System requirements

- Local skill setup requires Git and Bash. The managed skill and bundled runtime are installed under **~/.agents/skills/is-photo-curator/**.
- **macOS:** Python 3.9 or newer, Swift command-line tools, FFmpeg and ffprobe.
- **Windows (64-bit):** use Git Bash for setup and PowerShell for the launcher. On first use the launcher downloads and verifies a private Python/media runtime; it does not require an administrator install or global PATH changes.
- **ChatGPT Web:** the authorized photo device needs the corresponding platform runtime and an image-capable tool for AI review.

For details, see the [agent setup guide](llms.txt), [platform reference](skill/is-photo-curator/references/platforms.md), and [maintainer verification guide](tests/README.md).
