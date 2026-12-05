// THIRD-PARTY-NOTICES.md is written by hand. It must name every part the Windows package carries,
// with its licence, and what it says about the wordlist and the blocklist must be what their own
// SOURCES.md records say. The app folder's copy of it is installer/notices.ts's job.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseComponents } from '../../installer/fetch.ts';

const root = join(import.meta.dirname, '..', '..');
const read = (...parts: string[]) => readFileSync(join(root, ...parts), 'utf8');
const notices = existsSync(join(root, 'THIRD-PARTY-NOTICES.md'))
  ? read('THIRD-PARTY-NOTICES.md')
  : '';
const components = parseComponents(read('installer', 'components.json'));

/** The text under `## <heading>` up to the next `## `. */
function section(heading: string): string {
  const parts = notices.split(/^## /m);
  const found = parts.find((part) => part.startsWith(`${heading}\n`));
  if (found === undefined) throw new Error(`THIRD-PARTY-NOTICES.md has no "## ${heading}" section`);
  return found;
}

/** A SOURCES.md's `| Field | Value |` rows, with backticks and padding removed. */
function fields(path: string[]): Map<string, string> {
  const rows = new Map<string, string>();
  for (const line of read(...path).split('\n')) {
    const match = /^\|\s*([^|]+?)\s*\|\s*(.+?)\s*\|\s*$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined && !/^-+$/.test(match[1])) {
      rows.set(match[1], match[2].replaceAll('`', '').replace(/^<(.*)>$/, '$1'));
    }
  }
  return rows;
}

/** The two LGPL DLLs in Postgres's zip (their version resources, read from the cached zip). */
const LGPL = [
  {
    file: 'libintl-9.dll',
    project: 'GNU gettext',
    version: '0.19.8',
    url: 'https://ftp.gnu.org/pub/gnu/gettext/gettext-0.19.8.tar.gz',
    sha256: '3da4f6bd79685648ecf46dab51d66fcdddc156f41ed07e580a696a38ac61d48f',
  },
  {
    file: 'libiconv-2.dll',
    project: 'GNU libiconv',
    version: '1.15',
    url: 'https://ftp.gnu.org/pub/gnu/libiconv/libiconv-1.15.tar.gz',
    sha256: 'ccf536620a45458d26ba83887a983b96827001e92a13847b45e4925cc8913178',
  },
];

describe('THIRD-PARTY-NOTICES.md', () => {
  it('the notices name every bundled part and its licence', () => {
    // Every pinned component has a section of its own, with its version and its licence id.
    for (const component of components) {
      const text = section(component.name);
      expect(text, component.name).toContain(component.version);
      expect(text, component.name).toContain(component.licence);
    }
    expect(notices.split('\n')[0]).toMatch(/^# /);

    // Postgres: the zip's library table, and both LGPL libraries with their exact source.
    const postgres = section('postgres');
    for (const library of ['libpq', 'OpenSSL', 'ICU', 'libxml2', 'zlib', 'lz4', 'zstd']) {
      expect(postgres, library).toContain(library);
    }
    for (const dll of LGPL) {
      expect(postgres, dll.file).toContain(dll.file);
      expect(postgres, dll.file).toContain(dll.project);
      expect(postgres, dll.file).toContain(dll.version);
      expect(postgres, dll.file).toContain(dll.url);
      expect(postgres, dll.file).toContain(dll.sha256);
    }
    expect(postgres).toContain('LGPL-3.0');
    // No offer text: how the source is offered is the publishing plan's job.
    expect(notices).not.toMatch(/written offer/i);

    // Caddy links its release SBOM; the compiled-in Go modules aren't listed one by one.
    const caddy = section('caddy');
    expect(caddy).toContain(
      'https://github.com/caddyserver/caddy/releases/download/v2.11.9/caddy_2.11.9_windows_amd64.sbom',
    );
    expect(section('winsw')).toContain('licenses/winsw/LICENSE.txt');

    // The Visual C++ runtime is installed by Setup, not copied into the app folder.
    const vcredist = section('vcredist');
    expect(vcredist).toContain('https://aka.ms/VCRedistLicense');
    expect(vcredist).toMatch(/installed/i);
    expect(vcredist).toMatch(/not bundled/i);

    // The Inno Setup stub that every Setup.exe carries.
    expect(section('innosetup')).toMatch(/Setup\.exe/);

    // The wordlist's attribution and the blocklist's source are their SOURCES.md, word for word.
    const words = fields(['apps', 'api', 'ops', 'backup', 'wordlist', 'SOURCES.md']);
    const wordlist = section('EFF large wordlist');
    for (const key of ['Source', 'SHA-256', 'Licence', 'Licence text', 'Attribution']) {
      expect(words.get(key), `wordlist ${key} in SOURCES.md`).toBeTruthy();
      expect(wordlist, `wordlist ${key}`).toContain(words.get(key) ?? '');
    }
    const blocklist = fields(['apps', 'api', 'src', 'auth', 'blocklist', 'SOURCES.md']);
    const passwords = section('password blocklist');
    for (const key of ['Project', 'URL', 'Commit', 'Licence']) {
      expect(blocklist.get(key), `blocklist ${key} in SOURCES.md`).toBeTruthy();
    }
    expect(passwords).toContain(blocklist.get('Project'));
    expect(passwords).toContain(blocklist.get('URL'));
    expect(passwords).toContain((blocklist.get('Commit') ?? '').split(' ')[0]);
    expect(passwords).toContain('MIT');
    expect(passwords).toContain('Copyright (c) 2018 Daniel Miessler');
    expect(blocklist.get('SHA-256')).toMatch(/^[0-9a-f]{64}/);
    expect(passwords).toContain((blocklist.get('SHA-256') ?? '').slice(0, 64));
  });
});
