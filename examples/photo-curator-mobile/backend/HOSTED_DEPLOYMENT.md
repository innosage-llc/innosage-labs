# Private hosted beta: offline deployment bundle

This is an executable offline plan, not an active deployment or evidence of
cloud/firewall access. It preserves the existing worker, gateway, transport,
ledger and [installation access contracts](../contracts/HOSTED.md). Never run against real infrastructure,
initialize real secrets, or issue invites without separate exact approvals.

## Topology

The Linux candidate generates Compose JSON, exact worker/gateway configs,
five synthetic or seven tester namespace-only nftables policies and a reproducible manifest. Each
worker has its own internal-only bridge. Gateway joins all three private
bridges and a separate ingress-only bridge. Each funded worker sees only its
gateway and own opaque TCP relay. Each relay has its own provider uplink.
Synthetic slot a is the only provider-capable worker; b/c have null trialKeyFile,
no trial key mount, no relay/uplink/target/egress, and no provider refresh.
They remain reserved inert spares (no device claims). Real three slots are
funded by one dedicated project under actual roster approval.
No shared worker outbound bridge, Docker socket, host network, privileges,
capabilities, generic proxy or mutable root. Relay processes have no state,
provider, vault or bootstrap mounts. Unique nonroot UIDs and start gates;
only workers and gateway have their own writable persistent state.

The worker's direct HTTPSConnection("api.openai.com") resolves via its
static /etc/hosts to its own private relay IP:443 (no runtime DNS).
Relay forwards opaque TCP bytes to a single independently verified public
IPv4:443. Worker performs ordinary CA and hostname/SNI verification
against api.openai.com end-to-end. No TLS decrypt, destination selector,
redirects, retry or payload logs. Each relay reads only its own read-only, exact-origin, cohort/slot-
bound single-address record on every new connection and during transfer.
Malformed, missing, wrong identity, nonpublic or expired records fail
closed, and a changed address or denied record closes active stream.
Same-IP renewal before expiry can retain a bounded existing connection.
The relay itself does not resolve or contact DNS. The record expires no
later than the independently verified DNS chain minimum TTL. A kernel
nftables timed set starts EMPTY and permits exactly one approved public
IPv4:443 at a time in both directions. An operator-generated atomic set
replacement plus atomic target record publication permits renewal without
a container restart. No generic DNS/egress, secret, or privileged app
process; no automatic infrastructure activation here. See renewal gate
below. No successful real deployment is proved by generating the plan.


Gateway remains loopback-only. Separate ingress-adapter shares its network
namespace, listens only on static ingress-bridge IP:8744, accepts only
that bridge host IPv4 and forwards unchanged bytes to 127.0.0.1:8743.
The direct profile publishes only the gateway to Mac loopback. The Desktop
profile publishes only its connector. The dedicated private forward must
target the selected publication. Preserve the exact original Host, avoid
logging auth, invite, URL/query data, body or media, and avoid analytics,
caching or additional network paths. Actual Docker loopback publication
and source semantics are deployment gates; if observed source differs,
stop rather than widen the allowed CIDR.

Each emitted nft file is for an individual actual network namespace, NOT
host rules. Exact IPv4 TCP address and port in both request and response
directions; default drop input/output/forward, including IPv6, UDP, DNS,
unrelated established flows, external high ports and lateral traffic.
Funded worker egress only its relay:443 and local 127.0.0.1 ephemeral TCP gate;
synthetic b/c no provider route or key.
Reviewed SDK Landlock/seccomp child further restricts each turn to its exact
gate port and files. This plan alone cannot prove kernel or firewall behavior.

## Offline generation and validation

Supply the approved preloaded immutable local image config ID (sha256:<64 hex>)
or repository digest (repo@sha256:<64 hex>), the SINGLE exact reviewed staging authority, one verified
provider IPv4, DNS observation timestamp and minimum TTL expiry (Unix
seconds), JSON of exactly a/b/c public leaf DER SHA256 fingerprints.
Never supply private identity.pem, key, invite or credential as arguments.
Template, not a real deployment command:

    python -B -m backend.hosted_deployment plan \
      --environment synthetic \
      --image 'sha256:<approved 64 hex local config ID>' \
      --authority photo-curator-staging.innosage.co:8443 \
      --provider-ip '<independently verified provider IPv4>' \
      --verified-at '<DNS observation Unix seconds>' \
      --expires '<minimum DNS TTL expiry Unix seconds>' \
      --public-pins '<private operator path of public fingerprint JSON>' \
      --out '<new private local directory>'
    python -B -m backend.hosted_deployment validate '<that directory>'

