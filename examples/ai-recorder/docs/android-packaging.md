# Recorder Android build lanes

These are build and verification commands, not deployment commands. Use a fresh Mac Studio Git worktree with the Recorder lockfile installed. The commands do not touch the temporary camera-verification package or its recordings.

| Lane | Source and artifact | Android package and runtime |
| --- | --- | --- |
| PR | Exact PR commit; **pr-{short}.apk** | **co.innosage.labs.airecorder.pr.c{short}**, Android Debug with bundled JS, Staging only |
| Main | Exact commit on canonical **origin/main**; **main-{short}.apk** | **co.innosage.labs.airecorder.main.c{short}**, Android Debug with bundled JS, Staging only |
| Release | Exact approved commit on canonical **origin/main**; existing EAS **playstore** AAB | **co.innosage.labs.airecorder**, non-debuggable, Production Free only |

**short** means the first 12 lowercase hex characters of the full commit. The commit-specific preview APKs are deliberately separate apps. They can coexist with the store app and with each other, but they do not upgrade each other or carry recordings or credentials forward. Keep the older app installed until its local data is no longer needed. The stable store ID and existing Play app signing identity are not changed.

## Build and verify a preview APK

From **examples/ai-recorder** in the isolated, clean worktree:

1. Install the lockfile with **npm ci** and set **JAVA_HOME** and **ANDROID_HOME** (or **ANDROID_SDK_ROOT**) to the installed JDK and Android SDK. The SDK needs **apkanalyzer** and **apksigner**, and the machine needs **unzip**. Fetch **origin/main** before checking out a main commit.
2. Pass the exact full SHA; the command refuses dirty inputs and does not reuse an existing generated **android/** directory or overwrite an output directory.

~~~sh
sha=$(git rev-parse HEAD)
npm run android:package -- pr --commit "$sha" --plan
npm run android:package -- pr --commit "$sha" --out "/tmp/recorder-pr-$sha"
~~~

Use **main** in place of **pr** for an eligible main commit. With dependencies and Gradle cached, add **--offline**. These builds use the actual Android **:app:assembleDebug** variant but explicitly embed the JS bundle and disable React Native developer-server support. The packaging command installs nothing. It emits an APK and JSON receipt only after verifying ID, version, Android debuggability, bundle integrity, debug certificate, and copied bytes. Do not attach production API keys or data to these debug lanes. To smoke-test a package, use a consented test device or own emulator and open Record and Library with Metro stopped; no live transcription is required.

## Stage a store candidate without changing the release workflow

1. Get explicit release approval for the full main SHA. Fetch the canonical **origin/main**, check out that SHA cleanly, then run:

   ~~~sh
   npm run android:package -- release-plan --commit "$APPROVED_MAIN_SHA"
   ~~~

   The plan runs nothing. Only the approved release operator should run the
   printed command. It checks the exact clean main checkout again immediately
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

Run **npm run test:android-packaging** without an Android SDK or store credentials. The tests cover both lane identities, staging configuration, the existing release profile, safe Git checkout rules, manifest/signer/version validation, and exact-artifact promotion.
