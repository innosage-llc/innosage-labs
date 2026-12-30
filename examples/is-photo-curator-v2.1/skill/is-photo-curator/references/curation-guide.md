# Photo Curator v2.1 · Curation & Batch Workflow Guide

> This guide covers the operational batch loop, live progress reporting, and recovery protocol. For shared Human+Agent judgment principles (`curation-v3`), visual comparison exercises, and `QUALITY` photo observation tags, read [editorial-rubric.md](editorial-rubric.md) and [review.md](review.md).

## 1. Starting a Review Run
Follow the folder's saved sound preference and [Windows launcher](platforms.md). Resume with the previous audio scope. Windows submissions use a UTF-8 file instead of a shell heredoc.
- **Smart default (Option 1)**: `python3 -B scripts/workspace.py --root "<FOLDER>" curate --menu 1 --begin-first`
- **Visual-only (skip local audio cues)**: add `--visual-only`

The command prepares local previews, compiles native helpers on macOS (`preview.swift`, `grids.swift`, `trash.swift`), extracts EXIF/QuickTime timestamps and offline GPS coordinates, and returns a run ID.

**Option 1 — always share the workbench link in chat.** Start the command with streaming output or a short initial yield. On every new run, resume or rejoin, immediately send the exact URL after `WORKBENCH_URL` on stderr as a clickable Markdown link in a user-visible progress update, even if the browser opened automatically. Use “Watch live review” or “查看实时选片进度” for `?curating=` links. Keep the entire session path and query. Continue reviewing without waiting for a reply.

If the marker was missed, run `python3 -B scripts/workspace.py --root "<FOLDER>" start --no-open` against the same running workspace to retrieve its current URL without opening another tab. Never guess a URL. Include a clickable link again in the final response. After completion use the current workbench URL from `start --no-open` and label it “Open workbench” or “打开选片台”. If startup failed, explain the error. Share the local session URL only with the requesting user, never in diagnostics or public reports.

### Scan recovery

- `issue_source: saved` on `curation-next` describes the last failed scan. It does not prove a new listing failed. `issue_source: launcher` describes this launcher's own listing attempt. An installed-build notice alone says nothing about folder access.
- Option 3 can open a **read-only recovery** snapshot without a scan or ownership change when the local workspace is writable. Share its link privately. It expires after 15 minutes or when superseded by another launch. It shows only the blocker and any saved batch count. It cannot reset, edit or certify anything. Do not loop through Help or keep retrying the same denial.
- After upgrading, continue a previously started independent review through option 1 with the same folder and run. Confirm takeover once when required. An explicit takeover can stop the old chat even while listing remains blocked. Check the returned checkpoint before saying it transferred. After access returns, resume the saved run without a new Help request. The original `fresh_build` records consent. The launcher verifies the current installation before binding a `resume_build` to subsequent submissions. Keep using the supplied review tokens. Never replay an old prompt.

- `SCAN_ACCESS_DENIED` means the reported operation returned EPERM or EACCES. `SCAN_INCOMPLETE` means membership could not be checked. Neither identifies which account, host setting or filesystem policy is responsible. A working local service or writable progress file cannot confirm directory listing. Older reports may lack the exact operation.
- Preserve the existing workspace. Show the localized `scan_issue` explanation. Do not report counts, continue a partial batch, reset a review or change grants. For support, export only the diagnostics ZIP. Keep session links, paths and original records private.
- Ask the user to select the intended folder explicitly or use an already authorized local session that can list the full tree. Once it is readable, choose **1** again on that same folder. Respect the review owner, fresh-review and version checks below. Confirm a complete scan and finish the normal review through its matching verification.
- Final verification checks the current folder against the reviewed inventory. `SCAN_MEMBERSHIP_CHANGED` means a file was added, removed or replaced. If a blocked response includes `accepted_batch`, the batch was saved. Resume with **1** on the same folder once readable. Review the returned work and wait for a matching verification. Do not repeat the accepted judgment.
- 最后核对时如遇 `SCAN_MEMBERSHIP_CHANGED`，说明文件已增删或替换。返回 `accepted_batch` 表示此批已保存。确认文件夹可完整读取后，在原文件夹重新选 **1**，接续待复核的项目，无需重交已保存的批次。
- `NO_REVIEWABLE_MEDIA` follows a complete scan. Choose a folder with supported media.
- 扫描受阻时，请保留工作台和已保存的选择。确认当前会话可以列出所选文件夹及其子文件夹后，在同一文件夹重新选 **1**。无需重置权限或从头分析。

### Handoff

