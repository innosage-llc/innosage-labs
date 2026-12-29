# Photo Curator v2 · Product promises and user journeys

## What users should be able to trust

A parent may have twenty similar clips of a birthday party. The sharpest frame and the only recording of a child's answer can belong to different clips. Photo Curator should help that parent find both, explain which evidence it used and leave the final choice with them.

| User need | Product promise | What to verify |
| --- | --- | --- |
| Get started on Windows | A private runtime avoids machine-wide changes. Optional sound models require approval. | Run the [PowerShell launcher](../skill/is-photo-curator/references/platforms.md) on a clean account and again offline. Reuse the installed tools. |
| Control privacy and time | Choose smart review or open only. Choose sound separately. | Menu 1 adapts to the folder. Live Photos can still have sound. Menu 3 starts no AI review or transcription. A new folder may need an inventory. |
| See progress and resume | Menu 1 shares a clickable local workbench link. Saved batches survive a pause. | Open the link on the media computer and resume the same run with its previous audio scope. |
| [Find the second dive](events.md) | Browse by day, shared activity and scene, then jump to a specific photo or clip. | Follow a moved snapshot, change the event and undo it. Verify choices stay intact. |
| Find a moment by sound | Eligible recordings can be reviewed using timed dialogue, ambient events and visual evidence. | A greeting can justify a pick even during a static shot. A missing model or a quiet recording alone cannot justify discarding it. |
| Know what was checked | **声音能力** distinguishes tool configuration from actual video and Live Photo coverage. | With only one engine, expect **部分就绪**. Imported subtitles, silence, missing tools, failed decoding and skipped analysis have different meanings. |
| Keep a better Live Photo | Playback returns to the current cover. Preview another frame, compare manually, then confirm **设为静图**. Sound advice remains separate. | Playback and browsing leave the saved still unchanged. Switching to still only warns when protected sound would be lost. |
| Stay in control of output | Review, export and cleanup are separate decisions. | Inspect the library before export. Check the discard count, destination and companion files before confirming cleanup. |
| Upgrade safely without losing work | All runtime state stays under one hidden root `.photo-curator/` using nested version slots (`.photo-curator/v2.1/`). Originals never move; legacy v1 flat files, sibling slots, and existing `.photo-curator-v2/` backups stay intact. | Test fresh init, active v1 round guard, inactive flat v1 coexistence, atomic non-destructive `.photo-curator-v2/` adoption, sibling slot isolation, and loud rejection of higher incompatible schema versions. |
| Get help privately | Diagnostics explain processing gaps without including recordings or dialogue. | Inspect **导出诊断** and compare the report with the coverage panel using the definitions below. |

## Advisory review measurements

The summary leads with pending checks, holds and gaps in coverage when present. Open **Review details** for evidence and **Token details** for [run-specific token usage](review-usage.md). The summary distinguishes measured work, simulations and missing data. Only supported API-key reviews show a cost estimate. These numbers are advisory.

The [generated fixture benchmark](../benchmarks/README.md) shows work, coverage and decision quality alongside optional usage comparisons. It replays the same review checks in isolation. Its measurements remain outside the required promise totals.

## Live analysis activity (PC-13)

During analysis, three dots beside the current action and the robot’s inspection gesture continue between reports, including on a narrow screen. A fixed **14 / 18** can be normal. Only a report can change the count, estimate basis, selected items or media position. Without a reported clip the robot looks around. A filmstrip requires frames from the current item. The moving dots carry no completion estimate.

For mixed folders, the photo batch keeps its own deadline. After handoff, **准备预览与线索** follows the current local preparation report, including the switch to visual or sound analysis. The elapsed clock counts the overlapping work once. A local clip without a new report for 30 seconds or a preparation or review without a report for two minutes becomes a quiet wait. A missing worker calls for recovery. Fresh valid reports resume activity.

**暂停动效** stops animation while reports continue. The system motion setting applies immediately. The action, last report and counts remain readable. Opening a preview suspends the animation. Waiting for a batch or submission, loss of connection, pause, failure and completion also stop it.

Synthetic Hero examples · [14 / 18 between reports](evidence/analysis/held.gif) · [Current clip and authorized frames](evidence/analysis/playing.png) · [Two-photo inspection at 390 px](evidence/analysis/scene-390.png)

