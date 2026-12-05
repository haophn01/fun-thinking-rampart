# Runbook: moving a Rampart install off Docker, onto Rampart installed by Setup

_For the person who runs a Rampart install on Docker Desktop: the Postgres database and the S3 bucket that `docs/runbook-sqlite-to-postgres.md` set up. Every command is Windows PowerShell. You run each step yourself and read what it prints._

This runbook moves that install's data onto Rampart installed by `Setup.exe` on the same computer. It makes a cold copy of the Docker data first, installs Rampart, exports the Docker install into one backup file with `backup.js export`, and restores that backup on the installed Rampart's Setup page with six words. Afterwards the installed Rampart signs in to its own database with a limited account, where the Docker install signed in as the database's superuser.

What keeps the data safe:

- **A cold copy comes first** (step 2): both Docker volumes, the key and the env file, with each file's SHA-256.
- **The export only reads.** It reads the database, the bucket and the key as Rampart does, and writes one backup and its unlock file into `$Move`, nothing else. If any saved file is missing or has changed, or the audit log is broken, it refuses and leaves nothing behind.
- **Nothing here deletes** a Docker volume, the cold copy or anything in the Docker database. The only file deleted is the unlock file, once the restore is done (step 8).
- **You can go back** until you decide otherwise: the Docker data stays as it was at step 4 (see "Going back").

Rampart is down from step 2 until the restore in step 6 is done.

**How to use it.** Use Windows PowerShell (version 5.1, the one Windows ships) in a normal window, not as administrator: Setup asks for an administrator itself in step 3. Paste one block at a time and read what it prints. Each check prints a line that starts with `OK:` or `STOP:`. On `STOP:`, don't go on: fix what it names, or go back.

**Start every new window with these lines,** with your four folders in place of the text in `<...>`: the Rampart checkout the Docker install runs from, the install's own folder (the one that holds `rampart.env`), a new empty folder for the move on a drive other than C:, and the folder Setup installs Rampart in.

```powershell
$Repo = '<the Rampart checkout the Docker install runs from>'
$Install = '<the install folder that holds the env file>'
$Move = '<a new, empty folder on a drive other than C:>'
$App = '<the folder Setup installs Rampart in, Program Files\Rampart on the system drive>'
$env:Path = "$Install\bin;$env:Path"
Set-Location $Repo
```

Then load the env file into the window, with the same line as the SQLite runbook's, and check that everything is set:

```powershell
Get-Content "$Install\rampart.env" | Where-Object { $_ -match '^[A-Z][A-Z0-9_]*=' } | ForEach-Object { $name, $value = $_ -split '=', 2; Set-Item "env:$name" $value }
$Unset = @('Repo', 'Install', 'Move', 'App' | Where-Object { $Value = Get-Variable -Name $_ -ValueOnly -ErrorAction SilentlyContinue; -not $Value -or $Value.StartsWith('<') })
if ($Unset.Count -gt 0) { "STOP: set these at the top of the window: $($Unset -join ', ')" } elseif (-not $env:DATABASE_URL -or -not $env:RAMPART_INSTALL_VOLUME_PREFIX) { 'STOP: the env file did not load' } else { "OK: the install $($env:RAMPART_INSTALL_VOLUME_PREFIX) is loaded" }
```

## 1. Before

With the Docker install still running. **The move's folder:** there, empty, and on a drive of this computer other than C:.

```powershell
if (-not (Test-Path -LiteralPath $Move -PathType Container)) { "STOP: make the folder $Move first" } elseif ($Move.StartsWith('\\') -or $Move.Substring(0, 2) -ieq 'C:') { 'STOP: $Move must be on a drive of this computer other than C:' } elseif (@([System.IO.Directory]::EnumerateFileSystemEntries($Move)).Count -gt 0) { "STOP: $Move must be empty" } else { "OK: $Move is there and empty" }
```

**Ports.** Setup picks free ports for itself from three groups. Windows reserves some port ranges, and they can move after a reboot, so check that each group still has a port Windows doesn't reserve:

