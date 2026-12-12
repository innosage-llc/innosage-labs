# Road Atlas · Start here on Mac Studio

[Viewer issue #271](https://github.com/innosage-llc/innosage-labs/issues/271) · [Viewer PR #272](https://github.com/innosage-llc/innosage-labs/pull/272) · [Pilot issue #267](https://github.com/innosage-llc/innosage-labs/issues/267) · [Pilot PR #270](https://github.com/innosage-llc/innosage-labs/pull/270)

## Copy into a new Codex chat

> Continue Road Atlas in innosage-llc/innosage-labs from the current main branch. Read the project README, MODEL.md, OPERATIONS.md, issues #267 and #271 and the repository contribution rules. Verify a fresh checkout with the synthetic exercise and npm run check:release, then the optional CPU solver test. Check desktop rendering, keyboard operation, reduced motion and the example 3D grid. Measure frame pacing on this computer. Verify pairing, camera alignment and withdrawal with disposable generated data. Use other footage only when explicitly selected. Keep personal media, file paths, credentials and records private. Report evidence, uncertainty and the next external test. Do not enroll or deploy from this handoff.

## Fresh checkout

Use a fresh directory. No GitHub account is needed to clone main.

```sh
git clone --depth 1 --filter=blob:none --sparse https://github.com/innosage-llc/innosage-labs.git
cd innosage-labs
git sparse-checkout set examples/road-atlas
cd examples/road-atlas
node --version
npm ci
npm run check:release
npm start
```

See [the model guide](MODEL.md) for the optional solver.

Node 24, Chrome and FFmpeg with H.264 are the tested stack. See the README for overrides. Open [the loopback app](http://127.0.0.1:8788/). The demo uses fictional visits without a login. Run the browser suite in a disposable environment. It starts an isolated server and never needs the live pilot. To verify packaging run `node src/bundle.js` and check only approved client files entered `.local/build/assets.js`.

## First minute and remaining checks

Without signing in, select **Sora Crossing → Enter the street → Split visits**. Slide from dry dusk into rain while following the same camera. Pause, drag to look, scrub, switch to **Aerial view** and recenter. Turn on sound, background the tab, return and exit. Try **Open footage** from the globe. The WebGL street and the 2D fallback are original illustrations. Only local replay displays actual camera imagery.

For a reproducible drive, run `node tools/sample-drive.js` in this example directory. Open all five files from the printed directory together. Choose **Compare**, move the divider, **Fly out**, drag to orbit, **Look around**, then **Route → Full route**. Follow [JOURNEY.md](JOURNEY.md) to test local GPS with a disposable track. The guest chart is session-only. The optional ten-second solver generates a matching pair from one exported view. A real recording is unnecessary for the test.

The handoff includes a working street and guest player. The browser checks cover desktop WebGL, emulated mobile with reduced motion and WebGL disabled, a four-clip seek and camera switch, and the multi-account pilot. A separate preview exercised a narrow WebGL viewport. The automated checks cannot establish GPU performance on Mac Studio, sustained camera sync, sound quality or usability on physical touch devices.

On Mac Studio, use a visible, hardware-accelerated browser. Record the browser, viewport, pixel ratio, refresh rate and renderer. Compare single and split views over the same 24-second trip after warm-up. Record median and p95 frame intervals, stalls over 50 ms and any visible lag during a wipe. Repeat after tuning. Try a generated stitched 2:1 clip separately. Capture review images only with fictional visits. Report missing hardware or field coverage explicitly.

## Data boundaries

The original two pilot PRs are on main. Use a new topic branch for new changes. The hosted pilot, the Git branch, and each local SQLite store have separate lifecycles. Git transfers the public code and tests. Real recordings, the earlier private Blender project, reviewer key, session cookies and location sidecars stay on their original device. Existing camera footage consists of separate co-starting views. A single stitched equirectangular 2:1 clip exercises a different path.
