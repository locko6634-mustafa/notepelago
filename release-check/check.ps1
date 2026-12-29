# What Windows knows about the installed app.
param([string]$Version, [switch]$Gone)
$ErrorActionPreference = 'Stop'
$keys = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
$found = @(Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -like 'Notepelago*' })
$exe = "$env:LOCALAPPDATA\Programs\Notepelago\Notepelago.exe"
$links = @(Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs", ([Environment]::GetFolderPath('Desktop')) -Recurse -Filter 'Notepelago*.lnk')
Write-Host "entries: $(($found | ForEach-Object { $_.DisplayName + ' / ' + $_.DisplayVersion }) -join '; ') | links: $($links.FullName -join '; ')"
if ($Gone) {
  if ($found.Count -or (Test-Path $exe) -or $links.Count) { Write-Host 'FAIL something is left'; exit 1 }
  Write-Host 'ok   the app is removed'; exit 0
}
$file = (Get-Item $exe).VersionInfo.ProductVersion
Write-Host "exe: $file | signature: $((Get-AuthenticodeSignature $exe).Status)"
if ($found.Count -ne 1 -or $found[0].DisplayVersion -ne $Version -or -not $file.StartsWith($Version) -or $links.Count -lt 2) { Write-Host 'FAIL wrong installation'; exit 1 }
Write-Host "ok   one installation, version $Version, with shortcuts"
