# SSP text for Rampart as an asset

Paste-ready text for a shop's System Security Plan, for the computer that runs Rampart. Replace the words in square brackets with the shop's own, delete the version you don't use, and read all of it before you paste: it is the shop's statement, signed by the shop, and the shop's assessor decides whether it holds. Rampart does not certify a shop and does not make it compliant, and this text doesn't say it does.

Rampart can sit in the shop's scope in two ways. It is one of them at a time, set by one switch (Settings, CUI files; an admin turns it on, only on an installed Rampart, and the change is audited).

- **CUI files off (the default):** the Rampart computer is one of the Security Protection Assets. Rampart records where a CUI file lives; it holds none.
- **CUI files on:** Rampart keeps CUI files, so the Rampart computer, its backups and the people who look after it are CUI Assets, and all 110 requirements apply to them.

The names of the categories here are the ones Rampart's own SSP workspace uses: CUI Assets, Security Protection Assets, Contractor Risk Managed Assets, Specialized Assets and Out-of-Scope Assets.

## Version A: CUI files off

Asset category: Security Protection Assets, by default. This is the shop's call and its assessor's, not Rampart's.

> **[Computer name], Rampart server.** A Windows PC at [location] that runs Rampart, the shop's tool for tracking its CMMC Level 2 readiness. Rampart runs as three Windows services on this PC (the app, a Postgres database and a Caddy web server) and keeps its data in one folder, [data folder, normally `C:\ProgramData\Rampart`].
>
> **What it holds.** The shop's answers to the 110 NIST SP 800-171 Rev 2 requirements, evidence records, policies, the plan of action and milestones, this System Security Plan and the audit log. An evidence item flagged as containing CUI records where the file is kept; Rampart holds no CUI file with CUI files off.
>
> **Why it is a Security Protection Asset.** It supports the shop's security program (assessment, evidence, plans and audit records); it is not a place where CUI is stored, processed or transmitted.
>
> **Who can reach it.** Staff on the shop's own network, over HTTPS to this PC, after a password and a two-step code. Other PCs trust a certificate made on this PC. It makes no outside call except the admin's "Check for updates", which sends nothing about the shop.
>
> **How it is protected.** Two-step sign-in for every account; a lockout after 5 wrong passwords; screen lock after 15 minutes idle; sign-out after 30 idle minutes or 8 hours; a tamper-evident audit log of every change; the database runs on a limited role that can't rewrite the audit log; the key file is readable only by the account Rampart runs as and Administrators; a daily encrypted backup to [backup drive or folder], locked under a Recovery Sheet kept at [place]. The shop's own controls cover the Windows disk (BitLocker), antivirus, the Windows accounts and the physical place, as in [the shop's hardening record].
>
> **Known limits** (from Rampart's own `SECURITY.md`): its database and files are not encrypted by Rampart at rest, so the shop uses BitLocker; it does not scan uploads for malware; its cryptography is not FIPS-validated on a standard Windows build.

## Version B: CUI files on

Asset category: CUI Assets, while CUI files are on. Change the entry from Version A to this one before the setting is turned on, and tell the assessor.

> **[Computer name], Rampart server (CUI Asset).** The same PC and services as in the plan's description of Rampart, now keeping CUI files. An evidence item flagged as containing CUI may hold a file, and the file is stored sealed: AES-256-GCM under a key derived from Rampart's master key, with the sealed file starting `RCUI`. Rampart does not deduplicate CUI files. Turning CUI files off later keeps the files already stored readable.
>
> **Where the CUI is.** In the data folder's files area as sealed files, in the database as the item's record (name, size, SHA-256 of the plain file), and in every backup. A backup holds the database, every stored file and Rampart's secret key, locked under the Recovery Sheet and a backup password.
>
> **Who can read it.** A signed-in person with access to the evidence item, in Rampart; and any Windows administrator or the Rampart service account on this PC, who can read the key file. A person who holds the Recovery Sheet and a backup can restore the data, and read the CUI files in it. The shop's list of people with this access: [names and roles, including the IT helper if the helper holds a sheet copy].
>
> **The stricter checklist** (Rampart shows it when CUI files are turned on, and the shop's [hardening record] carries it):
>
> 1. BitLocker on for the drive Rampart keeps its data on.
> 2. Microsoft Defender on, and files scanned before you add them, because Rampart's CUI files are locked and can't be scanned.
> 3. Admin accounts on this computer only for the people who need them.
> 4. Backup drives handled like CUI: labelled, and locked away when not in use.
> 5. This computer listed in your SSP as a CUI Asset.
>
> **Assets that support it:** the backup drives and printed Recovery Sheets are CUI media for the shop's media protection controls. The PC the shop's people use to open Rampart, and any [IT helper's remote session], are covered under the shop's own entries for them.
>
> **Known limits** (from Rampart's own `SECURITY.md`): sealed CUI files can't be scanned for malware, so files are scanned before they go in; the master key sits on the same PC as the data it opens; Rampart's cryptography is not FIPS-validated on a standard Windows build, so the shop [states how it meets 3.13.11, or records the gap and what its assessor accepts].

## Before you paste

- Tell the assessor before CUI files are turned on. Rampart says the same when an admin turns it on.
- The line about FIPS is the shop's to settle: don't delete it.
- The helper's role is in [`esp-helper.md`](esp-helper.md); the protection steps are in [`hardening-guide.md`](hardening-guide.md).
