# How Photo Curator v2.1 Guides AI to Make High-Quality Suggestions

**English** · [简体中文](how-ai-reviews.zh-CN.md) · [Back to v2.1 README](../README.md)

Photo Curator does not hand your photo folder to an AI with a vague "pick the good ones" prompt. Instead, local Python code prepares bounded visual and audio evidence on your computer, guides the assistant through a shared editorial rubric (`curation-v3`), and runs deterministic verification gates before unlocking the workbench — all without moving or editing your originals.

---

## 1. The 1-Minute Picture

| Stage | Who runs it | What happens |
| --- | --- | --- |
| **1. Local Prep** *(0 AI tokens)* | Local Python on your computer | Scans your folder, fingerprints originals, extracts offline EXIF/QuickTime GPS, pairs Apple Live Photos + `.AAE` sidecars, and renders numbered contact sheets and video keyframes inside `.photo-curator/v2.1/`. |
| **2. Guided Batches** | Local Python orchestrator | Feeds the assistant small, numbered batches (photos, Live Photo sound, videos, then events) tied to the current files, saving every batch locally so large folders can pause and resume safely. |
| **3. Shared Editorial Rubric (`curation-v3`)** | Your AI assistant | Evaluates real inspected images and authorized sound cues using the same written judgment standards a human photo editor uses. |
| **4. Python Verification Gates** | Local Python validator | Rejects shortcuts — skipped photos, unknown quality tags, unverified group checks, cut-off spoken sentences, under-evidenced video highlights, and over-split events — until every check passes. |

---

## 2. How Suggestions Are Made for Each Media Type

### Photos
- **Numbered 4×4 contact sheets:** The assistant inspects real rendered thumbnails rather than guessing from filenames or timestamps.
- **Closest-alternative test:** Before suggesting a discard, the rubric asks *"What is lost if this shot is removed compared to its strongest kept peer?"* Solo memories are kept rather than discarded for minor flaws, and genuinely distinct poses or angles stay separate.
- **Structured `QUALITY` observations:** Weak takes record concrete visible cues from 6 controlled tags (`blur`, `exposure`, `composition`, `expression`, `occlusion`, `framing`) alongside a plain-language reason.
- **Group & boundary checks before finish:** Before moving on from photos, local Python requires verifying that grouped shots truly show the same subject/action and that adjacent groups genuinely belong apart.

### Apple Live Photos
- **3-pass pairing + `.AAE` sidecars:** Native `HEIC/JPG + MOV`, iPhone-edited pairs, and tag-stripped `JPG + MP4` pairs merge into one Live Photo card so the short motion clip never clutters your video list.
- **9-frame Best Moment (`最佳瞬间`):** When a cover still has closed eyes or motion blur, the assistant compares the original still against 9 sampled motion frames and suggests a clearer frame only when visibly better. Originals are never rewritten.
- **Optional sound advice kept separate:** When folder sound is enabled, authentic laughter or dialogue can recommend keeping the full Live Photo — without changing your manual selection.

### Videos
- **3-frame `before → change → outcome` highlight rule:** A video highlight is accepted only when three ordered frames in the same continuous shot show a clear transition (such as a smile unfolding or candles lighting up) — never from a single lucky frame.
- **Complete spoken sentences & equal picture/sound weight:** When folder sound is enabled, picture and sound carry equal weight, and a speech highlight must keep the entire spoken phrase intact instead of cutting someone off mid-sentence.
- **Silence never justifies discard:** A quiet sunset or static clip without a highlight or audio track is kept or marked for review — never auto-discarded just for being quiet.

### Events
- **Day → Event → Scene → Moment:** Activity-based grouping follows [how events are organized](events.md), keeping different dates separate and placing isolated everyday snaps in one daily snapshot (`随拍`).
- **Offline >1 km GPS separation:** Local EXIF and QuickTime GPS tags (extracted 100% offline) automatically distinguish activities more than 1 km apart on the same day.
- **Clean boundaries & screenshots:** Screenshots stay out of your event stories under `其他`. Local Python flags over-split or over-merged event plans and runs a second-pass recheck on any unmatched short clips before verification completes.

---

## 3. See It in Action (Real Runtime Evidence)

### Shared visual comparison standard (`curation-v3`)
Both humans and the AI assistant use the same illustrated comparison guide — showing why a steady portrait (top row) makes a single clean photo, a rising smile (middle row) justifies a video highlight, and two people turning toward each other (bottom row) tells a different story than a faster background ball:

![Three-row synthetic sequence comparison from curation-v3](../skill/is-photo-curator/references/quiet-sequences.png)

### Real contact sheet generated from the "Sunny Park & Birthday" Hero Fixture
Below is an actual 4×4 contact sheet (`grid-01.jpg`) produced by v2.1's local pipeline from our deterministic synthetic 1-day fixture (14 files: a 4-shot park portrait burst, a paired Live Photo + `.AAE`, a short park clip, a midday desk notebook, a UI screenshot, birthday cake & table photos, a 10-second birthday video with `"生日快乐"` audio, and a 4-second silent sunset clip):

![Real v2.1 contact sheet generated from the Hero Fixture](evidence/hero/grid-01.jpg)

