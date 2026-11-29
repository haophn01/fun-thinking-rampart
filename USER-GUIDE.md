# Rampart: the user manual

_Your CMMC Level 2 readiness workspace_

---

## Part 1: What is Rampart?

### The problem it solves

To win or keep certain contracts with the U.S. Department of Defense (DoD), a company has to prove it protects the government's sensitive information. This is mandatory: the rules come from the **CMMC** program (Cybersecurity Maturity Model Certification). Without the right CMMC level, a company can lose existing DoD work and can't bid on new contracts.

Most companies that handle **Controlled Unclassified Information (CUI)** need **CMMC Level 2**. CUI includes drawings, specifications and technical data the government gives you. Level 2 means meeting **110 security requirements** from a government standard called **NIST SP 800-171**. They cover who can log in, how passwords work, how incidents are handled, how computers are protected, and much more.

Getting ready is hard. Companies usually juggle spreadsheets, Word files and email threads to answer three questions:

- **Where do we stand?** Which of the 110 requirements do we meet today?
- **What's our score?** The DoD uses a score called **SPRS**, from −203 to 110. Your company reports it, and assessors check it.
- **Can we prove it?** You need written documents, the **System Security Plan** and the **POA&M**, plus evidence for each claim.

### What Rampart does

**Rampart puts all of that in one place.** It's a workspace where your team:

1. **Checks off each requirement** as met or not met, and sees your **SPRS score update instantly**.
2. **Learns whether you're ready** for a Level 2 assessment, and what still blocks you.
3. **Plans fixes** for the gaps, with due dates, following the government's exact rules.
4. **Stores evidence and policies** and links them to the requirements they prove.
5. **Writes your System Security Plan (SSP)** as a Word document in NIST's official layout, ready for an assessor.
6. **Keeps a tamper-evident history** of every change, so you can show who changed what and when.

Think of Rampart as **a checklist, a calculator, a filing cabinet and a document writer in one**, built specifically for CMMC Level 2.

### Who uses it

- **The compliance lead (admin):** owns the project, invites the team and makes the final calls.
- **Contributors:** IT staff, engineers and managers who answer questions and upload proof.
- **Leadership:** looks at the Dashboard to see the score and the readiness status.

### What Rampart is not

- **It doesn't certify you.** Only an official assessor (a **C3PAO**) or your own formal self-assessment does that. Rampart gets you ready for it.
- **It isn't a place to store CUI** in this version. For evidence that contains CUI, you record _where_ it is kept, not the file itself.

---

## Part 2: Words you'll see

| Word                     | Meaning in plain English                                                                                                                                    |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **CMMC Level 2**         | The DoD certification level for companies that handle CUI.                                                                                                  |
| **CUI**                  | Controlled Unclassified Information: sensitive government information that isn't classified but must be protected.                                          |
| **NIST SP 800-171**      | The government standard listing the 110 security requirements.                                                                                              |
| **Requirement**          | One of the 110 rules, for example "Limit system access to authorized users."                                                                                |
| **Assessment objective** | A smaller checkable part of a requirement. There are 320 in total. A requirement is met only when all its objectives are.                                   |
| **Met / Not Met / N/A**  | The status of each objective: done, not done, or doesn't apply to you.                                                                                      |
| **SPRS score**           | Your official readiness score, from −203 (nothing done) to 110 (everything done). Each unmet requirement subtracts 1, 3 or 5 points.                        |
| **Conditional status**   | CMMC lets you pass with a few small gaps if your score is **88 or higher** and those gaps are allowed on a POA&M. You then have **180 days** to close them. |
| **POA&M**                | Plan of Action and Milestones: your written plan for fixing each gap, with dates.                                                                           |
| **SSP**                  | System Security Plan: the main document describing your systems and how you meet each requirement.                                                          |
| **Evidence**             | Proof you meet a requirement: a screenshot, a report, a configuration export.                                                                               |
| **Assessor / C3PAO**     | The independent organization that formally assesses you.                                                                                                    |

---

## Part 3: Your journey, step by step

This is the normal path from first login to an assessor-ready package.

### Step 1: Sign in for the first time

1. Your IT contact gives you the Rampart web address, for example `http://127.0.0.1:3000`.
2. The **first person** to open Rampart creates the **admin** account with an email, a name and a password of at least 12 characters. Very common passwords are refused for your safety.
3. **Set up two-step sign-in:**
   - Install an authenticator app on your phone, such as **Microsoft Authenticator** or **Google Authenticator**.
   - Scan the QR code Rampart shows, then type the 6-digit code from the app.
   - Rampart shows **10 recovery codes**. **Save them somewhere safe**, such as a password manager or a printed copy in a locked drawer. Each one gets you in once if you lose your phone.
