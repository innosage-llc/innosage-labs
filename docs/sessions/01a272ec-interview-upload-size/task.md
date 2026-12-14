# Smaller interview video on Web

Give a long camera interview a smaller, full-length MP4 for use in another app. Keep the original file unchanged and make the size and playback verifiable before download.

- Provide a direct, temporary Library video import that needs no transcript or permanent storage copy.
- Reuse the conversion for a saved camera video in Send to AI. Only an explicit user action starts local processing.
- Verify duration, audio, visual transitions, source preservation, cancellation, and measured bytes using synthetic media.

The Web implementation preserves display size, checks the output tracks and their durations, and skips only verified repeats of solid black. Keep native exports unchanged for this Web review. Local checks passed for TypeScript and all 293 Recorder tests, including single-frame boundaries and unreadable surfaces. The preliminary one-hour synthetic conversion in Chrome retained AAC bytes. Repeat on the published Staging build and record the byte count, playback and visible-frame comparison in the PR.
