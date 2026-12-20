# Photo Curator v2 — Frequently Asked Questions (FAQ)

Practical answers on **curation speed & model selection**, **workbench workflow**, **Apple Live Photos & videos**, and **file safety & privacy**.

---

## 1. Speed, Large Folders & Model Selection

### Q1. Why does AI curation feel slow on large folders (200–500+ items), and how do I speed it up right now?

On a large folder (for example, 200+ photos across 14 contact-sheet grids plus 15–20 videos), local disk scanning and `ffmpeg` thumbnailing usually take only 1–3 minutes. Almost all remaining wall-clock time comes from **LLM round-trips**, driven by three factors:

1. **Conversation context bloat (often the #1 slowdown):** Reusing one long chat across multiple folders or retries causes conversation history (including previously viewed contact-sheet images and tool outputs) to grow past **300K–400K tokens**. Even with prompt caching, attention over ~400K tokens can make *every single turn* — including a trivial file read or submit command — **2.5×–4× slower** (jumping from ~8–12s/turn to 25–50s/turn).
2. **Total sequential batches:** Photos are reviewed in 4×4 contact sheets (16 photos/grid), followed by scene/group boundary checks, individual video reviews, and event planning. A 400-item mixed folder can require ~70–100 tool turns in Option 1.
3. **Video preparation & audio analysis:** Option 1 prepares browser-safe video previews and, when enabled, local sound cues for eligible recordings.

**Fastest ways to speed up a large folder right now:**
- **Start a fresh chat (or run `/compact`)** before curating a 150+ item folder — or mid-run if turns start taking 20s+. All progress is saved on disk (see Q3), so a fresh chat picks up immediately at full speed.
- **Pick Option 2 (`curate --menu 2`, Fast photos-only)** when you want quick photo/Live Photo dedupe first. Videos remain untouched on disk and can be prepared on demand inside the workbench later.
- **Add `--visual-only`** if you want to skip local speech/ambience audio transcription.

---

### Q2. Would increasing the reasoning level (`Low` → `Medium` / `High`) or switching to a bigger model make curation faster?

Usually **no** — and knowing *why* prevents wasting time and quota:

- **Increasing reasoning level (`Low` → `High`) is usually SLOWER.** Higher reasoning adds hidden thinking tokens to *every* turn — including dozens of routine `read_file` and `curation-submit` calls — without shrinking long-context prefill latency.
  - **Only exception (`Medium` vs `Low`):** On complex **video highlight/overview JSON** or **event-plan** batches, `Medium` reasoning can occasionally finish faster overall than `Low` if `Low` produces malformed JSON or misses required frame IDs (paying +2–4s of thinking avoids a 15–30s validation retry turn). On standard photo contact sheets, `Low` is fastest.
- **Switching to a bigger/frontier model is usually NOT faster per turn.** Larger models generally have higher time-to-first-token (TTFT) and slower token decode speed than fast/flash-tier models. A bigger model only beats a smaller model in total wall-clock time if:
  1. the smaller model's serving tier is temporarily congested or hitting long-context cliffs, **or**
  2. the smaller model is repeatedly failing strict JSON validation and burning extra retry turns.

#### Recommended Model & Workflow Matrix

| Scenario | Best Choice | Why |
| --- | --- | --- |
| **Large folder (150–500+ items)** | **Fresh chat** + **Fast/Flash-tier model @ `Low`–`Medium`** | Keeps context `<100K` (~8–12s/turn instead of 30–50s/turn). |
| **Photos-only dedupe** | **Option 2** + **Fast model @ `Low`** | 4×4 contact-sheet review is visual and concise; `Low` avoids thinking overhead. |
| **Mixed folder with many videos** | **Fresh chat** + **Fast/Medium model @ `Medium`** | Prevents schema retries on video `decision`/`selection`/`overview` JSON without `High` latency. |
| **Avoid** | **Reusing a 300K+ token chat** or **`High` reasoning** | Bloated chats multiply *every* turn by 2.5–4×; `High` reasoning adds wasted thinking to routine tool calls. |

---

### Q3. Can I stop, run `/compact`, open a new chat, or switch models mid-run without losing progress?

**Yes — 100% resumable.** Photo Curator v2 persists every scan, thumbnail, preview, and accepted batch inside `<FOLDER>/.photo-curator-v2/` (`scan-v4.json` and `curation-progress.json`).

If a long chat slows down at batch 5/14:
1. Stop the slow chat (or run `/compact`).
2. Open a **new chat** (optionally switching model or reasoning level).
3. Ask the agent to resume curation on the same folder (e.g. `is-photo-curator resume 1`).

The agent skips already-completed scans and batches and resumes cleanly from batch 5/14 with a fresh, fast context window.

---

### Q4. How does Photo Curator v2 minimize agent round-trips?

`curation-submit` accepts decisions JSON directly on standard input via `-` (or `--stdin`), paired with `--begin-next`:

```bash
python3 -B scripts/workspace.py --root "<FOLDER>" \
  curation-submit --run "<RUN>" --batch 1 - --begin-next <<'JSON'
{"decisions":[...]}
JSON
```

This collapses `write_file(b1.json)` + `run_command(curation-submit ...)` into **one tool turn**, reducing every photo and video batch from **3 LLM turns → 2 LLM turns (~33% faster across every model)** with zero loss in accuracy.

---

## 2. Workbench & Workflow Basics

### Q5. Option 1 vs. Option 2 vs. Option 3 (`只打开`) — which should I choose?

- **Option 1 — Smart folder review (Default):** Auto-adapts to your folder. Curates photos, Live Photos, and videos together into events on mixed folders; runs fast photo dedupe on photo-only folders; runs video review on video-only folders.
- **Option 2 — Fast photos-only review:** Curates only photos and Live Photos and opens the workbench filtered to **照片**. Ideal for mixed folders when you don't want to wait for video transcoding — videos stay untouched and can be prepared on demand anytime.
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

### Q11. Why did cleanup warn that a legacy `.photo-curator` (v1) round is active?

Photo Curator v2 isolates its state in `<FOLDER>/.photo-curator-v2/`. If the folder still contains an unfinished v1 filing round inside `<FOLDER>/.photo-curator/`, v2 refuses disk cleanup so it cannot conflict with v1's move journal. Finish or restore that legacy round using the folder's v1 `一键还原.command` (or `.cmd`) first.

---

### Q12. Is any of my media, audio, or GPS location sent to the cloud?

The assistant sees sampled previews during AI review and may see authorized time-coded text. Model setup downloads software and weights. The workbench server binds strictly to loopback (`127.0.0.1`) with a per-session random URL token and `Origin` header protection. All hashing, thumbnail decoding, offline EXIF/QuickTime GPS extraction, local audio analysis, exports, movie rendering, and cleanup run **100% locally** on your machine.
