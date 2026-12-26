# How much AI work did a review use?

Run this from a clean Labs checkout on macOS with Python 3.10+, Apple Command Line Tools, FFmpeg with libx264 and ffprobe. No installation or album argument is needed.

```sh
cd examples/is-photo-curator-v2.1
python3 -B benchmarks/review.py
```

This quick **offline** example generates portraits, deploys the checked-out skill in temporary folders and drives its real scan, grids, batch validation, group checks, event plan and final verification. It exercises 15, 16 and 17 photos around the 4 × 4 sheet boundary, an invalid decision followed by a retry, and missing counters. Expect one, one and two sheets for the scale cases. The missing row shows a dash even though the review finished. All offline tokens are **simulated**. A scripted reviewer supplies decisions.

The benchmark sits beside the [product promises](../docs/product-promises.md) and [Tier 3 evaluation](../tests/eval_live_agent.py). It reuses the Hero generator, batch protocol and editorial slices. Run it manually. It changes no promise totals or CI checks. **Higher usage may ship**, with or without an explanation. No efficiency result affects the exit code or release eligibility. A broken command or underlying workflow can still raise an error.

## Reproduce a comparison

Start each block in the example directory. Use new output files. JSON contains the per-run numbers, settings, fixture fingerprints and comparison. Standard output is a Markdown report.

```sh
out=$(mktemp -d)
python3 -B benchmarks/check.py
python3 -B benchmarks/review.py --suite --out "$out/one.json" > "$out/one.md"
python3 -B benchmarks/review.py --suite --out "$out/two.json" > "$out/two.md"
python3 -B benchmarks/check.py "$out/one.json" "$out/two.json"
cmp "$out/one.json" "$out/two.json"
```

The full offline suite includes 1,000 photos and video processing. Allow several minutes. Use the same OS, codecs and locale for byte comparisons. Generated file hashes and packet sizes can change with the toolchain.

The following comparisons need network access to fetch Labs main. They spend no model tokens.

```sh
out=$(mktemp -d)
python3 -B benchmarks/review.py --suite --compare --out "$out/paired.json" > "$out/paired.md"
python3 -B benchmarks/check.py "$out/paired.json"
python3 -B benchmarks/review.py --extra-frame --out "$out/extra.json"
python3 -B benchmarks/review.py --extra-frame --explanation 'Inspect the walk to the flag.' \
  --evidence https://github.com/innosage-llc/innosage-labs/issues/388 --out "$out/noted.json"
```

Each comparison resolves the official GitHub `origin` at startup, captures the fetched main and current HEAD commit IDs and extracts only their skill trees into separate temporary directories. One harness supplies both with the same generated inputs and runs each revision in a fresh process. Running from current main can compare a revision with itself. The extra-frame example makes one additional real detail request at 21–24 seconds on the candidate's 28-second queue clip. The original per-minute increase stays visible on both runs. Supply only public, non-sensitive annotations.

### Opt in to measured Codex usage

