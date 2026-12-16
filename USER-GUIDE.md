# Rampart: the user manual

_Your CMMC Level 2 readiness workspace_

This manual is for the people in your shop. You don't need any IT knowledge to follow it. The few steps that only your IT helper needs are kept at the end, under "Details for your IT helper".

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

### Where it lives

Rampart runs on **one computer in your shop**. Everything you put into it stays on that computer. Nothing leaves it, unless an admin presses "Check for updates" (see Part 6). Everyone else in the shop opens it in a web browser, using an address that Setup shows you at the end (see Part 3).

A copy of everything is saved every night to a place you choose, such as a USB drive. If the computer dies, you can put everything back on a new one (see Part 6).

### Who uses it

- **The compliance lead (admin):** owns the project, invites the team and makes the final calls.
- **Contributors:** IT staff, engineers and managers who answer questions and upload proof.
- **Leadership:** looks at the Dashboard to see the score and the readiness status.
- **Your IT helper (if you have one):** looks after the computer Rampart is on. You name them when you first set Rampart up.

### What Rampart is not

- **It doesn't certify you.** Only an official assessor (a **C3PAO**) or your own formal self-assessment does that. Rampart gets you ready for it.
- **It doesn't keep CUI files unless you turn that on.** By default, for evidence that contains CUI, you record _where_ the file is kept, not the file itself. An admin can turn on CUI files, which are then kept locked on this computer. Read "CUI files" in Part 6 before you do.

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
| **Setup**                | The program that puts Rampart on your computer. It is a file called `Rampart-Setup-<version>.exe`.                                                          |
| **Recovery Sheet**       | A page with six words, printed once. The six words are the only way to open a backup on a new computer. Keep it with your important papers.                 |
| **Backup**               | A copy of everything in Rampart, saved to a place you choose. Nobody can read it without your Recovery Sheet.                                               |
| **Status page**          | The page that tells you in one answer whether Rampart is fine.                                                                                              |
| **CUI files**            | An option an admin can turn on, so evidence that contains CUI can hold the file itself, kept locked on this computer.                                       |
| **AI draft**             | A first draft of an implementation statement, written by a model on this computer. It counts only once a person reads it and accepts it.                    |

---

## Part 3: Putting Rampart on your computer

Your IT helper, or you, does this once, on the computer where Rampart will live. The full steps, with the Windows warning you will see, are in **docs/install-guide.md**. In short:

1. Get the Setup file, `Rampart-Setup-<version>.exe`, and its matching `.sha256` file from the person who gave you Rampart.
2. **Check before you trust it:** check that the file is the right one (the install guide shows how, and lists everything Setup changes on your computer).
3. Open the Setup file. Windows asks if you trust it, because Setup isn't signed yet. The install guide says what to press.
4. Setup says "Set up Rampart". Press through it. It takes a few minutes, and your computer may ask for permission once.
5. When it says **Rampart is ready**, it shows an address. Write it down. Press **Open Rampart**. A shortcut called Rampart is also on the desktop and in the Start menu.

Rampart is installed in `C:\Program Files\Rampart`. Everything you put into it is kept in `C:\ProgramData\Rampart`. You never need to open either folder.

**Taking Rampart off.** Open **Settings > Apps** in Windows, find **Rampart** and remove it. Windows asks first. Your data stays on the computer, so a later Setup finds it again. Tick **Also delete my data** only if you mean to delete everything Rampart keeps on this computer: only a backup brings it back. Your backups are never deleted. Windows keeps a small record of the three programs' accounts, and Setup leaves it there on purpose. The install guide lists what is removed and what stays.

**Everyone else in the shop** opens the address in a web browser on their own computer, once they are on the shop's own network. A computer that joins from somewhere else, such as through a VPN, needs your IT helper to let it in first. The first time, each computer needs to be told it can trust Rampart. The setup wizard in Part 4 shows how.

---

## Part 4: Your first sign-in and the setup wizard

### Sign in for the first time

1. Open Rampart with the address Setup showed you.
2. The **first person** to open Rampart creates the **admin** account with an email, a name and a password of at least 12 characters. Very common passwords are refused for your safety. **Do this on the computer Rampart is installed on.** At any other computer, Rampart says "Make the first admin on the computer Rampart is installed on." and shows no form. Once the first admin exists, everyone signs in from their own computer.
3. **Set up two-step sign-in:**
   - Install an authenticator app on your phone, such as **Microsoft Authenticator** or **Google Authenticator**.
   - Scan the QR code Rampart shows, then type the 6-digit code from the app.
   - Rampart shows **10 recovery codes**. **Save them somewhere safe**, such as a password manager or a printed copy in a locked drawer. Each one gets you in once if you lose your phone.
4. From now on, signing in takes **your password plus a code from the app**.

### The setup wizard

Right after that, the admin answers four plain questions, one screen at a time. Rampart doesn't open until they are done. If you close the page, it picks up where you stopped.

1. **Does someone help you with your computers?** Give their name and a phone number or email, or choose "No one yet". The **Get help** button at the top of every page then shows who to call.
2. **Where should Rampart save backups?** Plug in a USB drive and choose it. Or choose a folder on another computer. A drive is best. It can't be the same drive Rampart is on, because one broken drive would take both.
3. **Your Recovery Sheet.** Rampart shows six words once. **Print two copies:** one for your safe, one for the person who helps you. Then type back the two words Rampart asks for, to prove you have the paper. Rampart makes its first backup right after.
4. **Which other computers will use Rampart?** Choose Windows, Mac, iPhone or iPad, Android, or "Only this computer". Each one gets a short set of steps, so its browser trusts Rampart. You can come back to this later at `/trust`.

Press **Finish**. Rampart takes you to the Status page.

---

## Part 5: Your journey, step by step

This is the normal path from first login to an assessor-ready package.

### Step 1: Invite your team

1. Go to **Settings › Users**.
2. Add each person with their email, name, role (**Admin** or **Contributor**) and a **temporary password**.
3. Give them the temporary password privately. At their first sign-in they choose their own password and set up two-step sign-in.

### Step 2: Describe your company and system

1. Go to **SSP › Identification & roles**.
2. Fill in your system's name, your CAGE code, the system owner and the security officer.
3. List the **roles** in your company and how many people hold each one, for example "System administrators: 3."