```powershell
$Reserved = netsh interface ipv4 show excludedportrange protocol=tcp | ForEach-Object { if ($_ -match '^\s*(\d+)\s+(\d+)') { [pscustomobject]@{ Start = [int]$Matches[1]; End = [int]$Matches[2] } } }
$Groups = [ordered]@{ 'https' = @(443, 8443, 9443, 10443); 'the app' = @(41080..41099); 'its database' = @(41180..41199) }
foreach ($Name in $Groups.Keys) { $Free = @($Groups[$Name] | Where-Object { $Port = $_; -not ($Reserved | Where-Object { $Port -ge $_.Start -and $Port -le $_.End }) }); if ($Free.Count -eq 0) { "STOP: Windows reserves every port Setup can use for $($Name): restart the computer and check again" } else { "OK: Setup has $($Free.Count) ports for $($Name), from $($Free[0])" } }
```

**Room.** The export needs room in `$Move`, and the cold copy needs room in `$Install`. This measures both volumes with the install's own Postgres image, then checks each drive for twice that:

```powershell
$Need = 0; foreach ($Volume in 'pgdata', 's3data') { $Du = docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX run --rm --no-deps -v "$($env:RAMPART_INSTALL_VOLUME_PREFIX)-$($Volume):/volume:ro" --entrypoint du postgres -sk /volume; $Need += 1024 * [long]((($Du | Select-Object -Last 1) -split '\s+')[0]) }
"The database and the bucket take $([math]::Round($Need / 1MB)) MB"
foreach ($Folder in $Move, $Install) { $Free = (Get-PSDrive -Name $Folder.Substring(0, 1)).Free; if ($Free -lt 2 * $Need) { "STOP: the drive of $Folder has $([math]::Round($Free / 1MB)) MB free; make room for $([math]::Round(2 * $Need / 1MB)) MB" } else { "OK: the drive of $Folder has room" } }
```

**Note the audit log.** In Rampart, still on Docker, open Settings > Audit log > **Verify audit log**, and write down the number of events and the newest hash. Step 7 checks them.

## 2. Cold copy

Stop Rampart: press Ctrl+C in its window and wait for the prompt. Then, in the work window, this block stops Postgres and the bucket, copies both volumes with the install's own Postgres image into a new dated folder in `$Install`, copies the key and the env file beside them, records each file's SHA-256 in `SHA256SUMS.csv`, and starts Postgres and the bucket again. It doesn't start Rampart: Rampart stays stopped from here on.

```powershell
$Cold = "$Install\before-move-$(Get-Date -Format yyyy-MM-dd-HHmm)"
if (Test-Path -LiteralPath $Cold) { "STOP: $Cold already exists" } elseif (Get-NetTCPConnection -LocalPort $env:WEB_PORT -State Listen -ErrorAction SilentlyContinue) { 'STOP: stop Rampart first' } else {
  New-Item -ItemType Directory -Path $Cold -ErrorAction Stop | Out-Null
  docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX stop
  docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX run --rm --no-deps -v "$($Cold):/backup" --entrypoint tar postgres --create --numeric-owner --file /backup/pgdata.tar --directory /var/lib/postgresql/data .
  if ($LASTEXITCODE -ne 0) { throw 'The copy of the database failed. Start Postgres and the bucket again with up -d --wait postgres rustfs.' }
  docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX run --rm --no-deps -v "$($Cold):/backup" -v "$($env:RAMPART_INSTALL_VOLUME_PREFIX)-s3data:/s3data:ro" --entrypoint tar postgres --create --numeric-owner --file /backup/s3data.tar --directory /s3data .
  if ($LASTEXITCODE -ne 0) { throw 'The copy of the bucket failed. Start Postgres and the bucket again with up -d --wait postgres rustfs.' }
  Copy-Item -LiteralPath $env:SECRET_KEY_PATH, "$Install\rampart.env" -Destination $Cold -ErrorAction Stop
  $Sums = Get-ChildItem -Path $Cold -File | Get-FileHash -Algorithm SHA256 | Select-Object @{ n = 'File'; e = { Split-Path -Leaf $_.Path } }, @{ n = 'SHA256'; e = { $_.Hash } }
  $Sums | Export-Csv -Path "$Cold\SHA256SUMS.csv" -NoTypeInformation
  docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX up -d --wait postgres rustfs
  "OK: the cold copy is in $Cold ($($Sums.Count) files); Postgres and the bucket run again, and Rampart stays stopped"
}
```

