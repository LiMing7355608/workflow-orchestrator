#requires -Version 7.2
# 单独构建启动助手：node apps/desktop/scripts/build-launch-glyph.mjs --glyph-only
# 构建后执行：pwsh -NoProfile -File apps/desktop/scripts/verify-launch-glyph.ps1
# 无参数，只读取本项目 dist。无窗口、不截屏、不写图片。
param()
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw '请在 Windows 下运行启动画面自检。' }
Add-Type -AssemblyName System.Windows.Forms
$exe = Join-Path $PSScriptRoot '../dist/launch-glyph.exe'
$type = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($exe)).GetType('LaunchGlyph', $true)
$instance = [Reflection.BindingFlags]'Instance,NonPublic'
$static = [Reflection.BindingFlags]'Static,NonPublic'
$draw = $type.GetMethod('Rasterize', $instance)
$surface = $type.GetField('surface', $instance)
$contrast = $type.GetField('contrastTheme', $instance)
$next = $type.GetMethod('NextFrame', $static)
$label = $type.GetMethod('WaitLabel', $static)

function Check($ok, $reason) {
    if (-not $ok) { throw "启动画面回归：$reason" }
}
function Fingerprint($bitmap) {
    $buffer = [IO.MemoryStream]::new()
    try {
        $bitmap.Save($buffer, [Drawing.Imaging.ImageFormat]::Png)
        [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($buffer.ToArray()))
    } finally { $buffer.Dispose() }
}

# Isolate the wordmark from Lop above and the delayed text below it.
function SignatureHash($bitmap, $size) {
    $bounds = [Drawing.Rectangle]::new(0, [int]($size * .91), 2 * $size, [int]($size * .18))
    $mark = $bitmap.Clone($bounds, $bitmap.PixelFormat)
    try { Fingerprint $mark } finally { $mark.Dispose() }
}
# The center crown sits above both eyes and away from sparks, side rails and text.
function CrownHash($bitmap, $size) {
    $bounds = [Drawing.Rectangle]::new([int]($size * .81), [int]($size * .065), [int]($size * .38), [int]($size * .31))
    $crown = $bitmap.Clone($bounds, $bitmap.PixelFormat)
    try { Fingerprint $crown } finally { $crown.Dispose() }
}
function HasInk($bitmap, $size, $right) {
    # Sample inside the first or last letter, not just its white wallpaper halo.
    $left = if ($right) { [int](1.78 * $size) } else { [int](.16 * $size) }
    for ($y = [int](.93 * $size); $y -lt 1.06 * $size; $y++) {
        for ($x = $left; $x -lt $left + .07 * $size; $x++) {
            $pixel = $bitmap.GetPixel($x, $y)
            if ($pixel.A -gt 150 -and $pixel.R -lt 160) { return $true }
        }
    }
    return $false
}

# The UI may be descheduled over the final pose or the first slow-start notice.
$retry = $next.Invoke($null, @([double]1370, 841, $true))
Check ($retry -gt 1370 -and $retry -lt 1390) '丢帧后没有及时归位'
Check ($next.Invoke($null, @([double]1370, 930, $true)) -eq 3000) '归位后继续重绘'
Check ($next.Invoke($null, @([double]257, 0, $false)) -eq 3000) '减少动效模式仍在播放'
Check ($next.Invoke($null, @([double]3101, 3100, $false)) -eq -1) '静态等待提示仍在重绘'
Check ($next.Invoke($null, @([double]3060, 3003, $true)) -eq -1) '正常模式等待提示仍在逐秒重绘'
$retry = $next.Invoke($null, @([double]7100, 2990, $true))
Check ($retry -gt 7100 -and $retry -lt 7130) '错过时限后没有及时绘制等待提示'
Check ($null -eq $label.Invoke($null, @([double]2999))) '等待提示提前出现'
Check ($label.Invoke($null, @([double]3000)) -eq '正在准备工作台') '缺少等待说明'
Check ($label.Invoke($null, @([double]5300)) -eq '正在准备工作台') '文案不应随等待秒数变化'

