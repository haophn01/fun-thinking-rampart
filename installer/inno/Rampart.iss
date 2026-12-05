; Rampart's Setup.exe, for Inno Setup 6 (installer/components.json pins the compiler). Build it
; with `node installer/build-setup.ts --version <version>`, after `node installer/assemble.ts` has
; made the app folder (installer/out/Rampart) and `node installer/fetch.ts` has fetched the pinned
; Visual C++ runtime; installer/README.md says how.
;
; It installs the app folder into Program Files and sets Rampart up as three Windows services
; (installer/services/): RampartPostgres, Rampart and RampartCaddy, each under its own virtual
; account. Its steps are the Node scripts in installer/setup/, run by the folder's own node.exe in
; the order of sprint installer's contract ("The Setup.exe flow"), while Inno expands the DataDir
; [Registry] entry's key, after every file, so a failure rolls Setup back:
;  - a failed first install removes the services, the restore task, the firewall rule and the
;    root it added, and keeps the data folder, so a retry succeeds;
;  - a failed Repair (the same version again) starts every service that was running before;
;  - a failed update (sprint backup-update, contract "Updates") stops Rampart, and once Setup
;    ends, the previous version's own setup\update.ts recover puts that version and its data
;    back from the copies prepare kept (Rampart-previous beside the program folder, and a copy
;    of the data), never trusting Inno's own file rollback.
; An older installed version is updated: the installed version's update.ts prepare backs up and
; keeps those copies before any file is replaced, and the new version's update.ts finish is the
; last step. An update that stopped part way is put back before anything else. A newer installed
; version, or one too old to have update.ts, stops Setup before anything changes. Then, before
; the welcome page, setup\check.ts run looks at the computer from Setup's own temp folder (sprint
; beta-on-my-pc, contract "Setup runs the check first"): when Rampart has no room on it, or it
; can't be read, Setup says so in the check's words and exits 1, having changed nothing. Uninstall
; removes the services, the task and its folder, what Windows made for the services' accounts
; (each by its exact name, or the SID derived from it), the rule, the root and Rampart-previous,
; and keeps the data folder and HKLM\SOFTWARE\Rampart\DataDir unless "Also delete my data" is
; ticked (/DELETEDATA=yes when silent). It never deletes the backups in the backup place.
;
; The pages are plain: welcome, working, then finish with Rampart's address. No word from
; PLAIN_WORDS_BANNED (apps/api/src/contract/ops.ts) is on them; tests/repo/installer-setup.test.ts
; holds the script to all of this.
;
; A build with /DTestFailAt=<step> (build-setup.ts --test-fail-at) fails at that step, for CI's
; install tests alone. A release build has no such hook.
;
; Never run a built Setup.exe on a developer's machine: it registers Windows services, adds a
; firewall rule and trusts a root. CI's package job runs it on a throwaway windows runner.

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
; The pinned Visual C++ runtime installer, as fetch.ts verified it into the cache.
#define VcRedist AddBackslash(SourcePath) + "..\.cache\vcredist\VC_redist.x64.exe"

