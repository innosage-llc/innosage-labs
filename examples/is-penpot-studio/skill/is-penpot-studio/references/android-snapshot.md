# Android app snapshots

Use option **9** to capture Android emulator states as full-resolution
screenshots in Penpot. Studio uses the [same publishing and read-back
workflow](ios-snapshot.md#publish-and-verify) as iOS. The Android page keeps its
own page ID, build details and board IDs.

## Capture a verified Android build

1. Match the file using [Connected tabs](connections.md). Read its
   [index](canvas.md#use-the-file-index), then check for `Android · Latest main`.
   Use the existing page ID for a refresh. Read the page's
   `penpot-studio / android-snapshot` data for its app ID and saved states.
2. Fetch the current `origin/main` from the app's source repository. Build
   that exact commit in a clean checkout using the project's usual Android
   build command. Keep the capture PNGs and spec outside the checkout.
   Verify the installed package and version before capture. This works for
   Compose, Android Views, Expo and other apps with a runnable emulator build.
3. Create or select a dedicated Android virtual device. Use its ADB serial
   for each command so a connected phone or another emulator stays out of
   the run. Use the app's UI tests or emulator controls to reach each state.
   Seed synthetic data when needed, then wait for a visible landmark and
   inspect each PNG. Record the emulator, Android release and capture density.
4. Use stable IDs such as `library.empty`. Recapture every previously
   published state for a refresh. New states get new boards. Report gaps due
   to hardware, services or account access. If a required state is missing,
   keep the captures available and leave the published revision in place.

```sh
adb devices -l
adb -s "$STUDIO_ANDROID_SERIAL" shell wm density
adb -s "$STUDIO_ANDROID_SERIAL" exec-out screencap -p > library-empty.png
```

Use the effective display density (override if present) divided by 160 for
`scale`. For example, 420 dpi gives `2.625` pixels per dp. Keep the original
PNG. For supplied screenshots, use their verified build and device details.
[Android Debug Bridge](https://developer.android.com/tools/adb#screencap)
· [Android Emulator](https://developer.android.com/studio/run/emulator-commandline)

## Prepare and publish

Keep the PNGs next to `snapshot.json`. The example shows a first capture.
Use the installed app package for `app.id`. For an existing Studio page,
add `target.pageId` and keep each state ID. To adopt a previously untagged
screenshot-only page, follow the
[board mapping workflow](ios-snapshot.md#reuse-an-earlier-screenshot-only-page)
with the Android page ID and keep `platform` set to `android`.

```json
{
  "version": 1,
  "platform": "android",
  "target": {
    "fileId": "<verified Penpot file UUID>",
    "pageName": "Android · Latest main"
  },
  "app": {
    "id": "co.example.inbox",
    "name": "Inbox",
    "revision": "<full Git commit>",
    "device": "Pixel 8 emulator",
    "runtime": "Android 16 (API 36)"
  },
  "source": { "checkout": "<clean app Git checkout>" },
  "capturedAt": "2026-12-16",
  "scale": 2.625,
  "states": [
    { "id": "library.empty", "label": "Library · Empty", "png": "library-empty.png" }
  ]
}
```

```sh
node "$STUDIO_SKILL_DIR/scripts/app-snapshot.mjs" snapshot.json ./penpot-requests
node "$STUDIO_SKILL_DIR/scripts/app-snapshot.mjs" --check-source snapshot.json ./penpot-requests/manifest.json
```

Run the manifest requests in order using the verified remote tab. Follow the
[read-back and resume steps](ios-snapshot.md#publish-and-verify). Open the
published page or inspect representative boards. When both runtime pages
exist, place the Android page beside the iOS page. At first publish, link
**Android runtime snapshot** from the file index and store the Android page
ID at `penpot-studio / android-runtime-page`. Add or correct the index link
when asked on a later refresh. Design proposals belong on the corresponding
feature design page.

## Example with AI Recorder

Capture `record.ready` and `library.empty` on a fresh emulator. Import the
bundled [test tone](https://github.com/innosage-llc/innosage-labs/blob/main/examples/ai-recorder/scripts/fixtures/recorder-test-tone.m4a)
with **Library → Import audio**. Capture the populated list and open the
recording for `audio.detail`. Use the project's documented camera-enabled
build for camera and local video states. The isolated camera verification
profile can run with the emulator offline. Camera and microphone results
depend on the virtual device and its inputs. [Recorder build guide](https://github.com/innosage-llc/innosage-labs/blob/main/examples/ai-recorder/docs/interview-camera/README.md#isolated-verification-builds)
