# Prepare the player before analyzing independent video

## Scope and acceptance

Event Review should show a real image early, keep reporting the current pass and reach visual review sooner. A new independent recording takes one full playback encode from the original. Cut detection, keyframe extraction, the muted skim, candidate analysis and assistant review grids consume the verified player. The preview stays full length. Verify the original file identity before and after the operation. Keep existing valid review caches, hand edits, original media, exports, Live Photo attachments and unclassified short clips under their existing ownership rules.

| Step | Input | Completion evidence |
| --- | --- | --- |
| Identify | Original | Existing identity, Live Photo exclusion, capture metadata and video duration checks |
| Encode and verify | Original | Temporary H.264 video with AAC when audio exists, long edge 1280, current SDR transform and full video duration. Publish as `play.mp4` with an atomic rename only after verification |
| Inspect cuts and quality | Verified player | Cut times, black and freeze flags. A failed detector retains the existing uniform sampling fallback and note |
| Extract review frames | Verified player | 3–12 timestamped stills with visual signatures, respecting scene boundaries. Require a usable frame |
| Encode the skim | Verified player | A muted 540-pixel excerpt of up to seven seconds. Publish cache stamps and analysis only after success |
| Find moments and review | Verified player | Existing candidate detection, representative frames and visual grids on the same playback clock |

The copy check probes the video stream, compares audio presence and verifies a decodable first frame. When both inputs report video-stream durations, reject a duration discrepancy exceeding the larger of 0.5 seconds and 0.1% of the original video duration. This allows for clock quantization. When the source supplies only container duration, use it as an initial estimate. Use the verified player video clock for sampling, segment planning and cache reuse so a longer audio tail stays outside the picture timeline. Existing color conversion checks still apply. A rejected copy leaves the previous published player untouched. Later failures keep the review pending. A valid earlier analysis and matching stamps still take the cache path, so existing folders need no reset or mass re-encode.

Speech and ambience continue to use original audio. Keep source metadata, export quality and eligible short-clip matching independent of this path. Mixed-folder scheduling, a hardware default, and changes to model prompts or selection thresholds are outside this change.

## What the user sees

1. Show the cover and a thin five-pixel progress track while the output clock is available but no sample has been published. Use a dedicated CSS class to avoid the calendar's empty-state padding.
2. For a live full encode, split the transformed stream inside the same FFmpeg process. Select up to ten small JPEGs at successive tenths of the video, starting with the first available frame. No extra pass over the original. Progress uses FFmpeg output timestamps. The sample positions are target times and can differ slightly from frame timestamps on variable-rate footage.
3. Publish only closed files from a private staging directory, in order. Use slots 12–21 for provisional thumbnails, separate from slots 0–11 for reviewed evidence. The read-only endpoint checks the active clip, authorized slots and source identity. Never expose a partial player. The provisional images supply display feedback only and cannot change a score, selection or reviewed count.
4. Keep samples during the scene pass and switch to final evidence as it arrives, even when both lists have ten slots. No timer invents frames or advances the counter. A missing live image cannot block analysis. If the extra FFmpeg output fails, retry the main encode once without that output. Timeouts still abort. Non-observed preparation skips the extra branch.
5. Preserve the existing pause, reduced-motion, quiet-state and failure controls. The orange marker is the current pass's media position. The overall review count changes only when an item is completed.

## Local measurements

Apple M3 Pro, macOS, FFmpeg 8.0.1. Cold analysis directories, two runs per version in baseline → candidate → candidate → baseline order. A 24-second portrait HEVC/HLG excerpt with audio was used locally. No footage or user records are included. Times use a monotonic clock. Disk and OS caches, background load and thermal conditions were not controlled.

| Seconds | Baseline runs | New runs | Mean change |
| --- | --- | --- | --- |
| First sample published | 8.27 / 7.70 | 1.24 / 1.19 | 7.99 to 1.22 |
| Preparation including the skim | 36.99 / 28.33 | 21.11 / 20.90 | 32.66 to 21.01 (36% less) |
| Through local candidate detection | 40.82 / 32.11 | 25.03 / 24.54 | 36.47 to 24.79 (32% less) |

Both paths returned three candidate events, representative times of 8.5 and 16.0 seconds and five review frames. The new path reported all ten live samples progressively. First publication precedes browser polling. These numbers exclude folder scanning, speech, model latency and human review. Matching candidate counts on one excerpt cannot establish highlight accuracy for other material.

### VideoToolbox decision

Retain libx264 veryfast CRF 22. The hardware run disabled software fallback. Same size, SDR conversion and audio settings. The score is FFmpeg SSIM versus the scaled, tone-mapped source (higher is closer). Sizes are decimal MB. Each time is the mean of two encodes, separate from the preparation benchmark.

| Test recording | Encoder | Seconds | MB | SSIM |
| --- | --- | ---: | ---: | ---: |
| HEVC/HLG excerpt | x264 | 20.76 | 22.24 | 0.96446 |
| HEVC/HLG excerpt | VideoToolbox quality 65 | 19.67 | 36.77 | 0.96893 |
| HEVC/HLG excerpt | VideoToolbox ~7.26 Mb/s | 15.59 | 22.61 | 0.95850 |
| Synthetic 12 s 1080p | x264 | 0.97 | 2.32 | 0.99387 |
| Synthetic 12 s 1080p | VideoToolbox quality 65 | 1.05 | 4.36 | 0.99638 |
| Synthetic 12 s 1080p | VideoToolbox matched bitrate | 1.06 | 2.33 | 0.99299 |

The quality setting increased the HLG file by 65% for roughly 5% less time. The comparable-bitrate HLG run was measured separately and scored lower. All three encoders preserved audio, duration and the two synthetic cuts at 4 and 8 seconds. The synthetic case showed no hardware speed gain. Test more devices, faces, motion and dark footage before considering a default change. SSIM is not a measure of editorial judgment.

## Reproduction and manual review

From the example directory, use FFmpeg and ffprobe on PATH. Supply a local sample for the preparation test. The macOS encoder comparison defaults to synthetic media and also accepts a short recording. It requires hardware VideoToolbox support. Timing scripts write disposable files only. To compare against the previous version, copy the preparation script to the same tests directory in an isolated checkout of the baseline.

```sh
python3 -B tests/benchmark_video_preparation.py "/path/to/test-clip.mov"
python3 -B tests/benchmark_video_encoder.py
python3 -B -m unittest discover -s tests -v
python3 -B tests/check_live_events.py chrome
python3 -B tests/check_live_events.py webkit
```

Open menu 2 on a fresh folder of copies with at least one long, unreviewed video. Verify the playback step comes first, real images arrive before the scene pass, and the scene pass retains them. Check the skim and candidate frames, listen for audio sync and reopen to verify reuse. Test a silent input and a vertical clip. A short recording can finish between polls. Existing completed folders can reuse their caches and skip these steps. Roll back the installed skill to the prior release if required, keeping the originals and review state intact.
