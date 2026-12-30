# Smart Library OS V2 offline candidate - offline recovery entry (recover.ps1)
#
# Restores a consistent single-file SQLite backup (produced by
# deployment/trial/backup_restore.py backup) into a NEW independent directory,
# validates the restored data against the backup manifest, preserves the failed
# library and application logs for inspection, and writes a recovery report.
#
# ASCII-only on purpose: parses on Windows PowerShell 5.1 and PowerShell 7.
#
# Typical use (from the unpacked candidate package root):
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\recover.ps1 `
#       -Backup .\backups\library-pre-upgrade.db `
#       -Dest   .\rollback `
#       -FailedDb .\data\library.db
#
# Exit codes: 0 = restored and verified; 2 = guardrail/parameter refusal;
#             3 = verification failed; 4 = IO/tool error.

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Backup,
    [Parameter(Mandatory = $true)][string]$Dest,
    [string]$BackupManifest = "",
    [string]$FailedDb = "",
    [string]$PackageRoot = "",
    [string]$Python = "",
    [string]$Report = "",
    [switch]$NoPreserveLogs
)

$ErrorActionPreference = "Stop"

# Make Windows PowerShell modules (Microsoft.PowerShell.Utility) resolvable even when
# the parent process (e.g. a non-interactive runner) provides a minimal PSModulePath.
$machineModules = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\Modules"
if (($env:PSModulePath -as [string]) -notlike "*$machineModules*") {
    if ($env:PSModulePath) { $env:PSModulePath = "$machineModules;$env:PSModulePath" } else { $env:PSModulePath = $machineModules }
}

function Fail([int]$code, [string]$message) {
    Write-Host "[recover] REFUSED/FAILED ($code): $message"
    exit $code
}

function Sha256([string]$path) {
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $stream = [System.IO.File]::OpenRead($path)
    try {
        $bytes = $sha.ComputeHash($stream)
    } finally {
        $stream.Close(); $sha.Dispose()
    }
    return (($bytes | ForEach-Object { $_.ToString("x2") }) -join "")
}

# --- Locate the application root (must contain deployment/trial/backup_restore.py) ---
$root = ""
if ($PackageRoot) {
    if (Test-Path -LiteralPath (Join-Path $PackageRoot "app\main.py")) { $root = (Resolve-Path -LiteralPath $PackageRoot).Path }
} else {
    $candidates = @($PSScriptRoot, (Join-Path $PSScriptRoot "..\.."))
    foreach ($c in $candidates) {
        if (Test-Path -LiteralPath (Join-Path $c "app\main.py")) { $root = (Resolve-Path -LiteralPath $c).Path; break }
    }
}
if (-not $root) { Fail 2 "cannot locate candidate package root (pass -PackageRoot <unpacked package dir>)" }
$tool = Join-Path $root "deployment\trial\backup_restore.py"
if (-not (Test-Path -LiteralPath $tool)) { Fail 4 "missing restore tool: $tool" }

if (-not $Python) {
    if ($env:LIBRARY_PYTHON) { $Python = $env:LIBRARY_PYTHON } else { $Python = "python" }
}

# --- Resolve inputs and guardrails -------------------------------------------
$backupPath = (Resolve-Path -LiteralPath $Backup -ErrorAction SilentlyContinue)
if (-not $backupPath) { Fail 2 "backup file not found: $Backup" }
$backupPath = $backupPath.Path
if (-not $BackupManifest) { $BackupManifest = "$backupPath.manifest.json" }
if (-not (Test-Path -LiteralPath $BackupManifest)) { Fail 2 "backup manifest not found: $BackupManifest" }
$BackupManifest = (Resolve-Path -LiteralPath $BackupManifest).Path

