# Private hosted beta and optional AI funding (M5)

This extends the [review contract](README.md), not a different curation engine.
The beta is invitation-only for three designated internal testers. It is not
a public signup or a production hosting claim. Actual provisioning, credentials,
billing and TestFlight delivery remain independently approved steps.

## Native setup

The primary path is **Continue with InnoSage** on the first screen. Paste the
one-time private code (or copy the exact reviewed HTTPS invite link); explicitly
continue. The staging build must be configured with the reviewed HTTPS origin
`https://photo-curator-staging.innosage.co:8443`. This is a proposed release setting,
not evidence that DNS or hosting is available. Absent or incorrect build input
leaves the hosted option unavailable. The site/account is not user-editable,
requests use system TLS trust and refuse all redirects. No new Apple associated
domain capability is implied; code paste is the initial beta path. A future
universal link needs separate approved entitlement and site association.
The optional **Use my own server** remains the existing private address +
QR/TLS pin flow. No silent migration, login sharing or redirection.

`POST /v3/invite/claim` sends JSON `{"code":"<43-character base64url invite>"}`;
no bearer yet. The server atomically consumes one private expiring invite and
returns exactly the existing paired shape `{"token":"…","mode":"live","provider":"OpenAI"}`;
the token is an opaque 43-character base64url credential. Store it only in the
existing device Keychain. A timeout/ambiguous claim is not automatically
repeated; obtain operator help. TestFlight membership is not a backend account.

## Service and funding

These routes require the exact paired device bearer, over the chosen TLS service.
The existing review/consent/limits APIs are unchanged. In a managed service:

| Method | Path | Body |
|---|---|---|
| GET | /v3/service | none |
| POST | /v3/credentials | {"key":"<user-supplied OpenAI project key>"} |
| DELETE | /v3/credentials | none |
| POST | /v3/funding | {"funding":"trial"} (hosted) or {"funding":"owner"} (self-host) |

All four return exactly `{"funding":"trial|owner|byok|disabled","ready":true|false,"supportsBYOK":true,"provider":"OpenAI"}`.
A legacy self-host service may return its owner-managed status with BYOK false,
or HTTP 404 on GET if older; it continues the old flow. Hosted incompatible
status is a hold. Disabled is never ready. Ready means an explicitly chosen
credential is available locally; it is not a live provider access or billing
check. Saving the key does not contact OpenAI. The server will validate actual
access only on an explicitly consented review. After secure entry, the phone
clears the key input; no stored phone copy, URL or echoed secret. Credential
storage is encrypted in the chosen backend with a separately supplied
owner-controlled key, never a common tenant vault or source file.

Funding/key replacement requires no retained reviews: share locally first and
delete deliberately. Removing a BYOK key disables new AI requests immediately
and never silently enables company/owner funding. Requests already sent to a
provider cannot be recalled. Previously saved results can still be read,
human-reviewed, shared locally, deleted or cancelled; do not imply a disabled
credential can resume paid work. Explicitly choose available default funding
only after the review boundary permits it. The same durable spending guard
applies when funding changes; revoke/deletion/restoration do not restore credit.

## First user value

Choose a small recent date range or the weekend; use selected Photos permission.
Preview selected count, missing items, exact destination/provider/funding and
review/lifetime limit before choosing **Allow & start**. Default audio off.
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
