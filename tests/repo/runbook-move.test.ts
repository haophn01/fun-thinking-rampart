import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// docs/runbook-move-to-installer.md is what the human types to move their Docker install onto
// Rampart installed by Setup, on the same computer: a cold copy, Setup.exe, `backup.js export`,
// and the Setup page's restore. No agent runs any of it. So its commands are held here to what
// exists (the export's own flag parser, the install compose file, the CI artifact, the app
// folder's layout, the service account, the Setup page's words) and to what it must never do:
// delete a volume or the cold copy, or name the human's own paths and ports.

const root = join(import.meta.dirname, '..', '..');
const RUNBOOK = 'docs/runbook-move-to-installer.md';

function read(file: string): string {
  expect(existsSync(join(root, file)), file).toBe(true);
  return readFileSync(join(root, file), 'utf8').replace(/\r\n/g, '\n');
}

/** The runbook's steps, in order, then going back and what it never does. */
const SECTIONS = [
  '1. Before',
  '2. Cold copy',
  '3. Setup.exe',
  '4. Export',
  '5. Access',
  '6. Restore',
  '7. Check',
  '8. After',
  'Going back',
  'Never',
] as const;

/** The placeholders set once at the top of a window. */
const PLACEHOLDERS = ['$Repo', '$Install', '$Move', '$App'] as const;

/** How every compose command starts: the install file, and the env file's prefix as project. */
const COMPOSE =
  'docker compose -f "$Repo\\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX ';

interface Block {
  at: string;
  code: string;
}

function powershellBlocks(text: string, firstLine = 1): Block[] {
  const blocks: Block[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]?.trim() !== '```powershell') continue;
    const end = lines.findIndex((line, j) => j > i && line.trim() === '```');
    expect(end, `${RUNBOOK}:${String(firstLine + i)}: an unclosed block`).toBeGreaterThan(i);
    blocks.push({
      at: `${RUNBOOK}:${String(firstLine + i)}`,
      code: lines.slice(i + 1, end).join('\n'),
    });
    i = end;
  }
  return blocks;
}

/** A line without its comment: from a `#` outside quotes to the end. */
function withoutComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote !== null) {
      if (c === quote) quote = null;
    } else if (c === "'" || c === '"') quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1] ?? ''))) return line.slice(0, i);
  }
  return line;
}

function codeLines(blocks: Block[]): { at: string; line: string }[] {
  return blocks.flatMap((block) =>
    block.code
      .split('\n')
      .map((line, i) => ({ at: `${block.at}+${String(i + 1)}`, line: withoutComment(line) }))
      .filter(({ line }) => line.trim() !== ''),
  );
}

/** The line's text outside quotes, so an operator inside a string doesn't count. */
function outsideQuotes(line: string): string {
  return line.replace(/'[^']*'|"[^"]*"/g, '""');
}

/** The text from a `## ` heading to the next one. */
function section(text: string, heading: string): string {
  const start = text.indexOf(`\n## ${heading}\n`);
  expect(start, `no "## ${heading}"`).toBeGreaterThan(-1);
  const body = text.slice(start + 1);
  const next = body.indexOf('\n## ', 1);
  return next === -1 ? body : body.slice(0, next);
}

/** Example folders, absolute on the OS running the test (the export's parser checks with it). */
const EXAMPLE: Record<string, string> = {
  $Repo: resolve(tmpdir(), 'rampart-move-example', 'checkout'),
  $Install: resolve(tmpdir(), 'rampart-move-example', 'install'),
  $Move: resolve(tmpdir(), 'rampart-move-example', 'move'),
  $App: resolve(tmpdir(), 'rampart-move-example', 'app'),
};

/** PowerShell's words in `text`: quotes joined and removed, `$Name` put in from EXAMPLE. */
function words(text: string): string[] {
  const expand = (part: string) =>
    part.replace(/\$[A-Za-z_][A-Za-z0-9_]*/g, (name) => {
      const value = EXAMPLE[name];
      if (value === undefined) throw new Error(`no example value for ${name}`);
      return value;
    });
  const found: string[] = [];
  for (const match of text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) {
    if (match[1] !== undefined) found.push(expand(match[1]));
    else if (match[2] !== undefined) found.push(match[2]);
    else found.push(expand(match[3] ?? ''));
  }
  return found;
}

interface Compose {
  services?: Record<string, unknown>;
}

