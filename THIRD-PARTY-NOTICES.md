# Third-party notices

Rampart is free software under the GNU Affero General Public License, version 3 (see `LICENSE`).
The Windows package carries other people's programs, and the app in it carries npm packages. This
file names each part and the licence it comes under. Each licence's own text ships with the part,
in the `licenses` folder of an installed Rampart.

The versions, download addresses and SHA-256 sums of the programs below are pinned in
`installer/components.json`, and `installer/COMPONENTS.md` records where each pin came from and
what each licence allows. `installer/assemble.ts` writes the app folder's copy of this file as
`licenses/THIRD-PARTY-NOTICES.txt`, with one line for every npm package in the folder.

This file offers no source code by itself. It gives the exact upstream source for the two LGPL
libraries below; how that source is offered with a release is decided when Rampart is published.

## node

- **Part:** Node.js 24.22.3, the program that runs Rampart (`node\node.exe`).
- **Licence:** MIT. Node's `LICENSE` also holds the licences of everything Node bundles (V8,
  OpenSSL, ICU, libuv, npm and the rest).
- **Where the text ships:** `node/LICENSE` and `licenses/node/LICENSE`.

## postgres

- **Part:** PostgreSQL 17.12, EnterpriseDB's build 17.12-2: the six programs Rampart runs
  (`postgres`, `initdb`, `pg_ctl`, `pg_dump`, `pg_restore` and `psql`), the DLLs they load, and
  the server's `lib` and `share` folders.
- **Licence:** PostgreSQL (the PostgreSQL Licence).
- **Where the text ships:** `licenses/postgres/server_license.txt`. The licences of the libraries
  below are in `licenses/postgres/commandlinetools_3rd_party_licenses.txt`, as EDB ships them.

The libraries inside the zip, as the package keeps them in `pgsql\bin`:

| Library          | Files                                       | Licence              |
| ---------------- | ------------------------------------------- | -------------------- |
| libpq, ecpg      | `libpq.dll`                                 | PostgreSQL           |
| OpenSSL 3        | `libcrypto-3-x64.dll`, `libssl-3-x64.dll`   | Apache-2.0           |
| ICU 67           | `icudt67.dll`, `icuin67.dll`, `icuuc67.dll` | ICU (Unicode)        |
| GNU gettext      | `libintl-9.dll`                             | LGPL-3.0 (see below) |
| GNU libiconv     | `libiconv-2.dll`                            | LGPL-3.0 (see below) |
| libxml2, libxslt | `libxml2.dll`, `libxslt.dll`                | MIT                  |
| zlib             | `zlib1.dll`                                 | Zlib                 |
| lz4              | `liblz4.dll`                                | BSD-2-Clause         |
| zstd             | `libzstd.dll`                               | BSD-3-Clause         |

Only the DLLs that the six programs load are kept; the package leaves out the other tools,
pgAdmin and StackBuilder (and so the curl and wxWidgets libraries that only they use).

### The two LGPL libraries

Postgres loads these two DLLs at run time as separate files, so a user can replace them. Both are
under the GNU Lesser General Public License, version 3 (LGPL-3.0); EDB ships that text in the zip.
Each version below is the one in the DLL's own version resource, read from the zip pinned in
`installer/components.json`.

| File             | Project      | Version | Source                                                    | SHA-256 of the source                                              |
| ---------------- | ------------ | ------- | --------------------------------------------------------- | ------------------------------------------------------------------ |
| `libintl-9.dll`  | GNU gettext  | 0.19.8  | https://ftp.gnu.org/pub/gnu/gettext/gettext-0.19.8.tar.gz | `3da4f6bd79685648ecf46dab51d66fcdddc156f41ed07e580a696a38ac61d48f` |
| `libiconv-2.dll` | GNU libiconv | 1.15    | https://ftp.gnu.org/pub/gnu/libiconv/libiconv-1.15.tar.gz | `ccf536620a45458d26ba83887a983b96827001e92a13847b45e4925cc8913178` |

