# Afterlight · 余晖

A driver waits at a light. Just as the car turns, the picture freezes. Drag across the screen and the camera leaves the car. A line of light connects the intersection to the last crossing.

![Sunset, a row of palms and tail lights in the generated city](preview.jpg)

Four cameras can describe a drive even when there is no GPS and the lenses do not share a single viewpoint. This example uses **time** to connect four views, a point cloud and a diagram. It works offline after the build. The city, traffic, speed curve, point samples, sounds and screenshots here are original procedural content.

## Play it

Use Node 24 and npm, and a browser with WebGL 2. From the repository root run

```sh
cd examples/afterlight
npm ci
npm run dev
```

Open the loopback address Vite prints. Choose **Play film**. Turn on **Sound** for a live synthesizer that responds to the drive. The film takes 46 seconds and the underlying fictional drive lasts 32 seconds. The edit holds time while the camera moves.

For a portable copy, run `npm run build` and open **dist/index.html** directly in Chrome. All runtime code, art and license notices travel in that one HTML file. No local server, maps, credentials or network access are needed to play it.

## Take the camera

At 00:18, drag to take over the orbit. Choose **Compare** and move the split across the shop windows. The parked structures line up. A passing car disappears because the point cloud samples static geometry. Choose **Orbit** to fly again, then **Film** to resume the cut.

![Drag the vertical divider between the rear view and its point samples](comparison.jpg)

| Control | What happens |
| --- | --- |
| Street · Four views | Drag to turn or select a direction. Four views shows all quadrants at the same time. |
| Point cloud | Choose a passage, drag to orbit, pinch or scroll to zoom. Reset restores the initial framing. Play loops the selected passage. |
| Route | Drag to rotate the diagram. The ribbon widens at speed and the warm light tracks distance traveled. |
| Space · arrows · restart | Play or pause, seek in time, or replay the current range. |
| M · F · Esc | Toggle sound, toggle full screen where supported, or return to the title after exiting full screen. |
| i | Toggle reduced motion. The initial choice follows the operating system. |

The street is a Three.js scene. [city.js](src/city.js) constructs it and deterministically samples 130,000 points. [model.js](src/model.js) maps film time to drive time. [world.js](src/world.js) moves the camera from its captured view to an invented orbit. [trace.js](src/trace.js) draws the route and [score.js](src/score.js) generates the sound. The diagram is fictional. There are no geographic coordinates.

## Use your own data locally

The [importer](scripts/pack.py) accepts **two precomputed rear-camera reconstructions** and one synchronized video. It expects a trusted local manifest. You supply the calibration, motion estimates, point clouds and speed readings. The example never attempts to recover GPS or infer a street address.

1. Create a dedicated data directory **outside the entire checkout**. Keep all inputs and exports there. Prepare four clips with the same start time, pixel aspect, 1280 × 1000 framing and duration. If needed, use [atlas.sh](scripts/atlas.sh) with FFmpeg and libx264. It preserves one optional audio stream from the front clip, resamples by timestamp to 30 fps and lays out front/right above rear/left at 960 × 750 per tile. Align different recording start times before running it.
2. Save a JSON manifest similar to the fictional example below. All input paths are relative to the manifest. Use one CSV header row, numeric values and comma separators.
3. Run the build and pack commands from this example. Use Python 3.12 with NumPy in a virtual environment. Replace the sample directory with your own.

```sh
D="$HOME/afterlight-input"
sh scripts/atlas.sh "$D/front.mp4" "$D/right.mp4" "$D/rear.mp4" "$D/left.mp4" "$D/views.mp4"
npm run build
python3.12 -m venv "$D/venv"
"$D/venv/bin/python" -m pip install numpy==2.5.5
"$D/venv/bin/python" scripts/pack.py "$D/manifest.json" "$D/player"
```

```json
{
  "duration": 80,
  "atlas": "views.mp4",
  "trace": "speed.csv",
  "views": [
    { "lens": [600, -0.11, 0.01], "up": [0, -1, 0], "poses": "a.csv", "layers": ["a-points.csv"] },
    { "lens": [600, -0.11, 0.01], "up": [0, -1, 0], "poses": "b.csv", "layers": ["b-points.csv"] }
  ]
}
```

| Field | Input contract |
| --- | --- |
| duration · trace | Seconds. Trace starts with elapsed seconds, speed in km/h, cumulative meters and diagram X and Y in meters. Supply increasing times and nondecreasing distance. |
| views · lens | Two chronological, disjoint passages inside the recording. Each lens has focal length in pixels at 1280 × 1000, then radial coefficients k1 and k2. The fixed principal point is (640, 500). |
| poses · up | At least three rows per passage. Use increasing seconds on the video timeline, camera center x,y,z and camera-to-world quaternion w,x,y,z. The camera looks down +Z with +X right and +Y down. Supply an optional world up vector in the same reconstruction frame. |
| layers | One or more XYZ and RGB tables in the same space as that passage's poses. The first six columns are x,y,z,r,g,b with 8-bit color values. Extra columns are ignored. |

Open `player/Afterlight.html` beside `player/views.mp4`. The packer replaces its generated HTML on each run. On the same filesystem it hard-links the proxy, so treat both video paths as read-only. Keep the HTML private too. It embeds the positions, times, colors and trace. Blurring plates, removing voices and clearing identifying overlays before sharing are separate editorial steps.

Each solve is scaled to distance traveled over its own time span. The importer stores signed centimeter offsets, discards points beyond 320 m on any local axis and shuffles samples deterministically for a lower draw count on small screens. Moving objects, featureless surfaces and hidden sides of buildings leave gaps. The two solves can have independent origins. An orbit is an artistic camera move. Lens boundaries are visible, and the route is a diagram without a verified map position.

## Verification

```sh
npm test
npm run check:browser
# Optional, after packing a local edition
node scripts/check.mjs "$D/player/Afterlight.html"
```

The browser test uses installed Chrome. Set `CHROME_BIN` to an alternate compatible executable if needed. The clean install, build, five model tests and Playwright checks ran on macOS with Node 24 and Chrome. Checks cover desktop and narrow layouts, landscape quadrant labels, pause, seek, orbit, compare, reset, keyboard controls, reduced motion, a simulated loss of WebGL 2 and unexpected HTTP requests. Both editions completed a timed playback and restart. The atlas helper was checked with four generated color clips and one output audio track.

Without WebGL 2, the route remains available. The recording edition can also play its video in 2D. On a slow GPU, use reduced motion or a smaller window. Mobile layout tests used browser viewports. Physical phones and headset playback were outside this test.

[Master issue #264](https://github.com/innosage-llc/innosage-labs/issues/264) · [MIT license](../../LICENSE) · [Examples index](../README.md)
