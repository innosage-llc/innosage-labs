# Photo Curator v2 · Curation & Batch Workflow Guide

## 1. Starting a Review Run
- **Smart default (Option 1)**: `python3 -B scripts/workspace.py --root "<FOLDER>" curate --menu 1`
- **Fast photos-only (Option 2)**: `python3 -B scripts/workspace.py --root "<FOLDER>" curate --menu 2`
- **Visual-only (skip local audio cues)**: add `--visual-only`

The command prepares local previews, compiles native helpers on macOS (`preview.swift`, `grids.swift`, `trash.swift`), extracts EXIF/QuickTime timestamps and offline GPS coordinates, and returns a run ID.

## 2. Step-by-Step Verification Loop & Live Progress Animation
Both Option 1 (`--menu 1`) and Option 2 (`--menu 2`) automatically show the live animated robot workbench stage (`?curating=<RUN>`, powered by `activity.js`) with read-only event preview cards while preparing and reviewing batches:

1. Poll & begin the first task immediately after preparation:
   `python3 -B scripts/workspace.py --root "<FOLDER>" curation-step --run "<RUN>" --begin`
2. If a task was not pre-begun, call `curation-begin` **before** inspecting the returned contact sheet / video grid / audio cues so the live animation mirrors the real active batch:
   - Whole photo sheet: `curation-begin --run "<RUN>" --batch <N> --review-step inspect`
   - Comparing two specific grid numbers (e.g. `#3` vs `#1`): `curation-begin --run "<RUN>" --batch <N> --review-step compare --focus 3 1 [--criterion sharpness|expression|framing|light|duplicate|action]`
   - Single photo close-up: `curation-begin --run "<RUN>" --batch <N> --review-step inspect --focus 3`
   - Video batches: pass `--review-step frames|moments|sound|takes|confirm` (report real transitions only — never split batches or add artificial delays purely for animation).
3. Inspect the reported contact sheet / video grid / audio cues directly with your vision tools.
4. Submit decisions and advance atomically to the next batch:
   `python3 -B scripts/workspace.py --root "<FOLDER>" curation-submit --run "<RUN>" --batch <N> <decisions.json> --begin-next`
5. When comparing consecutive short clips or repeated takes of the same pose/scene (including standalone 1–3s Live Photo MP4 exports), group them as same-scene `visual_groups` / `comparisons` so they surface together under **相似与重复** and recommend keeping the best take(s).
6. When event planning is requested (Option 1), inspect `event-plan` JSON (which includes local `gps` cluster summary and timestamps) and submit a complete event plan covering every active photo and independent video.
7. Hand off to the unified workbench once all batches pass verification (the live progress page transitions automatically to `?tab=curate` or `?tab=curate&media=photos`):
   `python3 -B scripts/workspace.py --root "<FOLDER>" open-curated`

## 3. Handling Workbench Feedback & Movie Requests
- **Workbench feedback**: `python3 -B scripts/workspace.py --root "<FOLDER>" feedback ...`
- **Curated Library & Movie Assist**: The `精选素材库` tab is always live. Users can export clean copies (`精选集/<日期 事件名>/`) or render 1080p local movies (`回忆电影`, `精彩集锦`, `原声日记`) at any time without moving originals.
