# From a recording to one observation

[Start here](README.md) · [中文](README.zh-CN.md) · [Offline exercise](sample/first-drive.zip) · [Pilot field guide](FIELD-GUIDE.md)

You can help in two ways. Check whether an unfamiliar camera exports usable footage and report the result. Or, if you have an invitation, use an existing drive to fill a gap in a place history. Both start with something useful you can keep privately.

## Walk through the example

1. Extract [first-drive.zip](sample/first-drive.zip) and open **index.html**. This exercise uses four generated video clips. Look for the white stripes in the front and rear at 3.3 seconds.
2. Select **Reveal the crossing**. Examine the right and rear views. Select **Reset crossing** to return to the same time. Scrub the filmstrip to change the time. **Follow a detail** lets each camera keep its own time while you adjust another. **Same time** resets all four to the active time.
3. Choose a feature and **Save private bookmark**. A bookmark contains one active time rounded to a tenth of a second. The manual offsets for other views last only while this page is open.
4. To practice an import, start a disposable local pilot following [Try the atlas](README.md#try-the-atlas). Choose **Add drive**, select the four MP4s from the ZIP together and load the bookmark. The editor should seek, show the feature and leave visibility uncertain. Cancel before saving. Keep generated observations out of real pilots.

To see a longer example of a place history, select **Sora Crossing → Enter the street → Split visits**. Open the place list and filter for **Another look at a disagreement**. Find **Paper Bridge**. Compare the accounts. Which observation would you want to see next? All eight example places have fictional histories.

## Bring one recording

**Quickest path** · Choose **Open my footage** in the extracted exercise. A file picker reads one to four local clips for this session. The time buttons skip within the shared duration. Select one stitched 2:1 file for an optional interactive 360° projection, with a flat view if WebGL is unavailable. Choose **Back to sample** to release the clip URLs. A local bookmark needs Web Crypto support. Browser decode and file access vary. The browser-only feedback form reports the codec as unknown.

**Portable preview** · Use the following command-line route when you want a saved excerpt with thumbnails, a consistent H.264 encode or four perspective views of an equirectangular camera.

Work from `examples/road-atlas`. On a current desktop use [Node.js](https://nodejs.org/en/download) 24 and [FFmpeg](https://ffmpeg.org/download.html) with ffprobe, libx264 and v360 on the command path. No npm install is needed to preview a drive. Use a copy of this repository outside cloud-synced folders if that matters for your material.

```sh
node tools/first-drive.js --check
```

Pick one take. Pass a flat folder or one to four specific MP4, MOV, M4V or WebM files. The folder scan skips hidden files and subdirectories. Do not point at a complete card or a collection of consecutive segments.

```sh
node tools/first-drive.js "/path/to/one-take"
node tools/first-drive.js --at 68.2 "/path/front.mp4" "/path/rear.mp4"
node tools/first-drive.js --panorama --at 9.4 "/path/to/stitched.mp4"
```

Run just the line that suits your recording. A run creates a new ignored `.local/field-…/` folder, leaving the input unchanged. Open the printed **index.html**. No controller, GPS, calibration or account is required. A full-size fictional sample can be generated with `node tools/first-drive.js --demo`. That command also prints a separate `.local/boulevard-…` folder containing four source videos and a matching 3D route. Use those source videos for bookmarks made against the generated full-size demo. The downloadable exercise has its own four inputs.

| Source | What you should see | What to check |
| --- | --- | --- |
| One normal camera | One flat preview and nine thumbnails | Pick an instant where the feature is clear. |
| Multiple co-starting cameras | Separate views, aligned by elapsed time | Compare a shared cue. Names with Front, Right, Rear, Back or Left supply suggested directions. Unrecognized names get numbers. |
| One already stitched 2:1 panorama with `--panorama` | Four perspective views at 0°, 90°, 180° and −90° from the equirectangular image | They represent one sensor recording. Check orientation. None of these angles implies north or driving direction. |
| Raw camera project, two fisheye circles, stitched file in another projection | No reliable automatic interpretation | First export one stitched equirectangular video with your camera software. Keep that exact export as the source. |

The preview is a silent H.264 copy with a maximum 30-second window. The middle of the common duration is the default. Use `--at` to center on elapsed source seconds. Near either end the window shifts. If video starts slightly after audio, the first picture fills the leading fraction of the preview. Check exact exposure times in the source. Seeking uses the original time shown above the image. Reopening after an edit, crop or transcode can change the fingerprint. The atlas editor needs a browser that can decode the original input set.

For no command line video processing, run `npm start` and use **Open footage** in the [loopback app](http://127.0.0.1:8788/). This path has a file picker and a **Bookmark** button. The app previews full clips with browser decoders. A 2:1 panorama can use interactive perspective mode where supported.

## Choose what leaves the computer

| Object or action | Contents | Where it goes |
| --- | --- | --- |
| Offline preview | Re-encoded pictures, thumbnails, elapsed times, layout, codec family, drive fingerprint | Local output directory. Treat the entire directory as sensitive. Audio removal does not hide faces, plates or visible timestamps. |
| Private bookmark | Format version, sampled fingerprint, one time and one feature | Local download. It can link copies of the same video. Never attach it to an issue. |
| Feedback draft | Format version, fictional flag, layout, input count, codec families, a result you choose | Local JSON download. Inspect before sharing. It can still reveal an unusual camera setup. |
| Save privately | Account, drive fingerprint, camera count, duration, elapsed time, date, observation fields, 32 brightness values and optional coarse place | Pilot database. The person running that service can read the record. |
| Optional [local 3D](MODEL.md) | Silent video, private color model, matching information, quality report, optional grid | Generated folder only. Keep Private model.html private. |
| Submit 3D for review | Grid bits, approved observation ID, revision and separate pilot viewing grant | Reviewers, then approved member access. The local input file and full model stay on your device. |
| Submit for review | Proposed place, alias, date, conditions and profile under CC BY 4.0 | Pilot review queue and, after another reviewer's approval, the participant map and exports. Source files and private timing stay off that map. |

The local tools do not submit records. Cloud-backed coding agents may receive tool output, paths, logs or images. If your agent cannot keep that material local, run the command yourself or use the loopback picker. Never give an agent a pilot key. Review after parking.

## Help without an invitation

Check the actual preview. Choose **My result**, inspect every field shown on screen and optionally save **compatibility.json**. An issue can help maintainers reproduce a timing or orientation bug without your recording. Search the [issue list](https://github.com/innosage-llc/innosage-labs/issues?q=is%3Aissue+%22Road+Atlas%22) for an existing report first. If needed, [open a report](https://github.com/innosage-llc/innosage-labs/issues/new) yourself using only the reviewed details. This is an example for a generated fixture.

```text
Road Atlas / first drive / preview result
Source: generated exercise
Layout and inputs: multiple, 4
Codec family: h264
Action: Open the exercise and choose Reveal the crossing.
Expected: The rear view moves to 4.7 s.
Observed: Describe what your test actually showed.
```

For a failed import you can still report the stage and a generic failure category. Omit raw logs, names, paths, dates, locations, media, invitations and fingerprints. A small fix with a generated regression test is welcome under the [repository contribution guide](../../CONTRIBUTING.md).

## Contribute to a shared place

1. Ask the pilot operator privately for their HTTPS address and a one-time invitation. A fresh localhost instance is isolated. If you have no pilot, use the feedback route above.
2. Open the place list. Search a name or feature and filter **What could my recording add?** by a second contributor, missing night, missing rain or a same-day disagreement. These filters use approved records. Look through trips you already have.
3. If you recognize the exact feature, use **Revisit this place**. A nearby rounded pin alone cannot establish that match. Use **Add drive** for a separate observation. Select the original clip set, then **Load a local bookmark**. The editor reads your clips again, even with a valid bookmark. Confirm the date, feature and visibility. If you cannot tell, keep **Uncertain**.
4. Choose **Place later → Save privately** if necessary. To place it later, reopen **My drives** and attach GPS with a known time origin or choose a place explicitly. A GPS fix marks the camera, so check the observed object separately. Missing fixes, segment boundaries and gaps over ten seconds stay unplaced. [Supported formats and timing](FIELD-GUIDE.md#attaching-gps).
5. Inspect the proposed fields and license. Submit only when you have permission. Another reviewer may return the record. After approval, compare dates and share the member place link with another participant. The [field guide](FIELD-GUIDE.md) covers correction and withdrawal.

## When something fails

| Symptom | Recovery |
| --- | --- |
| No Node or FFmpeg | Use the ZIP exercise first. The running pilot's Open footage picker uses browser codecs. Only the FFmpeg path requires ffprobe and libx264. A missing v360 filter affects the panorama path. |
| Multiple timestamps, duplicate directions or incompatible lengths | Select files from one recording. Differences over two seconds are rejected by this CLI. Matching durations cannot prove synchronization. |
| Time looks wrong | Compare a recognizable shared cue. Check offsets in the original camera software. A parked car can make adjacent frames look the same. |
| Bookmark rejected | Reselect the complete original set. Use the same encode, check duration and feature, or choose the time manually. A missing camera changes the fingerprint. |
| Preview works but original does not play in the editor | Try a compatible desktop browser. If necessary make a local H.264 working copy, rerun the tool on that copy and consistently use that set. |
| No matching GPS | Check elapsed vs absolute timestamps, timezone, offsets, gaps and segments. Keep the observation unplaced if uncertain. |
| No matching place or invitation | Keep the bookmark privately. A compatibility report or a synthetic test is still useful. |

To clean up, remove just the generated field folder you chose and any downloaded drafts you no longer need. Other `.local` contents may include a pilot database or credentials.

## Agent completion checks

- Report the sample's before and after times and link its local page. Keep real images, source paths and filenames out of model inputs whenever privacy is required.
- For the command-line route, a success includes a new page, one video and nine thumbnails per output view, and a readable original-relative time. Inspect streams locally and report counts only. Do not claim a person reviewed an image based on a passing decoder test.
- Use `npm run check:sample` for the included exercise with unzip. Use `npm run check:first-drive` for a fresh synthetic three-layout test with FFmpeg. Test dependencies are only needed for the wider app suite.
- Finish with the private page, the expected output, any limitation, and one voluntary next action. Do not publish a recording, grant consent, sign in or file feedback on the owner’s behalf.
