# Docker-native hosted deployment option (qualification only)

The reviewed application remains the same immutable native runtime image and
role-specific Compose application. Native Linux host namespace administration
in HOSTED_DEPLOYMENT.md remains a supported separate mode. Existing Docker
Desktop can also be qualified without a separate host VM, Docker socket,
host network, privileged container or new VM-wide permission.

The Docker-native plan is an explicit versioned conversion of the canonical
native baseline. It preserves worker-specific private bridges, all worker/
relay exact nft tuples, independent kernel default-drop and expiring provider
set, SDK confinement, immutable image, tenant state, installation proof and paid gates.
It never silently falls back to a weaker network policy. Docker internal
bridges alone do not constrain all peer ports or the externally connected
relay's destination. The only extra network authority is a narrowly scoped
control sidecar in each exact guarded app's network namespace:

- All actual application, relay, adapter and connector services are nonroot,
  readonly, cap-drop ALL, no-new-privileges, separate private data ownership.
- Only the separately built policy image uses root *inside its own control
  container* and CAP_NET_ADMIN, sharing precisely one app namespace through
  Compose network_mode service:<label>. No privileged mode, host network/
  PID namespace, SYS_ADMIN, NET_RAW, Docker socket, app credentials or data.
  The actual namespace/inode, capabilities and exact complete nft table are
  independently read back before any app guard opens.
- A worker/gateway/connector controller prepares and exits. A funded relay
  controller stays available only for exact per-slot timed target updates; no
  listener or caller-provided destination API. Relay/worker execution cannot
  modify the policy or control inputs. The provider set starts empty even
  after a controller re-prepare, expires independently of the application, and
  closes on a wrong/expired input. No real provider call is required to qualify.

## Ingress and portable storage

Use the explicit loopback-connector-v1 ingress mode for Docker Desktop only
after actual qualification. An internal-only ingress bridge can have a
requested host publication without any actual published port. Treat this
mismatch as a hold, never as ready. The connector mode keeps the
credential-bearing gateway entirely on its original internal bridges;
a separate nonroot fixed opaque TCP connector joins only the dedicated
non-internal host-inlet bridge and private ingress bridge. Only the
connector publishes 127.0.0.1 on the approved cohort port. Its default-drop
policy admits the exact observed host-inlet bridge IPv4 source to its fixed
port, and permits onward only to the gateway's private adapter IPv4:8744,
with matching responses. The gateway's adapter and its namespace permit
only that connector's exact private IP, not a host CIDR or generic proxy.
Verify both actual host publication and observed forwarding source; do not
widen if different. Actual host-inlet bridge membership, route absence,
loopback-only publication, negative peer/port and restart proof are required.
No host network, host-level firewall change or public port is part of this
plan. The direct-internal-v1 baseline is still available for the appropriate
verified native Linux host; do not select it on Desktop just to pass.

Use named-volumes-v1 for Docker-native storage on Desktop. Each role uses
distinct named config, secrets/trust, state and guard volumes, no shared
worker state or host-bind ownership assumption. The manifest's volumeLayout
is an exact provisioning contract, not a command to read or write credentials.
Init/provision with a separate approved one-shot, network-none operator
helper into **only** this project's fresh app-specific volumes. Verify
actual Unix UID/GID/modes and no-copy mounts before the first application
start; root-owned setgid directories, role GID read/execute but not write,
and distinct state owned by that role. Provision role config.json and every
bootstrap, vault, project or trial input as a role-owned regular file, using its exact
manifest uid/gid and mode 0400. Check the file itself (not only the volume
directory) from the nonroot runtime. A root-owned or group-readable 0440
file cannot pass the unchanged private-file reader. Apply file ownership
before its final mode and keep each role's input mount read-only. Public leaf
certificates and guard markers keep their separately specified modes.
In particular
the controller alone may publish a relay's target file into its root-owned
2750 setgid directory, with the relay GID and 0640 file; relay mounts RO.
Control input/output and canonical plan volumes are controller-only. App
guard markers are independently written by the operator after verified
readback, not granted by the controller itself. Do not inspect raw state/
credentials during readback. Secret provision and actual deployment remain
separately approved; a source-level manifest is not proof of their ownership.
Explicit bind-v1 is supported only at an approved private POSIX cohort root
ending in photo-curator/synthetic-v2 or photo-curator/testers, after independent
actual mount ownership verification; never mount an unrelated host path.

