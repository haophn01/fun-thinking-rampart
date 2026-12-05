# Helper's guide: setting a shop up on Rampart

For the person who looks after a small shop's computers and helps it install Rampart, the Windows program that tracks the shop's CMMC Level 2 readiness. Rampart does not certify a shop and does not make it compliant. It keeps the shop's records in one place, so the shop and its assessor can see where it stands.

Three other documents go with this one:

- [`hardening-guide.md`](hardening-guide.md): how to protect the PC Rampart runs on, and the stricter checklist for a shop that keeps CUI in Rampart.
- [`ssp-rampart.md`](ssp-rampart.md): text the shop can paste into its System Security Plan.
- [`esp-helper.md`](esp-helper.md): what you do as the shop's helper, and who is responsible for what.

## How you work with the shop

You guide; the shop does. You work over a screen share that the shop controls: the shop's own person sits at the keyboard and starts the share, and the shop can stop it at any time. You do not need an account on the PC, a remote-control tool left running, or a password for Rampart. Rampart never asks the shop to hand you one.

If you do need a Windows administrator for a step (running `Setup.exe` is one), the shop's administrator types the password, not you.

## Before you start

- A Windows PC, x64, Windows 10 version 1809 or later, that stays on and sits on the shop's network. Rampart runs as three Windows services on that one PC. The PC is the shop's server for Rampart: pick one that is looked after.
- A Windows administrator at the shop, for `Setup.exe` only.
- `Setup.exe` from the place the shop's Rampart builder gave it. **It is unsigned**: Windows SmartScreen warns, and a swapped file would look the same. Setup comes with its SHA-256 in a `.sha256` file. Compare the two values, and get the expected value another way (a phone call, or a message from the builder), never from the same place as the file.
- A USB drive, or a folder on another computer that the PC can write to without a password, for backups. Rampart refuses a place on the same disk as its data.
- A printer, for the Recovery Sheet.

## Set the shop up

1. **Run `Setup.exe`** as the administrator. It installs the three services and makes the data folder (`C:\ProgramData\Rampart` unless the shop chose another place). It makes a local HTTPS certificate on this PC; nothing leaves the PC.
2. **Open Rampart** in a browser on that PC, at the PC's own name over https (the https port is 443 unless Setup found it busy and chose another). Make the first admin account, then set up two-step sign-in with an authenticator app, and write down the recovery codes.
3. **Walk through the first-run wizard** with the shop's admin. It asks four plain questions: who helps with the shop's computers (that is you; see Get help below), where backups should go, the Recovery Sheet, and which other computers will use Rampart.
4. **Open Status.** It says "ALL OK" or shows the one next thing to do. Fix the things it names before you leave.
5. **Turn CUI files on only if the shop means to keep CUI in Rampart.** Read the next section first. The default is off.

## Get help: your name in Rampart

The wizard's first question puts your name, phone and email on **Get help**, a button on every screen, including the sign-in screen. A shop's staff see it when something is wrong. Rampart stores what the admin typed and shows it; it sends nothing to you. An admin can change it later (a name needs a phone or an email).

## Other computers

Each PC that opens Rampart must trust the certificate Rampart's own Caddy made. The wizard's last step gives each kind of computer its file and its steps. The file is carried by hand (a USB stick, a shared folder, an email), because Rampart has no plain-HTTP page to download it from. Anyone who can swap that file on the way can have a PC trust their certificate instead, so give it to the shop's people yourself, and compare the SHA-256 the page shows. Only the Windows steps have been run on a device; try the Mac, iPhone, iPad and Android steps on the shop's own devices.

## The Recovery Sheet, and your copy

Every day Rampart saves one encrypted backup to the place the shop chose. **The Recovery Sheet is a printed page of six words. With it, and a copy of a backup, anyone can restore the shop's data on a new PC.**

- The wizard shows the six words once and asks the shop to print **two copies**: one for the shop's safe, one for you, the trusted helper. It then asks for two of the words back, to prove the paper was read right.
- Keep your copy locked away, away from the shop and away from any backup drive. Do not photograph it, type it into a message, or keep it in a file. The sheet and a backup together open everything.
- **A backup holds Rampart's secret key and every stored file.** If CUI files are on, then whoever restores a backup can read them. A helper who holds the sheet and can reach a backup is a person with access to CUI. The shop decides whether that is acceptable, and says so in its System Security Plan (see [`esp-helper.md`](esp-helper.md)). If the shop does not want you to have that access, you do not hold a copy; the shop keeps both in its own safes.
- Once a year Rampart asks one word of the sheet, to prove the paper still exists. If the paper is lost, an admin makes a new sheet; the old one stays active until the new words are typed back.
- On the new PC after a disaster: install Rampart, choose the restore on the Setup page, type the six words, and point it at the backup. Until someone makes the first admin account, that restore page needs no sign-in, so make the first admin as soon as the restore ends.

## Every day, every week

- **Backups** run by themselves, daily. The status page turns red when one is late, and every signed-in person sees a warning with your name on it. The last 14 good backups are kept. A weekly test restores the newest into a scratch database and checks it.
- **Updates:** run the new `Setup.exe` on the same PC. Setup makes a backup first and puts the old version back if the new one doesn't answer. An admin can press "Check for updates" on the status page; that is the only time Rampart reaches the internet.
- **BitLocker:** the status page's "Disk is encrypted" tile usually says it couldn't check, because Windows won't tell a service account. Check it yourself with the shop at the screen (see the hardening guide).

## What to tell the shop plainly

- Rampart tracks readiness. It is not a certification, and it is not a promise that the shop passes.
- The default is **no CUI files**. A CUI evidence item records where the file lives. Turning CUI files on changes the shop's scope: see the hardening guide first, and tell the assessor.
- The Rampart PC, its backup drives and its sheets deserve the same care as the shop's CUI, whichever way the setting is.