In the verified runtime summary ([verify-summary.json](evidence/hero/verify-summary.json)):
- **Photos (`#1–#8`):** `#1` (sharp smile) is kept; `#2` is flagged `blur` and `#3` is flagged `expression` (eyes closed) in the same burst group; `#4` (distinct two-person wave), `#6` (midday notebook in `随拍`), `#7` (cake close-up), and `#8` (wide birthday table) are all kept; `Screenshot_2026-10-05.png` stays cleanly under `其他`.
- **Live Photo (`#5 · IMG_0005.jpg`):** Paired automatically with `IMG_0005.mov` + `.AAE`; 9-frame Best Moment points to peak smile frame `15` without modifying originals; sound review recommends keeping the full Live Photo (`complete`).
- **Videos:** `VID_0010.mp4` receives a 3-frame candle-glow/smile highlight and a complete-sentence `"生日快乐"` excerpt; silent `VID_0011.mp4` is kept whole (`recommendation: keep`, `retention_mode: whole`).
- **Events & Storage:** Offline GPS (`3.4 km` separation) splits the day into 3 events (`上午公园散步与人像`, `10 月 5 日随拍`, `下午生日餐桌`), all runtime state stays inside `.photo-curator/v2.1/`, and all 14 originals remain byte-for-byte untouched (`verification: passed`, `pending_count: 0`).

### Real shortcuts blocked by local Python ([gate-receipts.json](evidence/hero/gate-receipts.json))
During the exact same fixture run, our automated test suite intentionally submits 7 bad or lazy shortcuts. Local Python rejects every single one before writing bad state:

| Attempted shortcut | Rejected by local Python |
| --- | --- |
| Skipping a photo in a batch | Blocked — every assigned photo number must be explicitly judged. |
| Using an unknown quality tag | Blocked — only the 6 controlled `QUALITY` tags are accepted. |
| Finishing before checking groups & boundaries | Blocked — group coherence and scene separations must be verified first. |
| Cutting a spoken sentence in half (`4.2s–5.0s` vs. `4.2s–6.2s`) | Blocked — speech picks must preserve the complete spoken sentence. |
| Citing fewer than 3 sequential frames for a video motion excerpt | Blocked — motion/action excerpts must cite at least three ordered stages from verified local frames. |
| Splitting every single photo/video into its own event | Blocked — boundary checks flag over-splitting before saving the event map. |
| Replaying a stale verification receipt | Blocked — each batch requires fresh verification tied to current evidence. |

### Real workbench runtime proof (`本轮核验摘要` & `帮助` drawer)
After verification completes, the workbench stays calm and uncluttered. A compact collapsible **`本轮核验摘要`** bar sits beside the timing report, and **`帮助` → `AI 是如何给出这些建议的？`** summarizes the 4 stages alongside the live folder's verified counts:

![Unified workbench Events view with collapsed 本轮核验摘要](evidence/hero/workbench-events.png)

![Expanded 本轮核验摘要 and Help drawer showing the 4 stages and live folder counts](evidence/hero/workbench-verify-summary.png)

### Try It Yourself in Two Safe Modes
Generate the same synthetic **"Sunny Park & Birthday"** fixture in a disposable folder (never touching your photos or repository files):

- **0-token instant preview** (opens the pre-verified workbench directly):
  ```bash
  python3 -B ~/.agents/skills/is-photo-curator/scripts/workspace.py sample --mode preview
  ```
- **Live trial folder** (generates clean raw media with no `.photo-curator/` state and prints a ready-to-paste `$is-photo-curator 1` prompt):
  ```bash
  python3 -B ~/.agents/skills/is-photo-curator/scripts/workspace.py sample --mode live
  ```
*(From a repository checkout, run the same command against `examples/is-photo-curator-v2.1/skill/is-photo-curator/scripts/workspace.py`.)*

---

## 4. Honest Boundaries

- **What local Python structurally guarantees:** Your originals are never modified during review or export; every assigned photo is covered; quality tags, video highlight frames, spoken sentences, and event boundaries are validated locally; manual selections, holds, and trims are never overwritten; and cleanup is always a separate, explicit step.
- **What remains your judgment:** Personal meaning, family relationships, which candid smile feels most authentic, and whether to export or clean up discarded copies. AI makes the shortlist faster and transparent — **you keep the final call**.

---

### For Builders
The evidence above is generated automatically from code and verified on every CI run (0 LLM tokens):
- Promise catalog & 4-stage flow: [promises/registry.json](../promises/registry.json) · [promises/journeys.json](../promises/journeys.json)
- Deterministic fixture, ported editorial slices & transcript: [fixtures/hero_generator.py](../fixtures/hero_generator.py) · [fixtures/hero_transcript.json](../fixtures/hero_transcript.json) · [tests/fixtures/slices/expected.json](../tests/fixtures/slices/expected.json)
- Executable Tier 1 / Tier 2 / opt-in Tier 3 contracts & local health report: [tests/test_promise_contracts.py](../tests/test_promise_contracts.py) · [tests/test_v2_ui_promises.cjs](../tests/test_v2_ui_promises.cjs) · [tests/eval_live_agent.py](../tests/eval_live_agent.py) · [scripts/run_promise_health.py](../scripts/run_promise_health.py) · [scripts/render_promise_health.py](../scripts/render_promise_health.py)
- Provenance ledger, user journeys & promotion checklist: [evidence/hero/ledger.json](evidence/hero/ledger.json) · [product-promises.md](product-promises.md) · [promotion-checklist.md](promotion-checklist.md)
