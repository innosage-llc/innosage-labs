# Android interview camera

The Record screen starts audio-only. On Android 10+ in the GitHub Release or Preview APK, **Add camera** opens an immersive viewfinder with **Camera off** and **Mic ready** by default. Allow microphone access if asked. No sound is saved before **Record**. The first **Open camera** or **Resume camera** asks for camera permission if needed; after granting, tap the camera button again if prompted. **Turn camera off** returns to black before starting. Preview and video use the same sensor area without stretching or hiding the edges; controls float inside the Android safe areas. App tabs are not shown in camera mode. Frame in your intended orientation before starting; each take keeps its selected output geometry. Closing the unstarted preview saves nothing; Back during a take asks whether to keep recording or stop and save.

**Record** needs at least one input. Start with the mic alone for black video with sound; you can leave the camera off for the entire take or turn it on later. For an audio-only file, use **Record audio** instead.

**Pause camera** closes the camera and clears the preview. Wait for **Camera paused** before showing sensitive material. The microphone is independent. An already-live microphone with an active foreground service can continue when the display sleeps, you lock the phone, or you use Home or another app. On Android 13+, the service is still disclosed under Active apps if recording notifications are hidden; return to Recorder to stop and save. On Android 10–12, keep recording notifications enabled for background audio. The camera always closes and stays off until you turn it back on inside Recorder. Muting the mic, losing microphone access, or losing the foreground recording service while the app is in the background pauses audio. Returning to Recorder does not re-arm a paused input. Use **Stop & save** in the app, or tap **Stop** in the recording notification and return to Recorder for long exports. **Resume camera** only reopens the camera. **Stop & save** makes one complete local H.264/AAC MP4; deliberately paused camera intervals stay as pure black at their actual times.

Saving either audio or video opens the on-device Library, even if you never opened the camera. Previously committed videos stay available, and each item can play locally or explicitly open the Android share sheet. Recorder does not upload a take, and does not depend on a share-sheet destination to store it. Existing audio import and transcription are unchanged.

## GitHub APKs

Recording uses the rear camera, needs at least 512 MiB free to start, and stops
at 90 minutes, or earlier if available storage approaches the export allowance. The bound uses elapsed time even if the phone sleeps. Saving may finish
after wake; time with both inputs off stays black and silent. Each camera part
gets only the remaining time. A separate timer requests writer stop if the screen
freezes, and queued camera work rechecks the deadline on wake. Android scheduling
is not real-time. The preview closes on the UI thread: wait for the camera
indicator to turn off before exposing anything sensitive. See [long-take export and validation](../../modules/recorder-interview/host-tests/black-only-export.md). See the [Android lock regression and acceptance matrix](android-lock-regression.md). Private PCM consumes about 346 MB/hour. The no-camera path streams AAC alongside a verified repeating black video track. Opening the camera switches to the much more expensive mixed-video encoder: if there is not enough free scratch space, the camera action is refused without stopping the microphone. Free space is checked during recording but other apps and hardware codec behavior can still exhaust it; incomplete output is never published. The upper duration bound is not a device performance guarantee.
Denying camera access leaves audio recording available; **Mute mic** allows a
video without microphone input. Opening a saved video never submits it.

If Android recreates the screen during capture or just after Stop, Recorder
closes the inputs. After both sources finish, use **Retry save** to finish the
same take. An export already underway opens Library once when it finishes.
If storage fills up or the process dies before the timing journal is ready,
Recorder keeps incomplete sources private, even after a restart. **Retry save**
is available only with complete audio, camera chunks and known pause times.
If CameraX runs out of space during capture or reports a camera fault, a partial
clip cannot prove what was recorded. Recorder keeps it private and offers
**Back to Record**, not a misleading save or retry.
If the app asks you to keep it open, free space without closing it, then retry.
After a restart, a missing timeline cannot be safely reconstructed. Use
**Back to Record** to leave a pending save without deleting its sources.
**Retry pending save** returns to that take without enabling either sensor.

To make subtitles, open **Library → Camera video → Transcribe audio**. This
prepares a local audio copy with the original movie timing. If Android stops
during preparation, reopen the video and tap **Transcribe audio** again.
Recorder retries only the incomplete copy; it keeps the original video,
any finished copy and your transcript. Only confirming
**Send audio and transcribe** sends audio to Production Free. The MP4 stays
on the device. A network error does not remove it. After transcription use
**More recording actions → Save subtitles (.srt)**.

The two standalone APKs keep different application IDs, signing/update paths
and on-device libraries. Install updates over the same variant; switching
variants does not migrate recordings. Both use the Production Free profile.
After Expo prebuild their generated Gradle application IDs are
`co.innosage.labs.airecorder.github` and `co.innosage.labs.airecorder.preview`.
Only those exact IDs in this profile bundle the camera feature, permission and
private sharing provider. The runtime rechecks the package and API level.
The base Play ID, ordinary local builds and Staging releases still use the
disabled module. Android versions before 10 keep audio-only access.

## Isolated verification builds

