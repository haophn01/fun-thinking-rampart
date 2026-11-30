; Rampart's trial Setup.exe, for Inno Setup 6 (installer/components.json pins the compiler).
; Build it with `node installer/build-setup.ts --version <version>`, after
; `node installer/assemble.ts` has made the app folder (installer/out/Rampart); installer/README.md
; says how. It installs the folder into Program Files and runs the trial service RampartTrial
; (installer/trial/), the placeholder for the three services sprint installer brings.
;
; What it promises, which installer/README.md and tests/repo/installer-trial.test.ts hold it to:
;  - one AppId for every version, so a newer Setup.exe upgrades the install in place;
;  - the data folder is chosen once, recorded as HKLM\SOFTWARE\Rampart\DataDir, and reused by
;    every later Setup, whatever its own default; uninstall never removes it or the value;
;  - config\install.json is written only when the data folder has none;
;  - the service is stopped before any file is replaced, and started again after.
;
; Never run a built Setup.exe on a developer's machine: it installs a Windows service. CI's
; package job runs it on a throwaway windows runner.

#ifndef AppVersion
  #error Pass the version: ISCC /DAppVersion=<version> (installer/build-setup.ts does)
#endif
; The data folder a first install uses; a later one uses the recorded folder instead.
#ifndef DefaultDataDir
  #define DefaultDataDir "{commonappdata}\Rampart"
#endif
#ifndef AppFolder
  #define AppFolder AddBackslash(SourcePath) + "..\out\Rampart"
#endif
#ifndef OutputDir
  #define OutputDir AddBackslash(SourcePath) + "..\out\setup"
#endif

