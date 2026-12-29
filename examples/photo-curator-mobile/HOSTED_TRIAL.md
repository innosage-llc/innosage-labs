# Real hosted-first private beta — staged qualification plan (M5)

The code and synthetic proofs are **not a deployment**, a real AI usage record
or a TestFlight release. Do not activate the Internet-reachable staging
endpoint, mount live provider keys, create secrets, invite testers to a live
backend, incur spend or upload a replay-only app without the applicable
separate owner decisions. Only three designated internal testers in the
approved manual App Store Connect group. No public signup/external testing.
See #398 and #407–#411.

## What the tester sees

1. Install the designated privately assigned TestFlight release.
2. **Continue with InnoSage** → paste the one-time private beta invite → Continue
   with the named reviewed service. No Mac, terminal or router setup.
   The app needs a fixed explicit reviewed build input for the staging origin;
   an unconfigured build does not fake a connection.
3. **AI service** shows InnoSage-funded OpenAI and its limits. No key is
   required or accepted on InnoSage hosting. Optional **Use my own server**
   keeps QR/TLS pin and owner-enabled BYOK. Do not send keys to support.
4. **Curate Last Weekend** → choose only a few local copies you are comfortable
   processing → preview the exact data, service and maximum cost → consent.
   Compare the suggested group/picks, replace one, share an original locally.
   No automatic modification of the Photos library or its backup.
5. Confirm originals/backup unaffected and saved local choices reopen. Try
   explicit cancel/retry/decline audio, delete the review and revoke access.
   Report model taste/first useful pick versus operational success separately.

## Deployment choice and isolation

The preferred first deployment uses InnoSage's reviewed existing infrastructure
pattern: separate HTTPS VPS ingress and private Linux service hosting behind
scoped transport. Recorder's environment-specific guest/gateway credential,
secure storage and explicit upload are precedents, not permission to share
its paid Router, provider credential or Draft API. FrameCut's static Pages
client is not a host for this Python/SDK media service. See the private
InnoSage Infra source of truth for actual available host/route and maintenance
approval. Mac Studio's current routing/forwarding cannot establish LAN-only
reachability; do not activate its inert trial service on that assumption.
A static frontend or an arbitrary tunnel is not the hosted backend.

Propose the exact staging hostname `photo-curator-staging.innosage.co` and a
separate deployment owned by the approved team. Before provisioning, verify
existing spare compute/disk and kernel support; confirm hosting budget if
new resources are needed. Use a new app-specific ingress route, not changes
to another product's route, Tailscale, forwarding or public DNS defaults.
Use a scoped Infra change with independent review, approved account/project
and explicit rollback. No broad Cloudflare analytics/Zaraz/session replay or
cache on any hosted media/auth/credential response. Check proxy/system logs
do not contain invite, Authorization, key, user data, filenames or media.
The TLS endpoint is Internet-reachable only after approval, invitation-bound;
no untrusted signup or unauthenticated data endpoints.

Deploy the dedicated non-root gateway and exactly three tenant workers from
the reviewed image and commit, on isolated private links and owner-only
persistent encrypted state. See [gateway runtime/config](backend/HOSTED_GATEWAY.md) and the
[app-specific deployment plan](backend/HOSTED_DEPLOYMENT.md).
Separate UIDs, files, TLS identities, bootstrap references, vault master keys,
and provider credentials for the workers. No Docker socket, privilege or
shared writable volumes. Gateway only receives its corresponding private
bootstrap mounts and public leaf trust certificates, never tenant media,
vault or provider keys. TLS verification and private source checks apply
before any forwarded payload. Enforce verified egress policy: gateway only
its three private worker destinations, workers only necessary approved DNS
and OpenAI HTTPS; no lateral worker access. SDK child must have enforceable
Linux isolation (not merely proxy environment variables), no secret/state
read access, and only its local per-turn gate connection. Unsupported kernel,
sandbox, network policy or unresolved signing/identity stops release.
No endpoint may be shared with existing products merely because it is hosted
on the same approved infrastructure. Independent restricted container and
network-level negative probes are required on the actual deployment.

## Exact shared-VPS ingress profile (deployment separately verified)

The existing transcription ingress provides a useful public-address precedent:
one DNS-only VPS A record and original service aliases, shared VPS Caddy TLS,
then a scoped private transport to Mac Studio. It does not authorize a Photo
Curator route or resolve the separate outbound OpenAI DNS boundary. Reuse the
stable public origin and existing :8443 HTTPS owner without moving the
unrelated :443 owner, subject to a fresh infrastructure preflight.