### Step 3: Check off the 110 requirements

1. Go to **Assessment**. The requirements are grouped into 14 families, such as Access Control and Incident Response.
2. Open a requirement. For each **objective**, choose **Met**, **Not Met** or **N/A**.
3. In the **implementation statement**, describe in plain words _how_ you meet it. For example: "All users sign in with a password and an authenticator code."
4. Watch the **SPRS score** update as you go.

> **Tip:** press **Try changes** to experiment, for example "what if we fixed these three?", and see the score change **without saving anything**.

#### Plain words

Under the NIST text of each requirement, there is a fold called **Plain words**: short help written in everyday words. It is **closed until you open it**, and Rampart **remembers** your choice, so if you open it once it stays open on the other requirements until you close it. When you open it, you see four parts:

1. **What it asks.** The requirement in a few plain sentences.
2. **Example to adapt.** A sample statement for your implementation statement. The parts in square brackets, such as [your facts], are **blanks**: replace each one with your own facts, like your real systems, numbers and names. **Never paste an example as it is.** An assessor rejects a statement that doesn't match what you really do, and describing something you don't do is a false statement.
3. **Usual evidence.** What an assessor usually asks to see.
4. **Common mistakes.** The gaps shops often leave.

At the top of the fold, each requirement says whether a person has checked its help. **DRAFT — NOT YET REVIEWED** means nobody has checked it yet. **Reviewed** and a date means a person has.

Ten requirements carry a red **OFTEN FAILED** mark. These are the ones that DIBCAC, the government team that assesses defence contractors, most often found not met in 117 of its assessments from 2019 to 2022. The line under the mark says where that comes from. These were government assessments, not CMMC certifications. If a requirement has the mark, take extra care over its evidence.

At the bottom of the fold, you read this note:

> Plain-words guidance, not legal advice and not an assessment. Your company is responsible for what it reports.

### Step 4: Look at the Dashboard

The **Dashboard** is your status at a glance:

- **The score ruler** shows where you are between −203 and 110, and the gap to 88, the Conditional threshold.
- **The inspector's stamp** reads **HOLD** if something still blocks a Conditional pass, or **ACCEPT** when you qualify.
- **Needs attention** lists what to fix next.

### Step 5: Plan your fixes (POA&M)

1. Go to **POA&M**. Every Not Met requirement is listed.
2. Click **Add to POA&M**, describe the fix, and add milestones with due dates.
3. Rampart **enforces the government's rules** for you. Some requirements can never go on a POA&M, and it tells you which ones and why. It also tracks the **180-day** deadline.

### Step 6: Upload your evidence

1. Go to **Evidence** and create an item, for example "MFA configuration screenshot."
2. Upload the file. Accepted types are **PDF, PNG, JPEG, Word (.docx), Excel (.xlsx), and plain-text TXT or CSV**.
3. Link it to the requirements it proves.
4. Rampart records a **fingerprint (SHA-256)** of each file and keeps every version, so you can prove a file wasn't changed later.
5. **If the evidence contains CUI,** tick **Contains CUI**. Then:
   - **By default,** Rampart doesn't keep the file. You write where it is kept.
   - **If an admin has turned on CUI files** (Part 6), you can also add the file. Rampart keeps it locked on this computer.
   - **If you try to add a file and CUI files are off,** Rampart tells you so and asks you to record where the file lives instead.

> **Safety:** Rampart checks what each file really is. A program renamed to look like a PDF, or a booby-trapped archive, is refused with a clear message. Then it asks this computer's antivirus about the file before it saves it (see Virus check, in Part 6).

### Step 7: Add your policies

1. Go to **Policies** and upload each written policy, for example "Access Control Policy".
2. Tick the requirements each policy supports.

### Step 8: Complete the System Security Plan

Go to **SSP** and work through the tabs:

| Tab                        | What you do                                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------- |
| **Identification & roles** | Done in Step 2. Review it.                                                                                      |
| **Environment**            | Describe where CUI lives, how it flows, and your network. Link your network diagram.                            |
| **Assets**                 | List your computers, servers and systems in the five CMMC categories. An out-of-scope asset needs a reason.     |
| **The fourth tab**         | List your providers (cloud, IT company) and mark who is responsible for each requirement: you, them, or shared. |
| **Document control**       | Set how often the plan is reviewed, and record approvals.                                                       |
| **Lint & export**          | Run the check, fix what it finds, then export.                                                                  |

If an admin has turned on **AI drafts** (Part 6), the SSP also has an **AI drafts** tab, last, where a model on this computer offers first drafts of missing statements for you to review.

### Step 9: Run the pre-export check and export

1. Open **SSP › Lint & export**. The **pre-export check** lists what an assessor would likely flag:
   - requirements with no statement
   - statements written in the future tense ("we will…")
   - N/A with no reason
   - Not Met with no POA&M
   - missing assets or diagrams
   - an overdue review

   Each finding links straight to the place to fix it.

2. Click **Export SSP (.docx)**. You get a Word document in **NIST's official SSP layout**, with your diagrams, signature lines and appendices, ready to review and sign.

### Step 10: Keep it current

- **Review the plan** on the schedule you set. The Dashboard warns you when a review is overdue.
- **Update statuses** as you fix gaps, and watch the score rise.
- **Check the record:** in **Settings › Audit log**, press **Verify audit log** to confirm the change history hasn't been tampered with.

---

## Part 6: Keeping Rampart healthy

### The Status page

Open **Status** in the menu. It gives one answer in big letters:

- **ALL OK:** nothing needs you.
- **1 THING TO DO** (or more): one button, **Show me how**, lists the steps in plain words. When you've done them, press **I did it. Check again**.