## Build and validation (no registry action)

Dockerfile.netpolicy is a separate minimal controller image. For the current
Studio ARM64 candidate the native pinned Alpine base and five exact public
signed ARM64 APKs are required. Acquire only the official Alpine v3.23 main
aarch64 packages listed in netpolicy-packages.arm64.sha256, within separately
approved build scope. Verify hashes and the distribution signatures with
the keys in the pinned base. The Dockerfile checks both and uses an
explicit local apk_bundle build context; apk --no-network and no package
repository at build time. No runtime package installation, registry pull/
publication, image replacement or hidden network fetch. Build disconnected
with an already verified local base tag (if using a tag to avoid fetching
the pinned digest, read back its exact ID first):

    docker build --network none --pull=false --build-context apk_bundle=<private-directory-of-only-exact-apks> --build-arg PYTHON_IMAGE=<local-pinned-base-tag> -f backend/Dockerfile.netpolicy -t <unique-local-candidate> .

Record the reviewed source tree, package hashes/signature result, image
actual native architecture/config ID and layers, and exact application
image identity. The current controller package manifest is ARM64 only.
An AMD64 controller image needs its own pinned, independently reviewed
artifact manifest and real host acceptance; the existing native Linux
operator path remains architecture-independent. No amd64 emulation assumption.

Generate canonical baseline with the existing HOSTED_DEPLOYMENT procedure.
Convert and validate with the explicitly approved local controller image:

    python -B -m backend.docker_native_deployment plan <baseline-bundle> --policy-image sha256:<verified-local-image-id> --storage-mode named-volumes-v1 --ingress-mode loopback-connector-v1 --out <new-private-native-bundle>
    python -B -m backend.docker_native_deployment validate <native-bundle>

The Native plan includes the immutable baseline, transformed Compose,
storage layout, exact namespace policies and ingress expectations. A changed
capability, mode, mount, volume purpose, IP, port, namespace or extra policy
fails canonical validation. The plan includes no private credential bytes.
For actual rollout, check exact host/VM network subnet availability,
existing listeners and resource headroom first. Do not alter existing apps.

The independently verified operator must create only this exact project from
preloaded reviewed images with no build/pull, check actual Docker inspect
of the guarded application containers (no host namespace, only intended
links, IDs/image/UID/volumes, config/ports, capability absence), collect each
fresh guard challenge and actual target netns inode, and verify controller
NetworkMode matches the exact app container before allowing the controller
to apply a policy. Never run a helper on host namespace. Use the Native
prepare command with the exact app labels/challenges observed in guard
logs, write the private validated prepare.json into only that controller
input, before the 120-second limit. Gateway requires both gateway and
ingress-adapter fresh nonces in their shared namespace. Controller checks its
own actual inode/CapEff/CapPrm/CapBnd, NNP and seccomp; exact policy
syntax check/apply/readback; emits prepared.json. Controller preparation
does NOT release the app. Independently inspect actual table and controlled
positive/negative probes, image/capability/membership, freshness, exact
source and host publication, then operator writes original verified per-app
marker. On mismatch stop; do not grant a new marker.

## DNS refresh and failure

The trusted-resolver requirement still applies: exact provider
api.openai.com, a single complete CNAME chain, and a terminal RRset of one
to eight distinct eligible public IPv4 addresses. Validate the **whole**
answer, not just the selected address. Reject duplicate, mixed, unrelated,
ambiguous alias, cyclic, malformed, nonpublic, and short/expired observations.
Use the lowest numeric IPv4 when no verified current address is present;
otherwise retain the still-present, currently authorized member. Publish
exactly one address in the existing timed set. No worker or controller DNS,
provider fallback, permanent IP pin, new route, or shared host DNS change.