4. From now on, signing in takes **your password plus a code from the app**.

### Step 2: Invite your team

1. Go to **Settings › Users**.
2. Add each person with their email, name, role (**Admin** or **Contributor**) and a **temporary password**.
3. Give them the temporary password privately. At their first sign-in they choose their own password and set up two-step sign-in.

### Step 3: Describe your company and system

1. Go to **SSP › Identification & roles**.
2. Fill in your system's name, your CAGE code, the system owner and the security officer.
3. List the **roles** in your company and how many people hold each one, for example "System administrators: 3."

### Step 4: Check off the 110 requirements

1. Go to **Assessment**. The requirements are grouped into 14 families, such as Access Control and Incident Response.
2. Open a requirement. For each **objective**, choose **Met**, **Not Met** or **N/A**.
3. In the **implementation statement**, describe in plain words _how_ you meet it. For example: "All users sign in with a password and an authenticator code."
4. Watch the **SPRS score** update as you go.

> **Tip:** press **Try changes** to experiment, for example "what if we fixed these three?", and see the score change **without saving anything**.

### Step 5: Look at the Dashboard

The **Dashboard** is your status at a glance:

- **The score ruler** shows where you are between −203 and 110, and the gap to 88, the Conditional threshold.
- **The inspector's stamp** reads **HOLD** if something still blocks a Conditional pass, or **ACCEPT** when you qualify.
- **Needs attention** lists what to fix next.

### Step 6: Plan your fixes (POA&M)

1. Go to **POA&M**. Every Not Met requirement is listed.
2. Click **Add to POA&M**, describe the fix, and add milestones with due dates.
3. Rampart **enforces the government's rules** for you. Some requirements can never go on a POA&M, and it tells you which ones and why. It also tracks the **180-day** deadline.

### Step 7: Upload your evidence

1. Go to **Evidence** and create an item, for example "MFA configuration screenshot."
2. Upload the file. Accepted types are **PDF, PNG, JPEG, Word (.docx), Excel (.xlsx), and plain-text TXT or CSV**.
3. Link it to the requirements it proves.
4. Rampart records a **fingerprint (SHA-256)** of each file and keeps every version, so you can prove a file wasn't changed later.
5. **If the evidence contains CUI,** tick **Contains CUI** and write where it is kept. Rampart won't store the file.

> **Safety:** Rampart checks what each file really is. A program renamed to look like a PDF, or a booby-trapped archive, is refused with a clear message.

### Step 8: Add your policies

1. Go to **Policies** and upload each written policy, for example "Access Control Policy".
2. Tick the requirements each policy supports.

### Step 9: Complete the System Security Plan

Go to **SSP** and work through the tabs:

| Tab                            | What you do                                                                                                     |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| **Identification & roles**     | Done in Step 3. Review it.                                                                                      |
| **Environment**                | Describe where CUI lives, how it flows, and your network. Link your network diagram.                            |
| **Assets**                     | List your computers, servers and services in the five CMMC categories. An out-of-scope asset needs a reason.    |
| **Service providers & matrix** | List your providers (cloud, IT company) and mark who is responsible for each requirement: you, them, or shared. |
| **Document control**           | Set how often the plan is reviewed, and record approvals.                                                       |
| **Lint & export**              | Run the check, fix what it finds, then export.                                                                  |

### Step 10: Run the pre-export check and export

1. Open **SSP › Lint & export**. The **pre-export check** lists what an assessor would likely flag:
   - requirements with no statement
   - statements written in the future tense ("we will…")
   - N/A with no reason
   - Not Met with no POA&M
   - missing assets or diagrams
   - an overdue review

   Each finding links straight to the place to fix it.

2. Click **Export SSP (.docx)**. You get a Word document in **NIST's official SSP layout**, with your diagrams, signature lines and appendices, ready to review and sign.

### Step 11: Keep it current

- **Review the plan** on the schedule you set. The Dashboard warns you when a review is overdue.
- **Update statuses** as you fix gaps, and watch the score rise.
- **Check the record:** in **Settings › Audit log**, press **Verify audit log** to confirm the change history hasn't been tampered with.

---

## Part 4: Everyday tasks

| I want to…                             | Go to                                         |
| -------------------------------------- | --------------------------------------------- |
| See our score and readiness            | **Dashboard**                                 |
| Mark a requirement met or not met      | **Assessment** › the family › the requirement |
| Try "what if" changes without saving   | **Assessment** › **Try changes**              |
| Plan a fix with dates                  | **POA&M**                                     |
| Upload proof                           | **Evidence**                                  |
| Upload a policy                        | **Policies**                                  |
| Produce the SSP document               | **SSP** › **Lint & export**                   |
| Add a team member                      | **Settings** › **Users** (admins)             |
| Show a notice before everyone signs in | **Settings** › **Sign-in notice** (admins)    |
| See who changed what                   | **Settings** › **Audit log**                  |
| Change my password                     | **Change password**, at the top of the page   |

