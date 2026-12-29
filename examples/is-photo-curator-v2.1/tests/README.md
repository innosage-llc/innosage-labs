# Photo Curator v2.1 Automated Tests

Run from `examples/is-photo-curator-v2.1/`:

```bash
python3 -B -m unittest discover -s tests -v
```

Run `python3 -B -m unittest discover -s tests -p test_fresh_review.py -v` to check the single-use Help handoff with disposable installations, media and review state. The host-launch test uses a test double. No model session is created.

Run `python3 -B -m unittest discover -s tests -p 'test_ordinary_usage.py' -v` for PC-15. The registered check uses the mixed saved result and generated receipts from `ordinary_usage.py --cases`. With Codex removed from the test path and a disposable home, the production read model distinguishes missing, stale and insufficient evidence from local estimates, previously measured host counts, partial coverage and zero calls. A loopback Responses fixture supplies direct API usage without a known price. On macOS the installed Menu 1 tests also exercise pause, resume, replay, reopen and incremental work.

PC-10 renders those summaries over the generated Hero gallery in the shipped workbench. It checks the outcome, separate evidence and usage controls, calculation method and Help after reload at 1280 and 320 pixels in both languages. The two-photo case checks cover visibility at 1280×633 and keyboard focus above the footer at 320 pixels. Run `node tests/test_v2_ui_promises.cjs --capture-evidence /path/to/empty-output` to save synthetic screenshots. The `usage-unavailable-*` images show the Codex condition and direct API exception. The other `usage-*` images show the controls.

Use [the offline usage demos](../docs/review-usage.md) with `--check --browser` for end-to-end token collection, rendering and reload. The additional macOS `api_key --loopback` case needs native Codex and the platform sandbox. Test-only transport overrides never ship in the skill. `test_review_usage.py` checks consent, auth conflicts, duplicate notifications, mixed and rejected attempts, incomplete data, provenance and the absence of price inference without a provider.

Run `python3 -B -m unittest discover -s tests -p test_run_efficiency.py -v` for media attribution, retry inclusion, context, request binding and private ZIP checks. PC-10 captures `efficiency-*` for 207 synthetic submissions in both languages and widths. The expanded view keeps reference units inside the methodology disclosure.

## Recovery acceptance

Run the full suite on macOS and Windows. The continuation tests use generated media and temporary workspaces. The mixed test joins local preparation with photo review, reopens a claim, migrates a legacy scope and submits photo, finish, video and event judgments through a verified handoff. Separate fixtures exercise Live Photo cue limits, identical retries, competing reviewers, historical timing correction and grid drift.

For a manual stress run, preserve a disposable folder's source hashes and a saved selection. End the host after a claim, after inspecting video evidence and immediately after a successful write. Inspect the last accepted batch before recovery. Check the two, five and fifteen minute states, transfer only an expired review whose previous owner stopped, then verify the same run reaches zero pending. Compare hashes and selections. Keep private material out of test reports.

## Suites

- **`test_v2_workbench.py`**: End-to-end synthetic workspace and live loopback HTTP server checks:
  - Unified `workbench.html` shell & `/workbench` API payload
  - Orthogonal Lens (`events` / `duplicates` / `time`) × Media (`all` / `photos` / `videos` / `other`) × Status (`keep` / `discard` / `hold`) data model
  - Offline GPS parsing (ISO 6709 QuickTime tags & macOS EXIF ImageIO) and >1 km automatic event splitting
  - Always-live `精选素材库` (`/highlights`) without requiring `完成本组`
  - Soft event pacing (`POST /event-seen`)
  - Inline unverified clip promotion (`POST /video_kind`)
  - Origin CSRF guard (`403`) and active legacy v1 `.photo-curator/` round protection
- **`test_v2_cleanup.py`**: Non-locking disk cleanup verification:
  - Keepers, held (`待复核`), and unverified clips remain untouched in place
  - Discarded photos + paired Live Photo `.mov` attachments, plus kept static-only Live `.mov` attachments
  - OS Trash mode (via deterministic test seam) and root `待清理/` outbox mode with SHA-256 verification and collision-safe naming
  - Optional `截图与录屏/` tidy + non-locking `cleanup-undo`
  - Graceful sync when the user deletes `待清理/` directly in Finder/Explorer (no crash or `operation_failed`)
- **`test_v2_1_storage_contract.py`**: Single-root `.photo-curator/` storage contract & migration verification:
  - Fresh folder initialization (`.photo-curator/manifest.json` + `.photo-curator/v2.1/storage.json`) and scan/cleanup ignoring both `.photo-curator/` and `.photo-curator-v2/`
  - Active legacy v1 round guard (`待删除` / `一键还原.command`) refusing safely without modifying v1 files
  - Inactive legacy flat v1 coexistence with zero filename collision
  - Atomic non-destructive `.photo-curator-v2/` adoption preserving selections, holds, video trims, `excluded_ranges`, feedback, events, and sound artifacts, plus idempotent re-open when both exist
  - Incompatible future `root_schema_version` / slot `schema_version` loud rejection and unknown additive field preservation
  - Sibling nested version slot isolation (`.photo-curator/v2/`, `.photo-curator/v3/`) and zero writes to user originals
