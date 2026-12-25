param(
    [string]$Root,
    [Parameter(Mandatory = $true)][ValidateSet('sample','curate','curation-status','curation-next','curation-wait','curation-step','curation-begin','curation-submit','diagnostics','open-curated','start','open','event-plan','scan','grids','review-checks','scene-check','group-check','status','finish','apply-review','video-review','video-grids','video-context','feedback','live-moments','audio-status')][string]$Action,
    [string]$Batch,
    [string[]]$Extra,
    [switch]$NoOpen,
    [switch]$Setup,
    [switch]$Discover,
    [switch]$Retention,
    [string]$Tools = (Join-Path $env:LOCALAPPDATA 'PhotoCurator\v2')
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$env:PYTHONUTF8 = '1'
if ($Action -ne 'sample' -and -not $Root) { throw 'Root is required unless -Action sample is used.' }
$rootPath = if ($Root) { (Resolve-Path -LiteralPath $Root).Path } else { $null }
$python = Join-Path $Tools 'python\python.exe'
$media = Join-Path $Tools 'media'
$ready = Join-Path $Tools 'runtime-1.ready'

function Get-CheckedArchive($Url, $Hash, $Path) {
    Write-Host ('Downloading and verifying ' + [IO.Path]::GetFileName($Path))
    & curl.exe --retry 2 --fail --silent --show-error --location $Url --output $Path
    if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Hash) {
        throw 'Photo Curator could not download or verify a Windows runtime dependency.'
    }
}

function Test-NeedsSetup {
    if (-not (Test-Path -LiteralPath $ready) -or -not (Test-Path -LiteralPath $python -PathType Leaf)) {
        return $true
    }
    if ($Setup) {
        foreach ($name in @('ffmpeg.exe', 'ffprobe.exe')) {
            if (-not (Test-Path -LiteralPath (Join-Path $media $name) -PathType Leaf)) { return $true }
        }
    }
    return $false
}