The operator-only `scripts.provider_dns` utility can obtain a bounded HTTPS
observation of the fixed provider A question from Google Public DNS (default)
or Cloudflare. It uses the explicit operator-approved CA bundle, strict
hostname/TLS verification, no redirect, proxy-environment inheritance, or
arbitrary resolver URL; six-second query allowance and bounded response.
The observation records original JSON, trusted observation timestamps, HTTP
Date/Age and TLS result. HTTPS authenticates the selected recursive resolver;
do not claim DNSSEC when AD is false. This file is **operator-held evidence,
not a signed network attestation**. Never take it from a client or make it
accessible to an app container. The offline strict parser still supports
operator-provided original text. No traffic or mutation is initiated by
running that parser or by generating a plan.

For a separately approved, supervised **read-only** observation and offline
build (replace private placeholders only under the existing operator scope):

    python -B -m scripts.provider_dns observe --resolver google --ca-bundle <approved-public-CA-bundle> --out <owner-private-directory/new-observation.json>
    python -B -m scripts.provider_dns build <native-bundle> --prepared <original-verified-prepare.json> --slot a --observation <fresh-observation.json> --out <owner-private-directory/new-refresh.json>

The build reads the private evidence without redating it. Time spent in the
query and since response reduces the remaining lease, and reported cache
age/Date reduce it conservatively. Inconsistent date, age, clock or header
evidence fails closed. It emits only the existing single-address refresh
record plus an operator-safe stdout checkpoint (renewBy, applyBefore,
expires). A response must leave more than eleven seconds for a subsequent
bounded query, two-second apply window and three-second overhead reserve.
Plan the next observation no later than renewBy (half remaining TTL or the
expiry minus reserve, whichever is sooner). An actual on-host process must
measure its end-to-end transfer/readback timing independently; this reserve
is not a claim of unattended readiness.

For a renewal, independently verify the latest active controller input and
receipt, actual namespace, exact table and current observation. Pass both
`--previous-refresh` and `--previous-receipt` to the build; it checks their
exact input SHA, original prepare, slot, recorded one-element readback and
remaining authority. A no-longer-active previous address is not preferred.
No alternate IP is authorized outside the validated new RRset. If a query,
input, or renewal fails, publish no new refresh. A prior valid kernel lease
can continue only until its independently bounded expiry; do not claim
immediate revocation on producer unavailability. The existing controller
holds/clears on an invalid supplied refresh; never send unverified malformed
records as a hold mechanism. Missing or failed DNS never extends a lease.

For an independently observed original text answer and bounded **single-shot**
manual bootstrap, the existing operator command is available:

    python -B -m backend.docker_native_deployment refresh <native-bundle> --prepared <original-verified-prepare.json> --slot a --dns-answer <original-trusted-A-CNAME-answer> --verified-at <UTC-seconds> --out <new-private-refresh.json>

This text pathway assumes its trusted operator accounted for freshness and
cache age and selects numerically when no prior controller evidence is
supplied. It does not establish the recurring HTTPS observation/renewal gate.

The builder retains the baseline two-second apply deadline and exact
immutable binding; the operator must atomically deliver into only the
correct relay control-input volume inside this deadline. Do not let a
phone/client write these files. The live resolver/scheduler and upload
to controller mount require their own hosted scope, actual timing and
failure qualification. The relay controller checks its original accepted
prepare/namespace/plan/slot and deadline, reads the entire exact table,
changes only provider4 atomically, reads back precisely one bounded timed
element (pinned nft JSON timeout/expiry unit is seconds), then publishes the
matching target atomically. Any discrepancy clears the exact provider set
or holds without an unknown-table modification; controller failure/expiry
cannot extend a kernel lease. Wrong namespace or stale refresh cannot start
a new provider request. Retain the prior operating receipts and run a fresh
guard/policy on each restart; stop controller before recreating its target.