Validation regenerates canonical plan and every artifact, rejects modified,
extra or symlinked files. Operator approval still binds exact manifest hash,
immutable image/source and environment; a different valid manifest is not the
approved manifest. The synthetic-v2 profile uses project photo-curator-synthetic-v2, six
Desktop connector networks under 172.28, loopback 18746 and its own state
and relay target records. Never attach it to #419, its 172.29 networks,
18743 listener, volumes, grants, identities or spend ledger. A collision
requires a hold. Synthetic and real testers have disjoint Compose projects,
subnets, loopback port, UIDs, directories and state, but share exactly the
single reviewed staging hostname sequentially. They also
require independently authorized distinct credentials and admission policies and
separate funding/project account as required by trial approval. Never reuse
synthetic ledger or identity secret for actual participants. Synthetic
model-free verification can leave provider relays held. Actual synthetic
paid proof remains independently gated.

## Preloaded immutable image (no registry action)

Every service explicitly uses pull_policy: never and no build directive.
The generator rejects tags, short mutable IDs, URLs and tagged repository
references. Build or load the exact reviewed image on an independently
approved host using the established private workflow; no registry creation,
publish or pull is required or authorized here. Before starting, read back
the actual local image config ID and RootFS layer digests using local
docker image inspect, and compare with the approved build/load source
manifest (reviewed source commit/tree, build recipe/dependency inputs,
architecture, image config ID and layers). If a repository digest reference
is chosen, verify it is preloaded locally and resolves to the exact expected
config ID/layers/source; a digest string alone is not source identity.
Likewise a config ID alone is not proof of reviewed source. Require exact
reviewed manifest and actual image inspection in both cases. Start only
with no-build / pull-never semantics; missing or mismatched local image
means stop, never pull, publish or substitute a tag. Read back each actual
container .Image and verify it equals the approved local config ID and
the immutable image's RootFS/source evidence before opening startup gate.
No image transfer or remote build performed by this bundle generator.

## Narrow renewable provider egress (separate operational gate)

The generated relay nft policy allows only a timed IPv4 set named provider4
(default empty, no static element). Initial generated target record is
a plan artifact, not authority to install it. Funded relay reads a separate
per-slot directory bind mounted read-only; root-owned directory and target
file readable by that relay UID only, never writable by relay, worker or
gateway. Synthetic b/c have no relay or target mount. The relay validates
the exact api.openai.com provider, cohort/slot, a single canonical public
IPv4, integer verifiedAt/expires and maximum 24h TTL. It rejects missing,
symlinked, nonregular, group/world-writable, malformed, expired or mismatched
records; no DNS fallback. Actual CA/SNI validation stays at the worker.

A separately authorized, independently reviewed operator refresh service
(not implemented/activated by this plan) must use a trusted resolver from
the host control plane only, resolve api.openai.com with the full CNAME/A TTL
chain and bounded terminal A RRset. Verify every record and select exactly one
current eligible global IPv4. Use the minimum observed DNS TTL across the
whole chain and RRset, conservatively reduced for HTTP cache age and elapsed
time. No destination range or multiple simultaneous kernel elements is allowed. Never accept phone, relay, arbitrary hostname,
external instructions or raw caller supplied destination. Verify exact
current relay environment/slot, target namespace/service PID+inode, rule
table, image/config/source and approval scope before generating a refresh.
No access to provider/trial/vault credentials or worker state is necessary.
Only existing approved funded relay namespaces and their target directory
are modifiable. No host firewall, subnet, DNS, credentials, app ports,
new namespace or unrelated service changes.

Offline generator (one slot, authorized resolver observation as input):

    python -B -m backend.hosted_deployment refresh '<approved bundle directory>'       --slot a --provider-ip '<fresh verified IPv4>'       --verified-at '<DNS observation Unix seconds>'       --expires '<minimum TTL Unix seconds>'       --out '<new temporary private refresh directory>'
    python -B -m backend.hosted_deployment validate-refresh '<approved bundle directory>' '<refresh directory>'

