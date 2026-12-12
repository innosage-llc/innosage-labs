# The crossing exercise

[Download first-drive.zip](first-drive.zip) and extract it. Open **index.html** and choose **Reveal the crossing**. Select a side or rear view to inspect the same marking. Select **Open my footage** to try one to four files in the same page. **Back to sample** releases the selected clips. The compressed sample is about 2.1 MiB. [Instructions and privacy](../FIRST-DRIVE.md).

![Generated crossing views at one time and at three different times](crossing.jpg)

All imagery is generated from the fictional geometry in [sample-drive.js](../tools/sample-drive.js). The exercise includes four silent 12-second H.264 videos at 480 × 270, 36 thumbnails and a local page. The exercise and illustration use original project assets under the [repository license](../../../LICENSE). There are no contributor videos.

## Verify or rebuild

From the example directory use Node 24 and unzip for the download check. Rebuilding also uses FFmpeg, ffprobe and zip.

```sh
npm run check:sample
node tools/pocket-demo.js
```

The second command takes no arguments and regenerates a fictional scene from code. It prints a full-size field directory and a separate compressed ZIP. The ZIP bookmark matches its four included files. To refresh the illustration, set `FIELD` to the printed **fictional** field directory and run the command below on a system with drawtext, Arial and Georgia. Do not use a personal field directory.

```sh
ffmpeg -i "$FIELD/view-1.mp4" -i "$FIELD/view-2.mp4" -i "$FIELD/view-3.mp4" \
  -filter_complex_script tools/sample-card.txt -frames:v 1 -q:v 3 -map_metadata -1 .local/crossing.jpg
```

Inspect the filenames and the images before replacing release artifacts. Encoder versions and archive timestamps may change bytes between builds. The distributed archive SHA-256 is `969fcadac483578ff2157c83449ca35af04c191b0544897b37414f194402033a`.
