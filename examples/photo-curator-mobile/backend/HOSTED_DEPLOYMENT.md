# Private hosted beta: offline deployment bundle

This is an executable offline plan, not an active deployment or evidence of
cloud/firewall access. It preserves the existing worker, gateway, transport,
ledger and invitation contracts. Never run against real infrastructure,
initialize real secrets, or issue invites without separate exact approvals.

## Topology

The Linux candidate generates Compose JSON, exact worker/gateway configs,
seven namespace-only nftables policies and a reproducible manifest. Each
worker has its own internal-only bridge. Gateway joins all three private
bridges and a separate ingress-only bridge. Each worker sees only its
gateway and own opaque TCP relay. Each relay has its own provider uplink.
No shared worker outbound bridge, Docker socket, host network, privileges,
capabilities, generic proxy or mutable root. Relay processes have no state,
provider, vault or bootstrap mounts. Unique nonroot UIDs and start gates;
only workers and gateway have their own writable persistent state.

The worker's direct HTTPSConnection("api.openai.com") resolves via its
static /etc/hosts to its own private relay IP:443 (no runtime DNS).
Relay forwards opaque TCP bytes to a single independently verified public
IPv4:443. Worker performs ordinary CA and hostname/SNI verification
against api.openai.com end-to-end. No TLS decrypt, destination selector,
redirects, retry or payload logs. Relay rejects new connections after
the approved address expiry; a previous bounded transfer may finish.
A fixed address is not an API hostname pinned forever: DNS may change.
Operator must confirm current provider DNS answer/chain and minimum TTL
from an approved resolver, supply exact address and expiry, and renew
by reviewed configuration/restart. Generator permits one address and
at most 24h between verification and expiry (actual DNS TTL may be much
shorter). This fail-closed manual rotation is suitable for a bounded
qualification, not indefinite unattended beta. An independently vetted
renewable policy or operational renewal plan is a sustained-beta gate.

Gateway remains loopback-only. Separate ingress-adapter shares its network
namespace, listens only on static ingress-bridge IP:8744, accepts only
that bridge host IPv4 and forwards unchanged bytes to 127.0.0.1:8743.
Only gateway has Docker publication to host 127.0.0.1. Approved local HTTPS
reverse proxy must target that port, preserve exact original Host, avoid
logging auth, invite, URL/query data, body or media, and avoid analytics,
caching or additional network paths. Actual Docker loopback publication
and source semantics are deployment gates; if observed source differs,
stop rather than widen the allowed CIDR.

Each emitted nft file is for an individual actual network namespace, NOT
host rules. Exact IPv4 TCP address and port in both request and response
directions; default drop input/output/forward, including IPv6, UDP, DNS,
unrelated established flows, external high ports and lateral traffic.
Worker egress only its relay:443 and local 127.0.0.1 ephemeral TCP gate.
Reviewed SDK Landlock/seccomp child further restricts each turn to its exact
gate port and files. This plan alone cannot prove kernel or firewall behavior.

## Offline generation and validation

Supply approved immutable image digest, the SINGLE exact reviewed staging authority, one verified
provider IPv4, DNS observation timestamp and minimum TTL expiry (Unix
seconds), JSON of exactly a/b/c public leaf DER SHA256 fingerprints.
Never supply private identity.pem, key, invite or credential as arguments.
Template, not a real deployment command:

    python -B -m backend.hosted_deployment plan \
      --environment synthetic \
      --image '<approved image repo>@sha256:<64 hex>' \
      --authority photo-curator-staging.innosage.co \
      --provider-ip '<independently verified provider IPv4>' \
      --verified-at '<DNS observation Unix seconds>' \
      --expires '<minimum DNS TTL expiry Unix seconds>' \
      --public-pins '<private operator path of public fingerprint JSON>' \
      --out '<new private local directory>'
    python -B -m backend.hosted_deployment validate '<that directory>'

Validation regenerates canonical plan and every artifact, rejects modified,
extra or symlinked files. Operator approval still binds exact manifest hash,
immutable image/source and environment; a different valid manifest is not the
approved manifest. Synthetic and real testers have disjoint Compose projects,
subnets, loopback port, UIDs, directories and state, but share exactly the
single reviewed staging hostname sequentially. They also
require independently authorized distinct credentials/invite digests and
separate funding/project account as required by trial approval. Never reuse
synthetic ledger or identity secret for actual participants. Synthetic
model-free verification can leave provider relays held. Actual synthetic
paid proof remains independently gated.

## Single staged authority, mutually exclusive cohorts

Both bundles accept only photo-curator-staging.innosage.co: no second DNS,
proxy site, TLS registration or synthetic hostname. Generated caddy-route.caddy
is solely the reverse_proxy directive for insertion once into the already
approved exact staging site block; it is not a whole Caddy configuration or
instruction to reload, register TLS, trigger DNS or modify any other site.
Its single target is the active cohort's host-loopback port (synthetic 18743
or testers 18744). Do not combine fragments, upstreams, weighted routing,
fallback, another route or wildcard. Caddy default HTTP upstream preserves
the incoming Host; validate exact behavior and no payload/access logging.

Before any ingress activation, independently inspect actual loaded Caddy
route/config and listeners (not just file content), source/image/config
hash and private invite inventory. Prove precisely one active gateway, one
approved staging route targeting only its exact loopback upstream, no
other path/route to either cohort, and no public listener on old/new ports.
Synthetic first. For the real cohort switch: cut only this staging ingress
and prove route disabled; preserve synthetic registry/ledger/worker state
and evidence unchanged, stop all synthetic services; prove old port closed,
old namespace/services stopped and state retained. Start real cohort under
fresh independent namespace, image/source/pin/config and invite inventory
checks and fresh nonce receipts; no use of prior synthetic identity or
ledger. Recheck actual source and effective Caddy route/listeners live,
confirm only real target and no synthetic target/fallback, then switch
the one exact scoped site route. Never have both cohorts serving. If
any fact unverified, retain route disabled and report. Rollback similarly
cuts ingress, stops current cohort and preserves state; reactivating a
prior cohort needs fresh independently approved identity, ledger and route
checks. Generated artifact validation does not establish actual exclusivity.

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
   invocation with protected invite digest file; retain exact state, never
   fresh DB after ambiguous claim. Do not routinely mount invite digests.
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
   and approved invite inventory. Only then enable separately approved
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
Opaque TCP over synthetic loopback, mismatched source and expiry denial;
startup guard fresh nonce on Linux. No provider requests, actual addresses,
keys, cloud or host modification. This is not validated actual firewall,
actual Compose deployment, external TLS, real-device or actual beta proof.