The isolated preview camera implementation and permission are enabled with `RECORDER_ANDROID_INTERVIEW_VERIFICATION=1`. This is a separate Android app ID (`co.innosage.labs.airecorder.cameraverify`); it cannot replace the regular Android app, and it is local-only by default. The temporary Staging-only recovery bridge is documented below. The camera feature requires Android 10+ and the verification build uses the same bounded timeline as the GitHub APK. A generated local Android build can be signed using its default debug signer for installability; do not distribute it through the store.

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

## Portable MP4 contract

Every local video uses a single, seekable MP4 with **H.264/AVC Constrained Baseline, Level ≤3.1** (`avc1`, SDR 8-bit 4:2:0, no B-frames), HD 1280×720 or its portrait display equivalent, nominal 30 fps, and **AAC-LC** (`mp4a`, 48 kHz mono). Confidence in this common playback format is not a guarantee for every device, OS, player, or browser installation. Android's [supported media formats](https://developer.android.com/media/platform/supported-formats), Apple's [compatibility guidance](https://support.apple.com/en-us/116944), and [Windows native decoding support](https://learn.microsoft.com/en-us/windows/win32/medfound/supported-media-formats-in-media-foundation) describe the rationale. A codec can [deviate from its requested profile](https://developer.android.com/reference/android/media/MediaFormat#KEY_PROFILE); the saved file must pass inspection of the actual AVC sequence parameters and AAC configuration.

The camera's private source can still be HEVC; it is never silently renamed as AVC. Media3 normalizes locally to a common geometry and produces the AAC timeline. A single continuous final AVC encoder receives actual camera pictures only within planned camera spans and generated YUV black instead during **every** blackout. The ordinary path does not search for a seed or splice compressed pictures. Black starts at the real privacy boundary (also for sub-frame startup/shutdown gaps), and the encoder requests a clean random-access picture at each pause. Compatibility and verified black take precedence over earlier sparse storage optimization. The final file is decoded through each blackout before being published; all visible luma/chroma samples must be uniform black. A rejected codec has one bounded independent-frame retry, without any new capture, eviction or network call. In the exceptional case that this encoder still leaves a rounding pattern in generated black, the finalizer may reuse a decoded-and-proved black IDR **from an actual generated interval of that same output** at the original privacy picture times. It requires identical codec configuration by construction, verifies each untouched live picture is independently decodable, copies the existing AAC packets without re-encoding, and runs the same full blackout check again. If any proof fails, nothing is published. No private tail or special vendor thumbnail is required.

The final video uses the same millisecond clock as the capture boundaries.
Each absolute picture time is floored independently. This keeps every picture
inside its original interval and avoids Android's [short-duration smoothing](https://android.googlesource.com/platform/frameworks/av/+/master/media/libstagefright/MPEG4Writer.cpp#4171)
moving the first black picture. Audio packets and the end of the take are not
rounded. Check the final decoded black intervals, not only the encoder input.

Stopped sources remain in the private retry manifest until an output has passed and is committed. Pressure on free space, unsupported encoders or validation failures retain the take. Retry after making space, and do not clear app data. Finalization needs temporary disk space for an extra video encode; long interviews can take time. The existing Library/transcription path can extract the AAC track and is unchanged. Opening or sharing is explicit and lives in Library, never in the capture tab.

Independent test for a **synthetic** 10.174 s take (5 ms leading black, 700 ms privacy pause, 153 ms at end):

```sh
python3 modules/recorder-interview/host-tests/verify_export.py fixture.mp4 10.174 0:.005 4:4.7 10.021:10.174
```

## Device acceptance

Use synthetic material. Test audio-only capture and its automatic Library handoff before selecting the camera. Check portrait and landscape, then save a second take; cold-open the Library and play the earlier item. Film a dummy A card, pause and wait for Camera off, change to B, resume, then save. Check that playback and seeking show A, a truly black elapsed interval, and B. Check that muting while the camera is off adds silence without shrinking the timeline, and that Home/return does not reopen either input. For a lock test, keep the mic on and camera off, lock, speak a distinct word, unlock and Stop; listen to the saved file during the locked interval. Repeat after explicitly muting: expect silence. Do not infer sound from a running timer or microphone indicator. Use a hand clap or simultaneous visual/audio cue on both sides of the gap to gauge A/V alignment, and verify small text at arm's length. Emulators exercise app wiring and decoded output, not physical sensor-release latency or microphone fidelity.

### Android failed camera activation

On a disposable Android emulator with a front camera only
(`-camera-back none -camera-front emulated`), start from **Add camera**.
Allow the mic, leave the camera off, start, then tap **Resume camera**.
If prompted, grant camera permission and tap **Resume camera** again.
The missing rear camera must produce a warning, not stop the take.
Check that the timer advances with the mic on, then stop and verify the
full black interval in the exported MP4 with the decoder above. A failed
writer is not a missing camera: corrupt segments must still fail closed.
A black-only recording also requires actual mic samples, not silence
padded after an input failure. Genuine silence from the mic is valid.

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
Without that bridge the isolated verification build remains local-only.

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