This separate command sends **generated numbered sheets** to Codex. It uses existing ChatGPT sign-in and consumes account usage. Run only when intended. Confirm `codex login status` reports ChatGPT. Use a CLI supporting [ephemeral JSON output and structured replies](https://learn.chatgpt.com/docs/non-interactive-mode) and access to `gpt-6-luna`. Tested with codex-cli 0.177.4.

```sh
out=$(mktemp -d)
python3 -B benchmarks/review.py --live --out "$out/measured.json" > "$out/measured.md"
cat "$out/measured.md"
```

Three pairs alternate which revision runs first. Each side performs fresh 100, then adds 20 to that verified workspace, then reviews a separate fresh 120. This is up to 18 isolated vision calls. A call gets the assigned sheets together, including four previous cells for context on the partially filled addition sheet. These four keep their saved decisions. Each model returns a choice for each assigned cell. Python converts choices into decisions, handles grouping and event bookkeeping, submits through the real workflow and checks persisted results. The measurement covers this bounded vision adapter. A free-form interactive agent can do different work.

The adapter requests low reasoning effort and default speed with new threads. Actual server routing and cache warmth are outside its control. Observe cached counts on each side. It checks sign-in, restricts login to ChatGPT, omits API key variables, disables shell, apps, plugins, hooks, search and subagents, and uses read-only ephemeral sessions in disposable directories. Only normalized counts and observations appear in the report. Never attach raw CLI events, transcripts, paths or personal media.

If the CLI, login or counters are unavailable, inspect the gap column. Partial reviews and unmatched pairs are inconclusive. Fix the local tool or account dependency before choosing to spend usage on another run. For an offline result, omit `--live`.

## Metric specification · pc-work-v1

* **I** is total input including **C** cached input. **O** is output including reasoning. Raw tokens = I + O. Weighted units = (I − C) + 0.05 × C + 5 × O. These weights freeze a [reference rate ratio](https://help.openai.com/en/articles/12642688-chatgpt-rate-card-for-plus-pro-and-business) for v1. This workload index cannot tell you a percentage of subscription allowance or a bill.
* Photo value = 100 × weighted units / N. The pre-run manifest defines N by unique eligible file identity. Two duplicate files are separate requested decisions. Repeated attempts, prior context, and the original 100 during an addition never enlarge N. A requested reassessment counts each targeted photo once. A corrupt intended target remains missing. For I = 10,000, C = 8,000, O = 500 and N = 20 the scorer returns 10,500 raw, 4,900 weighted and 24,500 per 100.
* For video the value is weighted units divided by eligible source minutes, including only the original duration once. Mixed reviews and no-target operations show whole-run totals and calls. Known no-call operations have measured work counts of zero. Missing or invalid counters yield null usage. No imputation.
* Count every attributable request, including repeats and rejected decisions. The meter accepts exclusive per-turn or cumulative streams keyed by thread and ordered turn. Replayed IDs count once. Cumulative snapshots contribute only increments. Supply child streams separately only if excluded from the parent. Missing events, conflicting duplicates, resets and ambiguous overlap invalidate the total. The single-turn live adapter reads only `turn.completed.usage` in its own CLI stream, never history or other sessions. A repeated completion is deduplicated. A failed invocation with valid attributable counters retains its usage and rejection, and the comparison is inconclusive. Unexpected tool/child activity is inconclusive. Provider-internal attempts invisible to the CLI cannot be itemized.
* Scripted requests use the actual task and response as compact UTF-8 JSON with temporary root prefixes normalized. Each request simulates I = ceil(request bytes / 4) + ceil(image bytes / 256), O = ceil(response bytes / 4), C = 0 except warm (floor(I / 2)). These coefficients exercise accounting only. Live byte counts cover the explicit prompt, attached JPEGs and final reply. CLI usage also includes host context and reasoning.
* `work` records reviewer calls, retry and rejection counts, repeated claims, duplicate telemetry, bytes, sheets, frames, cues and accepted batches. Counts of evidence include repeat presentations. The cues column includes visual screen cues and counts each speech or ambient hint shown again during event review. The JSON breaks out those hints in `event_cues`. `completed` counts persisted target decisions, `reused` counts carried-forward decisions, and `rechecked` counts old decisions deliberately reassessed. `context_cells` counts previously visible cells outside the assignment. `quality` reports actual keeps, group and boundary records, events and live suggestions. Park rubric matches compare keep/discard plus exact defect tags with the scripted reference. This synthetic check does not measure personal taste or verify attention to every image.
* Match source, metric, adapter, CLI, model, effort, requested speed, cache policy, scenario, manifest, scope and units. Each pair shows candidate − main and 100 × change / main when main is nonzero. Median and range describe individual values and paired differences. Direction follows the median paired difference. Three observations can vary substantially. Read coverage, quality and cache counts before attributing changes to code. Values are rounded to four decimal places.

## Fixture and test matrix · park-388-v1

[Generator and manifests](albums.py) · [Real review replay](replay.py) · [Manual accounting and matrix checks](check.py)

Each case is a separate run in `--suite`. The `fixture` field hashes canonical JSON of the seed, scenario, before and after file SHA-256 maps, sorted target names, source seconds and mixed flag. The program regenerates the manifests before review. Inputs come from the v2.1 Hero canvas and [video slices](../tests/fixtures/slices/video_fixtures.py). The seed selects visible burst badges. No downloads or speech models are needed for scripted review.

| Cases checked by `check.py` | Expected review scope and evidence |
|---|---|
| `fresh-0/1/15/16/17/100/120/500/1000` | Exactly that many new cells. Four-shot park rows contain a sharp portrait, blur, closed eyes and a pair. Empty scans stop before review. |
| `selection`, `corrupt` | Eight portraits plus an exact copy, missing EXIF and a slight smile. The separate corrupt run adds an undecodable JPEG to eight, with 8/9 reviewed. |
| `sound-off`, `sound-on` | Same Hero day with a park, desk and birthday boundary. Eight photos including one paired Live Photo, three standalone clips, three events. A sidecar, motion companion and screenshot add no targets. On uses fixture speech and ambient cues. No ASR accuracy claim. |
| `short`, `long`, `cut`, `vfr` | One source each, 0.8, 28, 13 and 8 seconds respectively. The last changes frame rate and starts at a nonzero timestamp. `--extra-frame` probes the long clip separately. |
| `preview`, `reopen`, `browse`, `change-pick`, `export` | Golden Hero preview, then separate previously reviewed eight-photo workspaces. Exercise reopening, workbench data, manual selection and one real temporary copy. No new AI assignment. |
| `add-20`, `edit`, `remove`, `reassess`, `reset` | 100 retained plus 20 new, one replacement, one removal, three reopened group members, or all eight after clearing. Reassessment reopens decisions in a disposable scan. Reset uses the runtime's interrupted-clear path. These cases exclude UI handoff. Reuse setup is outside the measured action. |
| `resume`, `partial`, `retry`, `stale`, `cancel` | 17 photos. Reload a saved claim, omit a cell, submit a bad quality tag or a stale batch, then retry. Cancellation records the paused state with 16/17 complete. |
| `warm`, `cold`, `missing`, `repeated` | Same 17 photos. Exercise cached input, absent telemetry and duplicated counters. `check.py` also exercises child work, cumulative delivery, unmatched settings, missing coverage and zero baselines. |