if (Test-NeedsSetup) {
    if (-not $Setup) {
        throw 'Photo Curator requires local Python and media tools. Approve first-time setup before using -Setup.'
    }
    New-Item -ItemType Directory -Force -Path $Tools | Out-Null
    $lock = $null
    for ($attempt = 0; $attempt -lt 150 -and -not $lock; $attempt++) {
        try {
            $lock = [IO.File]::Open((Join-Path $Tools 'setup.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
        } catch [IO.IOException] {
            Start-Sleep -Milliseconds 500
        }
    }
    if (-not $lock) { throw 'Photo Curator runtime setup is still running.' }
    try {
        if (Test-NeedsSetup) {
            if ($env:PROCESSOR_ARCHITECTURE -notin @('AMD64', 'ARM64') -and $env:PROCESSOR_ARCHITEW6432 -notin @('AMD64', 'ARM64')) {
                throw 'This Photo Curator Windows preview requires 64-bit Windows.'
            }
            Write-Host 'Photo Curator is preparing its private Python and media tools. This runs once.'
            # Short extraction paths keep legacy Windows ZIP APIs below MAX_PATH.
            $stage = Join-Path $env:TEMP ('pcv2-' + [guid]::NewGuid().ToString('N'))
            New-Item -ItemType Directory -Path $stage | Out-Null
            try {
                Add-Type -AssemblyName System.IO.Compression.FileSystem
                if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {
                    if (Test-Path -LiteralPath (Join-Path $Tools 'python')) {
                        throw 'Incomplete private Python directory. Move it aside before retrying setup.'
                    }
                    $pythonZip = Join-Path $stage 'python.zip'
                    $pythonDir = Join-Path $stage 'python'
                    Get-CheckedArchive 'https://www.python.org/ftp/python/3.13.13/python-3.13.13-embed-amd64.zip' '8766A8775746235E23CF5AEE5027AB1060BB981D93110577ADCF3508AA0CBD55' $pythonZip
                    [IO.Compression.ZipFile]::ExtractToDirectory($pythonZip, $pythonDir)
                    Remove-Item -LiteralPath (Join-Path $pythonDir 'python313._pth')
                    $site = Join-Path $pythonDir 'Lib\site-packages'
                    New-Item -ItemType Directory -Force -Path $site | Out-Null
                    $wheel = Join-Path $stage 'media-library.zip'
                    Get-CheckedArchive 'https://files.pythonhosted.org/packages/3f/82/8a3739a5e470b3c6cbb1d21d315800d8e16bff503d1f16b03a4ec3212786/pillow-12.2.0-cp313-cp313-win_amd64.whl' '390EDE346628CCC626E5730107CDE16C42D3836B89662A115A921F28440E6A3B' $wheel
                    [IO.Compression.ZipFile]::ExtractToDirectory($wheel, $site)
                    Get-CheckedArchive 'https://files.pythonhosted.org/packages/df/4b/3250c23b53f3ae0b39000da6bc517f2762600516f1d44549c9eb65657587/pillow_heif-1.4.0-cp313-cp313-win_amd64.whl' '19A2D9BD52B1F6DABED5305B8B5C4962B2BF7C21E8195C909E9425E4CA8EBF72' $wheel
                    [IO.Compression.ZipFile]::ExtractToDirectory($wheel, $site)
                    # A wheel installer normally merges .data/platlib into site-packages.
                    $heifDlls = Join-Path $site 'pillow_heif-1.4.0.data\platlib'
                    Get-ChildItem -LiteralPath $heifDlls -File | Move-Item -Destination $site
                    & (Join-Path $pythonDir 'python.exe') -c 'from PIL import Image; from pillow_heif import register_heif_opener; register_heif_opener()'
                    if ($LASTEXITCODE -ne 0) { throw 'Photo Curator could not load the Windows image decoder.' }
                    Move-Item -LiteralPath $pythonDir -Destination $Tools
                }
                # Keep the verified photo decoder usable if the optional video tools cannot be installed.
                try {
                    $ffzip = Join-Path $stage 'ffmpeg.zip'
                    $ffdir = Join-Path $stage 'media'
                    New-Item -ItemType Directory -Path $ffdir | Out-Null
                    Get-CheckedArchive 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.0.2-essentials_build.zip' '60F467265B1E312373DBCD92200C2618A74850F98D3D078E94296BB3FA2047BA' $ffzip
                    $archive = [IO.Compression.ZipFile]::OpenRead($ffzip)
                    try {
                        foreach ($name in @('ffmpeg.exe', 'ffprobe.exe')) {
                            $entry = $archive.Entries | Where-Object { $_.FullName.EndsWith('/bin/' + $name) } | Select-Object -First 1
                            if (-not $entry) { throw 'A media executable is missing from the archive.' }
                            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $ffdir $name))
                        }
                    } finally { $archive.Dispose() }
                } catch {
                    if (Test-Path -LiteralPath $ffdir) { Remove-Item -LiteralPath $ffdir -Recurse -Force }
                    Write-Warning 'Video tools unavailable. Photos still work. For video, install FFmpeg and ffprobe on PATH.'
                }
                if (Test-Path -LiteralPath $ffdir) {
                    if (-not (Test-Path -LiteralPath $media)) {
                        Move-Item -LiteralPath $ffdir -Destination $Tools
                    } else {
                        foreach ($name in @('ffmpeg.exe', 'ffprobe.exe')) {
                            if (-not (Test-Path -LiteralPath (Join-Path $media $name))) {
                                Move-Item -LiteralPath (Join-Path $ffdir $name) -Destination $media
                            }
                        }
                    }
                }
                Set-Content -LiteralPath $ready -Value '1' -Encoding ASCII
            } finally {
                if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
            }
        }
    } finally { $lock.Dispose() }
}

if (-not (Test-Path -LiteralPath $python)) {
    throw 'Photo Curator runtime files are missing from its private tools folder.'
}
$env:PATH = "$media;$env:PATH"
$params = @('-B', '-X', 'utf8', (Join-Path $PSScriptRoot 'workspace.py'))
if ($rootPath) { $params += @('--root', $rootPath) }
$params += $Action
if ($Action -in ('curate','curation-step','curation-begin','curation-submit','open-curated','sample','start','open','video-review') -and $NoOpen) { $params += '--no-open' }
if ($Action -eq 'video-review' -and $Batch) { $params += @('--analysis-batch', $Batch) }
if ($Action -in ('curate','curation-status','curation-next','curation-wait','curation-step','curation-begin','curation-submit','diagnostics','feedback','video-context','audio-status','sample','live-moments','open','start') -and $Extra) { $params += $Extra }
if ($Action -eq 'video-grids' -and $Retention) { $params += '--retention' }
if ($Action -eq 'video-grids' -and $Discover) { $params += '--discover' }
if ($Action -eq 'video-grids' -and $Extra) { $params += '--extra'; $params += $Extra }
if ($Action -eq 'event-plan' -and $Batch) { $params += $Batch }
if ($Action -eq 'apply-review') {
    if (-not $Batch) { throw 'apply-review requires a review batch path.' }
    $params += $Batch
}
& $python @params
exit $LASTEXITCODE
