# Android speaker reservation recovery

Repair the internal Android Staging Pro path for an interrupted speaker
reservation. Preserve the original request, its environment, account and
audio. A new upload always requires a separate action. See the
[user steps](../../../examples/ai-recorder/README.md#identify-speakers).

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
checks its saved value before dispatch. Only a known unsent request can ask for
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

## Revision six

An idempotent reservation invalidates both old permissions. A lost rotation
reply can strand an unsent request. A new status denial can now offer explicit
reconnection only with the original key, a matching unspent request and an
unchanged receipt. Recheck the rejected control, require the same session
on rotation and confirm any first upload separately. An interrupted first
reservation without a receipt can only use the original request with this
same positive proof. Never rotate a missing or stale receipt after a possible
dispatch. That case needs server-side control-only recovery if the existing
permission is unusable.

The bundled Android SecureStore reads SharedPreferences and ignores the
Boolean from its encrypted commit. Reading back an attempted flag can see
only a cache update. The app now also requires a private no-backup marker
created before setup and an exclusive one-way file claim before dispatch.
Only an acknowledged file and directory sync permits the uploader. Empty
markers use hashes of random request IDs and remain for the app data lifetime.
An ambiguous claim can prevent even an unsent transfer. A verified original
control still supports status, results and cleanup. A definitive first
identity denial before the first reserve POST can preserve the Free choice.

TypeScript and 394 app tests passed during development. Fourteen adapted
offline review groups included the pinned Worker response mapper and Router
store, 20 store tests, concurrent starts, key and account changes, both lost
grants, cache-only attempts and two relaunches. The same server session
accepted one first transfer in the synthetic admission fixture. The native
and upgrade checks are recorded on the exact PR candidate.

The Android SDK did not expose the initial directory open flag. The corrected
native claim opens the parent without following symlinks, verifies the open
descriptor is a directory and syncs it. The focused Kotlin compile passed
against Android SDK 36 and 37.0. Full candidate checks remain separate.
