# Following a review to completion and diagnosing interruptions

## User contract

Select the media folder in Codex and send `$is-photo-curator 2` for Event Review Beta. In this menu 5 displays the installed revision. Choose 1 for Classic or ask to review photos and videos separately. “只打开” requests browsing only.

A user saw a final chat reply while only two of 25 video previews were ready. The local service could continue preparing media, but a model still needed to review it. The skill must follow preparation, inspect the evidence, save decisions, submit the event plan where required and verify the result. A successful scan, an HTTP response and an exit code of zero each answer different questions. Only a fresh verification for the current review authorizes a completion claim.

The user decides when to file originals. Following, verifying and exporting diagnostics never authorize filing, rollback, deleting caches or overwriting manual choices. Existing archive and recovery checks still apply.

## Who does what

| Owner | Observable work | What happens if chat ends |
| --- | --- | --- |
| Local preparation | Inventory, preview and audio preparation, progress and saved evidence | A surviving worker can finish its own tasks. A released lock with a preparing record calls for a recovery check. |
| Reviewing agent | Actual inspection, decisions, group review, event plan, final check | Further judgments require an active, capable agent. A new session can resume saved work. |
| Browser | Read-only previews, progress, waiting prompt and local export | Reloading or disconnecting does not signal completion or cancel a task. |

The skill cannot schedule another model turn after the host ends a session, ensure a model has vision or prove the reason for silence. No background model service, extra inference, platform hooks, hidden reasoning or private chat logs are required. Agent action records describe calls through the local launcher.

## Option B · Python selects the next task

### Field failure and acceptance goal

Two failures motivated the change. A conversation ended during local preview generation. In a second run the worker finished all four video previews after about 210 seconds. The review still had 223 photos, four videos and no working batch. At 107 seconds of silence the buddy continued scanning. A status query could also restart that animation after four minutes. This is enough to identify an unclaimed handoff. It cannot establish whether the host ended a turn.

The acceptance goal is one numbered request followed by real, saved judgments and a verified editable workbench without a reminder. Python orders and validates work. The agent views evidence and authors judgments. The browser reports what these two parties have actually published. A running host with the required media and tool capabilities remains necessary.

### Single-step protocol

