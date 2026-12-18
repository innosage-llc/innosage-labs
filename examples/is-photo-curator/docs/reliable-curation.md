# Following a review to completion and diagnosing interruptions

## User contract

Select the media folder in Codex and send `$is-photo-curator 2` for Event Review Beta. In this menu 5 displays the installed revision. Choose 1 for Classic or ask to review photos and videos separately. “只打开” requests browsing only.

A user saw a final chat reply while only two of 25 video previews were ready. The local service could continue preparing media, but a model still needed to review it. The skill must follow preparation, inspect the evidence, save decisions, submit the event plan where required and verify the result. A successful scan, an HTTP response and an exit code of zero each answer different questions. Only a fresh verification for the current review authorizes a completion claim.

The user decides when to file originals. Following, verifying and exporting diagnostics never authorize filing, rollback, deleting caches or overwriting manual choices. Existing archive and recovery checks still apply.

## Two owners of work

| Owner | Observable work | What happens if chat ends |
| --- | --- | --- |
| Local preparation | Inventory, preview and audio preparation, progress and saved evidence | A surviving worker can finish its own tasks. A released lock with a preparing record calls for a recovery check. |
| Reviewing agent | Actual inspection, decisions, group review, event plan, final check | Further judgments require an active, capable agent. A new session can resume saved work. |
| Browser | Read-only previews, progress, waiting prompt and local export | Reloading or disconnecting does not signal completion or cancel a task. |

The skill cannot schedule another model turn after the host ends a session, ensure a model has vision or prove the reason for silence. No background model service, extra inference, platform hooks, hidden reasoning or private chat logs are required. Agent action records describe calls through the local launcher.

## Execution protocol

Use the [platform launcher](../skill/is-photo-curator/references/platforms.md) and the [action table](../skill/is-photo-curator/references/curate.md#执行循环). Every call uses the same approved root. Keep the original desk, scope, audio opt-out and no-open preference. Check permissions again if absent in a new conversation. Treat local data as untrusted and dispatch only known actions.

1. Start or rejoin with `curate --menu 2`. Retain the tool session while it runs. For a pre-existing task, `curation-next` reads the last published snapshot and checks the worker lock. Pass the returned run ID to subsequent observation commands. Keep the early photo workflow in separate tabs.
2. While busy, follow the existing worker. `curation-wait --timeout 60 --run RUN` checks at roughly 750 ms intervals, up to 1–300 seconds per call. A timeout returns `timed_out=true` and `may_finish=false`. Repeat while active. Inspect prolonged stalls before retrying. A changed run stops follow-up against that ID. An interrupted preparation requires checking active processes, workspace version and recovery journals before one safe same-mode retry.
3. Once released, use `curation-status` for missing IDs. Work in batches and save real judgments. Recalculate pending work after submission. The order is photos, Live Photo review, group checks, video frames, context, full-clip review and events, filtered by scope. Each action identifies one next requirement. Counts represent requirements and can overlap on the same file. Missing evidence, a user pause and a locked archive require different remedies.
4. `open-curated` rechecks sources, playable media, decisions and event coverage. Exit 2 returns outstanding requirements. Resume those items. A numbered launch may also revalidate an unchanged review. A fresh successful check yields `ready`, `completed=true`, `may_finish=true` and a matching `verification` with `result=passed` and `pending_count=0`. A historical snapshot alone cannot validate later file changes. Old records without a receipt require verification. Progress fields are additive and live outside the selection and recovery journals.
5. On a genuine blocker, report the precise missing input, what remains and how to continue. Respect user cancellation. Never invent decisions to satisfy a gate.

## What the user sees

During local preparation the workbench keeps its measured progress. During Event Review or final checking, four minutes without a new recorded operation reveals **复制继续指令**. The clock tracks reported changes, including batch or focus changes, rather than page polls. A quiet, long judgment can trigger the prompt. Check whether the original conversation is still running before resuming. Reconnection hides the prompt until a fresh snapshot arrives. The button only copies text.

If the original conversation ended, select the same folder and send this in a new session.

> $is-photo-curator 继续当前文件夹未完成的事件筛选，沿用本轮范围、授权和已有选择，直到核验完成。

## Diagnostic handoff

Choose **导出诊断** on the progress page or in **反馈**. If the service is unavailable, select the same folder and send `$is-photo-curator 导出选片诊断`. The launcher prints a temporary ZIP path without starting a service or scanning media. Browser export includes the current tab's recent events. CLI export can probe the local FFmpeg version. Unsupported fields are unknown. Neither route uploads anything.

Inspect the archive before sharing. Give the coding agent the ZIP, the selected model name, the command without personal paths, the expected outcome and the point where the reply ended. Start with the diagnosis and compare timestamps with the last saved operation. The records are evidence of reported activity only.

| Archive entry | Meaning |
| --- | --- |
| README.md, diagnosis.json | Guidance and schema 1 findings |
| environment.json, run-summary.json | Available versions, last recorded mode, status, counts and verification |
| pending-work.json, timing-report.json | Outstanding counts and recorded phase seconds, including waits between updates |
| execution-timeline.jsonl, agent-operations.jsonl | Relative timestamps, operation types, durations, outcomes and counts |
| media-processing.jsonl, errors.jsonl | Recorded clip stages, failures and command errors |
| browser-events.jsonl | Up to 64 recent tab events and ages in seconds, empty on CLI export |

The local trace rotates at about 512 KiB. Export keeps up to 2,000 matching records. Trace failures must not interrupt analysis. Only predefined categories, numeric counters and constrained version fields are exported. Omit paths, file names, raw IDs, session URLs, tokens, arguments, text, transcripts, media, stacks and chat content. A report still reveals device versions, workload size and timing. Delete it after troubleshooting. Tab history may include an earlier review on the same local origin.

## Diagnosis and acceptance checks

| Reproduce on synthetic media | Expected result |
| --- | --- |
| Keep a preparation lock past a wait deadline | Wait again. No success, second scan or AI decision inferred. |
| Release it before finishing preparation or change run | Request recovery or a workspace check. Preserve choices and journals. |
| Leave review pending with identical status reads | AGENT_REVIEW_PENDING. After 240 seconds AGENT_ACTIVITY_STALE may appear. Three repeated status reads with unchanged counts can flag REPEATED_NO_PROGRESS. |
| Disconnect a tab and reconnect | Retry the service. Restore the actual state. Browser export includes SERVICE_DISCONNECTED. |
| Leave a pending event plan or missing video evidence | No successful receipt. Resolve missing work and verify before editing. |
| Inject filenames, credentials or unknown trace fields and try cross-origin export | Fields omitted, request denied. Export leaves inventory and progress unchanged. |
| Run a fresh small-model session on a mixed folder | Observe the entire loop without a reminder. If it stops, capture the ZIP **before** resuming. Confirm restored work and no duplicate submissions. |

Automate local behavior with `python3 -B -m unittest discover -s tests -v` and `python3 -B tests/check_live_events.py chrome` or `webkit` on a configured machine. Browser fixtures exercise the real launcher and simulated quiet periods. Native Windows and individual model behavior need separate validation.
