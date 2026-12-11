# Android interview camera verification

The normal Record screen starts an audio-only recording by default. A local Android verification build adds **Add camera** to that screen. Frame the object with the rear-camera preview, then use the existing round Record control. **Pause camera** closes the camera and removes the preview; wait for **Camera off** before exposing private material. The microphone is independently controlled and can remain on during a black interval. Leaving the foreground stops both inputs and neither restarts by itself.

Use **Resume camera** for a deliberate reopen. **Stop and save recording** creates one full-length local H.264/AAC MP4. The paused image is generated pure black, not a freeze frame, hidden preview or edited-out interval. The Record screen exposes the most recent complete video via **Open MP4** (Android's player chooser) and **Share MP4** (explicit share sheet). Audio still saves to the existing Library. No Library or transcription features were added; camera capture does not make a network request.

## Build boundary

Camera implementation and permission are enabled only with `RECORDER_ANDROID_INTERVIEW_VERIFICATION=1`. This is a separate Android app ID (`co.innosage.labs.airecorder.cameraverify`); it cannot replace the regular Android app and rejects staging, store, and configured Recorder gateway inputs. The camera feature requires Android 10+ and the verification build caps takes at five minutes. A generated local Android build can be signed using its default debug signer for installability; do not distribute it through the store.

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

The screen reuses Recorder's Android Material 3 actions, A4 Record control and existing light/dark theme. Android CameraX, native lifecycle callbacks, and a generation latch own camera closure. Android Media3 composes normalized A/V tracks and inserts generated black video when the camera is off. The verification build uses independently decodable video frames. Before exposing the file, it replaces the generated blackout intervals with a sparse sequence of a decoded and verified black sample, and preserves the original timeline and the AAC track. Active-scene compression is a trade-off of this verification build. An export that cannot verify the blackout samples remains unsaved. No model or speech service is involved. Partial files are app-private cache. Only verified complete MP4s are eligible for the share provider; the verification build does not recover an interrupted app process.

## Device acceptance

Use synthetic material. Test the unchanged audio-only route before selecting the camera. Film a dummy A card, pause and wait for Camera off, change to B, resume, then save. Check that playback and seeking show A, a truly black elapsed interval, and B. Check that muting while the camera is off adds silence without shrinking the timeline, and that background/return does not reopen either input. Use a hand clap or simultaneous visual/audio cue on both sides of the gap to gauge A/V alignment, and verify small text at arm's length. Emulators exercise app wiring and decoded output, not physical sensor-release latency or microphone fidelity.
