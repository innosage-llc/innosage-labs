# iOS Add camera: locked/background audio

The **internal TestFlight** interview recorder keeps the already-running microphone across display sleep, screen lock, Home and an app switch. It closes the camera when Recorder resigns active and writes black at the cutoff. Returning does not reopen the camera. Explicit **Pause camera**, **Mute mic**, and **Stop & save** still control the sensors. No public iOS build flag changes.

- The existing Expo background-recording configuration supplies `UIBackgroundModes = [audio]`. The capture audio session is independent of the video-only AVCaptureSession. iOS audio interruptions, lost media services, or revoked microphone access disarm the mic without rearming it. An idle preview or a muted background session does not maintain background privileges.
- Background capture remains an explicit recording with iOS's microphone indicator and a Recorder timer and mic state when the screen is active. No microphone or camera is opened by background/foreground callbacks. See [Apple's recording audio category](https://developer.apple.com/documentation/avfaudio/avaudiosession/category-swift.struct/record) and [App Review Guidelines 2.5.4 and 2.5.14](https://developer.apple.com/app-store/review/guidelines/). The device determines whether a session can stay active.
- Storage stays local, excluded from backup. New staging files inherit encrypted protection that remains writable after first unlock; existing saved files are not migrated. A finalized MP4 must pass the existing local commit validation to appear in Library. An interrupted/force-quit process is not guaranteed to recover an active take.

## Device acceptance (internal TestFlight)

Use a test iPhone, synthetic audible markers/consented inputs, and Auto-Lock set to an ordinary short interval. Do not collect room/private audio. Note the TestFlight build and device OS.

1. Record with **camera ON, mic ON**. After ten seconds, press Home or switch apps. Keep synthetic audio playing over the boundary. Return, confirm the camera is still off and mic still on. Tap **Resume camera** and stop. Check the local MP4: moving picture before backgrounding and after the explicit resume; black during and after background until resume; audible input on both sides and throughout the black interval.
2. Repeat with **camera OFF, mic ON**. Allow automatic display sleep; repeat with manual lock. Speak/play a test marker after lock and after unlocking. Keep one test over an hour; verify the decoded output near start, after five minutes, and near the actual stop. The camera stays off and the unlocked app shows only the same running take.
3. Explicitly mute, then lock/switch apps; nothing should reactivate. Verify the MP4 is silent for the interval, including after return. Try iOS interruptions (such as a call) and verify that a genuinely interrupted microphone needs a new tap.
4. Start from idle preview or deny mic permission. Lock and return. Neither path starts a hidden sensor. In recording mode tap **Stop & save** after unlock; confirm one offline Library MP4 and no live sensor after Stop.

## Checks that don't need hardware

`apple-tests/test_movie.py` exercises the real Apple encoder on macOS with synthetic pictures/tones. It decodes MP4 and verifies uniformly black privacy windows with continued AAC beneath them, plus deliberate mute windows and the local Library/recovery path. It also checks that lifecycle/camera epoch changes reject stale camera gestures without revoking already-active mic input, while audio loss invalidates the audio epoch. The Swift native files typecheck against the iOS Simulator SDK. Neither check proves OS audio ownership, lock-state file protection, or camera behavior on an actual iPhone; that needs the matrix above.