The cold copy holds the passwords and the key: copy it off the computer too, to a drive you lock away, as the IT appendix of `USER-GUIDE.md` says for every backup. It restores as that appendix's Restore says.

## 3. Setup.exe

Take `Setup.exe` from the newest green CI run of the plan branch (once the plan has merged, of `main`: set `$Branch` to it): its `package` job keeps the artifact `rampart-setup` for 7 days (run CI again if it's older). This downloads it with the GitHub CLI into a new folder in `$Install`, takes the highest version in it, and checks the file against the SHA-256 that CI recorded beside it:

```powershell
$Branch = 'self-hosted-foundation'
$Setup = "$Install\setup-$(Get-Date -Format yyyy-MM-dd-HHmm)"
$RunId = gh run list --branch $Branch --workflow pod-ci.yml --status success --limit 1 --json databaseId --jq '.[0].databaseId'
if (-not $RunId) { "STOP: no green CI run on $Branch" } elseif (Test-Path -LiteralPath $Setup) { "STOP: $Setup already exists" } else {
  gh run download $RunId --name rampart-setup --dir $Setup
  $Exe = Get-ChildItem -LiteralPath $Setup -Filter 'Rampart-Setup-*.exe' | Sort-Object { [int]($_.BaseName -replace '^Rampart-Setup-', '') } -Descending | Select-Object -First 1
  if (-not $Exe) { "STOP: the download has no Setup.exe: see $Setup" } else {
    $Expected = ((Get-Content -LiteralPath "$($Exe.FullName).sha256" | Select-Object -First 1) -split '\s+')[0]
    $Actual = (Get-FileHash -LiteralPath $Exe.FullName -Algorithm SHA256).Hash
    if ($Expected -and $Actual -ieq $Expected) { "OK: $($Exe.Name) is the file CI built, SHA-256 $Actual" } else { "STOP: $($Exe.Name) is not the file CI built" }
  }
}
```

Then run it. Windows asks for an administrator; follow Setup's pages to the end.

```powershell
Start-Process -FilePath $Exe.FullName -Wait
```

When Setup finishes it opens Rampart's Setup page in the browser. **Stop there:** don't create an admin. The restore in step 6 brings back your accounts.

## 4. Export

In the work window, with the env file loaded, export the Docker install with the installed Rampart's own `node.exe`, engine and Postgres tools. It takes a few minutes for a large bucket. It prints progress lines, `Details:` lines when something is wrong, and last its answer, which the block keeps in `$Install\move-export.json`:

```powershell
$Lines = & "$App\node\node.exe" "$App\app\api\dist\backup.js" export --out $Move --pg-bin "$App\pgsql\bin"
$Last = $Lines | Select-Object -Last 1
if (-not $Last) { 'STOP: the export printed nothing: check $App and the env file' } else {
  $Last | Set-Content -Path "$Install\move-export.json" -Encoding ascii
  $Answer = $Last | ConvertFrom-Json
  if ($Answer.ok) { "OK: exported $($Answer.result.file): $($Answer.result.files) files, $($Answer.result.audit.checked) audit events, the newest $($Answer.result.audit.headHash)" } else { "STOP: $($Answer.message) (code $($Answer.code)); the Details lines above say more" }
}
```

The number of audit events and the newest hash are the ones you wrote down in step 1, since Rampart has been stopped since then. Beside the backup, `$Move` now holds its unlock file, `<backup name>.unlock.txt`, with the six words and a backup password. Only your account and Administrators can open it.

A refusal writes nothing into `$Move`. `not_found` names each saved file that is missing or has changed; `internal` with "The audit log is broken" means Verify fails on the Docker install too. Fix what it names, or go back.

## 5. Access

The installed Rampart runs as its own account, `NT SERVICE\Rampart`, which reads the backup during the restore. Give it read access to `$Move`. The unlock file stays closed to it.

```powershell
icacls $Move /grant "NT SERVICE\Rampart:(OI)(CI)RX"
if ($LASTEXITCODE -eq 0) { "OK: Rampart can read $Move" } else { 'STOP: icacls did not give Rampart read access' }
```

## 6. Restore

Open the unlock file:

```powershell
$Unlock = Get-ChildItem -LiteralPath $Move -Filter '*.rampart.unlock.txt' | Select-Object -First 1 -ExpandProperty FullName
if ($Unlock) { notepad $Unlock } else { "STOP: there is no unlock file in $Move" }
```

Then on Rampart's Setup page, in the browser Setup opened:

1. Choose **Restore from a backup**.
2. Choose **A folder on another computer, or another place**, and type the folder `$Move` names.
3. Choose the backup: the file step 4's OK line names.
4. Type the six words from the unlock file, and restore.

Rampart restores the backup and starts again on it; this takes a few minutes. Close Notepad without saving anything.

## 7. Check

These need the people who use Rampart.

1. **Sign in** with your old account: your password and a code from your authenticator app. That shows the accounts and the key moved together.
2. **Verify the audit log:** Settings > Audit log > **Verify audit log** says "Audit log intact", with at least as many events as you wrote down in step 1 (signing in adds a few).
3. **Open some files:** download a file from Evidence and one from Policies, and look at each page you use.
4. **Finish the first-run wizard:** the helper, where backups go, a **new** Recovery Sheet, and trust for the other computers. The new sheet matters: until you make one, the restored Rampart's backups open with the six words in the unlock file, which step 8 deletes.

If anything is missing or wrong, stop here and go back.

## 8. After

Once step 7 is done, delete the unlock file and take back the access step 5 gave:

```powershell
$Unlock = @(Get-ChildItem -LiteralPath $Move -Filter '*.rampart.unlock.txt' | Select-Object -ExpandProperty FullName)
if ($Unlock.Count -gt 0) { Remove-Item -LiteralPath $Unlock; "OK: deleted $($Unlock -join ', ')" } else { 'OK: there is no unlock file left' }
icacls $Move /remove:g "NT SERVICE\Rampart"
if ($LASTEXITCODE -eq 0) { "OK: Rampart's access to $Move is taken back" } else { 'STOP: icacls did not take the access back' }
```

Then stop the Docker containers. They stay stopped after a reboot, and their volumes keep the data:

```powershell
docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX stop
```

Keep the Docker volumes, the cold copy and the backup in `$Move` until you decide you won't go back. They are your way back.

## Going back

Go back when the export or the restore fails and you'd rather not fix it, or when step 7 shows something wrong.

1. **Uninstall Rampart:** Settings > Apps > Installed apps > Rampart > Uninstall. Leave "Also delete my data" unticked.
2. **Start the Docker install again,** in a window with the top-of-window lines and the env file loaded:

```powershell
docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX up -d --wait postgres rustfs
```

3. **Start Rampart** in its window, as after a reboot (the IT appendix of `USER-GUIDE.md`):

```powershell
corepack pnpm start
```

The data is as it was at step 4: nothing has written to the Docker database or the bucket since Rampart stopped in step 2. Anything entered in the installed Rampart since then must be entered again.

## Never

- Never remove a Docker volume, and never take the containers down with their volumes. Stopping them, as step 8 does, keeps the data.
- Never delete or change the cold copy until you've decided you won't go back.
- Never write to the Docker database: no `psql` command, no migration, and no newer Rampart started on it, until you've decided.
- Never share the unlock file, or keep it after step 8: anyone who has it can open the backup.
