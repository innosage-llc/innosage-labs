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

Review of the fourth candidate found stale consent during the final wait,
an incorrect denial after renewal and a hidden Free action after key removal.
The fifth records a single first-transfer permission before reservation and
consumes it durably before dispatch. Only a known unsent request can ask for
a fresh idempotent grant on the same session. Loss of access after reservation
keeps the status path. TypeScript and 380 tests passed on Node 24. Cases cover
both waits, uncertain native replies, failed persistence and rendered actions.

The Worker checks entitlement before Router grant rotation. The Router
checks a single-use capability and reservation before accepting the body.
Those checks cannot prove a later remote key revocation at dispatch time.
An atomic revocation guarantee would need joint server enforcement. Earlier
native upgrade results apply only to the revisions tested. Independent
review and platform checks remain required for this revision. No live
account, personal recording, signing, distribution or rollout was involved.
