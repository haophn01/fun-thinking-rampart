# Runbook: moving a Rampart install from SQLite to Postgres

_For the person who runs a Rampart install, and for a customer's IT. Every command is Windows PowerShell._

Rampart used to keep its data in one SQLite file and a folder of files under `apps\api\data`. It now keeps them in a Postgres database and an S3 bucket (RustFS), which run in Docker Desktop on the same computer. This runbook sets those two up, moves the data across with the migration tool, starts Rampart on them, and says how to go back to the old app if anything looks wrong.

What keeps the data safe:

- **The migration tool only reads** the old SQLite file, its files and the key. It checks their SHA-256 before and after, and copies nothing it can't check. A run that fails leaves Postgres empty and can run again.
- **A backup comes first,** with SHA-256 sums, after the old app has stopped.
- **Nothing here deletes** the old data, the backup or an install's Docker volume. The only thing a command ever deletes is the migration tool's own temporary copy, and only after a run was killed (step 3).
- **The old app can start again** on its untouched files until you decide otherwise (step 11).

## How to use this runbook

- Use **Windows PowerShell** (the one Windows ships, version 5.1) in a normal window: not the ISE, and not as administrator.
- Paste **one block at a time**, and read what it prints. Each check prints a line that starts with `OK:` or `STOP:`. On `STOP:`, don't go on: fix what it names, or roll back (step 11).
- Keep two windows open: the **app window**, where Rampart runs, and a **work window** for everything else.
- **Start every new window with these lines,** with your four folders: the Rampart checkout, the install's own folder (outside the checkout), the folder for backups, and the folder for the old SQLite build.

```powershell
$Repo = 'D:\Projects\Fun_Thinking'
$Install = 'D:\Projects\Rampart-install'
$Backups = 'D:\Projects\Rampart-backups'
$OldBuild = 'D:\Projects\Rampart-sqlite-final'
$env:Path = "$Install\bin;$env:Path"
Set-Location $Repo
```

- **Once the env file exists** (step 2), also paste this line, which loads it. It sets the install's settings in this window only, for Docker, the migration tool and Rampart:

```powershell
Get-Content "$Install\rampart.env" | Where-Object { $_ -match '^[A-Z][A-Z0-9_]*=' } | ForEach-Object { $name, $value = $_ -split '=', 2; Set-Item "env:$name" $value }
```

## 1. Before you start

**Docker Desktop,** running, and set to start when you sign in: in Docker Desktop, open Settings › General and turn on "Start Docker Desktop when you sign in to your computer". After a reboot, the database and the bucket come back by themselves once Docker Desktop runs.

```powershell
$Engine = $null; $Engine = docker version --format '{{.Server.Version}}'; if ($LASTEXITCODE -eq 0 -and $Engine) { "OK: Docker's engine $Engine is running" } else { 'STOP: start Docker Desktop, then run this again' }
$Settings = "$env:APPDATA\Docker\settings-store.json"; if ((Test-Path $Settings) -and (Get-Content -Raw $Settings | ConvertFrom-Json).AutoStart) { 'OK: Docker Desktop starts when you sign in' } else { 'STOP: in Docker Desktop, Settings > General, turn on "Start Docker Desktop when you sign in to your computer"' }
```

**Node 24** or newer, with corepack, which comes with Node:

```powershell
$Node = $null; $Node = node --version; if ($Node -match '^v(\d+)\.' -and [int]$Matches[1] -ge 24) { "OK: Node $Node" } else { "STOP: Rampart needs Node 24 or newer, not $Node" }
$Pnpm = $null; $Pnpm = corepack pnpm --version; if ($LASTEXITCODE -eq 0 -and $Pnpm) { "OK: corepack runs pnpm $Pnpm" } else { 'STOP: corepack pnpm does not run here' }
```

**Three ports** on 127.0.0.1: Rampart on 3800, Postgres on 3801 and the bucket on 3802. Windows reserves some port ranges for itself, and the ranges can move after a reboot, so check that none of the three is reserved. The old app may hold 3800 until step 4; nothing else may hold any of them.

