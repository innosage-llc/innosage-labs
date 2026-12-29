# Platform Prerequisites & Runtime Details (Photo Curator v2 / `is-photo-curator`)

## macOS (Recommended)
- macOS with Apple Command Line Tools (`swiftc`) and `/usr/bin/python3` (or Homebrew `python3`).
- `ffmpeg` and `ffprobe` (for folders containing videos or Live Photos).
- Optional [sound setup](video-context.md) uses local MLX Qwen3-ASR on Apple Silicon and multilingual Whisper on Intel. Imported SRT/VTT works without speech models.
- Native OS Trash uses `FileManager.default.trashItem(at:resultingItemURL:)` via `scripts/trash.swift` so Finder **Put Back (放回原处)** works natively.

## Windows
Use Git Bash only for skill installation. Use PowerShell on the media device for review. Replace the example paths with the installed skill and selected folder. Keep arguments separate so spaces and non-ASCII names survive.

```powershell
$launch = Join-Path $skill 'scripts\launch-windows.ps1'
& $launch -Root $folder -Action audio-status
```

On 64-bit Windows, if the private runtime is missing, explain and get approval for the first download. Repeat that command with `-Setup`. This installs verified Python 3.13, Pillow, pillow-heif and FFmpeg tools under `%LOCALAPPDATA%\PhotoCurator\v2`. Show progress. No admin rights, global PATH edits or policy changes. If media tools failed, photo browsing still works. Retry with approved `-Setup` or supply trusted ffmpeg and ffprobe on PATH. Speech and ambience are separate optional installs.

Choose only the requested operation. Pass CLI arguments after the action as `-Extra`, with these examples.

```powershell
& $launch -Root $folder -Action curate -Extra @('--menu','1','--begin-first')
& $launch -Root $folder -Action open -Extra @('--media','videos')
& $launch -Root $folder -Action live-moments -Extra @('5')
& $launch -Root $folder -Action video-context -Extra @('models','speech')
# Only when the user requests enabling this folder
& $launch -Root $folder -Action audio-status -Extra @('--set','on')
# Recovery only when the attached launcher is gone
& $launch -Root $folder -Action curation-next -Extra @('--run',$run)
& $launch -Root $folder -Action curation-step -Extra @('--run',$run,'--begin','--follow')
& $launch -Root $folder -Action curation-submit -Extra @('--run',$run,'--batch',"$batch",'--begin-next',$file)
```

Follow the [foreground handoff](curation-guide.md#handoff). Keep PowerShell attached across host yields. For Menu 3 use `open`. Use `-NoOpen` when requested. For `apply-review` and `event-plan` use `-Batch` with the absolute JSON path. For `video-review` use `-Batch` for the analysis batch. For `video-grids` use `-Discover` or `-Retention`. Save decisions outside the media folder using `[IO.File]::WriteAllText($file,$json,[Text.UTF8Encoding]::new($false))`, remove the temporary file after successful submission and omit the file for finish. Follow the same review loop, clickable URL and verification rules as macOS.

For recovery use Windows Recycle Bin → Restore before emptying it. Use the workspace outbox for storage where recycling is uncertain. Workbench undo applies only while the listed outbox files still exist.
- Native Recycle Bin uses `Microsoft.VisualBasic.FileIO.FileSystem::DeleteFile(..., SendToRecycleBin)` via PowerShell.
- Git Bash is required to run `setup.sh` when installing from `innosage-labs`.

## ChatGPT Web + Desktop Commander
- Package the complete `skill/is-photo-curator/` directory as `is-photo-curator.zip` with `is-photo-curator/` as the top-level directory.
- Authorize the local media folder through Desktop Commander when running `workspace.py`.

### Windows recovery

Keep the original PowerShell call attached while it waits. Reuse the same folder and run across tool yields. Read the [handoff rules](curation-guide.md#handoff) before transferring a review with saved progress. Pass `--take-over` (and `--restart-fresh` only when the user opts to restart from scratch) in the same `-Extra` array only after user confirmation. Stop immediately if `owner_superseded` is returned. Use `-Action review-checks` to refresh both pending lists. If a legacy service lacks managed shutdown, stop only the verified idle service for this folder and reopen with Menu 1.
