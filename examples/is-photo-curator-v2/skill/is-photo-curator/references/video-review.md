# Video Review in Photo Curator v2

Photo Curator v2 uses a single unified video player (`assets/next-video.js`, embedded directly inside `选片 → 单事件详情`, `视频` filter, `相似与重复`, and `按时间`). The legacy v1 standalone video shell (`video-review.js`) has been removed.

## Capabilities
- **Smart Skim (智能速览)**: 1× / 8× automatic skimming across highlights and spoken cues.
- **Audio & Subtitles**: Local waveform, speech/ambient cue search, and `.srt` / `.vtt` subtitle import.
- **Highlight Trimming**: Adjust highlight start/end points directly on the timeline; changes reflect immediately in the live `精选素材库` tab.
- **Inline Clip Promotion**: Unverified short clips (`video_unverified`) appear under `其他` with both **标为独立视频** and **设置事件归属** side-by-side—no switching desks required.
