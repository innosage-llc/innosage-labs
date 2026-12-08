# Photo Curator token usage, caching, and large-folder processing

This guide explains what Photo Curator does locally, when an AI agent uses model tokens, how to read the observed input-cache metric, and which optimizations are already present or worth testing next.

## Short answer

Photo Curator does **not** send every original 4K photo through a separate model request as part of its local scanning pipeline.

It first inventories files, extracts metadata, creates smaller previews, detects exact duplicates and visual-similarity candidates locally, and builds chronological 4×4 contact sheets. The AI agent then reviews those visual materials, checks groups and scene boundaries, and may inspect individual previews for close calls.

The local file-processing stages do not consume model tokens. The agent's model calls do. Their usage depends on the agent, model, prompt and tool context, image detail, number of review passes, and any retries.

## 1. What runs locally

The scanner, preview generator, contact-sheet generator, HTML workbench, selection state, file operations, and restore records run on the computer that holds the photos.

### 1.1 Inventory and incremental rescans

The scanner walks the selected folder and its eligible subfolders. It skips hidden folders, Photo Curator's own working data, known archive folders, and symbolic links.

For a later scan, it can reuse existing records for unchanged files. It compares file size and modification time first; if the timestamp changed but a prior SHA-256 is available, it hashes the file to check whether the content is still identical. This can avoid rebuilding previews and losing saved selections for unchanged files.

This is local filesystem work, not a model request.

### 1.2 Preview generation

For supported photos, Photo Curator creates an orientation-corrected JPEG preview with a longest edge of up to 1,200 pixels and extracts available capture metadata.

The original 4K file remains in place and is not resized or overwritten by preview generation. The visual-review workflow uses the generated preview materials rather than requiring the agent to inspect every original at full 4K resolution.

Preview decoding, resizing, metadata extraction, and writing the preview are local operations.

### 1.3 Duplicate and similarity candidates

The scanner calculates a SHA-256 fingerprint to identify byte-identical files.

It also calculates a perceptual difference hash (dHash) from a small grayscale representation of the preview. Together with capture-time proximity, this creates candidate relationships for near-duplicates and bursts. In the current implementation, near candidates are considered when their dHash distance is at most six bits and their timestamps are within 90 seconds; a more restrictive two-second interval with reliable timestamps can mark a burst candidate.

These are **candidate signals**, not final visual decisions. A hash cannot reliably decide whether two frames show the best expression, a meaningful action, or a distinct moment. The AI review protocol still asks the agent to inspect the actual images.

Hashing and candidate construction are local and do not consume model tokens.

### 1.4 Contact sheets for visual review

The preview images are ordered chronologically and assembled into 4×4 contact sheets:

- Up to 16 photos per sheet.
- Each sheet is 1,440 × 1,200 pixels.
- Each cell preserves the preview's aspect ratio within its allotted area.
- An index maps each numbered cell back to its photo ID and source path.

The agent can review a group of photos in a compact visual layout, compare related scenes across sheets, and inspect individual previews for close calls.

**A 4×4 sheet is a batching and navigation technique, not a promise of 16× fewer model tokens.** The combined sheet is still an image input. Its tokenization depends on the selected model and image-detail settings. A single sheet may be cheaper or more convenient than sending many separate images in some workflows, but the actual token difference must be measured rather than inferred from the number of cells.

## 2. What can consume model tokens

Photo Curator itself does not make direct OpenAI API calls or manage an API key. The current Skill asks the active agent to use its enabled image-understanding capability. If that agent is configured to use an API-backed model, the agent's model calls appear in the associated API usage. If it uses a subscription-backed product, usage is accounted for under that product's plan instead.

The following parts can consume model tokens:

- Agent instructions, system/developer context, tool definitions, and conversation history.
- The user's task prompt and any file or tool results included in model context.
- Contact-sheet images and individual preview images submitted for visual judgment.
- Repeated visual checks, scene-boundary checks, group-coherence checks, and any re-analysis requested by the user.
- Model reasoning, generated explanations, structured output, and tool-call arguments.
- Retries or additional model calls made while the agent is installing, debugging, or operating the workflow.

The following Photo Curator operations are local and do not themselves consume model tokens:

- Walking folders and reading file metadata.
- Computing SHA-256 and dHash values.
- Creating 1,200-pixel previews and 4×4 contact sheets.
- Opening and interacting with the local HTML workbench.
- Clicking, zooming, changing selections, and saving those selections in the local workbench.
- Moving files after confirmation, writing the local journal, and restoring original paths.