Licence text: <https://www.gnu.org/licenses/lgpl-3.0.html>.

## caddy

- **Part:** Caddy 2.11.9, the web server that gives the shop's network HTTPS (`caddy\caddy.exe`).
- **Licence:** Apache-2.0.
- **Where the text ships:** `licenses/caddy/LICENSE`.
- **Go modules compiled into it:** Caddy's own list, with each module's licence, is its release
  SBOM:
  https://github.com/caddyserver/caddy/releases/download/v2.11.9/caddy_2.11.9_windows_amd64.sbom

## winsw

- **Part:** WinSW 2.12.0, which runs each Rampart program as a Windows service
  (`winsw\WinSW-x64.exe`).
- **Licence:** MIT.
- **Where the text ships:** `licenses/winsw/LICENSE.txt`.

## vcredist

- **Part:** the Microsoft Visual C++ v14 Redistributable (x64), 14.52.37029.0, which Postgres needs.
- **Licence:** LicenseRef-Microsoft-VC-Redist (no SPDX id exists): the Microsoft Software License
  Terms for the Visual C++ v14 Redistributable and Runtime. Terms: https://aka.ms/VCRedistLicense
- **How it is carried:** Setup runs it on the shop's computer when the runtime is missing or too
  old, after checking its SHA-256. It is installed, not bundled into the app folder, so the
  `licenses` folder holds no copy of it.

## innosetup

- **Part:** the Inno Setup 6.7.4 setup and uninstall stub inside every `Setup.exe`. Inno Setup
  itself is a build tool and is not in the app folder.
- **Licence:** InnoSetup (the Inno Setup License). Its notices stay in the stub, as the licence
  asks. Terms: https://github.com/jrsoftware/issrc/blob/is-6_7_4/license.txt

## EFF large wordlist

- **Part:** the EFF large wordlist for passphrases, `eff-large.txt`, from which a Recovery Sheet's
  six words are drawn. It is kept byte for byte as published.
- **Source:** https://www.eff.org/files/2016/07/18/eff_large_wordlist.txt
- **SHA-256:** `addd35536511597a02fa0a9ff1e5284677b8883b83e986e43f15a3db996b903e`
- **Licence:** Creative Commons Attribution 3.0 United States (CC BY 3.0 US)
- **Licence text:** https://creativecommons.org/licenses/by/3.0/us/
- **Attribution:** "EFF Large Wordlist for Passphrases" by the Electronic Frontier Foundation, CC BY 3.0 US, unchanged
- **Where it ships:** `app/api/dist/wordlist/eff-large.txt`, with its `SOURCES.md` beside it.

## password blocklist

- **Part:** the list of common passwords Rampart refuses (`common-passwords.json`), built from a
  public list by `scripts/build-blocklist.ts`.
- **Project:** SecLists, by Daniel Miessler and contributors
- **Licence:** MIT
- **Source:** https://raw.githubusercontent.com/danielmiessler/SecLists/c205c36a445bff37f8e58a9ec829105cd4975c58/Passwords/Common-Credentials/xato-net-10-million-passwords-1000000.txt
- **Commit:** `c205c36a445bff37f8e58a9ec829105cd4975c58`
- **SHA-256 of the downloaded list:** `424a3e03a17df0a2bc2b3ca749d81b04e79d59cb7aeec8876a5a3f308d0caf51`

> Copyright (c) 2018 Daniel Miessler
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
> associated documentation files (the "Software"), to deal in the Software without restriction,
> including without limitation the rights to use, copy, modify, merge, publish, distribute,
> sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or
> substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
> NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
> NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
> DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
> OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## npm packages

The app and its pages carry npm packages, each under its own licence. The app folder's
`licenses/THIRD-PARTY-NOTICES.txt` lists them all, one line each: the name and version, the
licence, and where its licence file is. The licence files of the packages whose code is inside the
pages are copied to `licenses/web/<name>@<version>/`; those of the packages in `app/api/node_modules`
stay in their own folders there.
