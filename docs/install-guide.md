# Installing Rampart

This guide puts Rampart on one Windows computer in your shop. It takes about 15 minutes, and you need no IT knowledge. If you have someone who helps with your computers, they can do it with you.

**What you need:**

- A Windows computer that stays on, with Windows 10 (version 1809) or newer, 64-bit. Rampart lives on this one computer. Everyone else opens it in their browser.
- A way to approve changes: the account you use must be an administrator, or you must know an administrator's password.
- Some free space on the computer's main drive. Rampart's program takes about 350 MB, and your data and backups grow from there.
- A USB drive, for backups. Use one that isn't the computer's own drive.

## 1. Get the two files

You need two files from the person who gave you Rampart:

- `Rampart-Setup-<version>.exe`: the Setup program. `<version>` is a number such as 1.0.0.
- `Rampart-Setup-<version>.exe.sha256`: a small text file that holds the Setup program's fingerprint (its SHA-256).

Save both in the same folder, for example your Downloads folder.

## 2. Check before you trust it

**Do this before you open Setup.** Setup changes your computer, so make sure it is the file that was made for you. Setup is **unsigned** (it hasn't been signed yet), so Windows can't tell you who made it. The fingerprint can. If someone swapped the file on the way to you, the fingerprint changes.

1. Open the **Start** menu, type `PowerShell`, and open **Windows PowerShell**.
2. Type this, then press Enter. Change the path to where you saved the file:

```powershell
Get-FileHash -Algorithm SHA256 "$env:USERPROFILE\Downloads\Rampart-Setup-1.0.0.exe"
```

3. It prints a long line of letters and numbers under **Hash**. That is the fingerprint of the file you have.
4. Open the `.exe.sha256` file in Notepad. It starts with a long line of letters and numbers. That is the fingerprint the file should have.
5. **Compare the two.** Capital and small letters don't matter. Every character has to be the same.

**If the two match,** carry on.

**If they don't match,** don't open Setup. Delete both files and get them again. If they still don't match, call the person who gave you Rampart.

> **A safer way to compare:** ask the person who gave you Rampart to read you the fingerprint, or to send it another way (a text message, a phone call, a different email), and compare that with what PowerShell printed. A fingerprint that came in the same place as the file proves less, because someone who swapped one could swap both. Get the fingerprint from another way if you can.

**What the Windows warning means.** When you open Setup, Windows shows **SmartScreen**: a blue box that says "Windows protected your PC", with "unknown publisher". It says this about every unsigned program, so it doesn't mean anything is wrong if the fingerprints matched. Press **More info**, then **Run anyway** (step 3 shows it).

**What Setup changes.** Setup checks the computer first and changes nothing if it can't go on. Then it makes exactly these changes, and nothing else:

- **Rampart's program.** Setup puts Rampart itself in `C:\Program Files\Rampart`. Uninstall removes it.
- **The last version.** When you update Rampart, Setup keeps the old copy beside it, so it can put it back if the update fails. Uninstall removes it.
- **Your data.** Setup makes the folder `C:\ProgramData\Rampart`, where Rampart keeps your records, with its own storage and its own logins for that storage. Uninstall keeps it, unless you tick **Also delete my data**.
- **Where your data is.** One note in Windows that tells Rampart which folder holds your data. Uninstall keeps it, unless you tick **Also delete my data**.
- **Rampart in Windows' list of apps.** The entry in **Settings > Apps**, so you can remove Rampart later. Uninstall removes it.
- **Three programs that run all the time.** They keep your data, Rampart and its secure address running, and they start when the computer starts. Each has its own Windows account, with no password. Uninstall removes them.
- **A job for putting a backup back.** Windows runs it only when Rampart asks, to put a backup back. Uninstall removes it.
- **A rule for your shop's network.** It lets the other computers in your shop reach Rampart, and no one outside. Uninstall removes it.
- **A trusted stamp for Rampart's address.** It lets this computer's browsers trust Rampart's address. Uninstall removes it.
- **Two shortcuts.** One named Rampart on the desktop and one in the Start menu. Uninstall removes them.
- **What waits for connections.** Rampart's secure address, which the other computers in your shop use, and Rampart and its storage, which only this computer can reach. It stops when Rampart does.
- **A Microsoft add-on.** Setup installs the Visual C++ runtime that Rampart's storage needs, only if this computer doesn't have it. Uninstall leaves it.

**What stays after you uninstall.** Your backups stay where you saved them: Rampart never deletes them. Setup's own log files stay, and so does the Microsoft add-on. Windows keeps a small record of each of the three programs' accounts, a folder and a line in its own list of accounts. It is Windows' own record, it holds none of your data, and Setup leaves it there on purpose.

## 3. Open Setup, and the Windows warning

Double-click `Rampart-Setup-<version>.exe`.

Because Setup is **unsigned**, Windows will probably show a blue box that says **Windows protected your PC**. This is **SmartScreen**. It warns about every program it doesn't know yet. It isn't a sign that anything is wrong, if you checked the fingerprint in step 2.

1. Press **More info**. A second button appears.
2. Press **Run anyway**.
3. Windows then asks, "Do you want to allow this app to make changes to your device?" Press **Yes**. (If it asks for an administrator's password, type it.)

If you didn't check the fingerprint, stop and go back to step 2.

Your antivirus may also ask about it. Allow it.

## 4. Setup

Setup's first page says **Set up Rampart**. Press **Next**. Setup then does the rest by itself:

- puts Rampart on the computer, in `C:\Program Files\Rampart`;
- makes the folder where Rampart keeps your data, `C:\ProgramData\Rampart`;
- starts Rampart, so it is always running when the computer is on;
- lets the other computers on your shop's own network reach it, and no one outside. A computer that joins from somewhere else, such as through a VPN or from another office's network, can't reach Rampart until your IT helper adds a rule for it (see the details for your IT helper at the end).

It takes a few minutes. The computer stays usable, but don't switch it off. If Setup asks you to restart the computer at the end, restart it.

When it is done, the last page says **Rampart is ready**. It shows an **address**, such as `https://shop-pc`. **Write that address down**: everyone in your shop uses it. Press **Open Rampart**.

You can also open Rampart later from the **Rampart** shortcut on the desktop, or from the Start menu.

**If Setup says it couldn't finish,** it has put everything back as it found it, and your data is safe. Restart the computer and run Setup again. If it happens again, ask your IT helper.

## 5. The first sign-in and the wizard

Rampart opens in your browser. **Do this part on the computer you ran Setup on.** Before the first admin exists, Rampart takes the first admin only from that computer. At any other computer it says "Make the first admin on the computer Rampart is installed on." and shows no form. The Rampart address works from the other computers once the first admin exists.

1. **Create the admin account.** Enter an email, your name and a password of at least 12 characters.
2. **Set up two-step sign-in** with an authenticator app on your phone. Save the 10 recovery codes it shows.
3. **Answer the wizard's four questions,** one screen at a time:
   1. **Does someone help you with your computers?** Their name and number. The **Get help** button then shows it to everyone.
   2. **Where should Rampart save backups?** Plug in the USB drive and choose it.
   3. **Your Recovery Sheet.** Rampart shows six words once. Print **two copies**: one for your safe, one for the person who helps you. Then type back the two words it asks for.
   4. **Which other computers will use Rampart?** Choose Windows, Mac, iPhone or iPad, Android, or "Only this computer", and follow the steps shown.
4. Press **Finish**. Rampart opens the **Status** page. When it says **ALL OK**, you are done.

`USER-GUIDE.md` is the manual for everything after this.

## Your antivirus

Rampart checks every file people upload with **the antivirus this computer already has**: Windows Security, or one you bought, such as Norton. Rampart only asks it about each file. It changes none of its settings, never turns it on or off, and adds nothing to it, so keep it on and up to date as you do today. Rampart has no virus checker of its own.

**After the wizard,** the Status page has a tile for the antivirus. It should say **GO**, with your antivirus's name. If it says **No antivirus is checking uploads**, turn your antivirus back on. For Windows Security:

1. Click **Start**, type `Windows Security`, and open it.
2. Choose **Virus & threat protection**.
3. Under **Virus & threat protection settings**, choose **Manage settings**.
4. Turn on **Real-time protection**.

If Windows Security names another antivirus there, such as Norton, open that one from the Start menu and turn its protection on instead (Norton calls it "Auto-Protect"). If its subscription has run out, renew it. Then, on the Status page, press **I did it. Check again**.

**Files sent to the antivirus maker.** Your antivirus gets each file exactly as it was uploaded. Some antivirus programs send files they aren't sure about to their maker, to study, so a file with CUI in it could be sent that way. If Windows Security is set to send every sample, the Status page warns, in red:

> Windows Security is set to send every sample file to Microsoft. If you keep CUI on this computer, set it to send none automatically.

To change it, open **Windows Security › Virus & threat protection › Manage settings** and turn **Automatic sample submission** off. If Windows says your organization manages the setting, your IT helper changes it. If you use another antivirus, look for the same kind of setting in it. Rampart never changes it for you.

`USER-GUIDE.md` (Part 6, "Virus check") says what the checks mean once Rampart is running.

## Moving Rampart to a new computer

If you are setting up a new computer from a backup, run Setup on it as above. On the first page, choose **Restore from a backup** instead of making a new admin. Do this at the new computer itself.

1. Plug in the USB drive that holds your backups, or copy the backup folder onto the new computer's own drive.
2. Choose the USB drive in the list, or choose **Another folder on this computer** and type where the backups are, such as `D:\Rampart backups`.
3. Choose the backup, and type the six words from your Recovery Sheet.

Before the first admin exists, a restore reads only this computer's own drives, and only at this computer. A folder on another computer in your shop isn't offered. Copy the backups onto a USB drive first.

If a restore is cut short, for example by a power cut, Rampart puts things right by itself the next time it starts. **If the Status page says it couldn't put everything back as it was, it says "Ask your IT helper before using Rampart."** Don't use Rampart until your IT helper has looked.

## AI drafts: Ollama, for your IT helper

Only if the shop wants AI drafts: an option, off until an admin turns it on, in which a model on this computer drafts implementation statements for people to review (`USER-GUIDE.md`, Part 6, "AI drafts"). The model runs in Ollama. **Setup never installs Ollama or a model, and Rampart never installs, starts or updates either.** You do this once, on the computer Rampart is installed on, as the Windows account that stays signed in there.

1. Install Ollama from its own download page, [ollama.com/download](https://ollama.com/download), and follow its steps there. This guide doesn't copy them, because they are Ollama's and they change.
2. In a PowerShell window, as that same account, get the model:

   ```powershell
   ollama pull qwen3:4b-instruct
   ```

3. `ollama list` now names it. Tell the shop's admin: they turn AI drafts on in **Settings › AI drafts**, and Rampart checks first that Ollama is running and has the model.
4. If drafts are too slow on this computer, get the fallback, then have an admin choose it under Settings › AI drafts › Details for your IT helper › **Model** (the user guide's "AI drafts" says more):

   ```powershell
   ollama pull phi4-mini:3.8b
   ```

**What a model needs.** 4–8 GB of memory while it writes a draft, and 2–5 GB of disk for the model (`qwen3:4b-instruct` is about 2.5 GB). No graphics card is needed: on a test computer without one, a draft took 16 seconds at the median and 26 seconds at most. Rampart stops a draft at 3 minutes, and estimates a batch at 20 to 60 seconds a draft.

**Keep it on this computer.** Ollama listens on `127.0.0.1:11434` by default. Leave it so: don't set `OLLAMA_HOST` to open it to the network. Rampart talks only to this computer and refuses any other address. Rampart never changes Ollama's settings; it asks on each request how long to keep the model loaded (`keep_alive`: 5 minutes while more drafts wait, 0 after the last), so the model leaves memory when a batch ends.

**Ollama runs only while someone is signed in** to this computer, as its tray app. Leave the computer on and signed in overnight; locked is fine.

**The model's licence** is between the shop and the model's makers: Ollama downloads the model to this computer, and Rampart passes on neither Ollama nor a model.

## Details for your IT helper

- **Setup:** `Rampart-Setup-<version>.exe` needs an administrator and 64-bit Windows 10 1809, or Windows Server 2019, or newer. It installs `C:\Program Files\Rampart`, makes three Windows services (`RampartPostgres`, `Rampart` and `RampartCaddy`, each under its own virtual account), a data folder at `C:\ProgramData\Rampart`, a firewall rule for the private network profile and the local subnet only (below), and trusts a root that Caddy made on this computer. Setup runs the Visual C++ runtime installer if the runtime is missing.
- **The fingerprint file** is in `sha256sum`'s format: the 64-character hash, two spaces, then the Setup's file name. `Get-FileHash -Algorithm SHA256` prints the same hash in capitals.
- **Exit codes:** 0 is done. 1 means a newer version is already installed, or this one is too old to update this way. Setup changed nothing. 5 means a step failed and Setup rolled back. Setup writes a log to the `%TEMP%` folder of the account that ran it.
- **Running Setup again** on the same version is a Repair. It keeps the data. A newer Setup is an update, with a backup first and a rollback; see `USER-GUIDE.md`.
- **Uninstall:** Windows Settings, Apps, Rampart. The data folder stays unless "Also delete my data" is ticked.
- **The Windows warning** appears because the Setup file isn't signed yet (see `SECURITY.md`, Known gaps). The fingerprint check in step 2 is how you know the file is the one that was made.
- **The firewall rule** is named `Rampart HTTPS`. It lets in TCP on Caddy's https port (443 unless Setup chose another) from the local subnet only (`remoteip=localsubnet`), on the Private profile, for `caddy.exe` only. A Repair or an update deletes and adds it again, so it is always this narrow. A PC on a VPN or on another subnet needs a rule of its own, under another name, so a Repair leaves it alone. In an administrator's PowerShell, with the https port from `config\install.json` and the network's own addresses:

  ```powershell
  New-NetFirewallRule -DisplayName "Rampart HTTPS (VPN)" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 443 -RemoteAddress 10.8.0.0/24 -Program "C:\Program Files\Rampart\caddy\caddy.exe" -Profile Any
  ```

  The `netsh advfirewall firewall add rule` form of the same rule works too. Uninstall removes only `Rampart HTTPS`, so delete your own rule by name.

- **The pages:** Caddy serves HTTP/1.1 and HTTP/2 over TCP only: no UDP, no HTTP/3 and no `Alt-Svc` header, and it removes the `Server` and `Via` headers. A page requested over plain http gets a 308 to the https address; only `/api` on loopback answers over plain http.
- **A forgotten password, when no admin can sign in** (a shop's only admin, say). Rampart sends no email, so the reset runs on this computer. In an administrator's PowerShell, with the account's email in place of `owner@example.com`:

  ```powershell
  $Data = (Get-ItemProperty 'HKLM:\SOFTWARE\Rampart').DataDir
  $Port = (Get-Content "$Data\config\install.json" -Raw | ConvertFrom-Json).ports.postgres
  $env:DATABASE_URL = "postgres://rampart_app:$((Get-Content "$Data\key\database-password" -Raw).Trim())@127.0.0.1:$Port/rampart"
  & "C:\Program Files\Rampart\node\node.exe" "C:\Program Files\Rampart\app\api\dist\reset-password.js" owner@example.com
  Remove-Item Env:DATABASE_URL
  ```

  Rampart can keep running. The command prints a temporary password once: give it to its owner in person or by phone. They sign in with it and their two-step code, then choose their own. It also unlocks the account and ends all its sessions, and the Audit log shows "Password reset on the Rampart computer", by the system. It never writes the password to a log or the audit log. An unknown email or a deactivated account is refused (exit 1) and nothing changes; no email at all prints the usage (exit 2). If the owner also lost their phone and recovery codes, run `reset-mfa.js` the same way, with the same email, to reset their two-step sign-in. Only an administrator of this computer can read the password file, so only they can run either command; close the window when done. Started from the program folder (`app\api\dist`), the two commands are the same as `corepack pnpm admin:reset-password <email>` and `corepack pnpm admin:reset-mfa <email>` from source.

- **The virus check:** Rampart asks the registered antivirus about each upload through Windows' Antimalware Scan Interface (AMSI), in memory. Setup installs nothing in any antivirus, adds no exclusion and changes no Windows Security setting; the Status page only reads Security Center's antivirus list and Defender's status and preferences. `USER-GUIDE.md` has the details, under "Details for your IT helper".
- **First admin and a restore before it:** both are taken only from this computer: loopback, or one of the PC's own addresses. A request from another computer is refused before anything is read. A restore there reads only the PC's own drives; a `\server` path is refused.
- **A cut-short restore:** the restore task keeps `restore-journal\journal.json` in the data folder while it works, and `restore.log` beside it. Only SYSTEM and Administrators can write that folder; Rampart's account only reads it. The task repairs a cut-short restore at its next start, to the old data or the finished new data. Rampart's own start asks the task to do it and waits (rule `installed-restore-unfinished`). `restore\result.json` has the outcome (`restored`, `rolled-back`, `refused` or `not-put-back`). For `not-put-back`, check `restore-journal\restore.log` and the kept `rampart_before_restore` database before anyone uses Rampart.

### What Setup changes, exactly

Setup changes only what this table lists. The names are the ones the code uses, and `tests/repo/install-guide-changes.test.ts` fails when a Setup step or a script entry has no row. The first column is the same list as the plain one in step 2, row for row. `health` only reads. A `[Files]` entry for Setup's own temp folder (`{tmp}`) is gone when Setup ends, so it is no change.

| What                                  | Code names                                                                                                                    | Made by                                                                               | Uninstall | With "Also delete my data" |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------- | -------------------------- |
| Rampart's program                     | `C:\Program Files\Rampart` (`DefaultDirName`)                                                                                 | `[Files]`, `configure`                                                                | removed   | removed                    |
| The last version                      | `Rampart-previous` beside it                                                                                                  | `update.ts prepare`                                                                   | removed   | removed                    |
| Your data                             | `C:\ProgramData\Rampart` (`DefaultDataDir`), its Postgres, and the logins `rampart_owner`, `rampart_app` and `rampart_backup` | `[Dirs]`, `install-file`, `ports`, `acl`, `init`, `provision`, `migrate`, `caddyfile` | kept      | removed                    |
| Where your data is                    | `HKLM\SOFTWARE\Rampart`, value `DataDir`                                                                                      | `[Registry]`                                                                          | kept      | removed                    |
| Rampart in Windows' list of apps      | the uninstall entry `{0EF8D47F-2113-40E7-B2A4-0D0F1CD968CF}_is1` (the AppId)                                                  | Inno Setup                                                                            | removed   | removed                    |
| Three programs that run all the time  | services `RampartPostgres`, `Rampart` and `RampartCaddy`, each under `NT SERVICE\<name>`                                      | `register`                                                                            | removed   | removed                    |
| A job for putting a backup back       | task `\Rampart\Rampart restore` in the task folder `\Rampart` (the folder goes only when empty)                               | `task`                                                                                | removed   | removed                    |
| A rule for your shop's network        | firewall rule `Rampart HTTPS`                                                                                                 | `firewall`                                                                            | removed   | removed                    |
| A trusted stamp for Rampart's address | Caddy's local root in `LocalMachine\Root`                                                                                     | `trust`                                                                               | removed   | removed                    |
| Two shortcuts                         | `Rampart.url` in the Start menu and on the desktop                                                                            | `CreateShortcuts`                                                                     | removed   | removed                    |
| What waits for connections            | Caddy's https port (TCP only); the app and Postgres on `127.0.0.1`                                                            | `postgres`, `rampart`, `caddy`                                                        | gone      | gone                       |
| A Microsoft add-on                    | the `Visual C++ runtime`, only if it was missing                                                                              | `vcredist`                                                                            | kept      | kept                       |

The backup place is the wizard's, not Setup's, and uninstall never touches it.

**What stays after an uninstall.**

- **Always:** the backup place, Setup's own logs (`Setup Log` files in `%TEMP%`) and the Visual C++ runtime.
- **Without "Also delete my data":** the data folder (`C:\ProgramData\Rampart` by default) and `HKLM\SOFTWARE\Rampart` with its `DataDir`.
- **Windows' own record of the three service accounts, which Setup leaves on purpose:** the folders `C:\Windows\ServiceProfiles\RampartPostgres`, `C:\Windows\ServiceProfiles\Rampart` and `C:\Windows\ServiceProfiles\RampartCaddy`, and their `ProfileList` keys under `HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList`, by SID. Windows still holds a removed service's profile loaded, so uninstall tries once, then logs "Windows still holds NT SERVICE\<name>'s profile (<SID>); it stays, and is Windows' own record of a removed service account". It holds no Rampart data, and it is not a failure.
- **What uninstall does remove beyond the table:** the event sources `Rampart`, `RampartPostgres` and `RampartCaddy` under `HKLM\SYSTEM\CurrentControlSet\Services\EventLog\Application` (`tasks.ts forget-accounts`).

**The pre-install check** is `installer/setup/check.ts`. Setup runs it before it changes anything, on a first install, a Repair and an update, and never on uninstall.

- **It only reads.** Its tools are `netsh interface ipv4 show excludedportrange protocol=tcp`, `netstat -a -n -o` and, for a listener on 5432 only, `tasklist`. It also reads `config\install.json` when it is there. It writes no file, registry value or variable, and it listens on `127.0.0.1` only (a bind check for each port, and one throwaway TLS listener).
- **It picks the ports `ports pick` will pick,** so on a first install the two name the same ports. Rampart's own recorded ports count as its own on a Repair and an update.
- **Another Postgres on 5432** is named by its program and left alone: Setup never connects to it, stops it or reuses it. Rampart's own Postgres takes its own port in 41180-41199.
- **An antivirus that re-signs loopback TLS** (the log names its issuer, for example Norton Web/Mail Shield) is logged only. Setup goes on.
- **Exit 1** means no free port for one kind, or `netsh` or `netstat` failed. Setup shows one message, `noRoom` ("Setup changed nothing, because other programs on this computer are using every connection point Rampart can use ...") or `cantCheck` ("... because it couldn't check this computer ..."), then exits 1 having changed nothing.
- **Its log lines,** in this order, in Setup's log: `check: ports https <n>, app <n>, postgres <n>` (exit 0 only); `check: skipped <n> for <kind>: reserved by Windows` or `... in use`; `check: 5432 has another program's listener: <program> (pid <n>); Setup leaves it alone`, or `check: nothing listens on 5432`; `check: loopback TLS unchanged`, `check: loopback TLS re-signed by <issuer>` or `check: loopback TLS not checked: <reason>`; last, `check: changed nothing`. No line holds a secret.
- **If Setup stops,** send back Setup's log: `Setup Log <date> #<n>.txt` in the `%TEMP%` folder of the account that ran it (newest first), and the message Setup showed.
