# Road Atlas

[**Explore dusk and rain in one street ↗**](https://road-atlas-pilot.innosage-draft.workers.dev/#tour) · [Open my footage privately](https://road-atlas-pilot.innosage-draft.workers.dev/#open) · [Join with an invitation](https://road-atlas-pilot.innosage-draft.workers.dev/#join) · [中文指南](README.zh-CN.md)

Start on a desktop and drag the divider. **Try my footage** opens local playback. A stitched 2:1 panorama supports looking around. Four separate lenses stay separate. Your videos stay on your device. The guided street is fictional. [First contribution and invitations](INVITE.md).

**Build a 3D scene from your video.** [Rotate an example grid](https://road-atlas-pilot.innosage-draft.workers.dev/#shape) or [try the local ten-second solver](MODEL.md). Keep the full-color result on your computer. If you choose, let another driver explore a coarse, texture-free version attached to an approved visit. The report and grid each need separate consent and review.

[**Switch between two drives ↗**](https://road-atlas-pilot.innosage-draft.workers.dev/#routes) · Follow the mint line, tap the amber line or press **S** to change perspectives at the same percentage. The three links are fictional. Use **Open local videos** to try two of your own clips without signing in. [How the GPS rules work](#two-drives-one-player).

### Run your own copy

Use Node 24. No build or package install is needed to explore. Use a new folder.

```sh
git clone --depth 1 --filter=blob:none --sparse https://github.com/innosage-llc/innosage-labs.git
cd innosage-labs
git sparse-checkout set examples/road-atlas
cd examples/road-atlas
npm start
```

Open [the local tour](http://127.0.0.1:8788/#tour). This is a separate practice database. To contribute to the group, use the [shared pilot](https://road-atlas-pilot.innosage-draft.workers.dev/#join).

**Can you spot the same crossing three times?** The front camera sees it first. The side camera catches the edge. A moment later, the stripes appear behind you. Turn your own recording into a private replay, then decide whether to help another person see how a place changes.

[**Download the offline exercise**](sample/first-drive.zip) · [Use your own agent](#try-it-with-your-own-agent) · [中文上手](README.zh-CN.md) · [Contributor stories and research](PRODUCT.md)

[![Two rows of fictional road imagery. At 3.3 seconds only the front camera shows a crosswalk. Comparing the right view at 4.1 and the rear at 4.7 reveals the same stripes.](sample/crossing.jpg)](sample/first-drive.zip)

## Two drives, one player

Open [Neighbor drives locally](http://127.0.0.1:8788/#routes) after startup or [try the shared player](https://road-atlas-pilot.innosage-draft.workers.dev/#routes). Click **Next link** to move to another drive, drag the scene to look around and scrub to replay. **Open local videos** replaces the selected card with one clip, or both cards with two clips. Use one camera or stitched panorama per drive. Pairing matches playback progress. It says nothing about physical proximity, simultaneous capture or driving speed.

| What you have | What appears |
| --- | --- |
| No supplied positions | Two illustrative routes and three switches. The layout has no coordinates. Guests see labeled examples. Members see reviewed contributions with fictional stand-ins for missing slots. |
| One timed track | Select the corresponding card, choose **+ GPS** and load a [GPX, CSV or JSON file](FIELD-GUIDE.md#attaching-gps). Only that route appears on the north-up plot. The other clip remains playable off the plot. |
| Two timed tracks | Both share one projection at their recorded positions, even across long distances. Tap a sample to jump to its time. Coincident tracks stay coincident. Use A or B to change the foreground. |
| Bad timing, missing coverage or telemetry markers | Correct the file or alignment. No simulated fallback. The player checks common MP4 and MOV markers locally. Some devices use proprietary tags. Export timed GPS separately if available. A location tag alone cannot define a route. |

Local playback never submits footage, tracks or playback positions. **Contribute A** or **Contribute B** opens the selected video and timing in the editor. Check the selected moment before saving. Reopen all simultaneous cameras together via **Add drive** if this clip belongs to a multi-camera set. To build the shared collection, use **Add drive → Use simulated route** only for an unlocated drive. Review the fields and consent before submitting. An independent reviewer can approve one neighbor per drive. Other members see an illustration informed by the report and brightness profile. They can open a separately approved 3D grid. No simulated report enters the globe, place exports or revisit counts. **My drives → Edit / add GPS** replaces the simulation with a separately reviewed location. See the [field guide](FIELD-GUIDE.md#simulated-neighbors) for withdrawal rules.

For an optional private, single-file replay, use two MP4s up to 64 MiB each. Append `--same-drive` for excerpts of one trip. The HTML contains both clips, including sound and metadata if present. Keep it private.

```sh
mkdir -p .local
node tools/route-view.js --a first.mp4 --b second.mp4 --output .local/pair.private.html
```

## Start without an account

1. On GitHub, open [first-drive.zip](sample/first-drive.zip), select **Download raw file** and extract all files together. Open **index.html** on a desktop. The 2.1 MiB exercise works offline with an H.264-capable browser. No terminal, invite, GPS or personal footage needed.
2. At **3.3 s**, look from the front to the rear. Select **Reveal the crossing**. The right view moves to **4.1 s** and the rear to **4.7 s**. These times only apply to this fictional street. Select **Same time** to put every camera on one clock again.
3. Pick **Crosswalk → Save private bookmark**. The small JSON remembers one moment, the feature and a fingerprint of these four videos. Keep it private. Try the handoff on a disposable local atlas only. The exercise represents one pass and contributes no real map data.
4. **Open my footage** lets you select one to four existing clips directly in this offline page. No tools required if the browser can decode them. For one stitched 2:1 file try **360° view**. Use **Back to sample** to release the selected files and restore the example. No uploads occur. Use the agent path below for a saved preview or a codec the browser cannot open.

## Try it with your own agent

Paste this into a local coding agent. You can start without a recording. Choose the source through a local file picker if you prefer to keep its path out of chat.

```text
Help me try Road Atlas. Use the Road Atlas checkout attached to this workspace if available. Otherwise clone https://github.com/innosage-llc/innosage-labs.git from main into a fresh directory. Read examples/road-atlas/README.md and examples/road-atlas/FIRST-DRIVE.md. Work only in that example and the single recording I explicitly choose. Use the included fictional exercise first. Give me its local index.html link and explain what Reveal the crossing shows. Check Node and FFmpeg. If I supply footage, run the local first-drive tool on one take. If paths are private, help me use Open my footage myself. Keep source pixels, paths and metadata out of chat and remote services. Do not use cloud vision or upload, commit, enroll, save to a service or submit anything. Verify the output locally and give me the link to my private replay. Help me find one detail, save a private bookmark and understand the two optional ways to contribute. Stop before sharing.
```

A local agent can still send commands and tool outputs to its provider. Use the [manual commands](FIRST-DRIVE.md#bring-one-recording) yourself if file paths or logs are sensitive. The preview tool uses local FFmpeg. It does not send recordings to a model.

## Make a reusable preview

For a preview you can reopen without choosing the source again, use Node 24, FFmpeg and ffprobe. The preview needs no runtime package install. Run from this example directory.

```sh
node tools/first-drive.js --check
node tools/first-drive.js --demo
```

Then choose **one** of the following. Replace the path with your local selection. Put originals outside Git.

| Your recording | Command |
| --- | --- |
| A folder of 1–4 co-starting clips | `node tools/first-drive.js "/path/to/one-take"` |
| One stitched equirectangular 2:1 file | `node tools/first-drive.js --panorama "/path/to/stitched.mp4"` |
| A moment you already remember | `node tools/first-drive.js --at 42.5 "/path/to/front.mp4" "/path/to/rear.mp4"` |

Open the printed **.local/field-…/index.html**. The tool makes a silent preview up to 30 seconds long with nine thumbnails per view. **Follow a detail** lets you scrub each view independently. Pick one useful time and feature. The bookmark uses the original timeline even if the preview starts halfway through. GPS can come later. This step does not reconstruct a 3D route or detect crossings automatically.

## Make one useful contribution

| What you want to do | How someone benefits |
| --- | --- |
| **Help without an invitation** | Check the preview. Pick **My result**, inspect the small JSON and choose **Save feedback draft**. [Report a camera or playback issue](FIRST-DRIVE.md#help-without-an-invitation) with the reviewed fields or a synthetic test. Never post videos, private bookmarks, tracks or logs. |
| **Fill a missing view in an invited atlas** | Open the place list and filter **What could my recording add?** Check for missing night or rain views, another contributor, or a disagreement. Use **Revisit this place** only for a place you can identify. Otherwise use **Add drive**. Choose your original clips and **Load a local bookmark**. Check the frame and claim before sending. |
| **Add GPS or correct a record later** | Choose **Place later → Save privately** for an unplaced observation on the pilot server. Reopen **My drives** and add a GPX, CSV or JSON track, choose an existing place or place it manually. A reviewer must approve changes before they appear on the map. |

**Private preview** stays on this computer. **Save privately** creates a server record visible to the operator. **Submit for review** asks to share structured fields and a brightness profile under CC BY 4.0. The pilot is invite-only. A fresh local atlas has its own database. Running the example does not join a global service.

[First drive and troubleshooting](FIRST-DRIVE.md) · [Field guide](FIELD-GUIDE.md) · [Operator runbook](OPERATIONS.md) · [Master issue](https://github.com/innosage-llc/innosage-labs/issues/267) · [Viewer milestone](https://github.com/innosage-llc/innosage-labs/issues/271) · [Project handoff](MAC-STUDIO.md)

## Try the atlas

Use Node.js 24 and a recent desktop browser. The loopback app has no runtime packages or remote map dependencies.

```sh
cd examples/road-atlas
npm start
```

Open [the local atlas](http://127.0.0.1:8788/). Choose **Sora Crossing** and select **Enter the street**. Drag to look around and try **Split visits** to slide from a dry evening into a rainy night. Both dates share one camera. Pause and scrub the 24-second trip, switch to **Aerial view**, or opt in to sound. Reduced motion starts the trip paused. A 2D comparison is available without WebGL. Return to the globe and select **Compare** to read the reports.

For a private replay without signing in, select **Open footage**. Open up to four co-starting clips, switch cameras or show them together. A single stitched 2:1 clip supports panoramic viewing. Use **Bookmark** to save the current elapsed time and a feature locally. Playback creates no atlas record.

For a working **3D replay** without private inputs, run `node tools/sample-drive.js` with FFmpeg installed. In **Open footage**, select all five generated files. Choose **Compare → Fly out**, orbit the street, then try **Full route → Add GPS**. [Replay guide and file format](JOURNEY.md) explains calibration, sample generation, local GPS and how to package an existing reconstruction.

The eight examples and their 15 visits are fictional. Every landscape is an illustration. The skyline responds to the selected frame's brightness profile. Weather and lighting follow the report.

For your own database, use **Join pilot** with the one-time code in `.local/first-reviewer.txt`. Keep your new access key in a password manager. The empty pilot is intentional. Under **Review**, invite a contributor and open the site in a separate browser profile. Use that invitation to create the second account. Use the contributor to submit a drive, then the reviewer to approve it. The contributor should see the first pin after refreshing. Each participant needs their own account.

Restart with `npm start` in the same directory to keep the records. Localhost is for testing on one machine. A group on different devices needs one shared HTTPS service, as described in [Operations](OPERATIONS.md).

## What a drive contributes

| Stage | On the contributor's device | In the service |
| --- | --- | --- |
| Inspect | Preview 1–4 simultaneous views. A stitched 2:1 video can use interactive perspective mode. Scrub to the moment of interest. | No video, frames, audio or file names |
| Save privately | Select the day, visibility, approach and conditions. Location may be unknown. | Account, private drive fingerprint, duration, view count, elapsed moment and a versioned record with a 32-value brightness profile |
| Simulated neighbor | Opt into a fictional pairing when location is unknown. | One reviewed report per drive, with a null place and no coordinates. |
| Place | Read GPS locally or choose a manual location. Confirm a place before sending it. | Day and a label with coordinates rounded to 0.01°, or an explicit existing place ID |
| Submit | Confirm rights to share the structured data and profile under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). | Another reviewer sees the proposed shared fields. Neither the queue nor the shared map exposes drive IDs, elapsed times, raw GPS or access keys. |
| Revisit | Copy a place link for other members. Choose **Revisit this place** on a different drive. | One history per explicit place. Each drive has at most one current observation per place. |
| Offer a 3D scene | Build and inspect a private clip. After report approval, choose **My drives → Add 3D**. | Only an approved coarse grid is available for member viewing. Exports exclude the grid. [Review and removal](MODEL.md#offer-only-a-coarse-grid) |
| Correct or leave | Edit metadata without reopening clips. Use **History** to start from a prior version. | Previously approved pins stay live through edits. Saving GPS retires simulations immediately. Approval replaces it. Owner withdrawal deletes revisions and removes the visit from future exports. |

## Reproduce the checks

Run `npm ci` and `npm run check:release` in a clean checkout for the checks below, relative documentation links, known private markers and the Worker bundle. Run `npm run check:model` separately after [solver setup](MODEL.md#set-up-once).

Install the pinned **test** dependencies. For the browser test, install Chrome and FFmpeg with H.264 encoding on the command path. You can also specify `BROWSER_EXECUTABLE`, `BROWSER_CHANNEL` or `FFMPEG`.

```sh
npm ci
npm test
npm run check:sample
npm run check:first-drive
npm run check:browser
npm run check:immersion
```

The sample check uses `unzip` to verify the included template files and the bookmark against the videos inside the download. The first-drive check builds a disposable fixture project. It checks one clip, a stitched-format test pattern and four generated cameras. It verifies silent H.264 output, sample times and removal of known test metadata. Run these checks without installing test dependencies if you are only trying the preview.

The test suite uses generated fixtures, throwaway SQLite files and an isolated Worker emulator. The browser test uses two contributors, a reviewer and a mobile viewport. It creates its own silent videos, verifies private save and late GPX, rejects a duplicate across accounts, compares two reports, downloads JSON, restores an earlier record, withdraws a visit and checks the resulting export and access controls.

The immersion check covers switching paired videos, one or two GPS feeds, invalid tracks, gaps, exact fix selection and local media cleanup. It opens generated clips and a matching 3D route as a guest. It exercises four-lens dragging, the rear camera comparison and flight, GPS gaps and removal, malformed input recovery, seeking, camera switching and object URL cleanup. It blocks writes and external requests. It exercises street controls and re-entry with desktop WebGL and the illustrated fallback in an emulated phone viewport with reduced motion.

The original pilot and immersion checks ran on macOS ARM64 with Node 24. The scene checks cover a separate author and reviewer, a member in a mobile viewport, clip mismatch, model flight and an offline viewer using synthetic media. A separate manual check exercised a generated 2:1 video, touch rotation, seeking and flat fallback without WebGL. The remote smoke test used a temporary synthetic private record. No real field revisit or other browser engine has been validated.

## Scope and limitations

- The private editor assumes co-starting clips. It does not stitch cameras or infer calibration. Video codecs depend on the browser and operating system. Try H.264 MP4 if a clip fails to decode.
- Sampling up to five 64 KiB regions per clip detects many accidental duplicates independent of selection order. A different camera subset, crop or transcode may look new. The service cannot prove a report is true or that two accounts represent two independent drivers.
- No street-level map matching, real-time warnings, visual redaction, shared source video, joint multi-drive reconstruction or ML dataset release is included. Coarse coordinates, dates, aliases and labels can still reveal sensitive information. Private saves are server records readable by the operator.
- The single atlas and full snapshot reads are intended for a small invited cohort. The runbook covers operational boundaries. Review reports after parking. Never guide a vehicle from these records.

## Source and credits

This directory is the canonical implementation. [Browser editor](public/editor.js) and [GPS parser](public/locate.js) process inputs locally. [Globe](public/globe.js) projects [Natural Earth 1:110m land](https://www.naturalearthdata.com/downloads/110m-physical-vectors/110m-land/) from the bundled [public-domain](https://www.naturalearthdata.com/about/terms-of-use/) GeoJSON. The [illustration and aggregation code](public/visits.js) has no rendering dependencies. [Domain logic](src/atlas.js) runs on both a [Node loopback server](src/local.js) and a [Cloudflare Worker](src/worker.js).

Original code is covered by the [repository MIT license](../../LICENSE). Structured reports and optional 3D grids each have separate permissions. The [sample](sample/README.md) uses a procedurally generated boulevard. No contributor media is included in this repository.
