# Bundled components

The Windows package bundles four programs and is built with a fifth. Each is pinned in
[`components.json`](components.json) by version, URL, size and SHA-256, and
`node installer/fetch.ts [--only <name>]` downloads it into `installer/.cache/` and refuses it
unless every byte matches. **A component change updates `components.json` and this file in the
same commit**: `tests/repo/installer-components.test.ts › COMPONENTS.md matches components.json`
fails otherwise.

How a pin is made: take the version from the vendor's own release page, the SHA-256 from the
vendor's published sums where there are any, download the file, check that its SHA-256 and size
match, and read the licence and redistribution terms again. Licences are SPDX ids.

| Component | Version                   | Kind | Licence      | Used for                                      |
| --------- | ------------------------- | ---- | ------------ | --------------------------------------------- |
| node      | 24.22.3                   | zip  | `MIT`        | runs Rampart                                  |
| postgres  | 17.12 (EDB build 17.12-2) | zip  | `PostgreSQL` | Rampart's database                            |
| caddy     | 2.11.9                    | zip  | `Apache-2.0` | HTTPS for the shop's network                  |
| winsw     | 2.12.0                    | file | `MIT`        | runs each program as a Windows service        |
| innosetup | 6.7.4                     | file | `InnoSetup`  | builds `Setup.exe` (not bundled; its stub is) |

All terms below were checked 2026-11-29.

## node

