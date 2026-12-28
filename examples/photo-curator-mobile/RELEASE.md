# Internal iPhone release checks

The example builds with manual signing, no team and a development identifier. It contains no approved store identity or production artwork by default. Never register an example identifier. Keep every actual identifier, approval, inventory, signing file, screenshot, archive and result bundle outside Git and public issues. Run the [full local suite](VERIFICATION.md) on the independent reviewer’s exact integration candidate and on fresh merged main.

## Preflight

1. Check Xcode, the installed iPhone SDK and Simulator, and valid development and distribution identities locally. Build Release on generic iOS with `CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_STYLE=Manual` and a fresh DerivedData directory. Inspect the built Info.plist and PrivacyInfo.xcprivacy. Check the phone target, permissions, bundle, version and absence of secrets, sample controls and unexpected dependencies. The app uses platform frameworks. The Mac’s SDK and Python requirements never ship in it.
2. Inspect the exact authorized Apple team, current access, agreements, identifiers, apps, names and SKUs read-only. An unavailable inventory is a hold. A free local name cannot prove global availability. Do not make substitutions. Keep the identity decision separate from approval of the full-bleed 1024-pixel icon and actual-size previews. Resolve legal, privacy or export questions with the owner.
3. Run `python -m scripts.release preflight --proof "$PRIVATE_INVENTORY"` with private mode-0600 JSON. Use `proposal` containing team, bundle, locale, name, display and sku, the observed team and explicit Boolean access, nameConflict, conflict, skuConflict and agreementsClear. See [synthetic cases](tests/test_distribution.py). A pass only checks the supplied inventory.
4. Only after both written approvals, register the exact identifier and [limited-access app](https://developer.apple.com/help/app-store-connect/create-an-app-record/add-a-new-app) on the authorized team. Check account roles with inherited visibility separately. Use only approved signing assets. Stop for new signing authority or agreements. Add the exact approved artwork to the release asset catalog and verify its digest, actual-size appearance, and compiled icon. No placeholder, development branding or automatic provisioning.

## Archive and inspect

Create a dedicated, private release configuration outside Git for the Release build. Set the approved `DEVELOPMENT_TEAM`, `PRODUCT_BUNDLE_IDENTIFIER`, `INFOPLIST_KEY_CFBundleDisplayName`, `CURRENT_PROJECT_VERSION`, `MARKETING_VERSION`, `ASSETCATALOG_COMPILER_APPICON_NAME`, manual distribution signing identity and exact matching profile specifier. Keep the fixture scheme and default settings unchanged. Never pass an API key or provisioning update flag.

```sh
xcodebuild -project ios/Weekend.xcodeproj -scheme Weekend -configuration Release \
  -destination 'generic/platform=iOS' -xcconfig "$PRIVATE_CONFIG" \
  -derivedDataPath "$BUILD_SCRATCH_XCODE" -resultBundlePath "$PRIVATE_RESULT" \
  -archivePath "$PRIVATE_ARCHIVE" archive
```

Use a managed foreground build job when available. Keep the archive and result bundle on durable private storage. For a local validation export choose standard `app-store-connect`, `destination=export`, manual signing with the exact team and provisioning profile, and `manageAppVersionAndBuildNumber=false`. Inspect the exported .app and compare the archive and export directly. Confirm export compliance with an authorized decision. No automatic legal attestation.

## Audience and upload

- Before upload read every [internal group](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers/), its membership and automatic distribution, all individual assignments, external testing and public links. [App Store Connect Users](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-testers-to-builds/) can inherit eligible builds. Require an empty default group, one manual internal group with only the designated tester, and no other recipients. Do not remove other users or change account-wide access to satisfy a gate.
- Create a private evidence object following `candidate()` in [the test](tests/test_distribution.py). Use actual independent approval and observed data, the archive source SHA, SHA-256 of the approved PNG, group IDs, complete tester inventory, profile expiry and observed gates. The checker validates these assertions and the signed product, without fetching Apple state. Reconcile live evidence manually immediately before each action. Never use the synthetic fixture as proof.
- Run `python -m scripts.release upload --proof "$PROOF" --app "$EXPORTED_APP" --artwork "$APPROVED_PNG"`. Require the exact merged revision, clean green checks, healthy reviewed deployment, confirmed provider readiness, signed validation and an unused build number. Any missing approval, group ambiguity, inaccessible inventory or discrepancy stops the release.
- After authorization, upload once through standard App Store Connect distribution. Keep public submission and external testing off. Record the private upload receipt. On interruption, look up the exact app, version and build before deciding anything further. Never blindly upload again.
- Wait for processing, resolve any required compliance gate with the owner and assign only to the checked manual group. Recheck the actual build and eligible tester list. For `available`, require the observed existing build, testing state, eligibility, availableTo and assignedGroups. Run the same command with `available` instead of `upload`. Neither a receipt nor processing establishes tester access or physical installation.
- For rollback, stop further invites and obtain authority to expire the affected build in TestFlight. Removal from a group alone can leave existing installations usable. If needed, revoke server access and restore the prior compatible agent. Verify the selected earlier build and backend before resuming. Preserve evidence and report actual distribution, availability and device results separately.
