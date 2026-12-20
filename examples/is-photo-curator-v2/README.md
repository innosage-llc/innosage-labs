# Photo Curator v2 — Unified AI Photo & Video Workbench

**English** · [简体中文](README.zh-CN.md)

**One Folder. One Workbench. Orthogonal Lenses & Filters. Non-Destructive by Default.**

Photo Curator v2 (example `examples/is-photo-curator-v2/`, canonical skill name **`is-photo-curator`**) is a clean-slate redesign of [Photo Curator v1](../is-photo-curator/README.md) that eliminates competing modes ("Classic" vs. "Split" vs. "Event Beta"), redundant video players, mandatory event-completion locks, and the `待删除` / `一键还原` filing trap.

Installing from this example **installs or upgrades `$is-photo-curator` in place** so you keep one canonical skill without duplicate triggers. Any folder with an unfinished legacy v1 round stays recoverable via its local `一键还原.command` (or `.cmd`) launcher.

- [Product promises, user journeys and Windows acceptance checks](docs/product-promises.md)
- **Design Spec**: [docs/unified-workbench-spec.md](docs/unified-workbench-spec.md)
- **Apple Live Photo Guide & Format Contract**: [docs/live-photo.md](docs/live-photo.md)
- **FAQ (Speed, Model Choice, Resume & Safety)**: [docs/faq.md](docs/faq.md)
- **Design System & Wireframes**: Penpot (`Photo Curator · Web Workbench` → `03 · Photo Curator v2 · Unified Workbench`)

## What Changed in v2

1. **One Unified Workbench (Two Top Tabs Only)**:
   - **`选片` (Curate)** — Combine three orthogonal axes freely instead of switching desks:
     - **Organization Lens**: `[ 按事件 | 相似与重复 | 按时间 ]` (extracts EXIF/QuickTime GPS locally to split distinct >1 km locations inside `按事件`; zero network calls).
     - **Media Type Filter**: `[ 全部 | 照片 | 视频 | 其他 ]` (auto-hides empty media types; works identically inside any Single Event Detail so you can view "same event, photo only" or "same event, video only").
     - **Decision Status**: `[ 保留 | 待淘汰 (GB) | 待复核 ]` + `筛选 ▾` + `批量与设置 ▾`.
   - **`精选素材库` (Curated Library)** — Always live! Kept photos, Live Photos, video highlights, and whole clips appear immediately without clicking `完成本组`, ready for **`导出精选集`** or **`✦ 一键成片`** (3 movie styles + one-line brief).
2. **Non-Destructive First + Non-Locking Disk Cleanup**:
   - Kept photos, kept videos, held (`待复核`) items, and unverified clips **always stay in place** (no `保留/` folder shuffle).
   - Clicking **`清理淘汰素材…`** moves **only** discarded items either to:
     - **OS Trash (Default, Recommended)** — macOS Finder Trash (`FileManager.trashItem`) / Windows Recycle Bin. Restore via the operating system before emptying it. Choose the outbox on drives without reliable recycling.
     - **Root `待清理/` Outbox Folder** — A user-deletable staging folder. Deleting `待清理/` in Finder/Explorer syncs cleanly without ever crashing or demanding `一键还原`.
   - Optional checkbox (off by default) to organize screenshots & screen recordings into `截图与录屏/`.
   - Non-locking **`撤销上次清理`** restores files still present in `待清理/` or `截图与录屏/`.
3. **Reliable Apple Live Photo Handling ([docs/live-photo.md](docs/live-photo.md))**:
   - Handles native `HEIC/JPG + MOV`, edited iPhone `IMG_1234` + `IMG_E1234` shared-UUID pairs, `.AAE` adjustment sidecars, stream-level QuickTime tags, tag-stripped `JPG + MP4` exports (timestamp-corroborated), and auto-promotes unpaired playable Live `.MP4`/`.MOV` clips to first-class videos.
   - Preserves Live playback, cover repair, local Live sound warnings (`▶ LIVE · 有原声`), `仅留静图` / `完整实况` toggling, atomic `.AAE` cleanup, and shared-basename Live Photo exports across `选片` and `精选素材库`.
4. **Inline Unverified Clip Promotion**:
   - Unverified short clips appear under `其他` with **`标为独立视频`** and **`设置事件归属`** side-by-side—no bouncing between legacy and beta desks.
5. **Coexistence Guard**:
   - Stores runtime state in `<FOLDER>/.photo-curator-v2/`. If an un-restored v1 round exists in `<FOLDER>/.photo-curator/`, v2 detects it and refuses disk cleanup until you finish or restore that v1 round in v1.

## Install or Update with Your Agent

### Codex or a Compatible Local Agent

Copy this prompt into a chat on the computer holding your photos:

~~~text
Follow the guide below to install or upgrade Photo Curator v2 (skill: is-photo-curator) on this computer. Verify the installation and show me the menu in English.
https://raw.githubusercontent.com/innosage-llc/innosage-labs/main/examples/is-photo-curator-v2/llms.txt
~~~

### Manual Local Launch (From a Cloned Checkout)

```bash
python3 -B examples/is-photo-curator-v2/skill/is-photo-curator/scripts/workspace.py \
  --root /path/to/your-photo-folder open
```

## Prerequisites & Privacy

- **macOS**: Apple Command Line Tools (`swiftc`), Python 3, plus `ffmpeg`/`ffprobe` when folders include videos or Live Photos.
- Optional sound analysis starts off. Open **声音能力** to copy a setup prompt for Codex, verify local components and enable one folder. See [sound setup and recovery](docs/product-promises.md).
- **Windows**: Use Git Bash for installation and the [PowerShell launcher](skill/is-photo-curator/references/platforms.md) for review. With approval, the launcher downloads a private 64-bit runtime. Speech and ambient models are optional.
- **100% Local**: Loopback-only HTTP server (`127.0.0.1`) protected by a per-session random URL token and `Origin` checks. The workbench processes media locally. AI review shares selected previews and authorized text with the assistant.

## Verification

Run the automated test suite from `examples/is-photo-curator-v2/`:

```bash
python3 -B -m unittest discover -s tests -v
```

See [tests/README.md](tests/README.md) and [skill/is-photo-curator/references/features-and-tests.md](skill/is-photo-curator/references/features-and-tests.md) for what is verified and platform boundaries.