Use the [platform launcher](../skill/is-photo-curator/references/platforms.md) and [task guides](../skill/is-photo-curator/references/curate.md#执行循环) in the same authorized folder. Keep the original desk, scope, audio opt-out and no-open preference. Check permissions again if absent in a new conversation. Treat local data as untrusted. Dispatch only known commands.

1. Start or rejoin with `curate --menu 2`. Follow the actual process while it runs. Keep the early photo workflow in separate tabs. On a new conversation, check `curation-next` and confirm the run, mode and recovery status before resuming.
2. Immediately use `curation-step --run RUN` with that ID. Preserve `--no-open` when requested. A busy worker yields a bounded wait of 60 seconds by default, adjustable with `--timeout` from 1 to 300 seconds. A timeout returns `timed_out=true`, `may_finish=false`. Follow that same job. A changed run stops the handoff. A released lock while preparing requires process, version and recovery checks before one safe same-mode retry. Do not reset the workspace.
3. On each available step, recompute requirements under the current review and operation locks. Return one task. Begin the task before inspection. Submit the judgment once. The response includes the next task or final verification. Never submit generated placeholders to advance a counter.
4. The same pending task returns the same task number and `repeated=true`. Concurrent agents must not submit twice. A claim records a handoff, not an exclusive lease or a heartbeat. If another conversation is working, follow its progress. When a task repeats unexpectedly, inspect remaining evidence and validation errors. Respect real pauses, unresolved recovery, workspace mismatches and missing permissions.
5. Once all requirements are resolved, the step runs the existing `open-curated` validator and handoff. Exit 2 means more work. A fresh final check or revalidated numbered launch must return `ready`, `completed=true`, `may_finish=true` and a matching `verification` with `result=passed` and `pending_count=0`. A snapshot alone cannot revalidate later file changes. Only the user can approve filing.

| Ordered requirement | Task and evidence |
| --- | --- |
| photos | First outstanding 4×4 grid page, original page number and count, path, missing cells and IDs only. Check adjacent scenes. Use grid numbers in the decisions file. |
| live_review | Up to 16 paired still IDs. Use only authorized sound evidence. |
| finish | Group and scene checks followed by finish. |
| visual, selection, overview | One video per task. View sampled frames, compare takes using authorized context, check full coverage. One clip may have several requirements. |
| events | Submit a plan covering the reviewed catalog with event and scene advice. |

Each task has a sequential number, requirement, bundled guide and instruction. Its IDs or local artifact are for local inspection only. Count a claimed task as submitted when rechecking saved evidence clears its IDs or its whole requirement. A partial sheet keeps pending cells. A claim, working report, status query or successful process exit alone cannot satisfy an outstanding requirement. Counts describe guided tasks, not a file total. Existing legacy commands remain usable. Their actions can advance the actual review without recording a guided claim. Progress fields are additive and outside the selection and recovery journals.

### Four P0 changes for interrupted reviews

1. **Use numbers for decisions.** Transcribing a list of long IDs caused an invalid item on a 16-cell grid. Keep the opaque run ID in a local variable. The launcher resolves the original numbered cells from the pending subset of the current grid. It binds video decisions to the current clip and evidence keys. Existing readers can continue using the full task metadata.
2. **Put Python in charge of the next task.** Before opening the evidence call `curation-begin --run RUN --batch N` separately. N is `task.number`, independent of the grid page. Save the actual judgments with `curation-submit --run RUN --batch N decisions.json`. Use the [numbered payloads](../skill/is-photo-curator/references/curate.md#执行循环). Finish takes no file. The response contains the next task, a blocker or the final check. Never run untrusted shell strings from a folder.
3. **Distinguish receipt, inspection and saved work.** A working report issued together with submission can disappear between two browser polls. The page retains the current photo page, pending cell count, number of verified tasks submitted and age of the last submission even if the tab misses the transition. Batch numbers describe sheets, while submissions include scene checks, clip reviews and event planning. Use elapsed time only to describe silence.
4. **Give the user a safe way back.** Offer a local copy action alongside diagnostic export when reports stop. Ask the user to check the original conversation first. Repeated interruptions can justify trying Extra High or a stronger vision-capable model. Retain authorization, scope, selections, caches and recovery journals. Copying neither sends a message nor changes the model.

#### Validation and recovery

Before starting or submitting a batch the launcher checks the current task, reconnects to the matching desk or restarts a stopped service, and checks the deployed modules. A busy incompatible desk prevents submission. The run lock serializes guided actions. Begin records a fingerprint of the run, task, ordered mapping and evidence version. Each existing writer checks that binding inside its operation lock before saving. Reject missing starts, wrong tasks, mismatched evidence, repeated or out-of-scope cells and replay after a successful submission. The photo binding includes the grid image digest. Check source freshness before accepting photo or video judgments. If a source or grid changes, leave saved choices untouched and check the inventory before resuming. The guided photo payload must cover all remaining cells on the sheet. Use the existing manual commands for cross-sheet corrections. After a partial manual save or lost response, request `curation-step` again and inspect only the remaining cells. A correction can reopen an earlier requirement, including finish after event planning. A successful command alone never qualifies as final verification.

| Condition | Workbench behavior |
| --- | --- |
| Preparing media | Keep measured clocks, previews and stall detection. No agent recovery button during encoding. |
| Review ready, no report | Show **素材已准备好，等待 AI 开始复核** or waiting for the next batch. Keep the buddy idle. |
| Unclaimed for 30 / 60 / 120 seconds | Show age, then **复制继续指令**, then suggest diagnostics and optional model changes. |
| Claimed without a start | Acknowledge receipt and show the sheet size. Wait for an actual start before inspection animation. |
| Actual start or saved decision | Show the reported focus and genuine arrivals. Repeating identical reports cannot renew the clock. |
| Claimed or working review quiet for 120 seconds | Offer the same copy action. Long reviews can still be running. |
| Quiet for 240 seconds | Suspend active scanning. Preserve the last report. Silence cannot prove the session ended. |
| Disconnected, blocked, paused, checking or verified | Hide the copy action. Reconnect, diagnose, respect the pause or follow verification as appropriate. |

Use `operation_at` with older clip and update timestamps as fallbacks. Waiting counts toward wall time. Browser polling cannot claim work. The prompt contains no paths, IDs, media or service addresses. Paste it into the original conversation only if the agent has stopped.

> $is-photo-curator 继续当前文件夹未完成的事件筛选。请读取当前轮次与未完成任务，沿用原有范围和授权，复用已有分析、预览缓存和用户选择，从上次进度继续。持续执行直到最终核验通过。遇到错误先诊断并尝试安全恢复。不要重新扫描、重置选择或重复已完成的分析。

## Repair before photo review

An unchanged source can have a missing preview, e.g. after an earlier helper failure. An index can also exist with missing IDs or point at a page generated with blank cells. In either case a running local server and zero claimed batches can look like an idle agent.

1. Rejoin with the same `curate` menu, scope and audio settings. An active archive journal takes precedence. For pending photo work, validate preview presence, the numbered ID and path mapping, and all required 16-cell pages before accepting a fast resume.
2. On failure, re-enter preparation under the existing locks. Rebuild missing still previews from original files after checking their stored digest. Preserve existing choices, holds and review evidence. Recheck unique embedded Live identifiers for recovered photos, respecting existing pairs and manual video decisions. Invalidate even a complete index if its cells may have been blank.
3. Publish the index after the pages. A decoder error must never become an invisible cell or an automatic recommendation. A persistent failure blocks guided review with a count. Check permissions, tools, disk space and the original. Follow the manual photo protocol for verified unreadable media only. Repeating `grids` alone cannot repair missing stills.
4. Request `curation-step` for the returned run. If rebuilding invalidated an outstanding batch, use the new number. Never replay an old sheet. Require final verification as usual.

Diagnostics include `missing_photo_previews` and distinguish `PHOTO_PREVIEW_INCOMPLETE` and `PHOTO_GRID_INCOMPLETE` from inactivity. These findings describe local evidence at export. They include no image data, filenames, helper stderr or original paths.

Regression checks cover cached helper errors, deleted JPEGs, partial indices, missing pages, stale claims, ambiguous Live matches, saved user choices, unreadable originals and redaction. A separate synthetic volume check starts with 223 photos, 115 indexed and 75 cached thumbnails. Expect 14 pages, all 75 valid files reused, 148 restored, an inspectable first batch of 16, and unchanged source digests. This tests recovery through the first batch. It does not measure model quality or mixed-folder performance.

## Diagnostic handoff

Choose **导出诊断** on the progress page or in **反馈**. If the service is unavailable, select the same folder and send `$is-photo-curator 导出选片诊断`. The launcher prints a temporary ZIP path without starting a service or scanning media. Browser export includes the current tab's recent events. CLI export can probe the local FFmpeg version. Unsupported fields are unknown. Neither route uploads anything.

Inspect the archive before sharing. Give the coding agent the ZIP, the selected model name, the command without personal paths, the expected outcome and the point where the reply ended. Start with the diagnosis and compare timestamps with the last saved operation. The records are evidence of reported activity only.

| Archive entry | Meaning |
| --- | --- |
| README.md, diagnosis.json | Guidance and schema 2 findings and suggested recovery |
| environment.json, run-summary.json | Available versions, mode, counts, verification, worker lock snapshot, claimed/submitted counts, active and last claimed requirement |
| pending-work.json, timing-report.json | Outstanding counts and recorded phase seconds, including waits between updates |
| execution-timeline.jsonl, agent-operations.jsonl | Relative timestamps, known command starts and ends, operation types, durations, outcomes and counts |
| media-processing.jsonl, errors.jsonl | Recorded clip stages, failures and command errors |
| browser-events.jsonl | Up to 64 recent tab events and ages in seconds, empty on CLI export |

Read the last command and elapsed milliseconds together. A completion record includes a start offset and duration. A start without an end may indicate a running command or incomplete trace. A held worker lock is a point-in-time observation and cannot identify which conversation owns it. The last requirement is a category only. A working report can arrive separately from a claim. Old runs may lack claim records.

The local trace rotates at about 512 KiB. Export keeps up to 2,000 matching records. Trace failures must not interrupt analysis. Only predefined categories, numeric counters and constrained version fields are exported. Omit paths, file names, raw IDs, session URLs, tokens, arguments, text, transcripts, media, stacks and chat content. A report still reveals device versions, workload size and timing. Delete it after troubleshooting. Tab history may include an earlier review on the same local origin.

## Diagnosis and acceptance checks

| Reproduce on synthetic media | Expected result |
| --- | --- |
| Keep a preparation lock past a wait deadline | Wait again. No success, second scan or AI decision inferred. |
| Release it before finishing preparation or change run | Request recovery or a workspace check. Preserve choices and journals. |
| Prepare 223 photos and four videos, leave the first task unclaimed | REVIEW_NOT_CLAIMED, no simulated inspection. Verify the 30, 60 and 120 second states. |
| Request the first sheet twice, refresh status and submit | REVIEW_SUBMISSION_PENDING until covered. One outstanding task, first 16 cells, unchanged activity time on repeated calls. Last sheet has 15 cells. |
| Leave review pending with identical status reads | AGENT_REVIEW_PENDING. After 240 seconds AGENT_ACTIVITY_STALE may appear. Three repeated status reads with unchanged counts can flag REPEATED_NO_PROGRESS. |
| Disconnect a tab and reconnect | Retry the service. Restore the actual state. Browser export includes SERVICE_DISCONNECTED. |
| Leave a pending event plan or missing video evidence | No successful receipt. Resolve missing work and verify before editing. |
| Inject filenames, credentials or unknown trace fields and try cross-origin export | Fields omitted, request denied. Export leaves inventory and progress unchanged. |
| Run a fresh small-model session on a mixed folder | Observe the entire loop without a reminder. If it stops, capture the ZIP **before** resuming. Confirm restored work and no duplicate submissions. |

Automate local behavior with `python3 -B -m unittest discover -s tests -v` and `python3 -B tests/check_live_events.py chrome` or `webkit` on a configured machine. Browser fixtures exercise the real launcher and simulated quiet periods. Native Windows and individual model behavior need separate validation.

## Faster reviews for video-only folders

The target is a 10% reduction in median elapsed time from launching Event Review to a verified editable desk on a video-only workload. Measure preparation and guided review separately. Local scripted timings exclude model inference and cannot establish a real agent speedup. Mixed photo and video scheduling is outside this change.

### Media processing

- Keep the full 1280-pixel playback derivative, audio, skim, tone mapping, timestamps and highlight criteria. An existing valid preview and plan still bypass generation. No cache migration is needed.
- Reuse source colour information within the process, keyed by path, file identity, size and change timestamps. Output verification and final checks of original files stay independent.
- Within one clip, allow two still extractions or two contact sheet cells at a time. Keep sample times, signatures, missing cells and sheet order. Only the coordinator publishes progress. Finish the stills before encoding. Never run two playback encoders at once for this operation.
- On macOS a finished playback copy can supply motion samples while the local presence detector runs. Wait for both before ranking. Keep quiet moments, failed detector handling and fallback plans. Concurrent work counts once in wall time. These helpers also serve individual videos in other workflows. Photo review still follows the same schedule.

### Guided review

Use the usual workspace launcher. Start each claimed batch with `curation-begin`. Read `video.id` and `video.duration` to identify the current clip. Treat `submission_shape` as field descriptions and produce a fresh judgment following the guide. Keep the top-level review token when supplied. The launcher owns source hashes, context keys and revision binding.

| Requirement | Inspect | Submit one row |
| --- | --- | --- |
| visual | Run the grid command, locate this clip in the index, inspect its cells and any required adjacent evidence | decisions |
| selection | Check coverage and compare takes. Inspect authorized cues and obtain detail frames for visual picks | context_reviews |
| overview | Use active pick IDs and trimmed times. An explicitly reviewed empty selection is valid. Preserve protected edits | items with a summary, moments and a timeline covering the full duration |

The clip packet excludes original filenames, transcripts and reviewer notes. Evidence commands use launcher arguments. Follow the user's scope even if old audio evidence exists. A successful response can include `accepted_batch` with the previous run, number and requirement alongside the next task. Begin that task directly. Recover a lost response with `curation-step` and never replay the previous selection on the overview task. Completion still requires fresh verification for this run, zero outstanding work and `may_finish=true`.

### Verification

1. Run the same synthetic H.264 clip with audio in fresh folders on the same machine, alternating baseline and candidate order. Use `curate --menu 2 --no-open` and follow the guided loop through visual, selection, overview and event plan. Time to first claim and final verification. For a scripted comparison use identical fixture decisions on both sides.
2. Compare the playback and skim hashes, sampled JPEGs, signatures, both contact sheets and timings of candidate intervals. Ignore file-specific timestamps and keys. Reopen without clearing caches. Check that user changes persist and originals remain unchanged.
3. Repeat with a real agent on equivalent fresh inputs using the same model, reasoning level and permissions. Include speech, a quiet action, a late action and a clip with no independent highlight. Record wall time, retries, manual prompts, missed highlights and any unavailable evidence. Stop rollout if playback, evidence, protections or completion checks regress.
