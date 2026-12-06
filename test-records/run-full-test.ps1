# 可复用的全量测试执行脚本
# 用法： pwsh -File .\test-records\run-full-test.ps1 -RunName 2026-12-06-run-01
param(
    [Parameter(Mandatory = $true)]
    [string]$RunName
)

$ErrorActionPreference = "Continue"
$recordsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot   = Split-Path -Parent $recordsDir
Set-Location $repoRoot

$runDir = Join-Path $recordsDir (Join-Path "runs" $RunName)
New-Item -ItemType Directory -Force -Path $runDir | Out-Null

# 顺序不能颠倒：跨包解析的是 dist 里的类型声明，必须先 build 再 typecheck。
# run-01 就是因为先 typecheck 而报出 23 个「找不到 @orchestrator/core」的假错误。
$stages = @(
    @{ name = "01-build";     command = "pnpm build" },
    @{ name = "02-typecheck"; command = "pnpm typecheck" },
    @{ name = "03-unit";      command = "pnpm test" },
    @{ name = "04-e2e";       command = "pnpm test:e2e" }
)

$results = @()
foreach ($stage in $stages) {
    $logPath = Join-Path $runDir ($stage.name + ".log")
    Write-Host "==> Running $($stage.command) ..."
    $sw = [Diagnostics.Stopwatch]::StartNew()
    & cmd /c ($stage.command + " 2>&1") | Out-File -FilePath $logPath -Encoding utf8
    $code = $LASTEXITCODE
    $sw.Stop()
    $results += [pscustomobject]@{
        stage   = $stage.name
        command = $stage.command
        exit    = $code
        seconds = [math]::Round($sw.Elapsed.TotalSeconds, 1)
        log     = $stage.name + ".log"
    }
    Write-Host "==> $($stage.name) exit=$code in $([math]::Round($sw.Elapsed.TotalSeconds,1))s"
}

$results | Format-Table -AutoSize | Out-String | Write-Output
$results | Export-Csv -Path (Join-Path $runDir "summary.csv") -NoTypeInformation -Encoding utf8

$failed = $results | Where-Object { $_.exit -ne 0 }
$verdict = if ($failed) { "FAIL" } else { "PASS" }
$verdict | Out-File -FilePath (Join-Path $runDir "RESULT.txt") -Encoding utf8
Write-Host "Overall: $verdict"
