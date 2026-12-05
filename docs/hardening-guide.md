# Hardening guide: Rampart inside a shop's CMMC scope

For the shop's IT helper and for the assessor who reads what the shop did. It says how to protect the PC that runs Rampart, and what changes when the shop turns on CUI files. It describes what Rampart does and what it leaves to the shop. It is not a certification, and following it does not make a shop compliant: the shop's assessor (a C3PAO, for a Level 2 certification) decides what counts, so **ask the C3PAO**, before you turn CUI files on and again before the assessment.

## The rule that comes first

**Treat the whole install as sensitive, whether CUI files are on or off.** That means the PC, its data folder, its key, its backups, its backup drives and the printed Recovery Sheets. Rampart holds the shop's assessment answers, evidence, policies and System Security Plan, and its backups hold the key that opens its own sealed data. Someone who gets the install gets all of it.

Rampart can be in one of two places in the shop's scope. The SSP text for each is in [`ssp-rampart.md`](ssp-rampart.md).

- **CUI files off (the default).** An evidence item flagged "contains CUI" records where the file lives; it holds no file. Rampart is a Security Protection Asset.
- **CUI files on.** An admin on an installed Rampart can let an item flagged "contains CUI" hold a file. Rampart is then a CUI Asset, and all 110 requirements apply to the PC, its backups and the people who look after it. It can't be turned on from a copy of Rampart that Setup didn't install, and every change is written to the audit log. Turning it off keeps the files already stored readable.

## The stricter checklist

This list is the one Rampart shows an admin when CUI files are turned on, and while they stay on. It is the same list, word for word:

1. BitLocker on for the drive Rampart keeps its data on.
2. Microsoft Defender on, and files scanned before you add them, because Rampart's CUI files are locked and can't be scanned.
3. Admin accounts on this computer only for the people who need them.
4. Backup drives handled like CUI: labelled, and locked away when not in use.
5. This computer listed in your SSP as a CUI Asset.

The sections below say how to do each, and what Rampart does and doesn't do about it. Do 1 to 4 for a shop with CUI files off as well: they are cheap, and the install is sensitive either way.

### 1. BitLocker

Rampart does not encrypt its database, its files or its folders at rest, except for CUI files (below) and its backups. The Windows disk's own encryption is what protects the rest (see Known gaps in [`SECURITY.md`](../SECURITY.md)).

- Turn BitLocker on for the drive the data folder is on (`C:\ProgramData\Rampart` unless the shop chose another place). Keep the recovery key somewhere that is not this PC.
- **Check it by hand.** The status page's "Disk is encrypted" tile reads Windows as the Rampart service account, and Windows usually answers "unknown" to that account, so the tile usually says it couldn't check. Open BitLocker Drive Encryption in Control Panel, or run `manage-bde -status` in an administrator window, with the shop at the screen.
- Backups go to a different drive. Rampart refuses a backup place on the same disk as its data. Encrypt that drive too (BitLocker To Go for a USB drive).

### 2. Defender and scanning

- Keep Microsoft Defender on and updated.
- **Scan a file before you add it to Rampart.** Rampart checks an upload by type, structure and size only; it runs no antivirus engine. For a CUI file there is a second limit: **a sealed file can't be scanned.** Rampart seals each CUI file with AES-256-GCM before it is stored, so the bytes on disk are random-looking, and Defender has nothing to match against. A file scanned before it goes in is the only scan it gets.
- Defender can still watch the PC and the program folder as a whole. Don't exclude Rampart's folders from scanning to make a file "go faster".

### 3. Admin accounts

- Make a Windows administrator only of the people who need one. A Windows administrator can read the key file, so can read every sealed CUI file on this PC. Rampart's own "admin" role is separate: it controls what a person can do inside Rampart, not what they can do on the computer.
- Use a named account per person. Don't share one.
- Keep the number of Rampart admins small as well. An admin can turn CUI files on and off, change the helper, and make a new Recovery Sheet.
- Every Rampart account needs two-step sign-in, and the screen locks after 15 minutes without activity.

### 4. Backup media

- A backup is one encrypted file, locked with AES-256-GCM under the six words of the Recovery Sheet and under a backup password Setup made. It holds a database dump, every stored file and Rampart's secret key. **With the key and the files together, a restored backup lets a person read the CUI files in it.** Handle every backup drive as CUI.
- Label each drive. Lock it away when it isn't plugged in. Keep a log of who has it.
- Keep the Recovery Sheet copies apart from the backup drives. The sheet and a backup together open everything. Don't give the helper a copy unless the shop has decided the helper may have that access (see [`esp-helper.md`](esp-helper.md)).
- A network folder works only when the PC can write there with no password, and anyone who can write to that share can delete backups. A USB drive is the safer place.
- Retire a drive the way the shop retires any CUI media (sanitize or destroy it). The backups on it stay readable to whoever holds the sheet.

### 5. List the PC in the SSP

Add the Rampart PC to the shop's asset inventory as a CUI Asset, and describe it with the text in [`ssp-rampart.md`](ssp-rampart.md). With CUI files off it is a Security Protection Asset; change it when the setting changes, and tell the assessor.

## What else belongs to the install

- **The key stays on the same PC.** The master key that opens the sealed CUI files is a file in the data folder, `key\rampart-secret.key`, readable only by the account Rampart runs as and by Administrators. Rampart derives the CUI file key from it (HKDF-SHA-256, info string `rampart cui-file v1`). Anyone who holds both the key and a sealed file can open it, and the key is in every backup. This is a known gap in [`SECURITY.md`](../SECURITY.md): protect the PC and the backups, because Rampart can't separate the key from the data it protects.
- **The cryptography is not FIPS-validated.** Standard Node builds on Windows have no FIPS provider. CMMC asks for FIPS-validated cryptography wherever it protects CUI. Say so to the assessor and ask what they accept; don't claim it.
- **The network.** Set the PC's network to Private (the status page checks this). Rampart serves HTTPS on one port and nothing on port 80. The firewall rule is for the Private profile only.
- **Setup.exe is unsigned.** Check its SHA-256 against a value you got another way.
- **Other PCs trust a root made on this PC.** Keep the trust file to the shop's own computers. A root that can sign for any name is a known gap.
- **Updates and the log.** Run the new Setup to update. Every change in Rampart is in the audit log, and the log's chain can be verified from the Audit Log page.
- **Public release checks:** the checks the project ran before publishing its source are in [`public-release-audit.md`](public-release-audit.md). They cover the project's own files, not a shop's install.

## What Rampart does not do

- It does not certify a shop or make it compliant.
- It does not scan files for malware.
- It does not encrypt the rest of its data at rest; the disk does.
- It does not keep the master key anywhere but the same PC.
- It does not check the backup drive's encryption, the Windows administrators or the shop's physical safes.