```powershell
$Reserved = netsh interface ipv4 show excludedportrange protocol=tcp | ForEach-Object { if ($_ -match '^\s*(\d+)\s+(\d+)') { [pscustomobject]@{ Start = [int]$Matches[1]; End = [int]$Matches[2] } } }
foreach ($Port in 3800, 3801, 3802) { $Range = $Reserved | Where-Object { $Port -ge $_.Start -and $Port -le $_.End } | Select-Object -First 1; $Owner = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($Range) { "STOP: Windows reserves port $Port (the range $($Range.Start)-$($Range.End)): choose another port for it in step 2" } elseif ($Owner) { "In use: port $Port, by process $($Owner.OwningProcess) (for 3800 that is the old app, until step 4)" } else { "OK: port $Port is free" } }
```

**The install's folder, and a `pnpm` for the commands that call it by name.** The install's env file holds its passwords, so it lives in `$Install`: outside the checkout, where no git command or new clone can touch it, and open only to your account, SYSTEM and Administrators. Some commands run `pnpm` again by name, so `$Install\bin` gets a `pnpm.cmd` that runs `corepack pnpm`; the top-of-window lines put that folder first on the PATH.

```powershell
if ("$Install\".StartsWith("$Repo\", [System.StringComparison]::OrdinalIgnoreCase)) { 'STOP: $Install must be outside the checkout' } else {
  New-Item -ItemType Directory -Path "$Install\bin" -ErrorAction SilentlyContinue | Out-Null
  $Me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  icacls $Install /inheritance:r /grant:r "*$($Me):(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
  Set-Content -Path "$Install\bin\pnpm.cmd" -Encoding ascii -Value '@corepack pnpm %*'
}
$Me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value; $Acl = Get-Acl $Install; $Others = $Acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | Where-Object { @($Me, 'S-1-5-18', 'S-1-5-32-544') -notcontains $_.IdentityReference.Value }
if ($Acl.AreAccessRulesProtected -and -not $Others) { "OK: only you, SYSTEM and Administrators can open $Install" } else { "STOP: others can open $Install" }
$Version = $null; $Version = cmd /c pnpm --version; if ($LASTEXITCODE -eq 0 -and $Version) { "OK: pnpm $Version answers by name" } else { 'STOP: pnpm does not answer by name: paste the top-of-window lines in this window' }
```

**The SQLite build,** for a rollback: the last Rampart that runs on SQLite, tagged `rampart-sqlite-final`, built in a worktree of its own at `$OldBuild`, so a rollback needs no download and no build. The first block of step 11 makes it. It is ready when this says OK:

```powershell
$Tag = git -C $Repo rev-parse --verify --quiet 'rampart-sqlite-final^{commit}'; $Built = git -C $OldBuild rev-parse --verify --quiet HEAD
if ($Tag -and $Built -eq $Tag -and (Test-Path "$OldBuild\apps\api\dist\server.js") -and (Test-Path "$OldBuild\apps\web\dist\index.html")) { "OK: the SQLite build in $OldBuild is built, on rampart-sqlite-final" } else { 'STOP: make the SQLite build with the first block of step 11' }
```

**Rehearse on a copy first** when the data matters. Make a second checkout of the same commit (`git -C $Repo worktree add --detach <a new folder>`), copy the data into its `apps\api\data`, and give the copy its own `$Install` and `$Backups`, and in its env file its own three ports and its own prefix (for example `rampart-rehearsal`). Then follow every step with `$Repo` set to that checkout, rolling back on its own ports. The copy's commands never name the real data, and its prefix keeps its Docker project and volumes apart from the real install's. Afterwards, stop its containers with `down` (never `down -v`), and remove its two volumes by name once you're sure: they hold only the copy.

## 2. First-time setup

In the work window, after the top-of-window lines.

**The env file.** It holds the install's settings: the two passwords, made fresh here and never shown, the three ports, the prefix that names the install's Docker project and volumes, and the key's path. Write it once: the block refuses when the file exists, since a new one would lock Rampart out of its own database. To use other ports, change the first line before you paste it.

