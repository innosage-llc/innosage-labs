# Operating an invited Road Atlas

## Deployment boundary

Keep a separate service per cohort. This implementation uses one SQLite-backed Durable Object named `shared-v1` per Worker namespace. Reads and writes share the same database and all domain actions run in synchronous transactions. Browsers refresh roughly every 20 seconds while signed in and visible, outside dialogs. The refresh control fetches immediately. A stale revision gets a conflict. Reopen the current version and reapply the change.

For a disposable local trial, run `npm start` from this directory. Node binds only to loopback. The default port is 8788. The database and first enrollment code live under ignored `.local/`. Do not expose this HTTP listener to other devices or serve the source directory as a static site.

### Hosting a new isolated pilot

1. Run `npm ci`, `npm test` and `npm run check:browser`. Package the application with `node src/bundle.js`. It writes five ES modules to `.local/build/`. Review [the file allowlist](src/files.js).
2. Generate a **new** high-entropy one-time code for that pilot on the operator's machine. The following command creates a mode-0600 file and prints only its SHA-256 digest. Exclusive creation protects an existing file. Keep the code offline.
   ```sh
   node --input-type=module <<'JS'
   import { randomBytes, createHash } from 'node:crypto'
   import { writeFileSync } from 'node:fs'
   const code = randomBytes(32).toString('hex')
   writeFileSync('.local/enrollment.txt', code + '\n', { mode: 0o600, flag: 'wx' })
   console.log(createHash('sha256').update(code).digest('hex'))
   JS
   ```
3. In the intended Cloudflare account, use a **new** Worker name and a dedicated namespace. Use [Worker multipart upload](https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/) to upload only `worker.js`, `http.js`, `atlas.js`, `scene.js` and `assets.js` as `application/javascript+module`. Pass a metadata part like the following, substituting the digest. Never upload the enrollment code. Provisioning uses the operator's own authenticated tooling. This repository contains no deployment credentials or automatic release workflow.
   ```json
   {
     "main_module": "worker.js",
     "compatibility_date": "2026-01-01",
     "compatibility_flags": ["nodejs_compat"],
     "migrations": {"new_tag":"v1","new_sqlite_classes":["Pilot"]},
     "bindings": [
       {"name":"PILOT","type":"durable_object_namespace","class_name":"Pilot"},
       {"name":"FIRST_REVIEWER_HASH","type":"plain_text","text":"REPLACE_WITH_LOWERCASE_SHA256_HEX"}
     ],
     "observability": {"enabled":false}
   }
   ```
4. Use only the new Worker's HTTPS hostname. Keep preview versions disabled. The application shell and fictional atlas are public. Anonymous calls to `GET /api/state` should have a null member and four empty arrays. Use **Join pilot** once with the protected code. Store the reviewer's access key offline, test sign-out and sign-in, then discard the setup code. The hash is ignored after first enrollment. For later updates keep the same class, binding and namespace and omit the initial migration.
5. Check the Worker version, HTTPS, the anonymous response, owner-only private save and delete, and reviewer access after every release. Confirm example visits never appear in real counts. Check provider usage and limits for the selected account. Stop inviting people if full snapshots or review load become impractical. Changing a Worker version does not revert stored data.

See [SQLite-backed Durable Object storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) for transaction and recovery semantics and [Worker pricing](https://developers.cloudflare.com/workers/platform/pricing/) for operating costs.

## Access and moderation

- Under **Review**, create a code for one contributor or a trusted second reviewer. **Copy invitation** copies the address and the code. Send it privately yourself. The eight-character reference matches **Manage access**. Revoke unused codes there. Codes and sessions expire in seven days. The bootstrap code is the exception and is valid until first use.
- The service stores hashes of random keys, sessions and invitations. The access key is a persistent bearer credential. Confirm you saved it before closing the key screen. Replace a known key from the account menu to invalidate the old one and all other sessions. There is no email reset. If a key is lost, suspend that account, remove disputed reports and issue a replacement account only after out-of-band verification. Alias and history will not transfer. Protect the first reviewer key separately.
- Reviewers can suspend contributors. Only the first reviewer can suspend or reinstate another reviewer. Suspending revokes their sessions and unused invitations. Audit submissions and remove inappropriate records separately. Reinstating enables the same account key, so avoid reinstating a compromised key. Anyone with reviewer rights can invite reviewers. Grant that role sparingly.
- The server checks role, ownership, allowed fields, placement precision, explicit consent and current version. Requests use same-origin JSON, an 8 KiB body cap, secure HttpOnly cookies on HTTPS and best-effort minute windows per network address. Counters reset when the service instance restarts and may affect shared networks. They are insufficient as an open-enrollment abuse control.

## Neighbor drives

The API exposes approved unlocated reports in `neighbors` and reviewer-only pending reports in `neighborQueue`. Empty arrays may be absent. Keep both separate from `live` and `queue` in clients, metrics and exports. Independent review and the same report license apply. Scene bytes require their own grant. A GPS save retires all active simulated reports on its drive and revokes their grids in the same transaction. The browser can flag common telemetry formats locally. The server only sees the chosen location source and saved coarse placement. It cannot authenticate a track or tell whether an owner withheld one.

## Optional 3D review

The app stores at most one 4,096-byte occupancy grid per approved visit as canonical Base64 in the same protected SQLite database. The existing 8 KiB request cap applies. `pilot-view-v1` allows pilot storage, independent review and member viewing after approval. It is separate from the report license. Only the owner and reviewers can retrieve pending bytes. Ordinary snapshots and report exports never include grid bytes.

Check the place, depicted structures, potential sensitive details and relevance. Reject when in doubt. Format validation and a short text-marker check cannot guarantee privacy or prove provenance. An owner or reviewer can remove the grid without removing the visit. Replacing the published revision drops the old grid. A reviewer cannot decide their own submission. Re-submission generates a fresh offer ID. A link with an old ID cannot read or approve a new grid.

Before rollout, exercise the isolated Worker tests and record the active version and namespace. Upgrade in place. To roll back, keep the same namespace and restore the last compatible code version. Once any scenes exist, keep the scene-aware deletion logic in a rollback build. Older code may leave stale rows or hide removal controls. Never change a cohort's access or publish a scene during a smoke check.

## Retention and incident response

Private means limited to the account in the application. The service operator and hosting provider can process stored data. There is no end-to-end encryption. Do not log request bodies, keys, cookies, raw tracks or video. Announce a retention period and a private takedown contact before accepting real participants. Records do not expire automatically. Keep pilot records out of source control, screenshots, issues and support threads.

Removal hides a published record and cancels any pending replacement. An owner's withdrawal deletes the visit's complete revision history from the active database. It immediately changes fresh state and exports. Existing screens may show the last snapshot until refreshed. Downloads, previous licenses and retained backups cannot be recalled. A drive with no remaining visits can be deleted by its owner. Account aliases and disabled accounts persist. Operator-assisted deletion, a recovery procedure for inaccessible accounts and a retention schedule are required before broader launch.

For local backups stop the process, copy the entire protected database directory including any WAL files to encrypted storage and restrict access. Test restores in isolation. For hosted recovery use the provider's SQLite recovery procedures. Keep an access-controlled list of deletion requests for the backup retention window. Before restoring service, reapply withdrawals, revoked sessions and suspensions from after the recovery point. Never restore a backup directly into a public view. If data is exposed, restrict the pilot, remove affected submissions, notify the operator privately and review access before reopening.