The [browser check](../tests/test_v2_analysis_motion.cjs) replays controlled progress snapshots over locally generated media. It measures visible movement across ordinary polls and checks that inactive views stay still.

## Automatic efficiency (PC-15 and PC-10)

The [efficiency summary](review-usage.md) appears on the completed workbench before expansion. Menu 1, resume and a confirmed fresh analysis use the same collection path. The mixed regression checks a verified saved result with 98 reviewed photos, 71 Live Photos, 29 sound checks, 17 grounded videos out of 18 and eight events. These are fixture observations. They never set eligibility or weaken verification. PC-10 checks the same summary in the desktop and narrow layouts, including Help and reload. PC-15 checks the read model independently of the browser. An increase in measured or estimated work is advisory.

The review can pass even when usage is unavailable. PC-15 distinguishes absent, stale or insufficient records from zero calls, partial coverage, local estimates and measured responses. Ordinary submissions can use matching Codex decision records or request counts supplied by a host adapter bound to this run and batch. A direct OpenAI API response can supply counts without Codex, even when pricing is unknown. Local estimates need enough matching evidence and work without Codex.

PC-10 checks that the collapsed summary explains the Codex condition when neither measurement nor estimation is possible. **Why unavailable?** and Help explain the evidence gap and direct API exception in English and Simplified Chinese. A missing price or unknown payment method never triggers this warning.

## Additional audio analysis (PC-14)

Open **声音能力** to check the device and opt in for this folder. **开始声音分析** keeps your existing picks. Once the local task starts, the same listening agent and reported count appear above **选片** and **精选素材库**. Browse, search, filter and play while changes, exports, movie creation and review wait. Other folders stay editable.

Returning, refreshing and reconnecting query the original job. A connection gap keeps this folder read-only until the local server confirms its status. Completion, partial results and failure restore editing on the current tab. Retry only missing work. **查看声音线索** opens the results. Copying an optional incremental review instruction does not start AI review or change an earlier review’s scope.

The [browser check](../tests/test_v2_audio_pass.cjs) drives the shipped server and worker in disposable folders with matching names and synthetic media.

## Review continuity

Menu 1 covers preparation, evidence review, required checks and a verified handoff. The agent shares the Menu 1 link while the local worker is running. Keep that conversation active. The workbench may remain open for browsing.

| What appears | What it means | What to do |
| --- | --- | --- |
| Preparing previews or sound | The local worker is preparing evidence. A numbered photo batch can already be ready. | Review the official batch while local preparation continues. |
| AI 复核尚未开始 or 等待 AI 更新进度 | Two minutes without a report. The workbench pauses the activity animation. | Check the saved and remaining counts. |
| 暂无新的 AI 复核报告 | Five minutes without contact. The host could still be working. | Check the original conversation. |
| 请检查原对话并接续复核 | Fifteen minutes without contact. The outstanding batch is recoverable. | If the conversation has ended, copy the continuation into the same folder’s chat. |
| 本地准备已中断 | A local preparation checkpoint is stale and its worker lock is free. | Use Menu 1 to resume with existing choices and the same sound preference. |
| Editable workbench after verification | The same run passed final checks with zero pending requirements. | Inspect recommendations before any export or cleanup. |

**Example** — If 40 batches were saved and batch 41 stopped after evidence was opened, the workbench should still show 40 saved. The next reviewer checks the current receipt, inspects batch 41 again and submits it once. If the submission had already landed, the next task takes its place. Downloading a diagnostic archive, reopening the browser and leaving the animation running cannot start an AI conversation.

### What happens during a mixed review

A single local worker can prepare video previews and enabled sound while the reviewer inspects photos. Both paths join before any dependent work. Live Photo batches deliver assigned stills and bounded cues together. Long evidence keeps a per-item retrieval command. A combined list returns up to ten group and boundary checks per checkpoint. Each video carries its sheets, available cues and any needed follow-up commands. Existing user decisions and original media remain separate from cached evidence.

**Timing** — The elapsed clock counts overlapping work once. Expand **如何计时？** for concurrent preparation durations. **等待领取任务** measures unclaimed time. **无新报告** records the portion after two minutes without reported review activity. The interval before that threshold may also include waiting. Neither measure establishes inference latency. Older timing is corrected only when consecutive records establish the unclaimed interval.

