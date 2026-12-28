# Run one verified X outcome anywhere

This is the runtime-independent part of the X monitor. Work, Orca and a manual
terminal can all invoke the same program. A scheduler only decides **when** to
call it; a delivery adapter only decides **where** to send an already-committed
outcome. Neither controls evidence, budget, cursor or deduplication.

## Offline first

On macOS/Linux with Python 3.10+ (no package install):

```sh
python3 -B portable.py demo
python3 -B -m unittest discover -v
```

The demo reopens the same private temporary ledger on separate calls. The second
slot verifies a synthetic author's reset statement, uses a mock one-kind
structured response and produces a `rollout` outcome. Repeating that slot
returns `already_committed` with the same receipt, no extra source or model
call. All fixture sources, responses and token counts are synthetic.
Discovery runs all four suites: `test_monitor`, `test_channel_receipt`,
`test_luna_high` and `test_portable`.

## Private scope and a deliberate starting point

Use a clean reviewed checkout or a copied, complete example directory outside
a live installation. Put the settings and new private state outside Git. Start
from `config.example.json`, set the author handles/topics/literal terms, leave
`allow_api=false`, `allow_selection=false`, and
`native_review_model="luna_high"`. **Do not include a `receipt` field** in this
mode. The original `monitor.py native` channel/DM instructions remain
available separately; no automatic conversion or simultaneous writers.

Pick exactly one initialization method. Paths below are examples, use your
owner-controlled canonical absolute state path with an existing parent.

- New watch: `python3 -B portable.py --config /private/settings.json --state /private/watch init --fresh`.
  This deliberately bootstraps the configured first-lookback window; it can
  include previously posted messages. Never choose it to migrate a previous
  monitor.
- Prior explicit acknowledged cursor: same command with
  `init --acknowledged /private/acknowledged-seed.json`. Use the established
  [seed format](OPERATIONS.md): exact canonical latest status for every account,
  already-seen older URLs, handled URLs and the acknowledged time. Supply only
  verified prior cursor evidence; this is not a way to skip an unseen interval.
- Existing monitor migration: first pause the old schedule, reconcile all
  pending external delivery, and verify the exact same account scope.
  Copy its acknowledged legacy ledger to a new owner-only file while idle;
  preserve the original ledger/settings/version. Independently review the
  copy's hash and most recently delivered row. Use
  `init --import-state /private/reviewed-snapshot.json --sha256 <approved-sha256>`.
  The importer verifies byte identity, exact account scope, delivered last
  cursor, no pending claim, and preserves all existing counters, windows,
  handled IDs, deferred records, cooldown and meter state. It rejects an
  unresolved or merely prepared legacy run. Imported verified window timestamps
  use the same 90-second source-clock tolerance as the legacy scan; explicit
  acknowledged seeds remain strict. The current imported slot returns
  `baseline_already_acknowledged`, not a new notification. Keep the old writer
  disabled before using the new one. Copying credentials or resetting a ledger
  is neither needed nor allowed. Actual live migration requires owner review.

## One invocation, independent of host

After authorizing the bounded public requests, any runner executes exactly:

```sh
python3 -B /absolute/path/to/portable.py --config /private/settings.json --state /private/watch run
```

The default makes **no provider/model call**. It returns verified matched
author evidence as a deferred candidate: canonical original link, source
timestamp, bounded exact author text (or an oversize indication and digest),
primary and mirror checks, and status. A keyword match is not a confirmed
rollout. A quiet result requires the complete verified source window; a source
conflict, rate-limit, malformed response or recovery hold is an error, never
quiet. No arbitrary host URLs are followed.

The JSON response contains the immutable local result and its SHA-256. Read the
result file at the returned path for later reference; it is the collection
outcome, **not** a Slack message or claim that the scheduled host displayed it.
The process checks the owner's account scope and current settings before
commit. It uses the existing day/check caps, source window, original ID
verification and sampling limits. A deferred candidate is retained and
reverified in a later authorized review, not silently discarded. Do not
increase limits to manufacture a complete result.

### Optional structured classification

If the owner explicitly enables `allow_native_review=true`, the optional
`run --reviewer codex` uses the existing tool-disabled, bounded, signed-in
Codex subscription reviewer and strict Luna High schema. This is optional;
portable collection does not require Codex, Orca, ChatGPT or any scheduler.
Only a verified matching new/deferred original can invoke a reviewer, one
reservation per slot. No model fallback or comment selection, and no model
calls on quiet windows. A failed or unknown meter is budget-held.

Other trusted integrations can supply a synchronous Python callback via
`portable.run(c, state_path, reviewer="callback", review_invoke=review)`.
The callback receives the bounded UTF-8 prompt bytes for one verified author's
packet, not a scheduler, destination, credentials, comment text or conversation
history. Return `('{"kind":"rollout"}', (input_tokens, cached_input_tokens,
output_tokens))` with actual measured usage, where the kind is one of
`unrelated`, `hint`, `timing`, `rollout`, `ambiguous`. The same engine
reserves budget before invoking, strictly validates the answer, records the
meter and applies deterministic downgrade rules. The callback owner is
responsible for actual provider authorization, timeout and trustworthy meter;
this interface does not attest a model identity by itself. Unknown or invalid
usage cannot be reported as a successful classification. A `luna_high`
schema label on a callback outcome does not prove the callback used that model.
The example tests use a mock Luna-compatible callback.

## Restart, duplicates and delivery

The private state directory has an exclusive lock and an `outbox/<slot>.json`
per committed real 15-minute slot. An existing reviewed outcome file is not
overwritten. Its exact bytes are written and fsynced exclusively before the
cursor advances. If the caller stops before/after publication, the next
invocation completes the same prepared as-of outcome without re-fetching or
re-reviewing; if its source slot is older, it remains explicitly historical.
A repeated committed slot returns its existing receipt reference and does not
emit a second new outcome. A missing, altered or conflicting receipt,
incompatible config or unacknowledged legacy report holds rather than
silently creating another outcome. Do not repair such a hold by deleting a
receipt or changing the cursor. Preserve the state and seek independent
reconciliation.

`delivery.local_outbox=committed` and `delivery.external=not_requested`
are separate. Work or a terminal can read/print the local record; an Orca
operator can run the same command. No operation in portable mode sends a
message, selects a comment or marks an external sink delivered. An optional
external delivery adapter must separately track its pending/confirmed delivery
identity, reliable readback and duplicate handling; a model's statement that
it sent a message is not a receipt. The existing Orca-specific
[DM/channel adapter](CHANNEL-LUNA.md) retains its original independent gate.
A Work Slack adapter would need a separately reviewed reliable sender/readback
contract; no generic Work/Slack transport is implemented here.

Keep one writer and one private scope. A scheduler can use the one invocation
as a fresh task or manual command; it must not retry a claimed/committed slot,
reset the state or post a local outcome to an unapproved destination.
