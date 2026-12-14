# Smaller interview video on Web

Give a long camera interview a smaller, full-length MP4 for use in another app. Keep the original file unchanged and make the size and playback verifiable before download.

- Provide a direct, temporary Library video import that needs no transcript or permanent storage copy.
- Reuse the conversion for a saved camera video in Send to AI. Only an explicit user action starts local processing.
- Verify duration, audio, visual transitions, source preservation, cancellation, and measured bytes using synthetic media.

The Web implementation preserves display size, checks the output tracks and their durations, and skips only verified repeats of solid black. Keep native exports unchanged for this Web review. Local checks passed for TypeScript and all 293 Recorder tests, including single-frame boundaries and unreadable surfaces. The preliminary one-hour synthetic conversion in Chrome retained AAC bytes. Repeat on the published Staging build and record the byte count, playback and visible-frame comparison in the PR.

## Staging evidence

Chrome imported and downloaded a 3,600 s synthetic MP4 on Recorder Staging. The copy was 136,652,322 bytes against 323,178,379 source bytes, at 1280 × 720 with all 5,040 visible timestamps and the same decoded audio. The test pattern had 168 s of visible video. All three active windows measured 0.99748 SSIM against the source. Actual savings and quality depend on the input.

The Staging smoke test now distinguishes the hosting service’s injected scripts from Recorder requests. It still blocks outbound requests. Cancellation, retry, playback, size and audio checks passed both locally and on Staging. The saved-camera flow downloaded the smaller selection and restored the original. The Library, camera and meeting checks passed. Early camera checks had timing-sensitive failures, including on the base branch. WebKit passed a separate 12 s sample on a narrow viewport. Safari automation was unavailable.
