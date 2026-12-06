import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, normalize, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { parseArgs } from '../../apps/api/db/sqlite-to-postgres/args.ts';
import { suiteTempDir } from './helpers/temp-dir.ts';

const tempDir = suiteTempDir();

// docs/runbook-sqlite-to-postgres.md and USER-GUIDE.md's IT appendix are what a person (or the
// orchestrator) types to switch a real install and to run it afterwards, so their commands are
// held to the install file, the migration tool and Windows PowerShell 5.1 here.

const root = join(import.meta.dirname, '..', '..');
const RUNBOOK = 'docs/runbook-sqlite-to-postgres.md';
const GUIDE = 'USER-GUIDE.md';

function read(file: string): string {
  expect(existsSync(join(root, file)), file).toBe(true);
  return readFileSync(join(root, file), 'utf8').replace(/\r\n/g, '\n');
}

/** The runbook's sections, in order. */
const SECTIONS = [
  '1. Before you start',
  '2. First-time setup',
  '3. Check',
  '4. Stop',
  '5. Back up',
  '6. Migrate',
  '7. Start',
  '8. Checks',
  '9. After a reboot',
  '10. Backups from now on',
  '11. Rollback',
] as const;

/** The env file's settings, as the sprint contract lists them. */
const ENV_KEYS = [
  'RAMPART_INSTALL_PG_PASSWORD',
  'RAMPART_INSTALL_S3_SECRET',
  'RAMPART_INSTALL_PG_PORT',
  'RAMPART_INSTALL_S3_PORT',
  'RAMPART_INSTALL_VOLUME_PREFIX',
  'WEB_PORT',
  'DATABASE_URL',
  'S3_ENDPOINT',
  'S3_BUCKET',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
  'S3_REGION',
  'SECRET_KEY_PATH',
] as const;

/** How every compose command starts: the install file, and the env file's prefix as project. */
const COMPOSE =
  'docker compose -f "$Repo\\docker-compose.install.yml" -p $env:RAMPART_INSTALL_VOLUME_PREFIX ';

/** A fresh 48-hex secret, printed only into a variable. */
const SECRET_COMMAND =
  "node -e \"process.stdout.write(require('node:crypto').randomBytes(24).toString('hex'))\"";

interface Block {
  /** Where it is, for messages: `file:line`. */
  at: string;
  code: string;
}

/** The ```powershell blocks in a Markdown text. */
function powershellBlocks(file: string, text: string, firstLine = 1): Block[] {
  const blocks: Block[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]?.trim() !== '```powershell') continue;
    const end = lines.findIndex((line, j) => j > i && line.trim() === '```');
    expect(end, `${file}:${String(firstLine + i)}: an unclosed block`).toBeGreaterThan(i);
    blocks.push({
      at: `${file}:${String(firstLine + i)}`,
      code: lines.slice(i + 1, end).join('\n'),
    });
    i = end;
  }
  return blocks;
}

/** The text from a `## ` heading to the next one. */
function section(text: string, heading: string): { body: string; firstLine: number } {
  const start = text.indexOf(`\n## ${heading}\n`);
  expect(start, `no "## ${heading}"`).toBeGreaterThan(-1);
  const body = text.slice(start + 1);
  const next = body.indexOf('\n## ', 1);
  return {
    body: next === -1 ? body : body.slice(0, next),
    firstLine: text.slice(0, start + 1).split('\n').length,
  };
}

