# Photo Curator v2 · Product promises and user journeys

## What users should be able to trust

A parent may have twenty similar clips of a birthday party. The sharpest frame and the only recording of a child's answer can belong to different clips. Photo Curator should help that parent find both, explain which evidence it used and leave the final choice with them.

| User need | Product promise | What to verify |
| --- | --- | --- |
| Get started on Windows | A private runtime avoids machine-wide changes. Optional sound models require approval. | Run the [PowerShell launcher](../skill/is-photo-curator/references/platforms.md) on a clean account and again offline. Reuse the installed tools. |
| Control privacy and time | Choose full review, photos only, or open only. Choose sound separately. | Menu 2 skips standalone video preparation. Live Photos can still have sound. Menu 3 starts no AI review or transcription. A new folder may need an inventory. |
| See progress and resume | Menu 1 shares a clickable local workbench link. Saved batches survive a pause. | Open the link on the media computer and resume the same run with its previous audio scope. |
| Find a moment by sound | Eligible recordings can be reviewed using timed dialogue, ambient events and visual evidence. | A greeting can justify a pick even during a static shot. A missing model or a quiet recording alone cannot justify discarding it. |
| Know what was checked | **声音能力** distinguishes tool configuration from actual video and Live Photo coverage. | With only one engine, expect **部分就绪**. Imported subtitles, silence, missing tools, failed decoding and skipped analysis have different meanings. |
| Keep a better Live Photo | Playback returns to the current cover. Preview another frame, compare manually, then confirm **设为静图**. Sound advice remains separate. | Playback and browsing leave the saved still unchanged. Switching to still only warns when protected sound would be lost. |
| Stay in control of output | Review, export and cleanup are separate decisions. | Inspect the library before export. Check the discard count, destination and companion files before confirming cleanup. |
| Get help privately | Diagnostics explain processing gaps without including recordings or dialogue. | Inspect **导出诊断** and compare the report with the coverage panel using the definitions below. |

## Journeys

### 1. First review on a Windows PC

Start **1 · 智能筛选文件夹**. The agent checks for a private runtime and offers setup if needed. The initial audio check counts possible motion files by extension when optional tools are missing. A MOV can belong to a Live Photo. This count is provisional.

| Choice | Result |
| --- | --- |
| Configure missing models | Approve the selected downloads. Speech recognition and environmental sound detection operate independently. |
| Use current tools | Avoid downloads. Use available evidence and previously imported subtitles within the approved scope. |
| Visual only | Skip sound analysis and keep existing audio evidence on disk. |

Installing tools, analyzing locally and allowing the assistant to read transcript text are separate decisions. Approving a download does not authorize transcript access. For local-only transcription use the workbench. AI review uses selected previews and any text the user authorized. Never share the session URL in a public report.

### 2. Catch up after a photos-only review

1. Reopen the same folder with **3** and choose **视频**. Use **生成本地预览** or, with speech configured, **生成预览并转写对白**. Both actions prepare the folder's eligible videos.
2. Open **声音能力** to compare video and Live Photo coverage. For existing previews, **批量与设置 → 补充转写对白** processes missing or failed eligible speech. Existing subtitles and per-item audio opt-outs are preserved.
3. For a deliberate reanalysis use **批量分析视频与声音**. Check the scope before starting. Batch actions cover eligible videos throughout the folder, including ones hidden by filters. Keep the tab open. Stopping finishes the current item.
4. For Live Photos ask the agent for **补充实况原声分析**. Review **实况原声** suggestions against the still and surrounding shots. A sound suggestion does not change a manual retention choice.

### 3. Find a sentence without installing a model

Open **查看详情 → 导入 SRT / VTT** on a prepared video. Select a UTF-8 file up to 4 MB. Clear restrictive filters, search for a phrase such as **生日快乐**, then click **跳至** on a matching video. Use **查找字幕** or **查找对白** in the player to see other matches, listen and adjust the range. **下载 SRT** includes the complete dialogue on the source timeline. A subtitle may differ from the recorded words. A multi-track transcription may include voices absent from first-track playback and export.

### 4. Understand gaps and recover safely

- **未配置** means analysis tools are missing. Ask for **配置本机声音分析** or import subtitles. **未分析** means there is no current result. **未识别到对白** can still accompany meaningful sound. Listen before deciding.
- The workbench shows current evidence per item. In the diagnostics ZIP, `audio-report.json` shows capabilities at export time and cumulative processing attempts since instrumentation began. Retries and imports count again. Cache hits do not count. Video elapsed time includes context collection such as screen analysis. These totals cannot establish model accuracy or the number of unique media reviewed.
- On Windows use **回收站 → 还原** while files are still present. Workbench undo is for eligible files retained in **待清理**. Use that folder on removable or network storage when recycling is uncertain. Emptying either destination can remove the recovery path.

## Release checks

| Coverage | Evidence or remaining work |
| --- | --- |
| Automated | [Tests](../tests/README.md) cover launcher action parity, model combinations with simulated engines, stale preview requests, synthetic media, subtitle preservation, diagnostics filtering and cleanup. |
| Chrome on macOS | Checked a synthetic video with a Chinese filename and spaces. Generated a preview, imported SRT, searched for a phrase and opened the matching timestamp. |
| Native Windows acceptance | Still required on Windows. Use a disposable folder, a standard account, Chinese and spaced names, a long nested path, HEIC with paired HEVC MOV, a standalone video with dialogue, a silent clip and a clip without an audio track. |
| Model acceptance | Still required with real models. Test speech alone, ambience alone and both. Interrupt an approved setup, retry, reopen offline and confirm the configured components survive. Compare a known greeting and laughter against the timeline and confirm uncertain labels remain reviewable. |

For the Windows pass, check Menu 1, Menu 2 followed by Menu 3, preview-only and preview-with-transcription, a visual-only resume, and a manually changed Live Photo still. Verify source hashes after review. Check recovery using disposable copies only. Record OS, architecture, browser, revision and the failing step. Exclude private filenames, transcripts and session links.