This emits exactly refresh.json (plan hash, relay, target, generatedAt,
applyBefore, timeoutSeconds), target.json and replace-provider.nft. A
canonical validated refresh binds the approved original plan hash and
cohort/relay; synthetic b/c are denied. Its apply deadline is two seconds
from generation, kernel timeout is reduced by that window, and already
expired/future/too-short observations fail. Prepare namespace/readback and
resolve before generation. Within the bounded window a reviewed automation
must validate exact artifacts, syntax and apply the single nft transaction
INSIDE that verified relay namespace (not host): atomic flush of ONLY
provider4 and addition of ONE exact IPv4 with bounded timeout. Independently
read back exact set, remaining timeout, rule table and namespace. If deadline
missed, error, set mismatch or observation no longer fresh, clear only that
provider4 set, do not publish target, and stop/alert. Do not reuse refresh.
After verified successful transaction atomically publish the exact record
to the corresponding read-only mounted directory (rename a newly prepared
private regular file, not in-place write), then verify actual file and
remaining kernel TTL. Old record/new set mismatch means connection denied,
not fallback. Same address refresh can preserve existing bounded request;
when address changes, old flows are denied by the timed set and relay
closes stale streams. If refresh fails or expires, file deadline and
independent kernel timeout deny future traffic; no indefinite stale allow.

Sustained TestFlight is blocked until this narrow resolver/refresh control
path, interval and failure alert/expiry behavior are independently reviewed,
authorized, deployed and tested on the actual host. It must refresh early
enough within the observed DNS TTL; if TTL is too short for a verified
transaction, keep closed (not broaden rules, skip verification or add
permanent IP). The relay cannot itself attest to kernel set state; namespace
membership, actual timed set and actual end-host TLS checks are mandatory.
Do not activate a timer, external DNS access or privileged operator service
from this offline generator. Synthetic paid proof may first use a bounded
single approved refresh, but must not be represented as sustained readiness.

## Single staged authority, mutually exclusive cohorts

Both bundles use only https://photo-curator-staging.innosage.co:8443.
The historical #419 route was the staging CNAME, VPS Caddy TLS site,
authenticated private link to Mac Studio TCP 18745 and a private forward
to Mac loopback 18743. Current ownership is unverified. A VPS loopback
upstream cannot select the Mac connector. Preserve the original Host
including :8443. No new record, site or proxy is required by this plan.

`required-route.json` describes the expected path. It installs nothing.
The single VPS upstream is the approved Mac Studio private peer on TCP
18745. The sole private forward target must be 127.0.0.1:18746 on that Mac
for synthetic-v2, or 127.0.0.1:18744 for testers. Neither the old listener
18743 nor the private port 18745 can be a target. The peer label identifies
a role, never a DNS override or a substitute for private identity checks.

Under separate operational authority, independently read actual DNS, TLS,
loaded site, private identity, listeners and effective forwarding, including
wildcard binds. Quiesce the previous route and preserve held state and
evidence. Require one serving cohort, verified image identity, disjoint pins and state, role
mounts, verified namespace rules and fresh gateway inventory. No redirects,
fallback, extra upstreams, public connector, payload logging or caching.
After an authorized switch require fresh end-to-end readback through the
exact site and private hop to that cohort only. Keep ingress disabled on
uncertainty. Record the independent path as networkControl.observedRoute
with priorRouteQuiesced and endToEndVerified true, bound to the original
ingressReadbackSHA256 receipt. Never copy the plan as observed evidence.
Generated artifact validation does not establish actual exclusivity.

## Authorized operator sequence (NOT performed)

1. Confirm actual app-specific Linux host, reserved subnets/ports do not
   overlap existing host/Docker/VPN/other workspace ranges; verify disk,
   memory, kernel Landlock ABI>=4/seccomp, Docker supports Compose static
   bridge IPs, gateway priority, namespace-sharing adapter, read-only mounts
   and localhost-only publication. Inspect reconciled Compose config. Do not
   change host/global Docker or nft policy to fit plan. If nftables or
   independent network namespace administration/proof is unavailable, stop.
2. Prepare approved private realpath directories, no symlinks, cross-
   environment hard links, alias mounts or shared state. Verify UID-owned
   mode-0700 state, private owner-readable files and exact generated config;
   mount only explicitly authorized credentials for that slot. Gateway
   bootstrap copies protected with gateway UID; leaf trust certs certificate-
   only. Worker leaf must match private IPv4 SAN, valid, exact pin, preexist
   in its protected state before registry init. No automatic identity
   replacement. Actual secret/key creation and registry startup require
   separate approval. Initialize gateway registry once via network-none
   invocation with the protected project policy for testers. Only synthetic
   initialization takes invite digests. Preserve state after ambiguous replies.
