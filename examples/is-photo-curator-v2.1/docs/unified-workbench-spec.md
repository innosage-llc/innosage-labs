# Product & UX Specification: `is-photo-curator-v2` (Unified Workbench)

- **Status**: Approved Direction (v2.2 — Orthogonal Lens × Media × Status) — Final Spec & Penpot Sign-Off
- **Target Example**: `innosage-labs/examples/is-photo-curator-v2/` (v2 baseline; active v2.1 preview copy lives in `innosage-labs/examples/is-photo-curator-v2.1/`)
- **Legacy Example Status**: `innosage-labs/examples/is-photo-curator/` enters **Maintenance Mode** (security/data-safety bug fixes and legacy journal restoration only; no new UX modes or feature additions)
- **Penpot Design Page**: `Photo Curator · Web Workbench` → `03 · Photo Curator v2 · Unified Workbench`
- **Audited Baseline**: `innosage-labs` commit `b860aef70a1d26edc7af4731b44170f1e93c255f`

---

## 1. Product Problem & North-Star Mental Model

### Why v1 Confused Users
Our source audit of `is-photo-curator` (`b860aef`) found **3 CLI desks** (`classic`, `split`, `events`), **5+ web surfaces**, **3 header titles**, **2 video players behind the same tab label** (`video-review.js` vs. `next-video.js`), **2 Curated Library behaviors**, and **2 incompatible on-disk folder layouts**—all mutating one shared workspace state.

### v2 North-Star Mental Model
> **One Folder. One Workbench. Orthogonal Lenses & Filters (Not Competing Modes). Non-Destructive by Default.**

```text
  [1. 选片 (Curate: Lens × Media × Status)]  ──▶  [2. 精选素材库 (Export & Movie)]   (Primary, originals untouched)
                       │
                       └──▶  [可选：清理淘汰素材 (Clean Up Disk)]                     (Optional, keepers stay in place)
```

No "Classic / 原版 / Split / Event Beta" concepts exist anywhere in the UI, URLs, help drawer, or user-facing docs.

---

## 2. Core Product Decisions

### Decision 1: Three Orthogonal Axes Inside `选片`
Instead of mixing "Event" and "Photo/Video" into mutually exclusive modes, `选片` separates three clean, compatible controls:

1. **Axis 1 — Organization Lens (`怎么组织`)** at Folder Level:
   - **`按事件`** *(Default for mixed/trip folders)*: Events & days are first-class citizens (`遇龙河竹筏漂流`, `西街晚餐与夜景`, `日常随拍`), powered by time, visual continuity, and (in v2.0) locally extracted GPS coordinates as a silent clustering signal.
   - **`相似与重复`** *(Focused dedupe & best-shot view)*: Surfaces only duplicate/near-duplicate/burst photo groups (`exact`, `near`, `burst_candidate`) and repeated video takes (`exact`, `similar`) across the folder so users can cut junk fast. Explicitly displays subset context (e.g., `仅显示需对比去重的 20 张照片 · 其余 28 张无重复默认保留`).
   - **`按时间`** *(Flat chronological timeline by date)*: Replaces v1 Classic's flat photo/video roll and eliminates algorithm jargon ("时间集中度").
   - **`按地点` *(v2.1 Roadmap — Conditional)***: Appears dynamically between `相似与重复` and `按时间` **only** when ≥2 distinct local GPS clusters exist in the folder (avoiding dead tabs on DSLR/WeChat/single-place folders and respecting local-first privacy with offline clustering/gazetteer rather than cloud reverse-geocoding).
2. **Axis 2 — Media Type Filter (`看哪类素材`)** — Compatible with EVERY lens AND inside any single event:
   - **`[ 全部 | 照片 | 视频 | 其他 ]`** (`其他` = screenshots, screen recordings, and `video_unverified` clips with inline `标为独立视频` + `设置事件归属`).
   - **Auto-hide empty types**: If a folder has 0 videos, `视频` is hidden; if 0 screenshots/unverified clips, `其他` is hidden. If only 1 media type exists, the media switcher collapses completely.
