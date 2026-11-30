param([string]$Out)
# Throwaway diagnostic (installer-w2-fix): times each part of the status probe in its own child
# PowerShell, each stopped after 40 s, so one hang never hides the others.
$ErrorActionPreference = 'Continue'
$lines = New-Object System.Collections.Generic.List[string]
function Say([string]$s) { $lines.Add($s); [IO.File]::WriteAllLines($Out, $lines) }

$me = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = (New-Object Security.Principal.WindowsPrincipal $me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Say ("user=" + $me.Name + " admin=" + $admin + " session=" + [Diagnostics.Process]::GetCurrentProcess().SessionId + " apartment=" + [Threading.Thread]::CurrentThread.ApartmentState)
Say ("os=" + [Environment]::OSVersion.VersionString + " explorer=" + @(Get-Process explorer -ErrorAction SilentlyContinue).Count + " userprofile=" + $env:USERPROFILE)
foreach ($svc in 'BDESVC','netprofm','NlaSvc','ShellHWDetection') { $x = Get-Service $svc -ErrorAction SilentlyContinue; Say ("service " + $svc + "=" + $(if ($x) { $x.Status } else { 'missing' })) }
Say ("drives=" + ((Get-PSDrive -PSProvider FileSystem | ForEach-Object { $_.Name }) -join ','))

$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$passed = 'SystemRoot','windir','SystemDrive','ComSpec','PATHEXT','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA','ProgramData','ProgramFiles','ProgramFiles(x86)','ProgramW6432','CommonProgramFiles','CommonProgramFiles(x86)','CommonProgramW6432','PSModulePath','COMPUTERNAME','USERNAME','USERDOMAIN','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','OS'

function Run([string]$name, [string]$script, [string]$drive = 'C', [switch]$Mta, [switch]$Reduced) {
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = $ps
  $mode = if ($Mta) { '-MTA ' } else { '' }
  $psi.Arguments = $mode + '-NoProfile -NonInteractive -Command "' + ($script -replace '"', '\"') + '"'
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  if ($Reduced) {
    $keep = @{}
    foreach ($k in $psi.EnvironmentVariables.Keys) { if ($passed -contains $k) { $keep[$k] = $psi.EnvironmentVariables[$k] } }
    $psi.EnvironmentVariables.Clear()
    foreach ($k in $keep.Keys) { $psi.EnvironmentVariables[$k] = $keep[$k] }
    $sys = Join-Path $env:SystemRoot 'System32'
    $psi.EnvironmentVariables['PATH'] = $sys + ';' + $env:SystemRoot + ';' + (Join-Path $sys 'WindowsPowerShell\v1.0')
  }
  $psi.EnvironmentVariables['RAMPART_PROBE_DRIVE'] = $drive
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $p = [Diagnostics.Process]::Start($psi)
  $o = $p.StandardOutput.ReadToEndAsync()
  $e = $p.StandardError.ReadToEndAsync()
  if ($p.WaitForExit(40000)) {
    $p.WaitForExit()
    $text = ($o.Result + ' | ' + ($e.Result -replace '(?s)#< CLIXML.*', '')) -replace '\s+', ' '
    if ($text.Length -gt 600) { $text = $text.Substring(0, 600) }
    Say ("[" + $name + "] " + $sw.ElapsedMilliseconds + " ms exit=" + $p.ExitCode + " :: " + $text)
  } else {
    try { $p.Kill() } catch { }
    Say ("[" + $name + "] HUNG past " + $sw.ElapsedMilliseconds + " ms (stopped)")
  }
}

$propsys = @'
using System; using System.Runtime.InteropServices;
public static class ProbeProps {
  [StructLayout(LayoutKind.Sequential)] public struct PROPERTYKEY { public Guid fmtid; public uint pid; }
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPropertyStore {
    [PreserveSig] int GetCount(out uint c);
    [PreserveSig] int GetAt(uint i, out PROPERTYKEY k);
    [PreserveSig] int GetValue(ref PROPERTYKEY k, IntPtr pv);
    [PreserveSig] int SetValue(ref PROPERTYKEY k, IntPtr pv);
    [PreserveSig] int Commit();
  }
  [DllImport("propsys.dll", CharSet = CharSet.Unicode)] static extern int PSGetPropertyKeyFromName(string name, out PROPERTYKEY key);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHGetPropertyStoreFromParsingName(string path, IntPtr pbc, int flags, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);
  [DllImport("propsys.dll")] static extern int PropVariantToStringAlloc(IntPtr pv, out IntPtr s);
  [DllImport("ole32.dll")] static extern int PropVariantClear(IntPtr pv);
  public static string Read(string path, int flags) {
    PROPERTYKEY key; int hr = PSGetPropertyKeyFromName("System.Volume.BitLockerProtection", out key);
    if (hr != 0) return "key hr=" + hr.ToString("X");
    Guid iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"); IPropertyStore store;
    hr = SHGetPropertyStoreFromParsingName(path, IntPtr.Zero, flags, ref iid, out store);
    if (hr != 0) return "store hr=" + hr.ToString("X");
    IntPtr pv = Marshal.AllocCoTaskMem(32); for (int i = 0; i < 32; i++) Marshal.WriteByte(pv, i, 0);
    try {
      hr = store.GetValue(ref key, pv); if (hr != 0) return "get hr=" + hr.ToString("X");
      short vt = Marshal.ReadInt16(pv); IntPtr s; hr = PropVariantToStringAlloc(pv, out s);
      if (hr != 0) return "vt=" + vt + " str hr=" + hr.ToString("X");
      string v = Marshal.PtrToStringUni(s); Marshal.FreeCoTaskMem(s); return "vt=" + vt + " value=" + v;
    } finally { PropVariantClear(pv); Marshal.FreeCoTaskMem(pv); Marshal.ReleaseComObject(store); }
  }
}
'@

$bitlocker = "`$v = (New-Object -ComObject Shell.Application).NameSpace(`$env:RAMPART_PROBE_DRIVE + ':\').Self.ExtendedProperty('System.Volume.BitLockerProtection'); 'value=' + [string]`$v"
$probe = @'
$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false; $r = [ordered]@{ bitlocker = $null; bitlockerError = $null; profiles = $null; profilesError = $null }; $d = $env:RAMPART_PROBE_DRIVE; if ($d -cnotmatch '^[A-Z]$') { $r.bitlockerError = 'no drive letter' } else { try { $v = (New-Object -ComObject Shell.Application).NameSpace($d + ':\').Self.ExtendedProperty('System.Volume.BitLockerProtection'); if ($null -ne $v) { $r.bitlocker = [string]$v } } catch { $r.bitlockerError = $_.Exception.Message } }; try { $r.profiles = @(Get-NetConnectionProfile | ForEach-Object { [ordered]@{ alias = [string]$_.InterfaceAlias; category = [string]$_.NetworkCategory } }) } catch { if ($_.CategoryInfo.Category -eq 'ObjectNotFound') { $r.profiles = @() } else { $r.profilesError = $_.Exception.Message } }; [Console]::Out.Write((ConvertTo-Json -InputObject $r -Compress -Depth 4))
'@

Say ("PSModuleAnalysisCachePath=" + $env:PSModuleAnalysisCachePath)
Say ("PSModulePath=" + $env:PSModulePath)
Run 'noop' "'hello'"
Run 'probe D reduced env' $probe 'D' -Reduced
Run 'shell-bitlocker D reduced' $bitlocker 'D' -Reduced
Run 'netprofile reduced' "@(Get-NetConnectionProfile | ForEach-Object { [string]`$_.InterfaceAlias + '=' + [string]`$_.NetworkCategory }) -join ','" -Reduced
Run 'new-object only reduced' "`$x = New-Object System.Text.UTF8Encoding `$false; 'ok'" -Reduced
Run 'convertto-json only reduced' "ConvertTo-Json -InputObject 1" -Reduced
Run 'netprofile reduced + cache var' ("`$env:PSModuleAnalysisCachePath = '" + $env:PSModuleAnalysisCachePath + "'; @(Get-NetConnectionProfile | ForEach-Object { [string]`$_.InterfaceAlias + '=' + [string]`$_.NetworkCategory }) -join ','") 'D' -Reduced
$fixed = @'
$ErrorActionPreference = 'Stop'; $PSModuleAutoLoadingPreference = 'None'; $env:PSModulePath = (Join-Path $PSHOME 'Modules'); Import-Module -Name (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1'); Import-Module -Name (Join-Path $PSHOME 'Modules\NetConnection\NetConnection.psd1'); $s = [Activator]::CreateInstance([Type]::GetTypeFromProgID('Shell.Application')); $v = $s.NameSpace($env:RAMPART_PROBE_DRIVE + ':\').Self.ExtendedProperty('System.Volume.BitLockerProtection'); $p = @(Get-NetConnectionProfile | ForEach-Object { [ordered]@{ alias = [string]$_.InterfaceAlias; category = [string]$_.NetworkCategory } }); ConvertTo-Json -Compress -InputObject ([ordered]@{ b = [string]$v; p = $p })
'@
Run 'fixed reduced' $fixed 'D' -Reduced
Run 'fixed reduced again' $fixed 'D' -Reduced
Run 'fixed full' $fixed 'D'
Say 'DONE'
