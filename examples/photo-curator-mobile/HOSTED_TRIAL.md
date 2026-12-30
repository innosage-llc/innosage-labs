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
3. Select **Choose from last weekend** or a date range, then tap the local
   photos to consider. The hosted build shows only the invite path. InnoSage
   covers the review. There is no key, billing or computer setup on the phone.
4. Check the selection count, destination, provider and data handling before
   consenting. Compare the suggested group, replace a pick, reopen the locked
   selection and share an original locally. Photos remains unchanged.
5. Confirm originals/backup unaffected and saved local choices reopen. Try
   explicit cancel/retry/decline audio, delete the review and revoke access.
   Report model taste/first useful pick versus operational success separately.

## Deployment choice and isolation

The proposed backend is the owner's Mac Studio running the isolated Linux
containers. Its private loopback listener requires separately approved HTTPS
ingress and authenticated forwarding. Preserve the existing Recorder, Draft,
transcription and gateway services. The team supplies one dedicated server-side project key for testers.

Recheck the existing app-specific staging hostname and its sole route
under separate authority. Verify spare compute, disk and kernel support.
Keep unrelated forwarding, DNS and proxy configuration unchanged.
No broad Cloudflare analytics/Zaraz/session replay or
cache on any hosted media/auth/credential response. Check proxy/system logs
do not contain invite, Authorization, key, user data, filenames or media.
The TLS endpoint is Internet-reachable only after approval, invitation-bound;
no untrusted signup or unauthenticated data endpoints.

Deploy the dedicated non-root gateway and exactly three tenant workers from
the reviewed image and commit, on isolated private links and owner-only
persistent encrypted state. See [gateway runtime/config](backend/HOSTED_GATEWAY.md) and the
[app-specific deployment plan](backend/HOSTED_DEPLOYMENT.md).
Separate UIDs, files, TLS identities, bootstrap references, vault master keys and
role-bound envelopes for one dedicated tester project. No Docker socket, privilege or
shared writable volumes. The gateway receives bootstrap mounts, project
metadata and public leaf trust certificates. It forwards reduced evidence
without storing it and cannot read vaults or provider keys. TLS verification and private source checks apply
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
authority/Host validation, private forward and per-cohort proof must agree.
Pin that exact HTTPS origin including port, keep normal public TLS
verification and refuse redirects; do not accept both 443 and 8443, alternate
hostnames or arbitrary ports. Preserve original Host including :8443 as the
exact authority. Actual DNS, certificate, private transport and deployed
service verification remain separate operational evidence.

- The last #419 record had the exact staging CNAME, VPS Caddy site and
  private Mac Studio TCP 18745 forward to old Mac loopback 18743. This
  history cannot establish current DNS, ownership or reachability. Keep
  ingress closed while any live fact or approval is missing. No new DNS,
  site, listener or common proxy defaults are part of this offline work.
- Independently verify the existing site, TLS certificate and authenticated
  private peer under separate authority. Preserve the original Host
  `photo-curator-staging.innosage.co:8443` and the single private hop.
  Preserve #419 state, quiesce its route and verify only one effective
  forward from private TCP 18745 to the selected **Mac** loopback connector
  (synthetic-v2 18746 or testers 18744). Neither the VPS loopback nor the
  private port is a connector target. Require fresh end-to-end readback,
  no redirects, fallback, cache, sensitive logging or alternate provider.
  See backend/HOSTED_DEPLOYMENT.md for exact offline receipt checks.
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
  approval. Hold on any mismatch and fix forward with state intact.

## Managed project and separate synthetic proof

Verified public Standard price documentation (2026-12-28):
[GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) and
[API pricing, long context](https://developers.openai.com/api/docs/pricing?context-length=long).
Actual provider project/model access, Standard global/non-regional rates,
caching, premiums and taxes still need explicit operator verification before
paid execution. Current payload pins Luna / medium, Standard default,
no tools, 8,192 output limit and store=false. Conservative worst case
1,050,000 input tokens at $0.50/M (long 12h cache write) plus 8,192 output at
$0.75/M = $0.531144; reserve $0.54 before each dispatch. That reservation is charged against a
single explicitly approved project total. There is no default live budget,
per-person monetary limit, review count or turn allotment. A private gateway
serializes work using its own durable project accounting and all three current ledgers. Pending dispatch, missing
state, in-flight work, expiry, unknown usage or insufficient aggregate capacity
blocks new work. Restart, revocation and deletion preserve accounting.
Use the [private project preparation procedure](backend/HOSTED_GATEWAY.md).
Estimates cannot establish provider billing or authorize spend.

The synthetic-v2 gateway is separate from #419 and the tester project. Only
synthetic a can claim. Its single six-generated-still review has a $1.10 app
cap, at most two inference turns, no retries, no audio and no real photos.
Keep that probe unexecuted until separately authorized.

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
