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

### 1. Start reviewing without an audio setup decision

Menu 1 starts immediately after required platform setup. A new folder starts with sound analysis off. Playback and subtitle import work independently. Open **声音能力** and try **试听「生日快乐」**. The highlighted phrase plays from a bundled synthetic clip, even offline. The example uses no media from this folder. Once the device is ready or results exist, the panel focuses on filling gaps and finding moments. Choose **试听示例** to bring back the demonstration. Expand the results summary for counts by media type and channel.

1. **Configure the device once.** Choose **复制安装指令给 Codex**, paste into Codex and send. Copying alone changes nothing. Expand **这台 Mac 的配置与指令** or **这台 Windows 的配置与指令** to inspect the exact prompt or request one component. English and Mandarin Chinese are the priority. Apple Silicon uses Qwen3-ASR 1.7B and a timestamp aligner (about 6.5 GB plus runtime). Windows and Intel Macs retain multilingual Whisper. Existing working engines are reused.
2. **Return to verify.** Return to the workbench or expand the device details and select **重新检查**. While the panel is visible it checks pending setup every four seconds. **安装中** and **验证中** mean an installer is active. **尚未验证** can indicate files from an older installer or an interrupted task. Check progress before retrying. **部分就绪** means one model can run. **需要修复** requires a reported failure or missing media tools. Retry only affected components. Reopen the workbench if the current server still has an old environment.
3. **Choose once per folder.** **本文件夹声音分析** enables local analysis for videos, screen recordings and paired Live Photos. During AI review the assistant may read assigned time-coded speech, subtitles and sound tags. No second approval is needed. Turning it off stops future sound analysis and preserves saved results. Never share the session URL in public reports.

### 2. Catch up after a photos-only or visual review

1. Reopen the same folder with Menu 3. In **声音能力** enable this folder and choose **补充声音分析**. This prepares required previews and fills eligible missing or failed channels, including items outside the current filter. Completed channels and imported subtitles are reused. Review choices, trims and Live Photo covers stay intact.
2. Search the resulting video clues. For new AI suggestions use Menu 1. Live Photo advice is available after review. Check **实况原声** before choosing still only.
3. For deliberate video reanalysis use **批量与设置 → 批量分析视频与声音**. Check the scope first. Keep the tab open for this batch action.

### 3. Find a sentence without installing a model

Open **查看详情 → 导入 SRT / VTT** on a prepared video. Select a UTF-8 file up to 4 MB. Clear restrictive filters, search for a phrase such as **生日快乐**, then click **跳至** on a matching video. Use **查找字幕** or **查找对白** in the player to see other matches, listen and adjust the range. **下载 SRT** includes the complete dialogue on the source timeline. A subtitle may differ from the recorded words. A multi-track transcription may include voices absent from first-track playback and export.

### 4. Understand gaps and recover safely

- A plain **声音能力** badge indicates optional models are absent. Ask for **配置本机声音分析** or import subtitles. **未分析** means there is no current result. **未识别到对白** can still accompany meaningful sound. Listen before deciding.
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