The exact source contract is `https://photo-curator-staging.innosage.co:8443`. The iOS reviewed
origin, invite parser, release/verification origin checks, exact backend
authority/Host validation, Caddy fragment and per-cohort proof must agree.
Pin that exact HTTPS origin including port, keep normal public TLS
verification and refuse redirects; do not accept both 443 and 8443, alternate
hostnames or arbitrary ports. Preserve original Host including :8443 as the
exact authority. Actual DNS, certificate, private transport and deployed
service verification remain separate operational evidence.

- Verify public authoritative records and VPS identity. Proposed *new exact*
  DNS-only CNAME `photo-curator-staging.innosage.co` → `vps-01.innosage.co`,
  TTL 300, no wildcard or prior-record changes. A wildcard answer alone is
  not evidence that the app exists.
- Preflight existing :8443 TLS/ACME listener, loaded Caddy site inventory,
  untouched 443 owner, origin IP and private reachability. Introduce only
  the exact approved :8443 site with its public certificate and one dedicated
  private authenticated upstream to the Mac Studio qualified app loopback.
  Select the free app-specific private forward/port and exact identity from
  actual operator readback; never expose the Mac LAN or borrow an existing
  transcription/Recorder upstream. Do not start another Caddy or change
  common proxy defaults. No payload, access-log, analytics or cache for
  credential/media endpoints.
- The Mac Studio Docker connector remains bound only to approved loopback;
  initially the synthetic cohort port 18743, later testers port 18744 only
  after complete exclusive switch and fresh worker/pin/namespace proof.
  Private transported connections must terminate at that loopback, not a
  generic host subnet. If Mac Studio/offline forwarding fails, return
  service-unavailable, with no VPS-side buffering or alternate provider.
- Verify protected data storage: all role-specific mounts owner-only, distinct
  vault/worker TLS identities and CSPRNG bootstrap/invite values, dedicated
  encrypted-at-rest Docker data storage. The credential vault encrypts keys
  with its distinct per-worker vault key; the local job/media SQLite store
  requires underlying at-rest encryption and privacy controls (do not claim
  database-level encryption). Check actual active Docker disk location and
  protection separately. Client stores only the opaque device bearer in
  Keychain; managed project credentials stay in the approved worker mount,
  never gateway/proxy logs. No provider key or tester invite is created until
  the separate exact cohort/funding approval.
- Independently verify the private canonical backend, unattended app-only
  renewal/restart behavior and bounded expiry before new ingress. Then prove
  exact DNS/TLS, invite-only access, wrong-path and tenant denial, no public
  alternate cohort or fallback, no logging/retention surprises and existing
  route continuity. Endpoint activation is not TestFlight or paid-trial
  approval. Rollback cuts the dedicated app site/forward/alias as authorized,
  preserving state and other services.

## Proposed trial budget, not spend authorization