**Help → Reset & Analyze from Scratch…** uses [the confirmed Help request](../SKILL.md#confirmed-help-request--从头重新分析). A local Orca-launched Codex workbench can request a new Codex chat only for its exact local worktree. Otherwise use **Copy prompt for new chat** with an assistant that can access this folder and the installed skill. A request expires after 15 minutes or when that service exits. Waiting for a chat does no review work. The new preparation process first verifies the installation receipt, folder, inventory and saved preference. It retires old tabs and discards previous choices, edits, feedback and review snapshots without creating a recovery copy. Old requests, runs and batch files cannot be reused. Reassess remains separate and keeps protected choices.

Use the same new chat for review helpers. For a later explicit edit from another chat after completion, verify the current run with `curation-next` before setting `PC_REVIEW_RUN` to that ID for legacy write helpers. Never set it to replay a previous submission. If clearing was interrupted, use Menu 1 in the new chat to finish that same run, without another request.

For normal Smart Review the launcher starts preparation and the browser shows progress. Keep the reviewing conversation active. If the host must suspend, report the last saved batch, outstanding task and exact rejoin command. Never promise unattended review.

1. Use the same folder and `curation-next --run <RUN>`. Check `checkpoint.batch`, `checkpoint.submitted`, `checkpoint.owner_epoch`, `last_accepted`, `remaining` and `runtime_sha256`. A local lock only describes local work.
2. Codex uses `CODEX_THREAD_ID`. Other hosts should set a stable, unique `PC_REVIEWER_ID` for each conversation across all launcher calls. Never expose raw session IDs or internal owner hashes in prompts, replies or logs.
3. **3-rule stateless takeover (zero timers / no 15-minute lockout):**
   - **Rule A (Same session or zero saved progress / unstarted scan-blocked run):** auto-resumes or auto-recovers immediately with no takeover prompt and no wait.
   - **Rule B (Different session with saved progress):** the CLI returns a structured `takeover_required` payload with privacy-safe `saved_progress` counts (reviewed/total). Ask the user once in plain language whether to **take over and resume from saved progress (default)** (`curate --menu 1 --run <RUN> --begin-first --take-over` or `curation-step --run <RUN> --begin --follow --take-over`) or **take over and restart AI analysis from scratch (opt-in, preserves manual keep/reject choices)** (`curate --menu 1 --run <RUN> --begin-first --take-over --restart-fresh`). Takeover succeeds immediately (0s wait) and bumps `owner_epoch`; never tell the user to wait 15 minutes. Reinspect the outstanding evidence before submitting.
   - **Rule C (Superseded session auto-stop):** if a command returns `status: "owner_superseded"` (`OWNER_SUPERSEDED`), another session has taken over this review; **stop immediately** without mutating state or submitting further batches.
   - **If a confirmed restart fails or stops:** the new owner keeps control. A failed or empty scan preserves the saved run. Restore the unchanged files or reopen the same folder in an authorized session, then choose Menu 1 without `--restart-fresh`. Check the returned run and accepted batches. Resume the pending work and only request a fresh restart again if the user explicitly chooses it.
4. If a write acknowledgement was lost, check saved work first. Rejoin with step to reconstruct pending work. The most recent accepted batch can return a duplicate receipt for identical JSON. Changed content for that number is rejected. Never replay old decisions into a different batch.
5. For `version_mismatch`, compare stamp, files, service and run. Let active work finish. Use Menu 1 to validate and deploy while idle. A legacy server without managed shutdown must be closed for this folder first. Preserve the workspace and avoid deleting progress, caches or logs.


Relay the link in a progress update. Keep the foreground launcher attached until it exits. Read stderr separately from JSON. `REVIEW_PENDING` and host yields mean keep waiting. Never spawn another worker or wait for a user reply.

Mixed folders can stream a provisional `PHOTO_PREVIEW` while the worker prepares video and audio. Inspect the numbered sheet read-only. Wait for the official batch before any write. Use observations only after a successful begin with matching run, photos task and `task.sheet_key`. Otherwise inspect the actual evidence anew. Skip this optimization on hosts with buffered output.

If the handle is lost, check `curation-next --run <RUN>` in the original folder. Use `curation-next` to discover an unknown run ID. Avoid competing with another active reviewer.

| Result | Next action |
| --- | --- |
| Busy or timed out | Stay attached. If the original command is gone use `curation-step --run <RUN> --begin --follow` to renew waits automatically. A bounded wait or step can exit 2 with `timed_out:true`. |
| Review or checking | Process returned evidence. If absent, follow the same run. Verify acceptance before retrying a write. Exit 2 with pending verification requires further review. |
| Interrupted preparation and free lock | Resume the original menu with `--begin-first` and the same audio scope. Preserve saved work. Never reset. |
| Changed, paused or blocked | Respect pause and cancellation. Never switch runs silently. Diagnose and retry safely where possible. |
| Verified | Require both completion flags and matching passed verification with zero pending. Share the editable workbench link. |

## 2. Step-by-Step Verification Loop & Live Progress Animation
Option 1 (`--menu 1`) automatically shows the live animated robot workbench stage (`?curating=<RUN>`, powered by `activity.js`) with read-only event preview cards while preparing and reviewing batches:

1. Use the first returned task. When rejoining without a task, claim and begin immediately:
   `python3 -B scripts/workspace.py --root "<FOLDER>" curation-step --run "<RUN>" --begin --follow`
2. If a task was not pre-begun, call `curation-begin` **before** inspecting the returned contact sheet / video grid / audio cues so the live animation mirrors the real active batch:
   - Whole photo sheet: `curation-begin --run "<RUN>" --batch <N> --review-step inspect`
   - Comparing two specific grid numbers (e.g. `#3` vs `#1`): `curation-begin --run "<RUN>" --batch <N> --review-step compare --focus 3 1 [--criterion sharpness|expression|framing|light|duplicate|action]`
     *(Note: `--criterion` is an ephemeral live-progress UI label for `activity.js`; persisted per-photo defect/quality tags go in `decisions[].observations` using the 6 `QUALITY` tags documented in [review.md](review.md).)*
   - Single photo close-up: `curation-begin --run "<RUN>" --batch <N> --review-step inspect --focus 3`
   - Video batches: pass `--review-step frames|moments|sound|takes|confirm` (report real transitions only — never split batches or add artificial delays purely for animation).
3. Inspect the reported contact sheet / video grid / audio cues directly with your vision tools.
4. Submit decisions and advance atomically to the next batch in **one tool turn** by piping JSON directly to stdin (`-` or `--stdin`, avoiding a separate `write_file` turn before `curation-submit` — cuts ~33% of LLM round-trips across every photo and video batch):
   ```bash
   python3 -B scripts/workspace.py --root "<FOLDER>" curation-submit --run "<RUN>" --batch <N> - --begin-next <<'JSON'
   {"decisions":[...]}
   JSON
   ```
   *(Passing a JSON file path instead of `-` remains fully supported when needed.)*
   For a finish task, follow [review.md](review.md). Read `begin.pending_checks` or run `review-checks` for both lists. Inspect evidence and save up to ten findings with `apply-review`. Use its returned lists and remaining counts. Submit finish without a file only after both lists are empty.
5. When comparing consecutive short clips or repeated takes of the same pose/scene (including standalone 1–3s Live Photo MP4 exports), group them as same-scene `visual_groups` / `comparisons` so they surface together under **相似与重复** and recommend keeping the best take(s).
6. When a `live_review` batch is returned for paired Apple Live Photos (Option 1 with audio enabled), inspect the supplied still and cues and use any fallback context commands in [Live Photo sound](review.md#live-photo-sound) and inspect the cues alongside the still frame and submit verdicts grounded in actual evidence:
   - For guided `curation-submit` batches, reference each Live Photo by its batch `number` (the backend injects `id` and `key` automatically):
     ```json
     {"items":[{"number":1,"cue":"L1","verdict":"complete","reason":"结合实况原声与可见动作解释这一张独有的瞬间。"}]}
     ```
     *(When calling manual `video-context review-live <batch.json>` outside `curation-submit`, provide `"id"` and `"key"` instead of `"number"`.)*
   - Use `"verdict": "complete"` only for convincing, scene-supported sound (laughter, greeting, candid reaction) that makes the full Live Photo uniquely worth keeping; use `"verdict": "listen"` for an uncertain but worthwhile moment worth human playback; include every assigned number, using a null cue and no reason for items without meaningful sound evidence.
   - If a Live Photo has `live_cover_source: "video"`, do not judge photo sharpness from the video fallback frame — inspect the original still or mark visual judgment unavailable. Never export Live Photo pairs as standalone videos.
7. For the numbered events batch follow [Day → Event → Scene → Moment](events.md). Use the current items, inspect evidence across batch boundaries, account for every primary and candidate, and resolve any boundary warning before continuing.
8. Hand off to the unified workbench once all batches pass verification (the live progress page transitions automatically to `?tab=curate`):
   `python3 -B scripts/workspace.py --root "<FOLDER>" open-curated`

### Measured Codex review

Ordinary Menu 1 already records efficiency. Submit one judgment per tool call using the literal run and batch identifiers from the current task. The installed launcher can attribute a Codex response without starting a second model. Missing counters use a local estimate. Never change reviewer or replay a decision for telemetry.

For an already authorized provider review, start Menu 1 as above. Use the local Codex CLI (tested with 0.177.4) in place of steps 3–4 for each begun, supported batch. This sends prepared review sheets and any authorized cues to OpenAI for judgment. Skip provisional vision review. Do not send private media to a new provider without permission.

```sh
python3 -B scripts/workspace.py --root "<FOLDER>" curation-submit --run "<RUN>" --batch <N> --codex --begin-next
```

The command checks the effective sign-in automatically. The default allows an existing ChatGPT session only. **Only with explicit user authorization for the cost and provider of this batch**, choose one of these alternatives.

* `--codex --allow-api-cost` requires an existing Codex API-key sign-in. Counts are available, but the app-server does not attest the final tariff.
* Replace `--codex` with `--openai-api --allow-api-cost` to use the direct OpenAI Responses client with an existing `OPENAI_API_KEY`. The reviewer keeps the returned usage when available. Never ask for a key or copy one into chat or arguments.

No command changes login or switches billing methods. A flag authorizes one batch, including a possible billable attempt that fails validation. Never run an automatic paid retry. Check the saved receipt and outstanding batch before continuing. After an interruption, use `curation-step --run "<RUN>" --begin` to recover the current page. An empty finish check is local. A page of group checks can return another batch number. It requires a separate decision before any further paid request.

Continue with the returned batch through the usual verification. Older unverified previews, changed originals, complex evidence, additional context, event revisions or unsupported clients can require interactive review. Use the normal workflow with user-approved scope, preserve the checkpoint and disclose any gap. Never issue an extra call to fill in counters. The workbench **本轮核验摘要** and Help show attributed tokens and coverage. Weighted units appear in the calculation notes. A local estimate describes visible work when counters are missing. The optional video performance fields below cannot establish billing or whole-run usage.

## 3. Performance & Large-Folder Discipline
- **2 turns per batch**: Prefer `curation-submit --run "<RUN>" --batch <N> - --begin-next` via stdin heredoc over writing an intermediate JSON file on a separate turn.
- **Avoid long-context drag**: On large folders (200+ items), all progress is checkpointed locally in `<FOLDER>/.photo-curator/v2.1/curation-progress.json`. Keep tool output compact. Recover from interruptions using the saved receipt. Unsubmitted judgments still need verification.

## 4. Handling Workbench Feedback & Movie Requests
- **Workbench feedback**: Follow [references/feedback.md](feedback.md) (`python3 -B scripts/workspace.py --root "<FOLDER>" feedback list|inspect|evidence|apply|block`).
- **Curated Library & Movie Assist**: The `精选素材库` tab is always live. Users can export clean copies (`精选集/<日期 事件名>/`) or render 1080p local movies (`回忆电影`, `精彩集锦`, `原声日记`) at any time without moving originals.

### Optional video performance diagnostics

The diagnostics ZIP includes video-performance.jsonl and a video_performance section
in diagnosis.json. Each subject uses the progress page video ordinal and optional
inventory round. Commands use run-relative milliseconds. A window_end entry stops
at the review boundary, excluding setup of the next clip. Trace rotation can lose
earlier observations. Only compare completed windows. Evidence counts describe
generated sheets and JSON bytes, not what the model read. The cumulative byte
counter covers observed video evidence, excluding photos and conversation history.

A host integration can set `PC_HOST_METRICS` for one ordinary `curation-submit` command. Supply actual measurements only. Never ask an agent to invent counts. The active review owner must match. Use `scope` equal to `request`, the current `run`, numeric `batch`, and unique provider `response_id`. Only a hash of the identifier is kept. Supply available nonnegative integer fields `input_tokens`, `cached_tokens`, `output_tokens`, `reasoning_output_tokens`, `total_tokens` and `context_tokens` (current occupancy). Use the same response ID for every submission issued by that response. Never pass thread totals, secrets, prompts or transcripts. Omit unavailable fields. The native Codex observer takes precedence.

Untagged legacy command metrics remain diagnostic samples only. The run receipt deduplicates responses before attributing them to an exact clip and inventory round. The ZIP includes `review-usage.json` and the measured or estimated per-clip subset under `usage` in `video-performance.jsonl`. The elapsed-time series covers this run only. Older records cannot recover missing details.