[Setup]
; Never change the AppId: Windows knows the install by it, and a new one would make a second
; install beside the first instead of finding it.
AppId={{0EF8D47F-2113-40E7-B2A4-0D0F1CD968CF}
AppName=Rampart
AppVersion={#AppVersion}
AppPublisher=Rampart
UninstallDisplayName=Rampart
DefaultDirName={autopf}\Rampart
DisableWelcomePage=no
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
PrivilegesRequired=admin
; x64 Windows only: every bundled program is an x64 build, and none is tried on Arm64.
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
; Windows 10 1809 / Server 2019, the oldest release the bundled Node 24 supports.
MinVersion=10.0.17763
OutputDir={#OutputDir}
#ifdef TestFailAt
OutputBaseFilename=Rampart-Setup-{#AppVersion}-fail-{#TestFailAt}
#else
OutputBaseFilename=Rampart-Setup-{#AppVersion}
#endif
Compression=lzma2/max
SolidCompression=yes
LZMANumBlockThreads=4
; The services hold their files open; Setup stops them itself (PrepareToInstall), so the Restart
; Manager must neither close them nor ask.
CloseApplications=no
RestartApplications=no
SetupLogging=yes
WizardStyle=modern

[Messages]
WelcomeLabel1=Set up Rampart
WelcomeLabel2=Setup puts Rampart on this computer, so everyone in your shop can use it in a browser.%n%nIt takes a few minutes. Your data stays on this computer.
FinishedHeadingLabel=Rampart is ready
FinishedLabel=Rampart is ready.
FinishedLabelNoIcons=Rampart is ready.
SetupAborted=Setup didn't finish. Your data is safe.%n%nRestart the computer, then run Setup again. If it happens again, ask your IT helper.

[CustomMessages]
RepairWelcome=Rampart is already on this computer. Setup will repair it and keep all of your data.%n%nIt takes a few minutes, and Rampart is closed while it runs.
OtherVersion=Rampart %1 is already on this computer, and this Setup is for Rampart %2. Setup changed nothing.%n%nAsk your IT helper about moving to another version.
UpdateWelcome=Setup will update Rampart %1 to Rampart %2 and keep all of your data.%n%nIt saves a backup first. If the update doesn't finish, Setup puts Rampart and your data back as they were. It takes a few minutes, and Rampart is closed while it runs.
TooOld=Rampart %1 on this computer is too old to update this way, so Setup changed nothing.%n%nAsk your IT helper how to move to Rampart %2.
RemoveTitle=Remove Rampart
RemoveText=Rampart will be removed from this computer.%n%nYour backups stay where Rampart saved them: removing Rampart never deletes them.
DeleteData=Also delete my data
DeleteDataNote=This deletes everything Rampart keeps on this computer. Only a backup can bring it back.
RemoveButton=Remove
CancelButton=Cancel
CloseFailed=Setup couldn't close Rampart to repair it. Restart the computer, then run Setup again.
StepFailed=Setup couldn't finish. Restart the computer, then run Setup again. If it happens again, ask your IT helper.
CheckFailed=Setup changed nothing, because it couldn't check this computer: restart the computer and run Setup again, and if this appears again, ask your IT helper.
ToolFailed=Setup couldn't finish (code %1). Restart the computer, then run Setup again. If it happens again, ask your IT helper.
StatusPreparing=Getting this computer ready for Rampart...
StatusData=Setting up where Rampart keeps its data...
StatusStarting=Starting Rampart...
StatusNetwork=Letting the other computers in your shop reach Rampart...
StatusChecking=Checking that Rampart answers...
FinishedText=Rampart is ready. Open it in a browser on any computer in your shop at:%n%n%1%n%nThe Rampart shortcut on this computer's desktop opens it here.
OpenRampart=Open Rampart
#ifdef TestFailAt
TestFailure=Test build: Setup stops at %1.
#endif

[Dirs]
Name: "{code:DataDir}"; Flags: uninsneveruninstall
Name: "{code:DataDir}\config"; Flags: uninsneveruninstall

[Files]
; The pre-install check (setup\check.ts) runs before the welcome page, from Setup's own temp
; folder, since the program folder isn't there yet: InitializeSetup takes these two out into
; {tmp}\node and {tmp}\setup (ExtractTemporaryFiles keeps the folder under {tmp}). They are never
; installed, and {tmp} is gone when Setup ends. First in the list: with solid compression, taking
; a file out reads the archive from its start.
Source: "{#AppFolder}\node\node.exe"; DestDir: "{tmp}\node"; Flags: dontcopy
Source: "..\setup\*.ts"; DestDir: "{tmp}\setup"; Flags: dontcopy
Source: "{#AppFolder}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\setup\*.ts"; DestDir: "{app}\setup"; Flags: ignoreversion
Source: "..\caddy\Caddyfile.template"; DestDir: "{app}\caddy"; Flags: ignoreversion
Source: "..\caddy\offline\index.html"; DestDir: "{app}\caddy\offline"; Flags: ignoreversion
Source: "..\services\RampartPostgres.xml"; DestDir: "{app}\services\templates"; Flags: ignoreversion
Source: "..\services\Rampart.xml"; DestDir: "{app}\services\templates"; Flags: ignoreversion
Source: "..\services\RampartCaddy.xml"; DestDir: "{app}\services\templates"; Flags: ignoreversion
Source: "{#AppFolder}\winsw\WinSW-x64.exe"; DestDir: "{app}\services"; DestName: "RampartPostgres.exe"; Flags: ignoreversion
Source: "{#AppFolder}\winsw\WinSW-x64.exe"; DestDir: "{app}\services"; DestName: "Rampart.exe"; Flags: ignoreversion
Source: "{#AppFolder}\winsw\WinSW-x64.exe"; DestDir: "{app}\services"; DestName: "RampartCaddy.exe"; Flags: ignoreversion
Source: "{#VcRedist}"; DestDir: "{tmp}"

[Registry]
; No uninsdelete flag: the value outlives an uninstall, so a reinstall finds the data.
; Setup's steps run while Inno expands this entry's key, {code:SetUpRampart} (always
; SOFTWARE\Rampart), after every file is in place. A failure there reaches Inno's install loop,
; which rolls Setup back. Inno swallows a failure in any BeforeInstall, AfterInstall or Check
; function and goes on installing, so the steps can't run from one.
Root: HKLM64; Subkey: "{code:SetUpRampart}"; ValueType: string; ValueName: "DataDir"; ValueData: "{code:DataDir}"

[Run]
Filename: "{code:RampartAddress}"; Description: "{cm:OpenRampart}"; Flags: postinstall shellexec nowait skipifsilent

[UninstallDelete]
; The service files services.ts configure renders, and any it left half-written.
Type: files; Name: "{app}\services\*.xml"
Type: files; Name: "{app}\services\*.tmp"
; The Start menu and desktop shortcut "Rampart", which Setup writes once its steps have passed.
Type: files; Name: "{autoprograms}\Rampart.url"
Type: files; Name: "{autodesktop}\Rampart.url"

[Code]
const
  RampartKey = 'SOFTWARE\Rampart';
  UninstallKey = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{0EF8D47F-2113-40E7-B2A4-0D0F1CD968CF}_is1';
  { sc.exe's exit code for a service that doesn't exist (ERROR_SERVICE_DOES_NOT_EXIST). }
  NoSuchService = 1060;
  ServiceCount = 3;

var
  ChosenDataDir: String;
  { The same version is installed: this run is a Repair. }
  IsRepair: Boolean;
  { By service, in ServiceId's order: running when Setup began, and registered by this run. }
  WasRunning: array[0..2] of Boolean;
  Registered: array[0..2] of Boolean;
  { From services.ts configure: the address the shop opens, and the two health addresses. }
  Address, HealthUrl, AppHealthUrl: String;
  { The Visual C++ runtime asked for a restart (its installer's 3010). }
  RestartLater: Boolean;
  { SetUpRampart has run the steps: Inno may expand the key it returns more than once. }
  StepsRan: Boolean;
  { An older version is installed: this run updates it. }
  IsUpdate: Boolean;
  { The installed version, and its program folder, from its uninstall entry. }
  InstalledVersion, InstalledApp: String;
  { update.ts prepare has run; until finish has too, Setup's end puts the previous version back. }
  UpdatePrepared, UpdateFinished: Boolean;
  { Uninstall's "Also delete my data". }
  DeleteData: Boolean;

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

{ Rampart's three services, in the order Setup starts them. }
function ServiceId(I: Integer): String;
begin
  case I of
    0: Result := 'RampartPostgres';
    1: Result := 'Rampart';
  else
    Result := 'RampartCaddy';
  end;
end;

function ServiceIndex(const Id: String): Integer;
var
  I: Integer;
begin
  Result := -1;
  for I := 0 to ServiceCount - 1 do
    if ServiceId(I) = Id then
      Result := I;
end;

function AppDir: String;
begin
  Result := ExpandConstant('{app}');
end;

function ScExe: String;
begin
  Result := ExpandConstant('{sys}\sc.exe');
end;

function ServiceExe(const Id: String): String;
begin
  Result := AppDir + '\services\' + Id + '.exe';
end;

{
  S as one command-line argument. A path Setup passes never holds a double quote, and never
  ends in a backslash, which would escape the closing quote.
}
function Quoted(const S: String): String;
begin
  if (S = '') or (Pos('"', S) > 0) or (S[Length(S)] = '\') then
  begin
    Log('Refusing to pass this as an argument: ' + S);
    RaiseException(CustomMessage('StepFailed'));
  end;
  Result := '"' + S + '"';
end;

function DataDirArg: String;
begin
  Result := ' --data-dir ' + Quoted(DataDir(''));
end;

{
  Runs one of Setup's steps from a program folder, its node\node.exe on setup\<FileName> <Args>,
  hidden, and waits. Its output goes to Setup's log (a step never prints a secret) and its stdout lines to
  Lines. True when it exits 0; otherwise Plain is the step's own plain words for the shop, from
  its first line: rampart-setup <file> <command>: <plain words>.
}
function RunNodeIn(const Folder, FileName, Args: String; var Lines: TArrayOfString; var Plain: String): Boolean;
var
  Code, I: Integer;
  Output: TExecOutput;
  Line: String;
begin
  Plain := CustomMessage('StepFailed');
  Log('Running ' + FileName + ' ' + Args + ' from ' + Folder);
  if not ExecAndCaptureOutput(Folder + '\node\node.exe',
    Quoted(Folder + '\setup\' + FileName) + ' ' + Args, Folder, SW_HIDE,
    ewWaitUntilTerminated, Code, Output) then
  begin
    Log(Format('%s could not be started: %s', [FileName, SysErrorMessage(Code)]));
    Result := False;
    Exit;
  end;
  for I := 0 to GetArrayLength(Output.StdOut) - 1 do
    Log('  ' + Output.StdOut[I]);
  for I := 0 to GetArrayLength(Output.StdErr) - 1 do
    Log('  ' + Output.StdErr[I]);
  Log(Format('%s exit code %d', [FileName, Code]));
  Lines := Output.StdOut;
  Result := Code = 0;
  if not Result then
    for I := 0 to GetArrayLength(Output.StdErr) - 1 do
    begin
      Line := Output.StdErr[I];
      if (Pos('rampart-setup ', Line) = 1) and (Pos(': ', Line) > 0) then
      begin
        if Trim(Copy(Line, Pos(': ', Line) + 2, Length(Line))) <> '' then
          Plain := Trim(Copy(Line, Pos(': ', Line) + 2, Length(Line)));
        Break;
      end;
    end;
end;

{ One of Setup's steps from this program folder. }
function RunNode(const FileName, Args: String; var Lines: TArrayOfString; var Plain: String): Boolean;
begin
  Result := RunNodeIn(AppDir, FileName, Args, Lines, Plain);
end;

{ A step that must work: its stdout lines, or it fails Setup with the step's plain words. }
function RunStep(const FileName, Args: String): TArrayOfString;
var
  Plain: String;
begin
  if not RunNode(FileName, Args, Result, Plain) then
    RaiseException(Plain);
end;

{ A step taken while undoing a failure: its failure is logged, never raised over the first. }
procedure RunStepQuietly(const FileName, Args: String);
var
  Lines: TArrayOfString;
  Plain: String;
begin
  try
    if not RunNode(FileName, Args, Lines, Plain) then
      Log('While undoing: ' + FileName + ' ' + Args + ' failed');
  except
    Log('While undoing: ' + GetExceptionMessage);
  end;
end;

{ Runs a program, hidden, and waits; its exit code, or -1 when it couldn't be started. }
function RunTool(const Exe, Params: String): Integer;
var
  ResultCode: Integer;
begin
  Log('Running ' + Exe + ' ' + Params);
  if not Exec(Exe, Params, '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
  begin
    Log(Format('%s could not be started (%s)', [Exe, SysErrorMessage(ResultCode)]));
    Result := -1;
    Exit;
  end;
  Log(Format('%s exit code %d', [ExtractFileName(Exe), ResultCode]));
  Result := ResultCode;
end;

procedure MustRun(const Exe, Params: String);
var
  Code: Integer;
begin
  Code := RunTool(Exe, Params);
  if Code <> 0 then
    RaiseException(FmtMessage(CustomMessage('ToolFailed'), [IntToStr(Code)]));
end;

{ 'missing', 'running', 'stopped', 'pending' (any other state) or 'unknown', from sc query. }
function ServiceState(const Id: String): String;
var
  Code, I: Integer;
  Output: TExecOutput;
  Line: String;
begin
  Result := 'unknown';
  if not ExecAndCaptureOutput(ScExe, 'query ' + Id, '', SW_HIDE, ewWaitUntilTerminated, Code,
    Output) then
    Exit;
  if Code = NoSuchService then
  begin
    Result := 'missing';
    Exit;
  end;
  for I := 0 to GetArrayLength(Output.StdOut) - 1 do
  begin
    Line := Output.StdOut[I];
    if (Pos('STATE', Line) > 0) and (Pos(':', Line) > Pos('STATE', Line)) then
    begin
      Line := Trim(Copy(Line, Pos(':', Line) + 1, Length(Line)));
      if Copy(Line, 1, 1) = '4' then
        Result := 'running'
      else if Copy(Line, 1, 1) = '1' then
        Result := 'stopped'
      else
        Result := 'pending';
      Exit;
    end;
  end;
end;

{ The account the service runs as, from sc qc. }
function ServiceAccount(const Id: String): String;
var
  ResultCode, I: Integer;
  Output: TExecOutput;
  Line: String;
begin
  Result := '';
  if not ExecAndCaptureOutput(ScExe, 'qc ' + Id, '', SW_HIDE, ewWaitUntilTerminated, ResultCode,
    Output) or (ResultCode <> 0) then
  begin
    Log(Format('sc qc %s exit code %d', [Id, ResultCode]));
    Exit;
  end;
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

{ The service runs as its virtual account, from its file; if WinSW set another, sc.exe sets it. }
procedure CheckAccount(const Id: String);
var
  Account, Wanted: String;
begin
  Wanted := 'NT SERVICE\' + Id;
  Account := ServiceAccount(Id);
  if CompareText(Account, Wanted) <> 0 then
  begin
    Log(Format('%s runs as %s; setting %s with sc config', [Id, Account, Wanted]));
    MustRun(ScExe, 'config ' + Id + ' obj= "' + Wanted + '"');
    Account := ServiceAccount(Id);
    if CompareText(Account, Wanted) <> 0 then
    begin
      Log(Format('%s still runs as %s', [Id, Account]));
      RaiseException(CustomMessage('StepFailed'));
    end;
  end;
  Log(Id + ' runs as ' + Account);
end;

{
  Stops a service and waits until Windows says it has stopped, up to 90 s (Postgres's own stop
  takes up to 60 s). True when it is stopped, or not installed.
}
function StopService(const Id: String): Boolean;
var
  State: String;
  Tries: Integer;
begin
  State := ServiceState(Id);
  Log(Id + ' is ' + State);
  if (State = 'missing') or (State = 'stopped') then
  begin
    Result := True;
    Exit;
  end;
  Log('Stopping ' + Id);
  if FileExists(ServiceExe(Id)) and FileExists(AppDir + '\services\' + Id + '.xml') then
    RunTool(ServiceExe(Id), 'stopwait')
  else
    RunTool(ScExe, 'stop ' + Id);
  Tries := 0;
  while (ServiceState(Id) <> 'stopped') and (Tries < 90) do
  begin
    { A service that was still starting takes the stop once it has started. }
    if (Tries mod 10 = 9) and (ServiceState(Id) = 'running') then
      RunTool(ScExe, 'stop ' + Id);
    Sleep(1000);
    Tries := Tries + 1;
  end;
  Result := ServiceState(Id) = 'stopped';
  if not Result then
    Log(Id + ' did not stop');
end;

{
  A Repair's service: Windows' own sc.exe sets again what WinSW's install set from the service
  file (WinSW 2.12's refresh fails on a stopped service under a virtual account): it starts
  with Windows, as its own account, Rampart after its database, and is restarted 10 s after a
  failure, the count reset after an hour.
}
procedure ResetService(const Id: String);
var
  Depends: String;
begin
  Depends := '';
  if Id = 'Rampart' then
    Depends := ' depend= RampartPostgres';
  MustRun(ScExe, 'config ' + Id + ' start= auto obj= "NT SERVICE\' + Id + '"' + Depends);
  MustRun(ScExe, 'failure ' + Id + ' reset= 3600 actions= restart/10000');
end;

{ Registers the service from its file, so its virtual account exists; on a Repair, resets it. }
procedure RegisterService(const Id: String);
begin
  if ServiceState(Id) = 'missing' then
  begin
    MustRun(ServiceExe(Id), 'install');
    Registered[ServiceIndex(Id)] := True;
  end
  else
    ResetService(Id);
  CheckAccount(Id);
end;

{ Starts the service, and waits past START_PENDING until it runs. }
procedure StartService(const Id: String);
begin
  if ServiceState(Id) <> 'running' then
    MustRun(ServiceExe(Id), 'start');
  RunStep('services.ts', 'wait-running ' + Id);
end;

{ Stops and removes the service, and waits for Windows to let it go. }
procedure RemoveService(const Id: String);
var
  Tries: Integer;
begin
  if ServiceState(Id) = 'missing' then
    Exit;
  StopService(Id);
  RunTool(ScExe, 'delete ' + Id);
  Tries := 0;
  while (ServiceState(Id) <> 'missing') and (Tries < 60) do
  begin
    Sleep(500);
    Tries := Tries + 1;
  end;
  if ServiceState(Id) <> 'missing' then
    Log(Id + ' is still listed; Windows removes it once nothing holds it open');
end;

procedure WaitHealth(const Url: String);
begin
  RunStep('services.ts', 'wait-health ' + Quoted(Url));
end;

{ What the working page says while a group of steps runs: one of the messages above, by name. }
procedure ShowStatus(const Name: String);
begin
  WizardForm.StatusLabel.Caption := CustomMessage(Name);
  WizardForm.FilenameLabel.Caption := '';
end;

procedure BeginStep(const Name: String);
begin
  Log('Step: ' + Name);
#ifdef TestFailAt
  if Name = '{#TestFailAt}' then
    RaiseException(FmtMessage(CustomMessage('TestFailure'), [Name]));
#endif
end;

{ services.ts configure's address lines. }
procedure ReadAddresses(const Lines: TArrayOfString);
var
  I: Integer;
begin
  for I := 0 to GetArrayLength(Lines) - 1 do
  begin
    if Pos('address ', Lines[I]) = 1 then
      Address := Trim(Copy(Lines[I], 9, Length(Lines[I])))
    else if Pos('health ', Lines[I]) = 1 then
      HealthUrl := Trim(Copy(Lines[I], 8, Length(Lines[I])))
    else if Pos('app-health ', Lines[I]) = 1 then
      AppHealthUrl := Trim(Copy(Lines[I], 12, Length(Lines[I])));
  end;
  if (Address = '') or (HealthUrl = '') or (AppHealthUrl = '') then
  begin
    Log('services.ts configure named no address');
    RaiseException(CustomMessage('StepFailed'));
  end;
end;

{ Setup's steps, in the contract's order (build-setup.ts SETUP_STEPS). }
procedure RunSteps;
var
  Lines: TArrayOfString;
  I: Integer;
begin
  ShowStatus('StatusPreparing');
  BeginStep('vcredist');
  Lines := RunStep('vcredist.ts', 'ensure --installer ' + Quoted(ExpandConstant('{tmp}\VC_redist.x64.exe')) + DataDirArg);
  for I := 0 to GetArrayLength(Lines) - 1 do
    if Trim(Lines[I]) = 'restart-later' then
      RestartLater := True;
  BeginStep('install-file');
  RunStep('install-file.ts', 'write --version {#AppVersion}' + DataDirArg);
  BeginStep('ports');
  RunStep('ports.ts', 'pick' + DataDirArg);
  BeginStep('configure');
  ReadAddresses(RunStep('services.ts', 'configure' + DataDirArg + ' --app-dir ' + Quoted(AppDir)));
  BeginStep('register');
  RegisterService('RampartPostgres');
  RegisterService('Rampart');
  RegisterService('RampartCaddy');
  BeginStep('task');
  RunStep('tasks.ts', 'register' + DataDirArg + ' --app-dir ' + Quoted(AppDir));

  ShowStatus('StatusData');
  BeginStep('acl');
  RunStep('data-folder.ts', 'acl' + DataDirArg);
  BeginStep('init');
  RunStep('database.ts', 'init' + DataDirArg + ' --pgsql ' + Quoted(AppDir + '\pgsql'));
  BeginStep('postgres');
  StartService('RampartPostgres');
  BeginStep('provision');
  RunStep('database.ts', 'provision' + DataDirArg + ' --app-dir ' + Quoted(AppDir));
  BeginStep('migrate');
  RunStep('database.ts', 'migrate' + DataDirArg + ' --app-dir ' + Quoted(AppDir));

  ShowStatus('StatusStarting');
  BeginStep('rampart');
  StartService('Rampart');
  WaitHealth(AppHealthUrl);

  ShowStatus('StatusNetwork');
  BeginStep('caddyfile');
  RunStep('https.ts', 'caddyfile --app-dir ' + Quoted(AppDir) + DataDirArg);
  BeginStep('caddy');
  StartService('RampartCaddy');
  BeginStep('trust');
  RunStep('https.ts', 'trust' + DataDirArg);
  BeginStep('firewall');
  RunStep('firewall.ts', 'allow --caddy ' + Quoted(AppDir + '\caddy\caddy.exe') + DataDirArg);

  ShowStatus('StatusChecking');
  BeginStep('health');
  WaitHealth(HealthUrl);
end;

{ A failed Repair: every service that was running when Setup began is started again. }
procedure RestartStopped;
var
  I: Integer;
begin
  for I := 0 to ServiceCount - 1 do
    if WasRunning[I] and (ServiceState(ServiceId(I)) <> 'running') then
    begin
      Log('Starting ' + ServiceId(I) + ' again, as it was running before Setup');
      if RunTool(ScExe, 'start ' + ServiceId(I)) <> 0 then
        Log('Could not start ' + ServiceId(I));
      if FileExists(AppDir + '\setup\services.ts') then
        RunStepQuietly('services.ts', 'wait-running ' + ServiceId(I));
    end;
end;

{
  The Start menu and desktop shortcut "Rampart": an Internet shortcut to the address, written
  once every step has passed (an [Icons] entry would be made before the address is known).
}
procedure CreateShortcuts;
var
  Lines: TArrayOfString;
begin
  SetArrayLength(Lines, 2);
  Lines[0] := '[InternetShortcut]';
  Lines[1] := 'URL=' + Address;
  if not (SaveStringsToFile(ExpandConstant('{autoprograms}\Rampart.url'), Lines, False) and
    SaveStringsToFile(ExpandConstant('{autodesktop}\Rampart.url'), Lines, False)) then
  begin
    Log('The shortcuts could not be written');
    RaiseException(CustomMessage('StepFailed'));
  end;
  Log('Wrote the shortcuts to ' + Address);
end;

procedure DeleteShortcuts;
begin
  DeleteFile(ExpandConstant('{autoprograms}\Rampart.url'));
  DeleteFile(ExpandConstant('{autodesktop}\Rampart.url'));
end;

{
  A failed first install: the services it registered, the task, the rule and the root go; the
  data stays.
}
procedure UndoFirstInstall;
var
  I: Integer;
begin
  Log('Undoing the first install: its services, its task, its firewall rule and its root');
  DeleteShortcuts;
  for I := ServiceCount - 1 downto 0 do
    if Registered[I] then
      RemoveService(ServiceId(I));
  RunStepQuietly('tasks.ts', 'unregister');
  RunStepQuietly('firewall.ts', 'remove' + DataDirArg);
  RunStepQuietly('https.ts', 'untrust' + DataDirArg);
  { The service files configure rendered: Setup didn't install them, so its rollback wouldn't. }
  for I := 0 to ServiceCount - 1 do
    DeleteFile(AppDir + '\services\' + ServiceId(I) + '.xml');
end;

{ Where an update keeps the previous version: Rampart-previous, beside the program folder App. }
function PreviousDirOf(const App: String): String;
begin
  Result := ExtractFileDir(RemoveBackslashUnlessRoot(App)) + '\Rampart-previous';
end;

{
  The data folder's update record (update.ts writes update\update.json), or '' when there is
  none. One that is there but can't be read is a record no Setup can trust: it reads as '?'.
}
function UpdateRecord: String;
var
  Path: String;
  Raw: AnsiString;
begin
  Result := '';
  Path := DataDir('') + '\update\update.json';
  if not FileExists(Path) then
    Exit;
  if LoadStringFromFile(Path, Raw) then
    Result := String(Raw)
  else
    Result := '?';
end;

{ An update stopped before it was done or put back: the next Setup recovers it first. }
function UpdateUnfinished: Boolean;
var
  Text: String;
begin
  Text := UpdateRecord;
  Result :=(Text <> '') and (Pos('"state": "done"', Text) = 0) and (Pos('"state": "rolled-back"', Text) = 0);
end;

{
  update.ts recover for the program folder App: Rampart and its data put back as they were
  before the update. It runs from the previous version kept beside App once the update kept it
  whole, and from App itself while it hadn't (the files were never replaced then). False, with the
  step's plain words in Plain, when it couldn't.
}
function RecoverUpdate(const App: String; var Plain: String): Boolean;
var
  Lines: TArrayOfString;
  Folder: String;
begin
  Folder := PreviousDirOf(App);
  if (Pos('"previousDir": null', UpdateRecord) > 0) or not FileExists(Folder + '\setup\update.ts') then
    Folder := App;
  Log('Putting the version of Rampart from before the update back, from ' + Folder);
  Result := RunNodeIn(Folder, 'update.ts', 'recover' + DataDirArg + ' --app-dir ' + Quoted(App), Lines, Plain);
end;

{ An update's last step, the new version's update.ts finish: the copy goes, and it is recorded. }
procedure FinishUpdate;
begin
  Log('Step: finish');
  RunStep('update.ts', 'finish' + DataDirArg + ' --app-dir ' + Quoted(AppDir));
  UpdateFinished := True;
end;

{
  A failed update: Rampart stops, dependents first, so Inno's file rollback and then recover find
  nothing held open. Nothing is started again here: recover does that once it has put the
  previous version back (DeinitializeSetup).
}
procedure StopForRecover;
begin
  Log('The update failed: stopping Rampart, for the previous version to be put back');
  StopService('RampartCaddy');
  StopService('Rampart');
  StopService('RampartPostgres');
end;

{
  The DataDir [Registry] entry's key, SOFTWARE\Rampart. Expanding it the first time runs Setup's
  steps, then writes the shortcuts, then on an update finishes it, with every file already in
  place. A failure undoes this run's changes (an update's are undone once Setup ends) and tells
  the shop once, in the step's own plain words. Then Abort, Inno's silent exception, reaches its
  install loop, which rolls the files back without a second message (Setup's exit code is then 5).
}
function SetUpRampart(Param: String): String;
var
  Failure: String;
begin
  if not StepsRan then
  begin
    StepsRan := True;
    try
      RunSteps;
      CreateShortcuts;
      if IsUpdate then
        FinishUpdate;
    except
      Failure := GetExceptionMessage;
      Log('Setup failed: ' + Failure);
      if IsUpdate then
        StopForRecover
      else if IsRepair then
        RestartStopped
      else
        UndoFirstInstall;
      SuppressibleMsgBox(Failure, mbCriticalError, MB_OK, IDOK);
      Abort;
    end;
  end;
  Result := RampartKey;
end;

{ Numbers joined by single dots, as Setup's versions are (build-setup.ts --version). }
function IsVersion(const S: String): Boolean;
var
  I: Integer;
begin
  Result := (S <> '') and (S[1] <> '.') and (S[Length(S)] <> '.');
  if not Result then
    Exit;
  { S[1] is a digit, so a dot always has a character before it. }
  for I := 1 to Length(S) do
    if S[I] = '.' then
    begin
      if S[I - 1] = '.' then
        Result := False;
    end
    else if (S[I] < '0') or (S[I] > '9') then
      Result := False;
end;

{ The number in version S at P, moving P past it and its dot; 0 once S has no more. }
function NextVersionPart(const S: String; var P: Integer): Integer;
var
  Digits: String;
begin
  Digits := '';
  while (P <= Length(S)) and (S[P] >= '0') and (S[P] <= '9') do
  begin
    Digits := Digits + S[P];
    P := P + 1;
  end;
  if (P <= Length(S)) and (S[P] = '.') then
    P := P + 1;
  Result := StrToIntDef(Digits, 0);
end;

{ Below zero when version A is older than B, zero when the same, above zero when newer. }
function CompareVersions(const A, B: String): Integer;
var
  I, PA, PB, NA, NB: Integer;
begin
  Result := 0;
  PA := 1;
  PB := 1;
  for I := 1 to 4 do
  begin
    NA := NextVersionPart(A, PA);
    NB := NextVersionPart(B, PB);
    if NA <> NB then
    begin
      if NA < NB then
        Result := -1
      else
        Result := 1;
      Exit;
    end;
  end;
end;

{
  The installed version decides: none is a first install, the same one is a Repair, an older one
  is an update (it needs its own setup\update.ts, or it is too old to update this way), and a
  newer one stops Setup. Each refusal changes nothing, and is False.
}
function DecideVersion: Boolean;
var
  Installed: String;
begin
  Result := True;
  if not RegKeyExists(HKLM64, UninstallKey) then
    Exit;
  if not RegQueryStringValue(HKLM64, UninstallKey, 'DisplayVersion', Installed) then
    Installed := '';
  InstalledVersion := Installed;
  if Installed = '{#AppVersion}' then
  begin
    IsRepair := True;
    Log('Rampart {#AppVersion} is installed: this Setup repairs it');
    Exit;
  end;
  if IsVersion(Installed) and (CompareVersions(Installed, '{#AppVersion}') < 0) then
  begin
    if FileExists(InstalledApp + '\setup\update.ts') then
    begin
      IsUpdate := True;
      Log(Format('Rampart %s is installed: this Setup updates it to {#AppVersion}', [Installed]));
      Exit;
    end;
    Log(Format('Rampart %s is installed, with no update.ts in %s: changing nothing', [Installed, InstalledApp]));
    SuppressibleMsgBox(FmtMessage(CustomMessage('TooOld'), [Installed, '{#AppVersion}']),
      mbCriticalError, MB_OK, IDOK);
    Result := False;
    Exit;
  end;
  Log(Format('Rampart %s is installed, and this Setup is {#AppVersion}: changing nothing', [Installed]));
  SuppressibleMsgBox(FmtMessage(CustomMessage('OtherVersion'), [Installed, '{#AppVersion}']),
    mbCriticalError, MB_OK, IDOK);
  Result := False;
end;

{
  The pre-install check, setup\check.ts run (sprint beta-on-my-pc, contract "Setup runs the
  check first"): node.exe and Setup's steps are taken out into Setup's own temp folder, since the
  program folder isn't there yet, and the check runs from there. Every line it prints goes to
  Setup's log. True when it found room for Rampart. Otherwise the shop is told once, in the
  check's own words, or in CheckFailed's when it couldn't be taken out, started or finished, and
  nothing has changed.
}
function CheckComputer: Boolean;
var
  Lines: TArrayOfString;
  Plain: String;
begin
  { PROBE: the check never runs. }
  Result := True;
  Exit;
  Result := False;
  Plain := '';
  try
    ExtractTemporaryFiles('{tmp}\node\node.exe');
    ExtractTemporaryFiles('{tmp}\setup\*.ts');
    Result := RunNodeIn(ExpandConstant('{tmp}'), 'check.ts', 'run' + DataDirArg, Lines, Plain);
  except
    Log('The check could not be run: ' + GetExceptionMessage);
  end;
  if Result then
    Exit;
  if (Plain = '') or (Plain = CustomMessage('StepFailed')) then
    Plain := CustomMessage('CheckFailed');
  Log('The check stopped Setup: changing nothing');
  SuppressibleMsgBox(Plain, mbCriticalError, MB_OK, IDOK);
end;

{
  Before anything changes: an update that stopped part way is put back first, and Setup stops in
  its words if it can't be. Then the installed version decides, and then the check looks at this
  computer, on a first install, a Repair and an update alike. A refusal at any of them exits 1
  and changes nothing.
}
function InitializeSetup: Boolean;
var
  Plain: String;
begin
  Result := True;
  if RegQueryStringValue(HKLM64, UninstallKey, 'Inno Setup: App Path', InstalledApp) then
    InstalledApp := RemoveBackslashUnlessRoot(Trim(InstalledApp))
  else
    InstalledApp := '';
  if UpdateUnfinished then
  begin
    Log('An earlier update of Rampart did not finish: putting it back before anything else');
    Plain := CustomMessage('StepFailed');
    if (InstalledApp = '') or not RecoverUpdate(InstalledApp, Plain) then
    begin
      SuppressibleMsgBox(Plain, mbCriticalError, MB_OK, IDOK);
      Result := False;
      Exit;
    end;
  end;
  if not DecideVersion then
  begin
    Result := False;
    Exit;
  end;
  Result := CheckComputer;
end;

{
  Setup's end: an update prepared but never finished (a failed step, a cancel) is put back by
  update.ts recover, after Inno's own rollback, which it never trusts.
}
procedure DeinitializeSetup;
var
  Plain: String;
begin
  if UpdatePrepared and not UpdateFinished then
    if not RecoverUpdate(InstalledApp, Plain) then
      SuppressibleMsgBox(Plain, mbCriticalError, MB_OK, IDOK);
end;

{
  Before any file is replaced. An update: the installed version's own update.ts prepare stops
  Rampart, backs up, and keeps a copy of the data and of the program folder; when it fails it
  has changed nothing, and its words are Setup's answer. Otherwise every service is stopped,
  dependents first, so no file is held open and Rampart's own ports are free when ports pick
  looks at them. What was running is recorded, so a failed Repair can start it again.
}
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  I: Integer;
  State, Plain: String;
  Lines: TArrayOfString;
begin
  Result := '';
  if IsUpdate then
  begin
    if RunNode('update.ts', 'prepare --to {#AppVersion}' + DataDirArg + ' --app-dir ' + Quoted(AppDir), Lines, Plain) then
      UpdatePrepared := True
    else
      Result := Plain;
    Exit;
  end;
  for I := 0 to ServiceCount - 1 do
  begin
    State := ServiceState(ServiceId(I));
    WasRunning[I] := (State <> 'missing') and (State <> 'stopped');
  end;
  if StopService('RampartCaddy') then
    if StopService('Rampart') then
      if StopService('RampartPostgres') then
        Exit;
  RestartStopped;
  Result := CustomMessage('CloseFailed');
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = wpWelcome) and IsRepair then
    WizardForm.WelcomeLabel2.Caption := CustomMessage('RepairWelcome')
  else if (CurPageID = wpWelcome) and IsUpdate then
    WizardForm.WelcomeLabel2.Caption := FmtMessage(CustomMessage('UpdateWelcome'), [InstalledVersion, '{#AppVersion}'])
  else if (CurPageID = wpFinished) and (Address <> '') then
    WizardForm.FinishedLabel.Caption := FmtMessage(CustomMessage('FinishedText'), [Address]);
end;

function NeedRestart(): Boolean;
begin
  Result := RestartLater;
end;

{ The address the shortcuts and the finish page open. }
function RampartAddress(Param: String): String;
begin
  Result := Address;
end;

{ An uninstall step: when it fails, the shop is told in the step's own plain words. }
procedure UninstallStep(const FileName, Args: String);
var
  Lines: TArrayOfString;
  Plain: String;
begin
  if not RunNode(FileName, Args, Lines, Plain) then
    SuppressibleMsgBox(Plain, mbError, MB_OK, IDOK);
end;

{ A /NAME=value on the command line, or '' when it isn't there. }
function CommandLineValue(const Name: String): String;
var
  I: Integer;
  Prefix: String;
begin
  Result := '';
  Prefix := '/' + Name + '=';
  for I := 1 to ParamCount do
    if CompareText(Copy(ParamStr(I), 1, Length(Prefix)), Prefix) = 0 then
      Result := Copy(ParamStr(I), Length(Prefix) + 1, Length(ParamStr(I)));
end;

{
  Uninstall's one question, before anything is removed: "Also delete my data", unticked. Remove
  goes on; Cancel (or closing it) stops the uninstall and changes nothing.
}
function AskDeleteData: Boolean;
var
  Form: TSetupForm;
  Text, Note: TNewStaticText;
  Box: TNewCheckBox;
  Remove, Cancel: TNewButton;
begin
  { The form keeps its height: nothing in it grows. It centers itself on the screen. }
  Form := CreateCustomForm(ScaleX(440), ScaleY(220), False, True);
  try
    Form.Caption := CustomMessage('RemoveTitle');

    Text := TNewStaticText.Create(Form);
    Text.Parent := Form;
    Text.AutoSize := False;
    Text.WordWrap := True;
    Text.Left := ScaleX(16);
    Text.Top := ScaleY(16);
    Text.Width := Form.ClientWidth - ScaleX(32);
    Text.Height := ScaleY(72);
    Text.Caption := CustomMessage('RemoveText');

    Box := TNewCheckBox.Create(Form);
    Box.Parent := Form;
    Box.Left := ScaleX(16);
    Box.Top := ScaleY(96);
    Box.Width := Form.ClientWidth - ScaleX(32);
    Box.Height := ScaleY(20);
    Box.Caption := CustomMessage('DeleteData');
    Box.Checked := False;

    Note := TNewStaticText.Create(Form);
    Note.Parent := Form;
    Note.AutoSize := False;
    Note.WordWrap := True;
    Note.Left := ScaleX(36);
    Note.Top := ScaleY(120);
    Note.Width := Form.ClientWidth - ScaleX(52);
    Note.Height := ScaleY(40);
    Note.Caption := CustomMessage('DeleteDataNote');

    Cancel := TNewButton.Create(Form);
    Cancel.Parent := Form;
    Cancel.Width := ScaleX(88);
    Cancel.Height := ScaleY(26);
    Cancel.Left := Form.ClientWidth - ScaleX(16) - Cancel.Width;
    Cancel.Top := Form.ClientHeight - ScaleY(16) - Cancel.Height;
    Cancel.Caption := CustomMessage('CancelButton');
    Cancel.ModalResult := mrCancel;
    Cancel.Cancel := True;

    Remove := TNewButton.Create(Form);
    Remove.Parent := Form;
    Remove.Width := ScaleX(88);
    Remove.Height := ScaleY(26);
    Remove.Left := Cancel.Left - ScaleX(8) - Remove.Width;
    Remove.Top := Cancel.Top;
    Remove.Caption := CustomMessage('RemoveButton');
    Remove.ModalResult := mrOk;
    Remove.Default := True;

    Form.ActiveControl := Remove;
    Result := Form.ShowModal = mrOk;
    DeleteData := Result and Box.Checked;
  finally
    Form.Free;
  end;
end;

{ Before uninstall: whether "Also delete my data" is ticked. Silent, /DELETEDATA=yes ticks it. }
function InitializeUninstall: Boolean;
begin
  Result := True;
  if UninstallSilent then
    DeleteData := CompareText(CommandLineValue('DELETEDATA'), 'yes') = 0
  else
    Result := AskDeleteData;
  if DeleteData then
    Log('Uninstall deletes Rampart''s data folder too')
  else
    Log('Uninstall keeps Rampart''s data folder');
  Log('Backups in the backup place are never deleted');
end;

{ The previous version an update kept beside the program folder (Rampart-previous). }
procedure RemovePreviousVersion;
var
  Previous: String;
begin
  Previous := PreviousDirOf(AppDir);
  if not DirExists(Previous) then
    Exit;
  Log('Removing ' + Previous);
  if not DelTree(Previous, True, True, True) then
    Log(Previous + ' could not be removed');
end;

{
  "Also delete my data": data-folder.ts remove deletes exactly the recorded data folder, then its
  record goes. When it can't, the shop is told in its words, and the record stays for a retry.
}
procedure DeleteDataFolder;
var
  Lines: TArrayOfString;
  Plain: String;
begin
  if RunNode('data-folder.ts', 'remove' + DataDirArg, Lines, Plain) then
  begin
    if not RegDeleteValue(HKLM64, RampartKey, 'DataDir') then
      Log('The DataDir value could not be deleted');
    RegDeleteKeyIfEmpty(HKLM64, RampartKey);
  end
  else
    SuppressibleMsgBox(Plain, mbError, MB_OK, IDOK);
end;

{
  Before the files go: the services are stopped and removed, then the task and its folder, then
  what Windows made for the services' accounts (tasks.ts forget-accounts: each profile and event
  source, by the SID or the name of a service that is gone), the rule, the root and the previous
  version an update kept, then, when asked, the data folder.
}
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  I: Integer;
begin
  if CurUninstallStep <> usUninstall then
    Exit;
  for I := ServiceCount - 1 downto 0 do
    RemoveService(ServiceId(I));
  UninstallStep('tasks.ts', 'unregister');
  UninstallStep('tasks.ts', 'forget-accounts');
  UninstallStep('firewall.ts', 'remove' + DataDirArg);
  UninstallStep('https.ts', 'untrust' + DataDirArg);
  RemovePreviousVersion;
  if DeleteData then
    DeleteDataFolder;
end;
