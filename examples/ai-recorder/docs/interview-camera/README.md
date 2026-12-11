# Android interview camera verification

The normal Record screen starts audio-only. In the isolated preview build, **Add camera** opens an immersive, edge-to-edge rear-camera viewfinder. Preview and video use the same sensor area without stretching or hiding the edges; controls float inside the Android safe areas. App tabs are not shown in camera mode. Frame in your intended orientation before starting; each take keeps its selected output geometry. Closing the unstarted preview saves nothing; Back during a take asks whether to keep recording or stop and save.

**Pause camera** closes the camera and clears the preview. Wait for **Camera paused** before showing sensitive material. The microphone is independent, and leaving the foreground turns both inputs off without restarting either on return. **Resume camera** only reopens the camera. **Stop & save** makes one complete local H.264/AAC MP4; deliberately paused camera intervals stay as pure black at their actual times.

Both completed audio and video take you to the new item in the on-device Library. Previously committed videos stay available, and each item can play locally or explicitly open the Android share sheet. Recorder does not upload a take, and does not depend on a share-sheet destination to store it. Existing audio import and transcription are unchanged.

## Build boundary

The isolated preview camera implementation and permission are enabled with `RECORDER_ANDROID_INTERVIEW_VERIFICATION=1`. This is a separate Android app ID (`co.innosage.labs.airecorder.cameraverify`); it cannot replace the regular Android app, and it is local-only by default. The temporary Staging-only recovery bridge is documented below. The camera feature requires Android 10+ and the verification build caps takes at five minutes. A generated local Android build can be signed using its default debug signer for installability; do not distribute it through the store.

From a fresh worktree with a compatible JDK and Android SDK:

```sh
npm ci
npm run typecheck
npm test
modules/recorder-interview/host-tests/run.sh
export RECORDER_ANDROID_INTERVIEW_VERIFICATION=1
CI=1 EXPO_NO_TELEMETRY=1 npx expo prebuild --platform android --no-install
cd android
./gradlew -PreactNativeArchitectures=arm64-v8a \
  -Pandroid.enableMinifyInReleaseBuilds=false \
  -Pandroid.enableShrinkResourcesInReleaseBuilds=false :app:assembleRelease
```

## Portable MP4 contract (verification build)

Every local video uses a single, seekable MP4 with **H.264/AVC Constrained Baseline, Level ≤3.1** (`avc1`, SDR 8-bit 4:2:0, no B-frames), HD 1280×720 or its portrait display equivalent, nominal 30 fps, and **AAC-LC** (`mp4a`, 48 kHz mono). Confidence in this common playback format is not a guarantee for every device, OS, player, or browser installation. Android's [supported media formats](https://developer.android.com/media/platform/supported-formats), Apple's [compatibility guidance](https://support.apple.com/en-us/116944), and [Windows native decoding support](https://learn.microsoft.com/en-us/windows/win32/medfound/supported-media-formats-in-media-foundation) describe the rationale. A codec can [deviate from its requested profile](https://developer.android.com/reference/android/media/MediaFormat#KEY_PROFILE); the saved file must pass inspection of the actual AVC sequence parameters and AAC configuration.

The camera's private source can still be HEVC; it is never silently renamed as AVC. Media3 normalizes locally to a common geometry and produces the AAC timeline. A single continuous final AVC encoder receives actual camera pictures only within planned camera spans and generated YUV black instead during **every** blackout. The ordinary path does not search for a seed or splice compressed pictures. Black starts at the real privacy boundary (also for sub-frame startup/shutdown gaps), and the encoder requests a clean random-access picture at each pause. Compatibility and verified black take precedence over earlier sparse storage optimization. The final file is decoded through each blackout before being published; all visible luma/chroma samples must be uniform black. A rejected codec has one bounded independent-frame retry, without any new capture, eviction or network call. In the exceptional case that this encoder still leaves a rounding pattern in generated black, the finalizer may reuse a decoded-and-proved black IDR **from an actual generated interval of that same output** at the original privacy picture times. It requires identical codec configuration by construction, verifies each untouched live picture is independently decodable, copies the existing AAC packets without re-encoding, and runs the same full blackout check again. If any proof fails, nothing is published. No private tail or special vendor thumbnail is required.

Stopped sources remain in the private retry manifest until an output has passed and is committed. Pressure on free space, unsupported encoders or validation failures retain the take. Retry after making space, and do not clear app data. Finalization needs temporary disk space for an extra video encode; long interviews can take time. The existing Library/transcription path can extract the AAC track and is unchanged. Opening or sharing is explicit and lives in Library, never in the capture tab.

Independent test for a **synthetic** 10.174 s take (5 ms leading black, 700 ms privacy pause, 153 ms at end):

```sh
python3 modules/recorder-interview/host-tests/verify_export.py fixture.mp4 10.174 0:.005 4:4.7 10.021:10.174
```

## Device acceptance

Use synthetic material. Test audio-only capture and its automatic Library handoff before selecting the camera. Check portrait and landscape, then save a second take; cold-open the Library and play the earlier item. Film a dummy A card, pause and wait for Camera off, change to B, resume, then save. Check that playback and seeking show A, a truly black elapsed interval, and B. Check that muting while the camera is off adds silence without shrinking the timeline, and that background/return does not reopen either input. Use a hand clap or simultaneous visual/audio cue on both sides of the gap to gauge A/V alignment, and verify small text at arm's length. Emulators exercise app wiring and decoded output, not physical sensor-release latency or microphone fidelity.

### Temporary Staging subtitle bridge for a v68 installation

The local-only preview does not have a Free transcription gateway. For the
same-package verification upgrade only, add these two variables to the camera
verification recipe (keep them through both Expo prebuild and the JS bundle):

```sh
export EXPO_PUBLIC_RECORDER_INTERVIEW_STAGING_BRIDGE=1
export EXPO_PUBLIC_RECORDER_GATEWAY_URL="$(node -p "require('./recorder-free-targets.json').staging")"
```

This selects Android version code 69 for the existing preview ID. Verify
the existing signer certificate before distributing an in-place update; do not
uninstall or clear app data. The approved Staging Free URL is mandatory, and
production, store, and profile flags are incompatible with this bridge.
Other previews remain local-only.

In **Library**, open the saved interview and tap **Transcribe audio**. This
locally extracts one stable AAC copy with its original MP4 timing offset;
it doesn't upload or change the original video. Tap **Send audio and transcribe**
to explicitly submit that audio to Staging Free. Once the timed transcript is
saved, use **More recording actions → Save subtitles (.srt)** and choose a
location. Reopening the interview reuses the same prepared audio and its saved
transcription status. A recording without an audio track cannot produce
subtitles. Use synthetic speech for staging tests, not a confidential interview.


### Internal main APK (Staging only)

From the exact selected source commit, pass `RECORDER_ANDROID_MAIN_CAMERA_STAGING=1`,
`RECORDER_ANDROID_MAIN_COMMIT=<40 lowercase hex digits>`, and the two Staging
bridge inputs above through Expo prebuild and the Android/JS build. Do not set
the legacy preview flag. Build an actual Android debug APK with embedded JS;
the camera additionally checks its compiled per-commit identity and the running
app's debuggable flag. The package is `co.innosage.labs.airecorder.main.c<first 12>`;
use the artifact name `main-<first 12>.apk`. The commit-specific APK has a separate
private Library and cannot upgrade or read the old preview's private data.
These switches never apply to official/store builds. Do not attach production
credentials or change the allowlisted Staging URL.
