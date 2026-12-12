# Road Atlas

How visible is a crossing at dusk, in rain, or from the opposite approach? A first drive creates a baseline. A second contributor can supply the missing perspective. Road Atlas keeps both observations visible even when they disagree.

[Master issue and roadmap](https://github.com/innosage-llc/innosage-labs/issues/267) · [Viewer milestone](https://github.com/innosage-llc/innosage-labs/issues/271) · [Mac Studio handoff](MAC-STUDIO.md) · [Field guide](FIELD-GUIDE.md) · [Operator runbook](OPERATIONS.md)

## Try the atlas

Use Node.js 24 and a recent desktop browser. The loopback app has no runtime packages or remote map dependencies.

```sh
cd examples/road-atlas
npm start
```

Open [the local atlas](http://127.0.0.1:8788/). Choose **Sora Crossing** and select **Enter the street**. Drag to look around and try **Split visits** to slide from a dry evening into a rainy night. Both dates share one camera. Pause and scrub the 24-second trip, switch to **Aerial view**, or opt in to sound. Reduced motion starts the trip paused. A 2D comparison is available without WebGL. Return to the globe and select **Compare** to read the reports.

For a private replay without signing in, select **Open footage**. Open up to four co-starting clips, switch cameras or show them together. A single stitched 2:1 clip supports panoramic viewing. Playback stays in the browser and creates no atlas record.

For a working **3D replay** without private inputs, run `node tools/sample-drive.js` with FFmpeg installed. In **Open footage**, select all five generated files. Choose **Compare → Fly out**, orbit the street, then try **Full route → Add GPS**. [Replay guide and file format](JOURNEY.md) explains calibration, sample generation, local GPS and how to package an existing reconstruction.

The eight examples and their 15 visits are fictional. Every landscape is an illustration. The skyline responds to the selected frame's brightness profile. Weather and lighting follow the report.

For your own database, use **Join pilot** with the one-time code in `.local/first-reviewer.txt`. Keep your new access key in a password manager. The empty pilot is intentional. Under **Review**, invite a contributor and open the site in a separate browser profile. Use that invitation to create the second account. Use the contributor to submit a drive, then the reviewer to approve it. The contributor should see the first pin after refreshing. Each participant needs their own account.

Restart with `npm start` in the same directory to keep the records. Localhost is for testing on one machine. A group on different devices needs one shared HTTPS service, as described in [Operations](OPERATIONS.md).

## What a drive contributes

| Stage | On the contributor's device | In the service |
| --- | --- | --- |
| Inspect | Preview 1–4 simultaneous views. A stitched 2:1 video can use interactive perspective mode. Scrub to the moment of interest. | No video, frames, audio or file names |
| Save privately | Select the day, visibility, approach and conditions. Location may be unknown. | Account, private drive fingerprint, duration, view count, elapsed moment and a versioned record with a 32-value brightness profile |
| Place | Read GPS locally or choose a manual location. Confirm a place before sending it. | Day and a label with coordinates rounded to 0.01°, or an explicit existing place ID |
| Submit | Confirm rights to share the structured data and profile under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). | Another reviewer sees the proposed shared fields. Neither the queue nor the shared map exposes drive IDs, elapsed times, raw GPS or access keys. |
| Revisit | Copy a place link for other members. Choose **Revisit this place** on a different drive. | One history per explicit place. Each drive has at most one current observation per place. |
| Correct or leave | Edit metadata without reopening clips. Use **History** to start from a prior version. | The previous approved version stays live through edits. Approval replaces it. Owner withdrawal deletes revisions and removes the visit from future exports. |

## Reproduce the checks

Install the pinned **test** dependencies. For the browser test, install Chrome and FFmpeg with H.264 encoding on the command path. You can also specify `BROWSER_EXECUTABLE`, `BROWSER_CHANNEL` or `FFMPEG`.

```sh
npm ci
npm test
npm run check:browser
npm run check:immersion
```

The test suite uses generated fixtures, throwaway SQLite files and an isolated Worker emulator. The browser test uses two contributors, a reviewer and a mobile viewport. It creates its own silent videos, verifies private save and late GPX, rejects a duplicate across accounts, compares two reports, downloads JSON, restores an earlier record, withdraws a visit and checks the resulting export and access controls.

The immersion check opens generated clips and a matching 3D route as a guest. It exercises four-lens dragging, the rear camera comparison and flight, GPS gaps and removal, malformed input recovery, seeking, camera switching and object URL cleanup. It blocks writes and external requests. It exercises street controls and re-entry with desktop WebGL and the illustrated fallback in an emulated phone viewport with reduced motion.

The checks run on macOS ARM64 with Node 24. A separate manual check exercised a generated 2:1 video, touch rotation, seeking and flat fallback without WebGL. The remote smoke test used a temporary synthetic private record. No real field revisit or other browser engine has been validated.

## Scope and limitations

- The private editor assumes co-starting clips. It does not stitch cameras or infer calibration. Video codecs depend on the browser and operating system. Try H.264 MP4 if a clip fails to decode.
- Sampling up to five 64 KiB regions per clip detects many accidental duplicates independent of selection order. A different camera subset, crop or transcode may look new. The service cannot prove a report is true or that two accounts represent two independent drivers.
- No street-level map matching, real-time warnings, visual redaction, shared source video, shared 3D reconstruction or ML dataset release is included. Coarse coordinates, dates, aliases and labels can still reveal sensitive information. Private saves are server records readable by the operator.
- The single atlas and full snapshot reads are intended for a small invited cohort. The runbook covers operational boundaries. Review reports after parking. Never guide a vehicle from these records.

## Source and credits

This directory is the canonical implementation. [Browser editor](public/editor.js) and [GPS parser](public/locate.js) process inputs locally. [Globe](public/globe.js) projects [Natural Earth 1:110m land](https://www.naturalearthdata.com/downloads/110m-physical-vectors/110m-land/) from the bundled [public-domain](https://www.naturalearthdata.com/about/terms-of-use/) GeoJSON. The [illustration and aggregation code](public/visits.js) has no rendering dependencies. [Domain logic](src/atlas.js) runs on both a [Node loopback server](src/local.js) and a [Cloudflare Worker](src/worker.js).

Original code is covered by the [repository MIT license](../../LICENSE). The content license on submitted reports is separate. No contributor media is included in this repository.
