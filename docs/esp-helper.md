# The helper's service description and responsibility matrix

For a shop that has an outside IT helper, and for the assessor who asks who does what. It is text the shop can adapt for its System Security Plan and for the agreement it has with the helper. It is not a contract and not legal advice, and it does not decide whether a helper counts as an external service provider (ESP) under CMMC: that is for the shop and its assessor. The shop is responsible for its own compliance; Rampart is a tool, and a helper's guidance doesn't transfer that responsibility.

## The service

The helper gives the shop **guidance over a screen share that the shop controls**.

- The shop's own person sits at the keyboard and starts the share. The helper sees what the shop shows and tells the shop what to do. The shop does it. The shop ends the share when it chooses.
- The helper has no account on the shop's computers, no Windows administrator password, no Rampart account and no unattended remote-control tool. If one is needed, the shop decides, writes it down and reviews it.
- The helper is named in Rampart's **Get help** button (a name, a phone number and an email the shop's admin typed). Rampart shows it and sends nothing to the helper.
- The helper may hold a printed copy of the shop's **Recovery Sheet** (six words). With a backup, that opens the shop's data on a new PC, and with CUI files on, that data includes CUI files. If the helper holds a copy, the shop treats the helper as having access to CUI for its personnel and media controls, and lists that in its System Security Plan. If the shop doesn't want that, the helper holds no copy.
- What the helper does: help install Rampart, walk the shop through its first-run wizard and its status page, help the shop apply [`hardening-guide.md`](hardening-guide.md), help with updates and with a restore after a failure, and explain what the shop sees.
- What the helper doesn't do: sign in to Rampart as the shop, answer the shop's requirements for it, approve an assessment, or hold any key, password or CUI file.

## Responsibility matrix

One row per family of NIST SP 800-171 Rev 2, in Rampart's catalog order. The party is the one Rampart's SSP workspace uses: **Organization** (the shop does it), **ESP** (the helper does it), or **Shared** (the shop does it with the helper's guidance, or each does a part). The shop reviews every row, changes what isn't true for it and gives the result to its assessor.

| Family | Name                                 | Requirements | Party        | Who does what                                                                                                                                   |
| ------ | ------------------------------------ | ------------ | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| AC     | Access Control                       | 22           | Organization | The shop's admin makes, limits and removes Rampart accounts and Windows accounts. The helper explains the options and does none of it.          |
| AT     | Awareness and Training               | 3            | Organization | The shop trains its own people and keeps the records. Rampart can hold the evidence; the helper has no part unless the shop asks for a session. |
| AU     | Audit and Accountability             | 9            | Organization | Rampart writes the audit log of its own changes and the shop reviews it. The helper has no access to the log.                                   |
| CM     | Configuration Management             | 9            | Shared       | The shop makes each change on its PC. The helper guides the settings (Windows, network profile, Defender) and the shop records the baseline.    |
| IA     | Identification and Authentication    | 11           | Organization | The shop sets passwords and two-step sign-in for its own people. The helper never holds a password or a recovery code.                          |
| IR     | Incident Response                    | 3            | Shared       | The shop owns its incident plan and its reports. The helper is a contact on it and guides the first steps, such as a restore.                   |
| MA     | Maintenance                          | 6            | Shared       | The shop approves and watches maintenance. The helper guides updates, Repair and a restore, over the shared screen only.                        |
| MP     | Media Protection                     | 9            | Organization | The shop labels, locks away and sanitizes its backup drives and printed sheets. The helper's own copy of a sheet, if any, is listed here.       |
| PS     | Personnel Security                   | 2            | Organization | The shop screens and ends access for its people. If the helper holds a sheet copy, the shop screens the helper for that access.                 |
| PE     | Physical Protection                  | 6            | Organization | The shop protects the room, the PC and the safes. The helper does nothing here.                                                                 |
| RA     | Risk Assessment                      | 3            | Shared       | The shop owns its risk assessment. The helper guides the scans and the review of what they find.                                                |
| CA     | Security Assessment                  | 4            | Organization | The shop keeps its plan, its assessment and its action items in Rampart and answers its assessor. The helper does not assess for it.            |
| SC     | System and Communications Protection | 16           | Shared       | Rampart serves HTTPS and seals CUI files; the shop turns on BitLocker and keeps the network private. The helper guides the shop through both.   |
| SI     | System and Information Integrity     | 7            | Shared       | The shop keeps Windows, Defender and Rampart updated and scans files before adding them. The helper guides each step.                           |

## Questions for the shop and its assessor

- Does the shop count its helper as an ESP? If the helper has no access to CUI or to its security tools except under the shop's eye, the shop may judge not; if it holds a Recovery Sheet copy or a standing remote tool, the shop will probably judge it is.
- If so, what does the shop need from the helper (a written scope, or a record of who held a sheet copy)? This page's matrix is a starting point for that.
- Is a screen share the shop controls enough for the shop's maintenance and remote-access controls? Say how the shop starts it, watches it and ends it.

## What Rampart gives the helper, and doesn't

Rampart gives the helper a Get help entry and these documents. It gives the helper no access: no account, no remote connection, no data. It does not certify the shop or the helper.
