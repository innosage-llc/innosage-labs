# Weekend wire format and live review permissions

See [the shared decode fixtures](v1.json). Tokens, digests and bytes in this file are inert examples. The only network interface is JSON over HTTPS. Origin is exactly `https://host:port`, no paths, user info, query or fragment. Check a trusted local QR, expiry (Unix seconds), host and lowercase hex SHA256 of leaf DER on every connection, refuse redirects. No authorization in URLs. All IDs are opaque ASCII identifiers scoped by owner and job, never file names, paths or Photos identifiers. Clients generate UUIDs for jobs and stable per-job short asset aliases such as a001. Store the private alias map only on the device. JSON is UTF-8. Reject unknown fields.

| Request | Body | Result |
| --- | --- | --- |
| GET /health | none | status, mode and provider |
| POST /v1/pair | pair | paired, verify exact mode and provider from QR |
| GET /v2/budget | none | authorized live connection only. Integer jobCents, totalCents, remainingCents and holdCents at pairing. Amounts are USD cents, rounded down for remaining credit. |
| DELETE /v1/device | none | revoked, including phone credentials |
| POST /v1/jobs for replay or /v2/jobs for live | create | job, idempotent for identical body |
| GET /v1/jobs/{id} | none | job, poll for latest revision |
| POST /v1/jobs/{id}/evidence for replay or /v2/jobs/{id}/evidence for live | upload | job |
| POST /v1/jobs/{id}/action or /v2/jobs/{id}/action | action | job, see live permissions below |
| GET /v1/jobs/{id}/export | none | job plus evidenceMap, keyed by cited request ID with the observed times and no media bytes |
| DELETE /v1/jobs/{id} | none | deleted |

Use canonical private IPv4 on a physical phone. Simulator also permits loopback.
The Mac issues a single-use code with a five-minute lifetime and enforces
expiry by its own clock. The phone allows 90 seconds of clock difference
when filtering the scan. This tolerance never extends the Mac deadline.

## Live permissions

The phone checks `GET /v2/budget` before saving a live pairing and again
before new work. A successful `GET /v1/budget` only reports limits to
legacy clients. The phone never falls back to v1 for live work. Update
both devices before live use. Backgrounding and relaunch clear per-review
permission. Changing any limit requires a new opt-in. Pairing, foregrounding
and dismissing the permission prompt never start a job.

After opt-in the phone uses v2 for live creation, evidence, enabling sound,
resume, retry, reassess, compare and available. Each of these requests
requires exactly one `X-Curator-Consent` header equal to
`openai-luna-medium-1/<jobCents>/<totalCents>/<holdCents>` for the current
policy. This identifies the disclosure and limits understood by a paired
client. The phone enforces the human decision. The server checks protocol
compatibility and the limits independently, even on previously saved jobs.
The remaining balance varies and is checked against the hold in the ledger.
Read, export, cancel, audio withdrawal, manual edits, finish, delete and
revoke remain available on v1 during a partial upgrade.

All job, budget and device routes require an Authorization Bearer token. Success is 2xx. Failure uses a short error code (400 invalid, 401 unpaired, 403 current consent required, 404 outside scope, 409 stale, 410 expired, 413 too large, 422 invalid media, 429 limit, 5xx unavailable). On ambiguous failures fetch current state before retrying. A phone must explicitly authorize the named origin, provider and optional audio before creating a job. Modes are fixture (Offline replay) or live (OpenAI).

## Media

Assets are ordered by creation instant, 1–128 per job. Use nondecreasing day offsets from the selected start (0–30), minute of day 0–1439, kind photo, live or video, durationMs zero for stills, positive for available motion. Preserve array order during a repeated local hour. A Live Photo is one logical asset. Set available false for a missing source. Unavailable motion can use durationMs zero when its length is unknown. Include the measured positive durationMs in the available action only when recovering that case.

No GPS, album, personal identifier, filename, absolute capture date or embedded metadata. Send only pending requests, with base64 array data in timestamp order. All times are integer milliseconds from the local asset start, with half-open ranges. Reject overflows and unknown kinds on both sides.

| Request kind | Evidence |
| --- | --- |
| preview | One upright re-encoded JPEG, longest side ≤512, no metadata |
| frames | 3–9 ordered timesMs within duration, one such JPEG per time |
| detail | One higher resolution JPEG ≤1280, optional normalized crop [x,y,width,height], at most one time for motion |
| clip | Short segment represented by 3–9 timed JPEGs ≤512 within startMs and endMs, ≤6000 ms |
| audio | Only after opt-in, one mono 16000 Hz signed PCM16 little-endian chunk for startMs to endMs, ≤6000 ms |

