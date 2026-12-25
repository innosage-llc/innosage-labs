# Photo Curator v2 · Features, Limits & Test Coverage

## What v2 Simplifies vs. v1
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
- `test_v2_workbench.py`: Unified `/workbench` API, orthogonal lens/media/status model, EXIF/ISO6709 GPS extraction & >1 km event splitting, 3-pass Apple Live Photo pairing (stream tags, `IMG_1234`+`IMG_E1234` shared-UUID pairs, double-stripped timestamp-corroborated `JPG+MP4`, orphan promotion, `.AAE` sidecars), always-live `精选素材库` (including Live badges & playback), soft `已查看 ✓` pacing, inline `标为独立视频` + `设置归属`, and legacy `.photo-curator` active round guard.
- `test_v2_cleanup.py`: Non-locking cleanup in OS Trash mode (test seam) and `待清理/` outbox mode, Live Photo paired + static-only + `.AAE` sidecar atomic companion handling, optional `截图与录屏/` tidy, `cleanup-undo`, and graceful handling when `待清理/` is manually deleted in Finder/Explorer.
- `test_v2_setup_and_manifest.py`: `runtime.sha256` SHA-256 verification, `setup.sh --plan` / install / reuse / local-edit protection, and `SKILL.md` menu parity.
- **Platform Note**: Native macOS `FileManager.trashItem` (`trash.swift`) is typechecked/exercised on macOS; Windows Recycle Bin PowerShell execution is verified by code inspection and platform guard logic rather than live Windows execution when tested on macOS.
