# Research: Self-hosted Rampart on Windows (angle: building)

_Generated: 2026-11-29 · Depth: standard · Researchers: 1 · Searches: 6 · Pages read: 5_

**Assumptions:** Rampart stays Node 24 + Fastify + Postgres. The installer bundles Node and Postgres. The target is Windows 10/11 and Windows Server. Only pages fetched this run are cited. Search-result snippets I did not fetch are not used as facts.

## What exists
| Name | Link | What it does | Alive? | License | How close to the idea |
|------|------|--------------|--------|---------|-----------------------|
| Node.js Single Executable Applications (SEA) | [docs](https://nodejs.org/api/single-executable-applications.html) | Injects a bundled script into a copy of node.exe. `node --build-sea sea-config.json`, Windows output must end `.exe` | Stability 1.1 (active development); `--build-sea` added in v25.5.0 | Node (not stated on page) | Partial. Needs a one-file bundle. Native addons need a temp-file workaround |
| WinSW | [repo](https://github.com/winsw/winsw) | Wraps any exe as a Windows service from an XML file (install, start, stop, restart, status, rolling logs) | Stable 2.x; 3.x is pre-release. Needs .NET Framework 4.6.1+ or native .NET 7 builds | MIT | Close for running Node and Postgres as services |
| PostgreSQL zip binaries (via EDB) | [postgresql.org](https://www.postgresql.org/download/windows/) | A zip of binaries with no installer, "intended for users who wish to include Postgres as part of another application installer" | Linked from the official page | Not stated on the page (PostgreSQL's own licence; check EDB's terms) | Close. It is the sanctioned way to bundle |
| Caddy internal CA | [docs](https://caddyserver.com/docs/automatic-https) | Makes its own root and intermediate CA, issues certs for IPs and local names, and tries to trust the root | Current docs | Not stated on the page | Partial. See the gaps |
| SignPath Foundation | [terms](https://signpath.org/terms) | Free code signing for qualifying OSS | Active | n/a (service) | Close for signing |

## Gaps and angles
- Caddy's auto-trust of its root "may fail in containers or when Caddy runs as an unprivileged service", so the installer must trust the root itself. `caddy trust` is the fallback, with the root under `pki/authorities/local`. — [Caddy docs](https://caddyserver.com/docs/automatic-https)
- Caddy's internal CA only covers IPs and names like `localhost`, `.local`, `.internal` and `.home.arpa`. Other PCs on the shop network still need the root installed by hand. — [Caddy docs](https://caddyserver.com/docs/automatic-https)
- SEA is "Active development". `require` and `import` load only built-ins unless you bundle to one file or use the VFS, and VFS is Early development. `.node` addons cannot load from the VFS. — [Node docs](https://nodejs.org/api/single-executable-applications.html)
- SignPath needs all of the following:
  - An OSI licence on every component, with no proprietary code.
  - An automated, verifiable build.
  - MFA for every team member.
  - A published "Code signing policy" page and a privacy policy.
  - A project already released in the form to be signed, with manual approval of each release.
  - A reputation check, and acceptance is at SignPath's discretion.

  A project with a single author may find the roles requirement (author, reviewer, approver) awkward. — [SignPath terms](https://signpath.org/terms)
- WinSW 3.x is still pre-release, and its runtime needs .NET Framework 4.6.1+ or native .NET 7 builds. Pin 2.x or test 3.x. — [WinSW](https://github.com/winsw/winsw)
- The page doesn't say whether the PostgreSQL zip ships psql and pg_dump. I did not verify this, and the backup feature depends on it. no evidence found.

## Best practices
- Bundle Postgres from the official zip, which exists for this purpose. — [postgresql.org](https://www.postgresql.org/download/windows/)
- Build the SEA with the same Node version as the injected blob, and set `useCodeCache` and `useSnapshot` to false for cross-platform builds. — [Node docs](https://nodejs.org/api/single-executable-applications.html)
- Sign `sea.exe` with `signtool sign /fd SHA256`. An unsigned exe still runs. — [Node docs](https://nodejs.org/api/single-executable-applications.html)
- Treat each of these as a signed, CI-built release: the SignPath build must be automated and each release approved manually. — [SignPath terms](https://signpath.org/terms)
- Run services under WinSW XML configs, using its install, uninstall and restart commands and rolling logs. Most commands need Administrator. — [WinSW](https://github.com/winsw/winsw)
- Install the local CA root into the machine trust store as an installer step, and keep the root key restricted. — [Caddy docs](https://caddyserver.com/docs/automatic-https)

## Ideas to consider
- Skip SEA and ship a bundled `node.exe` plus the built app folder. This avoids the SEA limits (native addons, VFS) and is simpler to update. — (own idea; grows from the SEA limitations above)
- Caddy as a reverse proxy in front of Fastify, run as a third WinSW service. It handles HTTPS and a local CA, and the wizard exports `root.crt` for other PCs. — grows from [Caddy docs](https://caddyserver.com/docs/automatic-https)
- Backups with `pg_dump` run from a scheduled task. A restore test then goes into a scratch database, and the result shows on the health page. — (own idea)
- Take a backup, then replace the app folder and Postgres service in the update. Keep the old folder for rollback. A major Postgres version upgrade would be dump and restore. — (own idea)
- Apply to SignPath early, since acceptance is discretionary and needs a prior release. Until then, document how to verify the build hash. — grows from [SignPath terms](https://signpath.org/terms)

## Questions for the plan
- Which installer tool: WiX, Inno Setup or NSIS? — why it matters: a search-result comparison from a vendor of a competing product (not fetched, unverified) says WiX (MSI) handles service control and rollback best and Inno Setup is easier to script. I found no official source in this run. — options: WiX v4/v5 / Inno Setup / NSIS. Recommend a short spike before deciding.
- SEA or a bundled node.exe plus a folder? — why it matters: SEA is still in active development and has limits on native addons. — options: SEA / folder / pkg-like tool (not researched)
- WinSW or an alternative (NSSM, node-windows, `pg_ctl register`)? — why it matters: WinSW is MIT and maintained, but 3.x is pre-release. — options: WinSW 2.x / WinSW 3.x / others (no evidence found this run)
- Which HTTPS model: a local CA (Caddy) or a real domain with DNS-01? — why it matters: the local CA needs the root installed on every client PC. The domain option was not researched. — options: Caddy internal CA / mkcert or step-ca (not researched) / real domain (not researched)
- Does the zip include `pg_dump` and `psql`, and under what licence terms is it redistributed? — why it matters: backup and restore depend on them. — options: verify the zip contents, or use the EDB installer silently.
- Is a signing path (SignPath or Azure Trusted Signing) in scope for v1? — why it matters: SmartScreen reputation and the SignPath conditions. SmartScreen and Azure Trusted Signing: no evidence found. — options: SignPath / Azure Trusted Signing / unsigned with hashes

## Suspect pages
- none

## Not found
- How Gitea, Jellyfin, Seq, Duplicati, Metabase and Vaultwarden package on Windows.
- pg_upgrade on Windows (only a search lead, not fetched).
- Backup tooling (pg_dump vs pg_basebackup).
- SmartScreen reputation and Azure Trusted Signing.
- The EDB binaries licence.
- mkcert and step-ca.

## Sources
- Node.js Single Executable Applications — https://nodejs.org/api/single-executable-applications.html — fetched 2026-11-29
- WinSW repository — https://github.com/winsw/winsw — fetched 2026-11-29
- SignPath Foundation terms — https://signpath.org/terms — fetched 2026-11-29
- Caddy Automatic HTTPS — https://caddyserver.com/docs/automatic-https — fetched 2026-11-29
- PostgreSQL Windows downloads — https://www.postgresql.org/download/windows/ — fetched 2026-11-29