3. **Axis 3 — Decision Status & Smart Filters (`看什么状态`)**:
   - Clickable folder-wide (or event-scoped) pills: **`● 保留`** · **`● 待淘汰 (X.X GB)`** · **`● 待复核`**.
   - Specialized attribute filters tucked neatly into **`筛选 ▾`** (`实况原声`, `视频高光`, `需复核的组`, `用户已修改`, `无法分析`), showing dismissible chips only when active.

#### Auto-Expand & Single-Event Consistency
- [Day → Event → Scene → Moment](events.md) defines activity boundaries, daily snapshot destinations, scene navigation and reversible same-day edits.
- **Multi-event folder, `按事件` + `全部` (unfiltered)**: Displays calm **Event Summary Cards** by date. Clicking any card enters **Single Event Detail**.
- **Single Event Detail (`遇龙河竹筏漂流`)**: Left lens smoothly becomes `‹ 返回事件列表  遇龙河竹筏漂流  已查看 ✓`, while the **exact same Media Type filter (`[ 全部 21 | 照片 18 | 视频 3 ]`)** and **Status pills (`保留 / 待淘汰 / 待复核`)** stay locked in place—directly delivering **"same event (all)"**, **"same event, photo only"**, and **"same event, video only"**.
- **Filtered across events (`按事件` + `照片` / `视频` / `待淘汰` / `待复核`) OR single-event / photo-only folder**: Auto-expands matching items inline under collapsible Event Section Headers so users act immediately without clicking through every card.

### Decision 2: Soft Event Pacing (`已查看 ✓`), Never a Hard Gate
- Replacing v1's mandatory `完成本组` gate with an **optional progress toggle (`已查看 ✓` / `稍后处理`)** + `下一事件 →`:
  - **`精选素材库` is always live**: Kept photos and video picks appear immediately without requiring `完成本组`.
  - **`清理淘汰素材` is always accessible**, safeguarded by a pre-cleanup summary (noting any unviewed events) and a 1-click **`← 先检查这 N 项`** jump straight to the `待淘汰` audit view.

### Decision 3: Non-Destructive First + Clean Two-Outcome File Model (No `一键还原` Trap)
- **v1 Problem**: Moving kept files into `保留/` disrupted folder trees, locked the workbench into `organized` state (requiring `一键还原` to switch), and crashed `reconcile.verify()` with `operation_failed` whenever a user deleted `待删除` in Finder to free space.
- **v2 Model**:
  1. **Always-Live Non-Destructive Workbench**: Curation, `精选素材库`, **`导出精选集`** (clean copies grouped by `日期 事件名` under `精选集/`), and **`一键成片`** never move originals and never lock the workbench.
  2. **Explicit Disk Cleanup (`清理淘汰素材…`)**:
     - **Kept photos & kept videos stay in place** (preserves original subfolder structure).
     - **Held (`待复核`) & unverified clips stay in place**.
     - **Discarded items (`待淘汰`)** — user chooses between:
       - **Default (Recommended): `移入系统废纸篓`** (macOS Trash via `FileManager.trashItem` / Windows Recycle Bin via `RecycleOption.SendToRecycleBin`). Native OS "Put Back / Restore", emptying Trash truly reclaims space, zero leftover folders, zero `一键还原` lock-in.
       - **Alternative: `移入根目录「待清理」文件夹`** — treated as a user-deletable outbox; deleting `待清理` in Finder/Explorer gracefully marks those items cleared without crashing workspace audit.
     - **Optional checkbox (off by default)**: `将截图 (N) 与录屏 (M) 整理到根目录「截图与录屏」`.
     - **Non-locking `撤销上次清理`** lives under `批量与设置 ▾` for staging-folder / tidy moves while files remain present.

---

## 3. Information Architecture & Web App Navigation

### Sticky Header (64px, Identical Everywhere)
- **Left**: InnoSage mark + wordmark + `|` + **`选片台`**
- **Primary Tabs (2)**: **`选片`** | **`精选素材库 38`**
- **Utility Cluster**: **`● 声音能力 (optional) · 安装中 / 验证中 / 尚未验证 / 部分就绪 / 已就绪 / 需要修复`** · **`反馈 ▾`** · **`帮助`**

