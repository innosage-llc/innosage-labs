# Photo Curator v2.1 · Features, Limits & Test Coverage

## Automatic efficiency

PC-15 covers usage sources and gaps. Ordinary submissions can use matching Codex decision records or request counts supplied by a host adapter bound to this run and batch. Direct OpenAI API usage and local estimates work without Codex. PC-10 checks the collapsed summary, details and Help in both languages. If counts cannot be verified and matching material is insufficient for an estimate, the workbench explains why. Partial measurements remain separate from estimates. These numbers do not affect any decision, request or sound setting.

## How AI Reviews Your Folder (15-Second Overview)
1. **Local Prep (0 AI tokens):** Scans your folder on your computer, fingerprints originals, extracts offline EXIF/QuickTime GPS, pairs Apple Live Photos + `.AAE` sidecars, and renders numbered 4×4 contact sheets and video keyframes inside `.photo-curator/v2.1/`.
2. **Guided Batches:** Steps through bounded photo, Live Photo sound, video, and event batches with local checkpoints so large folders pause and resume safely.
3. **Shared Editorial Rubric (`curation-v3`):** Applies the closest-alternative test and 6 controlled `QUALITY` tags for photos, 9-frame Best Moment for Live Photos, 3-frame `before → change → outcome` + full-sentence speech for videos (silence never discards), and `Day → Event → Scene → Moment` grouping.
4. **Python Guardrails:** Blocks skipped photos, unknown quality tags, unverified group/boundary checks, cut-off spoken sentences, under-evidenced highlights, and over-split events before unlocking the workbench — originals stay untouched.

### Safe Two-Mode Sample Try-It-Out (Disposable Temp Folder)
- **0-token pre-verified workbench preview:** `python3 -B ~/.agents/skills/is-photo-curator/scripts/workspace.py sample --mode preview`
- **Clean raw media for a live `$is-photo-curator 1` trial:** `python3 -B ~/.agents/skills/is-photo-curator/scripts/workspace.py sample --mode live`
- Open **核验详情** for coverage and current counts. Follow **查看 AI 如何给出这些建议 →** for the four stages, also available under **帮助** → **AI 是如何给出这些建议的？**.

## What v2.1 Simplifies vs. v1
- **Single Unified Workbench**: Eliminates v1's separate Classic, Split, and Event Beta desks, redundant video review page (`video-review.js`), and cross-desk mode switching.
- **Orthogonal Lenses × Filters**: Combine `[ 按事件 | 相似与重复 | 按时间 ]` with `[ 全部 | 照片 | 视频 | 其他 ]` and `[ 保留 | 待淘汰 | 待复核 ]` — including inside any Single Event Detail.
- **Offline GPS Signal**: Extracts EXIF & QuickTime ISO 6709 GPS locally (zero network calls) to split distinct same-day locations (>1 km apart) inside `按事件`, preparing for v2.1's conditional `按地点` lens.
- **Always-Live Curated Library**: Kept photos, Live Photos, video highlights, and whole clips appear immediately in `精选素材库` without a mandatory `完成本组` gate.
- **Non-Destructive First + Non-Locking Cleanup**:
  - Kept photos, kept videos, held (`待复核`), and unverified clips always stay in place.
  - Explicit cleanup (`清理淘汰素材…`) sends discards either to **OS Trash** (default/recommended) or to a user-deletable **`待清理/`** folder at the workspace root.
  - Deleting `待清理/` manually in Finder/Explorer is handled gracefully without crashing or locking the workbench.

## Windows and sound

Use the [PowerShell launcher](platforms.md) and [audio choices](video-context.md). In the workbench open 声音能力 for model status and separate video and Live Photo coverage. Play **试听「生日快乐」** offline. The bundled example uses a synthetic Mandarin phrase generated with eSpeak NG. Its waveform highlights the middle of three example phrases. Verify copying the prompt leaves the folder switch unchanged. Return after installation and check status with the dialog open. Enable this folder, choose 补充声音分析, then search dialogue or tags and click a matching timestamp. A transcript is a candidate for review. Listening, searching and analysis do not approve deletion. An imported subtitle is not proof of audible speech.