- **`test_promise_contracts.py`**: Deterministic Tier 1 executable product-promise suite (0 LLM tokens):
  - Validates `promises/registry.json` & `promises/journeys.json` schema and confirms every implemented `positive_check` resolves to a real unittest method
  - Runs the code-generated Hero Fixture (`fixtures/hero_generator.py`) golden replay end-to-end under `.photo-curator/v2.1/` and verifies zero writes to originals
  - Exercises all 7 adversarial shortcut gates from `fixtures/hero_transcript.json` against real v2.1 validators
  - Verifies `docs/evidence/hero/ledger.json` structural provenance freshness and strict privacy/token redaction
  - Verifies `scripts/run_promise_health.py` normalized statuses (`passed | failed | skipped | missing | blocked`) and failing exit-code preservation
- **`test_v2_1_rubric_and_guides.py`**: Shared editorial rubric, `QUALITY` observations, and guide integrity verification:
  - Every `guide` path in `curation_control.TASKS` exists and provides real agent instructions (including `references/video-review.md`)
  - `video_segments.RUBRIC` (`curation-v3`) matches `references/editorial-rubric.md` and `quiet-sequences.png` exists as a valid PNG
  - All `references/*.md` / `.png` links across `SKILL.md` and reference guides resolve cleanly
  - `curation_batch` photo `submission_shape` exposes `observations`, `review.md` documents all `merge_review.QUALITY` tags vs. `--criterion`, valid `observations` persist cleanly via `curation-submit`, invalid tags fail loudly, and omitted/empty `observations` stay backward-compatible
- **`test_v2_1_sample_and_summary.py`**: Two-mode `workspace.py sample --mode preview|live` isolation, overwrite/symlink guards, pure read-only `/workbench` & `/review-help` `review_summary` parity + privacy checks, and installed-skill `sample` smoke test.
- **`test_v2_1_editorial_slices.py`**: Ported visual & video editorial slices (`tests/fixtures/slices/{quiet_fixtures,video_fixtures}.py` + `expected.json`) verified against v2.1's `video_segments.py` with zero dependency on legacy v1.
- **`test_v2_1_eval_and_health_report.py`**: Tier 3 rubric scorer (`tests/eval_live_agent.py`), `run_promise_health.py` `--include-tier3-dryrun` / `--tier3-results`, and local HTML/Markdown report rendering (`scripts/render_promise_health.py`) with XSS escaping, privacy checks, and bounded 30-run history trimming.
- **`test_v2_ui_promises.cjs`** *(Tier 2 Playwright, run directly or via `scripts/run_promise_health.py --include-ui`)*: End-to-end headless Chrome verification of `PC-10` (`本轮核验摘要`, `帮助` drawer 4-stage proof, Hero video view, zero console/network errors, zero privacy/protocol leaks).
- **`test_v2_analysis_motion.cjs`** exercises [PC-13](../docs/product-promises.md#live-analysis-activity-pc-13) with the disposable Hero, local server, real lock and shipped renderer. It samples visible marker, lens, wave and print positions across ordinary polls, including at 390 px after eight seconds. It checks a fixed 14/18, advancing mixed reports after two minutes, authorized frame slots, unchanged seek and timing, transitions, recovery, pause, dialogs, live motion preferences and terminal states. Run `node tests/test_v2_analysis_motion.cjs` with Playwright and Chrome or Chromium installed. Use `--capture-evidence <directory>` for synthetic stills and an ordered sequence of held-count frames. The v2.1 local CI gate runs all three UI checks through `scripts/run_promise_health.py --include-ui`.
- **`test_v2_audio_pass.cjs`** exercises [PC-14](../docs/product-promises.md#additional-audio-analysis-pc-14). Run `node tests/test_v2_audio_pass.cjs` with Chrome or Chromium, Playwright and FFmpeg. Add `--capture-evidence <directory>` for synthetic screenshots. Each run deploys disposable folders, gates the local model replies and checks the real HTTP job, navigation, playback, edit guards, retries and original hashes.
- **`eval_live_agent.py`** *(Tier 3 opt-in, manual/release-scoped — never blocks default local CI)*: Scores a real assistant-reviewed Hero workspace (`--score-workspace` / `--runner-cmd`) or runs the 0-token golden dry-run (`--score-golden`). See [docs/promotion-checklist.md](../docs/promotion-checklist.md).
- **`test_v2_setup_and_manifest.py`**: Packaging & installer verification:
  - `references/runtime.sha256` exact match across all `assets/` and `scripts/`
  - `workspace.MODULES` / `workspace.ASSETS` completeness (no legacy v1 modes/modules)
  - `SKILL.md` bilingual 5-option menu parity
  - `setup.sh` `--plan` / install / `reuse` / tamper rejection in an isolated git fixture

## Sound and Windows verification

The Python suite checks partial model readiness, scoped Live Photo evidence, visual-only tasks, launcher action parity, preview revision validation, local SRT import and preservation, and the private diagnostic ZIP. Synthetic video tests require FFmpeg and ffprobe. Model combination tests use stubs and require no downloads.

On a Windows device with the private runtime already installed, run `& .\tests\check_windows_audio.ps1` from PowerShell. It checks UTF-8 and long paths, model status and launcher forwarding without installing anything. Use the [product journeys](../docs/product-promises.md) for native playback, real recognition and recovery checks.

## Review continuity on macOS and Windows

Run `python -B -m unittest discover -s tests -p test_review_continuation.py -v` from the example root. The protocol tests simulate 30 and 60 minutes of lock contention. The native tests need FFmpeg, ffprobe and the platform image tools. They use temporary media, a loopback server, mixed-menu rejoin and a full photo-only submission through verification. Check the [manual journey](../docs/product-promises.md#review-continuity) separately in the host agent and Windows PowerShell.
