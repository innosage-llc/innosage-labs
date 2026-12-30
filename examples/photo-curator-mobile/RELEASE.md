# Internal iPhone release checks

The development example defaults to manual signing, no team and a development identifier. It contains no approved store identity or production artwork by default. Never register an example identifier. Keep every actual identifier, approval, inventory, signing file, screenshot, archive and result bundle outside Git and public issues. Run the [full local suite](VERIFICATION.md) on the independent reviewer’s exact integration candidate and on fresh merged main.

## Preflight

1. Check Xcode, the installed iPhone SDK and Simulator, and the existing valid Apple Development identity locally. Open Xcode Settings → Apple Accounts, select the authorized team (not Personal Team), and confirm its signing access. Check the existing team cloud-managed Apple Distribution certificate in the Apple portal and record its **public DER SHA-256** independently before exporting. A web session alone does not establish Xcode access, and a local Distribution private key is neither required nor requested. Build Release on generic iOS with `CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_STYLE=Manual` and a fresh DerivedData directory. Inspect the built Info.plist and PrivacyInfo.xcprivacy. Check the phone target, permissions, bundle, version and absence of secrets, sample controls and unexpected dependencies. The app uses platform frameworks. The Mac’s SDK and Python requirements never ship in it.
2. Inspect the exact authorized Apple team, current access, agreements, identifiers, apps, names and SKUs read-only. An unavailable inventory is a hold. A free local name cannot prove global availability. Do not make substitutions. Keep the identity decision separate from approval of the full-bleed 1024-pixel icon and actual-size previews. Resolve legal, privacy or export questions with the owner.
3. Run `python -m scripts.release preflight --proof "$PRIVATE_INVENTORY"` with private mode-0600 JSON. Use `proposal` containing team, bundle, locale, name, display and sku, the observed team and explicit Boolean access, nameConflict, conflict, skuConflict and agreementsClear. See [synthetic cases](tests/test_distribution.py). A pass only checks the supplied inventory.
4. Only after both written approvals, register the exact identifier and [limited-access app](https://developer.apple.com/help/app-store-connect/create-an-app-record/add-a-new-app) on the authorized team. Check account roles with inherited visibility separately. Use only approved signing assets. Stop for new signing authority or agreements. Add the exact approved artwork to the release asset catalog and verify its digest, actual-size appearance, and compiled icon. Use the reviewed `AppIcon.appiconset` with one universal iOS 1024 × 1024 RGB file named `AppIcon.png`. The offline checker recompiles the approved bytes with the same Xcode toolchain, matches the primary declaration and catalog rendition digest and compares each exported device PNG with that independent output. Use the same iPhone target and PNG compression. A change to the packaging layout requires inspection and a new check. No placeholder, development branding, private-key export, new signing certificate or blanket provisioning permission. Confirm owner approval for any newly required app-specific Apple-managed provisioning profile before it can be created. Never create or revoke certificates or change team roles to clear a gate.

## Archive and inspect

Create a dedicated, private release configuration outside Git for the Release build. Set the approved `DEVELOPMENT_TEAM`, `PRODUCT_BUNDLE_IDENTIFIER`, `INFOPLIST_KEY_CFBundleDisplayName`, `CURRENT_PROJECT_VERSION`, `MARKETING_VERSION`, `ASSETCATALOG_COMPILER_APPICON_NAME`, and `CODE_SIGN_STYLE=Automatic` with the existing Apple Development identity. Leave distribution identity and profile specifier unset. Keep the fixture scheme and default settings unchanged. Never pass API credentials or a blanket provisioning update flag. If Xcode requests registration, new signing authority, new device access or unapproved profile creation, stop. The archive can be development-signed: it is not the distribution product.

```sh
xcodebuild -project ios/Weekend.xcodeproj -scheme Weekend -configuration Release \
  -destination 'generic/platform=iOS' -xcconfig "$PRIVATE_CONFIG" \
  -derivedDataPath "$BUILD_SCRATCH_XCODE" -resultBundlePath "$PRIVATE_RESULT" \
  -archivePath "$PRIVATE_ARCHIVE" archive
```

Use a managed foreground build job when available. Keep the archive and result bundle on durable private storage. In Xcode Organizer use the authorized team's existing [cloud-managed distribution](https://developer.apple.com/help/account/certificates/cloud-managed-certificates/). Select standard App Store Connect distribution, export locally first, *not* Upload and *not* “TestFlight Internal Only”. Use automatic distribution signing and the exact team, not a manual certificate/profile. Export options must set `method=app-store-connect`, `destination=export`, `signingStyle=automatic`, `teamID`, `manageAppVersionAndBuildNumber=false`, `testFlightInternalTestingOnly=false` and `uploadSymbols=true`. Preserve the options actually used, export logs, approved public-certificate fingerprint and SHA-256 of the exact IPA in the private evidence. Automatic signing can provision new profiles or certificates; proceed only when identity, management and any profile side effects are within authorization. If the signing plan or whether new credentials are needed is ambiguous, stop instead of letting Xcode silently create them. Never fall back to ad hoc/enterprise export.

Extract the local IPA into private storage and inspect that exported .app, not the development-signed app inside the archive. Compare the archive and export bundle identity, build number, executable UUID and privacy declarations; retain matching dSYMs. The offline checker verifies the exact IPA digest and every file in its app payload against the separately signed/inspected app, including the existing distribution certificate, production entitlements, embedded profile and compiled icon. No private key is extracted. Confirm export compliance with an authorized decision. No automatic legal attestation.

## Audience and upload

- Before upload read every [internal group](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers/), its membership and automatic distribution, all individual assignments, external testing and public links. [App Store Connect Users](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-testers-to-builds/) can inherit eligible builds. For the original single-tester process require an actual empty default group, one manual internal group with the designated tester, and no other recipients. For an explicitly authorized first-build roster, use the three checks below; a missing or unreadable inventory is never a negative observation. Do not remove other users or change account-wide access to satisfy a gate.
- Create a private evidence object following `candidate()` in [the test](tests/test_distribution.py). Use actual independent approval and observed data, the archive source SHA, SHA-256 of the approved PNG, group IDs, complete tester inventory, profile expiry and observed gates. The checker validates these assertions and the signed product, without fetching Apple state. Reconcile live evidence manually immediately before each action. Never use the synthetic fixture as proof.
- Run `python -m scripts.release upload --proof "$PROOF" --ipa "$IPA" --app "$EXPORTED_APP" --export-options "$EXPORT_OPTIONS" --artwork "$APPROVED_PNG"`. Require the exact merged revision, clean green checks, healthy reviewed deployment, confirmed provider readiness, signed validation and an unused build number. Any missing approval, group ambiguity, inaccessible inventory or discrepancy stops the release.
- After authorization, upload that same SHA-256 verified App Store IPA once with a supported Apple uploader (e.g. Transporter). Do not perform a second export or let a different archive be re-signed for upload. Keep the standard App Store Connect build separate from its private audience. Keep public submission and external testing off. Record the private upload receipt. On interruption, look up the exact app, version and build before deciding anything further. Never blindly upload again.
- Wait for processing, resolve any required compliance gate with the owner and assign only to the checked manual group. Recheck the actual build and eligible tester list. For `available`, require the observed existing build, testing state, eligibility, availableTo and assignedGroups. Run the same command with `available` instead of `upload`. Neither a receipt nor processing establishes tester access or physical installation.
### Hosted-first P0 is the only eligible beta for the current release

The approved test is the real InnoSage-funded hosted service with an optional self-hosted
route (including self-host BYOK), **not** the earlier replay-only build. The release command
now requires this evidence for upload, assignment, and availability. A
development archive without the exact compiled
`PhotoCuratorHostedOrigin=https://photo-curator-staging.innosage.co:8443` remains
useful for development, but cannot pass the TestFlight gate.

- Keep the private, independently read-back deployment record for the exact
  reviewed main revision/container digest, tester gateway instance,
  workerBindingSHA256, exact slot-to-approved-account mapping and all verified
  isolation, TLS, proxy privacy, Linux confinement, Standard provider pricing,
  recovery, and separation assertions. Require managedPolicy
  `openai-luna-medium-sponsored-1`, aggregateMeteringVerified true and exact
  networkControl.profile values `testers` and `synthetic-v2` respectively. See HOSTED_TRIAL.md; deploying,
  issuing invites and running the one paid synthetic review still require
  their actual separate owner decisions.
- Pass the original exact tester gateway `backend.hosted inventory` bytes,
  the successful separate synthetic cohort receipt from
  `fixtures.hosted_live_probe`, and a freshly verified current tester gateway
  inventory file (no more than 15 minutes old) using
  `--hosted-deployment`, `--hosted-inventory`, `--hosted-live-proof`, and
  `--hosted-current-inventory` respectively. Additionally provide the exact
  original synthetic inputs as `--hosted-synthetic-approval`,
  `--hosted-synthetic-deployment`, `--hosted-synthetic-inventory`, and
  `--hosted-synthetic-readback`. The historical approval is re-evaluated at
  the actual recorded probe start, binding both slot label and alias, exact
  invitation hash and source/config/inventory/receipt digests. Every file is
  private (0600). The synthetic source/image digest must equal the deployed revision/image,
  but its gateway instance and worker binding must differ. Positive measured
  Luna Medium usage within $1.10, objective comparison criterion, human
  replacement, export, unchanged synthetic originals, no audio/original
  uploads, and verified job and pairing removal are required.
- The approved and observed identity records bind hostedOrigin and the
  SHA-256 of the three original deployment, inventory and synthetic receipt
  files. Each stage additionally records hostedCurrentVerified,
  hostedCurrentInventorySHA256 and the actual UTC hostedObservedAt, equal
  to the current inventory command's own epoch-second `observedAt`. At later
  stages supply `--prior-hosted-current-inventory` once per original preceding
  stage alongside each `--prior-proof`, in the same order. The checker
  reopens the original bytes at their historical observation times; each
  stage must contain a new inventory. Every current inventory must contain
  precisely the three distinct original unclaimed invitations, each with
  more than 15 minutes of validity remaining, through verified availability.
  Deliver invites only afterwards to the exact approved recipients under
  separate delivery authorization. `hasRecordedRouteToken` is historical
  route issuance, not proof of live worker registration. If an invite lacks
  sufficient validity, a claim is uncertain, a deployment changes, or a
  synthetic probe fails: STOP and obtain a
  separately reviewed recovery decision. Apple may process longer than the
  invitations' 24-hour TTL; if this happens after upload, preserve the
  already accepted build/receipts/state and hold assignment. Review a narrowly
  authorized expiry-only invitation-recovery chain without resetting worker
  spend or blindly uploading again. Never reuse any synthetic invitation or slot for a
  real tester, or count a simulator run as physical validation.
- The upload and assignment action times must fall within 15 minutes of
  both fresh Apple and hosted inventory readbacks. Record original proofs
  and receipts; no substitutions or inferred claims. The checker validates
  the supplied evidence offline; it cannot attest a live route, verify the
  actual approver, prove invoice caps or automatically activate anything.

See the invented examples in tests/test_hosted_release.py and the chained
first-build test. Do not copy the fixture values into real records.

### First standard build for a named internal roster

Only use this route when the owner explicitly approved both the target app's exact existing tester account IDs and the order **upload → observe processed but unassigned → assign manually**. App management access is not tester eligibility. Do not infer an identity from a display name, grant account roles, include an external group, or share a backend credential. The checker is offline: it verifies what was recorded, not who signed in or what Apple actually displayed.

1. Keep the actual owner's decision and a private JSON transcription (decision locator, team, app, bundle, tester, group, exact testerAccounts, firstBuildOrderApproved, automaticDistribution=false, externalTesting=false, standardAppStoreConnect=true). Bind the transcription's SHA-256 to both approved and observed release records. When enumerating all target-app groups/testers, assignments and public links, record the UTC observation time, build count, group ID and exact membership. For an unprovisioned default group, explicitly record null with defaultState=not-listed solely after a complete, accessible inventory; never assume this from an unavailable or clipped view. If the system group appears later, verify its live ID, zero members and automatic distribution off. If Apple creates an automatically distributing system group, even one with no visible members, hold before assignment; do not change it to get a pass. More groups, testers, builds, auto distribution in the chosen group, unknown state, or any unapproved recipient: **stop**, don't alter access to force a pass.
2. The upload check requires this is the app's first build, no prior builds/assignments/recipients, a readback no more than 15 minutes old, and the accepted signed IPA. Supply the normal IPA/app/artwork/export arguments at *every* stage plus `--audience-approval "$DECISION"`. Preserve the exact private upload-stage proof bytes after the check. Only the approved signed IPA may be uploaded once; retain Apple's upload receipt.
3. After Apple finishes processing, re-read the full audience *before assigning a build*. Run the new `assignment` phase with a new proof, `--prior-proof "$UPLOAD_PROOF"` and `--upload-receipt "$APPLE_RECEIPT" --upload-record "$UPLOAD_RECORD"`. The private upload record identifies the exact accepted IPA, team/app/bundle/version/build, original Apple receipt hash and actual upload start/acceptance times, checked against the just-observed *processed Apple build* and timeline. If the uploader did not supply the later Apple build ID, record null instead of inventing one; match the independently observed exact release tuple and the sole build. If the actual receipt does not establish acceptance or correlation is unclear, stop. This must show only that first build, a new observation, zero effective access/assignment, and an exact Apple build ID tied to the original receipt. A nonempty default group or preexisting effective access is a hold, not an invitation to remove people. No automatic assignment.
4. After manual assignment, run `available` with fresh proof, both `--prior-proof "$UPLOAD_PROOF" --prior-proof "$ASSIGNMENT_PROOF"` and the same original receipt and upload record. Record the actual manual assignment start; neither upload nor assignment may start more than 15 minutes after its pre-action inventory. Check that exact processed build is eligible and available only to the authorized group and that every expected tester can access it. All private proof files must be restricted (e.g. 0600), in chronological order, referencing preceding files' exact SHA-256s. See [invented test data](tests/test_first_build.py) for field names and fail-closed cases. Availability is not installation; confirm separately on a real iPhone.

- For rollback, stop further invites and obtain authority to expire the affected build in TestFlight. Removal from a group alone can leave existing installations usable. If needed, revoke server access and restore the prior compatible agent. Verify the selected earlier build and backend before resuming. Preserve evidence and report actual distribution, availability and device results separately.

### Exact network-control provenance (both supported host modes)

Hosted synthetic authorization and tester deployment now include an explicit
networkControl object. Select native-host-nsenter-v1 with null policy image
or the independently reviewed compose-netns-controller-v1 with a distinct
immutable policy image. Record exact plan SHA256, actual independently
verified ingress mode/publication/source receipt SHA256, full per-namespace
prepare and per-relay refresh receipt digests, and the required independent
readback/fresh guard/expiry/source/loopback verification assertions. The
connector mode requires its own additional namespace receipt. Synthetic and
testers use the same reviewed control/ingress mode and helper image, but
distinct plan/namespace/refresh/ingress receipts. The required controller
and ip egress/worker namespace checks are not downgraded. See
[Docker-native hosted deployment](backend/HOSTED_DOCKER_NATIVE.md).
