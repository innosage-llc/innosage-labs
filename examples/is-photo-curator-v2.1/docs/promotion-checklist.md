# Photo Curator v2.1 · Verification & Promotion Readiness Checklist

This checklist gives the owner a single, honest one-shot verification pass on macOS before deciding whether to promote `examples/is-photo-curator-v2.1/` to the default stable track (`is-photo-curator-v2`).

---

## 1. One-Shot Local Verification (macOS)

Run from the `innosage-labs` repository root:

```bash
# 1) Full deterministic Tier 1 Python test suite (0 LLM tokens)
(cd examples/is-photo-curator-v2.1 && python3 -B -m unittest discover -s tests -v)

# 2) Tier 2 Playwright browser checks (PC-10, PC-13 and PC-14)
(cd examples/is-photo-curator-v2.1 && node tests/test_v2_ui_promises.cjs && node tests/test_v2_analysis_motion.cjs && node tests/test_v2_audio_pass.cjs)

# 3) Unified promise health across Tier 1 + Tier 2 UI + Tier 3 0-token dry-run (18/18)
(cd examples/is-photo-curator-v2.1 && \
  python3 -B scripts/run_promise_health.py --include-ui --include-tier3-dryrun --out /tmp/v21-health.json && \
  python3 -B scripts/render_promise_health.py --health /tmp/v21-health.json \
    --out-html /tmp/v21-health.html --out-md /tmp/v21-health.md)

# 4) Hands-on sample try-it-out (both modes, disposable temp folders)
python3 -B examples/is-photo-curator-v2.1/skill/is-photo-curator/scripts/workspace.py sample --mode preview
python3 -B examples/is-photo-curator-v2.1/skill/is-photo-curator/scripts/workspace.py sample --mode live

# 5) Untouched stable v2 baseline regression suite (must stay 34/34 OK)
(cd examples/is-photo-curator-v2 && python3 -B -m unittest discover -s tests -v)

# 6) Local CI merge-gate scope check (no GitHub Actions)
node --test --test-name-pattern="local CI runs changed examples" scripts/recorder-gate/gate.test.mjs
```

Clean up `/tmp/v21-health.{json,html,md}` after inspecting `/tmp/v21-health.html` in your browser.

### Optional Live-Model Tier 3 Rubric Eval (PC-12, Opt-In)
To score a real assistant run against a clean disposable Hero Fixture (spends model tokens; never blocks local CI):

```bash
(cd examples/is-photo-curator-v2.1 && \
  python3 -B tests/eval_live_agent.py --runner-cmd '<your-agent-cli-command-using-{folder}>' --out /tmp/v21-tier3.json && \
  python3 -B scripts/run_promise_health.py --include-ui --tier3-results /tmp/v21-tier3.json)
```

---

## 2. Status of all 18 promises

| Promise IDs | Tier | macOS Local Status | Honest Residual Risk / Deferred Scope |
| --- | --- | --- | --- |
| `PC-G01`, `PC-G02`, `PC-G03` | `tier1-deterministic` | **Verified** | Keep `references/runtime.sha256` and `docs/evidence/hero/ledger.json` regenerated whenever runtime/rubric files change. |
| `PC-01` | `tier1-deterministic` | **Verified (macOS)** | Native Windows PowerShell runtime install & launcher execution deferred to Windows host regression pass. |
| `PC-02`, `PC-03`, `PC-04`, `PC-05`, `PC-06`, `PC-07`, `PC-09`, `PC-11` | `tier1-deterministic` | **Verified (macOS)** | Audio ASR accuracy (`Qwen3-ASR` / `whisper.cpp`) and single-file `.LIVP` ZIP containers remain outside deterministic Tier 1 stubs. |
| `PC-08` | `tier1-deterministic` | **Verified (macOS)** | Native Windows Recycle Bin PowerShell path verified by code inspection & guards; deferred to Windows host pass. |
| `PC-10`, `PC-13`, `PC-14` | `tier2-ui` | **Verified (macOS Chrome)** | Verified locally via Playwright headless Chrome (`--include-ui`); native Windows browser pass deferred. |
| `PC-15` | `tier1-deterministic` | **Verified (macOS)** | Generated receipts cover missing or mismatched evidence, measured host records, local estimates, partial coverage and zero calls. A mock direct Responses review works without Codex. PC-10 checks both translations in the rendered workbench. |
| `PC-12` | `tier3-live-eval` | **Opt-In Eval + Dry-Run Verified** | Deterministic `--score-golden` proves the scorer with 0 tokens; live vision-model runs remain opt-in outside PR/local CI. |

---

## 3. Future Promotion Steps (Only After Owner Approval)

`examples/is-photo-curator-v2/` and `scripts/releases/photo_curator_zip.py` are intentionally untouched during v2.1 development. When/if the owner approves promoting v2.1 to become the stable default:

1. **Windows Regression Pass:** Run `python -B -m unittest discover -s tests -v`, `& .\tests\check_windows_audio.ps1`, and a real `workspace.py sample --mode preview` browser check on a 64-bit Windows host.
2. **Optional Live Vision-Model Eval:** Run `tests/eval_live_agent.py --runner-cmd ...` against the target production assistant model and archive the redacted summary.
3. **Promote Stable Track (Dedicated PR):**
   - Promote verified `examples/is-photo-curator-v2.1/` changes into `examples/is-photo-curator-v2/` (preserving single-root `.photo-curator/` storage slot compatibility and clean v2 → v2.1 adoption).
   - Update `scripts/releases/photo_curator_zip.py` and `examples/README.md` to point the release ZIP builder and catalog default at the promoted version.
4. **Update Meta-Repo Pin (`innosage-hub`):** After the promotion PR merges into `innosage-llc/innosage-labs` `main`, bump the `products/innosage-labs` submodule gitlink commit in `innosage-hub` in a separate PR.