### Unified Two-Bar Control System Inside `选片`

```text
Folder Level:
  Row 1: 桂林阳朔周末游  已自动保存 · 原件未移动
  Row 2 (Lens & Media): [ 按事件 3 | 相似与重复 8组 | 按时间 ]       [ 全部 54 | 照片 48 | 视频 6 | 其他 5 ]
  Row 3 (Audit & Tools): ● 保留 38   ● 待淘汰 14 · 1.1 GB   ● 待复核 2        [ 搜索 ]  [ 筛选 ▾ ]  [ 批量与设置 ▾ ]

Single Event Level:
  Row 1: ‹ 返回事件列表  遇龙河竹筏漂流  已查看 ✓  09:20–11:05        [ 全部 21 | 照片 18 | 视频 3 ]
  Row 2 (Audit & Tools): ● 保留 15   ● 待淘汰 6   ● 待复核 0                  [ 搜索 ]  [ 筛选 ▾ ]  [ 本事件批量 ▾ ]
```

*(At folder level on desktop ≥1100px, Folder Title + Lenses + Media Filter can share clean 2-bar visual density so content begins high above the fold.)*

---

## 4. Clean URL & Route Contract

| Surface | v2 Clean URL |
|---|---|
| Folder Curation (any lens × media × status) | `/?tab=curate&group=events\|duplicates\|time&media=all\|photos\|videos\|other&status=all\|keep\|discard\|hold` |
| Single Event Detail (mixed / photo-only / video-only) | `/?tab=curate&event=<key>&media=all\|photos\|videos&status=all\|keep\|discard\|hold` |
| Unified Live Curated Library | `/?tab=library` (optional `&focus=<eventKey>`) |
| Live Curation Progress | `/?curating=<run>` (auto-opens `/?tab=curate` on verification) |

---

## 5. Complete v1 → v2 Feature Parity Matrix

| v1 Feature | v2 Home | Notes / Improvement |
|---|---|---|
| Event cards, `日常随拍`, AI story summary, creative ideas | `选片 → 按事件` | Default hero; v2.0 adds local GPS as silent clustering signal |
| Event mixed timeline (photos + Live + videos + cross-media advice) | `选片 → 单事件详情` | Scoped `[ 全部 / 照片 / 视频 ]` filter right inside event |
| Duplicate/burst comparison (`相似组 N`, `下载连拍 GIF`, repeated video takes) | `选片 → 相似与重复` + `按时间` + Event Detail | First-class dedupe lens for photos & videos alike |
| Short-clip matching (`关联短片` + `设置归属`) + `标为独立视频` | `选片 → 其他` & Event Detail | Inline `标为独立视频` right beside `设置归属` — kills `到原版确认类型` |
| Flat photo/video rolls, Live `实况原声`, review strength, batch ops | `按时间` / `筛选 ▾` / `批量与设置 ▾` | Accessible from any lens without switching desks |
| Smart Skim (`智能速览` 1×/8×), waveform, dialogue search, SRT import | `视频` filter & Event Detail | Legacy `video-review.js` deleted; only `next-video.js` remains |
| Curated Library, `导出精选集`, `一键成片` (3 styles + `一句话补充` + ChatGPT 编排) | `精选素材库` tab | Always live (no `完成本组` gate); AI event titles with time fallback |
| Annotations & feedback (`反馈` / `C`) | Header `反馈` | Deep links stay in unified `?tab=curate&...` routes |
| Help drawer (pause, resume, model switch, reassess, diagnostics) | Header `帮助` | Drops "Switch Classic vs. Event" section |
| Audio capability discovery banner & modal | Header `声音能力` pill | Always-visible synthetic waveform and highlighted phrase, setup or backfill action, clickable real results, collapsed configuration and channel counts, one folder checkbox. See [review states and playback](product-promises.md) |

---

## 6. Simplified Chat / Skill Entry (`is-photo-curator-v2/SKILL.md`)

