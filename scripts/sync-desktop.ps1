param(
  [Parameter(Mandatory)]
  [string] $Destination,
  [switch] $UseExistingBuild,
  [ValidatePattern('^[a-zA-Z0-9_-]{1,64}$')] [string] $BuildSlot
)

$ErrorActionPreference = 'Stop'
$repository = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$destinationPath = [IO.Path]::GetFullPath($Destination).TrimEnd('\', '/')
$installParent = (Resolve-Path -LiteralPath (Split-Path -Parent $destinationPath)).Path
$destinationPath = Join-Path $installParent (Split-Path -Leaf $destinationPath)
$source = Join-Path $repository 'apps\desktop\out\WorkflowOrchestrator-win32-x64'
$exe = 'workflow-orchestrator.exe'
if ($BuildSlot) {
  if (!$UseExistingBuild) { throw 'BuildSlot requires UseExistingBuild.' }
  $source = $repository
  foreach ($part in @('.tmp', $BuildSlot, 'WorkflowOrchestrator-win32-x64')) {
    $source = Join-Path $source $part
    $entry = Get-Item -LiteralPath $source -Force
    if (!$entry.PSIsContainer -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw 'Expected a local build directory without links.'
    }
  }
  if (!(Test-Path -LiteralPath (Join-Path $source $exe) -PathType Leaf)) { throw 'Missing desktop executable.' }
}


if ((Split-Path -Leaf $destinationPath) -ne 'WorkflowOrchestrator-win32-x64' -or
    $destinationPath -eq $source -or $destinationPath.StartsWith($repository + '\', [StringComparison]::OrdinalIgnoreCase)) {
  throw '请选择仓库外的 WorkflowOrchestrator-win32-x64 安装目录。'
}
if (Test-Path -LiteralPath $destinationPath) {
  $item = Get-Item -LiteralPath $destinationPath
  if ((($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) -or
      !(Test-Path -LiteralPath (Join-Path $destinationPath $exe) -PathType Leaf)) {
    throw '目标目录需要是常规 WorkflowOrchestrator 安装包。'
  }
}
if ($env:AGENT_DATA_DIR) {
  $dataPath = [IO.Path]::GetFullPath($env:AGENT_DATA_DIR)
  if ($dataPath -eq $destinationPath -or $dataPath.StartsWith($destinationPath + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw '请先将 AGENT_DATA_DIR 指向安装目录外的数据目录。'
  }
}

if (!$UseExistingBuild) {
  Push-Location -LiteralPath $repository
  try {
    if (Get-Command pnpm -ErrorAction SilentlyContinue) {
      & pnpm desktop:make
      if ($LASTEXITCODE -ne 0) { throw '桌面打包失败。' }
    } elseif (Get-Command corepack -ErrorAction SilentlyContinue) {
      & corepack pnpm -r build
      if ($LASTEXITCODE -ne 0) { throw '构建失败。' }
      & corepack pnpm --filter @orchestrator/desktop prepare:resources
      if ($LASTEXITCODE -ne 0) { throw '桌面运行依赖准备失败。' }
      & node (Join-Path $repository 'apps/desktop/scripts/package.mjs')
      if ($LASTEXITCODE -ne 0) { throw '桌面打包失败。' }
    } else {
      throw '找不到 pnpm 或 Corepack。请先准备 Node.js 与 pnpm。'
    }
  } finally { Pop-Location }
}

$fromSource = @{
  'resources\server\dist\main.js' = 'packages\server\dist\main.js'
  'resources\web\index.html' = 'packages\web\dist\index.html'
  'resources\server\node_modules\@orchestrator\core\dist\index.js' = 'packages\core\dist\index.js'
  'resources\server\node_modules\@orchestrator\planner\dist\index.js' = 'packages\planner\dist\index.js'
}
function Get-Digest([string] $Path) {
  return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
}
foreach ($file in $fromSource.Keys) {
  if ((Get-Digest (Join-Path $source $file)) -ne (Get-Digest (Join-Path $repository $fromSource[$file]))) {
    throw "构建产物已经过期，请重新打包。$file"
  }
}

function Assert-WorkflowResources([string] $Directory) {
  & node (Join-Path $PSScriptRoot 'verify-desktop-resources.mjs') $Directory
  if ($LASTEXITCODE -ne 0) { throw '桌面资源不完整或版本不一致，已停止同步。' }
}
Assert-WorkflowResources $source

$suffix = [Guid]::NewGuid().ToString('N')
$stage = Join-Path $installParent ('.workflow-desktop-stage-' + $suffix)
$backup = Join-Path $installParent ('.workflow-desktop-previous-' + $suffix)
if ((Split-Path -Parent $stage) -ne $installParent -or (Split-Path -Parent $backup) -ne $installParent -or
    (Test-Path -LiteralPath $stage) -or (Test-Path -LiteralPath $backup)) {
  throw '暂存目录或备份目录无效。'
}

& robocopy $source $stage /E /XJ /COPY:DAT /DCOPY:DAT /R:1 /W:1 /NFL /NDL /NP /NJH /NJS
if ($LASTEXITCODE -ge 8) { throw "无法复制桌面包。Robocopy $LASTEXITCODE" }
$fromPackage = @($exe, 'resources\app.asar') + @($fromSource.Keys)
foreach ($file in $fromPackage) {
  if ((Get-Digest (Join-Path $source $file)) -ne (Get-Digest (Join-Path $stage $file))) {
    throw "暂存的桌面包校验失败。$file"
  }
}
Assert-WorkflowResources $stage
$activeExe = Join-Path $destinationPath $exe
$running = Get-CimInstance Win32_Process -Filter "Name='$exe'" | Where-Object { $_.ExecutablePath -eq $activeExe }
if ($running) { throw '原安装目录里的程序正在运行。关闭窗口后重新同步。' }

$hadInstall = Test-Path -LiteralPath $destinationPath
if ($hadInstall) { Move-Item -LiteralPath $destinationPath -Destination $backup }
try {
  Move-Item -LiteralPath $stage -Destination $destinationPath
} catch {
  if ($hadInstall) { Move-Item -LiteralPath $backup -Destination $destinationPath }
  throw
}
Write-Output "本机桌面已更新：$activeExe"
if ($hadInstall) {
  # This temporary directory only exists during the swap. Never retain a second install.
  $retired = Get-Item -Force -LiteralPath $backup
  if ($retired.FullName -ne (Join-Path $installParent ('.workflow-desktop-previous-' + $suffix)) -or
      ($retired.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      !(Test-Path -LiteralPath (Join-Path $retired.FullName $exe) -PathType Leaf)) {
    throw '旧安装目录与本次替换记录不符，停止清理。'
  }
  Remove-Item -LiteralPath $retired.FullName -Recurse -Force
  Write-Output '已覆盖更新，仅保留当前安装版。'
}
