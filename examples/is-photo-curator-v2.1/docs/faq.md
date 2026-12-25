# Photo Curator v2.1 — Frequently Asked Questions (FAQ)

[Back to Photo Curator v2.1](../README.md) · [简体中文](faq.zh-CN.md)

Practical answers on **curation speed & model selection**, **workbench workflow**, **Apple Live Photos & videos**, and **file safety & privacy**.

---

## 1. Speed, Large Folders & Model Selection

### Q1. Why does AI curation feel slow on large folders (200–500+ items), and how do I speed it up right now?

Use **整理进度** to identify the long stage before changing model settings.

| Stage | What to check |
| --- | --- |
| 读取素材 or 准备预览与线索 | Video previews and local transcription can take many minutes. Keep Codex attached. A command yielding control is normal. |
| 等待领取任务 | Check whether the original conversation is still running. See Q3 if it ended. |
| 复核照片与视频 | Review advances with accepted batches. A long conversation is one possible factor. Check submission times, retries and available host metrics before attributing a delay. |

Use Option 1 to start or resume review of any folder. Choose visual-only review when you want to skip sound analysis.

---

### Q2. Should I switch models when progress stalls?

A model change cannot resume a finished turn. Check the saved task and the conversation first. Missing previews, repeated validation failures and local processing times each call for different remedies. A gap between updates alone does not establish a cause.

---

### Q3. How do I resume a review?

Check the last saved batch and remaining count on the progress page. Video and sound preparation can take a few minutes without a new update.

- **The original conversation is still working:** Leave it running. Do not start a second review of the same folder in another conversation.
- **The original conversation ended:** Choose **复制继续选片指令** on the progress page and send it to the assistant for the same folder. Check that it resumes the same review. Saved batches and your choices remain; an unsubmitted batch may need another look. A changed inventory can require a preview refresh.
- **The workbench says local preparation was interrupted (本地准备已中断):** Choose Option 1 for the same folder and keep the existing sound preference.

