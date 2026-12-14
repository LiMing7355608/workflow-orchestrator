#requires -Version 7.2
# 桌面构建后执行：pwsh -NoProfile -File apps/desktop/scripts/verify-launch-glyph.ps1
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

# The UI may be descheduled over the final pose or the first slow-start notice.
$retry = $next.Invoke($null, @([double]1370, 841, $true))
Check ($retry -gt 1370 -and $retry -lt 1390) '丢帧后没有及时归位'
Check ($next.Invoke($null, @([double]1370, 930, $true)) -eq 3000) '归位后继续重绘'
Check ($next.Invoke($null, @([double]257, 0, $false)) -eq 3000) '减少动效模式仍在播放'
Check ($next.Invoke($null, @([double]3101, 3100, $false)) -eq -1) '静态等待提示仍在重绘'
Check ($next.Invoke($null, @([double]3060, 3003, $true)) -eq 4000) '等待计时未对齐'
$retry = $next.Invoke($null, @([double]7100, 3003, $true))
Check ($retry -gt 7100 -and $retry -lt 7130) '等待计时未追上实际时间'
Check ($null -eq $label.Invoke($null, @([double]2999, $true))) '等待提示提前出现'
Check ($label.Invoke($null, @([double]3000, $true)) -eq '启动中 · 3 秒') '等待时长不符'
Check ($label.Invoke($null, @([double]5300, $false)) -eq '正在启动，请稍候') '减少动效时不应显示计时'

$count = 0
foreach ($size in 128, 160, 192, 224, 256, 320) {
    $form = [Activator]::CreateInstance($type, $instance, $null, @($size), $null)
    try {
        $w = 2 * $size
        $h = [int]($size * 86 / 64)
        $bitmap = [Drawing.Bitmap]::new($w, $h, [Drawing.Imaging.PixelFormat]::Format32bppPArgb)
        $surface.SetValue($form, $bitmap)
        $draw.Invoke($form, @([double]0, $false))
        $rest = Fingerprint $bitmap
        $times = @(0..58 | ForEach-Object { $_ * 1000.0 / 60 }) + @(930, 1790, 2999, 3000, 3070, 3200, 4410)
        foreach ($ms in $times) {
            $draw.Invoke($form, @([double]$ms, $true))
            $count++
            foreach ($x in 0, ($w - 1)) {
                foreach ($y in 0, ($h - 1)) {
                    Check ($bitmap.GetPixel($x, $y).A -eq 0) "$size px / $ms ms 出现不透明底板"
                }
            }
            if ($ms -ge 930 -and $ms -lt 3000) { Check ((Fingerprint $bitmap) -eq $rest) '归位与静态图标不一致' }
            if ($ms -ge 3000) { Check ($bitmap.GetPixel($size, [int]($size * 78 / 64)).A -gt 150) '未绘制等待提示' }
        }
        foreach ($ms in 0, 205, 480, 910, 1910, 2999, 3000, 30001) {
            $draw.Invoke($form, @([double]$ms, $false))
            $count++
            if ($ms -lt 3000) { Check ((Fingerprint $bitmap) -eq $rest) '静态模式仍有动画' }
            if ($ms -eq 3000) { $wait = Fingerprint $bitmap }
            if ($ms -gt 3000) { Check ((Fingerprint $bitmap) -eq $wait) '静态提示发生变动' }
        }
    } finally { $form.Dispose() }
}
"原生启动自检通过：$count 帧，6 档模拟尺寸，9 项时序检查。"