$destFull = [System.IO.Path]::GetFullPath($Dest)
if ($destFull -ieq $root) { Fail 2 "destination must be an independent directory, not the package root" }
$destParts = $destFull.ToLowerInvariant().Split([char[]]@('\', '/'))
foreach ($protected in @('contracts', '.git', 'node_modules', 'frontend', 'backend', 'app')) {
    if ($destParts -contains $protected) { Fail 2 "destination path contains protected directory '$protected': $destFull" }
}
$dataDir = Join-Path $destFull "data"
$target = Join-Path $dataDir "library.db"
if (Test-Path -LiteralPath $target) { Fail 2 "restore target already exists (use a new independent directory): $target" }

$backupHashBefore = Sha256 $backupPath
$manifestHash = Sha256 $BackupManifest

# --- Preserve failed library and logs (copy only; originals untouched) ---------
New-Item -ItemType Directory -Force -Path $destFull | Out-Null
$preserved = [ordered]@{ failedDbSource = $null; failedDbCopy = $null; failedDbSha256Before = $null
    failedDbSha256After = $null; failedDbBytes = $null; failedDbUnchanged = $null; logsCopied = @(); logSourceDir = (Join-Path $root "logs") }
$appLogs = Join-Path $root "logs"
$failedInfoSource = ""
if ($FailedDb) {
    if (Test-Path -LiteralPath $FailedDb) { $failedInfoSource = (Resolve-Path -LiteralPath $FailedDb).Path }
    else { $failedInfoSource = [System.IO.Path]::GetFullPath($FailedDb) }
} elseif (Test-Path -LiteralPath (Join-Path $root "data\library.db")) {
    $failedInfoSource = (Resolve-Path -LiteralPath (Join-Path $root "data\library.db")).Path
}

if ($failedInfoSource -and (Test-Path -LiteralPath $failedInfoSource)) {
    $failedDir = Join-Path $destFull "failed-library"
    New-Item -ItemType Directory -Force -Path $failedDir | Out-Null
    $failedCopy = Join-Path $failedDir (Split-Path -Leaf $failedInfoSource)
    $preserved.failedDbSource = $failedInfoSource
    $preserved.failedDbSha256Before = Sha256 $failedInfoSource
    $preserved.failedDbBytes = (Get-Item -LiteralPath $failedInfoSource).Length
    Copy-Item -LiteralPath $failedInfoSource -Destination $failedCopy -Force
    $preserved.failedDbCopy = $failedCopy
    $preserved.failedDbSha256After = Sha256 $failedInfoSource
    $preserved.failedDbUnchanged = ($preserved.failedDbSha256Before -eq $preserved.failedDbSha256After)
}
if (-not $NoPreserveLogs -and (Test-Path -LiteralPath $appLogs)) {
    $logDest = Join-Path $destFull "preserved-logs"
    New-Item -ItemType Directory -Force -Path $logDest | Out-Null
    $logFiles = Get-ChildItem -LiteralPath $appLogs -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^(launch|server|startup-failure)\.log$|^last-start\.json$' }
    foreach ($lf in $logFiles) {
        Copy-Item -LiteralPath $lf.FullName -Destination (Join-Path $logDest $lf.Name) -Force
        $preserved.logsCopied += [ordered]@{ name = $lf.Name; source = $lf.FullName; copy = (Join-Path $logDest $lf.Name); bytes = $lf.Length; sha256 = (Sha256 $lf.FullName) }
    }
}

# --- Restore into the independent directory via the packaged restore tool -----
Push-Location $root
try {
    $restoreOut = & $Python $tool restore --backup $backupPath --manifest $BackupManifest --target $target --confirm-drill-target $target --report (Join-Path $destFull "restore-report.json") 2>&1
    $restoreExit = $LASTEXITCODE
    $restoreText = ($restoreOut | Out-String).Trim()
    if ($restoreExit -ne 0) {
        Fail ([int]$restoreExit) "restore tool exited with $restoreExit : $restoreText"
    }
    $verifyOut = & $Python $tool verify --db $target --manifest $BackupManifest 2>&1
    $verifyExit = $LASTEXITCODE
    $verifyText = ($verifyOut | Out-String).Trim()
} finally {
    Pop-Location
}

$restoreObj = $null
$verifyObj = $null
try { $restoreObj = $restoreText | ConvertFrom-Json } catch { $restoreObj = $null }
try {
    $lines = $verifyOut | Where-Object { "$_".Trim().StartsWith("{") }
    $verifyObj = ($lines | Select-Object -Last 1) | ConvertFrom-Json
} catch { $verifyObj = $null }

$checks = [ordered]@{ restoreExit = $restoreExit; verifyExit = $verifyExit
    integrityCheck = if ($verifyObj) { $verifyObj.quickCheck } else { $null }
    countsMatch = if ($verifyObj -and $verifyObj.comparison) { $verifyObj.comparison.countsMatch } else { $false }
    digestsMatch = if ($verifyObj -and $verifyObj.comparison) { $verifyObj.comparison.digestsMatch } else { $false }
    metaMatch = if ($verifyObj -and $verifyObj.comparison) { $verifyObj.comparison.metaMatch } else { $false }
    openLoansMatch = if ($verifyObj -and $verifyObj.comparison) { $verifyObj.comparison.openLoansMatch } else { $false }
    backupSha256UnchangedAfterRestore = ((Sha256 $backupPath) -eq $backupHashBefore) }
$ok = ($restoreExit -eq 0 -and $verifyExit -eq 0 -and $checks.integrityCheck -eq "ok" -and $checks.countsMatch -and $checks.digestsMatch -and $checks.metaMatch -and $checks.openLoansMatch)

$reportObj = [ordered]@{
    schema = "smart-library-os-v2/candidate-recovery-report/v1"
    generatedAt = (Get-Date).ToString("o")
    status = $(if ($ok) { "ok" } else { "verification-failed" })
    tool = "recover.ps1 -> deployment/trial/backup_restore.py"
    packageRoot = $root
    destination = $destFull
    restoredDatabase = $target
    backup = [ordered]@{ path = $backupPath; sha256 = $backupHashBefore; manifest = $BackupManifest; manifestSha256 = $manifestHash }
    restored = [ordered]@{ sha256 = (Sha256 $target); sizeBytes = $(if (Test-Path -LiteralPath $target) { (Get-Item -LiteralPath $target).Length } else { $null })
        counts = $(if ($verifyObj) { $verifyObj.counts } else { $null }); openLoans = $(if ($verifyObj) { $verifyObj.openLoans } else { $null })
        journalMode = $(if ($verifyObj) { $verifyObj.journalMode } else { $null }) }
    checks = $checks
    failedLibrary = $preserved
    logLocations = [ordered]@{
        launcherLog = (Join-Path $root "logs\launch.log")
        serverLog = (Join-Path $root "logs\server.log")
        startupFailureLog = (Join-Path $root "logs\startup-failure.log")
        lastStart = (Join-Path $root "logs\last-start.json")
        preservedLogsDir = (Join-Path $destFull "preserved-logs")
    }
    nextSteps = @(
        "Start the candidate package on the restored database in an independent directory:",
        ("set LIBRARY_DB_PATH=" + $target),
        "start.bat   (or: python deployment\candidate\launch.py --app-root <root> --db " + $target + " --host 127.0.0.1 --port 8000)"
    )
    restoreToolStdout = $restoreText
    verifyToolStdout = $verifyText
}
if (-not $Report) { $Report = (Join-Path $destFull "recovery-report.json") }
$reportFull = [System.IO.Path]::GetFullPath($Report)
$reportObj | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $reportFull -Encoding UTF8

Write-Host ("[recover] status=" + $reportObj.status + " restored=" + $target + " report=" + $reportFull)
Write-Host ("[recover] failedLibraryPreserved=" + $preserved.failedDbCopy + " logsCopied=" + $preserved.logsCopied.Count)
if ($ok) { exit 0 } else { exit 3 }