## Privacy & Security Boundaries
- 100% loopback HTTP server (`127.0.0.1`) gated by a per-process random URL token and strict `Origin` header check on POST mutations.
- No files outside the selected workspace root can be read, previewed, trashed, or moved; symlinks and junctions are refused.
- Diagnostics bundles (`导出诊断`) exclude photos, filenames, paths, and chat transcripts. `audio-report.json` records current device capabilities and cumulative workspace attempts by channel, duration and cue counts. It excludes the cue text. AI review may expose selected previews and authorized text to the current assistant.

## Automated Test Suite (`examples/is-photo-curator-v2.1/tests/`)
- `test_promise_contracts.py`: Deterministic Tier 1 executable product-promise suite (`promises/registry.json`, `promises/journeys.json`, end-to-end Hero Fixture golden replay under `.photo-curator/v2.1/`, 7 adversarial negative gates, evidence ledger freshness + privacy redaction, and `run_promise_health.py`).
- `test_v2_1_sample_and_summary.py`: Disposable `workspace.py sample --mode preview|live` isolation, `/workbench` & `/review-help` read-only `review_summary` schema + privacy redaction, and installed-skill `sample` smoke test.
- `test_v2_ui_promises.cjs`: Tier 2 Playwright browser promise spec (`PC-10`, run directly or via `run_promise_health.py --include-ui`) verifying zero console/network errors, `本轮核验摘要`, `帮助` drawer 4-stage explanation + live counts, Hero video visibility, and zero privacy/protocol leaks.
- `test_v2_analysis_motion.cjs` checks PC-13 in the real browser on the Hero fixture. A visible activity marker and repeated inspection gestures accompany fresh reports while progress stays evidence-based. Stalls, pauses, reduced motion and completion stop animation.
- `test_v2_audio_pass.cjs` checks the optional folder audio pass across both tabs with real HTTP guards, reconnect, terminal recovery and synthetic model replies (PC-14).
- `test_v2_1_storage_contract.py`: Single-root `.photo-curator/` + `.photo-curator/v2.1/` storage contract, 4-state v1/v2 transitions, launcher upgrade, sibling slot isolation, and loud future-schema rejection.
- `test_v2_1_rubric_and_guides.py`: Shared `curation-v3` rubric + `quiet-sequences.png`, `QUALITY` observation parity, and reference guide completeness.
- `test_v2_workbench.py`: Unified `/workbench` API, orthogonal lens/media/status model, EXIF/ISO6709 GPS extraction & >1 km event splitting, 3-pass Apple Live Photo pairing (stream tags, `IMG_1234`+`IMG_E1234` shared-UUID pairs, double-stripped timestamp-corroborated `JPG+MP4`, orphan promotion, `.AAE` sidecars), always-live `精选素材库` (including Live badges & playback), soft `已查看 ✓` pacing, inline `标为独立视频` + `设置归属`, and legacy `.photo-curator` active round guard.
- `test_v2_cleanup.py`: Non-locking cleanup in OS Trash mode (test seam) and `待清理/` outbox mode, Live Photo paired + static-only + `.AAE` sidecar atomic companion handling, optional `截图与录屏/` tidy, `cleanup-undo`, and graceful handling when `待清理/` is manually deleted in Finder/Explorer.
- `test_v2_setup_and_manifest.py`: `runtime.sha256` SHA-256 verification, `setup.sh --plan` / install / reuse / local-edit protection, and `SKILL.md` menu parity.
- **Platform Note**: Native macOS `FileManager.trashItem` (`trash.swift`) is typechecked/exercised on macOS; Windows Recycle Bin PowerShell execution is verified by code inspection and platform guard logic rather than live Windows execution when tested on macOS.