```powershell
$WebPort = '3800'; $PgPort = '3801'; $S3Port = '3802'; $Prefix = 'rampart-install'
$RepoSlashes = $Repo -replace '\\', '/'
$PgPassword = node -e "process.stdout.write(require('node:crypto').randomBytes(24).toString('hex'))"
$S3Secret = node -e "process.stdout.write(require('node:crypto').randomBytes(24).toString('hex'))"
if (Test-Path "$Install\rampart.env") { "STOP: $Install\rampart.env already exists: keep it, it holds this install's passwords" } elseif ($PgPassword -notmatch '^[0-9a-f]{48}$' -or $S3Secret -notmatch '^[0-9a-f]{48}$') { 'STOP: node did not make the two secrets' } else {
  Set-Content -Path "$Install\rampart.env" -Encoding ascii -Value @(
    "RAMPART_INSTALL_PG_PASSWORD=$PgPassword"
    "RAMPART_INSTALL_S3_SECRET=$S3Secret"
    "RAMPART_INSTALL_PG_PORT=$PgPort"
    "RAMPART_INSTALL_S3_PORT=$S3Port"
    "RAMPART_INSTALL_VOLUME_PREFIX=$Prefix"
    "WEB_PORT=$WebPort"
    "DATABASE_URL=postgres://rampart:$PgPassword@127.0.0.1:$PgPort/rampart"
    "S3_ENDPOINT=http://127.0.0.1:$S3Port"
    "S3_BUCKET=rampart"
    "S3_ACCESS_KEY_ID=rampart"
    "S3_SECRET_ACCESS_KEY=$S3Secret"
    "S3_REGION=us-east-1"
    "SECRET_KEY_PATH=$RepoSlashes/apps/api/data/rampart-secret.key"
  )
  "OK: wrote $Install\rampart.env"
}
Remove-Variable PgPassword, S3Secret
```

**Load it,** with the line from "How to use this runbook", then check what loaded:

```powershell
Get-Content "$Install\rampart.env" | Where-Object { $_ -match '^[A-Z][A-Z0-9_]*=' } | ForEach-Object { $name, $value = $_ -split '=', 2; Set-Item "env:$name" $value }
if ($env:RAMPART_INSTALL_VOLUME_PREFIX -and $env:DATABASE_URL -and $env:S3_SECRET_ACCESS_KEY) { "OK: loaded the install $($env:RAMPART_INSTALL_VOLUME_PREFIX): Rampart on port $($env:WEB_PORT), Postgres on $($env:RAMPART_INSTALL_PG_PORT), the bucket on $($env:RAMPART_INSTALL_S3_PORT)" } else { 'STOP: the env file did not load' }
```

**The volumes, Postgres and the bucket.** The two volumes are made here, outside compose, so that no compose command can delete them. Then Postgres and RustFS start, and RustFS gets its private bucket `rampart`.

```powershell
$Volumes = docker volume ls --quiet; $Mine = "$($env:RAMPART_INSTALL_VOLUME_PREFIX)-pgdata", "$($env:RAMPART_INSTALL_VOLUME_PREFIX)-s3data"
if (-not $env:RAMPART_INSTALL_VOLUME_PREFIX) { 'STOP: load the env file in this window first' } elseif ($Volumes | Where-Object { $Mine -contains $_ }) { "STOP: the volume $($Mine -join ' or ') already exists and holds another install's data: give this install another prefix in its env file" } else {
  foreach ($Volume in $Mine) { docker volume create $Volume | Out-Null }
  docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX up -d --wait postgres rustfs
  docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX run --rm rustfs-init
}
```

**Check them:** both healthy, the database sorting and folding case as SQLite did, and the bucket refusing anyone without its secret.

```powershell
docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX ps --format 'table {{.Service}}\t{{.Status}}'
$Locale = docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX exec -T postgres psql -U rampart -d rampart -tAc "select datcollate || ' ' || datctype || ' ' || pg_encoding_to_char(encoding) from pg_database where datname = 'rampart'"
if ($Locale -eq 'C C UTF8') { 'OK: the database sorts and folds case as SQLite did (C, UTF8)' } else { "STOP: the database's locale is $Locale, not C C UTF8" }
try { Invoke-WebRequest -UseBasicParsing "$($env:S3_ENDPOINT)/rampart/" | Out-Null; 'STOP: the bucket answered a request without a signature' } catch { if ($null -eq $_.Exception.Response) { "STOP: nothing answers at $($env:S3_ENDPOINT)" } elseif ([int]$_.Exception.Response.StatusCode -eq 403) { 'OK: the bucket refuses a request without a signature (403)' } else { "STOP: the bucket answered $([int]$_.Exception.Response.StatusCode), not 403" } }
```