---

## Part 5: Security you'll notice

Rampart protects your data the way CMMC expects you to protect yours:

- **Two-step sign-in** for everyone: a password plus an authenticator code.
- **Strong passwords:** at least 12 characters, no common passwords, and no reuse of your last 5.
- **Screen lock** after 15 minutes without activity. Unlock it with your password.
- **Automatic sign-out** after 30 minutes idle, or 8 hours in total.
- **Account lockout** for 15 minutes after 5 wrong passwords.
- **Every change is recorded,** and the history can be checked for tampering.

---

## Part 6: Help

| Problem                                    | What to do                                                                                                                   |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| I lost my phone                            | Sign in with one of your **recovery codes**, or ask an admin to **reset your two-step sign-in** in Settings › Users.         |
| The admin lost their phone and their codes | IT runs this in a PowerShell window started with the appendix's lines: `corepack pnpm admin:reset-mfa admin@yourcompany.com` |
| "Too many requests"                        | Wait the seconds shown, then press **Retry**.                                                                                |
| My account is locked                       | Wait 15 minutes, then try again.                                                                                             |
| My file was refused                        | Save it as PDF, PNG, JPEG, .docx, .xlsx, or a UTF-8 TXT/CSV, and upload again.                                               |
| The screen locked                          | Enter your password to continue. Your unsaved typing is kept.                                                                |

---

## Appendix: for your IT administrator

Rampart keeps its data in a Postgres database and its files in an S3 bucket (RustFS). Both run in Docker Desktop on this computer, and keep their data in two Docker volumes. Their passwords are in the install's env file, `rampart.env`, in a folder outside the Rampart folder that only your account can open. `docs/runbook-sqlite-to-postgres.md` sets all of this up.

**Every PowerShell window starts with these lines,** with your folders (the same as in the runbook). Use Windows PowerShell in a normal window, not as administrator:

```powershell
$Repo = 'D:\Projects\Fun_Thinking'
$Install = 'D:\Projects\Rampart-install'
$Backups = 'D:\Projects\Rampart-backups'
$OldBuild = 'D:\Projects\Rampart-sqlite-final'
$env:Path = "$Install\bin;$env:Path"
Set-Location $Repo
Get-Content "$Install\rampart.env" | Where-Object { $_ -match '^[A-Z][A-Z0-9_]*=' } | ForEach-Object { $name, $value = $_ -split '=', 2; Set-Item "env:$name" $value }
```

**Start Rampart after a reboot:**

1. Sign in to Windows, and wait until Docker Desktop shows that its engine is running. It starts by itself, and starts Postgres and the bucket with it.
2. In a PowerShell window, paste the lines above, then:

```powershell
docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX up -d --wait postgres rustfs
corepack pnpm start
```

3. Open **http://127.0.0.1:3800**. Two lines in the window say where the data is: `file store opened` names the bucket, and `database ready` names the database. Press `Ctrl+C` to stop Rampart; Postgres and the bucket keep running.

**Back up,** every week and before any update. Rampart is down for a minute or two.

1. Stop Rampart: `Ctrl+C` in its window.
2. In a PowerShell window with the lines above, paste this block. It stops Postgres and the bucket, copies both volumes into a new dated folder with the install's own Postgres image, copies the key and the env file beside them, records every file's SHA-256, and starts both services again:

```powershell
$Backup = "$Backups\$(Get-Date -Format yyyy-MM-dd-HHmm)-rampart"
if (Test-Path $Backup) { "STOP: $Backup already exists" } elseif (Get-NetTCPConnection -LocalPort $env:WEB_PORT -State Listen -ErrorAction SilentlyContinue) { 'STOP: stop Rampart first' } else {
  New-Item -ItemType Directory -Path $Backup -ErrorAction Stop | Out-Null
  docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX stop
  docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX run --rm --no-deps -v "$($Backup):/backup" --entrypoint tar postgres --create --numeric-owner --file /backup/pgdata.tar --directory /var/lib/postgresql/data .
  if ($LASTEXITCODE -ne 0) { throw 'The copy of the database failed. Start the services again with up -d --wait.' }
  docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX run --rm --no-deps -v "$($Backup):/backup" -v "$($env:RAMPART_INSTALL_VOLUME_PREFIX)-s3data:/s3data:ro" --entrypoint tar postgres --create --numeric-owner --file /backup/s3data.tar --directory /s3data .
  if ($LASTEXITCODE -ne 0) { throw 'The copy of the bucket failed. Start the services again with up -d --wait.' }
  Copy-Item -LiteralPath $env:SECRET_KEY_PATH, "$Install\rampart.env" -Destination $Backup -ErrorAction Stop
  $Sums = Get-ChildItem -Path $Backup -File | Get-FileHash -Algorithm SHA256 | Select-Object @{ n = 'File'; e = { Split-Path -Leaf $_.Path } }, @{ n = 'SHA256'; e = { $_.Hash } }
  $Sums | Export-Csv -Path "$Backup\SHA256SUMS.csv" -NoTypeInformation
  docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX up -d --wait postgres rustfs
  "OK: backed up $($Sums.Count) files to $Backup"
}
```