describe('the move runbook', () => {
  it(
    'the move runbook names only what exists and keeps the Docker install',
    { timeout: 120_000 },
    () => {
      const runbook = read(RUNBOOK);
      const blocks = powershellBlocks(runbook);
      const lines = codeLines(blocks);

      // Its steps, in order, with going back and what it never does.
      const headings = [...runbook.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
      expect(headings).toEqual([...SECTIONS]);

      // The placeholders are set once, at the top, as placeholders: the human fills them in.
      const top = blocks[0]?.code ?? '';
      for (const name of PLACEHOLDERS) {
        const set = lines.filter(({ line }) => new RegExp(`^\\s*\\${name} = `).test(line));
        expect(
          set.map(({ at }) => at),
          name,
        ).toHaveLength(1);
        expect(top, name).toMatch(new RegExp(`^\\${name} = '<[^'>]+>'$`, 'm'));
      }

      // The env file loads with the same line as the SQLite runbook's, and is never printed.
      const loader = read('docs/runbook-sqlite-to-postgres.md')
        .split('\n')
        .find((line) => line.includes('rampart.env') && line.includes('Set-Item'));
      expect(loader).toBeDefined();
      for (const { at, line } of lines.filter(({ line }) => line.includes('rampart.env'))) {
        const loads = line.trim() === loader;
        const copies = /Copy-Item\b/.test(line);
        expect(loads || copies, `${at}: ${line}`).toBe(true);
      }

      // `export` runs with the app folder's own node and Postgres tools, and its flags are the
      // ones its own parser takes, with no --data-dir.
      const exports = lines.filter(({ line }) => line.includes('backup.js'));
      expect(exports).toHaveLength(1);
      const exportLine = exports[0]?.line ?? '';
      expect(exportLine).toContain(
        '& "$App\\node\\node.exe" "$App\\app\\api\\dist\\backup.js" export ',
      );
      const exportArgs = /backup\.js" export (.*?)(\||;|\)|$)/.exec(exportLine)?.[1] ?? '';
      const given = words(exportArgs);
      expect(given).toEqual([
        '--out',
        EXAMPLE.$Move,
        '--pg-bin',
        `${EXAMPLE.$App ?? ''}\\pgsql\\bin`,
      ]);
      expect(exportLine).not.toContain('--data-dir');
      // The engine itself takes those flags: with no settings in its window it gets past them and
      // stops at the first setting it reads, where a wrong flag would stop it first.
      const ran = spawnSync(
        process.execPath,
        ['--import', 'tsx', 'ops/backup/cli.ts', 'export', ...given],
        {
          cwd: join(root, 'apps', 'api'),
          encoding: 'utf8',
          env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' },
          timeout: 120_000,
        },
      );
      const last = ran.stdout.trim().split('\n').at(-1) ?? '';
      expect(JSON.parse(last), ran.stdout + ran.stderr).toMatchObject({
        ok: false,
        command: 'export',
        code: 'internal',
      });
      expect(ran.stderr).toContain('Details: DATABASE_URL is not set');
      const tsup = read('apps/api/tsup.config.ts');
      expect(tsup).toContain("backup: 'ops/backup/cli.ts'");
      const assemble = read('installer/assemble.ts');
      for (const part of ["'node.exe'", "'pgsql'", "'dist'"]) expect(assemble).toContain(part);

      // Every compose command names the install file and the env file's prefix, and its
      // services are the install file's.
      const services = Object.keys(
        (parse(read('docker-compose.install.yml')) as Compose).services ?? {},
      );
      const compose = lines.filter(({ line }) => line.includes('docker compose'));
      expect(compose.length).toBeGreaterThanOrEqual(5);
      for (const { at, line } of compose) {
        for (const match of line.matchAll(/docker compose/g)) {
          expect(line.slice(match.index), at).toMatch(new RegExp(`^${escape(COMPOSE)}`));
        }
        for (const named of line.matchAll(/up -d --wait ([a-z ]+?)\s*(?:$|[;|}])/g)) {
          for (const service of (named[1] ?? '').split(' '))
            expect(services, at).toContain(service);
        }
        for (const named of line.matchAll(/--entrypoint \S+ ([a-z]+) /g)) {
          expect(services, at).toContain(named[1]);
        }
      }
      const cold = section(runbook, '2. Cold copy');
      expect(cold).toContain(`${COMPOSE}stop`);
      expect(cold).toContain('--entrypoint tar postgres --create --numeric-owner');
      expect(cold).toContain(`${COMPOSE}up -d --wait postgres rustfs`);
      expect(cold).toContain('SHA256SUMS.csv');
      expect(cold).toContain('$env:SECRET_KEY_PATH');

      // Nothing deletes a volume, the cold copy or the Docker data, or forces anything. The only
      // thing removed is the unlock file, and the only grant taken away is the one step 5 gave.
      for (const { at, line } of lines) {
        const code = outsideQuotes(line);
        expect(code, at).not.toMatch(/\bdown\b/);
        expect(code, at).not.toMatch(/--volumes|\bcompose\b.*\srm\b/);
        expect(code, at).not.toMatch(/docker\s+(volume\s+(rm|prune)|system\s+prune|rm\b)/);
        expect(code, at).not.toMatch(/\s--?force\b/i);
        if (
          /(^|[|;{(]\s*)(Remove-Item|Clear-Content|rm|rmdir|rd|del|erase|ri)\b/i.test(code.trim())
        ) {
          expect(line, at).toMatch(/Remove-Item -LiteralPath \$Unlock\b/);
        }
        expect(code, at).not.toMatch(/&&|\|\||\?\?|\?\./);
        expect(line, at).not.toMatch(/`\s*$/);
        for (let i = 0; i < line.length; i += 1) {
          const char = line.charCodeAt(i);
          expect(char >= 0x20 && char <= 0x7e, `${at}: character ${String(char)}`).toBe(true);
        }
      }
      expect(runbook).not.toMatch(/down -v|docker volume rm/);

      // The grant is to the installed Rampart's own account, on $Move, and is taken away after.
      expect(read('installer/services/Rampart.xml')).toMatch(/account NT SERVICE\\Rampart\b/);
      expect(section(runbook, '5. Access')).toContain(
        'icacls $Move /grant "NT SERVICE\\Rampart:(OI)(CI)RX"',
      );
      expect(section(runbook, '8. After')).toContain(
        'icacls $Move /remove:g "NT SERVICE\\Rampart"',
      );

      // The ports check is Windows' own list, and the Setup.exe is CI's artifact, checked.
      expect(section(runbook, '1. Before')).toContain(
        'netsh interface ipv4 show excludedportrange protocol=tcp',
      );
      const ci = read('.github/workflows/pod-ci.yml');
      expect(ci).toMatch(
        /name: rampart-setup\n\s+path: \|\n\s+installer\/out\/setup\/\*\.exe\n\s+installer\/out\/setup\/\*\.sha256/,
      );
      const setup = section(runbook, '3. Setup.exe');
      // The human merges the plan's final PR before the real move, so Setup.exe is main's.
      expect(setup).toMatch(/^\$Branch = 'main'$/m);
      expect(setup).toContain('--name rampart-setup');
      expect(setup).toContain("'Rampart-Setup-*.exe'");
      expect(setup).toContain('Get-FileHash');
      expect(read('installer/build-setup.ts')).toContain('Rampart-Setup-<version>.exe.sha256');

      // The Setup page's words, as the page says them.
      const restore = section(runbook, '6. Restore');
      const setupPage = read('apps/web/src/auth/SetupPage.tsx');
      const flow = read('apps/web/src/pages/restore/RestoreFlow.tsx');
      for (const label of ['Restore from a backup', 'Another folder on this computer']) {
        expect(restore).toContain(`**${label}**`);
        expect(setupPage + flow).toContain(label);
      }

      // Going back starts the Docker install again, on its untouched volumes.
      const back = section(runbook, 'Going back');
      expect(back).toContain(`${COMPOSE}up -d --wait postgres rustfs`);
      expect(back).toContain('corepack pnpm start');
      const never = section(runbook, 'Never');
      expect(never).toContain(
        'Never remove a Docker volume, and never take the containers down with their volumes.',
      );
      expect(never).toContain('Never delete or change the cold copy');

      // Setup's port groups are the ones its ports step uses.
      const ports = read('installer/setup/check.ts');
      const before = section(runbook, '1. Before');
      for (const [runbookGroup, setupGroup] of [
        ['@(443, 8443, 9443, 10443)', 'ports: [443, 8443, 9443, 10443]'],
        ['@(41080..41099)', 'range(41080, 41099)'],
        ['@(41180..41199)', 'range(41180, 41199)'],
      ] as const) {
        expect(before).toContain(runbookGroup);
        expect(ports).toContain(setupGroup);
      }
    },
  );

  it("names none of the human's own paths, ports or names", () => {
    const runbook = read(RUNBOOK);
    // No drive path, user profile, checkout or install folder of anyone's; no port of the
    // human's install (3800 to 3809); no project name but the env file's prefix.
    expect(runbook).not.toMatch(/\b[A-Za-z]:\\[A-Za-z]/);
    expect(runbook).not.toMatch(
      /\\Users\\|\/Users\/|Fun_Thinking|Rampart-install|rampart-install/i,
    );
    expect(runbook).not.toMatch(/(^|[^0-9])380[0-9]([^0-9]|$)/m);
    expect(runbook).not.toMatch(/\b5432\b/);
    expect(runbook).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  });

  const shell = powershell();

  it.runIf(shell !== null)('every block parses in PowerShell', { timeout: 120_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'rampart-move-parse-'));
    try {
      const file = join(dir, 'blocks.json');
      writeFileSync(file, JSON.stringify(powershellBlocks(read(RUNBOOK))), 'utf8');
      const script = [
        '$failed = 0',
        `foreach ($block in (Get-Content -Raw -Encoding UTF8 -LiteralPath '${file}' | ConvertFrom-Json)) {`,
        '  $tokens = $null; $errors = $null',
        '  [void][System.Management.Automation.Language.Parser]::ParseInput($block.code, [ref]$tokens, [ref]$errors)',
        "  foreach ($e in $errors) { $block.at + '+' + $e.Extent.StartLineNumber + ': ' + $e.Message; $failed++ }",
        '}',
        'exit $failed',
      ].join('\n');
      const result = spawnSync(shell ?? '', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
      });
      expect(result.stdout.trim(), result.stderr).toBe('');
      expect(result.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Windows PowerShell 5.1 on Windows, else pwsh when installed; CI must have one. */
function powershell(): string | null {
  const candidate = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
  const probe = spawnSync(candidate, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], {
    encoding: 'utf8',
  });
  if (probe.status === 0) return candidate;
  if (process.env.CI === 'true') throw new Error(`CI needs ${candidate} for the runbook's checks`);
  return null;
}
