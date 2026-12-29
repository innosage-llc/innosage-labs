# Weekend Curator HTTPS service

Run the following commands from `examples/photo-curator-mobile`. Start with
synthetic data on a trusted Mac. The default replay runs without an account,
API key, hosted relay, analytics or paid calls. This demo is for a single
trusted owner on a local machine or isolated private network.

## Start and check on a Mac

Use Python 3.14 with a fresh virtual environment. Dependency installation
requires access to the Python package index. The smoke test starts two
short-lived instances on loopback, checks the certificate pin, pairs, reviews
one generated JPEG, restarts, exports, deletes and revokes. It prints a single
PASS line on success.

```sh
python3.14 -m venv .venv
. .venv/bin/activate
python -m pip install -r backend/requirements.txt
python -m pip check
python -m backend.smoke
python -m backend.server --state .state/demo --host 127.0.0.1 --port 8743 --mode fixture
```

The last command stays in the foreground and shows a **private, one-use QR**
for five minutes. Use a trusted terminal with recording and log sharing off.
For a local harness, replace the last command with the following. Only the
harness should read the QR file. Keep it outside screenshots, reports and
version control.

```sh
python -m backend.server --state .state/demo --host 127.0.0.1 --port 8743 \
  --mode fixture --qr-file .state/demo/pair.json
```

From a second terminal, check the running server using its local trust anchor.
Expect `ok`, `fixture` and `Offline replay`. Keep the identity file on the server.
It also contains the private key.

```sh
curl --noproxy '*' --fail --silent --show-error --cacert .state/demo/identity.pem \
  https://127.0.0.1:8743/health
```

- Stop with **Ctrl-C** or SIGTERM. Reuse the state directory, address, port
  and mode to reconnect paired clients. Only one server can own a directory.
  Restarting provides a new pairing opportunity and invalidates old codes.
  The QR file is mode 0600 and removed on use, expiry or clean shutdown.
  After an abrupt exit the server can replace its own stale code.
- Loopback serves the simulator or local tools. For a physical phone, the
  owner must choose a specific reachable private IPv4 address on an isolated
  LAN and authorize inbound access only there. Use a separate state directory
  for a new address. The service rejects wildcard and public addresses.
  Keep it off public networks, tunnels, proxies and port forwarding.
- Pair only after confirming the displayed origin, mode and provider. The
  phone checks the SHA-256 fingerprint of the DER leaf certificate before
  sending any credentials or evidence. The server requires TLS 1.2 or later
  and exact Host and pairing origin matches. A one-year self-signed identity
  is created locally. Before it expires, export decisions and provision a
  new private state directory and pairing. Treat unexpected pin changes as
  a reason to stop and verify the server in person.
- The QR grants one device a fresh capability. The service stores only
  a digest of the random bearer token, scoped to that server origin and
  mode. A new pairing cannot access previous pairings' jobs, even with
  identical job IDs. Use a private, owner-only directory (0700) on encrypted
  local storage. Exclude state and temporary files from sync and backups.

## Review and recovery

The [phone contract and live permissions](../contracts/README.md) defines the phone API. The service
requests previews and timed frames before any closer evidence, in batches of
up to eight available items. A Live Photo needs both its still and motion
frames. Missing items remain visible in a partial job. After local access
returns, use `available` with the asset alias. Include `durationMs` only for
previously unknown motion duration. Anything shorter than three milliseconds
cannot supply three distinct timestamps.

In **fixture** mode the [script](replay.py) uses the
[matched manifest order](../fixtures/weekend.py) and
[desktop relationships](../fixtures/baseline.json). It asks for detail on
the first portrait, revisits the wave and candlelight with clips, and requests
4.2–6.2 seconds of birthday sound only with consent. The scripted result
keeps the quiet sunset, distinguishes blur from closed eyes, and chooses up
to nine stills or Live Photos plus video picks. Other manifest shapes receive
generic choices. Replay does no content recognition or listening. Its
reassessment supports the example preferences `quiet` and `motion`.
Other instructions can leave the scripted selection unchanged.

