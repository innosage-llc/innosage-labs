# Hosted private-beta gateway (proposal/runtime, not deployed)

This gateway is an **operator-configured three-slot beta**, not signup, general
account hosting, or a publicly bound service. The source does not establish
an approved cloud host, a DNS record, a proxy, live provider access or a budget
authorization. Do not run its production entry point until those gates pass.

## Deployment boundary

- A separately approved TLS reverse proxy serves exactly one HTTPS hostname.
  Preserve the exact Host including :8443 through the authenticated private
  Mac Studio forward and the selected loopback connector. See the split-host
  path and exclusivity gates in HOSTED_DEPLOYMENT.md. No request or response
  body, Authorization, invitation, network metadata or user media may be
  logged, cached, sent to telemetry, buffered persistently, or redirected.
  Bound request size at 5 MiB (512 bytes for invite/funding, 4 KiB for keys);
  terminate unsupported/chunked requests safely. TLS must use ordinary trusted
  certificate verification on the iPhone. No browser origins/CORS.
- Gateway is stateless with respect to media, jobs, and provider keys. It holds
  a private route database with token and invite digests, project accounting,
  dispatch and continuity records, three fixed
  worker locations with unique public TLS certificate pins, and one unique
  bootstrap secret per worker. Its process must not mount tenant state
  directories, vault keys or provider secrets. Never trust a forwarded tenant
  ID, host, token-routing header, or destination passed by the phone.
- Run **three dedicated worker processes in separate restricted containers**
  or equivalents with isolated OS identities/volumes and network policy.
  Each worker has its own persistent private state, unique vault and provider
  credential mounts, its own TLS identity, and a distinct private IPv4
  address/port. Example topology: host gateway process can reach one private
  bridge per worker; each worker accepts **only its bridge gateway's exact
  IPv4 source**. No worker-to-worker reachability, public port publishing,
  host network mode, shared writable volume, privileged container, Docker
  socket, or cross-tenant secret mount. Permit provider egress only to
  necessary authenticated OpenAI HTTPS and DNS, no arbitrary outbound URLs.
  This topology requires independent deployment-level ingress/egress and
  isolation probes, not just application tests.
