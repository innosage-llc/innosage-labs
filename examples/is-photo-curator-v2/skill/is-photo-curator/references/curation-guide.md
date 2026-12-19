# Photo Curator v2 · Curation & Batch Workflow Guide

## 1. Starting a Review Run
- **Smart default (Option 1)**: `python3 -B scripts/workspace.py --root "<FOLDER>" curate --menu 1`
- **Fast photos-only (Option 2)**: `python3 -B scripts/workspace.py --root "<FOLDER>" curate --menu 2`
- **Visual-only (skip local audio cues)**: add `--visual-only`

The command prepares local previews, compiles native helpers on macOS (`preview.swift`, `grids.swift`, `trash.swift`), extracts EXIF/QuickTime timestamps and offline GPS coordinates, and returns a run ID.

## 2. Step-by-Step Verification Loop
1. Poll next task:
   `python3 -B scripts/workspace.py --root "<FOLDER>" curation-step --run "<RUN>" --begin`
2. Inspect the reported contact sheet / video grid / audio cues directly with your vision tools.
3. Submit decisions for the claimed batch:
   `python3 -B scripts/workspace.py --root "<FOLDER>" curation-submit --run "<RUN>" --batch <N> <decisions.json> --begin-next`
4. When event planning is requested, inspect `event-plan` JSON (which includes local `gps` cluster summary and timestamps) and submit a complete event plan covering every active photo and independent video.
5. Hand off to the unified workbench once all batches pass verification:
   `python3 -B scripts/workspace.py --root "<FOLDER>" open-curated`

## 3. Handling Workbench Feedback & Movie Requests
- **Workbench feedback**: `python3 -B scripts/workspace.py --root "<FOLDER>" feedback ...`
- **Curated Library & Movie Assist**: The `精选素材库` tab is always live. Users can export clean copies (`精选集/<日期 事件名>/`) or render 1080p local movies (`回忆电影`, `精彩集锦`, `原声日记`) at any time without moving originals.
