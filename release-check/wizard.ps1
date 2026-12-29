# Clicks through the real setup wizard and takes a picture of every page.
param([string]$Setup, [string]$Shots)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class W {
  delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, P p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  static string T(IntPtr h){var s=new StringBuilder(600);GetWindowText(h,s,600);return s.ToString();}
  static string C(IntPtr h){var s=new StringBuilder(200);GetClassName(h,s,200);return s.ToString();}
  public static List<IntPtr> Windows(uint pid){var r=new List<IntPtr>();EnumWindows((h,l)=>{uint p;GetWindowThreadProcessId(h,out p);if(p==pid&&IsWindowVisible(h)&&T(h)!="")r.Add(h);return true;},IntPtr.Zero);return r;}
  public static List<string> Texts(IntPtr w){var r=new List<string>();r.Add(T(w));EnumChildWindows(w,(h,l)=>{if(IsWindowVisible(h)&&T(h)!="")r.Add(T(h));return true;},IntPtr.Zero);return r;}
  public static IntPtr Button(IntPtr w,string name){IntPtr f=IntPtr.Zero;EnumChildWindows(w,(h,l)=>{if(C(h)=="Button"&&IsWindowVisible(h)&&IsWindowEnabled(h)&&T(h).Replace("&","")==name)f=h;return true;},IntPtr.Zero);return f;}
}
'@
New-Item -ItemType Directory -Force $Shots | Out-Null
$p = Start-Process $Setup -PassThru
$n = 0; $last = ''; $finished = $false
$end = (Get-Date).AddMinutes(6)
while ((Get-Date) -lt $end -and -not $p.HasExited) {
  Start-Sleep -Milliseconds 700
  foreach ($w in [W]::Windows([uint32]$p.Id)) {
    foreach ($name in 'OK', 'Finish', 'Install', 'Next >') {
      $b = [W]::Button($w, $name)
      if ($b -eq [IntPtr]::Zero) { continue }
      $text = ([W]::Texts($w) -join ' | ') -replace '\s+', ' '
      [W]::SetForegroundWindow($w) | Out-Null; Start-Sleep -Milliseconds 300
      $n++
      $s = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $bmp = New-Object System.Drawing.Bitmap $s.Width, $s.Height
      [System.Drawing.Graphics]::FromImage($bmp).CopyFromScreen(0, 0, 0, 0, $bmp.Size)
      $bmp.Save((Join-Path $Shots ("wizard-{0:d2}.png" -f $n)))
      Write-Host "[$n] press '$name' :: $text"
      if ($name -eq 'Finish') { $finished = $true }
      [W]::PostMessage($b, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
      Start-Sleep -Milliseconds 800
      break
    }
  }
}
if (-not $p.WaitForExit(20000)) { Write-Host 'FAIL the wizard is still open'; exit 1 }
Write-Host "wizard finished=$finished exit=$($p.ExitCode)"
if (-not $finished -or $p.ExitCode -ne 0) { exit 1 }