**Rampart's packages,** which the migration tool runs from:

```powershell
corepack pnpm install --frozen-lockfile
if ($LASTEXITCODE -eq 0) { 'OK: the packages are installed' } else { 'STOP: the install failed; if it names a file in use, the old app holds it: run this again right after step 4' }
```

## 3. Check

With the old app still running, run every check the migration makes, and write nothing. The tool reads a copy of the SQLite file, the files and the key; checks that the key opens every two-step secret, that the database is empty and that the bucket answers; then stops. In the work window, with the env file loaded:

```powershell
corepack pnpm migrate:sqlite-to-postgres --sqlite "$Repo\apps\api\data\rampart.sqlite" --files "$Repo\apps\api\data\files" --check
if ($LASTEXITCODE -eq 0) { 'OK: every check passed, and nothing was written' } else { 'STOP: read the RESULT line above, fix what it names, then run this step again' }
```

It ends with `RESULT: CHECK OK: nothing was written`. Its `Key:` line says how many sealed two-step secrets the key opens (all of them, or it refuses), and its `Target:` line names the database as `127.0.0.1:3801/rampart` and the bucket.

The tool keeps its working copy of the data in a `rampart-migrate-` folder (six letters or digits follow the hyphen) in your temp folder, and deletes it at the end of every run. Only a run that was killed (a closed window, a crash) leaves one behind, and it holds a copy of the data. Check for one after any run:

```powershell
$Left = Get-ChildItem -Path $env:TEMP -Directory -Filter 'rampart-migrate-*' | Where-Object { $_.Name -match '^rampart-migrate-[A-Za-z0-9]{6}$' }; if ($Left) { "STOP: a killed run left a copy of the data in $($Left.FullName -join ', '): delete it with the next line, once no run is going" } else { 'OK: no copy of the data is left in the temp folder' }
```

```powershell
Get-ChildItem -Path $env:TEMP -Directory -Filter 'rampart-migrate-*' | Where-Object { $_.Name -match '^rampart-migrate-[A-Za-z0-9]{6}$' } | Remove-Item -Recurse
```

## 4. Stop

Stop the old app: in its window, press Ctrl+C and wait for the prompt. Then check that nothing answers on its port (the port the new app takes over) and that no program holds the database file:

```powershell
if (Get-NetTCPConnection -LocalPort $env:WEB_PORT -State Listen -ErrorAction SilentlyContinue) { "STOP: something still listens on port $($env:WEB_PORT): stop the old app" } else { "OK: nothing listens on port $($env:WEB_PORT)" }
try { [System.IO.File]::Open("$Repo\apps\api\data\rampart.sqlite", 'Open', 'Read', 'None').Close(); 'OK: no program holds the database file' } catch { "STOP: a program still holds the database file: $($_.Exception.Message)" }
```

From here until step 7, Rampart is down.

## 5. Back up

Now that the old app has stopped, its files are consistent. Copy the SQLite file with its `-wal` and `-shm` files, the key and the files folder into a new dated folder, and record each file's SHA-256:

```powershell
$Backup = "$Backups\$(Get-Date -Format yyyy-MM-dd)-pre-postgres"
if (Test-Path $Backup) { "STOP: $Backup already exists: keep it, and set `$Backup to a new folder in $Backups" } elseif (-not (Test-Path "$Repo\apps\api\data\rampart.sqlite")) { "STOP: there is no database at $Repo\apps\api\data\rampart.sqlite" } else {
  New-Item -ItemType Directory -Path $Backup -ErrorAction Stop | Out-Null
  Copy-Item -Path "$Repo\apps\api\data\rampart.sqlite*", "$Repo\apps\api\data\rampart-secret.key" -Destination $Backup -ErrorAction Stop
  if (Test-Path "$Repo\apps\api\data\files") { Copy-Item -Path "$Repo\apps\api\data\files" -Destination "$Backup\files" -Recurse -ErrorAction Stop }
  $Base = (Resolve-Path -LiteralPath $Backup).Path
  $Sums = Get-ChildItem -Path $Base -Recurse -File | ForEach-Object { [pscustomobject]@{ File = $_.FullName.Substring($Base.Length + 1); SHA256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash } }
  $Sums | Export-Csv -Path "$Backup\SHA256SUMS.csv" -NoTypeInformation
  "Backed up $($Sums.Count) files to $Backup"
}
```

Then check the copy against the data it came from. Run this again after step 6, and before a rollback. It also names any new `-wal`, `-shm` or `-journal` file beside the database, which SQLite would read:

```powershell
$Sums = @(Import-Csv "$Backup\SHA256SUMS.csv"); $Names = @($Sums | ForEach-Object { $_.File })
$Changed = @($Sums | Where-Object { $Path = "$Repo\apps\api\data\$($_.File)"; -not (Test-Path -LiteralPath $Path) -or (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $_.SHA256 } | ForEach-Object { $_.File }) + @(Get-ChildItem -Path "$Repo\apps\api\data" -File -Filter 'rampart.sqlite*' | Where-Object { $_.Name -match '^rampart\.sqlite(-wal|-shm|-journal)?$' -and $Names -notcontains $_.Name } | ForEach-Object { $_.Name })
if ($Sums.Count -eq 0) { 'STOP: there are no sums: set $Backup to the backup folder' } elseif ($Changed.Count -gt 0) { "STOP: these differ from the backup: $($Changed -join ', ')" } else { "OK: every file in the backup matches $Repo\apps\api\data" }
```

Copy the backup off the computer too. In a new window, set `$Backup` to this folder again before step 6.

## 6. Migrate

In the work window, with the env file loaded and `$Backup` set:

```powershell
if (-not (Test-Path "$Backup\SHA256SUMS.csv")) { "STOP: there is no backup in $($Backup): do step 5, or set `$Backup to its folder" } elseif (Get-NetTCPConnection -LocalPort $env:WEB_PORT -State Listen -ErrorAction SilentlyContinue) { "STOP: something listens on port $($env:WEB_PORT): stop the old app first (step 4)" } else {
  corepack pnpm migrate:sqlite-to-postgres --sqlite "$Repo\apps\api\data\rampart.sqlite" --files "$Repo\apps\api\data\files" | Tee-Object -FilePath "$Backup\migration-report.txt"
  if ($LASTEXITCODE -eq 0) { "OK: the migration ended RESULT: OK, and its report is in $Backup\migration-report.txt" } else { "STOP: the migration failed (exit code $LASTEXITCODE): fix what its RESULT line names and run this step again, or roll back (step 11)" }
}
```

It exits 0 only after `RESULT: OK`, when every table's rows, every file and the audit chain matched. The report shows a line for each table, the next ids, the files, `Audit chain: Verify ok, …, head …`, and `Source unchanged`. Keep it with the backup. Then run the checks from step 3 (no copy left in the temp folder) and step 5 (the backup still matches the data).

A run that fails says why, and `Nothing was written to Postgres; the source is unchanged.` when that holds, so you can fix the cause and run again. If it says the database isn't empty, a run got past its commit and something else changed after it: start again on new volumes. Stop the services (`docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX stop`), change the prefix in the env file (for example to `rampart-install-2`), load it again, and repeat the volumes block of step 2. The first copy stays in the old volumes until you remove them.

## 7. Start

In the app window: the top-of-window lines and the env line, then:

```powershell
corepack pnpm start | Tee-Object -FilePath "$Install\rampart-app.log"
```

It installs, builds, brings the database's schema up to date and serves Rampart at http://127.0.0.1:3800 until you press Ctrl+C. In the work window, check that its two startup lines name the install's bucket and database:

```powershell
$Lines = Select-String -Path "$Install\rampart-app.log" -Pattern '"msg":"(file store opened|database ready)"' | ForEach-Object { $_.Line | ConvertFrom-Json }
$Lines | Format-List msg, store, bucket, endpoint, database, tls
$Store = $Lines | Where-Object { $_.msg -eq 'file store opened' } | Select-Object -Last 1; $Db = $Lines | Where-Object { $_.msg -eq 'database ready' } | Select-Object -Last 1
if ($Store.store -eq 's3' -and $Store.bucket -eq $env:S3_BUCKET -and $Store.endpoint -eq $env:S3_ENDPOINT -and $Db.database -eq "127.0.0.1:$($env:RAMPART_INSTALL_PG_PORT)/rampart") { 'OK: Rampart keeps its files in the bucket and its data in Postgres' } else { 'STOP: Rampart is not on the install bucket and database: stop it, and load the env file in its window' }
```

The two lines read `file store opened` with `store: s3`, `bucket: rampart` and `endpoint: http://127.0.0.1:3802`, and `database ready` with `database: 127.0.0.1:3801/rampart` and `tls: False` (the database is on this computer, so its URL doesn't ask for TLS). Neither line holds a password or a key.

Then check that Rampart answers, on the moved data:

```powershell
$Health = Invoke-RestMethod "http://127.0.0.1:$($env:WEB_PORT)/api/health"; $Session = Invoke-RestMethod "http://127.0.0.1:$($env:WEB_PORT)/api/session"
if ($Health.status -eq 'ok' -and $Health.db -eq 'ok' -and $Session.setupRequired -eq $false) { 'OK: Rampart answers, on the moved data' } elseif ($Session.setupRequired) { 'STOP: Rampart shows first-time setup, so its database is empty: set nothing up, stop it, and check its env file' } else { 'STOP: Rampart does not answer as it should' }
```

## 8. Checks

These need the people who use Rampart.

1. **Sign in** in a private browser window (InPrivate in Edge), with your password and a code from your authenticator app. Only the person holding the authenticator can do this, and it shows that the accounts and the key moved together. If the sign-in notice is set, it shows first.
2. **Verify the audit log:** Settings › Audit log › **Verify audit log** says "Audit log intact", with at least as many events as the report's `Audit chain` line (signing in adds a few).
3. **Look at each page:** Dashboard, Assessment, POA&M, Evidence (download one file), Policies (download one), each SSP tab, and Settings. Everything entered before the switch is there.

If anything is missing or wrong, stop Rampart (Ctrl+C) and roll back (step 11).

## 9. After a reboot

1. Sign in to Windows. Docker Desktop starts by itself; wait until it shows that the engine is running. Postgres and the bucket start with it, unless someone stopped them.
2. In the work window, with the top-of-window lines and the env line, make sure both are up:

```powershell
docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX up -d --wait postgres rustfs
if ($LASTEXITCODE -eq 0) { 'OK: Postgres and the bucket are up and healthy' } else { 'STOP: they did not start: see the note below' }
```

3. In the app window, with the top-of-window lines and the env line, start Rampart as in step 7 (`corepack pnpm start | Tee-Object -FilePath "$Install\rampart-app.log"`), and run step 7's checks.

If `up` fails saying a port is not available or access is forbidden, Windows has reserved one of the install's ports since the last boot. Check with the env file's ports:

```powershell
$Reserved = netsh interface ipv4 show excludedportrange protocol=tcp | ForEach-Object { if ($_ -match '^\s*(\d+)\s+(\d+)') { [pscustomobject]@{ Start = [int]$Matches[1]; End = [int]$Matches[2] } } }
foreach ($Port in [int]$env:WEB_PORT, [int]$env:RAMPART_INSTALL_PG_PORT, [int]$env:RAMPART_INSTALL_S3_PORT) { $Range = $Reserved | Where-Object { $Port -ge $_.Start -and $Port -le $_.End } | Select-Object -First 1; if ($Range) { "STOP: Windows reserves port $Port (the range $($Range.Start)-$($Range.End))" } else { "OK: port $Port is not reserved" } }
```

To move a reserved port, edit the env file in Notepad: for Postgres, the port in `RAMPART_INSTALL_PG_PORT` and in `DATABASE_URL`; for the bucket, in `RAMPART_INSTALL_S3_PORT` and `S3_ENDPOINT`; for Rampart, `WEB_PORT`. Load the env file again, and run `up` again. The data stays in the volumes.

## 10. Backups from now on

Back up Postgres and the bucket as the IT appendix of `USER-GUIDE.md` says (Back up): stop Rampart and both services, copy both volumes, the key and the env file, and record their sums. Keep the pre-switch backup from step 5, and the old files in `apps\api\data`, until you're sure you won't roll back.

## 11. Rollback

Roll back when the migration fails and you'd rather not fix and rerun it, or when the checks in step 8 show something wrong. It starts the old SQLite build on the old files, which nothing has changed since step 4.

**Once, before the switch,** make the SQLite build (step 1 checks it). The rehearsal makes it from f291ef9, the commit the tag `rampart-sqlite-final` names:

```powershell
git -C $Repo worktree add $OldBuild rampart-sqlite-final
Set-Location $OldBuild; corepack pnpm install --frozen-lockfile; corepack pnpm build
```

**To roll back:**

1. **Stop the new app:** Ctrl+C in its window. Then check that its port is free. The port is the install's own, `WEB_PORT` in its env file (3800 unless step 2 changed it), which the block reads without loading the rest of the file:

```powershell
$WebPort = (Get-Content "$Install\rampart.env" | Where-Object { $_ -match '^WEB_PORT=[0-9]+$' } | Select-Object -First 1) -replace '^WEB_PORT=', ''
if (-not $WebPort) { "STOP: $Install\rampart.env names no WEB_PORT: set `$Install to the install's folder" } elseif (Get-NetTCPConnection -LocalPort $WebPort -State Listen -ErrorAction SilentlyContinue) { "STOP: something still listens on port $($WebPort): stop the new app" } else { "OK: nothing listens on port $($WebPort)" }
```

2. **Check that the old files are untouched,** with `$Backup` set to the backup from step 5: run step 5's check. If it says OK, go on. If any file differs, don't start the old app on them: copy each one back from the backup, keeping the changed one beside it with `.changed-` and the time at the end of its name, then run step 5's check again:

```powershell
$Stamp = Get-Date -Format yyyyMMdd-HHmmss; $Sums = @(Import-Csv "$Backup\SHA256SUMS.csv"); $Names = @($Sums | ForEach-Object { $_.File })
$Differ = @($Sums | Where-Object { $Path = "$Repo\apps\api\data\$($_.File)"; -not (Test-Path -LiteralPath $Path) -or (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $_.SHA256 })
$Extra = @(Get-ChildItem -Path "$Repo\apps\api\data" -File -Filter 'rampart.sqlite*' | Where-Object { $_.Name -match '^rampart\.sqlite(-wal|-shm|-journal)?$' -and $Names -notcontains $_.Name })
if ($Sums.Count -eq 0) { 'STOP: set $Backup to the backup from step 5' } else {
  foreach ($Name in @($Differ | ForEach-Object { $_.File }) + @($Extra | ForEach-Object { $_.Name })) { $Path = "$Repo\apps\api\data\$Name"; if ($Name -and (Test-Path -LiteralPath $Path -PathType Leaf)) { Rename-Item -LiteralPath $Path -NewName "$(Split-Path -Leaf $Path).changed-$Stamp" -ErrorAction Stop } }
  foreach ($Each in $Differ) { $Path = "$Repo\apps\api\data\$($Each.File)"; New-Item -ItemType Directory -Path (Split-Path -Parent $Path) -ErrorAction SilentlyContinue | Out-Null; Copy-Item -LiteralPath "$Backup\$($Each.File)" -Destination $Path -ErrorAction Stop }
  "Copied $($Differ.Count) files back from the backup; each changed or new file is kept beside them, ending .changed-$Stamp"
}
```

3. **Start the old app:** in a new window, set `$Repo`, `$Install` and `$OldBuild` as at the top of a window (don't load the env file: the block reads only its port from it), then:

```powershell
$WebPort = (Get-Content "$Install\rampart.env" | Where-Object { $_ -match '^WEB_PORT=[0-9]+$' } | Select-Object -First 1) -replace '^WEB_PORT=', ''
if (-not $WebPort) { "STOP: $Install\rampart.env names no WEB_PORT: set `$Install to the install's folder" } else {
  Set-Location "$OldBuild\apps\api"
  $env:SERVE_WEB = 'true'; $env:API_PORT = $WebPort
  $env:DATABASE_PATH = "$Repo\apps\api\data\rampart.sqlite"
  $env:SECRET_KEY_PATH = "$Repo\apps\api\data\rampart-secret.key"
  $env:STORAGE_PATH = "$Repo\apps\api\data\files"
  node dist/server.js
}
```

4. **Sign in** at `http://127.0.0.1:` followed by that port (http://127.0.0.1:3800 unless step 2 changed it). Anything entered after the switch must be entered again. The Postgres data and the bucket stay in their volumes until you decide what to do with them. After a reboot, start the old app again with the block in 3.