| Option | When to choose | What AI does |
|---|---|---|
| **1. 智能筛选文件夹（默认）** | Start or resume analysis of any photo, video, or mixed folder | Auto-adapts to folder contents: photo + video + event curation on mixed folders (opens `按事件`), fast photo curation on photo-only folders (opens `相似与重复` or `按时间`), video curation on video-only folders. |
| **3. 仅打开工作台** | Browse or adjust an existing folder without new AI analysis | Opens unified workbench immediately. |
| **4. 功能与验证情况** | Learn capabilities & limits | Displays capability guide without scanning media. |
| **5. 更新 Skill / 查看版本** | Update or verify commit receipt | Checks revision or runs safe bundled update. |

---

## 7. Control Review, Accessibility & Repository Plan

- **Design Tokens**: 100% bound to `photo-curator/semantic` (39 tokens), 4px grid, ≥36px desktop hit height, WCAG AA/AAA text contrast (6.8:1–15.5:1) and ≥3.3:1 non-text outline contrast (`#6D917B` on `#FFFFFF`).
- **Control Guidance Applied**: [Carbon Buttons](https://www.carbondesignsystem.com/building-blocks/core/components/button/guidelines) & [Apple HIG Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons) (1 primary filled CTA per footer/modal; clear outlined secondary buttons; distinct segmented tracks `#F0F4F1` + active `#FFFFFF` pill with `#6D917B` border + `#185E39` bold text).
- **Repo Boundary (`innosage-labs`)**:
  - `examples/is-photo-curator/`: Maintenance mode notice added to `README.md` / `README.zh-CN.md`; legacy `.photo-curator` journals & `一键还原` untouched.
  - `examples/is-photo-curator-v2/`: Stable unified web workbench + simplified skill + local GPS extraction + tests (uses `.photo-curator-v2/`).
  - `examples/is-photo-curator-v2.1/`: Active v2.1 evolution workspace using the single-root `.photo-curator/` storage contract below.
- **Single-Root `.photo-curator/` Storage Contract (v2.1+)**:
  - Workspace state consolidates under one hidden root folder `<FOLDER>/.photo-curator/` with nested version subfolders (`v2.1/`, and future incompatible slots such as `v3/`).
  - Root metadata lives in `<FOLDER>/.photo-curator/manifest.json` (verified collision-free with legacy flat v1, which never writes `manifest.json`) with `root_schema_version: 1`, `active_slot: "v2.1"`, and `slots` map; slot metadata lives in `<FOLDER>/.photo-curator/v2.1/storage.json` (`schema_version: 1`, `slot: "v2.1"`, `runtime_family: "v2"`, `writer_version: "2.1"`).
  - **Forward/backward compatibility**: Unknown additive optional keys and sibling nested version slots (`v2/`, `v3/`, etc.) are preserved untouched; incompatible higher `root_schema_version` or slot `schema_version` fails loudly without mutating disk state.
  - **Four Folder States**:
    1. *Fresh folder*: Initializes `.photo-curator/manifest.json` + `.photo-curator/v2.1/storage.json`.
    2. *Legacy flat v1 `.photo-curator/*` with active filing round (`待删除` / `一键还原.command`)*: Refuses to proceed or run disk cleanup and directs the user to restore via `<FOLDER>/一键还原.command` (or `.cmd`); never touches v1 files.
    3. *Legacy flat v1 `.photo-curator/*` with no active round*: Leaves flat v1 files untouched with zero filename collision and initializes a clean `.photo-curator/v2.1/` slot.
    4. *Existing top-level `.photo-curator-v2/`*: When `.photo-curator/v2.1/` does not exist yet, atomically (staging dir + `os.replace`) copies compatible v2 state (reviews, manual choices, holds, video trims, `excluded_ranges`, feedback, events, local speech/ambient artifacts) into `.photo-curator/v2.1/`, rewrites embedded runtime paths, records `migrated_from: ".photo-curator-v2"`, and leaves `.photo-curator-v2/` intact as a non-destructive backup. When both exist, `.photo-curator/v2.1/` is authoritative and never re-migrated.
  - Both `.photo-curator/` and legacy `.photo-curator-v2/` are treated as hidden internal directories by scan, cleanup, path confinement, and diagnostics.
- **v2.1 Roadmap Hook**: Conditional `按地点` lens in the left lens bar when ≥2 distinct offline GPS clusters are detected.
