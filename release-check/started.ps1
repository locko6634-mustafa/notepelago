# The last page of the wizard starts the app. Takes a picture and closes it like a user does.
param([string]$Shots)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
$w = $null
for ($i = 0; $i -lt 60 -and -not $w; $i++) { Start-Sleep 1; $w = Get-Process Notepelago -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -ne 0 | Select-Object -First 1 }
if (-not $w) { Write-Host 'FAIL the wizard did not start the app'; exit 1 }
Start-Sleep 8
$s = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $s.Width, $s.Height
[System.Drawing.Graphics]::FromImage($bmp).CopyFromScreen(0, 0, 0, 0, $bmp.Size)
$bmp.Save((Join-Path $Shots 'started.png'))
[void]$w.CloseMainWindow()
for ($i = 0; $i -lt 30 -and (Get-Process Notepelago -ErrorAction SilentlyContinue); $i++) { Start-Sleep 1 }
if (Get-Process Notepelago -ErrorAction SilentlyContinue) { Write-Host 'FAIL the app did not close'; exit 1 }
Write-Host 'ok   the wizard started the app and it closed normally'
