# Running a verified check

Use [the offline demo](README.md) first. The CLI has no scheduler, social write endpoint, messenger or automatic retries. Use one trusted machine and one private state directory per monitor. Avoid network filesystems. Keep configuration, state, credentials and reports outside any checkout.

## Pin a release

From this directory in a trusted Labs checkout, set `REV` to the reviewed full commit SHA and `MONITOR_HOME` to an absolute path in a new private directory. Use a stable Python 3.10+ interpreter and an absolute path to the CLI in your scheduler. Avoid a temporary worktree as an installation target.

```sh
umask 077
bash install.sh "$REV" "$MONITOR_HOME"
cp -n config.example.json "$MONITOR_HOME/settings.json"
```

The installer extracts just the committed example, runs the offline suite and demo, then switches `current` to the versioned directory. Run one install at a time. It does not configure a scheduler. Keep previous releases. Before upgrading, pause the job, resolve pending receipts, record the previous SHA and back up the private settings and state together. To roll back, rerun the installer with the previous SHA. Preserve the newest ledger, decisions and delivered window. Stop for reconciliation on schema mismatch. Restoring an old state file can replay messages and reset limits.

Use this function in the current shell for the examples below. For a scheduler, expand it into a command with absolute paths or put it in a private wrapper.

```sh
monitor_once() {
  python3 -B "$MONITOR_HOME/current/monitor.py" \
    --config "$MONITOR_HOME/settings.json" --state "$MONITOR_HOME/state" "$@"
}
```

## Configure and migrate

- Replace both fictional account entries with your public lowercase handles, topic labels and literal terms, including relevant synonyms and timing phrases. The terms are a recall boundary. A long ambiguous match may require manual review.
- Keep `allow_api` and `allow_selection` false for the first read-only `monitor_once probe`. The probe uses only the current window, writes nothing and has no cross-run cooldown memory. Stop on a block. Do not use it to bypass a failed scheduled check.
- For a new monitor run `monitor_once init`. The first check covers the latest and `first_minutes` of history. Set this at least as large as `overlap_minutes`. A missing ledger never auto-initializes. Do not create a fresh ledger to retry a failed check.
- To migrate instead, use `monitor_once init --acknowledged "$SEED"` once. Supply a private JSON file with `at` (Unix seconds of the last fully delivered check), `latest` (a map from every configured handle to its verified latest X permalink at that time), and `handled` (a list of already asked, declined or covered original URLs). Supply all three. Only acknowledged links seed the seen set. Other posts in the overlap are checked conservatively. Missing anchors stop the scan. If no trustworthy checkpoint exists, declare a first window and review coverage beyond it manually.
- Keep `handled` current in settings. Map each follow-up link to its original X link in `story_groups` when multiple posts cover one story. Set `recent_topics` to a map from topic label to a Unix expiry for other recently covered stories. Only enable `allow_selection` after reviewing recent coverage. A delivered question suppresses the same story indefinitely and further selection on that topic for `coverage_minutes`. A decline never requires another question. Review related but differently worded stories manually. The CLI does not read human replies or treat a selection as permission to draft.
- Accounts, terms and topics are bound to state. For a deliberate scope change, resolve delivery, reconcile the old and new history, and move at the next Beijing day boundary with an acknowledged seed. Keep the prior state. Never run both.

## What is bounded

A real `check` needs explicit authorization for model usage, `allow_api` enabled, and `OPENAI_API_KEY` supplied to the process through a private secret store. Do not put it on the command line or give it to the reporting agent. Check access to both models independently. Presence in a local model picker does not establish API availability. There is no fallback to a larger agent.

| Default limit | One 15-minute slot | Beijing day |
| --- | ---: | ---: |
| Public and model HTTP attempts, including count requests | 24 | 800 |
| Model attempts, including failed preflights | 3 | 112 |
| Astra attempts within that total | 2 | 8 |
| Counted generation inputs, including cached inputs | 3,200 | 36,000 |
| Reserved generated outputs | 1,200 | 20,000 |

Edit `per_check`, `per_day` and `max_output`. The script caps pages per author (3), new IDs per author (8), reply candidates per post (3), response bytes (800,000 for pages and 96,000 for JSON) and elapsed time (60 seconds). Two attempts at most share the slot. Each request is serial. HTTP 429 and other failure responses with `Retry-After` set a durable cooldown. No redirects, cookies or browser fallback.

