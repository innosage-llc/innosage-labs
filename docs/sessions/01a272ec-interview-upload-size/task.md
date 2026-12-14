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
