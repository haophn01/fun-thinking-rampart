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

## 2. Check that Setup is the right file

**Do this before you open Setup.** Setup isn't signed yet, so Windows can't tell you who made it. The fingerprint can. If someone swapped the file on the way to you, the fingerprint changes.

1. Open the **Start** menu, type `PowerShell`, and open **Windows PowerShell**.
2. Type this, then press Enter. Change the path to where you saved the file:

```powershell
Get-FileHash -Algorithm SHA256 "$env:USERPROFILE\Downloads\Rampart-Setup-1.0.0.exe"
```

3. It prints a long line of letters and numbers under **Hash**. That is the fingerprint of the file you have.
4. Open the `.exe.sha256` file in Notepad. It starts with a long line of letters and numbers. That is the fingerprint the file should have.
5. **Compare the two.** Capital and small letters don't matter. Every character has to be the same.

**If the two match,** carry on to step 3.

**If they don't match,** don't open Setup. Delete both files and get them again. If they still don't match, call the person who gave you Rampart.

> **A safer way to compare:** ask the person who gave you Rampart to read you the fingerprint, or to send it another way (a text message, a phone call, a different email), and compare that with what PowerShell printed. A fingerprint that came in the same place as the file proves less, because someone who swapped one could swap both. Get the fingerprint from another way if you can.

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
- lets the other computers in your shop reach it, and no one outside.

It takes a few minutes. The computer stays usable, but don't switch it off. If Setup asks you to restart the computer at the end, restart it.

When it is done, the last page says **Rampart is ready**. It shows an **address**, such as `https://shop-pc`. **Write that address down**: everyone in your shop uses it. Press **Open Rampart**.

You can also open Rampart later from the **Rampart** shortcut on the desktop, or from the Start menu.

**If Setup says it couldn't finish,** it has put everything back as it found it, and your data is safe. Restart the computer and run Setup again. If it happens again, ask your IT helper.

## 5. The first sign-in and the wizard

Rampart opens in your browser.

1. **Create the admin account.** Enter an email, your name and a password of at least 12 characters.
2. **Set up two-step sign-in** with an authenticator app on your phone. Save the 10 recovery codes it shows.
3. **Answer the wizard's four questions,** one screen at a time:
   1. **Does someone help you with your computers?** Their name and number. The **Get help** button then shows it to everyone.
   2. **Where should Rampart save backups?** Plug in the USB drive and choose it.
   3. **Your Recovery Sheet.** Rampart shows six words once. Print **two copies**: one for your safe, one for the person who helps you. Then type back the two words it asks for.
   4. **Which other computers will use Rampart?** Choose Windows, Mac, iPhone or iPad, Android, or "Only this computer", and follow the steps shown.
4. Press **Finish**. Rampart opens the **Status** page. When it says **ALL OK**, you are done.

`USER-GUIDE.md` is the manual for everything after this.

## Details for your IT helper

- **Setup:** `Rampart-Setup-<version>.exe` needs an administrator and 64-bit Windows 10 1809, or Windows Server 2019, or newer. It installs `C:\Program Files\Rampart`, makes three Windows services (`RampartPostgres`, `Rampart` and `RampartCaddy`, each under its own virtual account), a data folder at `C:\ProgramData\Rampart`, a firewall rule for the private network profile only, and trusts a root that Caddy made on this computer. Setup runs the Visual C++ runtime installer if the runtime is missing.
- **The fingerprint file** is in `sha256sum`'s format: the 64-character hash, two spaces, then the Setup's file name. `Get-FileHash -Algorithm SHA256` prints the same hash in capitals.
- **Exit codes:** 0 is done. 1 means a newer version is already installed, or this one is too old to update this way. Setup changed nothing. 5 means a step failed and Setup rolled back. Setup writes a log to the `%TEMP%` folder of the account that ran it.
- **Running Setup again** on the same version is a Repair. It keeps the data. A newer Setup is an update, with a backup first and a rollback; see `USER-GUIDE.md`.
- **Uninstall:** Windows Settings, Apps, Rampart. The data folder stays unless "Also delete my data" is ticked.
- **The Windows warning** appears because the Setup file isn't signed yet (see `SECURITY.md`, Known gaps). The fingerprint check in step 2 is how you know the file is the one that was made.
