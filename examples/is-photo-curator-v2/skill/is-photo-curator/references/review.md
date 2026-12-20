# Photo and Live Photo review

Use the installed scripts/workspace.py with the same --root for each command.
Start from the current curation-begin result. Inspect every assigned cell on its numbered sheet and adjacent sheets for cross-page continuity. Keep distinct moments. Only group shots with visible evidence of the same subject and continuous action. Respect manual choices.

Submit actual observations for every assigned number with curation-submit. Example shape for one photo:

    {"decisions":[{"numbers":[1],"keep":true,"reason":"Sharp face and a distinct expression"}]}

Use false for a weaker duplicate with a specific reason. Use null only for confirmed unavailable visual evidence, with the reason. Never infer still sharpness from a Live Photo motion fallback. Include the current review_token when supplied. For live_review use the cues described in curation-guide.md and cover every assigned number. Use {"number":1,"cue":null} when no cue warrants retention.

## Before finishing

1. Run group-check and scene-check. They list pending work, without marking it reviewed. Open the indicated sheets. Photo N is on grid page 1 + floor((N-1)/16).
2. Check the full membership of each group. For each boundary inspect both sides. Correct wrong groupings before recording judgments. Never generate blanket confirmations.
3. Save up to ten observations at a time with apply-review <file.json> using a temporary JSON file outside the media folder. Example shape only:

    {"scene_coherence":[{"numbers":[1,2],"subject":"Cyclist","continuity":"Same rider approaching the bridge"}],"scene_separations":[{"numbers":[2,3],"reason":"View changes from the bridge to an indoor portrait"}]}

4. Repeat both checks after each save. If an edit changes the list use the new numbers. When both lists are empty run curation-step --run <RUN> --begin and use the returned finish submission command without a file. If rejected, resolve outstanding checks and retry the current task. Do not reset.