Each request has id, asset, kind, timesMs (empty for still or audio), startMs and endMs (zero unless a range). Maximum 192 KiB per preview or frame, 512 KiB per detail, 5 MiB per HTTP request. A 413 leaves the pending request open for smaller media. Refuse originals. Counters refer to accepted decoded payload bytes. Missing evidence stays visible. No automatic network fetch from Photos.

Include `timesMs` on uploads of timed JPEGs only. The array must contain
the actual decoded presentation times in whole milliseconds, one per
requested frame. Each time must be strictly increasing, inside the authorized
range and at most 250 ms earlier than the corresponding target. Reject
repeated or out-of-range frames on the phone. The server checks the same
constraints and records only observed times in review evidence and export.
A highlight needs three observations from one source inside its range.
Only the active plan retains original targets for resampling on resume or
expiry. Never seek again from a rounded measurement.

## State and actions

All job response fields in v1.json are required. Status is waiting (requests), reviewing, complete, partial (gaps), cancelled or failed. Decisions are one per verified asset including non-picks. Evidence contains actual accepted request IDs for that asset. Use the v2.1 six quality tags. Video startMs/endMs specify a highlight, both zero for a whole take. Picks include at most nine photo/live assets plus video highlights. Show uncovered assets, authorized audio and any errors. No inference that a fixture was reviewed by AI.

Post an object with action and only the indicated additional fields. Actions are cancel, resume, retry (revision), lock (asset), unlock (asset), replace (asset plus other, the replacement), reassess (instruction, 1–500 characters), audio (enabled boolean) and available (asset, signal newly accessible). Refresh before applying a subsequent action. Retry must supply the integer revision from the failure the user approved. A stale approval returns 409, even after another failure.

After cancellation with at least one verified decision the owner may post
`{"action":"finish","revision":7}`, using the current cancelled revision.
This retires the pending batch, keeps the review partial, and allows
editing and exporting verified picks without another provider request.
The same cancelled batch can instead be resumed or retried if allowed.

Send `X-Curator-Settings: 1` to request reviewer settings on job responses,
including evidence acknowledgments and exports. Without this header the
original strict v1 response shape is preserved. An older server can omit
the extension even when requested. With this extension, live snapshots
and exports include `model` and `effort` together from the
first reserved attempt when all attempts share one recorded configuration.
They describe the requested settings. Fixture runs, unstarted reviews,
mixed configurations and historical jobs without that record omit both.

Every snapshot carries action permissions. `retryAllowed` permits a
revision-bound retry after a failure or ambiguous cancellation.
`resumeAllowed` permits an ordinary cancelled transfer to resume.
`newWorkAllowed` permits a distinct reassessment or newly available asset
within the job budget on complete or partial reviews. Step exhaustion
preserves editable decisions and retires that step. When a sound withdrawal
is pending, the phone blocks further transfers and review starts until a
server snapshot confirms the change.

Preserve manual choices and accepted coverage through restart. Reassess and retry are explicit, potentially billed operations. Users can export decisions independently from sharing local media. Deleting a job removes server decisions and temporary evidence. Cancellation clears temporary evidence and stops new work. Cancelling a reassessment leaves existing verified decisions editable. Server expiry and retention limits are described in the setup guide.

## Comparing fine detail

A live phone can post `{"action":"compare","assets":["a001","a002"],"instruction":"Which expression is sharper?","revision":7}`.
Supply 2–8 distinct, unlocked, reviewed stills from this job and 1–500
characters. The current revision, one available photo slot in the selected
set or outside the existing picks, and two remaining attempts are required.
The selection bounds the batch. It never authorizes unrequested detail.
The server uses the same ordinary preference input as reassessment.

The phone sends the subset's previews first. A valid reviewer plan identifies
two competing regions and issues one scoped detail per finalist. The app
displays pending assets, crop or time and transfer cap, then checks the
exact revision and requests again on approval. Reopening, refreshing and
resuming do not approve details. Declining sends cancel. The phone can
continue an interrupted upload after the owner approves the remaining
requests. The service retires a failed comparison as partial, preserves
the previous decisions, locks and evidence map and discards temporary images.
A fresh user action is required to try again.

A user may also post `keep` or `exclude` with one unlocked `asset` and
the current `revision`. These actions lock the resulting choice. Exclusion
clears a video pick's selected range. Neither action sends evidence, removes
a local file or changes the nine-photo limit. Use replace at capacity.