## Scheduler-independent operator renewal

`scripts.provider_renewal.renew_once` is the one-renewal coordinator; it
does not discover Docker containers, start a daemon or acquire network
privileges. Its transport is independently qualified for exactly one app
cohort/slot. Record the immutable plan hash, original prepare hash and
namespace, full relay/controller/writer container IDs **and start
generations**, and the exact owned input volume. Check actual image/config,
network mode, capability bounds, private mounts and ownership before
accepting the binding. A caller-controlled path, volume, remote address,
project, or arbitrary Docker command is not a supported transport.

A production adapter must recheck these live identities before publication
and after receipt, compare the actual accepted prepare and complete nft
table, and independently read only the exact control inbox, controller
receipt and public-address target. It must not read tenant state or
credentials. A previous recorded receipt is insufficient without a matching
current kernel element and target. Even an empty current table cannot justify
overwriting an in-flight/unknown input: require an empty fresh bootstrap, the
current exact acknowledged hold, or a verified fully expired previous lease.
A renewed active address requires a fresh observation, not a re-dated one.

The separately verified writer mounts only that exact control-input volume
as writable `/inbox`; use a non-networked, read-only-rootfs, capless,
no-new-privileges process with no Docker socket or other mounts. The fixed
`writer_source()` reads only bounded input bytes and a canonical prepare
fingerprint, checks the two-second deadline, locks the owner-private inbox,
compares the previous input hash and prepare, fsyncs a same-volume temporary
file, then atomically replaces only `refresh.json` and fsyncs the directory.
Never allow another producer to bypass that lock; stop the old writer before
re-prepare or changing the inbox. Writer interruption before replace leaves
the earlier input intact; if replace may have happened, the coordinator
checks only the exact receipt and **never retries the transfer**. A short
bounded readback confirmation window does not extend the controller's
existing apply deadline, kernel timeout or DNS expiry. An unconfirmed state
requires explicit fresh inspection, not a claim that the provider has been
immediately disconnected. Clock/identity drift or insufficient TTL holds.

For restart, first hold this one slot, stop its old operator writer and
controller, preserve the earlier receipt, and retire the old input/receipt/
target under the approved scoped operator procedure; never replay retained
bytes. Re-observe fresh relay guard challenge and actual namespace and start
generations. The new controller installs/readbacks the exact empty policy
before independently releasing the correct guard. A same-container-ID restart
is a different generation. Only after new, empty, verified startup binding
may a fresh observation be generated. Do not change any other app namespace,
volume, service, or host resolver. A stopped coordinator cannot prolong the
kernel lease. Schedule the next fresh observation no later than renewBy, hold
and alert if needed, and verify actual restart and lost-request behavior on
the intended host before funding.

This module is an adapter-independent protocol, not an installed service or
a grant to invoke Docker on arbitrary real projects. The opt-in controlled
Docker fixture implements its independent binding/transfer/confirmation
transport with a dedicated input-only writer and actual controller. It
exercises valid renewal, loss of acknowledgement, interruption before
replace, independent expiry, and same-ID old-generation refusal followed by
fresh prepare. A real canonical Compose project still needs a bound
operator adapter, exact image/volume/namespace readback, local private
deployment/restart qualification and separate activation authorization.

### Unattended renewal boundary (source-only)

For a separately approved and qualified on-host adapter, use
`scripts.provider_lifecycle.initialize` only as an explicit operator action
after the manual `renew_once` and an independently verified currently active
lease; the new owner-private journal must not already exist.
`renew_scheduled` is the scheduler-independent ongoing entry point, taking
the same scoped binding/transport and the approved read-only DNS observation
callback. Neither entry point creates a deployment, installs a scheduler,
acquires live credentials or grants authority for provider access.