Refreshing the workbench or changing models cannot restart an ended conversation. [Recovery details and verification steps](product-promises.md#review-continuity).

---

### Q4. How does Photo Curator v2.1 guide AI to make high-quality suggestions?

Photo Curator v2.1 runs a 4-stage pipeline: **Local Prep (0 tokens) → Guided Batches → Shared Editorial Rubric (`curation-v3`) → Python Verification Gates**. Local Python renders numbered contact sheets, video frames, and optional on-device sound cues, then validates photo coverage, controlled `QUALITY` tags, 3-frame video highlights, complete spoken sentences, and event boundaries before unlocking the workbench — while keeping originals untouched. Read [How AI Reviews Your Folder (with real runtime evidence)](how-ai-reviews.md).

---

## 2. Workbench & Workflow Basics

### Q5. Option 1 vs. Option 3 (`只打开`) — which should I choose?

- **Option 1 — Smart folder review (Default):** Auto-adapts to your folder. Curates photos, Live Photos, and videos together into events on mixed folders; runs fast photo dedupe on photo-only folders; runs video review on video-only folders.
- **Option 3 — Open workbench only (`只打开` / `open only`):** Opens the local web workbench immediately without starting a new AI review pass.

---

### Q6. Do I have to finish reviewing every event before exporting or making a movie?

**No.** In v2, **`精选素材库` (Curated Library)** is always live. Every kept photo, Live Photo, video highlight, and whole clip appears immediately — ready for **`导出精选集`** (clean copies grouped by event) or **`✦ 一键成片`** (local 1080p movie) without clicking `完成本组` or moving originals.

---

### Q7. How do I enable sound analysis?

Open **声音能力**, try the synthetic example and copy the setup prompt to Codex. Send it to install missing local components. Return to the panel or expand the device details and choose **重新检查**. If setup is in progress, let it finish. **尚未验证** means the result is unknown. **部分就绪** means one model is available. Enable **本文件夹声音分析** to include sound and time-coded text in future AI review. Choose **补充声音分析** to fill missing results now. With sound off you can still play clips, import SRT/VTT and search saved subtitles. See the [product journeys](product-promises.md).

---

## 3. Apple Live Photos & Videos

### Q8. How are Apple Live Photos and short standalone `.MP4` clips handled?

See the dedicated [Apple Live Photo Guide & Format Contract](live-photo.md) for the complete specification. In short:
- Native **`HEIC/JPG + MOV`**, iPhone-edited shared-UUID pairs (**`IMG_1234.*` + `IMG_E1234.*`**), **`.AAE`** adjustment sidecars, stream-level QuickTime tags, and tag-stripped **`JPG + MP4`** exports (timestamp-corroborated within `≤ 2.5s`) are paired cleanly into a single Live Photo card (`▶ LIVE` / `▶ LIVE · 有原声`).
- Unpaired playable `.MOV`/`.MP4` clips (such as iPhone *"Save as Video"* exports) are automatically promoted to first-class **视频** so they group by Event, Similarity, and Time rather than getting stuck in `其他`.
- Single-file **`.LIVP`** ZIP archives (common from Chinese cloud drives) are planned for v2.1.

---

### Q9. What appears under `其他`?

Only **screenshots**, **screen recordings**, and **unreadable/corrupt media** whose video stream cannot be decoded. If any clip is unverified, you can promote it inline with **`标为独立视频`** and assign it to an event right inside `其他`.

---

## 4. File Safety, Disk Cleanup & Privacy

### Q10. Will Photo Curator move or rename my kept originals? What happens if I delete `待清理/` in Finder/Explorer?

- **Kept originals never move:** Kept photos, kept videos, held (`待复核`) items, and unverified clips always remain at their original paths.
- **Non-locking cleanup (`清理淘汰素材…`):** Moves **only** discarded items (plus paired `.mov` and `.AAE` sidecars — or *only* `.mov` when a kept Live Photo is set to `仅留静图`) to:
  - **OS Trash / Recycle Bin (Default, Recommended):** Recover anytime with macOS *"Put Back"* / Windows Recycle Bin Restore; emptying Trash frees disk space immediately.
  - **Root `待清理/` outbox folder:** Safe to inspect or delete directly in Finder/Explorer. Deleting `待清理/` syncs cleanly with zero errors and never demands `一键还原`.

---

### Q11. Where does v2.1 store its workspace state, and what happens with legacy `.photo-curator` (v1) or `.photo-curator-v2` folders?

Photo Curator v2.1 consolidates all runtime state under one hidden root folder `<FOLDER>/.photo-curator/` using a nested version subfolder `<FOLDER>/.photo-curator/v2.1/` (plus root metadata `<FOLDER>/.photo-curator/manifest.json` and slot metadata `<FOLDER>/.photo-curator/v2.1/storage.json`). Four existing folder states are handled deterministically:

1. **Fresh folder:** Initializes `.photo-curator/manifest.json` and `.photo-curator/v2.1/` cleanly.
2. **Active legacy v1 `.photo-curator/` round (`待删除` / `一键还原.command`):** v2.1 refuses to proceed or run disk cleanup so it cannot conflict with v1's move journal. Finish or restore that legacy round using `<FOLDER>/一键还原.command` (or `.cmd`) first.
3. **Inactive legacy flat v1 `.photo-curator/*` files:** Legacy v1 files stay untouched (v1 never writes `manifest.json`, so there is zero filename collision) while v2.1 runs cleanly inside `.photo-curator/v2.1/`.
4. **Existing top-level `.photo-curator-v2/` folder:** On first open when `.photo-curator/v2.1/` does not exist yet, v2.1 atomically copies compatible v2 reviews, manual selections, holds, video trims, `excluded_ranges`, feedback, events, and local sound artifacts into `.photo-curator/v2.1/` and leaves `.photo-curator-v2/` intact as a backup. Once `.photo-curator/v2.1/` exists, it is authoritative and never re-migrated. Sibling nested slots (such as `.photo-curator/v2/` or `.photo-curator/v3/`) stay completely isolated, and higher incompatible schema versions fail loudly without modifying disk state.

---

### Q12. Is any of my media, audio, or GPS location sent to the cloud?

The assistant sees sampled previews during AI review and may see authorized time-coded text. Model setup downloads software and weights. The workbench server binds strictly to loopback (`127.0.0.1`) with a per-session random URL token and `Origin` header protection. All hashing, thumbnail decoding, offline EXIF/QuickTime GPS extraction, local audio analysis, exports, movie rendering, and cleanup run **100% locally** on your machine.
