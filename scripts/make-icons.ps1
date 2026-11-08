# Generates the PNG icons referenced by extension/manifest.json.
# Run: powershell -ExecutionPolicy Bypass -File scripts/make-icons.ps1
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $root "extension\icons"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

function Add-RoundedRect {
  param(
    [System.Drawing.Drawing2D.GraphicsPath]$Path,
    [System.Drawing.RectangleF]$Rect,
    [float]$Radius
  )

  $d = $Radius * 2
  $Path.AddArc($Rect.X, $Rect.Y, $d, $d, 180, 90)
  $Path.AddArc($Rect.Right - $d, $Rect.Y, $d, $d, 270, 90)
  $Path.AddArc($Rect.Right - $d, $Rect.Bottom - $d, $d, $d, 0, 90)
  $Path.AddArc($Rect.X, $Rect.Bottom - $d, $d, $d, 90, 90)
  $Path.CloseFigure()
}

function New-GrabIcon {
  param([int]$Size)

  $bitmap = [System.Drawing.Bitmap]::new(
    $Size,
    $Size,
    [System.Drawing.Imaging.PixelFormat]::Format32bppArgb
  )
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $graphics.Clear([System.Drawing.Color]::Transparent)

  $scale = $Size / 128.0
  $graphics.ScaleTransform($scale, $scale)

  $rect = [System.Drawing.RectangleF]::new(4, 4, 120, 120)
  $surface = [System.Drawing.Drawing2D.GraphicsPath]::new()
  Add-RoundedRect -Path $surface -Rect $rect -Radius 28

  $surfaceBrush = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
    [System.Drawing.PointF]::new(16, 8),
    [System.Drawing.PointF]::new(112, 120),
    [System.Drawing.ColorTranslator]::FromHtml("#182118"),
    [System.Drawing.ColorTranslator]::FromHtml("#090c09")
  )
  $graphics.FillPath($surfaceBrush, $surface)

  $edgePen = [System.Drawing.Pen]::new(
    [System.Drawing.ColorTranslator]::FromHtml("#334033"),
    2
  )
  $graphics.DrawPath($edgePen, $surface)

  $accent = [System.Drawing.ColorTranslator]::FromHtml("#d7ff75")
  $arrowPen = [System.Drawing.Pen]::new($accent, 9)
  $arrowPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $arrowPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $arrowPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round

  $graphics.DrawLine($arrowPen, 64, 26, 64, 72)
  $head = [System.Drawing.PointF[]]@(
    [System.Drawing.PointF]::new(43, 54),
    [System.Drawing.PointF]::new(64, 75),
    [System.Drawing.PointF]::new(85, 54)
  )
  $graphics.DrawLines($arrowPen, $head)

  $tray = [System.Drawing.PointF[]]@(
    [System.Drawing.PointF]::new(38, 87),
    [System.Drawing.PointF]::new(38, 99),
    [System.Drawing.PointF]::new(90, 99),
    [System.Drawing.PointF]::new(90, 87)
  )
  $graphics.DrawLines($arrowPen, $tray)

  $path = Join-Path $outDir "icon-$Size.png"
  $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)

  $arrowPen.Dispose()
  $edgePen.Dispose()
  $surfaceBrush.Dispose()
  $surface.Dispose()
  $graphics.Dispose()
  $bitmap.Dispose()
  Write-Host "wrote $path"
}

foreach ($size in 16, 32, 48, 128) {
  New-GrabIcon -Size $size
}
