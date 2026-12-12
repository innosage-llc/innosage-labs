# Road Atlas · Start here on Mac Studio

[Viewer issue #271](https://github.com/innosage-llc/innosage-labs/issues/271) · [Viewer PR #272](https://github.com/innosage-llc/innosage-labs/pull/272) · [Pilot issue #267](https://github.com/innosage-llc/innosage-labs/issues/267) · [Pilot PR #270](https://github.com/innosage-llc/innosage-labs/pull/270)

## Copy into a new Codex chat

> Continue the Road Atlas P0 immersive viewer in innosage-llc/innosage-labs. Read issue #271, draft PR #272 on codex/road-atlas-immersion and the latest PR description and comments first. Read examples/road-atlas/MAC-STUDIO.md, README.md, OPERATIONS.md and the repository contribution rules. Inspect the existing checkout, worktrees, branch tips and open PRs. Use the current remote head for codex/road-atlas-immersion. Reuse its branch and PR. If absent locally, fetch it or clone the repo into a fresh directory. Preserve unrelated work and coordinate with any open session before pushing. Do not assume main contains the pilot. If #270 has been merged, compare the histories and follow the stacking notes below.
>
> Work autonomously on the remaining acceptance checks in #271. Run the local app and inspect Sora Crossing from the globe through the street-level illustrated journey. Check the same-camera dusk/rain wipe, atmospheric sound, elevated camera, keyboard, touch, reduced motion, repeated exit/re-entry and guest local multi-camera and panorama playback. Run node tools/sample-drive.js and use all five generated files to test the 3D route, camera comparison, lift, four-lens strip, GPS gaps and removal in JOURNEY.md. Improve the largest visible friction first. Test light and dark visits and one-visit places. Measure real frame pacing and input responsiveness on this Mac Studio. Include reproducible measurements and screenshots with generated content only. Preserve reviewed contributions, late GPS, privacy, withdrawals and the existing tests. Keep procedural geometry clearly labeled. Fix regressions, run all documented checks and inspect the diff for private data. Commit and push focused changes to the existing PR and update #271 with evidence, open risks and the next field test. No public deployment or merge is requested by this handoff.
>
> Use synthetic examples first. Never publish camera footage, tracks, credentials, drive fingerprints or host-specific paths. There is no need to sign in to the hosted instance. If private camera files are missing from the Mac Studio, continue with generated fixtures. Use any available originals only on loopback with no remote requests. Do not copy production credentials, pilot records, or local databases across devices.

## Fresh checkout

Run this in a new empty parent directory if you have no existing clone. Use the GitHub account already authenticated on the Mac Studio. The branch is the source of truth, including pending review changes.

```sh
gh repo clone innosage-llc/innosage-labs -- --branch codex/road-atlas-immersion
cd innosage-labs/examples/road-atlas
node --version
npm ci
npm test
npm run check:browser
npm run check:immersion
node src/bundle.js
npm start
```

Node 24, Chrome and FFmpeg with H.264 are the tested stack. See the README for overrides. Open [the loopback app](http://127.0.0.1:8788/). The demo uses fictional visits without a login. Run the browser suite in a disposable environment. It starts an isolated server and never needs the live pilot. To verify packaging run `node src/bundle.js` and check only approved client files entered `.local/build/assets.js`.

## First minute and remaining checks

Without signing in, select **Sora Crossing → Enter the street → Split visits**. Slide from dry dusk into rain while following the same camera. Pause, drag to look, scrub, switch to **Aerial view** and recenter. Turn on sound, background the tab, return and exit. Try **Open footage** from the globe. The WebGL street and the 2D fallback are original illustrations. Only local replay displays actual camera imagery.

For a reproducible drive, run `node tools/sample-drive.js` in this example directory. Open all five files from the printed directory together. Choose **Compare**, move the divider, **Fly out**, drag to orbit, **Look around**, then **Route → Full route**. Follow [JOURNEY.md](JOURNEY.md) to test local GPS with a disposable track. The guest chart is session-only. An existing 3D reconstruction needs an externally prepared file. A real recording is unnecessary for the test.

The handoff includes a working street and guest player. The browser checks cover desktop WebGL, emulated mobile with reduced motion and WebGL disabled, a four-clip seek and camera switch, and the multi-account pilot. A separate preview exercised a narrow WebGL viewport. The automated checks cannot establish GPU performance on Mac Studio, sustained camera sync, sound quality or usability on physical touch devices.

On Mac Studio, use a visible, hardware-accelerated browser. Record the browser, viewport, pixel ratio, refresh rate and renderer. Compare single and split views over the same 24-second trip after warm-up. Record median and p95 frame intervals, stalls over 50 ms and any visible lag during a wipe. Repeat after tuning. Try a generated stitched 2:1 clip separately. Capture review images only with fictional visits. Report missing hardware or field coverage explicitly.

## Stacking and data boundaries

The viewer starts at pilot commit `f3a01a3604b183d0a6a1b175f23c1a45442ccfdb`. While #270 is open the target is `codex/road-atlas`. Inspect `git diff origin/codex/road-atlas...HEAD` from the repository root. If the base was squash-merged, identify the viewer-only commits after that base and check for overlapping work before retargeting. Preserve the PR and the existing history wherever possible. Never force-push over another person's work.

The hosted pilot, the Git branch, and each local SQLite store have separate lifecycles. Git transfers the public code and tests. Real recordings, the earlier private Blender project, reviewer key, session cookies and location sidecars stay on their original device. Existing camera footage consists of separate co-starting views. A single stitched equirectangular 2:1 clip exercises a different path.