A local operation can still be accompanied by agent reasoning or tool calls. For example, the filesystem scan itself is local, but asking an agent to diagnose a permission error can trigger additional model calls. This distinction matters when measuring an end-to-end agent workflow.

## 3. What happens when the photo count grows

The workflow is designed to keep bulk file handling local and make visual review easier to batch:

1. **Scan locally.** Inventory eligible files and reuse unchanged records when possible.
2. **Prepare previews locally.** Create bounded-size previews; keep original files untouched.
3. **Find likely relationships locally.** Use exact hashes and perceptual/time-based candidates to guide review.
4. **Review visually in batches.** Use chronological contact sheets, then inspect individual previews where the visual evidence is insufficient.
5. **Check the result.** Review both scene boundaries and the members within each group. Unassessable photos remain explicitly unassessed rather than receiving invented decisions.
6. **Let the user decide.** The workbench stores choices locally. File moves happen only after the user clicks Confirm organization; the operation can be restored.

More photos generally mean more local scanning and preview work, and potentially more visual review. They do **not** automatically mean one full-resolution model request per original photo. The number of model calls and the amount of image input depend on how the agent batches the sheets, how many close calls require individual inspection, and how much rechecking is needed.

## 4. Understanding input caching and output tokens

### 4.1 Input cache hit share

OpenAI Prompt Caching can reuse a matching, eligible prefix from earlier model input. The prefix must match; merely staying in the same session does not guarantee a cache hit.

For a token-weighted input cache-hit share, use:

~~~text
cached input tokens / total input tokens
~~~

In API usage, the relevant fields include:

- **input_tokens**: all input tokens, including cached input.
- **input_tokens_details.cached_tokens**: input tokens billed at the cached-input rate.
- **input_tokens_details.cache_write_tokens**: input tokens written to the prompt cache, when exposed by the API and dashboard.

Cached input is **not free**; it is billed at the model's cached-input rate. Cache-write tokens are not cache hits: they are input tokens written to the cache and billed according to the applicable cache-write rate and lifetime. Uncached input is billed at the ordinary input rate.

The cache-hit share is a measure of reused input tokens, not the percentage of the entire task cost saved. Output tokens and cache writes still contribute to cost.

### 4.2 Output tokens are not output cache hits

Prompt Caching reuses input context; it does not replay a previously generated answer or cache generated output tokens.

Therefore, there is no corresponding output-cache-hit percentage in this Prompt Caching measurement. Track output usage separately:

- **output_tokens**: all tokens generated by the model.
- **output_tokens_details.reasoning_tokens**: the reasoning portion of output tokens, when exposed.

Reasoning tokens are included in **output_tokens**; do not add them a second time when calculating total usage or cost. The visible answer can be shorter than output-token usage because generated tool arguments, reasoning, and other non-visible response structure may also count.

### 4.3 One observed usage sample

The uploaded API Usage dashboard was filtered to December 2–8, 2026 UTC, with the December 8 UTC data point selected. The view was filtered to the test API key, model **gpt-6.2-sol**, InnoSage LLC, and the default processing tier.

| Dashboard metric | Observed tokens |
| --- | ---: |
| Total input tokens | 2,192,412 |
| Cached input tokens | 2,049,728 |
| Token-weighted input cache-hit share | **93.49%** |
| Cache-write input tokens | 141,994 |
| Uncached input tokens | 690 |
| Output tokens | 10,968 |
| Total tokens | 2,203,380 |

The input breakdown reconciles:

~~~text
2,049,728 cached
+ 141,994 cache-write
+     690 uncached
= 2,192,412 input tokens
~~~

And the total reconciles:

~~~text
2,192,412 input + 10,968 output = 2,203,380 total tokens
~~~

The same API key was used during Skill installation, cross-folder permission troubleshooting, and the successful workbench run. The dashboard sample therefore represents the observed agent/API activity across that test process; it is **not isolated to the 50-photo visual analysis**. The dashboard screenshot also does not break the totals down by installation, permission debugging, grid review, individual-photo review, scene checks, or group checks. It does not provide a separate image-versus-text input split or a reasoning-token breakdown.

The 93.49% value is a token-weighted cached-input share for this observed sample. It is not a guaranteed Photo Curator cache-hit rate, not a per-run promise, and not evidence that 93.49% of the entire task cost was saved. The 10,968 figure is output-token usage; Prompt Caching does not provide an output-cache-hit metric.

This sample is useful evidence that substantial input reuse occurred during this test. It should not be presented as a measured per-50-photo cost or a benchmark for every user's workflow.

