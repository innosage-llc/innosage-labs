# Recorder Web releases

Anyone can open the [experimental Staging workspace](https://recorder-staging.innosage.co/) or its [About page](https://recorder-staging.innosage.co/about/). Changes arrive here first. Production uses a separate static-assets Worker at `recorder.innosage.co` when the Founder authorizes a release. Both serve the same browser features and use ordinary anonymous HTTPS. The browser workspace stores meeting audio and camera recordings locally in its own origin. In Library, select a saved recording or choose Import audio for an M4A. Open Transcribe, review the selected service and submit. On either Recorder website, Settings offers InnoSage Staging, InnoSage Production and OpenAI. A fresh browser defaults to the InnoSage service that matches the site. New jobs use the selected service and existing jobs keep their original service. The shared transcript reader stores the completed original and subsequent edits on this browser. Staging and Production keep separate libraries and service credentials.

For a headset meeting, choose the headset as both the input and output in system or browser sound settings. Click Record in desktop Chrome. Recorder asks Chrome to open on **Entire Screen** and prefer **Share with system audio** when supported. Select the screen and confirm sharing. For audio from one browser tab, choose **Chrome Tab**, select the meeting tab and enable its audio option. If the picker offers window audio, you can also choose a single desktop app. Allow the microphone. Stop and open Library to play or download the audio. The sharing picker authorizes the source. Recorder immediately releases its picture track and encodes only shared sound and the microphone. Keep the Recorder tab open until the save finishes.

## Record a video

On desktop, select **Screen + camera**. Share system audio defaults to on.
You can turn it off before choosing a source or in preview. Turning it back
on needs a new share. Browser and operating system support varies. If no
sound track arrives, choose another source or explicitly continue without
system audio. Allow camera and microphone access, review both pictures,
choose devices and start. The picker and preview do not record.

Pause camera closes the camera and records black in its place. Screen and
enabled audio continue. Mute mic acts independently. Ending the share
pauses the entire take. Choose another source and select **Resume screen**.
The camera and microphone stay off until individually restored. On mobile
Web only the camera and microphone are available. Choose **Preview camera**
to start with the microphone on and camera off. Use **Open camera** or
**Turn camera off** before recording. A microphone-only start saves black
video with sound until **Resume camera**. Use **Pause camera** to go black
again. Screen recording is a desktop Web feature.

New video takes prefer MP4 with H.264 video and AAC audio, matching the
mobile apps. If the browser cannot start that format, the whole take falls
back to WebM where supported. Existing files retain their bytes and format.
Check the receiving app's attachment support before sharing a large take.

Stop and save creates one Library entry. Open it to play the video. Switch
between Screen and Camera on desktop without resetting the playhead.
Transcription uses the separate audio mix after confirmation. The original
videos stay local.
**Download both** returns a ZIP with separate screen and camera files with
the same audio mix. When ZIP32 cannot safely contain the recording, download
each file separately. Mobile downloads one video. A failed write keeps the
take in memory for retry or backup until you leave the page. Keep the tab
open. This version buffers media locally and has no crash recovery or
guarantee for long sessions, sleeping devices or throttled background tabs.

On supported browsers, camera and screen frames drive recording independently
of preview timers. Recorder requests 30 fps from the browser. Actual rates
depend on the source. A still window may produce few changes.
Keep Recorder visible on older browsers without video frame processing.
Keep the computer awake. Recording cannot continue through OS suspension.

To verify a local export, serve it on loopback and run
`node scripts/verify-background-recording.mjs http://127.0.0.1:PORT/`
with Chrome (set `CHROME` for a custom executable). It checks decoded motion
from two synthetic sources while the Recorder tab is hidden. Then run
`node scripts/verify-browser-camera.mjs http://127.0.0.1:PORT/ /tmp/new-camera-run`.
Also run `node scripts/verify-worker-camera.mjs http://127.0.0.1:PORT/` with Playwright WebKit to verify delayed worker pause.
The Chrome camera script uses Playwright, Chrome, FFmpeg and ffprobe. It opens its own
synthetic tab, fake devices and disposable browser context. Inspect the
two decoded tracks, permission failures, storage retry, offline download
and mobile layout. A simulated phone layout still needs physical-device QA.

## Release build

Build a clean merged Labs commit on Mac Studio with the locked dependencies, the Recorder tests, the TypeScript check and the production Expo web export. Save the exported files in a new release-specific `site/` directory. Use `artifact(site)` from `scripts/recorder-gate/core.mjs` to create `manifest.json` beside it with the full source `commit`, aggregate `sha256` and ordered `files`. Preserve the archived site, manifest and successful browser check for every reviewed build. Only the contents of `site/` are public.

From the Labs repository, use the commit and digest recorded for the build under review. The following command checks every file and emits configuration for that archive. Put the configuration beside the manifest so Wrangler resolves `./site` correctly.

```sh
node scripts/recorder-gate/web-release-config.mjs staging "$archive" "$commit" "$digest" > "$archive/wrangler.staging.json" &&
  wrangler deploy --dry-run --config "$archive/wrangler.staging.json"
```

Check the intended Worker, custom domain and its current deployment before publishing. Deploy with the same configuration. Open the public address without a session in Chrome and Safari. Exercise Record → Library → Record, reload, open About Recorder and check the narrow layout. On desktop Chrome run the two-source check from the Recorder directory with `node scripts/verify-browser-meeting.mjs <url> <new-output-directory>`. It requires local ffmpeg and ffprobe and uses a disposable browser profile. Compare the served files with the archive. Record any HTML added by the CDN separately from the original file hashes. Record the Worker version, commit, digest, browser results and review link.

After the Founder approves a particular Staging build **and authorizes its release**, select that exact archive and pass `production` to the same command. Save the output as `wrangler.production.json`. The Production Worker and hostname are separate. A newer Staging deployment can continue serving visitors while the approved archive is promoted. Repeat the public readback and browser checks on the Production hostname. For rollback, deploy the saved prior Production archive to the same Worker. For a first release with no prior version, withdraw only the new Production hostname if needed.

The release command is `npm run export:web`. To use a dedicated output folder, pass `-- --output-dir /path/to/site`. The command packages CAM++ and the lockfile-pinned sherpa-onnx WebAssembly runtime as same-origin static files. The model contains 28,281,139 bytes and is served in two pieces below 25 MiB. The browser verifies the original digest after joining the pieces. The 12,336,261-byte WebAssembly file and both model pieces are fetched when a user first requests voice analysis. Serve JavaScript with its JavaScript MIME type and WebAssembly as `application/wasm`.

For an offline build, set `RECORDER_LOCAL_VOICE_ASSETS` to the directory containing the qualified native `campplus.onnx`, or first run `node scripts/prepare-browser-voice.mjs /path/to/model-directory`. The command verifies the full digest and caches the model by digest for subsequent builds. An online release build can acquire the same checked public model. `RECORDER_BROWSER_VOICE_CACHE` overrides the local build cache. The site includes the model attribution and upstream Apache 2.0 and MIT notices under `/voice-assets/`. [Model publisher and license](https://www.modelscope.cn/api/v1/models/iic/speech_campplus_sv_zh-cn_16k-common) · [Sherpaw](https://github.com/moeru-ai/sherpaw) · [ONNX Runtime](https://github.com/microsoft/onnxruntime/blob/main/LICENSE)