$count = 0
foreach ($size in 128, 160, 192, 224, 256, 320) {
    $form = [Activator]::CreateInstance($type, $instance, $null, @($size), $null)
    try {
        $w = 2 * $size
        $h = [int]($size * 86 / 64)
        $bitmap = [Drawing.Bitmap]::new($w, $h, [Drawing.Imaging.PixelFormat]::Format32bppPArgb)
        $surface.SetValue($form, $bitmap)
        # Simulate both themes on this private off-screen instance without touching Windows.
        $contrast.SetValue($form, $false)
        $draw.Invoke($form, @([double]0, $false))
        $rest = Fingerprint $bitmap
        $complete = SignatureHash $bitmap $size
        $fixedCrown = CrownHash $bitmap $size
        $times = @(0..58 | ForEach-Object { $_ * 1000.0 / 60 }) + @(930, 1790, 2999, 3000, 3070, 3200, 4410)
        foreach ($ms in $times) {
            $draw.Invoke($form, @([double]$ms, $true))
            $count++
            foreach ($x in 0, ($w - 1)) {
                foreach ($y in 0, ($h - 1)) {
                    Check ($bitmap.GetPixel($x, $y).A -eq 0) "$size px / $ms ms 出现不透明底板"
                }
            }
            Check ((CrownHash $bitmap $size) -eq $fixedCrown) "Lop 轮廓在 $ms ms 变形或位移"
            if ($ms -eq 0) {
                Check ((HasInk $bitmap $size $false) -and (HasInk $bitmap $size $true)) "$size px 首帧缺少完整名称"
                $draft = SignatureHash $bitmap $size
                Check ($draft -ne $complete) '首帧缺少蓝灰底稿'
            }
            if ($ms -eq 350) {
                $middle = SignatureHash $bitmap $size
                Check ($middle -ne $draft -and $middle -ne $complete) '手写描边未推进'
                Check (HasInk $bitmap $size $true) '描边过程中末尾消失'
            }
            if ($ms -eq 750) { Check ((SignatureHash $bitmap $size) -eq $complete) '手写名称未及时定稿' }
            if ($ms -ge 930 -and $ms -lt 3000) { Check ((Fingerprint $bitmap) -eq $rest) '归位与静态图标不一致' }
            if ($ms -ge 3000) {
                Check ($bitmap.GetPixel($size, [int]($size * 78 / 64)).A -gt 150) '未绘制等待提示'
                if ($ms -eq 3000) { $steadyWait = Fingerprint $bitmap }
                else { Check ((Fingerprint $bitmap) -eq $steadyWait) '等待阶段的渲染应保持稳定' }
            }
        }
        foreach ($ms in 0, 205, 480, 910, 1910, 2999, 3000, 30001) {
            $draw.Invoke($form, @([double]$ms, $false))
            $count++
            if ($ms -lt 3000) { Check ((Fingerprint $bitmap) -eq $rest) '静态模式仍有动画' }
            if ($ms -eq 3000) { $wait = Fingerprint $bitmap }
            if ($ms -gt 3000) { Check ((Fingerprint $bitmap) -eq $wait) '静态提示发生变动' }
        }
        $contrast.SetValue($form, $true)
        foreach ($ms in 0, 350, 735, 3070) {
            $draw.Invoke($form, @([double]$ms, $true))
            $count++
            $mark = SignatureHash $bitmap $size
            if ($ms -eq 0) { $highContrast = $mark }
            else { Check ($mark -eq $highContrast) '高对比度模式的名称不应切换为彩色底稿' }
        }
    } finally { $form.Dispose() }
}
"原生启动自检通过：$count 帧，6 档模拟尺寸，9 项时序检查，含首帧、手写进度、静态与高对比度字标。"