- **Source:** <https://nodejs.org/dist/v24.22.3/node-v24.22.3-win-x64.zip>, the official Node.js
  Windows x64 zip. 24.22.3 is the current Node 24 ("Krypton") LTS, a security release of
  2026-11-10 (<https://nodejs.org/dist/index.json>).
- **Version:** 24.22.3
- **SHA-256:** `e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f`, taken from
  Node's published <https://nodejs.org/dist/v24.22.3/SHASUMS256.txt>; the download matched it.
- **Size:** 37,762,649 bytes.
- **Licence:** `MIT`. The zip's `LICENSE` holds Node's MIT licence followed by the licences of
  everything Node itself bundles (V8, OpenSSL, ICU, libuv, npm and the rest).
- **Redistribution:** MIT allows redistribution, commercial included, provided the copyright
  notice and permission notice go with every copy. So the package ships `node\LICENSE` beside
  `node.exe`, unchanged. Terms: <https://github.com/nodejs/node/blob/v24.22.3/LICENSE>, checked
  2026-11-29.

## postgres

- **Source:** <https://get.enterprisedb.com/postgresql/postgresql-17.12-2-windows-x64-binaries.zip>,
  EDB's "zip archive of the binaries, without the installer". postgresql.org's Windows download
  page links it and says "This download is intended for users who wish to include Postgres as part
  of another application installer" (<https://www.postgresql.org/download/windows/>). EDB's
  binaries page lists `17.12-2` as the current Windows x86-64 build of 17.12
  (<https://www.enterprisedb.com/download-postgresql-binaries>); it replaced the `17.12-1` build of
  2026-11-12 on 2026-11-19.
- **Version:** 17.12. Each tool reports `<tool> (PostgreSQL) 17.12`, and the programs are
  Authenticode signed by EnterpriseDB Corporation (valid on 2026-11-29).
- **SHA-256:** `520c8c6f19abb3b31fa83ec5e486e2f769eedd7593d94e60a7cda8a5bfb4df91`, taken from EDB's
  published <https://get.enterprisedb.com/postgresql/postgresql-17.12-2-windows-x64-binaries.zip.sha256>;
  the download matched it.
- **Size:** 386,262,342 bytes (about 1 GB unpacked, 22,221 entries; deflate and stored only, no
  ZIP64, no unsafe names).
- **Licence:** `PostgreSQL` for the server and its tools (`pgsql\server_license.txt` in the zip).
- **The tools Rampart runs**, all in `pgsql\bin\` and each reporting 17.12: `postgres.exe`,
  `initdb.exe`, `pg_ctl.exe`, `pg_dump.exe`, `pg_restore.exe` and `psql.exe`. None is missing, so
  the plan's fallback (the EDB installer run silently) isn't needed.
- **What else the zip holds:** `pgsql\bin\` (68 files: the other client tools, `stackbuilder.exe`
  and the DLLs below), `pgsql\lib\`, `pgsql\share\`, `pgsql\doc\`, `pgsql\include\`,
  `pgsql\pgAdmin 4\` and `pgsql\StackBuilder\`. The package leaves out pgAdmin, StackBuilder, `doc`,
  `include` and `symbols` (sprint shop-mode, contract **The app folder**).
- **The libraries inside the zip**, with the licence texts EDB ships in
  `pgsql\commandlinetools_3rd_party_licenses.txt`:

  | Library                        | Files in `pgsql\bin\`                                                     | Licence                                |
  | ------------------------------ | ------------------------------------------------------------------------- | -------------------------------------- |
  | libpq, ecpg, pgtypes           | `libpq.dll`, `libecpg.dll`, `libecpg_compat.dll`, `libpgtypes.dll`        | PostgreSQL                             |
  | OpenSSL 3                      | `libcrypto-3-x64.dll`, `libssl-3-x64.dll`                                 | Apache-2.0                             |
  | ICU 67                         | `icudt67.dll`, `icuin67.dll`, `icuio67.dll`, `icutu67.dll`, `icuuc67.dll` | ICU (Unicode)                          |
  | gettext (libintl)              | `libintl-9.dll`                                                           | LGPL (the zip ships the LGPL-3.0 text) |
  | libiconv                       | `libiconv-2.dll`                                                          | LGPL (the zip ships the LGPL-3.0 text) |
  | libxml2, libxslt               | `libxml2.dll`, `libxslt.dll`                                              | MIT                                    |
  | zlib                           | `zlib1.dll`                                                               | Zlib                                   |
  | lz4                            | `liblz4.dll`                                                              | BSD-2-Clause                           |
  | zstd                           | `libzstd.dll`                                                             | BSD-3-Clause                           |
  | curl                           | `libcurl.dll`                                                             | curl                                   |
  | wxWidgets 3.2 (StackBuilder's) | `wx*_vc_x64_custom.dll`                                                   | wxWindows Library Licence 3.1          |

- **Redistribution:**
  - **The PostgreSQL Licence** allows use, copying, modification and distribution "for any
    purpose, without fee, and without a written agreement", provided the copyright notice and its
    two paragraphs appear in all copies: ship `server_license.txt`. Terms:
    <https://www.postgresql.org/about/licence/>, checked 2026-11-29.
  - **EDB's terms:** EDB's site Terms of Use (<https://www.enterprisedb.com/terms-use>) put
    downloaded software under EDB's EULA, and the EULA (<https://www.enterprisedb.com/legal/EDB-Eula>,
    last revised 2025-06-17) says in §1.15: "Notwithstanding any other provision of this
    Agreement, Open Source Software is licensed exclusively under the applicable open source
    license." The EULA's own restrictions (§2.4: no distributing or reselling) cover EDB's
    proprietary programs, which the package doesn't take: everything it keeps from the zip is the
    community PostgreSQL build and the open source libraries above. EDB's binaries page adds no
    terms of its own ("provided as a convenience for expert users"). Checked 2026-11-29.
  - **The libraries:** every licence above allows redistribution in binary form with its notice.
    The package ships `commandlinetools_3rd_party_licenses.txt` unchanged. The two LGPL libraries
    (`libintl-9.dll`, `libiconv-2.dll`) ship as separate DLLs that Postgres loads at run time, so
    a user can replace them; conveying them in object form also means offering their
    corresponding source (GPL-3.0 §6, which LGPL-3.0 §4 points to). The third-party notices
    (sprint cui-and-open) must carry that offer, or a link to the exact sources EDB built from.
    Terms: <https://www.gnu.org/licenses/lgpl-3.0.html>, checked 2026-11-29.
  - **Nothing in these terms forbids bundling.**

## caddy

- **Source:** <https://github.com/caddyserver/caddy/releases/download/v2.11.9/caddy_2.11.9_windows_amd64.zip>,
  from Caddy's own release page (<https://github.com/caddyserver/caddy/releases/tag/v2.11.9>,
  the latest release, published 2026-11-05). The zip holds `caddy.exe`, `LICENSE` and `README.md`.
- **Version:** 2.11.9
- **SHA-256:** `ad93112d335ee687100c4c9f11bced16ca590377976b7fe7883882b9e797e472`. Caddy's
  published <https://github.com/caddyserver/caddy/releases/download/v2.11.9/caddy_2.11.9_checksums.txt>
  lists SHA-512 sums, and the download matched its SHA-512
  (`98753d5d42650383d00619ac70917a217141f9e92314185bf6c1b8b439cfcfdf8393da0ebb4675c8cb3b23d29a19aabe99dc5aca64fa1bfc3a1ba22509b06871`).
  The SHA-256 is the one GitHub publishes for the release asset, and the download matched it too.
- **Size:** 18,384,117 bytes.
- **Licence:** `Apache-2.0`.
- **Redistribution:** Apache-2.0 allows redistribution, commercial included, provided a copy of
  the licence goes with it and its notices are kept (§4). Ship the zip's `LICENSE`. `caddy.exe`
  also compiles in its Go modules (BSD, MIT and Apache licences); the release's SBOM
  (`caddy_2.11.9_windows_amd64.sbom`, same release page) lists them for the third-party notices.
  Terms: <https://github.com/caddyserver/caddy/blob/v2.11.9/LICENSE>, checked 2026-11-29.

## winsw

- **Source:** <https://github.com/winsw/winsw/releases/download/v2.12.0/WinSW-x64.exe>, from
  WinSW's own release page (<https://github.com/winsw/winsw/releases/tag/v2.12.0>, 2023-01-28).
  The plan names WinSW 2.x because 3.x is still pre-release.
  - **Why 2.12.0 and not 2.14.2:** after almost four years without a release, 2.13.0 (2026-11-15,
    "largely experimental"), 2.14.0 (2026-11-23) and 2.14.2 (2026-11-29, the day this was
    checked) came out within two weeks, from new build automation. 2.12.0 is the release that has
    been in wide use for years. Move to 2.14.x once it has settled.
- **Version:** 2.12.0
- **SHA-256:** `05b82d46ad331cc16bdc00de5c6332c1ef818df8ceefcd49c726553209b3a0da`. WinSW publishes
  no sums for 2.12.0 (and GitHub has no digest for assets that old), so this one is **computed
  from the download**. Other projects that pin WinSW 2.12.0's `WinSW-x64.exe` pin the same
  SHA-256, which a GitHub code search found on 2026-11-29.
- **Size:** 18,243,033 bytes. Its file version is 2.12.0.0. WinSW 2.12.0 prints no version for
  `--version` and `version` until a service XML sits beside it: it stops with "Unable to locate
  WinSW-x64.[xml|yml] file within executable directory".
- **Licence:** `MIT`.
- **Redistribution:** MIT, as for node: ship the licence with the exe. Terms:
  <https://github.com/winsw/winsw/blob/v2.12.0/LICENSE.txt>, checked 2026-11-29.

## innosetup

- **Source:** <https://github.com/jrsoftware/issrc/releases/download/is-6_7_4/innosetup-6.7.4.exe>,
  the download that jrsoftware's own page (<https://jrsoftware.org/isdl.php>) links for Inno
  Setup 6, from the vendor's release page (<https://github.com/jrsoftware/issrc/releases/tag/is-6_7_4>,
  2026-10-28). Inno Setup 7 exists; the plan pins 6.x.
- **Version:** 6.7.4
- **SHA-256:** `a549929319f9120716677c685535ca4671e4b937b5fdc87e2585f32d8eb30e8c`, the one GitHub
  publishes for the release asset; the download matched it. Its Authenticode signature, by
  "Pyrsys B.V." as the download page says, was valid on 2026-11-29. The `.issig` file beside it
  on the release page wasn't checked.
- **Size:** 10,604,576 bytes.
- **Licence:** `InnoSetup` (the Inno Setup License).
- **Used for builds only:** CI installs it to build `Setup.exe`. It is never bundled, but every
  `Setup.exe` it builds carries Inno Setup's setup and uninstall stub.
- **Redistribution, the stub inside `Setup.exe`:** the licence grants use "for any purpose,
  including commercial applications" and redistribution, provided that (1) source keeps its
  copyright notices, (2) "all redistributions in binary form must retain all occurrences of the
  above copyright notice and web site addresses that are currently in place (for example, in the
  About boxes)", (3) its origin isn't misrepresented, and (4) modified versions are marked. A
  `Setup.exe` built from the unmodified compiler keeps the stub's notices, so nothing is needed
  beyond not stripping them. jrsoftware asks commercial users to buy a commercial licence; that is
  a request, not a condition of the licence. Terms:
  <https://github.com/jrsoftware/issrc/blob/is-6_7_4/license.txt> and
  <https://jrsoftware.org/isinfo.php>, checked 2026-11-29.