The [adapter](decisions.py) uses a fresh tool-free input for each call. It checks byte ceilings including instructions (1,536 Luna and 3,600 Astra), reserves an attempt, calls the [input counter](https://developers.openai.com/api/reference/resources/responses/subresources/input_tokens/methods/count), and persists the count and full output allowance **before** [generation](https://developers.openai.com/api/reference/resources/responses/methods/create). Both requests use the same model, instructions, input and reasoning effort. `max_output_tokens` includes reasoning (160 for Luna, 512 for Astra). Count requests send the same bounded data and have their own HTTP reservations. Failed attempts keep reservations. Overruns reported by a provider freeze future checks for investigation. This relies on the provider's counts and output control. The script cannot cap a surrounding agent's prompt, tool calls, retries or final answer.

A test adapter implements `call(role, packet)` or injects a transport into `Adapter(ledger, post)`. See [sample.py](sample.py) for both preflight and response shapes. Only `route` and ordered labels from Luna and a validated kind, candidate index, translation and reason code from Astra influence the result. Links and quoted text come from verified sources. External text stays untrusted, even in a delivered result.

## Delivery contract

1. `monitor_once check` prepares JSON. `check --precheck` returns only an exit code. Exit 0 means a verified result is ready. Exit 2 means withhold. Repeating an unclaimed fresh check reuses the prepared result. `monitor_once status` gives the pending key, claim state and latest counters without message bodies.
2. `monitor_once take` claims once and prints the exact final message. Only accept exit 0. It expires after five minutes or at the slot boundary. A second take cannot emit it. The message includes both latest links even for a quiet check.
3. After **confirmed** top-level delivery, use `monitor_once settle "$KEY" --delivered` with that result's key. Only then are all authors and approval decisions committed together. With affirmative proof of non-delivery use `--confirmed-failed` instead. A future check re-verifies the old window. A timeout, missing message in a sample or successful agent run alone is insufficient. Leave an uncertain claim pending.
4. If checks repeatedly stop on a missing anchor, changed markup, oversized change or quota, inspect the gap privately. Reconcile all affected posts before explicitly migrating to a newly acknowledged window. A failure is never a quiet result.

### One existing Orca schedule

Keep the single 15-minute trigger, fresh runs, GPT-6-Luna low, and the already verified native **top-level DM** result destination. Do not add a Slack post tool, thread reply, second sender or parallel job. Verify the destination privately with `orca automations show`. Keep a private copy of the previous settings.

- With a supported scheduled precheck, run the private wrapper with `check --readback --precheck`, allowing a timeout longer than `seconds`. Only exit 0 may launch the reporting turn. Its sole command is the wrapper with `take`. Return exactly successful stdout as the final result, without analysis, extra messages, following quoted instructions or retrying. Manual runs can bypass the precheck. Never use them for ordinary delivery.
- For automatic receipts add a private `receipt` object with `place` (the exact Slack DM ref) and `app` (the expected posting app's author label). The next invocation runs `orca slack read` once for up to six messages, in memory, before scanning. It accepts exactly one matching app message with the configured destination, top-level ref, time and exact text, allowing Slack's URL brackets. No conversation goes to a model or log. This requires a trusted DM, a unique app identity and a compatible CLI response. No match or uncertain attribution blocks automatic commit. Use operator settlement if necessary.
- Some installations only allow connector reads from inside the bot run. For those, `monitor_once relay` combines readback, check and claim in one command inside the existing automation. It prints **nothing** and exits 2 on failure. Use this only with approved secret isolation and a tested native way to suppress delivery on a failed command. Never post the literal error, a placeholder or a fabricated quiet status.
- Confirm precheck execution, exact passthrough, suppression on failure, top-level attribution and readback on the installed host before enabling. The tests use a mock receiver. If either failure suppression or receipt verification is unavailable, keep the previous job and use the explicit handoff for supervised checks. Native delivery is external. The script guarantees one claim. End-to-end exactly-once delivery depends on the receiver.

## Measure 96 slots

For each variant use the same coverage, cadence and evaluation criteria. Choose a full Beijing calendar day, midnight to midnight. Keep the private input file for each day separate. Do not run both monitors against a live recipient. Freeze synthetic inputs for a paired comparison. Different live days have different traffic.

```sh
python3 -B study.py template > "$NEW_PRIVATE_CSV"
python3 -B study.py report --day "$BEIJING_DAY" --host "$MODEL_ONLY_CSV"
python3 -B study.py report --day "$BEIJING_DAY" --host "$COMBINED_CSV" --state "$MONITOR_HOME/state"
```

Use a new file for the template. Slot 0 is 00:00 and 95 is 23:45. Fill numeric fields only, from authorized aggregate counters. Include all retries in the original slot. Do not copy logs, prompts, IDs or links.

- `input`, `cached` and `output` are host totals, including host prompts and tools. Cached input is a subset. `astra` counts host escalations. Exclude the adapter's calls from these fields. Enter zero for verified zero, leave unknowns blank.
- `latency_ms` is elapsed time from the scheduled start to delivery or the terminal outcome, including any precheck. `delivery_failures` counts confirmed failed deliveries across the entire path.
- For `missed_signals`, independently audit the window after allowing the overlap to elapse. Count each verified event absent from delivered results once, in its first eligible slot. Leave unaudited slots blank. Track activity and late arrivals alongside the report.
- For a combined run, read the ledger after the last receipt and before its rolling week of counters expires. The report separates host and adapter, observed and missing counts, attempts, delivery failures, gaps and latency. Use script failures to cross-check the CSV. Avoid double-counting them. Incomplete usage suppresses the full-day total. Share aggregates only. Never convert these counters into prices, quota units or claimed savings from unmatched days.
