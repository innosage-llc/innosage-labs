# Help during a local review

## User goal

Answer three questions from the current desk. What has happened to my files? What can I safely do next? What will I lose if I start over?

Open **帮助** in the header on the progress page, Classic, Event Review, separate photo/video tabs or the collection library. Select **English** to change the drawer language for this tab. Opening help reads the current folder's review record. It does not start an analysis or contact a model. The existing five menu numbers stay unchanged.

## Seven user journeys

| Situation | Action | Expected result |
| --- | --- | --- |
| I need a break | Choose **暂停分析** in Help. Wait for **分析已暂停**. | The current local operation can finish safely. Subsequent AI batches cannot publish against the paused claim. **暂停动效** and closing the tab only affect the display. |
| The counter stopped | Check the last reported action and the original Codex chat. If the agent has stopped, copy the resume prompt into a chat for the same folder. | Resume from persisted evidence. A quiet interval alone cannot establish whether a model is active. Avoid parallel agents. |
| I want a different model | Pause, wait for acknowledgement and select the model in Codex. For remaining work, paste the resume prompt. For new advice, choose **重新进行 AI 分析** first. | The browser never changes models or sends chat messages. A completed round needs reassessment to obtain new recommendations. |
| I want to start over | Open **重新开始或撤销重置**, choose the intended effect, read the impact and confirm. | A new analysis waits for the copied command. **恢复上次快照** can recover the last saved review for unchanged media. |
| I want another desk | Pause active analysis. If already filed, return to the photo result, choose **一键还原** and wait for verification. Copy the command for Classic (1) or Event Review (2). | Reuse compatible choices and analysis. Separate tabs remain available by name. |
| Where are my originals? | Check the filing record before changing desks. Use **一键还原** on the photo desk to undo filing. | Analysis and event completion leave originals in place. Explicit confirmation files eligible originals in 保留、待删除、截图、录屏 in Event Review. Pending deletion requires a separate user decision. Exported copies remain. |
| I need help diagnosing a problem | Download the diagnostic ZIP, inspect it and attach it manually with the troubleshooting prompt. Ask for menu 5 to check the installed version. | The local report describes steps, timing and error categories. The run version may differ from the installation. A disconnected desk offers the diagnostic command. |

## Choosing a reset

| Help action | Changes | Preserves |
| --- | --- | --- |
| 恢复 AI 推荐 | Replaces manual photo choices and holds with existing recommendations, including applicable Live Photo advice. Event completion must be checked again. Requires completed photo analysis. | Prior judgments and video choices |
| 重新进行 AI 分析 | Invalidates unprotected photo advice, scene checks, video judgments, summaries, Live Photo notes, event assignments and completion. | Manual choices, holds, accepted corrections and protected video edits, including queued excerpts |
| 恢复初始工作状态 | Clears current review choices, feedback, holds, clip edits, recommendations and event completion. | Inventory, source pairing, usable previews, local evidence, audio preference, exported files and filing history |
| 恢复上次快照 | Replaces current review metadata with the previous snapshot, subject to source checks. | The displaced review becomes the new single undo point. A fresh run must revalidate results. |

These actions cover the shared review in this folder, including videos when invoked from Classic. The selected desk determines which material is analyzed next. Use Event Review for a combined reassessment. A clean round is a logical reset. It does not erase the hidden work directory, delete media or simulate a first installation. Old review metadata may contain private filenames and feedback. Keep snapshots on the local machine and out of diagnostic attachments.

## Independent reassessment

When the user confirms reassessment or a clean round, the copied command and guided tasks ask the agent to inspect each pending batch again. They can reuse valid previews, sampled frames and authorized evidence. A pause within the new round keeps its completed batches. Restoring a snapshot also restores its review intent.

The launcher signals `independent_review`. For each file submission, copy the `review_token` string from `curation-begin` to the top level of a newly written decision object. The token derives from the run, batch and evidence. An unchanged file from an earlier round is rejected before any writer runs. Inspect the current task and evidence again after rejection. The launcher removes the token before invoking existing writers. Ordinary reviews, old workspaces and fileless `finish` keep their existing formats.

This check catches accidental replay. It cannot prove how a model reached its conclusion. Independent reviews may agree. In acceptance testing, inspect the observed evidence reads and decisions in addition to checking the final receipt.

## State and safety contract

- The local service owns review state. Its existing origin and directory token checks apply to help actions. The drawer polls while open, exposes a single expanded topic, and uses an explicit confirmation screen for reset and recovery. A second window that changes the review invalidates the confirmation.
- A pause request is scoped to one run. The worker checks after inventory and at poster, video, audio and review boundaries. A pending request can wait through a long decode or a batch save. The worker lock serializes acknowledgement with publication. Acknowledgement drops the active claim. Resuming requires a new instruction, fresh batch number and evidence check. A process currently producing a model response must be stopped in Codex if immediate interruption is necessary.
- Reset requires an editable shared inventory and an idle or paused review. Active filing, unresolved recovery and standalone video archives retain their existing recovery workflows. The service checks worker, preparation, context and operation locks and revalidates inventory before changing metadata. A changed or missing source requires reconciliation.
- The service stores a private transition record and replaces individual review JSON files atomically. A failed write attempts rollback. If interrupted, the pending record blocks normal locked writes. Use Help to recover the pre-change state. Destinations are derived from known review files and validated media identifiers. Originals, export paths and filing journals are outside the write set.
- Reassessment, clean start and snapshot restore issue a new paused run. Copy the resume command after selecting the intended Codex model. Only final same-run verification with no pending requirements unlocks Event Review. Preserve visual-only authorization. Never infer success from the animation, a live local server or time elapsed.
- The drawer uses native browser controls and the existing local Python service. It adds no model call, analytics service or automatic upload. AI review can still send the evidence shared with the chosen model to its provider.

See [verification](../tests/README.md#help-and-recovery) and the [review protocol](reliable-curation.md).
