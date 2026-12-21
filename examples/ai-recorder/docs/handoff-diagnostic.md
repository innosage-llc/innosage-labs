# Read-only diagnostics for an unconfirmed Pro handoff

An internal Staging Pro recording whose existing status check reports an unconfirmed handoff can show **View handoff diagnostic**. This is the same action on iOS, Android and Web wherever that existing workflow is available. It does not change availability, and is not offered for a different service, a new transcription, Free, public builds or a completed operation.

The card shows the original local observation time, environment and status plus one support reference. The reference is not a sign-in method or proof of acceptance. The action only shows information prepared in memory from the ordinary, already authenticated status observation. It does not read the recording, open protected storage, make a request, persist anything, copy to the clipboard, retry or run cleanup. A later ordinary observation can update the time for the same open panel. Changing the operation, service or session clears the previous panel. Closing the app cannot leave a diagnostic copy behind.

This can only show an observation already made by a build that supports the feature; it cannot reconstruct an old screen or an unavailable receipt. Do not press Check status, Retry or reopen a historical recording just to generate a reference when investigation requires preservation; those existing actions have different semantics.

## Private candidate comparison

Only use this with **one exact, already authorized** candidate in a protected operator environment. The verifier deliberately cannot search logs, storage, a service, or a database. It returns a yes/no match and always reports that the comparison does not prove acceptance. Do not paste a reference, recording, credentials or either file into a public issue or a shared alert.

From this example directory, use the existing approved process to place the candidate session reference in an owner-only JSON file with the single key `session_id`, and the selected device's displayed support reference in a *separate* owner-only JSON file with the single key `reference`. Pass only their local file paths:

```sh
python3 -B scripts/match-handoff-diagnostic.py \
  --candidate-file "$PRIVATE_CANDIDATE" --reference-file "$PRIVATE_REFERENCE"
```

- Exit 0 matches the selected recording's Router session to this candidate. It does not establish dispatch, acceptance, a committed mapping, completion or release readiness.
- Exit 1 does not match. Do not broaden the query to find another likely record.
- Exit 2 means the input is unavailable, unprotected or invalid, not that the engine rejected it.

The reference is `RH1-` plus a versioned SHA-256 digest of the Router-assigned opaque random session ID. The candidate proof remains separate from an independent retained Edge acceptance receipt and Router commit readback, which must match the same operation. A reference cannot create a missing receipt.

## Local verification on a synthetic failure

Use Node 24, dependencies from the lockfile, an installed Chrome browser, Python 3 and FFmpeg. From this example directory:

```sh
npm ci --offline
npm run typecheck
npm test
python3 -B -m unittest discover -s scripts -p test_match_handoff_diagnostic.py
export CI=1 EXPO_OFFLINE=1 EXPO_NO_DOTENV=1 EXPO_NO_TELEMETRY=1
WORK="$(mktemp -d)"
node node_modules/expo/bin/cli export --platform web --platform ios --platform android --output-dir "$WORK/export"
ffmpeg -nostdin -loglevel error -f lavfi -i sine=frequency=680:sample_rate=44100 -t 0.5 -c:a aac "$WORK/synthetic.m4a"
node scripts/verify-handoff-diagnostic.mjs "$WORK/export" "$WORK/synthetic.m4a" "$WORK/evidence"
```

The Chrome exercise intercepts all non-loopback traffic and simulates both service replies; it never sends to a real service. It verifies opening and hiding are inert, a later ordinary status result updates the time, a different screen removes the reference, and the view stays within 390px. Review the synthetic screenshots and `verification.json` in the evidence directory. Native JavaScript exports verify shared bundle resolution, not an installed device journey. No real upload or simulator/phone installation is needed for this check.
