# Recorder Android packaging

Run the packaging command in a clean, **named** branch worktree. Each debug build embeds JS, uses Staging only and has a separate private Library from the Play app. Packaging neither installs the app nor publishes it.

| Branch | Output | Application ID | Configuration |
| --- | --- | --- | --- |
| A feature branch | `pr-<short>.apk` | `co.innosage.labs.airecorder.pr.b_<label>_<key>` | Debug, Staging |
| `main` | `main-<short>.apk` | `co.innosage.labs.airecorder.main` | Debug, Staging with interview camera |
| `release` | Existing EAS `playstore` AAB | `co.innosage.labs.airecorder` | Release, Production Free |

**What updates in place.** Each feature branch has one install. The first 26 characters of the lowercased branch name after replacing runs outside `[a-z0-9]` with underscores form the label. The first 16 hex characters of SHA-256 of the exact UTF-8 branch name distinguish names such as `a/b` and `a-b`. Renaming a branch starts another install. Reusing a name reuses its private data, so use trusted sources and synthetic data only. Different branches, main and the store app can coexist.

The first 12 lowercase hex characters of the commit identify the APK, launcher label and version name. Both debug lanes use version code 1. [Android accepts in-place updates](https://developer.android.com/google/play/app-updates) with the same app ID, compatible signing certificate and a version code at least as high as the installed one. Keep the same debug signer and compare receipt fingerprints across machines. A debug certificate is no proof of a trusted publisher. The Play flow keeps its existing signing identity and increasing version codes.

The first branch-based APK installs separately from older per-commit packages and the v69 camera preview. It cannot read or migrate their recordings. Leave those apps and their data in place.

## Build and verify a preview APK

1. Start with a fresh Git worktree on the actual branch. Fetch canonical `origin/main` before a main build. Detached checkouts and lane mismatches are rejected.
2. From `examples/ai-recorder`, run `npm ci`. Set `JAVA_HOME` and `ANDROID_HOME` (or `ANDROID_SDK_ROOT`). Install `apkanalyzer`, `apksigner` and `unzip`.
3. Use the full SHA and a new output directory outside the worktree. The command refuses any pre-existing generated `android/` tree. Use `main` in place of `pr` on main. Add `--offline` if dependencies are cached.

~~~sh
sha=$(git rev-parse HEAD)
npm run android:package -- pr --commit "$sha" --plan
npm run android:package -- pr --commit "$sha" --out "/tmp/recorder-pr-$sha"
~~~

The command runs `:app:assembleDebug`, disables developer-server support and excludes release variants from the generated project. The APK receipt records the source branch and commit, app ID, version, camera permission, embedded JS, signer, size and SHA-256. To test an update, verify the previous ID and signing fingerprint, save a synthetic Library item, then use `adb -s "$DEVICE" install -r "$APK"`. Stop the app and cold-open Record and Library with Metro unavailable. Verify that the item still opens. On a signature conflict or downgrade, stop and check the signer and version. Never uninstall or clear data to force an update.

The startup gate and interruption harness run their own embedded Debug builds in isolated test checkouts. Their test-only IDs end in `.qa.startup` and `.qa.interruption`. Keep the camera preview, these test tools and the branch APKs separate.

## Prepare an approved store candidate

1. Get explicit release approval for the full main SHA. The designated operator must point the canonical `release` branch at that exact accepted main commit. Fetch both remote refs with pruning. On a clean local `release` branch at the fetched `origin/release` tip, run the plan below. A missing release ref, a different commit or a checkout outside the fetched `origin/main` history blocks the command. No branch is created automatically.

   ~~~sh
   npm run android:package -- release-plan --commit "$APPROVED_MAIN_SHA"
   ~~~

   The plan runs nothing. Only the approved release operator should run the
   printed command. It rechecks the release branch, clean checkout and main ancestry immediately
   before invoking the existing configured **eas build --platform android
   --profile playstore --non-interactive**. It does not set up credentials,
   submit to Play, or replace the signer. EAS stamps its build Git commit in
   the signed manifest. Keep the source worktree dedicated and unchanged
   during packaging and retain the exact sealed artifact and receipt together.
2. Retain the exact signed AAB downloaded from that EAS build, its matching **eas build:view <build-id> --json** output, and the approved upload certificate SHA-256 fingerprint from the existing release operator. Use the highest previously used Play version code across tracks. The fingerprint is public certificate metadata; never copy, export, or upload a private key. Set **BUNDLETOOL_JAR** to the absolute path of the official bundletool JAR. Use the existing JDK's **java**, **jarsigner** and **keytool**.

   ~~~sh
   npm run android:package -- seal-release --commit "$APPROVED_MAIN_SHA" \
     --aab "$AAB" --build-json "$EAS_METADATA" \
     --previous-version-code "$LAST_PLAY_VERSION_CODE" \
     --upload-signer "$UPLOAD_CERT_SHA256" --receipt "$NEW_RELEASE_RECEIPT"
   ~~~

   The local seal checks the signed manifest and EAS build identity, existing package, monotonic version, embedded bundle, expected upload signer, byte count and SHA-256. The signed AAB's upload certificate is not assumed to be the certificate Play uses to sign installed APKs.
3. With separate Play authorization, select this *same* sealed AAB in the **Internal Testing track**, not Internal App Sharing, which uses a different test certificate. Record the exact version code and digest of the AAB uploaded there. Verify an in-place update over the earlier app on a test device, including reading an existing local Library recording. Do not uninstall to repair a signing or version mismatch.
4. After tester acceptance and explicit production approval, run the local identity check, then select the *existing tested artifact* in Play Console. Do not rebuild it.

   ~~~sh
   npm run android:package -- check-promotion --aab "$AAB" --receipt "$RELEASE_RECEIPT" \
     --internal-version-code "$INTERNAL_VERSION_CODE" --internal-sha256 "$INTERNAL_AAB_SHA256"
   ~~~

   This is a byte-for-byte custody check against the original trusted seal and recorded Internal Testing identity. It does not query Play or attest that the operator's track record is correct; confirm the app/track/version directly in Play before release. There is no command here that submits, rolls out, changes keys, or publishes.

## Local guard tests

Run **npm run test:android-packaging** without an Android SDK or store credentials. The CLI test substitutes a local stub for EAS and uses synthetic Git refs. The tests cover both lane identities, staging configuration, the existing release profile, safe Git checkout rules, manifest/signer/version validation, and exact-artifact promotion.
