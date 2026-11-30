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
;  - a failed first install removes the services, the firewall rule and the root it added, and
;    keeps the data folder, so a retry succeeds;
;  - a failed Repair (the same version again) starts every service that was running before.
; Another installed version stops Setup before anything changes. Uninstall removes the services,
; the rule and the root, and keeps the data folder and HKLM\SOFTWARE\Rampart\DataDir.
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
CloseFailed=Setup couldn't close Rampart to repair it. Restart the computer, then run Setup again.
StepFailed=Setup couldn't finish. Restart the computer, then run Setup again. If it happens again, ask your IT helper.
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
  Runs one of Setup's steps, the program folder's node\node.exe on setup\<FileName> <Args>,
  hidden, and waits. Its output goes to Setup's log (a step never prints a secret) and its stdout lines to
  Lines. True when it exits 0; otherwise Plain is the step's own plain words for the shop, from
  its first line: rampart-setup <file> <command>: <plain words>.
}
function RunNode(const FileName, Args: String; var Lines: TArrayOfString; var Plain: String): Boolean;
var
  Code, I: Integer;
  Output: TExecOutput;
  Line: String;
begin
  Plain := CustomMessage('StepFailed');
  Log('Running ' + FileName + ' ' + Args);
  if not ExecAndCaptureOutput(ExpandConstant('{app}\node\node.exe'),
    Quoted(ExpandConstant('{app}\setup\') + FileName) + ' ' + Args, AppDir, SW_HIDE,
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

{ A failed first install: the services it registered, the rule and the root go; the data stays. }
procedure UndoFirstInstall;
var
  I: Integer;
begin
  Log('Undoing the first install: its services, its firewall rule and its root');
  DeleteShortcuts;
  for I := ServiceCount - 1 downto 0 do
    if Registered[I] then
      RemoveService(ServiceId(I));
  RunStepQuietly('firewall.ts', 'remove' + DataDirArg);
  RunStepQuietly('https.ts', 'untrust' + DataDirArg);
  { The service files configure rendered: Setup didn't install them, so its rollback wouldn't. }
  for I := 0 to ServiceCount - 1 do
    DeleteFile(AppDir + '\services\' + ServiceId(I) + '.xml');
end;

{
  The DataDir [Registry] entry's key, SOFTWARE\Rampart. Expanding it the first time runs Setup's
  steps, then writes the shortcuts, with every file already in place. A failure undoes this run's
  changes and tells the shop once, in the step's own plain words. Then Abort, Inno's silent
  exception, reaches its install loop, which rolls the files back without a second message
  (Setup's exit code is then 5).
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
    except
      Failure := GetExceptionMessage;
      Log('Setup failed: ' + Failure);
      if IsRepair then
        RestartStopped
      else
        UndoFirstInstall;
      SuppressibleMsgBox(Failure, mbCriticalError, MB_OK, IDOK);
      Abort;
    end;
  end;
  Result := RampartKey;
end;

{ Before anything changes: another installed version stops Setup; the same one is a Repair. }
function InitializeSetup: Boolean;
var
  Installed: String;
begin
  Result := True;
  if not RegKeyExists(HKLM64, UninstallKey) then
    Exit;
  if not RegQueryStringValue(HKLM64, UninstallKey, 'DisplayVersion', Installed) then
    Installed := '';
  if Installed = '{#AppVersion}' then
  begin
    IsRepair := True;
    Log('Rampart {#AppVersion} is installed: this Setup repairs it');
    Exit;
  end;
  Log(Format('Rampart %s is installed, and this Setup is {#AppVersion}: changing nothing', [Installed]));
  SuppressibleMsgBox(FmtMessage(CustomMessage('OtherVersion'), [Installed, '{#AppVersion}']),
    mbCriticalError, MB_OK, IDOK);
  Result := False;
end;

{
  Before any file is replaced: every service is stopped, dependents first, so no file is held
  open and Rampart's own ports are free when ports pick looks at them. What was running is
  recorded, so a failed Repair can start it again.
}
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  I: Integer;
  State: String;
begin
  Result := '';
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

{ Before the files go: the services are stopped and removed, then the rule and the root. }
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  I: Integer;
begin
  if CurUninstallStep <> usUninstall then
    Exit;
  for I := ServiceCount - 1 downto 0 do
    RemoveService(ServiceId(I));
  UninstallStep('firewall.ts', 'remove' + DataDirArg);
  UninstallStep('https.ts', 'untrust' + DataDirArg);
end;