- Worker accepts its own bearer token and a separate bootstrap credential
  on its internal claim/budget operations only. Public gateway does not
  forward /internal/*, /v1/pair, /health, or unknown paths/methods. Worker
  itself rejects self-host pairing. Gateway verifies worker HTTPS with the
  configured **public leaf only** trust anchor and exact DER pin before
  transmitting anything. Obtain certificate-only files from the approved
  worker operator, never the combined identity.pem (contains private key).
- Gateway uses only /v1/v2 job, evidence, action, export, delete, revoke,
  budget routes and /v3/invite/claim plus bounded authenticated
  GET /v3/service. Both the gateway and worker reject /v3/credentials and
  /v3/funding before reading a body. Self-host settings are separate.

## Configuration (schema, no executable secrets)

Worker CLI: `python -m backend.hosted_worker --config PRIVATE_CONFIG_FILE`.
The JSON must contain exactly:

    {
      "state": "/private/tenant-state",
      "host": "<unique private worker IPv4>",
      "port": 8743,
      "gatewayIP": "<exact permitted source IPv4>",
      "bootstrapFile": "/run/secrets/this-worker-bootstrap",
      "vaultKeyFile": "/run/secrets/this-worker-vault",
      "trialKeyFile": "/run/secrets/this-worker-provider",
      "cohort": "synthetic",
      "slot": "a"
    }

The operator precreates state as mode 0700, owned by the dedicated worker
identity; config and secret files are regular, private owner-only,
no symlinks. Provision separate CSPRNG bootstrap and vault values for
each worker; bootstrap is exactly 43 base64url characters (32 random bytes).
For the two intentionally inactive synthetic spare slots only, set
`trialKeyFile` to null and mount no provider key. Their immutable worker
claim policy refuses every device registration, the private inventory remains
readable, and the deployment gives them no provider relay or egress. They
cannot become a real or funded slot by restarting the same worker state.

### One tester project

After explicit authorization the Mac operator supplies one private file
reference for a dedicated project key and the already protected role inputs.
Only the operator can read the staging copies of `worker-<slot>/bootstrap` and
`worker-<slot>/vault`. Use a fresh owner-only destination outside source,
evidence and runtime state. Never put the key in argv, environment or logs.

    python -B -m scripts.prepare_hosted_project --roles PRIVATE_ROLE_INPUTS \
      --key-file PRIVATE_PROJECT_REFERENCE --destination FRESH_PRIVATE_OUTPUT \
      --project-cents APPROVED_PROJECT_CENTS --expires-at APPROVED_UNIX_EXPIRY

Both project parameters are required. The authorization lasts at most 24
hours. Setup performs no provider check, registration, deployment or
invitation. Provision each encrypted `worker-<slot>/trial` into only that role's
read-only secret volume, with the matching distinct vault and bootstrap.
The gateway gets only gateway/project with the project ceiling, validity and
shared authorization ID at its projectFile path. Never mount the source key
or a worker vault into the gateway. Each role requires its normal private
owner and modes. Removing or changing a worker envelope blocks later sends.
The gateway and worker databases bind their first policy. A change or lost
ledger requires separate operator reconciliation. Never replace existing
state or regenerate an authorization to restore capacity.

### Separate synthetic proof

Only synthetic a uses a private managed-probe-v2 JSON lease. Require cohort
synthetic, slot a, workerBinding equal to the SHA-256 of its bootstrap,
provider OpenAI, model gpt-6-luna, effort medium, maxCents 110, maxReviews 1,
maxTurns 2, integer Unix notBefore and expiresAt at most 24 hours apart,
and its own separately authorized projectKey. Legacy grants fail closed.
The six-generated-still proof remains a single review with no audio, private
photos or retries. Never run it or access a real key as part of offline CI.

Legacy admitted/ambiguous state remains held; do not erase state to regain credit.

No source file, shell argument, environment fallback, example credential or
production secret creation is part of this code. Use existing reviewed
secret management to mount credentials securely.

Gateway config must contain exactly `state`, `authority` (exact approved
authority photo-curator-staging.innosage.co:8443, including the port and
without scheme), `port`, `workers` and, exclusively for testers,
`projectFile`. Workers is a map with
exactly slots a/b/c; each row has `host`, `port`, `pin` (lowercase SHA-256
DER certificate digest), `certificate` (path of public leaf PEM),
`bootstrapFile` (gateway's corresponding private bootstrap file).
Locations, pins and bootstrap digests are bound persistently at init and
must not be silently substituted or reused across slots.

Init once with `python -m backend.hosted initialize --config ... --invites ...`.
The private invites file maps slots a/b/c to exactly `digest` (SHA-256
of a 43-character CSPRNG-generated base64url invite) and `expires` (UTC
Unix seconds, max 24h). Approved operator generates/delivers each invite
only to the intended tester separately. The real code never belongs in a
repo or access log. An exact roster is confirmed externally. TestFlight
membership is not proof of server account ownership.

A read-only `python -m backend.hosted inventory --config ...` receipt
contains the actual UTC epoch-second `observedAt`, exact gateway worker
binding digest and the three invitation digests/expiration/claim states.
`hasRecordedRouteToken` indicates historical route issuance even after the
worker has revoked its device; it must never stand in for live authentication.
Preserve original private bytes for every release gate. A re-labeled prior
inventory is not a new observation; verify the deployed gateway identity
separately.

Start with `python -m backend.hosted serve --config ...` only after the
entire network/credential gate is approved. Claim consumes the invite
transactionally **before** making the worker call, and the worker consumes
its one device slot before registering. A timeout/lost response can
permanently consume a slot; no automatic retry/reissue, no fresh DB to
recover. Operator must investigate and obtain a separate recovery decision.
On restart the exact same immutable bindings/worker state are required.

A private operator aggregate is available via
`python -m backend.hosted budget --config ...` with the gateway stopped
(workers continue running). It uses authenticated private worker-only
budget reads. The tester report compares the raw sum against the one explicit
project total. The synthetic proof reports only 110 cents in aggregate.
Neither returns money figures or other workers' details to a hosted tester.
Deletion, restart and revocation preserve metering. A configuration alone
cannot establish actual model access, pricing or a live budget.

## Cohort dispatch safety

Admission to a new review, evidence upload, and all paid or newly introduced
review actions are gated by fresh authenticated state from all three workers.
The gateway serializes admission and refuses new work while a previous provider
turn remains queued or in flight (including after the user cancels/deletes the
job). Each hosted worker also persists an in-flight marker before its queued
dispatch and removes it only after local settlement commits (including retaining
the full reservation for unknown usage). A process crash leaves the marker;
on restart, it creates a persistent metering hold and still reports in-flight
as unresolved, not proof of a currently running provider request. This does
not alter standalone self-host uncertainty behavior. A metering hold or
overspend in any worker closes paid admission for the entire cohort. Missing/malformed worker state, concurrent admission or a busy
worker returns a generic 503. No other tenant's state or identity is returned.
Export/read/cancel/delete/revoke and validated human corrections remain
available; funding and key settings do not reset holds or trigger a review.

The gateway persists a pending record before forwarding a guarded request.
A confirmed worker rejection clears it. An uncertain response leaves
admission blocked across restart. For testers, the gateway keeps a separate
project ledger in routes.sqlite. Each role has a continuity checkpoint and
settled contribution to the shared total, without a personal ceiling.
Each successful guarded request moves the checkpoint in the same worker
transaction as its job and any debit. A positive acknowledgment replaces
the gateway pending record with a reservation until matching, idle worker
state settles it. A restored, missing or inconsistent ledger cannot regain
capacity. A continuity mismatch holds the whole project. New workers start
with empty private state. Restart requires the identity, vault, ledger and
its original policy. Never restore both sides from an old backup as proof
of remaining capacity. Require independent operator reconciliation against
actual provider records after any state loss, including whole-host loss.

With the gateway stopped, the operator can read
`python -m backend.hosted dispatch-status --config ...` for the pending
slot/route/opaque job identifier/time and private fresh availability/state.
Do not blindly retry, remove the record, recreate databases, or reset a
worker's budget. Reconciliation requires a separately authorized operator
decision after checking the exact job and spend ledger, not automatic recovery.

## Verification

`python -B -m unittest backend.test_hosted -v` runs local, synthetic HTTPS
workers and gateway on ephemeral loopback, using separately generated
test identities and injected reviewers. It does not contact a provider.
Tests check one-use concurrent invite/expiry, ambiguous failure, restart,
three same-ID jobs across tenant scopes, unauthorized routes and deletes,
serialized uncertain reservations, cohort concurrency/cancel/overage and lost-response holds, persisted budget/revocation.
Production process/container and TLS proxy policy, real device and paid
provider verification remain separately required.
