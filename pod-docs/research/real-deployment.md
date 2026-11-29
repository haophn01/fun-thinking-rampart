# Research: Deploying Rampart for real in a commercial cloud

_Generated: 2026-11-27 · Depth: standard (reads overran the ~10 budget: 20 pages read) · Researchers: 1 · Searches: 4 · Pages read: 20_

**Assumptions:** Rampart stays single-container, single-writer SQLite for launch; first customers are few, so a few seconds of downtime on deploy is acceptable. "Commercial cloud" means ordinary commercial regions, not GovCloud or Azure Government, because no CUI is stored. Prices are list prices seen on 2026-11-27 and change. Anything marked `(own idea)` or `(own judgment)` is mine, not from a source.

## What exists

### Hosts (ranked for a solo developer's first real deployment; the ranking is own judgment built on the cited facts)

| Rank | Name | Link | What it does | Alive? / posture | License | How close to the idea |
|---|---|---|---|---|---|---|
| 1 | Fly.io (one Machine + one volume + Litestream) | [volumes](https://docs.fly.io/volumes/overview), [pricing](https://docs.fly.io/about/pricing), [compliance](https://fly.io/compliance) | Smallest always-on Machine is $2.19/mo (256MB) or $3.69/mo (512MB). Volumes cost $0.15/GB/mo. Snapshots cost $0.08/GB/mo with 10GB free. Daily block snapshots are kept 5 days by default (1 to 60 configurable). A volume attaches to exactly one Machine, with no replication. Fly says snapshots should not be the only backup. SOC 2 Type 2 audited; report available on request. | Commercial, active | proprietary | Best fit. Cheapest and closest to the stack, plus the SOC 2 report is something customers will ask for. Needs Litestream because a volume lives on one server. |
| 2 | Render (web service + persistent disk) | [disks](https://render.com/docs/disks), [security](https://render.com/security) | A disk is reachable by one instance only, so you can't scale out. Redeploys shut the old instance down first, so there are a few seconds of downtime. Daily snapshot kept 7 days, in-region. Render warns that restoring a snapshot of a database may come back corrupted and to use logical backups. SOC 2 Type 2, ISO 27001, HIPAA, EU-US DPF listed. | Commercial, active | proprietary | Very close and the easiest of all (git deploy). Disk pricing: no evidence found. Regions: no evidence found on the pages read. |
| 3 | Plain VPS + Caddy (Hetzner or DigitalOcean Droplet) | [Hetzner](https://www.hetzner.com/cloud/), [Hetzner backups](https://docs.hetzner.com/cloud/servers/backups-snapshots/overview/), [DO droplets](https://www.digitalocean.com/pricing/droplets) | Hetzner from EUR 5.49/mo (EU: Falkenstein, Nuremberg, Helsinki; US: Hillsboro, Ashburn). Daily backups with 7 slots; snapshots are manual; backups exclude attached Volumes. DigitalOcean Droplets run $4 to $48/mo, backups cost 20% (weekly) or 30% (daily) of the Droplet price, snapshots $0.06/GB. DO has 13 locations including Frankfurt, Amsterdam, New York, San Francisco. | Active | proprietary | Cheapest and most control, but you own OS patching, TLS (Caddy), firewall and restore drills. SOC 2 posture of Hetzner and DO: no evidence found. Hetzner backup price: no evidence found. Caddy itself: not researched. |
| 4 | Railway (service + volume) | [volumes](https://docs.railway.com/reference/volumes) | One volume per service, volumes can't be used with replicas, and redeploy causes brief downtime even with a healthcheck. Manual and automated backups exist. Billed per GB per minute. | Active | proprietary | Close and easy. SOC 2 status: no evidence found (the security page returned 404). Backup cost: no evidence found. |
| 5 | Azure Container Apps (or App Service) + Azure Files | [storage mounts](https://learn.microsoft.com/en-us/azure/container-apps/storage-mounts), [SQLite on Azure Files](https://dev.to/argha_dev/sqlite-on-azure-files-smb-a-debugging-story-with-a-humbling-ending-1p93) | Persistent storage is Azure Files over SMB or NFS only (no Blob or NetApp mounts). One developer reports SQLite failing with "database is locked" on an SMB mount because SMB lacks POSIX byte-range locking; ephemeral storage works but loses data on restart. This is one blog post, not Microsoft's position. | Active, Microsoft | proprietary | Poor fit for SQLite unless you move to Postgres (see below). Strong fit later for Entra/Teams (same vendor). SOC 2 posture: no evidence found. |
| - | AWS Lightsail, ECS/Fargate with EFS | none fetched | no evidence found | - | - | Not researched. EFS is network storage, so the same locking worry as Azure Files applies (own judgment, unverified). |

### SQLite replication and backup tools

| Name | Link | What it does | Alive? | License | Closeness |
|---|---|---|---|---|---|
| Litestream | [litestream.io](https://litestream.io/), [tips](https://litestream.io/tips/), [guides](https://litestream.io/guides/) | Separate process that streams SQLite changes to object storage, no app code change. v0.5.x "actively maintained". Guides for S3, S3-compatible, Backblaze B2, DO Spaces, Azure Blob, GCS, SFTP, Tigris (Fly.io), plus Docker. Async replication, about 1 second by default, so a crash can lose the last writes. Synchronous replication is on the roadmap, not built. | Active | no evidence found (not on the pages read) | Direct fit for backups and restore of the Rampart DB. |
| LiteFS | [GitHub](https://github.com/superfly/litefs) | Replicated SQLite filesystem for multi-node reads. README: "actively maintained but currently in a beta state". | Beta | no evidence found | Not needed for a single instance. Fly's own LiteFS Cloud status: no evidence found. |

### Comparable CMMC/GRC tools
No evidence found on whether comparable CMMC tools run single-tenant or multi-tenant. The one fact found: GRC platforms and managed enclaves are different product types, and Vanta-style GRC tools do not protect CUI themselves ([Secureframe recap](https://secureframe.com/blog/getting-cmmc-right-in-microsoft-webinar-recap.md) says the enclave approach is a separate boundary). Vendor-comparison pages were search leads only and were not fetched.

## Gaps and angles
- Single-volume platforms have no built-in replication. Fly says each volume lives on one server, if the drive fails the data is lost, and recommends two volumes plus your own replication — [Fly volumes](https://docs.fly.io/volumes/overview)
- Platform snapshots are not enough for a database. Fly says daily snapshots may miss the latest data. Render warns restored database disks may be corrupt — [Fly](https://docs.fly.io/volumes/overview), [Render](https://render.com/docs/disks)
- Every host with a disk or volume gives up zero-downtime deploys and horizontal scale: Render and Railway say so outright — [Render](https://render.com/docs/disks), [Railway](https://docs.railway.com/reference/volumes)
- Litestream cannot protect against its own window: async replication loses roughly the last second on a crash — [Litestream tips](https://litestream.io/tips/)
- Network filesystems are a trap for SQLite. Azure Files over SMB lacks the locking SQLite needs, per one developer's account — [dev.to](https://dev.to/argha_dev/sqlite-on-azure-files-smb-a-debugging-story-with-a-humbling-ending-1p93)
- Teams SSO covers only OAuth 2.0 tokens (no SAML), anonymous users can't get a token, and one domain per app — [Teams SSO overview](https://learn.microsoft.com/en-us/microsoftteams/platform/tabs/how-to/authentication/tab-sso-overview)
- The Teams SSO token covers only limited user-level scopes (email, profile, offline_access, openid). Graph scopes such as User.Read need a server-side on-behalf-of flow — [Teams SSO overview](https://learn.microsoft.com/en-us/microsoftteams/platform/tabs/how-to/authentication/tab-sso-overview)
- A commercial Microsoft 365 tenant cannot hold CUI. That is fine for Rampart (no CUI), but the customer's own Teams use must not push CUI into Rampart — [Secureframe recap](https://secureframe.com/blog/getting-cmmc-right-in-microsoft-webinar-recap.md)

## Best practices
- Run exactly one writer and one Litestream replicator per bucket path. Replicating from more than one app makes restores impossible — [Litestream tips](https://litestream.io/tips/)
- Set `PRAGMA busy_timeout = 5000` per connection, and `synchronous = NORMAL` is safe in WAL mode — [Litestream tips](https://litestream.io/tips/)
- Restore drills: after a restore run `PRAGMA integrity_check;`. Shorten snapshot interval if writes are heavy (example given: interval 1h, retention 24h) — [Litestream tips](https://litestream.io/tips/)
- Layer backups: platform snapshots (Fly 1 to 60 day retention) plus Litestream to object storage in a different provider or region — [Fly volumes](https://docs.fly.io/volumes/overview), [Litestream guides](https://litestream.io/guides/) (combining them is own judgment)
- Teams tab: register the Entra app, set `requestedAccessTokenVersion` to 2, expose `api://<your-domain>/<AppID>` with the same domain as the tab, add a scope, and pre-authorize the Teams client IDs — [Teams register](https://learn.microsoft.com/en-us/microsoftteams/platform/tabs/how-to/authentication/tab-sso-register-aad)
- Teams tab: never keep the access token in client code, and make Graph calls server-side only — [Teams SSO overview](https://learn.microsoft.com/en-us/microsoftteams/platform/tabs/how-to/authentication/tab-sso-overview)
- Teams tab: pick multitenant registration for a SaaS used by many customer tenants. Tenant policy can block user consent, so plan for admin consent — [Teams register](https://learn.microsoft.com/en-us/microsoftteams/platform/tabs/how-to/authentication/tab-sso-register-aad), [Teams SSO overview](https://learn.microsoft.com/en-us/microsoftteams/platform/tabs/how-to/authentication/tab-sso-overview)
- Teams on iOS blocks third-party cookies, so tab auth must be token-based or first-party cookie. Rampart's `__Host-` cookie inside a Teams iframe is likely third-party (own judgment, needs a test) — [Teams SSO overview](https://learn.microsoft.com/en-us/microsoftteams/platform/tabs/how-to/authentication/tab-sso-overview)
- Claims need a reasonable basis before publishing, disclaimers must be clear and conspicuous, and fine print can't contradict the headline — [FTC small-business guide](https://www.ftc.gov/business-guidance/resources/advertising-faqs-guide-small-business)
- Avoid language that invites a contractor to over-rely: the CMMC affirmation is a government certification, false affirmations create False Claims Act exposure, and "reckless disregard" counts — [Holland & Knight](https://hklaw.com/en/insights/publications/2026/01/cmmc-affirmation-trap-fca-exposure)

Checklist items I did not research (no evidence found; treat as own checklist): secrets management, TLS via Caddy or platform, uptime monitoring, log shipping, Fastify `trustProxy` and rate-limit keying, non-root Docker image, image scanning, GitHub Actions deploy, privacy policy contents, Postgres migration path, single- vs multi-tenant economics.

## Ideas to consider
- Launch on Fly.io with one Machine, one volume, daily snapshots at 14+ days, and Litestream to a bucket at a different provider — grows from the single-volume gap and the layered-backup practice ([Fly volumes](https://docs.fly.io/volumes/overview), [Litestream guides](https://litestream.io/guides/))
- Keep a "Render" fallback manifest in the repo, since both hosts have the same one-instance shape and Render has the easier git deploy — grows from [Render disks](https://render.com/docs/disks) (own idea to keep it)
- Put the SOC 2 report request in the sales deck: only Fly and Render were confirmed to publish SOC 2 Type 2 status — grows from [Fly compliance](https://fly.io/compliance), [Render security](https://render.com/security)
- Single-tenant per customer as one Fly app per customer (own idea). It reuses today's code and isolates data, but multiplies deploys and backups. Revisit only after the first handful of customers.
- Abstract the DB behind an interface now so Postgres is a later swap if Azure Container Apps or multiple instances become required — grows from the Azure Files locking gap (own idea)
- Restore-drill script in CI that restores the latest Litestream replica and runs `integrity_check` weekly — grows from [Litestream tips](https://litestream.io/tips/) (own idea)
- Plain-language readiness wording on every export ("preparation aid, not an assessment"), and an in-app notice that CUI must not be uploaded as evidence — grows from [Holland & Knight](https://hklaw.com/en/insights/publications/2026/01/cmmc-affirmation-trap-fca-exposure) and [FTC](https://www.ftc.gov/business-guidance/resources/advertising-faqs-guide-small-business) (own idea)
- A Teams tab as a thin wrapper that exchanges the Teams token for a Rampart session, after the cookie question is tested — grows from the Teams SSO pages (own idea)

## Questions for the plan
- Which host launches first? — why it matters: Fly and Render both fit one-instance SQLite; the VPS is cheapest but you own patching and TLS; Azure fits SQLite badly — options: Fly.io / Render / VPS + Caddy
- Is a few seconds of downtime per deploy acceptable? — why it matters: Render and Railway state disks remove zero-downtime deploys — options: accept / move to Postgres later
- Where do Litestream backups live, and who can restore? — why it matters: async replication loses about 1 second, and replicating from two places breaks restores — options: same provider / different provider and region
- Region: US, EU or both? — why it matters: Hetzner offers both; Render's regions were not confirmed; DO lists Frankfurt/Amsterdam and US sites — options: US only / EU only / one instance per region
- Single-tenant per customer or multi-tenant? — why it matters: no comparable-tool evidence found; per-customer means more deploys but isolates data — options: instance per customer for the first N customers / build multi-tenancy first
- Will the Teams tab need Rampart cookies in an iframe? — why it matters: iOS blocks third-party cookies and Teams SSO is token-based — options: token-to-session exchange / first-party popup login
- Who reviews the marketing copy and terms? — why it matters: FTC substantiation and False Claims Act exposure for contractors who rely on your output — options: lawyer review before launch / launch with conservative copy and review later (not legal advice; no authoritative CMMC marketing rule was found)
- Does the product ever touch CUI? — why it matters: a commercial Microsoft 365 tenant can't hold CUI, and Rampart is positioned as no-CUI — options: block uploads with warnings / allow with a hardened tier later

## Suspect pages
- none

## Sources
- Fly.io volumes overview — https://docs.fly.io/volumes/overview — read 2026-11-27
- Fly.io pricing — https://docs.fly.io/about/pricing — read 2026-11-27
- Fly.io compliance — https://fly.io/compliance — read 2026-11-27
- Railway volumes — https://docs.railway.com/reference/volumes — read 2026-11-27
- Render disks — https://render.com/docs/disks — read 2026-11-27
- Render security — https://render.com/security — read 2026-11-27
- Litestream home — https://litestream.io/ — read 2026-11-27
- Litestream guides — https://litestream.io/guides/ — read 2026-11-27
- Litestream tips and caveats — https://litestream.io/tips/ — read 2026-11-27
- LiteFS GitHub — https://github.com/superfly/litefs — read 2026-11-27
- Hetzner Cloud — https://www.hetzner.com/cloud/ — read 2026-11-27
- Hetzner backups and snapshots — https://docs.hetzner.com/cloud/servers/backups-snapshots/overview/ — read 2026-11-27
- DigitalOcean Droplet pricing — https://www.digitalocean.com/pricing/droplets — read 2026-11-27
- Azure Container Apps storage mounts — https://learn.microsoft.com/en-us/azure/container-apps/storage-mounts — 2026-10-13
- SQLite on Azure Files (dev.to) — https://dev.to/argha_dev/sqlite-on-azure-files-smb-a-debugging-story-with-a-humbling-ending-1p93 — read 2026-11-27
- Teams SSO overview — https://learn.microsoft.com/en-us/microsoftteams/platform/tabs/how-to/authentication/tab-sso-overview — updated 2026-07-22
- Teams SSO Entra registration — https://learn.microsoft.com/en-us/microsoftteams/platform/tabs/how-to/authentication/tab-sso-register-aad — updated 2026-11-03
- FTC advertising FAQ for small business — https://www.ftc.gov/business-guidance/resources/advertising-faqs-guide-small-business — read 2026-11-27
- Holland & Knight, CMMC affirmation and FCA — https://hklaw.com/en/insights/publications/2026/01/cmmc-affirmation-trap-fca-exposure — 2026-01-23
- Secureframe, Getting CMMC right in Microsoft — https://secureframe.com/blog/getting-cmmc-right-in-microsoft-webinar-recap.md — read 2026-11-27
