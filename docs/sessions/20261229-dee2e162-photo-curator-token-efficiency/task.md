# Photo Curator v2.1 per-run efficiency

Track attributable request usage and local payload estimates separately. Expose per-photo and per-source-minute rates, matched cache coverage, timing and retry details in English and Simplified Chinese. Keep existing review decisions and the timing report intact. Exclude pricing and comparisons across reviews.

Verification on macOS covered 140 Python tests, PC-10 browser interactions at narrow and desktop widths, the direct Responses fixture, Codex replay and the native Codex client with a sandboxed loopback endpoint. The [usage guide](../../../examples/is-photo-curator-v2.1/docs/review-usage.md) describes reproduction and limitations. Exact-candidate review and merge checks follow in the PR.
