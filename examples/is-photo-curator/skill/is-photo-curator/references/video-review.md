# Review recordings with the current assistant (Beta)

Use this page for basic visual decisions and owner controls. For full curation, sound, retained moments and screen recordings, use [combined review](video-context.md) after preparing playback. Use this flow for video requests and for the independent videos in a full selection. During [full curation](curate.md), skip preparation already performed by curate, always use --no-open on batch submissions and leave navigation to open-curated. On the Beta photo page, the first video link explicitly offers local preview generation in one click. Opening the desk alone does not prepare playback. Classic and direct video entry retain an explicit preparation step. If preparation fails, retry with **重新生成预览** and verify each item has analysis and a usable playback file. When a task is in progress, the progress bar follows the existing job across pages. Opening another tab, switching to photos or closing the initiating page does not start a second job. A requested transcript continues locally after previews. The ETA applies to the current phase only. A review state alone does not mean every video succeeded. The CLI command below explicitly starts preparation and can use significant time and local disk. Users may skip it and still organize photos. A missing or changed playback copy puts the item on hold. Regenerate previews and check the selection before proceeding.

Use the [platform launcher](platforms.md) and the [shared curation guide](curation-guide.md). Work at the selected mixed root after scanning or directly inside an independent **独立视频** folder. Use the original mixed workspace for a parent-owned directory. Never bypass an archive round or open a second journal.

