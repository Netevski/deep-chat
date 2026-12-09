# Deep Chat icon generator (no external assets)
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $root 'icons'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

function New-RoundedPath([double]$x, [double]$y, [double]$w, [double]$h, [double]$r) {
  $d = $r * 2
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  if ($r -le 0) {
    $p.AddRectangle((New-Object System.Drawing.RectangleF([float]$x, [float]$y, [float]$w, [float]$h)))
    return $p
  }
  $p.AddArc([float]$x, [float]$y, [float]$d, [float]$d, 180, 90)
  $p.AddArc([float]($x + $w - $d), [float]$y, [float]$d, [float]$d, 270, 90)
  $p.AddArc([float]($x + $w - $d), [float]($y + $h - $d), [float]$d, [float]$d, 0, 90)
  $p.AddArc([float]$x, [float]($y + $h - $d), [float]$d, [float]$d, 90, 90)
  $p.CloseFigure()
  return $p
}

function New-Icon([int]$size, [bool]$maskable, [string]$file) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  $s = $size / 512.0
  $g.ScaleTransform($s, $s)

  # background
  if ($maskable) {
    $bgPath = New-RoundedPath 0 0 512 512 0
    $bgRect = New-Object System.Drawing.RectangleF(0, 0, 512, 512)
  } else {
    $bgPath = New-RoundedPath 8 8 496 496 116
    $bgRect = New-Object System.Drawing.RectangleF(8, 8, 496, 496)
  }

  $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $bgRect,
    [System.Drawing.Color]::FromArgb(255, 26, 31, 44),
    [System.Drawing.Color]::FromArgb(255, 12, 15, 21),
    55.0
  )
  $g.FillPath($bgBrush, $bgPath)

  # soft blue glow on top
  $glow = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.RectangleF(8, 8, 496, 300)),
    [System.Drawing.Color]::FromArgb(70, 77, 107, 254),
    [System.Drawing.Color]::FromArgb(0, 77, 107, 254),
    90.0
  )
  $g.FillPath($glow, $bgPath)

  # glyph scale (maskable -> smaller, safe margins)
  if ($maskable) { $g.TranslateTransform(256, 256); $g.ScaleTransform(0.78, 0.78); $g.TranslateTransform(-256, -256) }

  # bubble gradient
  $bubbleRect = New-Object System.Drawing.RectangleF(96, 118, 320, 250)
  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $bubbleRect,
    [System.Drawing.Color]::FromArgb(255, 141, 166, 255),
    [System.Drawing.Color]::FromArgb(255, 66, 92, 240),
    50.0
  )

  $bubble = New-RoundedPath 106 132 300 210 74
  $tail = New-Object System.Drawing.Drawing2D.GraphicsPath
  $tail.AddPolygon(@(
      (New-Object System.Drawing.PointF(150, 320)),
      (New-Object System.Drawing.PointF(146, 404)),
      (New-Object System.Drawing.PointF(224, 336))
    ))
  $g.FillPath($brush, $bubble)
  $g.FillPath($brush, $tail)

  # eyes
  $dot = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(245, 240, 246, 255))
  $g.FillEllipse($dot, 196, 216, 38, 38)
  $g.FillEllipse($dot, 266, 216, 38, 38)

  # highlight
  $shine = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(58, 255, 255, 255))
  $g.FillEllipse($shine, 130, 148, 168, 40)

  $g.ResetTransform()
  $g.Dispose()

  $path = Join-Path $outDir $file
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Write-Host "  $file  ${size}x${size}"
}

Write-Host 'Generating icons...'
New-Icon 512 $false 'icon-512.png'
New-Icon 192 $false 'icon-192.png'
New-Icon 512 $true  'icon-maskable-512.png'
New-Icon 180 $false 'apple-touch-icon.png'
Write-Host 'Done.'
