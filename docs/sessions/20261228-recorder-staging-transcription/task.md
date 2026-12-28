# Android speaker reservation recovery

Repair the internal Android Staging Pro path for an interrupted speaker
reservation. Preserve the original request, its environment, account and
audio. A new upload always requires a separate action. See the
[user steps](../../examples/ai-recorder/README.md#identify-speakers).

Offline verification covers a synthetic 44-minute 45-second submission,
reopen after denial, missing receipt, interrupted response, repeated
confirmation, processing and completed operations. Older requests without
original key proof retain control-only access. New requests recheck Pro
authorization after the final status response and recheck local permission
before transfer. A rejected or uncertain verification leaves the same
reservation available for status checks. Unreadable profiles preserve
known outcomes, pending cleanup and receipt-based result reads.

TypeScript and 370 tests passed with Node 24. The delayed-status cases
cover a fresh request and both current and renewed upload permissions.
These separate service reads cannot guarantee atomic admission. Earlier
native upgrade results apply only to the revisions tested. Independent
review and platform checks remain required for this revision. No live
account, personal recording, signing, distribution or rollout was involved.
