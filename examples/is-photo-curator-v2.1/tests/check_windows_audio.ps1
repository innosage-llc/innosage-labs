# Offline smoke check. Run from Windows PowerShell after private runtime setup.
$ErrorActionPreference = 'Stop'
$launcher = Join-Path $PSScriptRoot '..\skill\is-photo-curator\scripts\launch-windows.ps1'
$tools = Join-Path $env:LOCALAPPDATA 'PhotoCurator\v2'
$python = Join-Path $tools 'python\python.exe'
if (-not (Test-Path -LiteralPath $python)) { throw 'Complete private runtime setup first.' }
$folder = Join-Path $env:TEMP ('pc smoke ' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $folder | Out-Null
try {
    # Create only synthetic files. Use the embedded interpreter for the long path.
    $scene = Join-Path $folder ([string][char]0x5408 + [char]0x5f71 + ' 01')
    New-Item -ItemType Directory -Path $scene | Out-Null
    & $python -X utf8 -c 'from pathlib import Path; import sys; root=Path(sys.argv[1]); folder=root.joinpath(*([chr(97)*30]*9)); folder.mkdir(parents=True); (folder/sys.argv[2]).touch()' $scene 'silent clip.mov'
    if ($LASTEXITCODE -ne 0) { throw 'Long path fixture failed.' }
    $status = & $launcher -Root $scene -Action audio-status | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or -not $status.media_ready) { throw 'Missing media tools.' }
    if ($status.enabled -ne $false -or $status.preferred -ne 'Whisper') { throw 'Unexpected audio defaults.' }
    foreach ($channel in @('speech', 'ambient')) {
        $result = & $launcher -Root $scene -Action video-context -Extra @('models',$channel) | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0 -or $result.status -notin @('ready','unavailable')) { throw "Check $channel configuration." }
        Write-Host "$channel $($result.status)"
    }
    if ((Test-Path -LiteralPath (Join-Path $scene '.photo-curator')) -or (Test-Path -LiteralPath (Join-Path $scene '.photo-curator-v2'))) { throw 'Preflight created a workspace.' }
    foreach ($choice in @('on','off')) {
        $state = & $launcher -Root $scene -Action audio-status -Extra @('--set',$choice) | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0 -or $state.enabled -ne ($choice -eq 'on')) { throw 'Audio preference failed.' }
    }
    Write-Host 'Windows audio preflight passed.'
} finally {
    & $python -X utf8 -c 'import shutil,sys; shutil.rmtree(sys.argv[1])' $folder
}
