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
Unconfigured builds retain **Use my own server** with QR and pinned TLS.
The reviewed hosted build opens directly to the invitation path. No silent migration, login sharing or redirection.

`POST /v3/invite/claim` sends JSON `{"code":"<43-character base64url invite>"}`;
no bearer yet. The server atomically consumes one private expiring invite and
returns exactly the existing paired shape `{"token":"…","mode":"live","provider":"OpenAI"}`;
the token is an opaque 43-character base64url credential. Store it only in the
existing device Keychain. A timeout/ambiguous claim is not automatically
repeated; obtain operator help. TestFlight membership is not a backend account.

## Service and funding

These routes require the exact paired device bearer over TLS.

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
