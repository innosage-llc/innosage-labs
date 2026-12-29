# Photo Curator v2.1 per-run efficiency

Track attributable request usage and local payload estimates separately. Expose per-photo and per-source-minute rates, matched cache coverage, timing and retry details in English and Simplified Chinese. Keep existing review decisions and the timing report intact. Exclude pricing and comparisons across reviews.

Verification on macOS covered 140 Python tests, PC-10 browser interactions at narrow and desktop widths, the direct Responses fixture, Codex replay and the native Codex client with a sandboxed loopback endpoint. The [usage guide](../../../examples/is-photo-curator-v2.1/docs/review-usage.md) describes reproduction and limitations. Exact-candidate review and merge checks follow in the PR.

Independent review reproduced conflicting counters, shared-response retries and inconsistent saved evidence. Regression tests cover both arrival orders, repeat copies, missing counters, stage and clip attribution, saved events and Live Photo advice. The corrected installed launcher keeps one 1,100-token response with unknown cache, records a resubmission separately from its unknown input and shows the same 61-token saved-evidence estimate in the workbench and diagnostic export.
