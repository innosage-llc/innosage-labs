# 事件整理 Beta

Use the existing local workspace. The calendar is an optional review route. Keep the photo and video desks, their selection state, and their recovery tools available.

**Guided events task.** Use [the numbered loop](curate.md#执行循环). Begin before inspection. Use the returned chronological items as the numbering authority. In each scene use `numbers` in place of `ids`. For a cover use `cover_number`. Inspect all `candidates` using the separate short-clip numbers below. Submit once with `curation-submit`. Only use the direct plan writer below for manual work.

## Open and review

For **2** alone or **2，帮我按事件筛选这个文件夹**, check switching and recovery first, then run `curate --menu 2`. Continue pending work at step 2. Hand off immediately on verified `ready`. On an open-only first visit, let `events` launch the calendar before scanning. A completed inventory means the desk is ready for manual choices. The local preview button follows its own playback job. Neither action creates AI recommendations.

1. Follow [Switch desks](../SKILL.md#switch-desks--切换工作台) first. A switch requires editable review. Prompt for 一键还原 on an active Classic round and verify completion before launching `events`. A first visit inventories the folder. An existing one resumes. If `status` reports `event_run`, `events` follows that run. Reopening, refreshing and switching tabs should all show live progress until verification. Do not start a second scan or ask the owner to begin selecting. During a color update, the calendar offers read-only groups and ready playback. Show this page immediately. Let missing playback copies and filmstrips finish in the background. A preview is not a completed switch. Check that the events response has zero display_pending items, no active display job and no display error. Do not rerun analysis. An open-only request stops here. The page labels time-based candidates until an event plan has been reviewed. A standalone video archive uses its own video desk.
2. For pending review, follow [curation](curate.md) on the same run and collect the inventory with `event-plan`. Preserve earlier valid photo recommendations and clip edits. For a new or incomplete review, follow the linked photo, video, and Live Photo protocols in SKILL.md. Use the timeline to compare adjacent shots and clips, then verify selections against their alternatives. If user-authorized evidence is unavailable, describe the gap. Do not claim semantic analysis from timestamps.
3. Run `event-plan` again for the current inventory and local IDs. Compare contact sheets, source times and reviewed clip evidence, including authorized dialogue, at each possible scene boundary. For an existing desk with reliable reviews, reuse its saved findings and spot-check representative images, video frames and transitions. A group number gives an existing comparison set. Preserve sets within a scene unless visible evidence justifies separating them. Do not treat a whole activity as one duplicate group.
4. Build the plan below. Write it as UTF-8 JSON inside the selected runtime on the photo device. Use `event-plan` with that batch. Verify coverage and event details. In a full curation run, leave the progress page in place until `open-curated` succeeds. Report actual counts of grouped media, screenshots, recordings and unresolved items. Never mark a user's group complete, select exports, generate a movie or confirm file operations during a test of the real collection.

## Matching short clips

Every candidate must have **one** decision. A clip can be part of an event without being cleared for filing. Never promote a file or move an original to make the plan pass.

- For guided `events`, open each `candidates[].artifact`. The sheet shows available frames left to right at `times` in seconds. Compare the action, people and surroundings with nearby reviewed media. `nearby` contains same-day item numbers and signed offsets in seconds (item minus clip), not a verdict. Open the local `nearby[].preview` images when present and compare movement, people, setting and light across neighboring clips. Inspect more frames if needed and use time-coded speech only where authorized and available. Do not assume silence. Clip numbers are independent of scene numbers.
- For a convincing same-local-day match, append `"related":[{"candidate":1,"title":"<observed action>","advice":"<what this adds to nearby media>"}]` to the event. Optionally add `"pick":{"at":1.0,"end":3.4}` inside a link for a verified replay interval. Use actual seconds, never sample values. Leave out the interval if uncertain. This is a viewing suggestion only. A linked clip is not a selectable independent video or an export.
- For a distinct, evidenced activity with no regular members, add top-level `"clip_events":[{"title":"<activity>","related":[{"candidate":1,"title":"<action>","advice":"<observed detail>"}]}]`. Group related short clips together. Prefer an existing same-day event when supported. Do not produce one event per file by default. These groups are preview-only.
- For insufficient, undated or unreadable evidence, add `"unmatched":[{"candidate":2,"reason":"<specific limitation>"}]` at the top level. Check local read failures before holding a clip. Never invent observations, force a match, use modification time as capture time or submit a blanket dismissal. Use an empty `events` list if only candidates exist and there are no regular items.
- **Second pass.** If `curation-submit` returns another events task, begin it. When `recheck_token` is present, use only this batch's newly numbered candidates. Inspect the alternate samples and compare each previous reason against nearby pictures and the already linked scenes. Submit e.g. `{"reuse_events":true,"recheck_token":"<returned token>","links":[{"event":1,"candidate":1,"title":"Boat","advice":"Same pier and boat as the adjacent scene"}],"unmatched":[{"candidate":2,"reason":"Sky only in both sets of frames, no shared landmarks"}]}`. Use actual evidence. Include `review_token` too if supplied. Add new `clip_events` if warranted. Previously accepted links are frozen during this pass. Do not resubmit them. Never force a match to reach a percentage.
- On the **first pass**, if `existing_events` is returned and the grouping still fits, submit `{"reuse_events":true,"links":[{"event":1,"candidate":1,"title":"<action>","advice":"<evidence>"}],"unmatched":[{"candidate":2,"reason":"<reason>"}]}`. Supply all decisions including previously linked clips. This replaces links but keeps existing groups and their progress. Include the supplied `review_token` whenever required. Never send both `reuse_events` and `events`.
- For **manual** `event-plan` only, use `id` and `sha` from its candidate inventory in place of each `candidate` number, including unmatched decisions. Full manual plans use `events` and do not support `reuse_events`. Titles are limited to 100 characters, advice and reasons to 360. Report how many clips were linked and how many stayed separate.

After verification, **视频归组** counts independent event videos plus associated shorts. **查看未归组** shows the outstanding reasons. For eligible held clips, the owner can use **设置归属** to choose a same-day event, create one or keep the clip separate. A missing reliable date blocks linking. Use **到原版确认类型** for unresolved Live Photo or file-type questions. Only confirmed independent videos enter the regular selection and filing flow.

Completed events with selectable media open the library via **查看精选集**. A focus link never starts a movie. Open all completed events to make cross-event selections. Open the three movie styles from the library footer. Only choosing a style starts a preview. Keep movie checkboxes independent of all underlying photo or video decisions.

## Planning rules

- Keep each event within one local capture day. Label filename times and avoid guessing dates from file modification times. Keep undated sources under 时间待确认.
- Group by activity, participants, surroundings, light and continuity in context. A time gap or a change of camera alone is weak evidence. Use a reliable location only when available. Identify distinct activities even on the same day. Two photos and a clip can tell a complete story. Choose a representative still or video, give the event a concise concrete title, a summary of what happened and a specific idea for a short film or photo collection.
- Collect unrelated fragments in one **日常随拍** per day, last on that date. Within it, put related stills and clips together by moment. Order by shooting time. Avoid imposing a story on unrelated material. Give a useful selection suggestion in the idea field.
- Group similar photos for comparison. Use the best still to preserve a glance or composition and a clip for action, dialogue or ambience. Describe what each contributes and what overlaps in the scene advice. Never count an attached Live Photo movie as a separate video. Keep screenshots and confirmed screen recordings separate. Review uncertain short clips for preview links as described above.
- Show screenshots, confirmed screen recordings and remaining unlinked video candidates in separate, initially expanded preview grids below the events. Open images at full preview size and play available videos with sound. A preview never confirms an independent video, changes a pairing or selects a file. Unresolved files stay in place.
- Explain the whole Live Photo decision. A saved rejection with a later audio note shows **未选中 · 建议听原声**. Do not call it kept or imply that the motion part survives by itself. Show the outcome for the actual checkbox. Mention specific sound-only reasons in group advice when relevant.
- Within each scene use the original photo groups and numbering, scoped to visible scene members. Keep singletons independent. Group operations and the large photo viewer stay inside one comparison group.
- All scenes default to expanded. The user can finish, defer or revisit each group. Progress lives on the source device. Editing an accepted choice or cut makes that group pending again. Completed groups feed the event library. A retained video contributes its active picks, or one full-source reference for a reviewed whole recording without picks. Neither requires saving a copy. Do not mark events done to populate the library. The library records references. **导出精选集** copies only checked items, grouped by date and event. Export before removing any source. Only the user's final **确认整理全部文件** invokes the shared move journal. A failed preview or held file stays in place. Use the original desk for recovery.

## Batch format

On macOS append the batch path to `event-plan`. On Windows add `-Batch '<path>'`. Replace all example values with actual local inventory IDs. Supply the exact inventory digest and every eligible ID once. Each regular event must have at least one scene. Preview-only events belong in the separate `clip_events` array. Do not include file paths in place of IDs. Never reuse a plan across different collections.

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
