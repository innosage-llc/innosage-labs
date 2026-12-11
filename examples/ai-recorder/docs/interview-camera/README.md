# Android interview camera verification

The normal Record screen starts audio-only. In the isolated preview build, **Add camera** opens an immersive, edge-to-edge rear-camera viewfinder. Preview and video use the same sensor area without stretching or hiding the edges; controls float inside the Android safe areas. App tabs are not shown in camera mode. Frame in your intended orientation before starting; each take keeps its selected output geometry. Closing the unstarted preview saves nothing; Back during a take asks whether to keep recording or stop and save.

**Pause camera** closes the camera and clears the preview. Wait for **Camera paused** before showing sensitive material. The microphone is independent, and leaving the foreground turns both inputs off without restarting either on return. **Resume camera** only reopens the camera. **Stop & save** makes one complete local H.264/AAC MP4; deliberately paused camera intervals stay as pure black at their actual times.

Both completed audio and video take you to the new item in the on-device Library. Previously committed videos stay available, and each item can play locally or explicitly open the Android share sheet. Recorder does not upload a take, and does not depend on a share-sheet destination to store it. Existing audio import and transcription are unchanged.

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

The screen reuses Recorder's Android graphics and theme, with high-contrast, translucent viewfinder controls. Android CameraX, native lifecycle callbacks, and a generation latch own camera closure. Android Media3 composes normalized A/V tracks and inserts generated black video when the camera is off. The verification build uses independently decodable video frames. A pause or ordinary start/stop edge can be shorter than an encoded frame. For takes with any blackout, export generates an extra private black-only tail on the same AVC track. It checks the decoded pixels of an independently decodable sample from that tail, then uses a sparse sequence of only those verified black bytes for the actual gaps. The tail is never published; the original elapsed timeline and AAC track are preserved. If the selected video encoder cannot supply a verified sample or independent camera frames, export tries a compatible Android software encoder at most once when available. If verification still fails, report the displayed export code without sharing the take. Active-scene compression is a trade-off of this verification build. An export that cannot verify the blackout samples remains unsaved. No model or speech service is involved. A stopped video with a valid private retry manifest survives a process restart. Retry the same take without creating a duplicate Library item. Unfinished captures without a retry manifest are cleaned up on cold launch and are not recoverable. Only committed MP4s are eligible for the share provider. Photos, Downloads, and other share targets depend on the installed system apps; no automatic copy is made.

## Device acceptance

Use synthetic material. Test audio-only capture and its automatic Library handoff before selecting the camera. Check portrait and landscape, then save a second take; cold-open the Library and play the earlier item. Film a dummy A card, pause and wait for Camera off, change to B, resume, then save. Check that playback and seeking show A, a truly black elapsed interval, and B. Check that muting while the camera is off adds silence without shrinking the timeline, and that background/return does not reopen either input. Use a hand clap or simultaneous visual/audio cue on both sides of the gap to gauge A/V alignment, and verify small text at arm's length. Emulators exercise app wiring and decoded output, not physical sensor-release latency or microphone fidelity.