## 5. Why a high cache-hit share does not mean zero cost

A request can contain cached input, cache-write input, uncached input, and output tokens at the same time.

The exact API charge depends on the model's current input, cached-input, cache-write, and output prices, plus the cache-write lifetime and any other billable tools or services. The dashboard token screenshot does not establish the exact cache-write lifetime or isolate the 50-photo analysis from setup and troubleshooting.

For an actual bill, reconcile the Usage view with the API Spend view for the same project, key, model, and time range. Use the model's current pricing rather than carrying forward an old unit price.

## 6. Existing optimizations and further opportunities

### Already present in Photo Curator

- **Local-first preprocessing:** scanning, metadata extraction, hashing, preview generation, contact-sheet creation, workbench interactions, file moves, and restore records run on the photo device.
- **Bounded previews:** the review pipeline creates previews up to 1,200 pixels on the longest edge rather than requiring every original 4K file to be processed as a full-resolution model image.
- **Local candidate detection:** SHA-256 and dHash/time-based signals identify likely duplicates and bursts before visual judgment.
- **Batched visual layout:** chronological 4×4 contact sheets make it easier to inspect up to 16 previews together.
- **Incremental reuse:** eligible rescans can reuse unchanged file records and previews and preserve saved selections.
- **Targeted close-call review:** the review protocol asks for individual preview inspection when a decision is close or cannot be established from the sheet.
- **Human confirmation and recovery:** the user controls the final selection and confirms file moves; the operation can be restored.

These optimizations reduce unnecessary local work and structure the agent's review. They do not guarantee a fixed token reduction.

### Further optimizations worth measuring

1. **Keep reusable prompt prefixes stable.** Put stable instructions and review criteria before changing photo-specific details. Avoid rewriting the same developer instructions and tool definitions between calls.
2. **Preserve session context when appropriate.** Append new review findings to the existing context instead of rebuilding the entire prompt for every stage. Cache reuse still depends on exact prefix matching and cache availability.
3. **Avoid resending unchanged visual material.** Reuse prior decisions and only revisit affected groups or uncertain photos when the review protocol allows it. Do not sacrifice scene-boundary or group checks just to reduce calls.
4. **Instrument each stage.** Record model, stage, response ID, input tokens, cached tokens, cache-write tokens and lifetime, output tokens, reasoning tokens, request count, photo count, and actual spend.
5. **Measure image detail instead of guessing.** A lower image-detail setting is not guaranteed to use fewer tokens for every model or image. Compare cost and selection quality using the same photo set before changing it.
6. **Compare total task cost, not only cache-hit share.** A higher cached-input share can coexist with more total input, more output, or more model calls. Track both the cache ratio and the actual cost required to complete the task at acceptable quality.

## 7. Claims Photo Curator should and should not make

| Supported statement | Do not claim |
| --- | --- |
| Bulk scanning and file operations run locally. | Every part of AI analysis is offline. |
| The review pipeline uses previews and 4×4 contact sheets. | A 4×4 sheet guarantees 16× fewer tokens. |
| SHA-256 and dHash/time signals generate local review candidates. | Hashes make final visual keep/reject decisions. |
| One test dashboard sample showed a 93.49% token-weighted input cache-hit share. | Every Photo Curator run achieves a 93.49% cache-hit rate. |
| The sample showed 10,968 output tokens. | There is an output cache-hit rate from this sample. |
| The sample included setup and permission troubleshooting. | The aggregate is the exact cost of analyzing 50 photos. |
| API usage and subscription usage are separate accounting systems. | API cost can be converted directly into a Plus or Pro subscription percentage. |

## 8. References

- [Photo Curator scanner](../skill/is-photo-curator/scripts/scan.py)
- [macOS preview generator](../skill/is-photo-curator/scripts/preview.swift)
- [Windows preview and contact-sheet generator](../skill/is-photo-curator/scripts/portable_images.py)
- [macOS contact-sheet generator](../skill/is-photo-curator/scripts/grids.swift)
- [Visual review protocol](../skill/is-photo-curator/references/review.md)
- [OpenAI Prompt Caching](https://developers.openai.com/api/docs/guides/prompt-caching)
- [OpenAI Agents API observability and usage](https://developers.openai.com/api/docs/guides/agents-api/observability)
- [OpenAI image inputs and vision](https://developers.openai.com/api/docs/guides/images-vision)
- [OpenAI reasoning-token usage](https://developers.openai.com/api/docs/guides/reasoning)
- [OpenAI API pricing](https://developers.openai.com/api/docs/pricing)