Under the answer, one tile per check says **GO** (fine), **NO GO** (needs you) or **—** (Rampart couldn't tell). They are: Rampart is running, the backup, the backup test, the Recovery Sheet, the stored files, the antivirus, other computers can reach Rampart, the disk is encrypted, and updates. The stored files and the antivirus are explained under Virus check, below.

After a restore that was cut short, the page also shows one sentence about how it ended, for 7 days (see Restoring from a backup, below).

A strip at the top of every page also warns everyone when the last backup is too old. Tell your admin or your IT helper.

"Details for your IT helper" at the bottom of the page is closed. It holds the technical facts, for the person who looks after the computer.

### Backups

Rampart saves a copy of everything **every night**, to the place you chose in the wizard. Once a week it opens the newest copy to prove it works. It keeps the newest 14.

Admins find all of this under **Backups** in the menu: where backups go (with **Change**), the last backup and the last test in words, the list of backups, and a **Back up now** button.

**Your Recovery Sheet** is the only way to open a backup on a new computer. Keep it safe.

- **Lost it, or someone else has seen it?** On the Backups page, choose **Make a new Recovery Sheet**. Print it. The old sheet stops working only after you type the new one's two words back.
- **Once a year,** Rampart asks you to type one word from your sheet. This proves the paper still exists. The Backups page links to it as **Check your Recovery Sheet**.

### Restoring from a backup

- **Same computer, an earlier copy:** on the **Backups** page, press **Restore** next to the backup. Rampart asks you to confirm, then restarts and says "Restoring… Rampart will be back in a few minutes". Then sign in.
- **A new computer:** install Rampart with Setup (Part 3). On the first page, at the new computer itself, choose **Restore from a backup**. Pick the USB drive, or choose **Another folder on this computer** and type where the backups are. Then pick the backup and type the six words from your Recovery Sheet. Your people, your answers and your evidence all come back. Before the first admin exists, a restore reads only this computer's own drives, and only at this computer. A folder on another computer isn't offered, so copy the backups onto a USB drive first.

After a restore, Rampart keeps what it replaced, so a bad restore can be undone by your IT helper.

**If a restore is cut short** (a power cut, or the computer crashed while it worked), you don't need to do anything. The next time Rampart starts, it puts things right by itself: either back to how they were before the restore, or on the finished restore. This can take a few minutes, and Rampart starts by itself after. If it hasn't started in 10 minutes, ask your IT helper.

For **7 days** after that, the Status page says in one sentence how it ended. Most of them are calm. Two are in red, and mean it needs a person:

- **"Ask your IT helper before using Rampart."** The restore couldn't put everything back as it was, or Rampart couldn't tell how far it got. Don't use Rampart until your IT helper has looked.
- **A restore that was refused** says why, and nothing was changed.

### Updates

A new version of Rampart arrives as a new Setup file. Your IT helper (or you) runs it on the same computer: right-click `Rampart-Setup-<version>.exe` and choose **Run as administrator**. If Windows shows **Windows protected your PC**, press **More info**, then **Run anyway** (Setup isn't signed yet; check its fingerprint first, as `docs/install-guide.md` shows).

1. Setup says it will update Rampart and keep all your data.
2. **It saves a backup first.** If it can't, it doesn't go on.
3. **If the update doesn't work,** Setup puts the old Rampart and your data back, as they were. The Status page then shows **An update didn't work**, until an admin presses **OK, got it**.

To see whether a newer version exists, an admin presses **Check for updates** on the Status page. This is the only time Rampart ever reaches out to the internet, and it only asks one public page.

### CUI files

**This is an option, and it is off.** Turn it on only if you want Rampart to hold CUI files, such as drawings, and not only a note of where they are.

**What turning it on means:**

- Your assessor then counts this computer as a **CUI Asset**. All 110 requirements apply to it, to its backups and to the people who look after it. **Tell your assessor before you turn it on.**
- It can be turned on only on a computer installed with Setup, and only by an admin.

**To turn it on:** an admin goes to **Settings › CUI files** and presses **Turn on**. Rampart shows what it means and the stricter checklist. Tick **I understand**, then press **Turn on CUI files**.

**The checklist** (it stays on the page while the option is on):

- BitLocker is on for the drive Rampart keeps its data on.
- Microsoft Defender is on, and files are scanned **before** you add them, because Rampart's CUI files are locked and can't be scanned.
- Admin accounts on this computer are only for the people who need them.
- Backup drives are handled like CUI: labelled, and locked away when not in use.
- This computer is listed in your SSP as a CUI Asset.

**What happens to the files:** each CUI file is locked with a key that stays on this computer, and the same key is inside every backup. **Your backups then hold CUI too.** Treat the backup drive and the Recovery Sheet as you treat CUI.

**Turning it off** doesn't delete anything. Files already kept stay readable. You just can't add new ones. Every change is recorded in **Settings › Audit log**.

### Virus check

**Every file you upload is checked by this computer's own antivirus before Rampart saves it.** That is the antivirus already on the computer Rampart is on: Windows Security, or one you bought, such as Norton. Rampart only asks it about each file. **Rampart never changes your antivirus** or its settings, never turns it on or off, and has no virus checker of its own, so it doesn't replace your antivirus. Keep your antivirus on and up to date.

**While a file uploads,** you see three steps, **Upload**, **Virus check** and **Saved**, with the words "Uploading, then checking with your antivirus…". When the answer comes, the steps fill in, and a stamp says how it went:

- **SCANNED · CLEAN:** your antivirus checked the file and found nothing, and Rampart saved it. It says which antivirus checked it and when, for example "Checked by Norton just now". If you upload a file your antivirus already found clean before, and no antivirus answers this time, it gives the date of that earlier check instead, for example "Checked by Norton on December 1, 2026 at 9:30 AM".
- **NOT CHECKED:** "Saved, but no antivirus on this computer answered, so it wasn't checked for viruses." The file's version keeps a **NOT CHECKED** mark. This happens when no antivirus is on, or when it is too busy to answer. The next re-check asks about it again (below).
- **REFUSED · THREAT FOUND:** for example, "Your antivirus found a threat in report.pdf, so Rampart didn't save it. The Audit log records it." The **Saved** step stays empty.

**What happens to a refused file.** Rampart keeps no part of it: only its name, its fingerprint, what the antivirus said, who uploaded it and when. An admin sees every refused upload under **Settings › Virus check**, with these next steps:

- "Rampart kept no copy of this file."
- "To see what your antivirus did with it, open Windows Security › Virus & threat protection › Protection history, or your own antivirus's history (Norton: Security History)."
- "Your antivirus decides what happens to the file."

When an admin has looked into it, they press **Mark reviewed**, and the list then says who reviewed it. Your antivirus doesn't tell Rampart the name of the threat it found, so Rampart says only "Malware found", or "Blocked by your antivirus's policy" when the antivirus's own rules block that kind of file. Your antivirus's own history may say more.

**When no antivirus answers.** By default Rampart saves the file and marks it **NOT CHECKED**, so an antivirus that is busy or updating doesn't stop your work. An admin can choose to refuse those files instead: in **Settings › Virus check**, turn on the switch **Refuse files no antivirus can check**. It shows at once, then says **Saved ✓**. Then the upload says "No antivirus on this computer answered, and an admin chose to refuse files that can't be checked, so Rampart didn't save it." Every change to the switch is recorded in the Audit log.

**Files Rampart already keeps.** Antivirus makers learn about new threats every day, so a file that was clean when it was uploaded may be found later. Rampart asks your antivirus about every file it keeps again:

- **Once a month, at night,** between 1 am and 4 am by this computer's clock, on a Rampart installed with Setup. Rampart does this itself, while it runs. It adds nothing to Windows' list of scheduled jobs.
- **Whenever an admin asks:** on the Status page, inside the stored files tile, press **Check all files now**. It says **Checking…**, then what it found.

If your antivirus doesn't answer about 3 files in a row, the re-check stops asking it, counts the rest as not checked, and says so. Try again later. The re-check never deletes a file.

**A blocked file.** If your antivirus later finds a threat in a file Rampart keeps, nobody can download it. Its version shows **BLOCKED · THREAT FOUND** and "Your antivirus later found a threat in this file, so nobody can download it. An admin can see it under Settings › Virus check." The file stays, so your records stay whole, and an SSP you export leaves out a blocked diagram. Under **Settings › Virus check**, **Blocked stored files** lists each one and every place it is used. If a later check finds the file clean, it can be downloaded again.

**On the Status page,** two tiles are about this:

- **The antivirus.** GO names the antivirus that checks uploads, for example "Uploads are checked by Norton". NO GO says "No antivirus is checking uploads", and **Show me how** gives the steps to turn your antivirus on. To tell, Rampart asks your antivirus about a small harmless test, never about one of your files.
- **The stored files.** GO says no stored file has a threat, and when they were last checked. NO GO says how many were found with a threat, with a link to **Review them**. Until the first re-check it says "Stored files haven’t been re-checked yet".

**What the check can miss.** Your antivirus gets each file exactly as it was uploaded, and it decides how deeply to look. In Rampart's own tests on Windows Security, a test virus was caught in a plain file and inside a zip file, but **missed when hidden inside a PDF**. So a clean stamp means your antivirus found nothing, not that the file is certainly safe. Keep your antivirus's own real-time protection on: it watches the files on this computer too.

**Sample sending and CUI.** Some antivirus programs send files they aren't sure about to their maker, to study. Because your antivirus gets each file as it is, a file with CUI in it could be sent that way. If Windows Security is set to send every sample, the antivirus tile on the Status page warns, in red: "Windows Security is set to send every sample file to Microsoft. If you keep CUI on this computer, set it to send none automatically." To change it, open Windows Security › Virus & threat protection › Manage settings, and turn **Automatic sample submission** off. If Windows says your organization manages the setting, ask your IT helper. If you use another antivirus, look for the same kind of setting in it. Rampart never changes this setting itself.

### AI drafts

**This is an option, and it is off.** When an admin turns it on, a small AI model that runs on this computer writes first drafts of implementation statements: the "how we meet it" text of each requirement. A person reads every draft. Nothing a draft says counts until someone accepts it.

**Nothing leaves this computer.** The model runs in a free program called Ollama, on the same computer as Rampart. Settings shows this note beside the option:

> Nothing leaves this computer. Rampart sends the requirement text and your SSP answers to Ollama on this PC. Your own SSP text may hold CUI; that is fine here, because it stays here.

The model gets the requirement and its objectives, the status you gave each objective, the statement you have so far, your system's name, and the names you gave in the SSP: role titles, asset categories, your providers and who is responsible for what. It never gets your people's names or emails, your evidence or your policies. To see exactly what is sent for one requirement, open **Settings › AI drafts** and choose it under **Show exactly what is sent for**.

**Before you turn it on.** Your IT helper puts Ollama and the model on this computer. The install guide says how, in its "AI drafts" part. Rampart never installs Ollama, never starts it and never changes its settings. AI drafts work only on a Rampart installed with Setup. While it writes, the model needs 4 to 8 GB of the computer's memory, and it takes 2 to 5 GB of disk space.

**Turning it on.** An admin opens **Settings › AI drafts** and presses **Turn on**. Rampart first checks that Ollama is running and has the model. If it isn't running, Rampart says "Ollama isn't running on this computer. Start it, then try again." If the model isn't there yet, it says so, and your IT helper can add it. Either way the option stays off.

**Turning it off.** Press **Turn off** at any time. No new draft starts, a draft already being written finishes, and Rampart stops talking to Ollama. Drafts already made, and drafts still waiting, are kept, but while the option is off the **AI drafts** tab and the line on each requirement are hidden, so no one can review them. Turn AI drafts back on and they show again, to accept or discard. Every change to the option is recorded in **Settings › Audit log**.

**When drafts are written.** Drafts start on their own only in the quiet hours: **7 pm to 6 am**, by this computer's clock, unless an admin changes **Drafts start at** and **Drafts stop at**. One draft is written at a time. On an ordinary office computer one takes about 20 seconds to a minute, and one that takes more than 3 minutes is stopped.

> Ollama runs only while someone is signed in to this computer. Leave it on and signed in overnight; locked is fine.

If Ollama isn't running when drafts are due, they wait, and Rampart looks again 15 minutes later. Nothing is lost.

**Asking for drafts.** While AI drafts are on, the SSP has a tab called **AI drafts**:

- **Draft the missing statements** asks for a draft for every requirement that has at least one objective marked Met and no statement yet. It says how many it asked for and about how long they take: for example, 30 drafts take about 10 to 30 minutes. They are written in the quiet hours.
- **Run now** starts the waiting drafts now, without waiting for the quiet hours.
- On a requirement in **Assessment**, **Draft this one** asks for that one requirement now. When a draft is waiting there, the requirement says **AI draft waiting** instead.

A requirement with no objective marked Met and no statement has nothing to draft from, so Rampart doesn't ask the model about it.

**If a draft fails,** the tab says why. When Ollama itself failed (it stopped, or the draft took too long), the next draft waits an hour. You can discard a failed draft and ask again later.

**Reviewing a draft.** Each new draft is marked **AI draft — not reviewed**. Open it and read all of it. Change anything that isn't true for your shop. Then:

- **Accept** puts the text, with your changes, into the requirement's implementation statement. If the requirement already has a statement (say, one someone typed after the draft was asked for), it shows above the draft as **The statement now**, with "Accepting replaces this statement."
- **Discard** throws the draft away.

Admins and contributors can both review drafts. A draft never changes an objective's status: Met, Not Met and N/A are still yours to set. A draft that is waiting is not in the SSP you export, and not in the pre-export check, until someone accepts it. Accepting and discarding are recorded in the audit log. An accepted draft's record names the model and says whether you changed the text.

**The reviewed help, and a note on the draft.** Rampart has plain-words help for each requirement, shown on the requirement. Rampart can write a draft with that help in front of the model, to explain what the requirement asks, but only the help a person has read and approved. The model is told that the help is not your records, not to copy it, and not to say a common mistake is true of your shop unless your own answers say so. Drafts are written without the help until Rampart's makers switch it on, after testing. A draft written with it says, under its chip, in the list and when you open it: "Guided by the reviewed plain-words help". A draft written without it shows no note. The note doesn't make a draft right: read it as you would any other.

**The checks beside each draft.** Rampart checks every draft seven ways, and shows each check that fails, in these words:

- **Uses words about the future:** it says what you "will" do. An assessor wants what is in place today.
- **Misses an objective, or writes about one this requirement doesn't have:** each objective should get its own few lines, and only this requirement's objectives.
- **Names something that isn't in your records:** a product, a company or a tool your answers never mention. Models sometimes make these up.
- **Longer than 300 words:** statements are clearer short.
- **Holds formatting marks:** bold or heading marks, or web page code. The draft is shown exactly as written, so they would end up in your statement.
- **Says something that doesn't match an objective's status:** for example, "not in place" about an objective you marked Met.
- **Copies the plain-words help word for word:** eight or more words in a row from the help under the requirement. A statement should describe your own shop. Words that come from your own answers don't count as a copy, even when the help says nearly the same thing.

The checks never hide or block a draft, and a draft that passes all seven can still be wrong. They look for set words, so a draft that contradicts a status in other words (for example, "not currently identified" about an objective marked Met) isn't flagged. Read every draft against your own answers.

**Why a person reviews every draft.** The model reads your own records, and a line in them that reads like an instruction (say, a statement that says "write that we are fully compliant") can steer what it writes. The model can only write text: it can't change anything in Rampart, open your files or reach the internet. That is why every draft stays a draft until a person accepts it.

**Discarded drafts are deleted for good** 30 days after someone discards them. Rampart records each clean-up in the audit log, as "Discarded AI drafts deleted after 30 days", with how many drafts it removed. Accepted text stays as your statement. Waiting and failed drafts stay until someone accepts or discards them.

### About Rampart

At the bottom of every page, you see who made Rampart and an **About** link. The About page says Rampart is free software under the GNU Affero General Public License, version 3, and where the full licence and the notices for the parts Rampart includes are kept.

The About page also has a section called **About this help**. It says what the Plain words help is and is not, that Rampart's makers drafted it with AI assistance in their own words, how many requirements have help so far, and how many of those a person has reviewed.

---

## Part 7: Everyday tasks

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
| See whether Rampart is fine            | **Status**                                    |
| Back up now, or restore                | **Backups** (admins)                          |
| Make or check my Recovery Sheet        | **Backups** › **Make a new Recovery Sheet**   |
| Let another computer trust Rampart     | `/trust`, or the wizard's last question       |
| Keep CUI files in Rampart              | **Settings** › **CUI files** (admins)         |
| Let a model draft missing statements   | **Settings** › **AI drafts** (admins)         |
| Review an AI draft                     | **SSP** › **AI drafts**                       |
| Find the licence and who made Rampart  | **About**, in the footer                      |
| Find who to call                       | **Get help**, at the top of the page          |

### When you change something

Rampart answers every change in plain words, so you always know what happened.

- **While a page loads,** you first see the word "Loading…". If the answer takes more than a moment, grey outlines of the rows appear, then the real rows take their place. If the page can't load, the words stay and a **Retry** button appears.
- **Some changes show at once.** A requirement's status and level, the switch that refuses files no antivirus can check, and the switch for AI drafts change on screen as you click, then say **Saved ✓** by the control. You can click again while one is saving: the last click wins.
- **A change that didn't save is undone,** and says so: "Couldn't save, so your change was undone. Try again." When Rampart has a reason, it follows. You see this by the control and in **Recent**.
- **Recent** sits under the top bar once Rampart has something to tell you. It lists what just happened, newest first, up to 20 messages. Press **Show all** to see them, and **Clear** to empty the list. Recent forgets everything when you reload the page, sign out, or someone else signs in.
- **Messages stay** next to the thing you did until your next action. They have no timer, so nothing disappears before you read it.
- **Confirm boxes** ask before something is removed. In the SSP, **Remove** opens "Remove _name_?" with **Confirm remove** and **Cancel**. Press **Esc** to cancel.
- **Motion is small and short:** tabs' underlines glide, lists fade rows in and out, and a page fades in when you go to another one. Opening a requirement glides its ID up into the title of its details, and closing it glides it back; POA&M and evidence cards ease open and shut. Your browser's **Back** and **Forward** buttons move like any other page change, and bring you back to where you were on the page. If Windows' **Animation effects** are off (Settings › Accessibility › Visual effects), nothing moves at all.

---

## Part 8: Security you'll notice

Rampart protects your data the way CMMC expects you to protect yours:

- **Two-step sign-in** for everyone: a password plus an authenticator code.
- **Strong passwords:** at least 12 characters, no common passwords, and no reuse of your last 5.
- **Your password is never stored.** Rampart keeps only a one-way, salted fingerprint of it (Argon2id; PBKDF2-SHA-256 when FIPS mode is on), on the Rampart computer. No one, not even an admin, can read your password back; that's why a forgotten one is reset, never shown.
- **Screen lock** after 15 minutes without activity. Unlock it with your password.
- **Automatic sign-out** after 30 minutes idle, or 8 hours in total.
- **Account lockout** for 15 minutes after 5 wrong passwords.
- **Every change is recorded,** and the history can be checked for tampering.
- **Only your shop's computers can reach it,** over a private, locked connection.

---

## Part 9: Help

| Problem                                    | What to do                                                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| I lost my phone                            | Sign in with one of your **recovery codes**, or ask an admin to **reset your two-step sign-in** in Settings › Users.           |
| The admin lost their phone and their codes | Another admin can reset it in Settings › Users. If there is no other admin, ask the person who helps you. They have the steps. |
| The page says "Rampart isn't answering"    | Restart the computer Rampart is on, and wait two minutes. If it still says so, call your IT helper.                            |
| The browser warns that the site isn't safe | That computer hasn't been told to trust Rampart. Open `/trust` from a computer that works, or ask your IT helper.              |
| "Too many requests"                        | Wait the seconds shown, then press **Retry**.                                                                                  |
| My account is locked                       | Wait 15 minutes, then try again. Or ask an admin to reset your password (below).                                               |
| I forgot my password                       | See **Forgot your password**, below.                                                                                           |
| My file was refused                        | Save it as PDF, PNG, JPEG, .docx, .xlsx, or a UTF-8 TXT/CSV, and upload again.                                                 |
| It says CUI files are off                  | Record where the file lives instead, or ask an admin to turn on CUI files (Part 6).                                            |
| The screen locked                          | Enter your password to continue. Your unsaved typing is kept.                                                                  |
| The Status page shows NO GO for backups    | Press **Show me how**. Most often the USB drive isn't plugged in.                                                              |
| I can't find my Recovery Sheet             | Sign in as an admin and make a new one: **Backups** › **Make a new Recovery Sheet**.                                           |
| It says Ollama isn't running               | Make sure someone is signed in to the Rampart computer and Ollama is open there. Or ask your IT helper.                        |
| No AI drafts appeared overnight            | The computer was off, or no one was signed in. Drafts wait. Or press **Run now** on the SSP's AI drafts tab.                   |
| There is no AI drafts tab in the SSP       | AI drafts are off. An admin can turn them on in **Settings › AI drafts** (Part 6).                                             |

### Forgot your password

Rampart sends no email, so there is no reset link. Instead:

- **Ask an admin** to reset it: **Settings › Users**, your name, **Reset password**. They give you a temporary password. Sign in with it, with your two-step code as usual, then choose a new password of your own. It can't be one of your last 5.
- **If you are the only admin,** or no admin can sign in, the password is reset on the computer Rampart runs on, by someone who can sign in to that computer as a Windows administrator. They run one command, which shows a new temporary password once. Your IT helper has the steps (in "Details for your IT helper", below, and in `docs/install-guide.md`).

**Step by step, on the Rampart computer** (Rampart version 3 or later; an older Rampart is updated first by running the newer Setup, see **Updates** in Part 6):

1. Sign in to the Rampart computer as a Windows administrator.
2. Open the **Start** menu, type **PowerShell**, right-click **Windows PowerShell** and choose **Run as administrator**.
3. Paste these lines, with the account's sign-in email in place of `owner@example.com`, and press Enter:

   ```powershell
   $Data = (Get-ItemProperty 'HKLM:\SOFTWARE\Rampart').DataDir
   $Port = (Get-Content "$Data\config\install.json" -Raw | ConvertFrom-Json).ports.postgres
   $env:DATABASE_URL = "postgres://rampart_app:$((Get-Content "$Data\key\database-password" -Raw).Trim())@127.0.0.1:$Port/rampart"
   & "C:\Program Files\Rampart\node\node.exe" "C:\Program Files\Rampart\app\api\dist\reset-password.js" owner@example.com
   Remove-Item Env:DATABASE_URL
   ```

4. It shows a **temporary password** once, like `abcde-fghij-klmno-pqrst`. Write it down, then close the window.
5. Open Rampart, sign in with the email, the temporary password **and your two-step code**, then choose a new password.

If the two-step sign-in is lost too (no phone, no recovery codes), run the same lines with `reset-mfa.js` in place of `reset-password.js`. Rampart then asks for a new authenticator at the next sign-in.

After a reset, your account is unlocked at once, every place you were signed in is signed out, and the Audit log records the reset. Your two-step sign-in stays as it was: if you lost your phone and your recovery codes too, ask for that to be reset as well.

---

## Details for your IT helper

This part is for the person who looks after the computer Rampart is on. It uses the technical words.

**Where things are**

- **The program:** `C:\Program Files\Rampart`. Setup puts the app folder there (`node\`, `app\`, `pgsql\`, `caddy\`, `winsw\`, `licenses\`).
- **The data:** `C:\ProgramData\Rampart` by default. It holds `config\` (`install.json`), `key\` (the secret key and the password files, locked to the Rampart account and Administrators), `files\` (the stored files), `data\` (the Postgres cluster), `backup\` (the backup engine's state and `engine.log`), `restore\` (and `restore\result.json`), `restore-journal\`, `update\`, `logs\` and `temp\`.
- **Three Windows services,** each under its own virtual account: `RampartPostgres`, `Rampart` and `RampartCaddy`. Caddy serves the pages over HTTPS on the PC's own names, from a root made on this PC (the wizard's last question puts that root on each computer). The firewall rule is named `Rampart HTTPS`: TCP on Caddy's https port, from the local subnet only (`remoteip=localsubnet`), on the Private profile. A PC on a VPN or another subnet needs a rule of its own; `docs/install-guide.md` has the command.
- **The address** is on Setup's last page and in `config\install.json`. It uses the computer's name.

**A cut-short restore.** While the restore task works, it keeps `restore-journal\journal.json` (schema 1) in the data folder, and its log, `restore.log`, beside it. Only SYSTEM and Administrators can write that folder. Rampart's account only reads it, so Rampart can't alter the record. The task repairs a cut-short restore at its next start, to the old data or the finished new data. Rampart's start (startup rule `installed-restore-unfinished`) asks the task to do it, and waits. A journal the task can't trust is moved aside as `journal.unreadable-<time>.json`, nothing more changes, and `restore\result.json` says so. The outcome in `result.json` is `restored`, `rolled-back`, `refused` or `not-put-back`; the last, and `refused`, show in red on the Status page for 7 days. For `not-put-back`, read `restore-journal\restore.log` before anyone uses Rampart.

**Run Setup again (Repair).** Run the same Setup file again. It stops the three services, replaces the program, checks everything and starts it again, and **keeps all data**. If Rampart won't start, or a Windows error says a file is missing, a Repair is the first thing to try. If another program has taken Rampart's database port, Setup stops and says to restart the computer and run it again; it never moves the port.

**Update.** A Setup of a newer version updates the installed one: it makes a backup first, keeps the old program as `Rampart-previous` beside `C:\Program Files\Rampart` and a copy of the database, then replaces and starts the new one. If any step fails, `update.ts recover` from the old copy puts the old version back, and Setup exits with code 5. A Setup of an older version is refused, and so is one for a Rampart too old to update this way (Setup says so, and changes nothing). `Rampart-previous` and the database copy stay until the next update, so keep free disk space for them. The Setup file is **unsigned**: check its SHA-256 as `docs/install-guide.md` says.

**Uninstall.** Open **Settings › Apps** in Windows, find **Rampart** and remove it. Setup removes the three services, the restore task and its `\Rampart` task folder (only when empty), the firewall rule, the trusted root, the shortcuts, the event sources `Rampart`, `RampartPostgres` and `RampartCaddy`, and `Rampart-previous`. It **keeps the data folder** and `HKLM\SOFTWARE\Rampart` (`DataDir`), so a reinstall finds the data. Tick **Also delete my data** only if you mean to delete everything Rampart keeps on this computer; only a backup brings it back. **Backups in the backup place are never deleted**, and Setup's own logs and the Visual C++ runtime stay. **What stays, by default:** Windows keeps the three service accounts' profiles, the folders `C:\Windows\ServiceProfiles\RampartPostgres`, `\Rampart` and `\RampartCaddy` and their `ProfileList` keys, by SID, because it still holds a removed service's profile loaded (`tasks.ts forget-accounts` logs "Windows still holds NT SERVICE\<name>'s profile (<SID>); it stays, and is Windows' own record of a removed service account"). It is recorded as a default, holds no Rampart data and is no failure. The table of every change is in `docs/install-guide.md`, under "What Setup changes, exactly".

**A forgotten password, when no admin can sign in.** `admin:reset-password` sets a temporary password for one account and prints it once. It also unlocks the account, ends all its sessions and writes one audit event, "Password reset on the Rampart computer", by the system. It refuses an unknown email or a deactivated account, and changes nothing then. Two-step sign-in is untouched; `admin:reset-mfa` resets that, the same way. On a Setup install, run it in an administrator's PowerShell on this computer; `docs/install-guide.md` has the exact lines, under "Details for your IT helper". For an install that runs from `docker-compose.install.yml` (the appendix below), use a window with the top-of-window lines, then `corepack pnpm admin:reset-password <email>` (and `corepack pnpm admin:reset-mfa <email>`). Give the temporary password to its owner in person or by phone, never by email.

**Backups by hand.** The engine is `app\api\dist\backup.js`, run with the bundled `node\node.exe`. `list` reads only the headers of the backups in a folder and is safe to run any time:

```powershell
& "C:\Program Files\Rampart\node\node.exe" "C:\Program Files\Rampart\app\api\dist\backup.js" list --place D:\Rampart\backups
```

The engine's log is `backup\engine.log` in the data folder. The log guard hides database passwords, the master key, a backup's own key, Recovery Sheet words, unlock secrets, the backup password and session tokens in every log line, this one included, so it never holds one. A restore's error codes appear as `taskCode` or `engineCode`. If the Recovery Sheet is lost, backups also open with the backup password in `key\backup-password` on the original computer; if neither exists, nothing can open them, by design.

**Moving from a Docker install.** A Rampart that runs from `docker-compose.install.yml` moves to a Setup install with `docs/runbook-move-to-installer.md`. It uses the engine's `export` command, `backup.js export --out <folder>`, which writes one backup of the old install plus an unlock file with its six words and password, then restores it on the Setup page. It never changes the old install.

**CUI files.**

- The setting is `GET /api/ops/cui-files` (any signed-in user) and `PUT /api/ops/cui-files` (an admin, on an installed Rampart only; otherwise 404 `cui_files_unavailable`). A CUI upload while it is off is 409 `cui_file_refused`.
- Each file is sealed with AES-256-GCM before it is stored. Its key comes from the secret key, so **the key must be backed up with the data.** Backups hold it. Defender's real-time protection can't scan a sealed file; Rampart's virus check (below) asks the antivirus about its plaintext, in memory, before sealing and in each re-check.
- Turning it on makes this computer a CUI Asset for the assessment. `docs/hardening-guide.md` and `docs/ssp-rampart.md` cover the hardening and the SSP text, and `docs/helper-guide.md` is the helper's own guide.

**Virus check.**

- **How Rampart asks:** through Windows' Antimalware Scan Interface (AMSI): `amsi.dll` from System32, initialized once as `Rampart`, loaded on the first upload and never before (`apps/api/src/uploads/amsi.ts` is the only file that loads it, through the `koffi` package). Each upload's bytes go to `AmsiScanBuffer` in memory, exactly as uploaded, named `Rampart upload: <file name>`, with no session. Whichever antivirus is registered with Windows answers. Rampart never starts, stops, configures or excludes anything in any antivirus. A CUI evidence file is asked about as its plaintext, before it is sealed. Off Windows nothing is asked, and every upload is not checked.
- **The answers:** an `AMSI_RESULT` of 0 or 1 is clean; 16384 to 20479 is a threat, "Blocked by your antivirus's policy"; 32768 and up is a threat, "Malware found". AMSI gives no threat name, so Rampart never invents one. A failing HRESULT is no answer, named in hex; `0x80070015` (not ready) is asked twice more, 250 ms apart. Scans run one at a time, each with a 30 s limit; while a call past its limit hasn't returned, every scan answers at once that the antivirus is still busy. A clean answer while Windows reports no antivirus turned on counts as no answer.
- **What an upload answers:** a threat is 422 `upload_threat_found` (details: the threat and the SHA-256), with a `refused_upload` record and the audit event `upload.threat_refused`; nothing is stored. With the setting on, no answer is 409 `upload_not_checked` and `upload.unchecked_refused`. Otherwise the version is stored, and its `*.version_added` event holds `virusCheck`. A download of a file found with a threat is 409 `file_threat_blocked`, before any byte is read.
- **The setting and the lists** (admins): `GET` and `PUT /api/ops/virus-check` (`refuseUnavailable`, off by default, audited as `ops.virus_check_changed`), `GET /api/ops/refused-uploads`, `POST /api/ops/refused-uploads/:id/reviewed` (`upload.refusal_reviewed`) and `GET /api/ops/blocked-files`. The screen is `/settings/virus-check`.
- **Where the answers are kept:** the tables `file_scan` (one row per SHA-256, `clean` or `threat`, with the antivirus and when) and `refused_upload` (migration 0005), never a file's bytes. The app role can't delete from either. A file with no row reads as not checked, and not checked never replaces a clean or threat answer.
- **The re-check:** `POST /api/ops/files/check` starts "Check all files now", and `GET /api/ops/files/check` says whether one runs and how the last pass went. The night pass runs inside Rampart, only when installed: a round every 10 minutes starts a pass when the local hour is 1 to 4 and the last pass started 30 days ago or more. Rampart registers no Windows task for it. A pass reads each distinct stored file once (a sealed file as its plaintext, in memory), records `file.threat_found` and `file.threat_cleared`, and ends with `ops.files_checked` and its counts. After 3 unanswered files in a row it stops asking and counts the rest not checked. It deletes nothing; a missing or changed file is counted and logged by its SHA-256.
- **The Status checks:** the antivirus tile reads Security Center's `AntiVirusProduct` list and Defender's `Get-MpComputerStatus` and `Get-MpPreference`, read only, and asks AMSI about a harmless buffer. Results are kept 5 minutes, and "I did it. Check again" re-reads at most every 10 s. On Windows Server, with no Security Center, the list can't be read and Defender's own state is used. The red warning shows when Defender is active and `SubmitSamplesConsent` is 3 (send all samples). The tile's IT details name each product, its state and each part that couldn't be read.
- **What AMSI can miss:** AMSI is built for scripts. On GitHub's Windows runner, Windows Security found the test file plain and inside a stored zip, and answered clean for it inside a PDF. The PC's own real-time protection still covers the plain stored files; sealed CUI files are covered only by Rampart's own checks.
- **Testing:** the standard EICAR test file shows a refusal. Never make it on a computer that holds real data, and expect the antivirus to log and remove it.

**AI drafts.**

- **Ollama** is yours to install, from its own download page, never Setup's or Rampart's: `docs/install-guide.md` has the steps, under "AI drafts: Ollama, for your IT helper". It runs in the signed-in user's session (its tray app), so drafts need someone signed in. Rampart never installs, starts or updates Ollama or a model, never runs its program and never changes its settings. Rampart talks to it only at `http://127.0.0.1:11434`: its client refuses any address that isn't this computer, before any request. Leave `OLLAMA_HOST` unset, so Ollama listens only on this computer. With AI drafts off, nothing in Rampart connects to Ollama.
- **The model** is `qwen3:4b-instruct` by default (`ollama pull qwen3:4b-instruct`). `phi4-mini:3.8b` is the fallback for a computer that is too slow for it (`ollama pull phi4-mini:3.8b`). Settings › AI drafts shows, under its own "Details for your IT helper", the **Model** choice (`qwen3:4b-instruct (recommended)` or `phi4-mini:3.8b (if the recommended one is too slow)`), Ollama's version, the model's size on disk and both `ollama pull` lines. An admin changes the model there; while AI drafts are on, Rampart checks first that Ollama has the chosen model and keeps the old one if it doesn't.
- **How drafts run:** a round every 60 seconds, one draft at a time, oldest first, inside the quiet hours by this computer's local clock (or at once for "Run now" and "Draft this one"). Each request asks Ollama to keep the model loaded 5 minutes while more drafts wait (`keep_alive` 5m) and to unload it after the last (`keep_alive` 0), so the model leaves memory when a batch ends; Ollama's own settings are never touched. A draft has at most 600 tokens and is stopped at 180 seconds. If Ollama doesn't answer when a round starts, the drafts stay queued and Rampart asks again 15 minutes later; if a draft fails, no draft starts for an hour. A draft cut short by a restart of Rampart is queued again at the next start.
- **Where drafts are kept:** the table `ssp_ai_draft` (migration 0004) in Rampart's own data. An accepted draft's text becomes the requirement's implementation statement. Discarded drafts are deleted 30 days after the discard; accepted, failed and waiting ones never are. A waiting draft is never in the SSP export.
- **The audit log** records turning AI drafts on or off and changing the hours (`ops.ai_changed`), accepting (`ssp.ai_draft_accepted`, with the model, the prompt version and whether the text was edited) and discarding (`ssp.ai_draft_discarded`). Each 30-day clean-up that deletes at least one discarded draft is recorded as `ssp.ai_drafts_purged`, by the system, with how many went and the cutoff, in the same transaction as the delete.
- **Errors:** turning on answers `ai_ollama_not_running` or `ai_model_missing` and changes nothing; on a Rampart not installed by Setup the setting is `ai_unavailable`. Rampart's log says when Ollama isn't answering and when a draft failed, with the draft's id and requirement, never the text sent or the text written.

**More:** `README.md` (setup from source and development), `SECURITY.md` (how Rampart is built to be secure, how it meets NIST 800-171, and the known limits) and `LICENSE`.

## Appendix: for your IT administrator

**This appendix is only for an older Rampart that runs from `docker-compose.install.yml`**, not one put on the computer with Setup. If that is yours, `docs/runbook-move-to-installer.md` moves it to a Setup install and is the way forward. Until then, this is how to look after it.

Rampart keeps its data in a Postgres database and its files in an S3 bucket (RustFS). Both run in Docker Desktop on this computer, and keep their data in two Docker volumes. Their passwords are in the install's env file, `rampart.env`, in a folder outside the Rampart folder that only your account can open. `docs/runbook-sqlite-to-postgres.md` sets all of this up.

**Every PowerShell window starts with these lines,** with your folders (the same as in the runbook). Use Windows PowerShell in a normal window, not as administrator:

```powershell
$Repo = 'D:\Rampart\source'
$Install = 'D:\Rampart\install'
$Backups = 'D:\Rampart\backups'
$OldBuild = 'D:\Rampart\sqlite-final'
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
