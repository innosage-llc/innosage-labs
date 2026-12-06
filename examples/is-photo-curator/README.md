# is-photo-curator

**English** · [简体中文](README.zh-CN.md)

Review photo groups and Live Photos in a local HTML workbench. Choose what
to keep, organize the original files, and restore their original locations
from the same workspace.

## Install or update with your agent

Paste this into a chat with an agent that can run commands on the computer
where you use the skill.

```text
Set up the current InnoSage is-photo-curator on this computer. Follow https://raw.githubusercontent.com/innosage-llc/innosage-labs/main/examples/is-photo-curator/llms.txt to install or update what’s needed, then show me the user manual.
```

The agent checks what is installed, shows the plan, applies it, and verifies
the user manual. The installer places the skill and its bundled runtime in
`~/.agents/skills/is-photo-curator/`. Open the workbench on demand after setup. Photo workspaces, saved selections,
and recovery logs stay in their existing locations during an update.
On Windows, use Git Bash for setup and PowerShell for the workbench launcher.

## User manual

In a fresh local Codex chat, select **`$is-photo-curator`** to show the menu.
You can reply with the option number or ask for either action directly.

| Option | What it does |
| --- | --- |
| **Open the photo workbench** | Opens the local HTML workbench for the selected photo folder. |
| **Update is-photo-curator** | Checks and updates the installed skill and bundled runtime. |

Use a workspace containing the photos to review. On macOS, the workbench
uses Python 3.9 or newer, Swift command-line tools, FFmpeg and ffprobe. The
Windows launcher uses PowerShell and prepares private, hash-verified Python
and media tools on first use on 64-bit Windows. AI recommendations require
the agent to inspect actual previews through its image tools.

Select a photo to zoom in or click a LIVE cover to play its motion clip.
Selections save as you review. Selected photos stay in their original
folders by default. To archive them, enable
**将保留照片归入「保留照片」文件夹** on the review page. On confirmation,
each photo goes into a **保留照片** subfolder in its original folder.
For a workspace you already organized, click **继续调整** to reopen the
review page. Photos marked **待复核** or unavailable for visual review
stay in their current locations.

The workbench can recognize short clips as independent from their
recording metadata. In **截图与视频**, review clips with uncertain types.
If a card offers **标为独立视频**, use it once you've confirmed the clip is
independent. **确认整理** applies changes incrementally, including updating
both local path fields in a Diffusion Studio `assets.yml`. **一键还原**
restores original paths and manifest
contents. Keep the hidden
`.photo-curator` workspace directory, which stores previews, choices and
recovery records. Ordinary model preview inputs follow your agent's enabled
image tools. File operations run on the photo device.

The account-upload and Desktop Commander workflow for ChatGPT Web is in the
[agent setup guide](llms.txt) and [platform reference](skill/is-photo-curator/references/platforms.md).

## Verify with synthetic photos

1. Install into an isolated user skills directory with `bash setup.sh --plan
   --revision REV --skills-dir DIR`, then apply with the same arguments and
   the printed `--expect-plan TOKEN` in place of `--plan`.
2. Open a folder containing copies or synthetic photos, select menu option 1,
   and check that the bundled page opens in the default browser. Review a
   photo, save a choice, and refresh to verify persistence.
3. Confirm organization on the copies, then restore them and verify the
   original paths. Select menu option 2 and verify that setup reports reuse
   for the same revision or update for a newer revision.
4. With an organized test workspace, enable retained-photo archiving and
   mark an ambiguous clip as independent. Confirm that the files stay in
   place until **确认整理**, then check **保留照片** and **独立视频**. For a
   Diffusion Studio workspace, check both `path` and `source` in
   `assets.yml` after confirmation and after restoration.

Verified on macOS with an isolated skill installation and a synthetic JPEG
in Chrome. Fresh install, reuse, update, preview, choice persistence,
organization, and byte-for-byte restoration passed. Native Windows execution
and ChatGPT Web account upload still need end-to-end verification.

This Labs example is based on the supplied Photo Curator V2 skill. The
bundled workbench and journal format are shared across supported platforms.
