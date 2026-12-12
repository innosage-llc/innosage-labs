# What makes a second drive worthwhile?

**Product decision** · Start with a crossing someone already recorded. Give its owner a useful replay before asking for data. Make the next contribution answer a specific question about that place. A second recording can show a different approach, weather or light that the first person could never provide alone.

[Try the exercise](sample/first-drive.zip) · [Use an agent](README.md#try-it-with-your-own-agent) · [Run a field trial](FIELD-GUIDE.md) · [Master roadmap](https://github.com/innosage-llc/innosage-labs/issues/267)

## What people get elsewhere

This is a review of public product documentation and operator descriptions. The promises below describe what each product offers. Conversion, retention, image quality and willingness to contribute have not been compared in a user study.

| Product and evidence | What the user gets | Decision for Road Atlas |
| --- | --- | --- |
| [Google Maps Immersive View](https://blog.google/products-and-platforms/products/maps/google-maps-october-2023-update/) and [Street View Studio](https://support.google.com/maps/answer/7546470?hl=en) | A traveler can preview a route. A creator can publish a 360 recording and attach a separate GPS track. | Lead with one moment a viewer can understand. Unlocated owners should benefit immediately and retain the option to add GPS later. |
| [Mapillary Tools](https://github.com/mapillary/mapillary_tools) and [Map features](https://help.mapillary.com/hc/en-us/articles/115002332165-Map-features) | A mapper can process sequences in batches, pair footage with a track and derive features from multiple observations. Position quality depends in part on the image locations. | Make import scriptable for a local agent. Separate media time, camera position and inferred object position. Preserve original timing when extracting a preview. |
| [Bee Maps feature history](https://beemaps.com/blog/your-bee-is-mapping-the-world) and [coverage requests](https://beemaps.com/blog/the-map-comes-alive-new-features-bee) | A map customer can see observations over time and ask for a fresh view of a particular place. | Give contributors a list of unanswered questions. First use existing recordings. Recompute missing views from approved history. |
| [Project Sidewalk](https://sidewalk-madison.cs.washington.edu/about) | A volunteer can label a small part of a street or validate another person's label. | Give someone with no drive a useful role. Preserve disagreement. A reviewer checking a claim and a driver making another pass are two different contributions. |
| [Mapilio for OpenStreetMap](https://www.mapilio.com/openstreetmap) | A mapper can check visual evidence before deciding whether to edit a map. | Require a human to confirm the place and feature. No automatic edits or proximity-only merges. |
| [Cyclomedia Street Smart](https://www.cyclomedia.com/en-us/products/street-smart) | A field team can share a viewpoint, inspect assets and measure with calibrated depth. | Carry a bookmark into the editor. Reserve measurement claims for calibrated inputs with error bounds. |
| [Insta360 Auto Edit](https://onlinemanual.insta360.com/app/en-us/operation-tutorial/edit-function/auto-edit) | A camera owner can turn a long recording into an approachable highlight. | The first payoff should happen before registration. Provide a small ready-to-open exercise and a short private preview. Keep the source time visible. |
| [dashcam.bike reports](https://dashcam.bike/maps/) | A community sees locations reported by participants. The publisher explicitly distinguishes reporting frequency from actual danger. | Show how many distinct contributors have recorded a place and what remains uncertain. Do not infer road safety from report counts. |
| [Nexar scenario data](https://info.getnexar.com/corner_cases) and [Bee Maps video API](https://beemaps.com/docs/api-reference) | Teams can find relevant driving scenarios and clips instead of searching complete trips manually. | Index candidate moments with repeatable source times. A research release would need separate rights, privacy controls, labels and evaluation. |

[GitHub's contributor guidance](https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/setting-guidelines-for-repository-contributors) also informed the short [first-drive guide](FIRST-DRIVE.md). Make the expected output, a fallback and a small acceptable contribution visible from the README.

## P0 user stories and acceptance checks

These are priorities for this pilot. The implementation column describes the current branch. A successful test with a generated fixture cannot tell us whether someone will come back.

| Priority and person | User story | Observable outcome | Implementation and remaining risk |
| --- | --- | --- | --- |
| P0 · Curious visitor | I want to see why a four-camera drive is worth keeping before I install anything. | The README shows the two image rows. A single action reveals the rear stripes at 4.7 s. A second action restores the original instant. | Offline exercise, four generated views, a reset and a local file picker. Test the experience on unfamiliar desktops. |
| P0 · Camera owner | I want my agent to turn one recording into something I can watch, even without GPS or an account. | A new private folder contains the page, a silent clip and nine thumbnails per output view. A stitched 2:1 export yields four projections with a single input identity. | Local preview and manual angle comparison. Raw vendor formats still require export. Filename hints cannot establish synchronization. |
| P0 · Owner with a useful moment | I want to return to the same detail on the full recording without hunting for it again. | A bookmark loads with the same source clips in any order and rejects a mismatched set. It moves the editor to original elapsed time, resets visibility and clears consent. | Guest replay and private previews share a bookmark format. The user checks the frame. Editor decode still depends on the browser. |
| P0 · First-time contributor | I want to know who will see what before I decide to help. | One local feedback draft can be inspected without account creation. A separate pilot form shows what will be sent and supports saving without a location. | Explicit choices, a feedback template and a private bookmark. Raw footage and direct contact details stay out of public issues. Local output still contains identifiable imagery. |
| P0 · Returning mapper | I want to know which of my existing drives adds information. | The place list can narrow to a second contributor, missing night or rain coverage, or a same-day disagreement. A second contributor can add a distinct observation to that exact place. | Filters, place link, independent approval and dated comparisons. People must verify the exact place despite coarse map coordinates. |
| P0 · Unlocated contributor | I want to explore alongside a second driver before finding my GPS. | Switch drives at matched progress, without creating a map pin, shared location or independent revisit. A supplied track disables the simulated layout. | Separate review and one simulated report per drive. Check [Neighbor drives](README.md#two-drives-one-player) using distinct, coincident and incomplete tracks. |
| P0 · Reviewer and owner | I want the record to improve when a track or better explanation arrives. | Unplaced work stays off the map. Existing pins remain visible during review. A GPS save immediately retires the simulated report. Withdrawal removes future availability in the atlas. | Existing pilot history, GPS gaps, review, correction and withdrawal. Past downloads remain with their recipients. |

## What to show in a three-minute demo

1. **00:00–00:30** · Open the ZIP. Compare the same second with the same crossing. Explain why the views complement one another.
2. **00:30–01:20** · Have the agent prepare one locally selected recording. Check a view and save one private bookmark. Show the six-field compatibility draft. Close the page without sharing.
3. **01:20–02:10** · On the fictional atlas find Paper Bridge with the disagreement filter. Compare both visits. On a separate local test atlas load a bookmark with its matching clips. Leave the frame uncertain until inspected.
4. **02:10–03:00** · Using prepared, approved examples, show what changes when someone else makes a pass. End with one missing approach or lighting condition. Keep all recorded material private unless separately cleared for the audience.

## How to decide whether to expand

The primary measure is **distinct crossings with approved reports from at least two contributor accounts** in a fixed ten-crossing trial. Use the existing [field guide](FIELD-GUIDE.md) target of eight. Also track median capture days to a second contributor, same-day disagreements and correction or withdrawal outcomes. An alias is an account signal. It cannot prove different individuals or independent recordings.

| Proposed test | Target before widening | Evidence to collect |
| --- | --- | --- |
| Five new visitors without coaching | Four can explain the time offset and find the first useful control within one minute. | Observe the task with the fictional ZIP. Record success and elapsed time only. |
| Five owners with different supported exports | Four obtain a useful private preview and a matching bookmark in under five minutes after prerequisites are available. | Ask for voluntary coarse outcomes, including failures. Keep input files local. |
| Permission comprehension | All five can identify the difference between a bookmark, a pilot save and a shared report before proceeding. | Ask who can read each result. Any surprise triggers a copy or flow fix. |
| Two-person revisit | At least eight of ten agreed crossings have an approved second contributor. All deliberately nearby negative cases stay separate. | Check distinct accounts, approvals, manual place confirmations, conflicting observations, withdrawal and re-export. |

These numbers are proposed targets. No field conversion rate, independent pass count or accuracy score is claimed. The sample and checks use fixtures. No automatic analytics are required.

## What comes after P0

- Let a contributor explicitly preserve several angle offsets in a private evidence bundle. Evaluate agreement against independently selected times across camera models.
- Let a pilot operator request a particular approach at a known place and show the contributor which question their accepted report helped answer. Begin with one small opt-in group.
- Evaluate local candidate selection against human labels before exposing confidence estimates. Require separate permission, review and redaction for any media sharing or research dataset.
- Defer public precise trajectories, automatic map merges, navigation advice and model training. A date, a coarse pin and a visual profile can be sensitive even without a video.
