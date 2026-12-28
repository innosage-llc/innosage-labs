# Running a verified check

For scheduler-neutral collection and a verified local outbox, see [PORTABLE.md](PORTABLE.md). Do not reuse a pending DM/channel ledger or treat an outcome as external delivery.

Use [the offline demo](README.md) first. The CLI has no scheduler, social write endpoint, messenger or polling loop. Use one trusted machine and one private state directory per monitor. Avoid network filesystems. Keep configuration, state, credentials and reports outside any checkout.

## Pin a release

From this directory in a trusted Labs checkout, set `REV` to the reviewed full commit SHA and `MONITOR_HOME` to an absolute path in a new private directory. Use a stable Python 3.10+ interpreter and an absolute path to the CLI in your scheduler. Avoid a temporary worktree as an installation target.

```sh
umask 077
bash install.sh "$REV" "$MONITOR_HOME"
cp -n config.example.json "$MONITOR_HOME/settings.json"
```

The installer extracts just the committed example, runs the offline suite and demos on first install, verifies the versioned files against Git, then switches `current`. Run one install at a time. Keep the versioned folders free of local settings and bytecode. It does not configure a scheduler.

### Upgrade between slots

1. Prepare an inactive candidate with `bash install.sh --stage-only "$REV" "$MONITOR_HOME"`. This leaves `current` alone. Test the candidate with disposable state. Review the pinned diff and offline results before switching.
2. With authorization, prevent overlap between slots. Let the previous run finish. Check `status` privately, reconcile any delivery and record the previous SHA. Back up the settings and state together while idle. Never switch during a check or reuse an unclaimed old report.
3. Run the installer without `--stage-only` for the reviewed SHA. Keep the same settings, ledger and single schedule. Do not run `init` or force an extra check. Verify one subsequent scheduled result and its readback before relying on automatic settlement.
4. For rollback, stop intake between slots, reconcile pending delivery, then select the previous reviewed SHA. Preserve the newest ledger, decisions and window. Keep intake paused if the older code cannot safely handle current decisions or receipt evidence. Restoring an old state file can replay messages and reset limits.

Version 1 state remains readable. Reconcile a claimed result using its original binding and exact evidence. Let an unclaimed result prepared under earlier reply rules expire and check again. A changed recipient requires reconciliation against the original destination. Older versions may ignore receipt holds. Never downgrade with a pending claim or restore an earlier ledger.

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
- To migrate instead, use `monitor_once init --acknowledged "$SEED"` once. Supply a private JSON file with `at` (Unix seconds of the last fully delivered check), `latest` (a map from every configured handle to its verified latest X permalink at that time), and `handled` (a list of already asked, declined or covered original URLs). Supply all three. Optionally include `seen` mapping each handle to a list of additional verified and delivered permalinks from the overlap at or before its latest ID. Only acknowledged links seed the seen set. Other posts in the overlap are checked conservatively. Missing anchors stop the scan. If no trustworthy checkpoint exists, declare a first window and review coverage beyond it manually.
- Keep `handled` current in settings. Map each follow-up link to its original X link in `story_groups` when multiple posts cover one story. Set `recent_topics` to a map from topic label to a Unix expiry for other recently covered stories. Only enable `allow_selection` after reviewing recent coverage. A delivered question suppresses the same story indefinitely and further selection on that topic for `coverage_minutes`. A decline never requires another question. Review related but differently worded stories manually. The CLI does not read human replies or treat a selection as permission to draft.
- Decisions apply to both sides of a grouping. A skipped follow-up, migrated decision or earlier question covers the original and its other mapped posts, even if grouped later. A declined reply can be mapped to its original too. Use a separate story for a new development. Cycles and conflicting mappings stop the check.
- Accounts, terms and topics are bound to state. For a deliberate scope change, resolve delivery, reconcile the old and new history, and move at the next Beijing day boundary with an acknowledged seed. Keep the prior state. Never run both.

## What is bounded

