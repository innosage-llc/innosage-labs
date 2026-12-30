# Internal Photo Curator access

The [review contract](README.md) still applies. The internal app opens on
photo selection, uses only its reviewed HTTPS origin and refuses redirects.
Self-hosted builds retain their separate pairing and funding path.

## Silent installation verification

[Apple’s validation steps](https://developer.apple.com/documentation/devicecheck/validating-apps-that-connect-to-your-server)
and [WWDC26](https://developer.apple.com/videos/play/wwdc2026/201/) describe
the signed launch category and bundle version extensions in iOS 27. Require
a supported device, production App Attest, the approved App ID prefix and
bundle, TestFlight category 2 and the exact approved CFBundleVersion on both
attestation and assertion. Hold older devices, missing fields, conflicting
values and any unrecognized representation. Confirm the exact field spelling
and types on a real device before paid operation. Apple’s SDK supplies opaque
objects. A client-reported OS version or receipt string cannot authorize access.
The service verifies the pinned [Apple App Attestation root](https://www.apple.com/certificateauthority/private)
chain, validity, nonce, RP ID, production AAGUID, credential and public key,
then each signature and increasing counter. The opaque fraud receipt is
neither an authorization signal nor sent for risk scoring.

App Attest verifies the installation. A person's group membership remains unknown. Separately
verify an Internal Only build and the [approved manual group](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers/).
Keep service and spend closed if the origin, build or audience cannot be bounded.

1. Persist the public key ID and a local UUID in protected, backup-excluded
   application support before sending anything. App Attest holds the private key.
   Encode the 32-byte ID as unpadded base64url. POST `/v3/device/challenge`
   with `key` to obtain a random 90-second, single-use `challenge` and a
   `registered` boolean. Discard outstanding challenges on gateway restart.
2. If unknown, POST `/v3/device/register` with `key`, `challenge` and
   `attestation` (standard base64). The client data hash is SHA-256 over
   ASCII lines `photo-curator-v1`, `register`, key, challenge with LF
   separators and no final LF. Success returns only `registered: true`.
   If the reply is lost, check registration with the saved key before any retry.
   If Apple cannot attest that key again and registration is absent, access
   stays closed. Investigate under a separate recovery approval. Never
   silently rotate keys or free a consumed slot.
3. Obtain a new challenge per service, budget, review, export, delete or
   revoke request. Send the key ID as a Bearer alias, `X-Curator-Settings: 1`,
   `X-Curator-Challenge`, `X-Curator-Body` (lowercase hex SHA-256 of exact
   request bytes, empty for reads and deletes) and `X-Curator-Assertion`
   (standard base64). The client hash uses the same line format with
   `photo-curator-v1`, `request`, key, challenge, method, path, body digest,
   and the exact consent header or empty final field. The alias alone grants
   nothing. Verify before accepting media and check bytes before forwarding.
4. Persist the counter before worker I/O. A private credential derived per
   installation on the gateway stays between isolated roles. Activation is
   idempotent only for that device. Deletion, revocation, restart, expiry
   and failed registration cannot reallocate a consumed worker or reset spend.
   Only the separately isolated synthetic profile can claim an invitation.

## Service and funding

Use the signed requests above for the internal app and a paired bearer for self-hosting.

| Endpoint | InnoSage hosted internal beta | Explicitly selected self-host |
|---|---|---|
| GET /v3/service | trial or disabled; supportsBYOK=false; OpenAI | owner, byok or disabled; legacy response supported |
| POST /v3/credentials | unavailable (404 before reading the submitted body) | save personal project key when enabled |
| DELETE /v3/credentials | unavailable; delete review/revoke device instead | disable funding and erase key |
| POST /v3/funding | unavailable; the phone cannot grant or renew credits | select owner funding explicitly at a new review boundary |

Hosted personal keys are not accepted, stored or dispatched. A legacy hosted BYOK
record becomes disabled with no key and **never** switches the payer. Devices
reject hosted statuses advertising personal keys. A future hosted “use your
own account” option requires a separately reviewed provider-supported authorization
mechanism; do not route personal raw keys through this beta. Self-host BYOK remains
optional, encrypted on the selected private server, never implicitly checked,
returned or used for another account. Removing a self-host key does not activate
owner funding. Already-submitted requests cannot be recalled.

The managed wire value `trial` denotes InnoSage as payer. The tester's
`GET /v2/budget` returns exactly `{"policy":"openai-luna-medium-sponsored-1","available":true}`
or the same policy with availability false. Use the policy verbatim for
`X-Curator-Consent` on a separately approved review. Reject legacy limits,
missing or additional fields and other policies. Readiness is a local check.
The private gateway meters one explicit project across independent workers,
without per-tester limits. The separately authorized synthetic probe retains
its original $1.10 one-review contract and cannot enter this phone flow.

Saved results remain available for read/override/export/delete when funding is held.
Expired, disabled or unknown funding never starts a paid request.

## First user value

Choose a small recent date range or the weekend; use selected Photos permission.
Select individual items locally and preview the count, destination, provider
and data handling before choosing **Allow & start**. Default audio off.
The existing transfer contract allows only aliased manifests with day/minute,
duration and kind, resized views, observed timed frames and requested detail.
It excludes filenames, EXIF/GPS, full originals and automatic audio. A separately
authorized short audio sample reaches the selected backend; only measured
levels, not its playable audio, go to the model. Physical photo picks/edits
stay human-controlled; sharing uses the local selected original, never a hosted
download. Evidence is temporary on the backend (up to 30 minutes, startup
and periodic sweep); decisions remain for deliberate recovery or deletion.
OpenAI processes the submitted evidence. The current API sends store=false,
but this is not Zero Data Retention; default provider abuse monitoring can
retain content up to 30 days. BYOK uses the user's selected project's terms.
See [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data).
Do not promise absence of provider or legal retention beyond verified terms.

No new AI call follows restore, foreground, key save, changed funding/limits,
or recoverable lost reply without renewed authorization. Keep transport,
measured model quality, physical-device behavior, and accepted TestFlight
delivery results distinct.
