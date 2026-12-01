# Recorder Web releases

Anyone can open the [experimental Staging workspace](https://recorder-staging.innosage.co/) or its [About page](https://recorder-staging.innosage.co/about/). Changes arrive here first. Production uses a separate static-assets Worker at `recorder.innosage.co` when the Founder authorizes a release. Both serve the same browser features and use ordinary anonymous HTTPS. The browser workspace stores meeting audio locally in its own origin. Android and iOS also support import and transcription.

For a headset meeting, choose the headset as both the input and output in system or browser sound settings. Open Record in desktop Chrome and choose the meeting tab with **Share tab audio** enabled. For a meeting in another desktop app, use a screen or window only if the browser offers an audio option for it. Allow the microphone. Stop and open Library to play or download the audio. The sharing picker authorizes the source. Recorder immediately releases its picture track and encodes only shared sound and the microphone. Keep the Recorder tab open until the save finishes.

Build a clean merged Labs commit on Mac Studio with the locked dependencies, the Recorder tests, the TypeScript check and the production Expo web export. Save the exported files in a new release-specific `site/` directory. Use `artifact(site)` from `scripts/recorder-gate/core.mjs` to create `manifest.json` beside it with the full source `commit`, aggregate `sha256` and ordered `files`. Preserve the archived site, manifest and successful browser check for every reviewed build. Only the contents of `site/` are public.

From the Labs repository, use the commit and digest recorded for the build under review. The following command checks every file and emits configuration for that archive. Put the configuration beside the manifest so Wrangler resolves `./site` correctly.

```sh
node scripts/recorder-gate/web-release-config.mjs staging "$archive" "$commit" "$digest" > "$archive/wrangler.staging.json" &&
  wrangler deploy --dry-run --config "$archive/wrangler.staging.json"
```

Check the intended Worker, custom domain and its current deployment before publishing. Deploy with the same configuration. Open the public address without a session in Chrome and Safari. Exercise Record → Library → Record, reload, open About Recorder and check the narrow layout. On desktop Chrome run the two-source check from the Recorder directory with `node scripts/verify-browser-meeting.mjs <url> <new-output-directory>`. It requires local ffmpeg and ffprobe and uses a disposable browser profile. Compare the served files with the archive. Record any HTML added by the CDN separately from the original file hashes. Record the Worker version, commit, digest, browser results and review link.

After the Founder approves a particular Staging build **and authorizes its release**, select that exact archive and pass `production` to the same command. Save the output as `wrangler.production.json`. The Production Worker and hostname are separate. A newer Staging deployment can continue serving visitors while the approved archive is promoted. Repeat the public readback and browser checks on the Production hostname. For rollback, deploy the saved prior Production archive to the same Worker. For a first release with no prior version, withdraw only the new Production hostname if needed.