[Setup]
; Never change the AppId: Windows knows the install by it, and a new one would make a second
; install beside the first instead of an upgrade.
AppId={{0EF8D47F-2113-40E7-B2A4-0D0F1CD968CF}
AppName=Rampart
AppVersion={#AppVersion}
AppPublisher=Rampart
UninstallDisplayName=Rampart
DefaultDirName={autopf}\Rampart
DisableProgramGroupPage=yes
PrivilegesRequired=admin
; x64 Windows only: every bundled program is an x64 build, and none is tried on Arm64.
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
; Windows 10 1809 / Server 2019, the oldest release the bundled Node 24 supports.
MinVersion=10.0.17763
OutputDir={#OutputDir}
OutputBaseFilename=Rampart-Setup-{#AppVersion}
Compression=lzma2/max
SolidCompression=yes
LZMANumBlockThreads=4
; The service holds its files open; Setup stops it itself (PrepareToInstall), so the Restart
; Manager must neither close it nor ask.
CloseApplications=no
RestartApplications=no
SetupLogging=yes
WizardStyle=modern

[Dirs]
Name: "{code:DataDir}"; Flags: uninsneveruninstall
Name: "{code:DataDir}\config"; Flags: uninsneveruninstall
; The one folder the service's account may change: its logs and its temp folder.
Name: "{app}\trial\work"
Name: "{app}\trial\work\logs"
Name: "{app}\trial\work\temp"

[Files]
Source: "{#AppFolder}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#AppFolder}\winsw\WinSW-x64.exe"; DestDir: "{app}\trial"; DestName: "RampartTrial.exe"; Flags: ignoreversion
Source: "..\trial\hold.mjs"; DestDir: "{app}\trial"; Flags: ignoreversion
Source: "..\trial\RampartTrial.xml"; DestDir: "{app}\trial"; Flags: ignoreversion; AfterInstall: FillServiceFile

[Registry]
; No uninsdelete flag: the value outlives an uninstall, so a reinstall finds the data.
Root: HKLM64; Subkey: "SOFTWARE\Rampart"; ValueType: string; ValueName: "DataDir"; ValueData: "{code:DataDir}"; AfterInstall: SetUpTrial

[UninstallDelete]
Type: filesandordirs; Name: "{app}\trial\work"

[Code]
const
  TrialService = 'RampartTrial';
  TrialAccount = 'NT SERVICE\RampartTrial';
  RampartKey = 'SOFTWARE\Rampart';
  { sc.exe's exit code for a service that doesn't exist (ERROR_SERVICE_DOES_NOT_EXIST). }
  NoSuchService = 1060;

var
  ChosenDataDir: String;

{ The data folder: the one recorded by an earlier install, or else this build's default. }
function DataDir(Param: String): String;
var
  Recorded: String;
begin
  if ChosenDataDir = '' then
  begin
    if RegQueryStringValue(HKLM64, RampartKey, 'DataDir', Recorded) and (Trim(Recorded) <> '') then
    begin
      ChosenDataDir := Trim(Recorded);
      { A line of [Code] must not start with a bracket: Inno would read a section header. }
      Log(Format('Rampart data folder: %s (recorded; this build''s default is %s)', [ChosenDataDir,
        ExpandConstant('{#DefaultDataDir}')]));
    end
    else
    begin
      ChosenDataDir := ExpandConstant('{#DefaultDataDir}');
      Log(Format('Rampart data folder: %s (this build''s default)', [ChosenDataDir]));
    end;
  end;
  Result := ChosenDataDir;
end;

{ S as a JSON string. A Windows path holds no control character and no double quote. }
function JsonString(const S: String): String;
begin
  Result := S;
  StringChangeEx(Result, '\', '\\', True);
  StringChangeEx(Result, '"', '\"', True);
  Result := '"' + Result + '"';
end;

function TrialFolder: String;
begin
  Result := ExpandConstant('{app}\trial');
end;

function TrialExe: String;
begin
  Result := TrialFolder + '\RampartTrial.exe';
end;

{ Runs a program, hidden, and waits; its exit code. }
function RunTool(const Exe, Params: String): Integer;
var
  ResultCode: Integer;
begin
  Log('Running ' + Exe + ' ' + Params);
  if not Exec(Exe, Params, '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
    RaiseException(Format('%s could not be started (%s)', [Exe, SysErrorMessage(ResultCode)]));
  Log(Format('%s exit code %d', [ExtractFileName(Exe), ResultCode]));
  Result := ResultCode;
end;

procedure MustRun(const Exe, Params, What: String);
var
  Code: Integer;
begin
  Code := RunTool(Exe, Params);
  if Code <> 0 then
    RaiseException(Format('%s (%s exit code %d)', [What, ExtractFileName(Exe), Code]));
end;

function ServiceExists: Boolean;
var
  Code: Integer;
begin
  Code := RunTool(ExpandConstant('{sys}\sc.exe'), 'query ' + TrialService);
  if (Code <> 0) and (Code <> NoSuchService) then
    RaiseException(Format('sc query %s exit code %d', [TrialService, Code]));
  Result := Code = 0;
end;

{ The account the service runs as, from `sc qc`. }
function ServiceAccount: String;
var
  ResultCode, I: Integer;
  Output: TExecOutput;
  Line: String;
begin
  Result := '';
  if not ExecAndCaptureOutput(ExpandConstant('{sys}\sc.exe'), 'qc ' + TrialService, '',
    SW_HIDE, ewWaitUntilTerminated, ResultCode, Output) or (ResultCode <> 0) then
    RaiseException(Format('sc qc %s exit code %d', [TrialService, ResultCode]));
  for I := 0 to GetArrayLength(Output.StdOut) - 1 do
  begin
    Line := Output.StdOut[I];
    if Pos('SERVICE_START_NAME', Line) > 0 then
    begin
      Result := Trim(Copy(Line, Pos(':', Line) + 1, Length(Line)));
      Exit;
    end;
  end;
end;

{ The service file with this build's version in it (installer/trial/RampartTrial.xml). }
procedure FillServiceFile;
var
  Path: String;
  Text: AnsiString;
  Filled: String;
begin
  Path := TrialFolder + '\RampartTrial.xml';
  if not LoadStringFromFile(Path, Text) then
    RaiseException('The service file can''t be read: ' + Path);
  Filled := String(Text);
  if StringChangeEx(Filled, '@VERSION@', '{#AppVersion}', True) <> 1 then
    RaiseException('The service file has no @VERSION@: ' + Path);
  if not SaveStringToFile(Path, AnsiString(Filled), False) then
    RaiseException('The service file can''t be written: ' + Path);
end;

{ config\install.json, only when the data folder has none: one that is there is never changed. }
procedure WriteInstallFile;
var
  Path: String;
  Lines: TArrayOfString;
begin
  Path := AddBackslash(DataDir('')) + 'config\install.json';
  if FileExists(Path) then
  begin
    Log('Keeping ' + Path);
    Exit;
  end;
  SetArrayLength(Lines, 1);
  Lines[0] := '{ "schema": 1, "dataDir": ' + JsonString(DataDir('')) + ' }';
  if not SaveStringsToUTF8FileWithoutBOM(Path, Lines, False) then
    RaiseException('install.json can''t be written: ' + Path);
  Log('Wrote ' + Path);
end;

{
  After the files and the DataDir value: install.json, then the service, installed the first
  time and started every time. An exception here fails Setup, which rolls the install back.
}
procedure SetUpTrial;
var
  Account: String;
begin
  WriteInstallFile;
  if not ServiceExists then
    MustRun(TrialExe, 'install', 'WinSW could not install the trial service');
  { The virtual account, from the service file; if WinSW set another, sc.exe sets this one. }
  Account := ServiceAccount;
  if CompareText(Account, TrialAccount) <> 0 then
  begin
    Log(Format('The service runs as %s; setting %s with sc config', [Account, TrialAccount]));
    MustRun(ExpandConstant('{sys}\sc.exe'), 'config ' + TrialService + ' obj= "' + TrialAccount + '"',
      'The trial service''s account could not be set');
    Account := ServiceAccount;
    if CompareText(Account, TrialAccount) <> 0 then
      RaiseException('The trial service runs as ' + Account + ', not ' + TrialAccount);
  end;
  Log('The trial service runs as ' + Account);
  { Only now does the account exist, so only now can it be given its work folder. }
  MustRun(ExpandConstant('{sys}\icacls.exe'),
    '"' + TrialFolder + '\work" /grant "' + TrialAccount + ':(OI)(CI)M"',
    'The trial service''s work folder could not be given to its account');
  MustRun(TrialExe, 'start', 'The trial service could not be started');
end;

{ Before any file is replaced: an installed service is stopped, and waited for. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  Result := '';
  if not ServiceExists then
    Exit;
  if not FileExists(TrialExe) then
  begin
    Result := 'The Rampart trial service is installed, but ' + TrialExe + ' is missing.';
    Exit;
  end;
  Code := RunTool(TrialExe, 'stopwait');
  if Code <> 0 then
    Result := Format('The Rampart trial service could not be stopped (WinSW exit code %d).', [Code]);
end;

{ Before the files go: the service is stopped and removed, and waited for. }
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Tries: Integer;
begin
  if CurUninstallStep <> usUninstall then
    Exit;
  if not ServiceExists then
    Exit;
  MustRun(TrialExe, 'stopwait', 'The trial service could not be stopped');
  MustRun(TrialExe, 'uninstall', 'The trial service could not be removed');
  Tries := 0;
  while ServiceExists and (Tries < 60) do
  begin
    Sleep(500);
    Tries := Tries + 1;
  end;
end;