For **live** review, use a separate state directory and follow the
[private reviewer guide](REVIEWER.md) for owner authorization, server-side
key injection, SDK isolation, supported hosts, rate calculations and provider
retention. The command below requires the owner to have already arranged a
dedicated server key in the environment. Creating or resuming paid work can
incur charges. No client field can switch provider or select a Codex process,
model, command, URL or file.

```sh
python -m backend.server --state .state/live --host 127.0.0.1 --port 8743 --mode live \
  --job-cents "${JOB_CENTS:?authorized limit}" --total-cents "${TOTAL_CENTS:?authorized limit}"
```

Check the latest job revision after an interruption. A repeated create with
the same body returns the existing job. Reusing the ID with changed input or
replaying a fulfilled upload returns 409. Supply only the requested media.
A missing upload, unanswered request or rejected verdict cannot complete the
batch. Every decision must cite all of its own verified evidence. A timed
highlight needs at least three distinct presentation times from one source
within its range. Both endpoints check the [timed upload rules](../contracts/README.md#media).

| Situation | Recovery and cost |
| --- | --- |
| Phone disconnects | Fetch the job. Continue with its pending requests. Poll while reviewing. |
| Server exits during a paid attempt | On restart inspect the failure and usage before an explicit retry. No automatic replay occurs. |
| Invalid result, timeout or missing provider | Verified batches and choices survive. Measured usage from rejected verdicts counts. If billing is uncertain the message warns that displayed totals can be low. |
| Cancel | Removes temporary media and invalidates outstanding results. Resume reissues the unfinished batch's evidence requests. A potentially billed interruption requires explicit retry. Cancelling a reassessment restores the verified selection for editing, even after exhausting retries. |
| Disable audio | Discards pending and stored audio from the active batch. An in-flight review stops. Previously transferred bytes remain counted. |
| Step exhausted | Review gaps remain visible. Keep editing verified choices. A newly available asset or different reassessment can start a distinct step with the remaining job budget. |
| Unavailable evidence | Cancel to clear temporary media. With a verified batch, choose **Finish with verified picks** to leave the remaining items unreviewed and edit earlier choices. Resume retains the original sample targets. |
| Lock, replace or reassess | A replacement locks both choices. Reassessment requests new evidence for unlocked decisions only. Repeating the same instruction without a change returns 409. |

## Limits and retention

- Up to 16 paired devices, 16 jobs per pairing, 128 ordered assets per job,
  12 concurrent HTTPS connections and one active live reviewer. Each job has
  at most 64 live attempts, three per step and two rounds of follow-up requests
  per batch. Reservations are persisted before dispatch. [Cost reservations](../TRIAL.md#cost-controls) also apply across jobs.
- The server accepts up to 5 MiB of JSON per request, 192 KiB per preview or
  frame and 512 KiB per detail. Oversize samples leave their requests open
  for a smaller encoding. The worst-case batch stays within the SDK budget.
  JPEG markers, dimensions, decode and frame counts are checked. Clip
  and mono PCM windows are at most six seconds. The server can validate
  media shape and scope. Only a trusted phone can ensure a valid small JPEG
  was actually re-encoded or that submitted frames depict the named asset.
- SQLite uses separate durable job records and owner-scoped temporary media
  rows with secure deletion enabled. Stored media across jobs is capped at
  256 MiB. A live turn allows up to 28 MiB of decoded evidence. Each batch's
  stored media is removed on acceptance, cancellation or deletion. It expires
  30 minutes after its first upload. Cleanup runs on access, about every
  ten seconds while serving, and at startup after downtime. After expiry,
  retry explicitly to request fresh evidence.
- The current decisions, referenced request descriptors, counters, locks,
  outstanding work and any unfinished instruction remain in private state.
  Reassessment replaces superseded references. Export returns the current job
  and an `evidenceMap` of cited request IDs to request descriptions, including
  kinds and times. It includes no media payloads or pairing secrets. Treat
  the report and aliases as private.
- Export first if needed. Deleting a job erases its server record and media.
  Revoking a device erases **all its server jobs**. For a lost phone, stop
  the server and use `python -m backend.server --state .state/demo --revoke-all`
  only if erasing **every pairing and job in that directory** is intended.
  Re-pair from a fresh code. The server keeps no HTTP access or media logs.
  Local deletion cannot withdraw data already sent to a provider, cancel an
  in-flight charge, erase backups or guarantee physical disk erasure.
  The [reviewer guide](REVIEWER.md) covers isolated temporary SDK files,
  abnormal termination and provider-side retention separately.

## Linux container smoke

The [Dockerfile](Dockerfile) pins the official
[Python image](https://hub.docker.com/_/python) index for Python 3.13.18 on
Alpine 3.23. The tested platform is **linux/arm64**. Build from the example
root. The Dockerfile-specific ignore list admits only server sources and
requirements. The smoke runs unprivileged with a temporary writable directory,
no external network and no published ports.

```sh
docker build -t weekend-curator:smoke -f backend/Dockerfile .
docker run --rm --network none --read-only --tmpfs /tmp:rw,noexec,nosuid,size=32m \
  --cap-drop ALL weekend-curator:smoke python -m backend.smoke
```

If registry lookup stalls and the exact pinned base is already present,
BuildKit can still query the registry for a digest reference. Give the cached
image a fresh local tag and override only the build's base reference. This
still requires access to the Python package index on a cold dependency build.
Run the same smoke command above after the build.

```sh
base=$(awk -F@ '/^ARG PYTHON_IMAGE=/{print "python@" $2}' backend/Dockerfile)
local_base="weekend-curator:base-$(uuidgen | tr '[:upper:]' '[:lower:]')"
docker tag "$base" "$local_base" &&
  docker build --pull=false --build-arg PYTHON_IMAGE="$local_base" \
    -t weekend-curator:smoke -f backend/Dockerfile .
docker image rm "$local_base"
```

The fixture service and tests do not depend on macOS media frameworks.
PhotoKit and local exports run on the phone. The Mac's live SDK sandbox
does not transfer to Linux. The container smoke demonstrates the offline
HTTPS workflow only.

## Verification record

From a Python 3.14.7 virtual environment on macOS, the first
`python -m pytest -q -p no:cacheprovider --tb=short backend/test_server.py`
failed collection because `backend.server` did not yet exist. Subsequent tests
caught early HTTP resets, omitted measured usage, missing evidence references,
unknown-duration handling, stale QR replacement and unsafe report text.
The following checks use synthetic media and injected reviewers only.

```sh
python -m unittest backend.test_server backend.test_recovery
python -m backend.smoke
```

The local run passed 26 tests and the CLI smoke. The same smoke passed on
linux/arm64 using the cached image procedure after the registry timed out.
Coverage includes killing a disposable process during a simulated paid call
and checking that only explicit retry starts another attempt. No billed
provider or physical device was used in these checks.

### Managed trial admission ledger

A credential-backed hosted trial worker additionally uses the managed trial
policy (`managed_trial=True`, exact 110-cent job and lifetime limits). The
first accepted review creation consumes its slot in the same SQLite
transaction as the review. Repeating that exact create while the review
exists returns its existing snapshot; a different create, or any create after
its deletion, is denied. Cancellation, device revocation, funding changes,
process restart and settlement do not replenish the slot. The lifetime
maximum is two reserved turns, each reserving 54 cents before dispatch;
measured lower usage may return monetary reserve but **not** a turn. Unknown
usage retains the monetary reserve and all existing metering holds apply.

Public `remainingCents` is available credit: it is zero when the two turns
are consumed or the admitted review is gone. The private operator accounting
continues reporting raw settled/reserved USD micros. Read/export, deletion,
audio withdrawal, cancellation and applicable human corrections remain
available despite exhaustion. Device revocation cascades through reports
and temporary evidence, not through spend, holds or trial admission.

Pre-policy databases cannot establish that a review was never admitted, even
with zero recorded spend. They are conservatively exhausted and placed on a
persistent metering hold; existing data remains readable/deletable. A missing
admission row or attempted downgrade fails startup. Do not reset either
ledger or replace state to make an apparently fresh slot; reconciliation
requires explicit operator approval and evidence. The standalone self-host
mode retains its existing multi-review behavior and monetary limits.

`python -B -m unittest backend.test_managed_admission -v` verifies these
admission and lifetime turn rules with synthetic media and an injected local
reviewer only. No provider access is required.