The journal stores only the binding hash and last confirmed renewal receipt
(not user/credential records or raw DNS evidence). Keep it in a dedicated
0700 operator-only directory outside the tenant state, inbox, and repository.
The journal locks across the whole attempt and fsyncs a sticky held state
before querying or publishing. A missed `renewBy`, any observed DNS/clock/
binding/table error, lost confirmation or process interruption must stop
further unattended renewal; do not reset, replace or delete that journal
to resume automatically. A still-valid previous kernel lease may continue
until its unchanged expiry; the journal is not a revocation mechanism.
It never grants a scheduled bootstrap, refresh of a held/expired lease,
or a new lease after the old live readback's expiry. Normal scheduler
restart with the same active deployment is permitted only while the exact
old lease is independently verifiable and still within its observation
deadline. Recheck the exact wall-clock and monotonic deadline immediately
before invoking observation, and reject a returned observation whose recorded
start is at or after the deadline even if the callback had started earlier.
An observation genuinely started beforehand may finish later only within the
existing query and prior lease/apply bounds. No later publication is allowed
when either observation-start gate fails. A relay/controller/writer restart, even with the same container
ID, requires manual requalification. Preserve the held journal and original
private receipts, follow the scoped stop/retire/empty-policy procedure above,
and explicitly create a new journal only after fresh qualification and
authorization. Do not auto-restart containers or broaden network policy.

Actual deployment qualification must exercise missed observation, DNS
failure, interruption before publication and after replacement, a missed
confirmation, old-generation rejection, and independent kernel expiry.
For each case preserve minimal sanitized receipt identity, observation time,
result and expiry (no provider credential, Authorization, invite, filename,
media or user content); confirm no stale journal/writer can renew a new
generation. Inspect only app-specific configuration/readback and controlled
synthetic traffic. Exercise privacy and deletion using synthetic consented
test jobs, not real participant records, and preserve evidence of negative
cross-tenant and wrong-path attempts without request bodies or secrets.
This source gate alone is not a deployed adapter, proof of an unattended
service, TLS acceptance, real privacy/retention compliance or permission
to fund a trial.

## Model-free qualification and release boundaries

scripts/verify_docker_native.py is an explicit opt-in disposable local
Docker fixture. It uses the exact already-cached ARM64 base and independently
built local controller image, unique named resources, no networks except
network-none or scoped controlled synthetic test links, no real API or data.
It verifies source-controller startup, separate exact Compose namespace,
named-volume ownership, timed-set update/expiry, wrong namespace failure,
fresh restart gate and exact pre/post existing container/network/volume
inventories. The full controlled packet test independently covers all
three worker namespaces, private routes, arbitrary peer/port/UDP/DNS/IPv6
denials with controlled counters and target replacement. Dedicated
loopback connector qualification additionally requires actual host-only
publication and source observation, unchanged original data/no live provider.
Never run these tools without approved local fixture scope; stop if existing
resource scope overlaps. Neither fixture is a real deployed service.

`scripts/verify_private_pairing.py --allow-disposable-fixture --runtime-image
sha256:<reviewed-local-runtime-id>` additionally starts the actual shipping
gateway and all three claim-enabled worker CLIs with synthetic secrets in
owned per-worker internal bridges and distinct named volumes. It checks no
default route or published port, all three one-time claims, per-tenant job
metadata denial, TLS identity and persistence across a worker/gateway restart,
and exact pre/post Docker inventory. No media upload, provider request,
relay, public path or live tester account is used. It is an explicit opt-in
fixture, **not** a replacement for the complete canonical guarded deployment
and namespace tests. Refuse overlapping real app subnets; never alter a live
environment to run the fixture.

All later paid and TestFlight evidence retains original network-control
mode, exact app/controller images, canonical plan and independently observed
per-namespace prepare/relay-refresh and ingress readback digests. Both
native-host-nsenter-v1 and compose-netns-controller-v1 continue to require
actual worker namespace/ip egress/expiry/source/loopback proof; a generated
policy, requested publication or simulator receipt is never sufficient.
There is no real hosting, DNS change, provider request, credential creation,
Apple release, or cost authorization in this document.
