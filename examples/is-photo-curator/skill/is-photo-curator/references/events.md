# 事件整理 Beta

Use the existing local workspace. The calendar is an optional review route. Keep the photo and video desks, their selection state, and their recovery tools available.

**Guided events task.** Use [the numbered loop](curate.md#执行循环). Begin before inspection. Use the returned chronological items as the numbering authority. In each scene use `numbers` in place of `ids`. For a cover use `cover_number`. Read `event-plan` for short clip candidates and bind optional related links programmatically from that inventory. Submit once with `curation-submit`. Only use the direct plan writer below for manual work.

## Open and review

For **2** alone or **2，帮我按事件筛选这个文件夹**, check switching and recovery first, then run `curate --menu 2`. Continue pending work at step 2. Hand off immediately on verified `ready`. On an open-only first visit, let `events` launch the calendar before scanning. A completed inventory means the desk is ready for manual choices. The local preview button follows its own playback job. Neither action creates AI recommendations.

1. Follow [Switch desks](../SKILL.md#switch-desks--切换工作台) first. A switch requires editable review. Prompt for 一键还原 on an active Classic round and verify completion before launching `events`. A first visit inventories the folder. An existing one resumes. If `status` reports `event_run`, `events` follows that run. Reopening, refreshing and switching tabs should all show live progress until verification. Do not start a second scan or ask the owner to begin selecting. During a color update, the calendar offers read-only groups and ready playback. Show this page immediately. Let missing playback copies and filmstrips finish in the background. A preview is not a completed switch. Check that the events response has zero display_pending items, no active display job and no display error. Do not rerun analysis. An open-only request stops here. The page labels time-based candidates until an event plan has been reviewed. A standalone video archive uses its own video desk.
2. For pending review, follow [curation](curate.md) on the same run and collect the inventory with `event-plan`. Preserve earlier valid photo recommendations and clip edits. For a new or incomplete review, follow the linked photo, video, and Live Photo protocols in SKILL.md. Use the timeline to compare adjacent shots and clips, then verify selections against their alternatives. If user-authorized evidence is unavailable, describe the gap. Do not claim semantic analysis from timestamps.
3. Run `event-plan` again for the current inventory and local IDs. Compare contact sheets, source times and reviewed clip evidence, including authorized dialogue, at each possible scene boundary. For an existing desk with reliable reviews, reuse its saved findings and spot-check representative images, video frames and transitions. A group number gives an existing comparison set. Preserve sets within a scene unless visible evidence justifies separating them. Do not treat a whole activity as one duplicate group.
4. Build the plan below. Write it as UTF-8 JSON inside the selected runtime on the photo device. Use `event-plan` with that batch. Verify coverage and event details. In a full curation run, leave the progress page in place until `open-curated` succeeds. Report actual counts of grouped media, screenshots, recordings and unresolved items. Never mark a user's group complete, select exports, generate a movie or confirm file operations during a test of the real collection.

## Matching short clips

The inventory lists playable unresolved clips separately in `candidates`. Review their frames against nearby activity even for durations under 15 seconds. Files without a validated independent recording type may still clearly belong to an event. For a confident match, add an optional `"related":[{"id":"<candidate ID>","sha":"<candidate sha>","title":"<observed action>","advice":"<why the moment is worth keeping or checking>","pick":{"at":1.0,"end":3.4}}]` to the event, outside scenes. Only use the same local day. A visual match shows a playable card at its shooting time and preserves its unresolved type, location and existing event progress. Do not claim the clip is a reviewed standalone movie, selected cut or export. Never link a paired Live attachment. Leave ambiguous material in the separate tray. Recheck links when changing plans. For every linked clip in a curation task inspect adjacent frames over its duration, and authorized time-coded speech if configured. State what the clip adds relative to nearby material. Supply a specific advice string (up to 360 characters) and optionally one verified replay interval in original seconds inside the duration. Leave out the interval if uncertain. Never copy the sample times or quote unreliable transcription. If only the match is known, leave the advice absent and report the review as pending. A title alone conveys no recommendation. Keep prior validated links during incremental reviews. A replay is advisory only and does not enable archiving or automatic inclusion.

Completed events open the library via **查看精选集**. A focus link never starts a movie. Open all completed events to make cross-event selections. Open the three movie styles from the library footer. Only choosing a style starts a preview. Keep movie checkboxes independent of all underlying photo or video decisions.

## Planning rules

- Keep each event within one local capture day. Label filename times and avoid guessing dates from file modification times. Keep undated sources under 时间待确认.
- Group by activity, participants, surroundings, light and continuity in context. A time gap or a change of camera alone is weak evidence. Use a reliable location only when available. Identify distinct activities even on the same day. Two photos and a clip can tell a complete story. Choose a representative still or video, give the event a concise concrete title, a summary of what happened and a specific idea for a short film or photo collection.
- Collect unrelated fragments in one **日常随拍** per day, last on that date. Within it, put related stills and clips together by moment. Order by shooting time. Avoid imposing a story on unrelated material. Give a useful selection suggestion in the idea field.
- Group similar photos for comparison. Use the best still to preserve a glance or composition and a clip for action, dialogue or ambience. Describe what each contributes and what overlaps in the scene advice. Never count an attached Live Photo movie as a separate video. Keep screenshots, confirmed screen recordings and uncertain files separate.
- Show screenshots, confirmed screen recordings and unpaired video candidates in separate, initially expanded preview grids below the events. Open images at full preview size and play available videos with sound. A preview never confirms an independent video, changes a pairing or selects a file. Unresolved files stay in place.
- Explain the whole Live Photo decision. A saved rejection with a later audio note shows **未选中 · 建议听原声**. Do not call it kept or imply that the motion part survives by itself. Show the outcome for the actual checkbox. Mention specific sound-only reasons in group advice when relevant.
- Within each scene use the original photo groups and numbering, scoped to visible scene members. Keep singletons independent. Group operations and the large photo viewer stay inside one comparison group.
- All scenes default to expanded. The user can finish, defer or revisit each group. Progress lives on the source device. Editing an accepted choice or cut makes that group pending again. Completed groups feed the event library. A retained video contributes its active picks, or one full-source reference for a reviewed whole recording without picks. Neither requires saving a copy. Do not mark events done to populate the library. The library records references. **导出精选集** copies only checked items, grouped by date and event. Export before removing any source. Only the user's final **确认整理全部文件** invokes the shared move journal. A failed preview or held file stays in place. Use the original desk for recovery.

## Batch format

On macOS append the batch path to `event-plan`. On Windows add `-Batch '<path>'`. Replace all example values with actual local inventory IDs. Supply the exact inventory digest and every eligible ID once. Each event must have at least one scene. Do not include file paths in place of IDs. Never reuse a plan across different collections.

```json
{
  "inventory": "<inventory>",
  "events": [
    {
      "title": "<event title>", "daily": false, "cover": "<photo ID>",
      "summary": "<specific memories>", "idea": "<creative suggestion>",
      "scenes": [
        {"title":"<scene title>", "ids":["<photo ID>","<video ID>"], "advice":"<cross-media reasoning>"}
      ]
    }
  ]
}
```

When a collection changes, inspect new boundaries and publish an updated full plan. Keep prior IDs and decisions when the material is unchanged. Distinguish the Beta library at `?next=1&events=1&library=1` from the original all-selections library.

## Filing and hints

On event pages, hovering for half a second or focusing a marked control shows help for AI reasons, Live playback, original choices, smart playback and moment markers. The footer always explains when files move. The final dialog lists original destinations, including the motion component of static-only Live photos. Filing uses 保留 and 待删除 for both ordinary photos and videos, with separate 截图 and 录屏. Pending files stay in place. The original desk can restore a completed filing without removing exports.