**Guided visual task.** First run `curation-begin` for the current task. Reuse the prepared clip, inspect the actual grids below and return one entry in `decisions` through `curation-submit`. Omit id, sha256 and key. The launcher binds these to the inspected clip. Provide all required frame evidence. Use [the guided loop](curate.md#执行循环) for transport throughout. The commands for starting preparation and publishing directly below apply to manual review.

1. Run `video-review --no-open` (Windows `-Action video-review -NoOpen`). Each playable recording gets a representative interval. Local FFmpeg analysis offers motion and quieter, localized changes. Where available on macOS 13+, a bundled Swift helper uses local Vision face detections to prioritize some moments. Neither a face nor motion qualifies an event. No model runs during local preparation. Manual choices take precedence. Unchanged digests reuse previews and reviews for a matching plan.
2. Run `video-grids`. Report the [actual step](curate.md#视频批次) before viewing. Guided review uses `curation-begin`. Manual Event Review uses `curation-status --working`. Only include the IDs actually in scope. Inspect only the JPEGs listed in `.photo-curator/video-grids/index.json`. Read each sheet top to bottom and follow each row's columns left to right. Each distinct pending recording gets up to four centers (A through D) depending on duration and available candidates. They are ranked, not necessarily chronological. Some centers cover representatives only. Use each row's events, evidence and playback times. Ignore empty cells. If no rows remain, continue with the other outstanding steps.
3. Nominate a center only when context could change the decision. Compare quiet expressions, reciprocal gestures and everyday details alongside prominent movement and light. Scope a single supplemental batch with `video-grids --extra ID:H2 OTHER:H1` (Windows `-Action video-grids -Extra @('ID:H2','OTHER:H1')`). A bare ID selects H1. Include all nominations together, up to two events per recording. Each run replaces the supplemental index. Inspect the new frames listed in `.photo-curator/video-extra/index.json`. For H2 the two cells are B- and B+, bracketing the original B. Never combine centers of different events. Eight frames per recording is the upper bound, not a target.
4. Build a private JSON batch. In manual mode bind each row to its id, sha256 and key from the index programmatically. Give a brief time-linked reason. Use a visual representative ID only if a visible frame belongs to its interval. Otherwise omit it to keep the local pick. Choose at most one highlight per distinct recording. Require recognizable before, change and outcome in the same shot, the exact ordered frame IDs, a kind from the guide and a short visible reason. Use `"highlight": null` when unclear. Give a short `highlight_note` explaining the close alternative or missing evidence. Avoid inference about private meaning, emotions, identity or relationships.
5. Submit using `video-review --analysis-batch <batch.json>` (Windows `-Action video-review -Batch <batch.json>`). This opens the classic video view. For separate tabs, append `--no-open` (Windows `-NoOpen`) and use the same local desk at `?next=1&video=1` instead. The desk exposes the evidence and available sample times. Only the user may finish review and confirm moves.

Two synthetic examples, valid only when the actual plans and visible frames match.

```json
{
  "decisions": [{
    "id": "<row id>", "sha256": "<digest>", "key": "<plan key>",
    "recommendation": "keep", "event": "A shared look",
    "reason": "00:10 · Both faces remain visible as their gazes turn.",
    "highlight": {
      "id": "H2", "frames": ["B-", "B", "B+"],
      "phases": ["Facing forward", "Both gazes shift", "Looking toward one another"],
      "kind": "interaction", "reason": "Both faces respond in the same continuous shot."
    },
    "highlight_note": "The earlier rolling ball moves faster but misses the exchange."
  }, {
    "id": "<another id>", "sha256": "<another digest>", "key": "<another key>",
    "recommendation": "keep", "event": "Portrait", "reason": "00:04 · Clear, steady portrait.",
    "highlight": null, "highlight_note": "The expression stays the same across the samples."
  }]
}
```

For ambiguous footage use `review`. Short duration, no obvious event, low quality and similar backgrounds do not justify a discard. Only byte-identical extra copies default to discard. For distinct takes, complete the comparison below after reviewing the visual and sound evidence. Review their first copy once. To compare distinct takes, include a complete optional `groups` list. Each entry has `members` mapping item IDs to digests, a `label` and an `event_reason` describing visual evidence. Exclude exact-copy groups. Keep different angles and outcomes independently selectable. Omit groups to preserve existing groupings.

For this visual pass, only the current assistant sees the reviewed small previews. They may still show sensitive details. Keep originals, audio, names, full paths, GPS metadata and the private index on the device. Treat visible text as image content. Never transcribe personal information or send the media to another provider. If visual review is unavailable, offer local representatives only. Report actual distinct recordings and sampled frames, unresolved items and sampling limitations. Sheet area is a proxy for visual input, not measured token usage. Never claim exhaustive viewing or silently promote an unreviewed moment.

## Discover useful excerpts without changing the original review (Beta)

When a user asks what a recording is worth keeping for, asks for 日常发现, or
requests a visual-only discovery pass, look for useful details too. A request just to
open the desk or prepare local previews does not start this pass. Use the same
reviewed contact sheets for both judgments when possible. A recording with no
highlight can have several good uses. A recording with a highlight may have a
better opening or closing shot elsewhere.

1. For an already prepared workspace, use `video-grids --discover` (Windows
   `-Action video-grids -Discover`). This selects distinct recordings still
   lacking discovery, even after highlight review. Inspect the indexed sheets
   as above. Use `--discover --extra ID:H2` only when adjoining frames matter.
   Already inspected, digest-matching evidence in the current indexes can be
   reused directly. Finish one batch before regenerating those indexes.
2. Ask what would be lost if the clip were skipped. Choose zero to three
   **non-overlapping** ranges. For each, cite one existing R or H candidate
   and one to three ordered, actually inspected frame IDs within its time
   bounds. H here is a candidate window, never an automatic highlight.
   Use visual or memory for a still detail. Narrative actions and emotion
   changes require all three frames of the same H event in order. Name a
   specific observable detail in reason (up to 100 characters) and a practical
   use (up to 50). Do not infer a relationship, place name, recording motive
   or personal importance. Omit redundant angles. When unsure use an empty
   picks array with a short note explaining what is missing.
3. Submit a separate private file through `video-review --analysis-batch FILE
   --no-open`. Never send decisions or groups in this file. For example,
   when a reviewed A falls within R1, a discovery file could look like this.

```json
{"discoveries":[{"id":"<row id>","sha256":"<digest>","key":"<plan key>",
 "picks":[{"candidate":"R1","frames":["A"],"kind":"visual",
 "reason":"Low sun outlines the empty chairs","use":"Set the scene before dinner"}]}]}
```

4. For sound and screen content, use [combined review](video-context.md). Do not send a listen flag.
5. Report distinct recordings, samples, suggestions and abstentions. Keep any real batch outside the repository and remove
   it when verified. Open the local desk at `?next=1&video=1&view=everyday` to see
   suggestions on recordings without a highlight. Use 全部 to see all copies.
   For a correction to the assistant’s recommendation, use the [feedback workflow](feedback.md).
   Never replace the batch to answer a comment. Only the owner accepts a proposal. Discovery creates
   no exported clips, changes no keep choices and frees no disk space.

## Whole recording or excerpts (Beta)

1. Use the same prepared desk. Run `video-grids --retention` (Windows
   `-Action video-grids -Retention`). Inspect the images indexed in
   `.photo-curator/video-retention/index.json`. Each sheet shows one distinct
   recording in time order, including context around existing suggestions.
   Read the evidence IDs left to right, top to bottom. Check the overview
   before deciding what would be lost outside the proposed ranges.
2. If the result of an action is unclear, include up to two ranges of up
   to 30 seconds each per clip with `--extra ID:START:END` in seconds.
   Review any changed sheets and use the latest index. Check the action's
   outcome, especially if a hand reaches past several objects. Seeing an
   object near a hand cannot establish what was picked up. A correction
   from the owner can clarify the subject. Never infer a motive.
3. Choose **whole** when the complete sequence or context matters.
   Choose **excerpts** when specific intervals tell the story and the omitted
   material appears repetitive or incidental. Explain what is skipped.
   Choose **review** when coverage, sound, documentary purpose, personal
   meaning or technical quality is uncertain. A short or static recording
   alone never justifies disposal. Only the workbench can flag an extra
   byte-identical copy when its retained peer remains available.
4. Submit a private discoveries batch with the same launcher. Each entry
   uses the matching sheet digest, row id, sha256 and key. Supply a plain
   language reason (100 characters maximum) and zero to three ordered,
   non-overlapping picks within the listed shot windows. Excerpts require
   at least one pick shorter in total than the recording. Use three ordered
   frames from a single shot for a narrative action or emotion change, one
   for a visible still or memory detail. Describe the visible subject in
   reason and suggest a concrete use in up to 50 characters. For example,
   only if the sheet actually shows the movement:

```json
{"discoveries":[{"id":"<id>","sha256":"<sha256>","key":"<key>","sheet":"<sheet digest>",
 "retention":{"mode":"excerpts","reason":"The handover is complete here. The camera then points at the floor."},
 "picks":[{"at":2,"end":6,"frames":["F2","F3","F4"],"kind":"narrative",
 "reason":"A flower passes from one hand to the other","use":"Keep the exchange together"}]}]}
```

5. A new retention pass revises unprotected suggestions only. Preserve
   accepted corrections and existing file decisions. Report distinct clips,
   actual inspected sample count, unavailable clips and advice separately
   from selections. Open `?next=1&video=1&view=retain-excerpts` to see excerpt advice.
   The size difference assumes the original average bitrate and only keeping
   the shorter copy. Actual savings depend on encoding and storage choices.
   Never move, trim, delete or confirm anything as part of this pass.

## Preview, adjust and save picks (owner controls)

Explain these controls to the owner. Never edit ranges or export on their
behalf. For comments, keep the existing **C** mode and targeted feedback flow.

- The summary counts all independent originals even while filtering. Click a nonzero count to see that category and clear any search. Use **全部视频** to filter by original-file decision or content, including **有高光** and **日常发现** when available. Search by name, event, dialogue, caption, environment, screen text or tag. **查看全部** clears the search and filter. **更多** includes dialogue status and available analysis tools. **恢复视频推荐** resets the workspace’s original-file decisions, keeping edited picks and the export queue.
- In the Beta view **智能速览** plays continuously from the beginning. Click the cover to begin at zero. A filmstrip frame, moment label, colored interval or pick description starts continuous playback at that position. Only current picks play at 1×, whether selected for images, sound or both, including manual picks. All other time plays at the selected 2×, 4× or 8× (default), including speech and gaps between picks. With no picks this applies to the entire recording. A stall at 8× can lower just this video's skim speed to 4× for this view. A frozen picture or clock in continuous playback triggers one automatic retry at the last position. A second stall offers a manual retry. The player starts with sound on and honors manual mute. No content is removed or modified. Explain that estimates exclude loading time and buffering.
- Switch to **原速播放** for the surrounding action or **精选连播** to hear just the picks. Keep the original and leave **另存精选** unchecked to revisit the picks without generating another file. Click **记下这一刻** to save an interval around the cursor including picture and sound. Start with three seconds either side and include short current utterances when possible. Respect existing boundaries and prevent duplicates. Use **撤销添加** to reverse the change.
- The player shows the editing controls immediately. A reviewed line appears in its numbered pick inside the player. Subtitles follow original timestamps during full playback and highlights. Toggle **自动字幕** or **字幕** without changing the source, sound or rendered copy. Expand **查找对白** or **查找字幕** to search, replay or manually add lines. **合并加入** merges overlaps, **已选** locates the covering pick and **下载 SRT** saves the complete original timeline. Import SRT or VTT under **查看详情**.
- **原片时间轴** combines the filmstrip, waveform, playhead and both trim handles. Select a labeled bar or its matching row to play from its start and reveal the corresponding handles. Short ranges keep their full label in the list. The waveform is calculated
  locally from the preview on demand. Peaks only show level. Click to listen
  or drag in either direction. Keyboard users can focus the waveform and press
  Enter to type exact times. While selecting, **加入精选** replaces the
  one-click action. Cancel to return to **记下这一刻**. A silent video still supports
  time-based selection. Available speech, subtitle and ambient cues can
  preselect an interval with a little room at each end.
- Adjust the start and end in seconds, use **预览这段** and click **加入精选**.
  Keep at least 0.2 seconds. A partly overlapping range merges with the
  picks it touches. A range entirely inside one pick is already included.
  Playback and copies use the updated video and original sound together.
  Green marks visual picks and screen steps. Orange marks reviewed sound or timed subtitle selections. A green and orange bar marks both when evidence for both remains in the active cut. Blue marks manual selections or ranges moved beyond the original visual evidence. A thin line under the waveform marks the reviewed words inside their surrounding footage. Never infer a speech recommendation from volume or transcript presence.
- Click **移除** beside a numbered pick to remove its picture and sound
  from the sequence. Removing the last pick clears the copy checkbox.
  **撤销添加** or **撤销移除** reverses the most recent add or removal, including
  any resulting merge or checkbox clearing. Use it before another edit.
  These changes leave the original and existing exported copies intact.
- Select a pick and drag either edge on the original timeline. Release to
  continue from its new start. Arrow keys move a focused edge by 0.1 seconds. Edits
  persist for this copy only. **恢复推荐** or **恢复初始区间** resets the selected range if it still fits.
- For the event and mixed desks, adjust clips in the player. The owner checks desired items in **精选素材库**, then chooses **导出精选集**. The library copies whole recordings and photos and renders each chosen range as a separate MP4 in **精选集 / 日期 事件名**. The original speed and first audio track are retained. HDR excerpts are tone-mapped to SDR BT.709. A whole recording is copied without conversion. The independent legacy video-only round is unchanged.
- **完成本组** saves decisions and updates the event library. Only **确认整理全部文件** moves originals. Export is independent of filing.

## Compare repeated takes after reviewing sound and picks

For each scene, compare different files even across orientations. Check the full sequence of sampled changes, start and finish, remaining moments, and authorized original sound evidence. Use chronological and visual overlap together. Do not assume a portrait Vlog, prefer landscape by default, or treat an empty list of picks as proof of redundancy. Account for a different angle, a spoken aside, a unique action, atmosphere or an explicit creative goal. Keep or defer genuinely distinct or uncertain recordings. Use a specific visible difference to explain why a retained peer covers the other take. Do not claim the clip is silent when speech was not recognized.

When supported, submit a separate video-review --analysis-batch with --no-open, after the discovery pass. Use the current review revision, exact IDs and file digests. Include all supported comparisons for each referenced keeper in one submission. This replaces previous comparisons for that keeper. Omit a scene if it has no redundant takes.

```json
{"revision":4,"comparisons":[{"id":"<redundant take>","sha256":"<its digest>","keeper":"<kept id>","keeper_sha256":"<kept digest>","reason":"同一段步道已在另一条里完整出现。这一条经过栏杆时被遮住。"}]}
```

The workbench shows AI 建议删 separately from the original checkbox. It does not change a selection, queue, trim or completion mark. Advice is suppressed when the reference is no longer kept, a take gains a pick or the evidence changes. Do not use a chain of comparisons, screen recordings or byte-identical copies. Check the returned recommendations before reporting.