3. With scoped ingress disabled, start only exact Compose candidate:
   commands wait before any application or relay starts. Read each JSON
   challenge (service, random challenge, numeric network namespace inode).
   No automatic restarts. Each gates/<service>/allow.json must match fresh
   exact challenge. Never prepopulate, reuse another service's receipt,
   or mount writable. Host authorized administrator may use reviewed
   namespace-only tooling (nsenter --target <verified PID> --net ...)
   to check and install only that namespace's exact nft file (first syntax
   check nft -c -f within namespace). Never run host nft -f, flush ruleset,
   alter host routes, add app container privilege or host policy. Confirm
   namespace inode from /proc/<pid>/ns/net matches challenge and container
   service/UID/image. Gateway and ingress-adapter only share namespace.
   Load exact table atomically and read back entire policy in each namespace.
   On error leave gates closed.
4. Independent verifier checks actual runtime network addresses/routes,
   no external default route on worker/gateway, IPv6 disabled, exact
   UID, mounts, capabilities, sockets, publication, no unexpected or
   lateral links, no alias/secret exposure. Verify actual rules before
   writing matching fresh challenge atomically into private read-only gate
   mount. Gateway/workers can start for synthetic readiness with provider
   relays gated. Relays start only under separate scope and address TTL.
   Receipt is operator checkpoint, NOT software attestation of firewall.
   Recheck namespace rules and actual source binding after every restart.
   Fresh execution needs fresh challenge; no stale gate.
5. Independent negative probes from actual restricted namespaces with
   separately reviewed offline probes (no real provider inference):
   worker -> other workers/relays, Internet TCP443 and arbitrary high
   port, DNS UDP/TCP, IPv6, metadata and host services; relay -> all
   except approved provider IPv4:443, non-443, UDP/IPv6; gateway ->
   Internet, relays, worker state/secret mounts; unauthorized source ->
   bridge listeners; untrusted device -> worker; nonloopback host ->
   adapter; Host/source mismatch and unknown routes. Use controlled
   synthetic sink addresses plus rule counters/readback so refused vs
   unreachable isn't mistaken for firewall proof; no requests to unrelated
   public services. Prove gateway-to-worker pinnable TLS, worker-to-own
   relay fixed TCP path using controlled offline TLS sink with separate
   probe configuration, wrong certificate rejection, opaque bytes
   preserved, SDK off-gate network/secret-state denial, no payload logs.
   Verify restart checkpoint cannot reopen traffic in new namespace.
   Real API TLS handshake or inference requires separately authorized
   source/provider/costs. No external route/credential send on failed
   or unproven checks.
6. Preserve exact image digest, approved plan/config hashes, actual
   runtime/namespace identity + rule readbacks, clean synthetic evidence
   and approved gateway inventory. Only then enable separately approved
   exact HTTPS ingress route using the exclusive cohort switch below. Actual synthetic and distinct three-person
   trial and TestFlight remain separate gates in HOSTED_TRIAL.md.

Rollback: cut only new app-specific ingress; stop only this environment's
Compose services; preserve private volumes/registry/ledger/evidence.
Remove only app-specific isolated networking after checking no unrelated
membership; don't delete state, revoke credentials, reset balances or
change distribution without explicit authority. Restarts require fresh
checkpoint and exact reviewed bundle.

## Model-free evidence

Run python -B -m unittest -v backend.test_hosted_deployment.
Tests validate disjoint canonical configs/routes/UIDs/mounts and reject
injected unsafe volume/network/privilege/service/nft and bundle changes.
Refresh tests reject synthetic spares, stale/wrong-cohort/tampered artifacts,
invalid target file and cut active stream on denial; no actual nft applied.
Opaque TCP over synthetic loopback, mismatched source and expiry denial;
startup guard fresh nonce on Linux. No provider requests, actual addresses,
keys, cloud or host modification. Local Compose cached config ID verified
with pull_policy never and network_mode none, read-only UID10001 and exact
container .Image readback; ephemeral probe only, no registry activity. This is not validated actual firewall,
actual Compose deployment, external TLS, real-device or actual beta proof.

## Docker Desktop and future Docker-native packaging

The explicit Docker-native alternative is documented in
[HOSTED_DOCKER_NATIVE.md](HOSTED_DOCKER_NATIVE.md). It preserves this native
Linux host path and all independent policy gates. Do not use the original
internal-only host publication blindly on Docker Desktop, or replace the
exact kernel firewall with only Compose bridge isolation.
