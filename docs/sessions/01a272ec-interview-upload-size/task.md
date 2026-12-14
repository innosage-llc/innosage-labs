# Smaller interview video on Web

Give a long camera interview a smaller, full-length MP4 for use in another app. Keep the original file unchanged and make the size and playback verifiable before download.

- Provide a direct, temporary Library video import that needs no transcript or permanent storage copy.
- Reuse the conversion for a saved camera video in Send to AI. Only an explicit user action starts local processing.
- Verify duration, audio, visual transitions, source preservation, cancellation, and measured bytes using synthetic media.

The Web implementation preserves display size, checks the output tracks and their durations, and skips only verified repeats of solid black. Keep native exports unchanged for this Web review. Local checks passed for TypeScript and all 293 Recorder tests, including single-frame boundaries and unreadable surfaces. The preliminary one-hour synthetic conversion in Chrome retained AAC bytes. Repeat on the published Staging build and record the byte count, playback and visible-frame comparison in the PR.

## Staging evidence

Chrome imported and downloaded a 3,600 s synthetic MP4 on Recorder Staging. The copy was 136,652,322 bytes against 323,178,379 source bytes, at 1280 × 720 with all 5,040 visible timestamps and the same decoded audio. The test pattern had 168 s of visible video. All three active windows measured 0.99748 SSIM against the source. Actual savings and quality depend on the input.

The Staging smoke test now distinguishes the hosting service’s injected scripts from Recorder requests. It still blocks outbound requests. Cancellation, retry, playback, size and audio checks passed both locally and on Staging. The saved-camera flow downloaded the smaller selection and restored the original. The Library, camera and meeting checks passed. Early camera checks had timing-sensitive failures, including on the base branch. WebKit passed a separate 12 s sample on a narrow viewport. Safari automation was unavailable.

## Persistent video import and size audit

The temporary picker did not meet the Library expectation. Import video now automatically saves an independent copy of the original with its embedded sound. Reopening it can create a temporary MP4 with Balanced as the default. Higher detail and Smaller file remain options. No automatic audio submission or second persisted version.

Reproducing the previous 136.7 MB result gave 136,648,761 bytes. Packet accounting measured 91,968,720 bytes of visible video, 43,355,517 of AAC, 568,039 of black video and 756,485 of MP4 overhead. Balanced reached 91,672,032 bytes and Smaller file reached 73,109,066 on the recreated synthetic hour. The visible windows measured 0.9906 and 0.9817 SSIM respectively. Both kept all 5,040 visible picture timestamps and bit-identical AAC. Size and visual quality depend on the source and browser.

A test that deleted the picker file after import caught an unreadable saved reference. Snapshotting the movie in bounded pieces fixed it. The test now checks quota failure, re-import, original download hash after removing the input and reloading, cancellation and retry, selected sharing ZIP, and deletion. A fresh persistent Chrome profile also reopened the original 323,197,233 bytes after a full restart without access to the input. TypeScript, all 293 Recorder tests and the Library check passed.

## Video Library actions and independent copies

The imported video preview had bypassed the recording workspace. The requested Web behavior now supersedes the temporary export described above. Open an existing or newly imported movie with the same Transcript, Summary and recording actions as an audio item. Keep compression optional. Starting Transcribe audio prepares a separate, downloadable local M4A and uses it in the existing submission flow. Apply service limits to the audio. Keep playback, the movie and any completed audio extraction on failure.

Smaller video defaults to Balanced. A successful save opens a separate Library item with its own movie, transcript, downloads, sharing and deletion. No transcript or provider operation is copied. Previous saved imports need no migration.

TypeScript and all 293 Recorder tests passed locally. Chrome verified reload, quota failure and retry on all three writes, cancellation, separate items, AAC identity, sharing and timestamp seeking. Both intercepted uploads matched their downloaded M4As byte for byte with no video stream. Additional Chrome and WebKit checks covered narrow and wide views, original-first deletion and silent input. Chrome also covered Opus WebM. The browser Library and camera regressions passed. The staging follow-up uses generated media and intercepts service traffic. Record the exact deployed version and hosted evidence in the draft PR.

## Short Web screens

Staging review confirmed the saved video flow and showed that a long filename and the Staging banner could push part of Transcribe audio below the fold. Keep the recording shell and full player controls, compact the header and size the video to the available height. On narrow phones keep the optional controls side by side. Exercise the visible button area in the browser test at four viewport sizes. A separate long-filename sweep covered 14 sizes from 320 × 568 to 1910 × 940. The local export changed only the stylesheet. All 293 tests, TypeScript and the expanded browser check passed.

The preceding Staging build reopened an earlier 71-minute synthetic import and produced a 52,256,734-byte audio file. Free stopped before any transfer. An intercepted Pro request matched the file and its SHA-256, then showed the simulated result after reload. No live engine was used. A synthetic hour with three 56-second visible windows produced a separate 91,648,209-byte Balanced video from 323,200,065 bytes. All visible timestamps, AAC packets and decoded audio matched. The active windows measured 0.99054 SSIM.

## Native parity after the Web release

The tester confirmed that internal iOS build 70 lacked Web’s Smaller video action and requested a consistent entry point on all three platforms. Extend Library → open a video → Smaller video → Create smaller video to saved camera recordings on both Android GitHub channels and internal TestFlight. Keep Balanced, local processing, the original and a separate independently transcribable recording. Web processing, service limits, native camera limits and public store builds remain unchanged.

Use AVFoundation with AAC pass-through, original orientation and exact-black holds on iOS. Use Media3 variable-bitrate encoding on Android with automatic resizing disabled and an AAC hash check. Preserve the original on cancellation, failure or no savings. Both bridges accept validated recording IDs only.

TypeScript and 294 tests passed. The synthetic Swift storage test verified cancellation, a fresh Library read, audio extraction and independent deletion. A continuous synthetic hour in the AVFoundation harness went from 195.4 to 103.3 MB with matching AAC and all 5,040 visible frame timestamps. The Android arm64 emulator initially exposed a Media3 resize. With resizing disabled the 16-second synthetic clip went from 2,600,102 to 1,176,649 bytes at 640 × 360, 480 frames, SSIM 0.991476 and identical AAC and decoded audio hashes. The copy reopened after a cold launch, with Transcribe audio preparing an independent M4A. No transcription service was called.