Verified public Standard price documentation (2026-12-28):
[GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) and
[API pricing, long context](https://developers.openai.com/api/docs/pricing?context-length=long).
Actual provider project/model access, Standard global/non-regional rates,
caching, premiums and taxes still need explicit operator verification before
paid execution. Current payload pins Luna / medium, Standard default,
no tools, 8,192 output limit and store=false. Conservative worst case
1,050,000 input tokens at $0.50/M (long 12h cache write) plus 8,192 output at
$0.75/M = $0.531144; reserve $0.54 before each dispatch. The proposed hard
app-side lifetime/review partition is $1.10 per tenant (three = $3.30,
no more than two actual turns in one admitted review, even when the
first turn is inexpensive). No silent retry, fallback, replenishment or budget reset.
Actual provider charges, taxes and regional premiums can differ from a local
estimate; verify Standard terms and preserve unexpected observed overages and
hold further work, not clip amounts to a cap. Gateway admission checks
fresh private state for all three workers and blocks new paid requests while
a provider turn, uncertain dispatch, crash marker or metering anomaly is
unresolved; safe local/edit/read/delete/revoke functions remain available.
No automatic cohort reset or unknown-provider retry. A separate synthetic slot at
$1.10 plus three later tester slots at $1.10 yields a $4.40 app-side ceiling across
these four partitions, not a provider invoice guarantee. Neither stage is activated
by source approval. Hosted delegated user-account authorization is future work.

## Qualification and handoff

1. **Review and build:** exact clean candidate, independent backend/credential/
   native checks, local restricted container/image proof, fresh reviewed main.
   Preserve image digest and identity, no credentials in source/build context.
2. **Approve topology and secrets:** owner verifies actual existing service
   host/cost, exact route, app-scoped access, provider source, separately
   protected per-tenant vault/credential/worker identity references and
   standard project terms. Do not create additional account keys or expose
   ingress without the required decision. No ambient key fallback.
3. **Separate synthetic staging:** before any real tester invites, use a distinct
   synthetic-only gateway registry and worker volumes/configuration (three
   dummy slots, one funded synthetic trial slot; do not reset or reuse its
   spend DB for real participants). Operator verifies actual active gateway/
   route/image/source/config and synthetic-only inventory, credential
   isolation, TLS, body/log/privacy, authenticated revocation, replays,
   cross-tenant same job IDs, restart and raw budget comparison. No external
   provider calls for this test. Bind the actual private evidence bytes,
   gateway configuration/instance, exact synthetic slot/invite digest, and
   a fresh verified readback; no actual tester invite in this gateway.
   Both the real Linux SDK confinement and exact IP-level namespace/egress
   negative probes must be observed in the operator deployment and current
   readback, not inferred from an image's unit tests.
4. **Real synthetic paid proof (separate explicit $1.10 max authorization):**
   `python -B -m fixtures.hosted_live_probe` is a no-network plan only.
   The explicit actual operator run requires exact reviewed current main,
   deployment and invite-specific owner approval, unique private receipt
   and a distinct fresh synthetic-only slot. The paid probe records start/end
   epochs, the exact authorized slot alias and label, and all original
   evidence digests; authorization is verified again immediately before
   claim; require at least ten minutes of decision and slot validity, and
   recheck after TLS connect before admitting any time-sensitive request.
   No new paid admission after expiry; an already-admitted turn may settle
   afterwards and its durable budget/cleanup still applies. Preserve the
   original four files so TestFlight can re-check historical authorization.
   Do not use an actual tester's
   invite or a prior/lost claim; no blind retry. Only six generated local
   Sunny Park still photos (no Live Photos or videos), no personal media, audio off, one review, meaningfully
   verified coverage/real usage, requested evidence, objective quality
   check, human override and export, originals unchanged, job/pair removal.
   Record measured vs reserved cost, actual model/effort, limitations and
   provider terms. An objective-quality mismatch is HOLD, not a scripted
   substitute. Physical phone validation still absent.
5. **Actual private three-tester staging:** after synthetic proof and separate
   owner permission, preserve synthetic state and deactivate that scoped
   deployment, then install the exact reviewed distinct real-tester registry
   and worker state; re-check isolation and no credential/state carryover,
   approved separate funding, exact invite roster and budget. Keep all real
   invitations private and unclaimed until exact TestFlight availability.
   Verify service origin/readback immediately before use.
6. **Native delivery:** build the reviewed iOS client with the explicit
   approved staging HTTPS origin in its Info.plist and approved artwork,
   app identity/version and existing cloud signing. Use standard App Store
   Connect export, validate exact IPA/signature/manifest and actual staging
   deployment/synthetic proof against that revision, then exact first-upload/
   processed-unassigned/manual assignment gate. No external/automatic
   distribution, public review, new certificate/roles or legal declaration
   without corresponding authority. Real provider and physical device each
   require independent observation; never report availability from upload.
7. **Test real value:** only after the full availability gate, deliver one
   confidential expiring invite per approved participant by an authorized
   channel (TestFlight enrollment alone does not authorize outreach or hosted
   access). Each designated tester installs from that group, claims only their invite, selects a handful of consented media, completes
   an actual AI review or clearly reports its blocker, compares/replaces one
   pick and shares locally, reopens, deletes/revokes and reports usefulness.
   Record sanitized timings, actual usage/limits, privacy and feedback with
   no personal media or keys in the repository. Separate real usage,
   transport, account eligibility, Apple installation and model taste.

Rollback: stop only the new scoped ingress and affected worker/gateway,
revoke access with verified operator authority, retain exact state/ledger and
deployment evidence, never revert other products or reset balances. Restore
a compatible reviewed release/config with verified same identities and
spend/state. Any data purge, credential revocation, TestFlight build expiration
or broadening of network/billing scope is separately authorized.
