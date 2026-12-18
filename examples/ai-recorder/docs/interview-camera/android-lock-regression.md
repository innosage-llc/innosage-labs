# Android Add camera: lock-screen recording regression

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
| Press Home and return to Recorder | Ordinary backgrounding disarms both sensors. Audio only resumes on an explicit tap; file contains silence in the intervening interval. |
| Decline recording notifications; record while unlocked and then lock | In-app copy explains limitation; no lock-screen mic service. Foreground audio works; samples after lock are silent with no auto-rearm. |
| Toggle camera before/during the take; lock | Camera turns off on background. The existing mixed-camera verification still applies; an enabled mic can continue only with the visible service on actual lock. Test a mixed file with real black intervals separately. |
| Storage guard / time bound | A precise stop reason and save-or-retry state, not a falsely successful Library row. A late camera-open with insufficient mixed-video headroom leaves the mic recording. |

Use a disposable AVD or a consented test device. Do not disable battery optimization, grant accessibility privileges or uninstall a real Recorder to test. For deterministic audio supply a synthetic stimulus instead of granting a host mic. Record the app build/digest and application ID. A running timer, colored mic badge, or growing silent WAV alone is not success.

On a disposable emulator the automatic sleep check uses a 20-second screen timeout and disables the developer ‘stay awake while plugged in’ setting. Do not modify a user's personal phone to force the condition. Record `dumpsys power`, active camera clients and microphone foreground-service type, in addition to **decoded** audio checks. Use a monotonic wall clock; a long synthesized WAV validates export, not an hour of locked capture.

## Engineering measurements

- Synthetic 61:00.123 camera-off export (Android API 35, local fixture, not a live hour): 220.24 s to save, 56,988,429-byte AVC/AAC MP4. Independent verification compared all 109,804 H.264 packets, flags and timestamps. Distinct 440, 997 and 1733 Hz audio markers survived at the beginning, middle and near the end. Changing one video packet prevented verification. See [black-track checks and resource budget](../../modules/recorder-interview/host-tests/black-only-export.md).
- Short API 36 mounted UI trial: five seconds of foreground sound, lock with sound at 8 and 12 s, unlock with sound at 16 and 18 s; explicit mute and relock gave zeros at 21 and 26 s. The saved movie contained 882 verified black video packets and matched the 29.396 s stop.
- On the integrated API 36 preview, pressing Home turned the mic off at 6.092 s. The saved file had sound at 2 s and silence at 9 and 17 s, including after foreground return. Separately, denying the notification permission still allowed foreground audio but locking turned off the mic at 5.642 s; the final MP4 was silent at 8 and 12 s.
- The 90-minute upper bound is not a promise for every device: sustained battery, storage, device policy, microphone ownership, and OS process termination still matter. Long mixed-camera export retains the previous substantially slower encoding path. A multi-hour production-device or iOS parity claim requires independent hardware tests.
