# TestFlight delivery (no USB connection required)

The owner's revised goal is to install and test on their own iPhone through TestFlight. This is the delivery target; a USB-attached phone is not required. It does **not** mean an App Store production release.

[Expo's official iOS submission guide](https://docs.expo.dev/submit/ios/) documents cloud iOS build and submission without local Xcode. [TestFlight](https://docs.expo.dev/submit/testflight/) handles installation after Apple processing. A paid Apple Developer Program team with App Store Connect access is required; ordinary Apple ID ownership or a free Personal Team alone is insufficient.

## Prepared in this repository

- `eas.json` has a `testflight` store-distribution Release build for a real device, not a simulator or development client. Build numbers use EAS remote versioning/autoincrement to avoid reusing an already-uploaded number once the intended project is linked.
- Submission is a separate explicit command. There is no automatic build/submit workflow, public invitation link or external testing group.
- `.easignore` excludes native generated directories, local dependencies/output, logs, environment files, signing material and the example server. Never add provider keys to `EXPO_PUBLIC_*`, source, assets or a build profile.
- The app's bundle ID is `co.innosage.labs.airecorder`. Its ownership and App Store Connect record must be verified against the intended team before any cloud build/upload.

## Required account setup, checked before execution

1. Authenticate the intended existing Expo account and verify its project/organization and available build quota. The repository currently has no linked EAS project. Creating/linking a project must use the intended account; do not guess an organization or create a paid plan.
2. Authenticate the intended App Store Connect account, verify the paid team and app record matching the bundle ID, and confirm distribution/upload permission. Choose an existing app when appropriate. A new paid membership, new legal agreement, signing/upload credential creation or expanded service access requires the applicable owner action/authorization.
3. Identify the already authorized distribution certificate/profile and upload credential route. EAS may offer to generate/manage credentials or an App Store Connect API key; do not approve that silently. Do not paste Apple passwords, app-specific passwords, private keys or tokens into chat or commit them. Use the supported secure authentication flow/approved storage.
4. Determine whether the owner's Apple account is already an internal tester of this app. If not, external TestFlight testing can require Beta App Review. Do not grant the owner an unnecessary App Store Connect administration role just to avoid review. Do not create public testing links or invite other people.
5. Resolve any Apple agreement, export-compliance, beta review or metadata question using verified facts and required owner approval. The reviewed iOS store profile declares exempt encryption. Reassess it when the shipping app or a linked SDK changes its encryption use.

## Store archive and symbol verification

The `testflight` EAS profile sets the iPhone App Store mode and the approved Production Free endpoint. For a local build, export the same inputs in the environment used for **both** Expo prebuild and Xcode Archive, then regenerate the iOS project. This applies the release configuration and bundles the intended JavaScript.

```sh
export EXPO_PUBLIC_RECORDER_IOS_APP_STORE=1
export EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL="$(node -p "require('./recorder-free-targets.json').production")"
npm run ios:prebuild
(cd ios && pod install)
```

Recorder and Expo use Apple networking, Keychain, CommonCrypto and CryptoKit. The JavaScript SHA-256 implementation is used for hashing. The store profile writes the boolean `ITSAppUsesNonExemptEncryption=false` into the app plist. Review both the shipped JavaScript and linked native SDKs when encryption use changes. [Apple export compliance guidance](https://developer.apple.com/documentation/bundleresources/information-property-list/itsappusesnonexemptencryption)

For a Release device archive, the generated app target includes the React, ReactNativeDependencies and Hermes dSYMs from their upstream Maven Central release. The first archive needs network access. Subsequent archives can reuse the checksummed files in the user's Caches directory. When upgrading React Native or Hermes, update the release coordinates and SHA-256 digests in `scripts/ios-archive-symbols.sh` and verify device UUIDs. Keep symbol upload enabled in Xcode.

Before distributing an Xcode archive, run `python3 scripts/verify-ios-archive.py "/path/to/Recorder.xcarchive"`. It checks the signed app's actual plist, code signature and matching dSYM for the app and each embedded framework. Keep the archive for crash symbolication. For an already-uploaded build with a missing declaration, record the confirmed answer on that specific build in App Store Connect.

## Internal reader verification

For an internal-only TestFlight build with the full transcript toolbar and **Match speakers**, prepare the pinned model and frameworks using `scripts/prepare-ios-voice.sh` and the [voice profile build instructions](docs/voice-profile/v1.md). Set these inputs for prebuild, pod install and archive:

```sh
export RECORDER_IOS_INTERNAL_TESTFLIGHT=1
export EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES=1
export RECORDER_IOS_VOICE_ENVIRONMENT=production
export EXPO_PUBLIC_RECORDER_GATEWAY_URL="$(node -p "require('./recorder-free-targets.json').staging")"
export EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL="$(node -p "require('./recorder-free-targets.json').production")"
```

In Settings, select the environment and verify its existing InnoSage Pro key. Register a participant under **Voice profiles** with consent. Open a saved Pro transcript from that same account with **Identify speakers** enabled and verified audio ranges. **Match speakers** appears above the text. Summaries use the tester’s configured summary key.

Check that the signed app has the boolean `RecorderInternalTestFlight=true` and run `scripts/verify-ios-archive.py`. It verifies the expected model in the signed app alongside the export declaration and symbols. Distribute with Xcode’s **TestFlight Internal Only** option (export plist `testFlightInternalTestingOnly=true`, `uploadSymbols=true`) to the existing internal group. The regular `testflight` store profile continues to use Production Free.

## Internal iPhone Staging Pro checks

1. Run the platform, transcript and type checks below. Require a signed internal archive with the reviewed build number, revision, internal flag and verified recovery markers. A JavaScript export alone cannot verify a signed archive or a device installation.
2. Use disposable recordings and a local controlled responder to test interrupted reservations, interrupted uploads and missing replies on both sides of acceptance. Force-quit, relaunch and reopen each item. Expect no request until **Check status**. Each check must issue only a status GET for the saved operation. A missing session, expired permission, conflicting response or protected job must keep the recording and forbid another upload. Confirm that an explicit pre-upload refusal is distinct from a lost reply.
3. Check that **Audio received** can precede **Accepted for transcription** and **Transcribing**. Verify that **Save transcript** rechecks a ready job, stores the correct result durably and requests cleanup only for that operation. Reopen offline to verify the saved result. Test an interrupted cleanup without starting a new transcription.
4. Require separate service clearance and a successful authorized end-to-end check before any live exercise. Verify the exact build installed on the test phone. Use only a new, disposable ordinary Pro clip, with speaker identification off. Require one reservation, one verified upload, one accepted job, a matching saved result, confirmed cleanup, and zero duplicate work. Stop on an unexpected state. Retain only sanitized evidence. Never use a previous uncertain recording for the check.

### Optional private Staging verification

Keep both private routing inputs absent from regular builds. A separately authorized internal iPhone build may pin `RECORDER_IOS_PRIVATE_PRO_ORIGIN` and `RECORDER_IOS_PRIVATE_PRO_EPOCH` together at native build time. Compare the signed archive against the independent reviewed values with the archive verifier. Never log private hostnames. Reject an unexpected origin, mismatched generation, unavailable private network, invalid certificate or unsupported account. Confirm the existing app identifier, signing team, Keychain access, Library entries, settings and earlier pending requests survive an in-place upgrade from 89. No reinstall or reset.

Test the private path with a newly captured audio recording under 16 MiB, speaker identification off, using explicit consent. The original connection remains bound to earlier operations. Require zero send, cancellation, cleanup or permission renewal for those operations. Check that a request in cleanup cannot display **Save transcript**, including across a relaunch. A failed service retirement must preserve the local result.

## Commands after account/project/signing prerequisites are authorized

Run from `examples/ai-recorder`, using the official `eas-cli` npm package:

1. `npm run typecheck`, `npm run test:platform` and (Node 24) `npm run test:transcript`.
2. `npx eas-cli whoami` to verify the selected Expo account. If unauthenticated, use the supported sign-in flow; do not guess credentials.
3. Link/configure only the verified intended project, then inspect `npx eas-cli config --platform ios --profile testflight` and ensure secrets are absent from public app configuration. Before any upload, run `npx eas-cli build:inspect --platform ios --profile testflight --stage archive --output /tmp/ai-recorder-testflight-archive` into a fresh local output directory, then inspect the actual archive contents. This application is nested in a larger repository; `.easignore` patterns alone do not prove the archive scope. Reject unrelated private files, logs, environments, credentials, databases and recordings. Do not upload until the exact archive is verified.
4. `npm run ios:testflight:build`. Inspect any credential, account, cost or legal prompt before acting. Use the existing authorized free quota only when confirmed; no upgrade/extra paid build is preapproved.
5. Record the exact candidate Git SHA, EAS build ID, app version/build number and successful signed IPA result. A cloud build can expose native compilation issues that JavaScript exports cannot catch.
6. `npm run ios:testflight:submit`, selecting that exact verified build and the verified App Store Connect app. Do not submit a different/latest build accidentally. The separate submission profile intentionally leaves the private app ID/account binding to authenticated setup rather than committing a guessed value. Noninteractive submission requires the verified `ascAppId` and an already authorized upload credential.
7. Wait for App Store Connect processing; resolve any reported compliance/review blocker rather than claiming success from upload alone. Enable the build only for the owner using the correct authorized tester route. An internal tester needs existing eligible App Store Connect access; an external tester may need Beta App Review and a private invitation to the verified Apple account email.
8. Verify the owner can see/install the exact build in TestFlight, then use the recording/playback/Files import/relaunch/provider checklist in `IOS_DEVELOPMENT.md`. A TestFlight build is Release and does not offer a Metro/JS development debugger; report that the original issue's local-debugging requirement remains separately unverified rather than treating TestFlight as a substitute for debugger attachment.

No Apple account identity, team ID, device identifier or credential belongs in public evidence. Report only app/build identity, exact revision, processing/testing status, and redacted outcomes. Keep issue #51 open until the revised acceptance and any retained local-debugging requirement are satisfied or explicitly changed by its owner.

## Distribution readiness

The original candidate's local USB install and launch did not use TestFlight.
This guide records preparation only: no cloud build, signed distribution IPA,
upload, App Store Connect processing, TestFlight installation, membership or
tester approval is asserted. Verify all account, signing, archive, cost and
compliance prerequisites before any separately authorized distribution work.
