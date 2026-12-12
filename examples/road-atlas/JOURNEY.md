# Replay a drive in 3D

The optional [local solver](tools/reconstruct.py) writes RAT2. Its four-byte magic is followed by the 32-byte SHA-256 digest of Scene.mp4 and a RAT1 payload. This uses relative space, zero as a missing speed sentinel, one calibrated window and a ten-second time domain. The viewer checks the digest locally, hides metric labels and enables comparison only within the calibrated window. It never infers coordinates or links a new GPS track to the service.

For personal footage, follow [Build a private scene](MODEL.md). To make a sample without personal data, start with a generated dusk boulevard. All four cameras and the matching 3D samples come from one fictional scene. The generator needs Node 24 and FFmpeg with H.264 support. It runs locally, writes to a fresh directory under `.local` and prints the path. The first command is optional when you have your own clips.

```sh
node tools/sample-drive.js
npm start
```

In [the local atlas](http://127.0.0.1:8788/), choose **Open footage** and select the four MP4s together with **Boulevard.roadatlas**. Choose **Compare**, drag the divider and press **Fly out**. The image freezes while you rise above the same street. Drag to orbit, scroll to zoom and double-click to recenter. **Full route** lets you seek by position. **Look around** moves between four separate lenses. Try **Tile** to see all four at once.

| Key | Action |
| --- | --- |
| K | Play or pause the synchronized videos |
| 1–4 | Select a camera in the order shown |
| L, G, R | Look around, tile or return to the route |
| C | Compare, fly out or return to the camera when the selected section has calibration |
| H | Hide or restore the controls |
| Arrows, + and − | Rotate and zoom after focusing the 3D view |

Reduced motion skips the flight. Without WebGL, the local route, chart and videos still work. The map's solid sections have supplied bounds. Dashed links represent estimates. These designations come from the author of the file. A successful load establishes structural compatibility only.

## Use your own recordings

Clips must share a start time. The player uses the shortest duration. Include **Front**, **Right**, **Back** or **Rear**, and **Left** as separate words in four filenames to enable the draggable strip. Keep the seams visible because the fields of view and alignment can differ. Panorama mode is for a single stitched 2:1 recording.

Video alone supports private replay. Add a matching `.roadatlas` file to open a precomputed reconstruction. This example does not infer depth or camera geometry from an arbitrary video. Legacy RAT1 camera comparison requires a unique rear view, matching aspect ratio and a complete fitted interval. RAT1 cannot verify that two inputs actually correspond. RAT2 requires one exact clip. Check the scene before interpreting any alignment. Moving objects, reflections, weak texture, unobserved regions, timing errors and drift can leave holes or misplaced points.

To add location later, choose **Full route → Add GPS**. Load a WGS84 CSV or JSON with elapsed seconds and `t,lat,lon`, or supply the video start timestamp including time zone for an absolute GPX track. An offset of +1 moves a fix one second later in playback. **GPS chart** is a separate north-up plot. **Local route** keeps the original reconstruction unchanged. Markers use the last recorded fix inside a continuous segment and display its sample time. The chart leaves gaps between segments, across intervals over ten seconds and outside track coverage. GPS stays in memory until closing this replay or removing it. Only use it in a private setting. For a persistent observation on the shared map, use the pilot's separate drive editor and review flow.

## Pack a reconstruction

Keep all inputs and results private. Even an unlocated point set can be identifiable. From this directory, place your own files in `.local` and run the following. The tool refuses to replace an existing output.

```sh
node tools/pack-journey.js .local/route.json .local/drive.roadatlas .local/points.bin
```

Omit the last argument for a route-only file. A minimal JSON document for a 12-second constant speed example is shown below.

```json
{
  "route": [
    {"t":0,"x":0,"y":0,"z":1.6,"speed":18,"distance":0,"heading":0},
    {"t":12,"x":0,"y":60,"z":1.6,"speed":18,"distance":60,"heading":0}
  ],
  "segments": []
}
```

- Use increasing video time in seconds, local XYZ in metres with Z up, speed in km/h and nondecreasing cumulative distance in metres. Heading is unwrapped degrees from +Y toward −X. The first and last times must match the clip endpoints within 0.25 s. Up to 65,536 samples, 24 hours, 500 km/h and 1,000,000 m are accepted.
- Each primary segment has `start` and `end` in seconds. Sections must be ordered and nonoverlapping. Use at most 2,048. Omit unsupported stretches.
- For a fitted segment, also supply `f,cx,cy,aspect,k1,k2`. Normalize focal length and principal X by image width, principal Y by image height, and use width divided by height for aspect. Radial projection scales the normalized ray by `1 + k1*r² + k2*r⁴`. Use the rear optical center as XYZ and include unit vectors `rx,ry,rz` and `fx,fy,fz` for camera right and forward on every sample in that section, including exact start and end samples. The axes must be perpendicular and continuous. The [synthetic generator](tools/sample-drive.js) demonstrates the convention.
- The optional points file contains up to four million consecutive 16-byte records. Each holds three little-endian float32 coordinates followed by four uint8 bytes in red, green, blue, opacity order. Use the same local frame. Zero opacity is invisible. A PLY header is incompatible.
- The packer writes the four ASCII bytes `RAT1`, the padded JSON byte length as a little-endian unsigned 32-bit integer, the UTF-8 JSON padded with spaces to a multiple of four bytes (up to 8 MiB), then the points. [The reader](public/journey-data.js) rejects extra fields and invalid coordinates. Store GPS separately. Never put credentials, absolute timestamps, locations, file paths or identifiers into the route data.

The playback code creates no account, upload, shared pin or training dataset. Reuse across contributors requires rights, redaction, independent alignment checks and review. The generated street is suitable for testing the controls and projection conventions. It provides no evidence about a real road.
