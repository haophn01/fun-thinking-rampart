import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bannedWordsIn } from '../../apps/api/src/contract/ops';

// The two guides a shop owner reads: USER-GUIDE.md and docs/install-guide.md. They are written in
// plain words, with the technical facts kept in sections headed for the IT helper, and everything
// they cite (a route, a path, an error code, a test) is held to the code here.

const root = join(import.meta.dirname, '..', '..');

const GUIDES = ['USER-GUIDE.md', 'docs/install-guide.md'] as const;

/** Folders the build makes and git ignores. */
const GENERATED_PREFIXES = [
  'installer/.cache',
  'installer/out',
  'apps/api/dist',
  'apps/web/dist',
  'apps/api/data',
  'node_modules',
];

/** Where a route, an error code or a screen's address must be written. */
const CODE_FOLDERS = ['apps/api', 'apps/web/src', 'installer'];

function read(path: string): string {
  expect(existsSync(join(root, path)), `${path} exists`).toBe(true);
  return readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n');
}

/** Backticked items in a text. */
function backticked(text: string): string[] {
  return [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1] ?? '');
}

/** The `## ` sections of a guide: heading and body, the part before the first one apart. */
function sections(text: string): { heading: string; body: string }[] {
  const parts = text.split(/^## /m);
  return parts.map((part, i) => {
    if (i === 0) return { heading: '', body: part };
    const newline = part.indexOf('\n');
    return { heading: part.slice(0, newline), body: part.slice(newline + 1) };
  });
}

/** A section kept for the IT helper: its heading says so. */
function forTheHelper(heading: string): boolean {
  return /\bIT (helper|administrator)\b/i.test(heading);
}

/** The text a shop owner reads: the guide without its helper sections, code and web addresses. */
function shopText(text: string): string {
  return sections(text)
    .filter(({ heading }) => !forTheHelper(heading))
    .map(({ body }) => body)
    .join('\n')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/[^\s)>`]+/g, ' ');
}

/** The text of every source file under `CODE_FOLDERS`, joined. */
function sourceText(): string {
  const parts: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (['node_modules', 'dist', 'data', '.cache', 'out'].includes(entry.name)) continue;
        walk(path);
      } else if (/\.(ts|tsx|iss|sql)$/.test(entry.name)) {
        parts.push(readFileSync(join(root, path), 'utf8'));
      }
    }
  };
  for (const folder of CODE_FOLDERS) walk(folder);
  return parts.join('\n');
}

/** A path written from the repo root: it has a slash, no placeholder, and starts in a repo folder. */
function repoPath(token: string): boolean {
  if (!token.includes('/') || /[\s<>{}*…:|=$"'\\]/.test(token)) return false;
  if (token.startsWith('http') || token.startsWith('--') || token.startsWith('/')) return false;
  const top = token.split('/')[0] ?? '';
  return top !== '' && !top.startsWith('@') && readdirSync(root).includes(top);
}

/** `` `file` › test name `` entries, as the feature docs write them. */
function testRefs(text: string): { file: string; name: string }[] {
  return [...text.matchAll(/`([^`\n]+)` › ([^;|\n]+?)(?=;|\||\n|$)/g)].map((m) => ({
    file: m[1] ?? '',
    name: (m[2] ?? '').trim().replace(/\.$/, ''),
  }));
}

describe("the shop's guides", () => {
  it("the shop's guides use plain words and cite what exists", () => {
    const corpus = sourceText();
    const problems: string[] = [];
    for (const guide of GUIDES) {
      const text = read(guide);

      // No technical word outside the sections for the IT helper.
      const banned = bannedWordsIn(shopText(text));
      if (banned.length > 0) problems.push(`${guide}: plain text uses ${banned.join(', ')}`);
      expect(
        sections(text).some(({ heading }) => forTheHelper(heading)),
        `${guide} has a section for the IT helper`,
      ).toBe(true);

      // Every path a guide writes from the repo's root exists, or is a doc this sprint adds.
      for (const token of new Set(backticked(text).filter(repoPath))) {
        if (GENERATED_PREFIXES.some((prefix) => token.startsWith(prefix))) continue;
        if (!existsSync(join(root, token))) problems.push(`${guide}: ${token} does not exist`);
      }

      // Every route (`GET /api/...`), screen address (`/backups`) and error code is in the code.
      for (const token of new Set(backticked(text))) {
        const api = /^(?:(GET|PUT|POST|PATCH|DELETE) )?(\/api\/[A-Za-z0-9/_:.-]+)$/.exec(token);
        if (api !== null) {
          const method =
            api[1] === undefined ? '(?:(?:GET|PUT|POST|PATCH|DELETE|HEAD) )?' : `${api[1]} `;
          const path = (api[2] ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (!new RegExp(`['"\`]${method}${path}['"\`]`).test(corpus)) {
            problems.push(`${guide}: ${token} is not a route`);
          }
          continue;
        }
        if (/^\/[a-z][a-z0-9/-]*$/.test(token)) {
          const quoted = new RegExp(`['"\`]${token.replace(/[/]/g, '\\/')}['"\`]`);
          if (!quoted.test(corpus)) problems.push(`${guide}: ${token} is not a screen`);
          continue;
        }
        if (/^[a-z]+(?:_[a-z0-9]+)+$/.test(token) && !corpus.includes(token)) {
          problems.push(`${guide}: ${token} is not in the code`);
        }
      }

      // Every test a guide names exists.
      for (const ref of testRefs(text)) {
        const full = join(root, ref.file);
        if (!existsSync(full) || !statSync(full).isFile()) {
          problems.push(`${guide}: ${ref.file}: test file does not exist`);
          continue;
        }
        const source = readFileSync(full, 'utf8');
        if (!["'", '"', '`'].some((q) => source.includes(`${q}${ref.name}${q}`))) {
          problems.push(`${guide}: ${ref.file}: no test named "${ref.name}"`);
        }
      }
    }

    // The folders the guide names are the ones Setup uses.
    const guide = read('USER-GUIDE.md');
    const setup = readFileSync(join(root, 'installer/inno/Rampart.iss'), 'utf8');
    expect(setup).toContain('DefaultDirName={autopf}\\Rampart');
    expect(setup).toContain('"{commonappdata}\\Rampart"');
    for (const folder of ['C:\\Program Files\\Rampart', 'C:\\ProgramData\\Rampart']) {
      if (!guide.includes(folder)) problems.push(`USER-GUIDE.md: does not name ${folder}`);
    }

    // Wave 1 of beta-safety: what the guides tell a shop about the network, the first admin and a
    // restore that was cut short. The words come from the code; the technical ones stay with the
    // IT helper.
    const user = guide;
    const install = read('docs/install-guide.md');
    const here = readFileSync(join(root, 'apps/api/src/contract/auth.ts'), 'utf8');
    expect(here).toContain('Make the first admin on the computer Rampart is installed on.');
    const typed = readFileSync(join(root, 'apps/web/src/pages/restore/RestoreFlow.tsx'), 'utf8');
    expect(typed).toContain("'Another folder on this computer'");
    const restoreTask = readFileSync(join(root, 'installer/setup/restore.ts'), 'utf8');
    expect(restoreTask).toContain('Ask your IT helper before using Rampart.');
    const firewall = readFileSync(join(root, 'installer/setup/firewall.ts'), 'utf8');
    expect(firewall).toContain('remoteip=localsubnet');
    const need = (guideName: string, text: string, phrase: string | RegExp): void => {
      const found = typeof phrase === 'string' ? text.includes(phrase) : phrase.test(text);
      if (!found) problems.push(`${guideName}: does not say ${String(phrase)}`);
    };
    need(
      'install-guide.md',
      install,
      'Make the first admin on the computer Rampart is installed on',
    );
    need('install-guide.md', install, 'Another folder on this computer');
    need('install-guide.md', install, /another (network|subnet)|VPN/);
    for (const [name, text] of [
      ['USER-GUIDE.md', user],
      ['install-guide.md', install],
    ] as const) {
      need(name, text, 'Ask your IT helper before using Rampart');
    }
    need('USER-GUIDE.md', user, 'cut short');
    need('USER-GUIDE.md', user, '7 days');
    need('USER-GUIDE.md', user, 'Another folder on this computer');
    need('USER-GUIDE.md', user, 'Make the first admin on the computer Rampart is installed on');
    // The firewall's `localsubnet`, the journal's folder and the command for another subnet are
    // the IT helper's words: they are never in a section a shop owner reads.
    for (const [name, text] of [
      ['USER-GUIDE.md', user],
      ['install-guide.md', install],
    ] as const) {
      const plain = shopText(text);
      for (const technical of ['localsubnet', 'restore-journal', 'netsh', 'New-NetFirewallRule']) {
        if (plain.includes(technical)) problems.push(`${name}: plain text says ${technical}`);
      }
      const helper = sections(text)
        .filter(({ heading }) => forTheHelper(heading))
        .map(({ body }) => body)
        .join('\n');
      need(name, helper, 'localsubnet');
      need(name, helper, 'restore-journal');
    }
    need(
      'install-guide.md',
      sections(install)
        .filter(({ heading }) => forTheHelper(heading))
        .map(({ body }) => body)
        .join('\n'),
      'New-NetFirewallRule',
    );

    // Sprint beta-on-my-pc: what Setup changes and what uninstall leaves. The user guide says it
    // in plain words, and its helper section says what Windows keeps, as the code does.
    const uninstallPlain = shopText(user);
    need('USER-GUIDE.md', uninstallPlain, '**Also delete my data**');
    need('USER-GUIDE.md', uninstallPlain, 'Windows keeps');
    need('USER-GUIDE.md', uninstallPlain, 'Check before you trust it');
    const userHelper = sections(user)
      .filter(({ heading }) => forTheHelper(heading))
      .map(({ body }) => body)
      .join('\n');
    need('USER-GUIDE.md', userHelper, 'forget-accounts');
    need('USER-GUIDE.md', userHelper, 'C:\\Windows\\ServiceProfiles');
    need('USER-GUIDE.md', userHelper, 'ProfileList');
    need('install-guide.md', install, '## 2. Check before you trust it');
    need('install-guide.md', install, '### What Setup changes, exactly');
    expect(read('installer/setup/tasks.ts')).toContain('forget-accounts');

    expect(problems).toEqual([]);
  });

  it('the install guide prepares for the unsigned Setup', () => {
    const text = read('docs/install-guide.md');

    // What to download: the Setup and the file that holds its SHA-256, named as the build names them.
    const build = readFileSync(join(root, 'installer/build-setup.ts'), 'utf8');
    expect(build).toContain('Rampart-Setup-<version>.exe.sha256');
    expect(text).toContain('Rampart-Setup-');
    expect(text).toContain('.exe.sha256');

    // SmartScreen: the warning, the words on it, and the way through.
    expect(text).toMatch(/SmartScreen/);
    expect(text).toContain('Windows protected your PC');
    expect(text).toContain('More info');
    expect(text).toContain('Run anyway');
    expect(text).toMatch(/not signed|unsigned/i);

    // The SHA-256 check: Windows' own command, a value from another way, and what a match means.
    expect(text).toMatch(/SHA-256/);
    expect(text).toContain('Get-FileHash -Algorithm SHA256');
    expect(text).toMatch(/another way|a different place|someone you trust/i);
    expect(text).toMatch(/if (they|the two) (don.t|do not) match/i);

    // Setup, then the wizard: the words Setup shows, and the wizard's steps in order.
    const setup = readFileSync(join(root, 'installer/inno/Rampart.iss'), 'utf8');
    for (const phrase of ['Set up Rampart', 'Rampart is ready', 'Open Rampart']) {
      expect(setup, phrase).toContain(phrase);
      expect(text, phrase).toContain(phrase);
    }
    const steps = [
      'Does someone help you with your computers?',
      'Where should Rampart save backups?',
      'Your Recovery Sheet',
      'Which other computers will use Rampart?',
    ];
    for (const step of steps.filter((s) => s !== 'Your Recovery Sheet')) {
      const title = [...readdirSync(join(root, 'apps/web/src/pages'), { recursive: true })]
        .map(String)
        .filter((f) => /\.tsx$/.test(f) && !/test/.test(f))
        .some((f) =>
          readFileSync(join(root, 'apps/web/src/pages', f), 'utf8').includes(`'${step}'`),
        );
      expect(title, `the wizard asks "${step}"`).toBe(true);
    }
    const at = steps.map((step) => text.indexOf(step));
    expect(
      at.every((i) => i > -1),
      `the wizard's steps ${at.join(',')}`,
    ).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });
});
