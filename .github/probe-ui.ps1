$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
$out = Join-Path $env:RUNNER_TEMP 'shots'
New-Item -ItemType Directory -Force $out | Out-Null
function Shot($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $bmp.Save((Join-Path $out "$name.png"))
  "shot $name $($b.Width)x$($b.Height)"
}
function Windows() {
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { "window: [$($_.Current.Name)] class=$($_.Current.ClassName) pid=$($_.Current.ProcessId)" }
}
function Buttons($pid0) {
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
  $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond) | Where-Object { $_.Current.ProcessId -eq $pid0 -or $pid0 -eq 0 } | ForEach-Object { "button: [$($_.Current.Name)] pid=$($_.Current.ProcessId)" }
}

# 1. certutil -user -addstore Root: the dialog, then Yes by UI Automation.
$cert = New-SelfSignedCertificate -Subject 'CN=V1 probe root' -CertStoreLocation Cert:\CurrentUser\My -KeyUsage CertSign, CRLSign -TextExtension @('2.5.29.19={critical}{text}ca=1') -NotAfter (Get-Date).AddDays(1)
$file = Join-Path $env:RUNNER_TEMP 'probe-root.cer'
Export-Certificate -Cert $cert -FilePath $file | Out-Null
$p = Start-Process -FilePath "$env:SystemRoot\System32\certutil.exe" -ArgumentList @('-user', '-addstore', 'Root', $file) -PassThru -WindowStyle Hidden
Start-Sleep 5
Shot 'certutil-dialog'
Windows
Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { "proc: $($_.Id) $($_.ProcessName) [$($_.MainWindowTitle)]" }
$all = Buttons 0
$all
$root = [System.Windows.Automation.AutomationElement]::RootElement
$cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, 'Yes')
$yes = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
if ($yes) { "yes pid=$($yes.Current.ProcessId)"; $yes.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() } else { 'no Yes button' }
$done = $p.WaitForExit(30000)
"certutil done=$done"
if ($done) { "exit $($p.ExitCode)" } else { $p.Kill() }
"in CurrentUser Root: $([bool](Get-ChildItem Cert:\CurrentUser\Root | Where-Object Thumbprint -eq $cert.Thumbprint))"

# 2. A .cmd with the internet zone's mark, opened as a double-click would.
$cmd = Join-Path $env:RUNNER_TEMP 'Trust-Probe.cmd'
Set-Content -Path $cmd -Value "@echo off`r`necho probe ran > `"%TEMP%\probe-ran.txt`"`r`n" -Encoding ascii
Set-Content -Path $cmd -Stream Zone.Identifier -Value "[ZoneTransfer]`r`nZoneId=3`r`nHostUrl=https://example.invalid/Trust-Probe.cmd`r`n"
Remove-Item "$env:TEMP\probe-ran.txt" -ErrorAction SilentlyContinue
$before = Get-Process | Select-Object -ExpandProperty Id
Start-Process -FilePath $cmd
Start-Sleep 8
Shot 'motw-open'
Windows
Buttons 0
"ran: $(Test-Path "$env:TEMP\probe-ran.txt")"
Get-Process | Where-Object { $before -notcontains $_.Id } | ForEach-Object { "new: $($_.Id) $($_.ProcessName) [$($_.MainWindowTitle)]" }

# 3. The same with zone 1 (intranet), cmd /c directly.
$p2 = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList @('/d', '/c', $cmd) -PassThru -WindowStyle Hidden
"cmd /c done=$($p2.WaitForExit(20000)) ran: $(Test-Path "$env:TEMP\probe-ran.txt")"
exit 0
