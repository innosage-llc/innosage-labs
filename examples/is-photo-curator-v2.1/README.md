# Photo Curator v2.1: AI Photo & Video Workbench

**English** · [简体中文](README.zh-CN.md)

> **Preview & verification track (`v2.1`):** This folder is the active v2.1 preview/verification copy (same `$is-photo-curator` skill name). Looking for the untouched stable release? Use [Photo Curator v2](../is-photo-curator-v2/README.md).

## Pick the photos and moments you want to keep

Took eight versions of the same group photo? Point Photo Curator at a folder of photos, Live Photos and videos. AI helps you compare similar shots and find the best few seconds of a clip. You decide what stays, and the originals stay in place by default.

## Install or Update with Your Agent

### Codex or a Compatible Local Agent

On the Mac or Windows computer holding your photos, paste both lines below into an assistant that can run commands on that computer. **This is a chat prompt, not a terminal command.**

~~~text
Follow the guide below to install or upgrade Photo Curator v2.1 (skill: is-photo-curator) on this computer. Verify the installation and show me the menu in English.
https://raw.githubusercontent.com/innosage-llc/innosage-labs/main/examples/is-photo-curator-v2.1/llms.txt
~~~

Check that the assistant reports the installed v2.1 revision and shows the menu. See [Prerequisites & Privacy](#prerequisites--privacy) for first-time setup.

### ChatGPT Web

Have an assistant with local file access prepare the Skill ZIP using the [v2.1 packaging instructions](llms.txt#L46-L56). In ChatGPT, go to **Skills → Add → Upload from your computer** to upload or replace it. If you don't see Skills, check [OpenAI's Skills help](https://help.openai.com/en/articles/20001066-skills-in-chatgpt).

Uploading adds the skill to your account. It does not grant access to local photos. To open the workbench, connect [Desktop Commander](skill/is-photo-curator/references/platforms.md#chatgpt-web--desktop-commander) on the computer that holds the media and authorize that one folder.

## Your first review

1. Run **`$is-photo-curator`** and choose **1** with a small folder to try. Choose **3** or say “open only” to browse without starting a new AI review.
2. Use the link from the assistant to open the workbench. Compare similar photos, replay Live Photos or preview video highlights, then choose what to keep.
3. Open **Curated Library** (`精选素材库`) to see your picks. Export a copy or make a short movie if you like. Cleaning up rejected items is a separate choice, never part of review or export.

### Resume after an update or a folder access error

Choose **3** to open the workbench. If the folder cannot be listed but the local workspace is available, the read-only recovery page shows what stopped and any saved batch count. In a session that can read the whole folder, choose **1** on that same folder and confirm **take over and resume** if asked. The previous chat must stop. You do not need to reset the review.

### Review everything again

Choose **Help → Reset & Analyze from Scratch…** to apply the current installed v2.1 skill to all eligible originals, including earlier skips and rejects. After an update, reopen the folder with option **3** if the action is missing. Confirm once. The new run permanently discards this folder’s review, manual choices, feedback, edits and review snapshots. Originals, saved exports and Cleanup Undo stay intact. To keep protected edits, choose **Reassess with AI** instead.

The workbench can request a new local Codex chat in Orca for a matching workspace. If prompted, choose **Copy prompt for new chat** and send it in a new local chat for the folder within 15 minutes. The review stays intact until a new worker starts. Follow the new live link in chat. Sound analysis requires the folder’s saved opt-in.

If the chat rejects the prompt, check whether another chat already started the review. Follow that run if it did. Otherwise choose **Get new prompt** on the waiting page, check the folder, confirm, and send the new copy in a new chat. If the page disconnected or you just updated, reopen the same folder with **3** first and return to Help.

### How AI guides every suggestion (4 stages)

`1. Local Prep (0 tokens)` → `2. Guided Batches` → `3. Shared Editorial Rubric (curation-v3)` → `4. Python Verification Gates`

Every suggestion is grounded in real local contact sheets, video frames, and optional on-device sound cues — while originals stay untouched and local Python blocks skipped photos, cut-off speech, or unverified splits. Read [How AI Reviews Your Folder (with real runtime evidence)](docs/how-ai-reviews.md) · [How Events Are Grouped](docs/events.md).

### Check token usage

After a review, check the outcome and current picks under the folder name. **核验详情** opens the evidence. Token efficiency or the reason it’s missing stays visible. Ordinary submissions can use matching Codex decision records or request counts supplied by a host adapter bound to this run and batch. Direct OpenAI API reviews can use the counts returned by the API. Local estimates work without Codex when enough matching material is saved. Open **用量明细**, **用量说明** or Help for details. Reopening a folder needs no new analysis. [How to read the numbers](docs/review-usage.md)

### Try it with a disposable sample (0 tokens or live)

- **Instant 0-token preview** (opens the pre-verified "Sunny Park & Birthday" workbench in a temp folder):
  ~~~bash
  python3 -B ~/.agents/skills/is-photo-curator/scripts/workspace.py sample --mode preview
  ~~~
- **Live assistant trial** (creates clean raw sample media only and prints a ready-to-paste `$is-photo-curator 1` prompt):
  ~~~bash
  python3 -B ~/.agents/skills/is-photo-curator/scripts/workspace.py sample --mode live
  ~~~

## Frequently asked questions

[Review progress stalled?](docs/faq.md#q3-how-do-i-resume-a-review) · [More FAQs](docs/faq.md)

## Prerequisites & Privacy

- **macOS:** Python 3 and Apple Command Line Tools. Videos and Live Photos also need `ffmpeg` and `ffprobe`.
- **Windows:** Use Git Bash to install and the [PowerShell launcher](skill/is-photo-curator/references/platforms.md#windows) to run. The first installation of the private 64-bit runtime needs your approval.
- The workbench processes files on your computer. AI review looks at sampled previews and any text you authorize. Sound analysis is off by default and can be enabled per folder. See [privacy and file safety](docs/faq.md#q12-is-any-of-my-media-audio-or-gps-location-sent-to-the-cloud).

## What Changed in v2

Browse by event, similarity or time in one workbench. You can export from Curated Library without finishing each event first. If you're halfway through a v1 folder, finish or undo that round in the [maintenance-only v1 workbench](../is-photo-curator/README.md) before cleaning up that folder in v2.

[User journeys & Windows checks](docs/product-promises.md) · [Live Photo formats](docs/live-photo.md) · [Workbench specification](docs/unified-workbench-spec.md)

### Manual Local Launch (From a Cloned Checkout)

From the repository root, with the local prerequisites installed, open the workbench without starting an AI review:

~~~bash
python3 -B examples/is-photo-curator-v2.1/skill/is-photo-curator/scripts/workspace.py \
  --root /path/to/your-photo-folder open
~~~

## Verification

Run `python3 -B benchmarks/review.py` from this example for a quick offline review on generated photos. The [advisory benchmark](benchmarks/README.md) separates simulated usage from opt-in Codex measurements and compares matched runs with current main.

From `examples/is-photo-curator-v2.1/` run:

~~~bash
python3 -B -m unittest discover -s tests -v
python3 -B scripts/run_promise_health.py --include-ui
~~~

[Test scope](tests/README.md) · [Platform verification](skill/is-photo-curator/references/features-and-tests.md)