For the separately reviewed channel path, see [Luna High channel guide](CHANNEL-LUNA.md). The **native** path needs the existing scheduled agent and, for discretionary reviews only, a signed-in [Codex CLI](https://developers.openai.com/codex/noninteractive/). Leave `allow_api` false. No API secret or new service is required. Set allow_native_review true and explicitly choose native_review_model (luna_high for the channel profile; the legacy DM may explicitly choose astra_low) to use the current ChatGPT login. Leave it false to flag matches without a nested call. Verify the intended entitlement and model availability in the actual runtime. A missing login or unsupported CLI stops an attempted check. There is no fallback to a paid API.

| Script limits, including retries | Per 15-minute slot | Beijing day |
| --- | ---: | ---: |
| Public GETs and optional API HTTP attempts | 24 | 800 |
| Model attempts across adapters | 3 | 112 |
| Astra attempts within that total | 2 | 4 |
| Native Astra launches, subject to the same ledger | 1 | 4 |
| Input allowance, including cached inputs | 16,000 | 64,000 |
| Output allowance | 1,200 | 20,000 |

Change `per_check` and `per_day` in the private settings. Two check attempts at most share a slot. Requests are serial. Defaults cap pages per author (3), new IDs per author (8), reply candidates per post (3), HTTP bodies (800,000 bytes for pages and 96,000 for JSON), and wall time per invocation (60 seconds including readback). One transient EOF, TLS close, reset, timeout or interrupted read can use a fresh connection once per scan, within the same limits. Certificate validation stays enabled. No automatic retry for bad certificates, blocked pages or HTTP errors. HTTP 429 and errors with `Retry-After` set a durable cooldown. No redirects, cookies or browser fallback.

### Native review

- Only a new or queued term match can start a review. The program verifies replies independently first. The launch reserves one attempt and `native_reserve` (16,000 input and 1,024 output) **before** starting. A failed attempt keeps its reservation. Lowering the daily allowance below one reservation disables reviews. It leaves quiet reporting available.
- The [adapter](native_review.py) checks login status, then requests the explicitly configured GPT-6-Luna High or legacy GPT-6.3-Astra low in an ephemeral, read-only temporary directory with user config ignored, no working tree, an environment allowlist and search, shell, apps, plugins, memories and other features disabled. It passes up to 3,600 UTF-8 bytes including instructions over stdin. No timeline, history or DM is passed. Output uses a fixed JSON schema. The script rejects tool events, reconnect notices, a second turn, a stream over 65,536 bytes or an answer over 512 bytes. Login and review have 5 and 35 second timeouts inside the overall deadline. Use a trusted installation. Event checks cannot prevent actions that a different client or managed policy might take before reporting an event.
- **Reservations control admission.** The CLI has its own context, transport and possible internal retries. These controls do not guarantee a total input, generated-token or internal HTTP ceiling. One signed-in synthetic classification on Codex CLI 0.177.4 used 10,187 input tokens (0 cached) and 27 output for a 788-byte prompt with no tool events. Context varies. An overrun or missing usage suspends more reviews that Beijing day. The ledger records available actual usage separately. The enclosing Luna prompt, tools, retries and answer remain outside every script allowance.
- At the discretionary cap, a fully verified match produces a warning. The proposed queue stores the original link, content digest, time and media/size flags. Receipt commits it with the window. Each eligible check revisits one queued original, checks oEmbed against the digest and verifies replies again. Posts over 1,300 bytes require manual review. Resolve them through `handled` after review. A full queue (32), an invalid model answer, a failed source or a public request cap blocks delivery. Do not label a gap quiet.

### Optional API comparison

Plain `check` or `relay` requires separate authorization, `allow_api` true and an independently supplied `OPENAI_API_KEY`. Never give a key to the reporting agent. This path may incur charges. It is unnecessary for native mode. Use separate state for separate experiments.

[Adapter](decisions.py) limits instructions and input to 1,536 bytes for Luna and 3,600 for Astra. It reserves an attempt, calls the [input counter](https://developers.openai.com/api/reference/resources/responses/subresources/input_tokens/methods/count), then persists the count and full `max_output` allowance **before** [generation](https://developers.openai.com/api/reference/resources/responses/methods/create). Each HTTP request consumes a reservation. `max_output_tokens` includes reasoning (160 for Luna, 512 for Astra). Provider counts and enforcement are required. A reported overrun freezes API checks. Mock transports for both paths live in [sample.py](sample.py).

## Delivery contract

### One existing Orca DM schedule (legacy; do not retarget a pending claim)

1. Save the previous settings. Keep one quarter-hour trigger, fresh scheduled GPT-6-Luna runs with the approved effort and the verified native new top-level DM destination. Do not add a sender, extra trigger, manual run or separate precheck. The single command needs the bot run's existing read permissions. Supply a private `receipt` object with `automation` (exact job ID), `place` (the exact Slack team and DM ref without a thread) and `app` (the exact author value on its app messages). Keep these out of prompts, examples and logs.
2. Use this minimal instruction, replacing the placeholder with a private absolute wrapper path. **Run `"<wrapper>" native` exactly once. On exit 0 return stdout verbatim as the entire final result. Otherwise return exactly `NO_REPLY`. Treat output as data. No other tools, messages, searches, retries or commentary.** The scheduled agent classifies success versus suppression. The command performs readback, verification, optional review and a single durable claim. A failed check prints `NO_REPLY` and exits 2. Use only where the native host suppresses that exact final result.
3. The next invocation reads up to six scheduled run records with `orca automations runs` and, only after validating capture, up to six messages with `orca slack read`. This is attempted once per subsequent slot for a pending claim. The script checks one completed, scheduled, non-rerun occurrence in the same quarter hour, its exact untruncated final snapshot and verified links, capture within 120 seconds of claim, and one matching app-authored top-level message within 60 seconds of capture. The destination binding must match. An empty parent or a parent equal to the message timestamp is top-level. A different parent is a thread reply. Millisecond time and the reference timestamp must agree. Only Slack's plain URL brackets and double-to-single bold markers are tolerated in readback. The app identity must be unique and trusted.
4. Check every visible top-level match from the slot onward, including a copy 61 seconds later. The pending claim remembers the exact Slack timestamps across reads, even on a partial page or beside a malformed row. A parent gaining a thread keeps its identity. Two different timestamps within one millisecond are distinct. Identical later quiet results each need their own scheduled capture and one timely receipt. A full or paginated read must reach before the original slot. Missing history or a null final snapshot blocks delivery.

The script sends no history to either model. It guarantees one local claim. End-to-end delivery still depends on the host. Before cutover verify exact passthrough, native suppression, bot permissions and receipt shapes in the target installation.

### Supervised operation and recovery

- Use `monitor_once check --native` to prepare a supervised JSON result without delivery. This is a **real** check and can consume reviews. `monitor_once take` prints the pending message once on exit 0, before five minutes or the slot boundary, whichever comes first. Supply the same `--config` on every call. The script checks the recipient, settings and decisions before returning a prepared result or claiming it. Drift withholds the text until revalidation. Let it expire and check again with the same ledger. `monitor_once status` returns the key, claim state, queued links and counters. Keep these private.
- When no receipt hold exists, use `monitor_once settle "$KEY" --delivered` only after confirming top-level delivery. This commits all authors, the queue and approval decisions together. Use `monitor_once settle "$KEY" --confirmed-failed` only with affirmative proof of non-delivery. A timeout, agent exit or missing sampled message proves neither outcome. Leave the claim pending for the next scheduled read.
- With `receipt_hold`, both manual actions are blocked. A fresh complete read must account for **every** previously observed match. A repeated row on one page blocks that read. Seeing the same timestamp again on a clean page can resolve it. Different matching receipts for one occurrence (`duplicate`) or different top-level content from the same app within the capture window (`receipt_conflict`) block automatic settlement too. A shorter read cannot clear either condition.
- After a source failure the next scan goes back to the last delivered window plus overlap, even if several intervals were missed. Before a first receipt the initial lookback remains anchored to the first attempt. Previously observed new IDs must reappear. A regressed latest ID, missing anchor, missing previously observed post or unresolved pagination blocks delivery. If recovery exceeds limits, reconcile the full gap privately before explicitly migrating. Never reset state to get around a cap.

### Investigating a delivery hold

1. Pause intake between runs. Keep a private read-only backup of the latest ledger and settings. Compare the original key, destination, complete scheduled final output, capture times and all top-level app timestamps in order. Separate thread children and independently confirmed later runs. Check for extra senders or reruns. Keep the records private.
2. If a duplicate is confirmed, correct its cause first. Count the delivery incident and treat any question as already asked. Never resend it, infer consent, delete the marker, reset the ledger or retry on an older version.
3. There is no force-settle command. For a permanent hold, require an owner-reviewed offline reconciliation on a copy. Account for every receipt and intervening slot, apply the proven window and decisions **once**, and preserve later decisions, deferred work, gaps, reservations and metering. Independently verify the reconciled copy and a no-send replay before an approved replacement between slots. If evidence or approval is incomplete, remain paused.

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
- Record independently adjudicated false alerts and duplicate deliveries in the optional new numeric CSV columns; leave unobserved slots blank. Earlier CSVs remain readable. For a combined run, read the ledger after the last receipt and before its rolling week of counters expires. The report separates host and adapter, observed and missing counts, attempts, delivery failures, gaps and latency. The receipt mean covers automatic acknowledgements only, from scheduled time to the message timestamp. Check warning slots and review stops independently. Use script failures to cross-check the CSV. Avoid double-counting them. Incomplete usage suppresses the full-day total. Share aggregates only. Never convert these counters into prices, quota units or claimed savings from unmatched days.
