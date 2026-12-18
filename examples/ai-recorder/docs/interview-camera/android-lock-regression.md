# Android Add camera: recording in the background

This concerns **Record → Add camera → leave Camera off and Mic ready → Record**. It is a different native recorder and file format from the red **Record audio** button. No real microphone, camera, or personal file is required for the tests below.

## Reproduced before the fix

In the GitHub arm64 release b1171 (APK SHA-256 `7c57b71c0978b285cf2867b47baee3ee122e1801d78e0feb7af8212de8047b71`), lock an API 36 emulator after ~10 seconds while feeding a steady synthetic tone, then leave the session untouched. Two independent failures are visible:

- Lock triggered native `mic_state=Off` at 9,594 ms. The decoded audio measured −5.8 dBFS before lock, but was digital silence at both 15 s and 285 s despite continued input.
- Without tapping Stop, the activity saved a movie whose video ended at **300.000 s** (AAC 300.011 s). The original native recording limit was five minutes regardless of power state. Merely unlocking or changing battery settings does not remove that deadline.

## Acceptance matrix

| Test | Required result |
| --- | --- |
| Camera off, mic on, notifications allowed; let the display timeout automatically | Foreground-service notification offers Stop, OS reports display asleep; detailed samples from the local audio track after lock, after five minutes and after an hour contain the synthetic input. No camera clients. |
| Same take; wake/unlock into Recorder, then stop | A single Library MP4, end time consistent with the actual stop. No silent early stop. Independently decode beginning, middle and end, including during lock. |
| Tap Mute, lock, unlock; do not turn mic back on | Muted interval stays silent throughout and after unlock. |
| While recording with Camera on and Mic on, press Home, open another app, and return to Recorder | A verified recording notification keeps the mic on. The camera closes, the preview stays black when returning, and only an explicit Camera tap reopens it. Decode the single saved MP4 and confirm audible input and black pictures throughout the app-switch interval. |
| Active camera and mic, display sleeps by timeout or power button | Same behavior as Home. Don’t keep the display artificially awake or restart either input upon return. |
| Put another foreground app in charge of audio or engage Android’s microphone privacy control | If Android silences Recorder’s input, it pauses the mic; the system releasing the mic does not restart it. User may explicitly unmute once ready. |
| Android 13+: decline app notifications or turn off the Interview microphone channel; record and then press Home | Android still discloses the foreground service in Active apps; the camera closes and the verified microphone keeps recording. Return to Recorder and use Stop & save; Android’s own Stop app action is not a Save button. |
| Android 10–12 only, no recording notification available | Scope audio to foreground rather than run an undisclosed service; UI explains how to enable the notification. |
| Toggle camera before/during the take; lock | Camera turns off on background. The existing mixed-camera verification still applies; an already-live mic can continue through Home or lock only with an active microphone foreground service. Test a mixed file with real black intervals separately. |
| Storage guard / time bound | A precise stop reason and save-or-retry state, not a falsely successful Library row. A late camera-open with insufficient mixed-video headroom leaves the mic recording. |

Use a disposable AVD or a consented test device. Do not disable battery optimization, grant accessibility privileges or uninstall a real Recorder to test. For deterministic audio supply a synthetic stimulus instead of granting a host mic. Record the app build/digest and application ID. A running timer, colored mic badge, or growing silent WAV alone is not success.

On a disposable emulator the automatic sleep check uses a 20-second screen timeout and disables the developer ‘stay awake while plugged in’ setting. Do not modify a user's personal phone to force the condition. Record `dumpsys power`, active camera clients and microphone foreground-service type, in addition to **decoded** audio checks. Use a monotonic wall clock; a long synthesized WAV validates export, not an hour of locked capture.

## Engineering measurements

- Synthetic 61:00.123 camera-off export (Android API 35, local fixture, not a live hour): 220.24 s to save, 56,988,429-byte AVC/AAC MP4. Independent verification compared all 109,804 H.264 packets, flags and timestamps. Distinct 440, 997 and 1733 Hz audio markers survived at the beginning, middle and near the end. Changing one video packet prevented verification. See [black-track checks and resource budget](../../modules/recorder-interview/host-tests/black-only-export.md).
- Short API 36 mounted UI trial: five seconds of foreground sound, lock with sound at 8 and 12 s, unlock with sound at 16 and 18 s; explicit mute and relock gave zeros at 21 and 26 s. The saved movie contained 882 verified black video packets and matched the 29.396 s stop.
- On the earlier lock-only preview (before accepting playback across app switching), Home turned the mic off at 6.092 s. That is no longer intended when the microphone’s foreground service is active. Denying the recording notification in that earlier preview turned off the mic at 5.642 s on lock and decoded silence at 8 and 12 s. On Android 13+, denying notification visibility no longer stops an authorized, active microphone foreground service.
- The 90-minute upper bound is not a promise for every device: sustained battery, storage, device policy, microphone ownership, and OS process termination still matter. Long mixed-camera export retains the previous substantially slower encoding path. A multi-hour production-device or iOS parity claim requires independent hardware tests.
