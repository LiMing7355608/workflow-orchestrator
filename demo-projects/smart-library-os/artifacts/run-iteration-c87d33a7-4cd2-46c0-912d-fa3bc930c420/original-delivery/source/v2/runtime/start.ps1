<#
.SYNOPSIS
  Smart Library OS V2 workspace integration entry (integrate-app).
.DESCRIPTION
  Starts the verified native runtime chain in real mode:
    uvicorn app.main:app --host 127.0.0.1 --port <Port>
  app/main.py reuses backend/main.py /api/v1 routes and serves the staged
  static directory from the same origin.

  Every launch rebuilds the staging directory (default
  %TEMP%\smart-library-os-v2-stage):
    index.html   <- v2/ui/app.html (V2 six-page production shell)
    v2/ui/**     <- workspace v2/ui (app.mjs, workbench.*, page factories)
    assets/**    <- frontend/dist/assets if a native build exists (fallback
                    only; the V2 pages do not depend on the Vue bundle)
  The database is an isolated copy (default
  %TEMP%\smart-library-os-v2\runtime.db):
    - with -SourceDb or -Fresh, copy from the source DB (source is never
      written; WAL conversion happens only on the copy);
    - without a source DB, seed the control fixture via backend.seed_trial;
    - an existing isolated DB is reused by default (persist across restarts);
      pass -Fresh to rebuild it.
  Binds 127.0.0.1 only; pages and /api/v1 are same-origin (real mode).

.PARAMETER Port
  Listen port (default: $env:LIBRARY_PORT, else 8000).
.PARAMETER DbPath
  Isolated runtime DB path (default %TEMP%\smart-library-os-v2\runtime.db).
.PARAMETER SourceDb
  Source SQLite DB copied to DbPath. Default resolution order:
  $env:LIBRARY_SOURCE_DB, $env:LIBRARY_DB_PATH (if it exists and differs
  from DbPath), then known local formal-seed copies under %TEMP%.
.PARAMETER StageDir
  Staging directory (default %TEMP%\smart-library-os-v2-stage).
.PARAMETER Python
  Python executable (default: $env:LIBRARY_PYTHON, else python).
.PARAMETER Fresh
  Force rebuilding the isolated DB from source/fixture.

.EXAMPLE
  powershell -NoProfile -File v2/runtime/start.ps1
.EXAMPLE
  powershell -NoProfile -File v2/runtime/start.ps1 -Port 18920 -Fresh
#>
[CmdletBinding()]
param(
    [int]$Port = 0,
    [string]$DbPath = "",
    [string]$SourceDb = "",
    [string]$StageDir = "",
    [string]$Python = "",
    [switch]$Fresh
)

$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path

if ($Port -le 0) {
    if ($env:LIBRARY_PORT) { $Port = [int]$env:LIBRARY_PORT } else { $Port = 8000 }
}
if (-not $Python) {
    if ($env:LIBRARY_PYTHON) { $Python = $env:LIBRARY_PYTHON } else { $Python = "python" }
}
if (-not $DbPath) { $DbPath = Join-Path $env:TEMP "smart-library-os-v2\runtime.db" }
if (-not $StageDir) { $StageDir = Join-Path $env:TEMP "smart-library-os-v2-stage" }

# --- Staging directory (rebuilt every launch; temp-dir only) ----------------
$stageFull = [System.IO.Path]::GetFullPath($StageDir)
$tempFull = [System.IO.Path]::GetFullPath($env:TEMP)
if (-not $stageFull.StartsWith($tempFull, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "StageDir must be under the temp directory (got: $stageFull; temp: $tempFull)"
}
if (Test-Path -LiteralPath $stageFull) {
    Remove-Item -LiteralPath $stageFull -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $stageFull | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $stageFull "assets") | Out-Null

Copy-Item -LiteralPath (Join-Path $Root "v2\ui\app.html") -Destination (Join-Path $stageFull "index.html")
# NOTE: Copy-Item <dir> -Destination <existing-dir> nests as <dest>\<dirname>,
# so first create stage\v2 and copy into it to land files at stage\v2\ui\**.
New-Item -ItemType Directory -Force -Path (Join-Path $stageFull "v2") | Out-Null
Copy-Item -LiteralPath (Join-Path $Root "v2\ui") -Destination (Join-Path $stageFull "v2") -Recurse

$nativeDist = Join-Path $Root "frontend\dist"
if (Test-Path -LiteralPath (Join-Path $nativeDist "assets")) {
    Copy-Item -LiteralPath (Join-Path $nativeDist "assets\*") -Destination (Join-Path $stageFull "assets") -Recurse -Force
    if (Test-Path -LiteralPath (Join-Path $nativeDist "index.html")) {
        Copy-Item -LiteralPath (Join-Path $nativeDist "index.html") -Destination (Join-Path $stageFull "legacy-vue-index.html")
    }
}

# --- Isolated database ------------------------------------------------------
function Test-SamePath([string]$a, [string]$b) {
    return ([System.IO.Path]::GetFullPath($a) -ieq [System.IO.Path]::GetFullPath($b))
}

$sourceCandidates = @()
if ($SourceDb) { $sourceCandidates += $SourceDb }
if ($env:LIBRARY_SOURCE_DB) { $sourceCandidates += $env:LIBRARY_SOURCE_DB }
if ($env:LIBRARY_DB_PATH -and (Test-Path -LiteralPath $env:LIBRARY_DB_PATH) -and -not (Test-SamePath $env:LIBRARY_DB_PATH $DbPath)) {
    $sourceCandidates += $env:LIBRARY_DB_PATH
}
$sourceCandidates += (Join-Path $env:TEMP "opencode\v2-bind-baseline\formal-seed-20261228.db")
$sourceCandidates += (Join-Path $env:TEMP "opencode\v2-data-statistics\formal-runA.db")

$resolvedSource = $null
foreach ($candidate in $sourceCandidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) { $resolvedSource = $candidate; break }
}

$dbDir = Split-Path -Parent $DbPath
if ($dbDir) { New-Item -ItemType Directory -Force -Path $dbDir | Out-Null }

if ($Fresh -or -not (Test-Path -LiteralPath $DbPath)) {
    foreach ($suffix in @("", "-wal", "-shm")) {
        $sidecar = "$DbPath$suffix"
        if (Test-Path -LiteralPath $sidecar) { Remove-Item -LiteralPath $sidecar -Force }
    }
    if ($resolvedSource) {
        Copy-Item -LiteralPath $resolvedSource -Destination $DbPath -Force
        Write-Host "Isolated database: copied $resolvedSource -> $DbPath"
    } else {
        Write-Host "Isolated database: seeding control fixture -> $DbPath"
        Push-Location $Root
        try {
            & $Python -m backend.seed_trial --output $DbPath
            if ($LASTEXITCODE -ne 0) { throw "backend.seed_trial failed with exit code $LASTEXITCODE" }
        } finally { Pop-Location }
    }
} else {
    Write-Host "Isolated database: reusing $DbPath (use -Fresh to rebuild)"
}

# --- Start real mode (native entry app.main:app, loopback only) -------------
$env:LIBRARY_DB_PATH = $DbPath
$env:APP_DIST_DIR = $stageFull

Write-Host ""
Write-Host "Smart Library OS V2 (real mode): http://127.0.0.1:$Port/"
Write-Host "Dashboard:   http://127.0.0.1:$Port/?page=dashboard"
Write-Host "Circulation: http://127.0.0.1:$Port/?page=circulation"
Write-Host "Legacy Vue entry (native build, if built): http://127.0.0.1:$Port/legacy-vue-index.html"
Write-Host "Press Ctrl+C to stop."
Write-Host ""

Push-Location $Root
try {
    & $Python -m uvicorn app.main:app --host 127.0.0.1 --port $Port
    $code = $LASTEXITCODE
} finally {
    Pop-Location
}
exit $code
