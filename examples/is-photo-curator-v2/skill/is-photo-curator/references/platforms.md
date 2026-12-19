# Platform Prerequisites & Runtime Details (Photo Curator v2 / `is-photo-curator`)

## macOS (Recommended)
- macOS with Apple Command Line Tools (`swiftc`) and `/usr/bin/python3` (or Homebrew `python3`).
- `ffmpeg` and `ffprobe` (for folders containing videos or Live Photos).
- Optional: local `whisper-cli` + model for on-device speech transcripts (or import `.srt`/`.vtt` subtitles directly in any video card).
- Native OS Trash uses `FileManager.default.trashItem(at:resultingItemURL:)` via `scripts/trash.swift` so Finder **Put Back (放回原处)** works natively.

## Windows
- Python 3.10+ with Pillow & `pillow-heif` for HEIC/JPEG previews (`portable_images.py`).
- `ffmpeg` and `ffprobe` on `PATH` (or `%LOCALAPPDATA%\PhotoCurator\v2\media`).
- Native Recycle Bin uses `Microsoft.VisualBasic.FileIO.FileSystem::DeleteFile(..., SendToRecycleBin)` via PowerShell.
- Git Bash is required to run `setup.sh` when installing from `innosage-labs`.

## ChatGPT Web + Desktop Commander
- Package the complete `skill/is-photo-curator/` directory as `is-photo-curator.zip` with `is-photo-curator/` as the top-level directory.
- Authorize the local media folder through Desktop Commander when running `workspace.py`.