**Support** — Start with `diagnosis.json` in the exported ZIP. Separate current blockers, recovered errors and observations. Check contact age, last commit age, the active requirement, attempts and remaining counts. A free local lock cannot establish that the host ended. Missing host timings remain unknown. A screenshot reclassified during review can keep its numbered cell. Missing pages, changed generation or mapping errors require repair only while a photo or group task depends on that grid.

See the [recovery protocol](../skill/is-photo-curator/references/curation-guide.md#handoff) for build checks, ownership transfer and duplicate receipts.


## Journeys

### 1. Start reviewing without an audio setup decision

Menu 1 starts immediately after required platform setup. A new folder starts with sound analysis off. Playback and subtitle import work independently. Open **声音能力** and try **试听「生日快乐」**. The highlighted phrase plays from a bundled synthetic clip, even offline. The example uses no media from this folder. The waveform, highlighted phrase and listening button stay visible in every state, including a ready device with existing results. Real results appear separately below the action. Expand the results summary for counts by media type and channel.

1. **Configure the device once.** Choose **复制安装指令给 Codex**, paste into Codex and send. Copying alone changes nothing. Expand **这台 Mac 的配置与指令** or **这台 Windows 的配置与指令** to inspect the exact prompt or request one component. English and Mandarin Chinese are the priority. Apple Silicon uses Qwen3-ASR 1.7B and a timestamp aligner (about 6.5 GB plus runtime). Windows and Intel Macs retain multilingual Whisper. Existing working engines are reused.
2. **Return to verify.** Return to the workbench or expand the device details and select **重新检查**. While the panel is visible it checks pending setup every four seconds. **安装中** and **验证中** mean an installer is active. **尚未验证** can indicate files from an older installer or an interrupted task. Check progress before retrying. **部分就绪** means one model can run. **需要修复** requires a reported failure or missing media tools. Retry only affected components. Reopen the workbench if the current server still has an old environment.
3. **Choose once per folder.** **本文件夹声音分析** enables local analysis for videos, screen recordings and paired Live Photos. During AI review the assistant may read assigned time-coded speech, subtitles and sound tags. No second approval is needed. Turning it off stops future sound analysis and preserves saved results. Never share the session URL in public reports.

### 2. Catch up after a visual review

1. Reopen the same folder with Menu 3. In **声音能力** enable this folder and choose **补充声音分析**. This prepares required previews and fills eligible missing or failed channels, including items outside the current filter. Completed channels and imported subtitles are reused. Review choices, trims and Live Photo covers stay intact.
2. Choose **有声音线索** to see matching items across videos, screen recordings and Live Photos. **对白 / 字幕** counts utterances and imported lines. **环境声** counts candidate events. One asset can contribute many of each. A completed detector can return zero labels. Select **查看失败原因** to isolate failed items. A device can be **已就绪** even when individual recordings failed.
3. Play a timestamp on a video card. The player offers synchronized captions, **查找对白** or **查找字幕**, and **环境声** when present. Tap a Live Photo to see its own lines and replay a timestamp. **自动字幕** can be hidden. Playback returns to the saved cover. Verify the words or suspected sound by ear. Captions are preview overlays. The originals and exported footage are unchanged by this feature.
4. Choose **复制增量复核指令给 Codex**, paste in the folder’s Codex session and send. The browser runs local detection. The assistant separately reviews pending cues and saves advice. Refresh the desk when it finishes. Full Menu 1 is optional. The folder switch must remain on during the review.
5. Check the decision before accepting it. For a greeting cut short by an existing range, play the entire line and choose **合并加入** if appropriate. For an audible response that adds meaning to a still, compare **完整实况** and **仅留静图**. Only the owner applies these edits in the incremental flow.
6. For deliberate video reanalysis use **批量与设置 → 批量分析视频与声音**. Check the scope first. Keep the tab open for this batch action.

#### How to read the evidence

| What you see | What it establishes | How to verify |
| --- | --- | --- |
| 声音待 AI 复核 | The item has current cues without a matching sound review or citation. Visual picks can already exist. | Play the timestamp. Run incremental review when ready. |
| AI 已复核，未引用 | The reviewer inspected the current evidence and returned no sound recommendation. | Check for a mistaken transcript or an incidental background sound. |
| AI 已引用声音 | A recommendation links to a real cue on this version of this item. These items are included in the reviewed count. | Read the reason and replay the cited moment. Check full, partial or absent coverage by the current video selection. |
| 已选 or 完整实况 | The current selection covers the line or retains motion for a kept Live Photo. | Verify the selected range or retention mode before export. |

A citation alone does not establish that a selection changed or that the new result is better. Match the timing, proposed reason and current selection before acting. Replacing a source or transcript invalidates older advice. Video search can match dialogue and tags. Live Photo text is fetched on demand for a single pair, so use the sound filters to find it.

### 3. Find a sentence without installing a model

Open **查看详情 → 导入 SRT / VTT** on a prepared video. Select a UTF-8 file up to 4 MB. Clear restrictive filters, search for a phrase such as **生日快乐**, then click **跳至** on a matching video. Use **查找字幕** or **查找对白** in the player to see other matches, listen and adjust the range. **下载 SRT** includes the complete dialogue on the source timeline. A subtitle may differ from the recorded words. A multi-track transcription may include voices absent from first-track playback and export.

### 4. Understand gaps and recover safely

- A plain **声音能力** badge indicates optional models are absent. Ask for **配置本机声音分析** or import subtitles. **未分析** means there is no current result. **未识别到对白** can still accompany meaningful sound. Listen before deciding.
- For iPhone MOVs with AAC and spatial APAC, transcription uses regular audio even if ffprobe identifies APAC only by tag. Screen captures with separate regular microphone and desktop tracks still mix both. For older failures reopen on the new version and choose **补充声音分析**. A file with only an unsupported track may still need imported subtitles.
- The workbench shows current evidence per item. In the diagnostics ZIP, `audio-report.json` shows capabilities at export time and cumulative processing attempts since instrumentation began. Retries and imports count again. Cache hits do not count. Video elapsed time includes context collection such as screen analysis. These totals cannot establish model accuracy or the number of unique media reviewed.
- On Windows use **回收站 → 还原** while files are still present. Workbench undo is for eligible files retained in **待清理**. Use that folder on removable or network storage when recycling is uncertain. Emptying either destination can remove the recovery path.

## Release checks

| Coverage | Evidence or remaining work |
| --- | --- |
| Automated | [Tests](../tests/README.md) cover launcher action parity, model combinations with simulated engines, stale preview requests, synthetic media, subtitle preservation, diagnostics filtering and cleanup. |
| Chrome on macOS | Checked a synthetic video with a Chinese filename and spaces. Generated a preview, imported SRT, searched for a phrase and opened the matching timestamp. |
| Native Windows acceptance | Still required on Windows. Use a disposable folder, a standard account, Chinese and spaced names, a long nested path, HEIC with paired HEVC MOV, a standalone video with dialogue, a silent clip and a clip without an audio track. |
| Model acceptance | Still required with real models. Test speech alone, ambience alone and both. Interrupt an approved setup, retry, reopen offline and confirm the configured components survive. Compare a known greeting and laughter against the timeline and confirm uncertain labels remain reviewable. |

For the Windows pass, check Menu 1 followed by Menu 3, preview-only and preview-with-transcription, a visual-only resume, and a manually changed Live Photo still. Verify source hashes after review. Check recovery using disposable copies only. Record OS, architecture, browser, revision and the failing step. Exclude private filenames, transcripts and session links.

### Time report after review

Open **本轮分析用时报告** below the folder name after a verified run. The summary highlights the longest measured stage. Expand stages for their share of elapsed time and individual steps. Where recorded, open the video and photo batch list for detail. Those intervals already count toward the stage totals.

The clock includes waiting and pauses. A review interval can include time waiting for an agent update. Unclassified time has no reliable stage attribution. Older runs without a timing record have no report. Reopening results does not start the clock.

### One analysis mode

Option 1 starts or resumes smart review across the folder. A photo filter only changes what is visible. A folder containing only photos still gets event planning. When upgrading an old photo-only run, option 1 refreshes the inventory under a new run ID, retains saved choices for unchanged files and includes standalone videos. Old batch submissions cannot modify the new run.