3. Start Rampart again (`corepack pnpm start`).
4. Keep the copies off the computer: copy the folder to an external drive or a protected share. It holds the passwords and the key, so protect it as you protect the data. To check a backup later, with `$Backup` set to its folder:

```powershell
$Changed = Import-Csv "$Backup\SHA256SUMS.csv" | Where-Object { (Get-FileHash -LiteralPath "$Backup\$($_.File)" -Algorithm SHA256).Hash -ne $_.SHA256 }; if ($Changed) { "STOP: these changed: $($Changed.File -join ', ')" } else { 'OK: the backup is intact' }
```

**Restore** into new, empty volumes under a new prefix. The old volumes stay as they are.

1. Stop Rampart. In a PowerShell window with the lines above, name the backup to restore and a new prefix, and check the backup with the block just above:

```powershell
$Backup = "$Backups\2026-12-06-0900-rampart"
$NewPrefix = "rampart-install-$(Get-Date -Format yyyyMMdd-HHmm)"
```

2. Stop the services, make the two new volumes, and unpack the backup into them:

```powershell
$Volumes = docker volume ls --quiet
if ($Volumes -contains "$($NewPrefix)-pgdata" -or $Volumes -contains "$($NewPrefix)-s3data") { "STOP: $NewPrefix is taken: choose another prefix" } elseif (-not (Test-Path "$Backup\pgdata.tar")) { "STOP: there is no backup in $Backup" } else {
  docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX stop
  docker volume create "$($NewPrefix)-pgdata" | Out-Null; docker volume create "$($NewPrefix)-s3data" | Out-Null
  docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX run --rm --no-deps -v "$($Backup):/backup:ro" -v "$($NewPrefix)-pgdata:/restore" --entrypoint tar postgres --extract --numeric-owner --file /backup/pgdata.tar --directory /restore
  if ($LASTEXITCODE -ne 0) { throw 'Unpacking the database failed. The old volumes are untouched.' }
  docker compose -f "$Repo\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX run --rm --no-deps -v "$($Backup):/backup:ro" -v "$($NewPrefix)-s3data:/restore" --entrypoint tar postgres --extract --numeric-owner --file /backup/s3data.tar --directory /restore
  if ($LASTEXITCODE -ne 0) { throw 'Unpacking the bucket failed. The old volumes are untouched.' }
  "OK: unpacked the backup into $($NewPrefix)-pgdata and $($NewPrefix)-s3data"
}
```

3. Switch the env file to the new prefix. A copy of it as it was stays beside it:

```powershell
$EnvFile = "$Install\rampart.env"; $Lines = Get-Content $EnvFile
if (@($Lines | Where-Object { $_ -match '^RAMPART_INSTALL_VOLUME_PREFIX=' }).Count -ne 1) { 'STOP: the env file has no single RAMPART_INSTALL_VOLUME_PREFIX line' } else {
  Copy-Item -LiteralPath $EnvFile -Destination "$EnvFile.before-$NewPrefix" -ErrorAction Stop
  Set-Content -Path $EnvFile -Encoding ascii -Value ($Lines -replace '^RAMPART_INSTALL_VOLUME_PREFIX=.*$', "RAMPART_INSTALL_VOLUME_PREFIX=$NewPrefix")
  "OK: the env file now names $NewPrefix; the old one is $EnvFile.before-$NewPrefix"
}
```

4. Paste the env line again (the last of the lines above), then start the services and Rampart as after a reboot. In Settings › Audit log, **Verify audit log** shows the same newest hash as before the backup.

On a new computer, set up Docker Desktop and the Rampart folder first (the runbook's steps 1 and 2), then copy `rampart.env` from the backup into the new install folder and the key to the path its `SECRET_KEY_PATH` names, instead of writing a new env file.

**Moving from an older SQLite install** (one that keeps its data in `apps\api\data\rampart.sqlite`): follow `docs/runbook-sqlite-to-postgres.md`.

**More technical detail:** `README.md` (setup and development) and `SECURITY.md` (security design, how Rampart meets NIST 800-171, and known limits).