/** Every PowerShell block the two documents give: the runbook's, and the IT appendix's. */
function allBlocks(): Block[] {
  const appendix = section(read(GUIDE), 'Appendix: for your IT administrator');
  return [
    ...powershellBlocks(RUNBOOK, read(RUNBOOK)),
    ...powershellBlocks(GUIDE, appendix.body, appendix.firstLine),
  ];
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

/** Each line of code in the blocks, comments removed, with where it is. */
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

/** Example folders, absolute on the OS running the test (`parseArgs` checks with this OS). */
const EXAMPLE = {
  $Repo: resolve(tmpdir(), 'rampart-runbook-example', 'Fun_Thinking'),
  $Install: resolve(tmpdir(), 'rampart-runbook-example', 'Rampart-install'),
  $Backups: resolve(tmpdir(), 'rampart-runbook-example', 'Rampart-backups'),
  $OldBuild: resolve(tmpdir(), 'rampart-runbook-example', 'Rampart-sqlite-final'),
  $Backup: resolve(tmpdir(), 'rampart-runbook-example', 'Rampart-backups', 'pre-postgres'),
};

/** `$Name` and `$env:NAME` in text replaced from `values`; an unknown variable throws. */
function expand(text: string, values: Record<string, string>): string {
  return text.replace(/\$(?:env:)?[A-Za-z_][A-Za-z0-9_]*/g, (name) => {
    const value = values[name];
    if (value === undefined) throw new Error(`no example value for ${name}`);
    return value;
  });
}

/** PowerShell's words in `text`, as a native command gets them: quotes joined and removed. */
function words(text: string, values: Record<string, string>): string[] {
  const found: string[] = [];
  let at = 0;
  while (at < text.length) {
    while (at < text.length && /\s/.test(text[at] ?? '')) at += 1;
    if (at >= text.length) break;
    let word = '';
    while (at < text.length && !/\s/.test(text[at] ?? '')) {
      const c = text[at];
      if (c === "'" || c === '"') {
        const end = text.indexOf(c, at + 1);
        if (end === -1) throw new Error(`an unclosed ${c} in: ${text}`);
        const inner = text.slice(at + 1, end);
        word += c === '"' ? expand(inner, values) : inner;
        at = end + 1;
      } else {
        let end = at;
        while (end < text.length && !/[\s'"]/.test(text[end] ?? '')) end += 1;
        word += expand(text.slice(at, end), values);
        at = end;
      }
    }
    found.push(word);
  }
  return found;
}

/** A command's arguments: from `start` to the first `|`, `;` or `}` outside quotes. */
function argumentsFrom(line: string, start: number): string {
  let quote: string | null = null;
  for (let i = start; i < line.length; i += 1) {
    const c = line[i];
    if (quote !== null) {
      if (c === quote) quote = null;
    } else if (c === "'" || c === '"') quote = c;
    else if (c === '|' || c === ';' || c === '}') return line.slice(start, i);
  }
  return line.slice(start);
}

/** `$Name = 'literal'` and `$Name = <command>` assignments in a block, by variable. */
function assignments(code: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const line of code.split('\n').map(withoutComment)) {
    for (const statement of line.split(/;\s*/)) {
      const match = /^\s*(\$[A-Za-z][A-Za-z0-9]*) = (.+?)\s*$/.exec(statement);
      if (match?.[1] !== undefined && match[2] !== undefined) found.set(match[1], match[2]);
    }
  }
  return found;
}

/** The env file template: each `"KEY=VALUE"` line of the block that writes rampart.env. */
function envTemplate(blocks: Block[]): { block: Block; entries: Map<string, string> } {
  const writers = blocks.filter((b) => /^\s*"RAMPART_INSTALL_PG_PASSWORD=/m.test(b.code));
  expect(
    writers.map((b) => b.at),
    'one block writes the env file',
  ).toHaveLength(1);
  const block = writers[0] ?? { at: '?', code: '' };
  const entries = new Map<string, string>();
  for (const match of block.code.matchAll(/^\s*"([A-Z][A-Z0-9_]*)=([^"]*)"\s*$/gm)) {
    expect(entries.has(match[1] ?? ''), `${match[1] ?? ''} twice`).toBe(false);
    entries.set(match[1] ?? '', match[2] ?? '');
  }
  return { block, entries };
}

/** The one line that loads the env file into a window, wherever it is given. */
function envLines(blocks: Block[]): string[] {
  return codeLines(blocks)
    .map(({ line }) => line.trim())
    .filter((line) => line.includes('rampart.env') && line.includes('Set-Item'));
}

interface Compose {
  services?: Record<string, { environment?: Record<string, unknown>; command?: string[] }>;
}

describe('the runbook and the IT appendix', () => {
  it("the runbook's commands match the install file and the tool", () => {
    const runbook = read(RUNBOOK);
    const blocks = allBlocks();
    const lines = codeLines(blocks);

    // The runbook's eleven sections, in order.
    const headings = [...runbook.matchAll(/^## (\d+\. .+)$/gm)].map((m) => m[1]);
    expect(headings).toEqual([...SECTIONS]);

    // Every docker compose command names the install file and the env file's prefix, and none
    // deletes a volume: no `down -v`, no `docker volume rm` or prune.
    const compose = lines.filter(({ line }) => line.includes('docker compose'));
    expect(compose.length).toBeGreaterThan(5);
    for (const { at, line } of compose) {
      for (const match of line.matchAll(/docker compose/g)) {
        expect(line.slice(match.index), at).toMatch(new RegExp(`^${escape(COMPOSE)}`));
      }
    }
    for (const { at, line } of lines) {
      const code = outsideQuotes(line);
      expect(code, at).not.toMatch(/\bdown\b.*(\s-v\b|--volumes)/);
      expect(code, at).not.toMatch(/docker\s+(volume\s+(rm|prune)|system\s+prune|rm\b)/);
      expect(code, at).not.toMatch(/\bcompose\b.*\s(rm|down)\b.*\s-v\b/);
    }

    // Each run of the tool parses with its own parseArgs, once the folders are put in, and the
    // migration reads the very files the rollback serves.
    const runs = lines.flatMap(({ at, line }) => {
      const start = line.indexOf('corepack pnpm migrate:sqlite-to-postgres');
      if (start === -1) return [];
      const text = argumentsFrom(line, start + 'corepack pnpm migrate:sqlite-to-postgres'.length);
      return [{ at, args: parseArgs(words(text, EXAMPLE)) }];
    });
    expect(runs.map((r) => r.args.kind)).toContain('run');
    const parsed = runs.map(({ at, args }) => {
      expect(args, at).not.toHaveProperty('kind', 'error');
      return args;
    });
    const real = parsed.flatMap((args) => (args.kind === 'run' ? [args] : []));
    expect(real.map((args) => args.check).sort()).toEqual([false, true]);
    const rollback = section(runbook, '11. Rollback').body;
    const served = (name: string) => {
      const match = new RegExp(`\\$env:${name} = (".*")`).exec(rollback);
      expect(match, `the rollback's ${name}`).not.toBeNull();
      return normalize(words(match?.[1] ?? '', EXAMPLE)[0] ?? '');
    };
    for (const args of real) {
      expect(args.sqlite).toBe(served('DATABASE_PATH'));
      expect(args.files).toBe(served('STORAGE_PATH'));
    }

    // The env file template: the contract's settings, each once, and no LOG_LEVEL (the startup
    // lines are info). DATABASE_URL and S3_ENDPOINT use the template's own port and secret
    // variables, so the app reaches the services compose starts from the same file.
    const { block, entries } = envTemplate(blocks);
    expect([...entries.keys()].sort()).toEqual([...ENV_KEYS].sort());
    const set = assignments(block.code);
    const variable = (key: string) => {
      const value = entries.get(key) ?? '';
      expect(value, key).toMatch(/^\$[A-Za-z][A-Za-z0-9]*$/);
      return value;
    };
    const pgPassword = variable('RAMPART_INSTALL_PG_PASSWORD');
    const s3Secret = variable('RAMPART_INSTALL_S3_SECRET');
    const pgPort = variable('RAMPART_INSTALL_PG_PORT');
    const s3Port = variable('RAMPART_INSTALL_S3_PORT');
    expect(pgPassword).not.toBe(s3Secret);
    expect(set.get(pgPassword)).toBe(SECRET_COMMAND);
    expect(set.get(s3Secret)).toBe(SECRET_COMMAND);
    expect(set.get(pgPort)).toBe("'3801'");
    expect(set.get(s3Port)).toBe("'3802'");
    expect(set.get(variable('WEB_PORT'))).toBe("'3800'");
    expect(set.get(variable('RAMPART_INSTALL_VOLUME_PREFIX'))).toBe("'rampart-install'");

    const installCompose = parse(read('docker-compose.install.yml')) as Compose;
    const pgEnv = installCompose.services?.postgres?.environment ?? {};
    const s3Env = installCompose.services?.rustfs?.environment ?? {};
    const bucket = /rc bucket create local\/([a-z0-9.-]+) /.exec(
      (installCompose.services?.['rustfs-init']?.command ?? []).join('\n'),
    )?.[1];
    expect(entries.get('DATABASE_URL')).toBe(
      `postgres://${String(pgEnv.POSTGRES_USER)}:${pgPassword}@127.0.0.1:${pgPort}/${String(pgEnv.POSTGRES_DB)}`,
    );
    expect(entries.get('S3_ENDPOINT')).toBe(`http://127.0.0.1:${s3Port}`);
    expect(entries.get('S3_SECRET_ACCESS_KEY')).toBe(s3Secret);
    expect(entries.get('S3_ACCESS_KEY_ID')).toBe(String(s3Env.RUSTFS_ACCESS_KEY));
    expect(entries.get('S3_REGION')).toBe(String(s3Env.RUSTFS_REGION));
    expect(entries.get('S3_BUCKET')).toBe(bucket);
    expect(entries.has('LOG_LEVEL')).toBe(false);

    // Every variable the install file requires is in the template.
    const required = new Set(
      [...read('docker-compose.install.yml').matchAll(/\$\{([A-Z][A-Z0-9_]*):\?/g)].map(
        (m) => m[1],
      ),
    );
    for (const name of required) expect(entries.has(name ?? ''), name).toBe(true);

    // The key the migration proves is the key the rollback serves, with forward slashes.
    const keyPath = entries.get('SECRET_KEY_PATH') ?? '';
    const slashes = /^(\$[A-Za-z][A-Za-z0-9]*)\/apps\/api\/data\/rampart-secret\.key$/.exec(
      keyPath,
    );
    expect(slashes, 'SECRET_KEY_PATH').not.toBeNull();
    expect(set.get(slashes?.[1] ?? '')).toBe("$Repo -replace '\\\\', '/'");
    expect(served('SECRET_KEY_PATH').replace(/\\/g, '/')).toBe(
      `${EXAMPLE.$Repo.replace(/\\/g, '/')}/apps/api/data/rampart-secret.key`,
    );

    // It is written once, as ASCII, and never over an existing file; one line loads it, the same
    // everywhere it is given.
    expect(block.code).toContain('-Encoding ascii');
    expect(block.code).toMatch(/if \(Test-Path "\$Install\\rampart\.env"\) \{ /);
    expect(new Set(envLines(blocks)).size).toBe(1);

    // The rollback starts the tagged SQLite build, from its own worktree, on the untouched files.
    expect(rollback).toContain('git -C $Repo worktree add $OldBuild rampart-sqlite-final');
    expect(rollback).toContain('node dist/server.js');

    // It serves where the install served: an install may use another port (step 2), so each
    // rollback block that needs the port reads WEB_PORT from the install's env file, and no block
    // names a port of its own. A fixed 3800 would call a still-running new app on another port
    // "stopped", and start the old app beside it.
    const rollbackBlocks = powershellBlocks(RUNBOOK, rollback);
    const fixedPorts = codeLines(rollbackBlocks).filter(({ line }) =>
      /(^|[^0-9])3[0-9]{3}([^0-9]|$)/.test(line),
    );
    expect(fixedPorts.map(({ at, line }) => `${at}: ${line}`)).toEqual([]);
    const readsWebPort = (code: string) =>
      code.includes('rampart.env') && code.includes("'^WEB_PORT=[0-9]+$'");
    const freeCheck = rollbackBlocks.find((b) => b.code.includes('Get-NetTCPConnection'));
    const oldApp = rollbackBlocks.find((b) => b.code.includes('node dist/server.js'));
    expect(freeCheck !== undefined && readsWebPort(freeCheck.code)).toBe(true);
    expect(freeCheck?.code).toContain('-LocalPort $WebPort ');
    expect(oldApp !== undefined && readsWebPort(oldApp.code)).toBe(true);
    expect(oldApp?.code).toContain('$env:API_PORT = $WebPort');
  });

  it('the commands never delete data, and are Windows PowerShell 5.1', () => {
    for (const { at, line } of codeLines(allBlocks())) {
      const code = outsideQuotes(line);
      // The only thing a command may delete is the tool's own temp copy after a killed run.
      if (/(^|[|;{]\s*)(Remove-Item|Clear-Content|rm|rmdir|rd|del|erase|ri)\b/i.test(code.trim())) {
        expect(line, at).toContain('rampart-migrate-');
      }
      // Nothing forces over an existing file, folder or container.
      expect(code, at).not.toMatch(/\s--?force\b/i);
      // Windows PowerShell 5.1 has no && or || and no ?? or ?., and a trailing backtick breaks
      // when a line is pasted with a space after it.
      expect(code, at).not.toMatch(/&&|\|\||\?\?|\?\./);
      expect(line, at).not.toMatch(/`\s*$/);
      // Plain ASCII, so nothing changes between the page, the clipboard and the window.
      for (let i = 0; i < line.length; i += 1) {
        const char = line.charCodeAt(i);
        expect(char >= 0x20 && char <= 0x7e, `${at}: character ${String(char)}`).toBe(true);
      }
    }
  });

  const shell = powershell();

  it.runIf(shell !== null)('every block parses in PowerShell', { timeout: 120_000 }, () => {
    const dir = tempDir('runbook-parse');
    try {
      const file = join(dir, 'blocks.json');
      writeFileSync(file, JSON.stringify(allBlocks()), 'utf8');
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

  it.runIf(shell !== null)(
    'the env file block writes fresh secrets without showing them, once; one line loads it',
    { timeout: 120_000 },
    () => {
      const dir = tempDir('runbook-env');
      try {
        const blocks = allBlocks();
        const writer = envTemplate(blocks).block.code;
        const [envLine] = envLines(blocks);
        const repo = join(dir, 'Fun_Thinking');
        const install = join(dir, 'Rampart-install');
        const prelude = [
          `$Repo = '${repo}'`,
          `$Install = '${install}'`,
          'New-Item -ItemType Directory -Path $Install | Out-Null',
        ];
        const run = (lines: string[]) =>
          spawnSync(shell ?? '', ['-NoProfile', '-NonInteractive', '-Command', lines.join('\n')], {
            encoding: 'utf8',
          });

        // First run: it writes the file and says so, and shows neither secret.
        const first = run([...prelude, writer]);
        expect(first.status, first.stderr).toBe(0);
        const bytes = readFileSync(join(install, 'rampart.env'));
        expect([...bytes].every((byte) => byte < 0x80)).toBe(true);
        const text = bytes.toString('latin1');
        const lines = text.split(/\r?\n/).filter((line) => line !== '');
        expect(lines.map((line) => line.split('=')[0])).toEqual([...ENV_KEYS]);
        const value = (key: string) =>
          lines.find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1) ?? '';
        const pgPassword = value('RAMPART_INSTALL_PG_PASSWORD');
        const s3Secret = value('RAMPART_INSTALL_S3_SECRET');
        expect(pgPassword).toMatch(/^[0-9a-f]{48}$/);
        expect(s3Secret).toMatch(/^[0-9a-f]{48}$/);
        expect(pgPassword).not.toBe(s3Secret);
        expect(value('DATABASE_URL')).toBe(
          `postgres://rampart:${pgPassword}@127.0.0.1:3801/rampart`,
        );
        expect(value('S3_SECRET_ACCESS_KEY')).toBe(s3Secret);
        expect(value('SECRET_KEY_PATH')).toBe(
          `${repo.replace(/\\/g, '/')}/apps/api/data/rampart-secret.key`,
        );
        expect(first.stdout).toMatch(/^OK: /m);
        for (const secret of [pgPassword, s3Secret]) {
          expect(first.stdout).not.toContain(secret);
          expect(first.stderr).not.toContain(secret);
        }

        // Second run: it refuses, and the file keeps its secrets.
        const second = run([...prelude.slice(0, 2), writer]);
        expect(second.stdout).toMatch(/^STOP: /m);
        expect(readFileSync(join(install, 'rampart.env'))).toEqual(bytes);

        // The one line loads every setting into the window, values intact.
        const loaded = run([
          ...prelude.slice(0, 2),
          envLine ?? '',
          `@(${ENV_KEYS.map((key) => `'${key}'`).join(', ')}) | ForEach-Object { $_ + '=' + [Environment]::GetEnvironmentVariable($_) }`,
        ]);
        expect(loaded.status, loaded.stderr).toBe(0);
        expect(loaded.stdout.split(/\r?\n/).filter((line) => line !== '')).toEqual(lines);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

/** A literal string as a regular expression. */
function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The PowerShell to check the blocks with: Windows PowerShell 5.1 on Windows, which is what the
 * runbook is for, else pwsh when it is installed. CI must have one, so a missing shell fails there.
 */
function powershell(): string | null {
  const candidate = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
  const probe = spawnSync(candidate, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], {
    encoding: 'utf8',
  });
  if (probe.status === 0) return candidate;
  if (process.env.CI === 'true') throw new Error(`CI needs ${candidate} for the runbook's checks`);
  return null;
}
