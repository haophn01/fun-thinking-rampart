# Idea: Publish the public repo and sign releases

Status: parked

## The idea
Create the fresh public repo from the cleaned snapshot that plan self-hosted-foundation audits, turn on private vulnerability reporting, publish the first release, and sign Setup.exe so Windows SmartScreen stops warning. SignPath Foundation signs qualifying open-source projects for free, but it needs an OSI licence on every component, an automated build, MFA for every member, a published code signing policy, a prior release, and manual approval of each release (research: self-hosted-foundation). Azure Trusted Signing is the other option, not yet researched.

## Why it's on hold
The human wants a strong, polished foundation before going public (2026-11-30), and SignPath needs a prior release.

## What would make it worth building
self-hosted-foundation is complete, its history audit is resolved, and the name has passed the trademark check.

## Added 2026-12-05 (plan beta-install set these aside)
- **The legal list, for the human and a lawyer, before anything goes public:** see `pod-docs/research/name-legal-ai.md`.
  - **The name check:** "Rampart" has live software uses (rampart.dev, Rampart AI, Rampart Communications), and the USPTO status is unverified.
  - **The domain:** rampart.com and rampart.dev are taken, rampart.app is $35,000, and rampart.io is for sale.
  - **DCO or CLA:** a DCO alone may limit relicensing later.
  - **The export check:** confirm in the current eCFR that standard crypto needs no BIS/NSA notice.
  - **An LLC,** with E&O or cyber insurance, and the website's terms and privacy policy.
- **The VC++ runtime switch:** install Microsoft's official redistributable package as a Setup prerequisite instead of bundling the DLLs, as Microsoft recommends. Redistribution is limited to licensed Visual Studio users.
