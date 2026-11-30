// The trial Setup.exe (installer/inno/Rampart.iss) and its service (installer/trial/).
//
// The script and service file checks and hold.mjs's own checks run everywhere (hold.mjs's on
// Windows only). The install checks run Setup.exe for real: they install a Windows service, so
// they run only on a CI windows runner (CI=true, RUNNER_OS=Windows) with RAMPART_TRIAL_SETUP set
// to the folder build-setup.ts wrote Rampart-Setup-1.exe and Rampart-Setup-2.exe into, version 2
// built with the default data folder {commonappdata}\RampartTrialOther. With RAMPART_TRIAL_SETUP
// set anywhere else they fail before anything runs: nothing installs on a developer's machine.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkKeyFileLocked, currentAccountSid } from '../../apps/api/src/security/key-acl.ts';
import { MARKER, MARKER_TEXT } from '../../installer/assemble.ts';
import {
  BUILD_SETUP_USAGE,
  runBuildSetup,
  type BuildSetupOptions,
} from '../../installer/build-setup.ts';

const root = join(import.meta.dirname, '..', '..');
const scriptPath = join(root, 'installer', 'inno', 'Rampart.iss');
const serviceFilePath = join(root, 'installer', 'trial', 'RampartTrial.xml');
const holdPath = join(root, 'installer', 'trial', 'hold.mjs');

/** Every Rampart Setup carries this AppId; a new one would install beside, not upgrade. */
const APP_ID = '0EF8D47F-2113-40E7-B2A4-0D0F1CD968CF';
const SERVICE = 'RampartTrial';
const ACCOUNT = `NT SERVICE\\${SERVICE}`;
const TRIAL_PORT = 3271;
/** Version 2's default data folder, which the upgrade must not use (pod-ci.yml's package job). */
const OTHER_DATA_DIR_NAME = 'RampartTrialOther';
const REFUSAL = 'refusing to install outside CI';

// ---------------------------------------------------------------------------------------------
// The script, read as Inno Setup reads it.

/** Each `[Section]`'s lines, without blank lines, `;` comments and preprocessor lines. */
function sections(text: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  let current = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const header = /^\[(\w+)\]$/.exec(line);
    if (header !== null) {
      current = header[1]?.toLowerCase() ?? '';
      found.set(current, []);
      continue;
    }
    if (current === 'code') {
      found.get(current)?.push(raw);
      continue;
    }
    if (line === '' || line.startsWith(';') || line.startsWith('#')) continue;
    found.get(current)?.push(line);
  }
  return found;
}

function section(text: string, name: string): string[] {
  const lines = sections(text).get(name.toLowerCase());
  expect(lines, `[${name}]`).toBeDefined();
  return lines ?? [];
}

/** `[Setup]`'s directives by lowercase name. */
function directives(text: string): Map<string, string> {
  return new Map(
    section(text, 'Setup').map((line) => {
      const at = line.indexOf('=');
      return [line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()];
    }),
  );
}

/** One entry line's parameters (`Name: "a"; Flags: b c`), by lowercase name, unquoted. */
function parameters(line: string): Map<string, string> {
  const found = new Map<string, string>();
  let at = 0;
  while (at < line.length) {
    const colon = line.indexOf(':', at);
    if (colon < 0) break;
    const name = line.slice(at, colon).trim().toLowerCase();
    let rest = colon + 1;
    while (line[rest] === ' ') rest++;
    let value = '';
    if (line[rest] === '"') {
      rest++;
      for (; rest < line.length; rest++) {
        if (line[rest] === '"' && line[rest + 1] === '"') {
          value += '"';
          rest++;
        } else if (line[rest] === '"') {
          rest++;
          break;
        } else value += line.charAt(rest);
      }
      const semi = line.indexOf(';', rest);
      at = semi < 0 ? line.length : semi + 1;
    } else {
      const semi = line.indexOf(';', rest);
      value = line.slice(rest, semi < 0 ? line.length : semi).trim();
      at = semi < 0 ? line.length : semi + 1;
    }
    found.set(name, value);
  }
  return found;
}

function entries(text: string, name: string): Map<string, string>[] {
  return section(text, name).map(parameters);
}

const flags = (entry: Map<string, string>) =>
  (entry.get('flags') ?? '').toLowerCase().split(/\s+/).filter(Boolean);

/** A Pascal routine's text, from its header to the next routine. */
function routine(code: string, name: string): string {
  const start = new RegExp(`^(?:procedure|function)\\s+${name}\\b`, 'im').exec(code);
  expect(start, `routine ${name}`).not.toBeNull();
  const from = start?.index ?? 0;
  const next = /^(?:procedure|function)\s+\w+/im.exec(code.slice(from + 1));
  return code.slice(from, next === null ? code.length : from + 1 + next.index);
}

describe('the trial Setup script', () => {
  it('the script keeps data and upgrades by one AppId', () => {
    const text = readFileSync(scriptPath, 'utf8');
    const setup = directives(text);
    // `{{` is a literal brace: the AppId is the GUID itself, the same in every build.
    expect(setup.get('appid')).toBe(`{{${APP_ID}}`);
    expect(setup.get('appversion')).toBe('{#AppVersion}');
    expect(setup.get('outputbasefilename')).toBe('Rampart-Setup-{#AppVersion}');
    expect(setup.get('privilegesrequired')).toBe('admin');
    expect(setup.has('privilegesrequiredoverridesallowed')).toBe(false);
    expect(setup.get('architecturesallowed')).toBe('x64os');
    expect(setup.get('architecturesinstallin64bitmode')).toBe('x64os');
    expect(setup.get('minversion')).toBe('10.0.17763');
    expect(setup.get('defaultdirname')).toBe('{autopf}\\Rampart');
    // An upgrade finds the program folder and the uninstall entry of the install before it.
    for (const name of ['usepreviousappdir', 'uninstallable', 'createuninstallregkey']) {
      expect(setup.get(name) ?? 'yes', name).toBe('yes');
    }
    // The version is required; the default data folder can be given, and is ProgramData's.
    expect(text).toMatch(/^#ifndef AppVersion\r?\n\s*#error /m);
    expect(text).toMatch(
      /^#ifndef DefaultDataDir\r?\n\s*#define DefaultDataDir "\{commonappdata\}\\Rampart"\r?\n#endif/m,
    );

    // The recorded data folder: one value, in the 64-bit view, kept when uninstalling.
    const recorded = entries(text, 'Registry').filter(
      (entry) => entry.get('valuename') === 'DataDir',
    );
    expect(recorded).toHaveLength(1);
    const [value] = recorded;
    expect(value?.get('root')).toBe('HKLM64');
    expect(value?.get('subkey')).toBe('SOFTWARE\\Rampart');
    expect(value?.get('valuetype')).toBe('string');
    expect(value?.get('valuedata')).toBe('{code:DataDir}');
    expect(
      flags(value ?? new Map<string, string>()).filter((flag) => flag.startsWith('uninsdelete')),
    ).toEqual([]);

    // The data folder and everything Setup makes in it are never uninstalled or deleted.
    const dirs = entries(text, 'Dirs');
    const inData = dirs.filter((entry) => entry.get('name')?.startsWith('{code:DataDir}'));
    expect(inData.map((entry) => entry.get('name'))).toContain('{code:DataDir}');
    for (const entry of inData)
      expect(flags(entry), entry.get('name')).toContain('uninsneveruninstall');
    const deletes = [
      ...(sections(text).get('uninstalldelete') ?? []),
      ...(sections(text).get('installdelete') ?? []),
    ];
    for (const entry of deletes.map(parameters)) {
      expect(entry.get('name'), 'deletes nothing in the data folder').not.toMatch(/DataDir/i);
    }

    // DataDir prefers the recorded value to this build's default.
    const code = section(text, 'Code').join('\n');
    const dataDir = routine(code, 'DataDir');
    const reads = dataDir.search(/RegQueryStringValue\(HKLM64,\s*RampartKey,\s*'DataDir'/);
    const falls = dataDir.indexOf("ExpandConstant('{#DefaultDataDir}')");
    expect(reads).toBeGreaterThan(0);
    expect(code).toMatch(/RampartKey\s*=\s*'SOFTWARE\\Rampart';/);
    expect(falls).toBeGreaterThan(reads);

    // install.json: written only after the check that it isn't there, and left as it is if so.
    const write = routine(code, 'WriteInstallFile');
    const guard = /if\s+FileExists\(Path\)\s+then\s+begin[^]*?Exit;[^]*?end;/i.exec(write);
    expect(guard, 'an existing install.json is kept').not.toBeNull();
    const saves = write.search(/SaveStringsToUTF8File(?:WithoutBOM)?\(Path,/);
    expect(saves).toBeGreaterThan((guard?.index ?? 0) + (guard?.[0].length ?? 0));
    expect(write).toContain(`'{ "schema": 1, "dataDir": ' + JsonString(DataDir('')) + ' }'`);
    expect(write).toMatch(/Path := AddBackslash\(DataDir\(''\)\) \+ 'config\\install\.json';/);

    // The service is stopped before files are replaced, and set up after them.
    expect(routine(code, 'PrepareToInstall')).toContain("RunTool(TrialExe, 'stopwait')");
    expect(value?.get('afterinstall')).toBe('SetUpTrial');
    const uninstall = routine(code, 'CurUninstallStepChanged');
    expect(uninstall).toMatch(/stopwait[^]*'uninstall'/);
  });

  it('installs the folder and the trial service beside it', () => {
    const text = readFileSync(scriptPath, 'utf8');
    const files = entries(text, 'Files').map((entry) => [
      entry.get('source'),
      entry.get('destdir'),
      entry.get('destname') ?? null,
    ]);
    expect(files).toEqual([
      ['{#AppFolder}\\*', '{app}', null],
      ['{#AppFolder}\\winsw\\WinSW-x64.exe', '{app}\\trial', 'RampartTrial.exe'],
      ['..\\trial\\hold.mjs', '{app}\\trial', null],
      ['..\\trial\\RampartTrial.xml', '{app}\\trial', null],
    ]);
    for (const entry of entries(text, 'Files')) expect(flags(entry)).toContain('ignoreversion');
    expect(text).toMatch(/#define AppFolder AddBackslash\(SourcePath\) \+ "\.\.\\out\\Rampart"/);

    // The service file: the folder's node.exe on hold.mjs, as the virtual account, no password.
    const xml = readFileSync(serviceFilePath, 'utf8');
    const element = (name: string) =>
      new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1]?.trim() ?? null;
    expect(element('id')).toBe(SERVICE);
    expect(element('executable')).toBe('%BASE%\\..\\node\\node.exe');
    expect(element('arguments')).toBe(
      `"%BASE%\\hold.mjs" --version @VERSION@ --port ${String(TRIAL_PORT)} --hold "%BASE%\\hold.mjs" --app "%BASE%\\.." --work "%BASE%\\work"`,
    );
    expect(element('domain')).toBe('NT SERVICE');
    expect(element('user')).toBe(SERVICE);
    expect(xml).not.toMatch(/<password>|<allowservicelogon>/);
    // A temp folder the account can write (icacls /save needs one), and logs beside it.
    expect(xml).toContain('<env name="TEMP" value="%BASE%\\work\\temp" />');
    expect(xml).toContain('<env name="TMP" value="%BASE%\\work\\temp" />');
    expect(element('logpath')).toBe('%BASE%\\work\\logs');
    expect(xml.match(/@VERSION@/g)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// The guard.

/**
 * The folder of Setup.exe files to install, or null to skip: only a CI windows runner may
 * install. RAMPART_TRIAL_SETUP set anywhere else is an error, not a skip.
 */
function trialSetupDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  const dir = env.RAMPART_TRIAL_SETUP ?? '';
  if (dir === '') return null;
  if (env.CI !== 'true' || env.RUNNER_OS !== 'Windows' || platform !== 'win32') {
    throw new Error(
      `RAMPART_TRIAL_SETUP is set, but this isn't a CI windows runner (CI=true and ` +
        `RUNNER_OS=Windows): ${REFUSAL}, since Setup.exe installs a Windows service`,
    );
  }
  return dir;
}

describe('the install guard', () => {
  it('the install checks refuse to run outside CI', { timeout: 120_000 }, () => {
    const ci = { CI: 'true', RUNNER_OS: 'Windows' };
    expect(trialSetupDir({}, 'win32')).toBeNull();
    expect(trialSetupDir(ci, 'win32')).toBeNull();
    expect(trialSetupDir({ ...ci, RAMPART_TRIAL_SETUP: 'C:\\s' }, 'win32')).toBe('C:\\s');
    for (const [env, platform] of [
      [{ RAMPART_TRIAL_SETUP: 'C:\\s' }, 'win32'],
      [{ RAMPART_TRIAL_SETUP: 'C:\\s', CI: 'true' }, 'win32'],
      [{ RAMPART_TRIAL_SETUP: 'C:\\s', RUNNER_OS: 'Windows' }, 'win32'],
      [{ RAMPART_TRIAL_SETUP: 'C:\\s', CI: '1', RUNNER_OS: 'Windows' }, 'win32'],
      [{ RAMPART_TRIAL_SETUP: 'C:\\s', CI: 'true', RUNNER_OS: 'Linux' }, 'win32'],
      [{ RAMPART_TRIAL_SETUP: 'C:\\s', ...ci }, 'linux'],
    ] as const) {
      expect(() => trialSetupDir(env, platform), JSON.stringify(env)).toThrow(REFUSAL);
    }

    // And as vitest runs this file: with RAMPART_TRIAL_SETUP set and no CI, the install checks
    // fail before any of them runs. The folder holds no Setup.exe, so one that ran would fail
    // another way.
    const fake = mkdtempSync(join(tmpdir(), 'rampart-trial-guard-'));
    try {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          ([name]) => !/^(CI|RUNNER_OS|GITHUB_ACTIONS)$/i.test(name) && !/^VITEST/i.test(name),
        ),
      );
      const child = spawnSync(
        process.execPath,
        [
          join(root, 'node_modules', 'vitest', 'vitest.mjs'),
          'run',
          '--project',
          'repo',
          'tests/repo/installer-trial.test.ts',
          '-t',
          'trial Setup.exe on a CI runner',
        ],
        {
          cwd: root,
          env: { ...env, RAMPART_TRIAL_SETUP: fake, NO_COLOR: '1' },
          encoding: 'utf8',
          timeout: 110_000,
        },
      );
      const output = `${child.stdout}${child.stderr}`;
      expect(child.status, output).not.toBe(0);
      expect(output).toContain(REFUSAL);
      expect(output).not.toMatch(/ENOENT|Rampart-Setup-1\.exe/);
      expect(readdirSync(fake)).toEqual([]);
    } finally {
      rmSync(fake, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// hold.mjs, run by this machine's node as the account running the tests.

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `rampart-trial-${label}-`));
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** Starts hold.mjs; resolves with its port once it says it listens. */
function spawnHold(args: string[]) {
  return spawn(process.execPath, [holdPath, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
}

async function startHold(
  args: string[],
): Promise<{ port: number; child: ReturnType<typeof spawnHold> }> {
  const child = spawnHold(args);
  const exited = new Promise<void>((done) => {
    child.once('exit', () => {
      done();
    });
  });
  cleanups.push(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await exited;
    }
  });
  let output = '';
  const port = await new Promise<number>((done, fail) => {
    const timer = setTimeout(() => {
      fail(new Error(`hold.mjs never listened: ${output}`));
    }, 30_000);
    const read = (chunk: Buffer) => {
      output += chunk.toString('utf8');
      const match = /listening on 127\.0\.0\.1:(\d+)/.exec(output);
      if (match !== null) {
        clearTimeout(timer);
        done(Number(match[1]));
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('exit', (code) => {
      clearTimeout(timer);
      fail(new Error(`hold.mjs exited ${String(code)}: ${output}`));
    });
  });
  return { port, child };
}

async function getJson(port: number, path: string): Promise<Record<string, unknown>> {
  const response = await fetch(`http://127.0.0.1:${String(port)}${path}`, {
    signal: AbortSignal.timeout(90_000),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

function whoami(): { name: string; sid: string } {
  const out = spawnSync(
    win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe'),
    ['/user', '/fo', 'csv', '/nh'],
    { encoding: 'utf8' },
  ).stdout;
  const match = /^"(.*)","(S-1-[\d-]+)"/.exec(out.trim());
  return { name: match?.[1] ?? '', sid: match?.[2] ?? '' };
}

describe.skipIf(process.platform !== 'win32')('the trial service program', () => {
  it('refuses arguments it does not know', { timeout: 60_000 }, () => {
    for (const args of [
      [],
      ['--version', '1', '--hold', 'x', '--app', 'y'],
      ['--version', '1;2', '--hold', 'x', '--app', 'y', '--work', 'z'],
      ['--version', '1', '--hold', 'x', '--app', 'y', '--work', 'z', '--port', '70000'],
      ['--version', '1', '--hold', 'x', '--app', 'y', '--work', 'z', '--shell', 'cmd'],
    ]) {
      const result = spawnSync(process.execPath, [holdPath, ...args], { encoding: 'utf8' });
      expect(result.status, args.join(' ')).toBe(1);
      expect(result.stderr).toContain('usage: node hold.mjs');
    }
  });

  it('answers its version and account and holds its file', { timeout: 60_000 }, async () => {
    const dir = tempDir('hold');
    const held = join(dir, 'held.txt');
    writeFileSync(held, 'held');
    const { port, child } = await startHold([
      '--version',
      '7.1',
      '--port',
      '0',
      '--hold',
      held,
      '--app',
      dir,
      '--work',
      dir,
    ]);
    const answer = await getJson(port, '/');
    const me = whoami();
    expect(answer).toEqual({
      service: SERVICE,
      version: '7.1',
      account: me.name,
      sid: me.sid,
      pid: child.pid,
    });
    // Held exclusively: not even a reader gets in, so neither does Setup.
    expect(() => readFileSync(held)).toThrow(/EBUSY|EPERM/);
    expect(() => {
      rmSync(held);
    }).toThrow(/EBUSY|EPERM/);
    child.kill();
    await new Promise((done) => child.once('exit', done));
    expect(readFileSync(held, 'utf8')).toBe('held');
  });

  // The installed start as the account hold.mjs runs as: this one here, the virtual account on
  // the runner (the install checks below). Needs the app folder.
  it.skipIf((process.env.RAMPART_PACKAGE_DIR ?? '') === '')(
    'runs the installed start up to the database as its own account',
    { timeout: 120_000 },
    async () => {
      const work = tempDir('work');
      const held = join(work, 'held.txt');
      writeFileSync(held, 'held');
      const { port } = await startHold([
        '--version',
        '1',
        '--port',
        '0',
        '--hold',
        held,
        '--app',
        process.env.RAMPART_PACKAGE_DIR ?? '',
        '--work',
        work,
      ]);
      const result = await getJson(port, '/installed-start');
      expectStartedUpToTheDatabase(result);
      expect(checkKeyFileLocked(String(result.keyFile))).toEqual({ ok: true });
    },
  );
});

/**
 * The installed start got past the data folder, the key and the file store, and stopped at the
 * database's password file: hold.mjs's scratch data folder has none (Setup's data step makes it).
 */
function expectStartedUpToTheDatabase(result: Record<string, unknown>): void {
  const report = JSON.stringify(result, null, 2);
  expect(result.exitCode, report).toBe(1);
  const lines = (result.lines ?? []) as Record<string, unknown>[];
  const messages = lines.map((line) => line.msg);
  // `file store opened` comes after the key is made, locked and checked (installed-start.ts).
  expect(messages, report).toContain('file store opened');
  expect(messages, report).toContain('api failed to start');
  const fatal = JSON.stringify(lines.find((line) => line.msg === 'api failed to start'));
  // Its one rule: the password file, missing, named by its path; no earlier rule broke.
  expect(fatal, report).toContain('installed-database-password: the database password file ');
  expect(fatal, report).toContain('database-password does not exist');
  expect(fatal, report).not.toMatch(
    /installed-(?:data-dir|key-unreadable|key-not-locked|file-store)|SecretKeyFileError|KeyLockError/,
  );
  expect(result.keyExists, report).toBe(true);
}

// ---------------------------------------------------------------------------------------------
// build-setup.ts, with a stand-in for the compiler and the Inno Setup installer.

interface Ran {
  file: string;
  args: string[];
}

/** A repo-shaped temp folder: the script, an assembled folder and a verified Inno installer. */
function fakeRepo(options: { marker?: boolean; innoBytes?: string } = {}) {
  const repo = tempDir('build');
  const innoBytes = options.innoBytes ?? 'the inno setup installer';
  const sha = createHash('sha256').update(innoBytes).digest('hex');
  const components = [
    {
      name: 'innosetup',
      version: '6.7.4',
      url: 'https://github.com/jrsoftware/issrc/releases/download/is-6_7_4/innosetup-6.7.4.exe',
      sha256: createHash('sha256').update('the inno setup installer').digest('hex'),
      bytes: 24,
      kind: 'file',
      licence: 'InnoSetup',
    },
  ];
  const at = (...parts: string[]) => join(repo, ...parts);
  const write = (path: string, text: string) => {
    rmSync(path, { force: true });
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
  };
  write(at('installer', 'components.json'), JSON.stringify(components));
  write(at('installer', 'inno', 'Rampart.iss'), '; script');
  write(at('installer', '.cache', 'innosetup', 'innosetup-6.7.4.exe'), innoBytes);
  write(at('installer', '.cache', 'innosetup', '.verified'), `${sha}\n`);
  write(at('installer', 'out', 'Rampart', 'MANIFEST.sha256'), '');
  if (options.marker ?? true) {
    write(at('installer', 'out', 'Rampart', MARKER), MARKER_TEXT);
  }
  const ran: Ran[] = [];
  const lines: string[] = [];
  const buildOptions: BuildSetupOptions = {
    scriptPath: at('installer', 'inno', 'Rampart.iss'),
    componentsPath: at('installer', 'components.json'),
    cacheDir: at('installer', '.cache'),
    outDir: at('installer', 'out'),
    run: (file, args) => {
      ran.push({ file, args: [...args] });
      // The compiler writes the Setup.exe /O and /DAppVersion name; the installer, ISCC.exe.
      const out = args.find((arg) => arg.startsWith('/O'))?.slice(2);
      const version = args.find((arg) => arg.startsWith('/DAppVersion='))?.split('=')[1];
      if (out !== undefined && version !== undefined) {
        write(join(out, `Rampart-Setup-${version}.exe`), `setup ${version}`);
      }
      const dir = args.find((arg) => arg.startsWith('/DIR='))?.slice('/DIR='.length);
      if (dir !== undefined) write(join(dir, 'ISCC.exe'), 'iscc');
      return { status: 0 };
    },
    log: (line) => lines.push(line),
  };
  return { repo, at, ran, lines, buildOptions };
}

describe('build-setup.ts', () => {
  it('builds Setup.exe at a version and writes its SHA-256', async () => {
    const repo = fakeRepo();
    expect(await runBuildSetup(['--install-inno'], repo.buildOptions)).toBe(0);
    const inno = repo.ran[0];
    expect(inno?.file).toBe(repo.at('installer', '.cache', 'innosetup', 'innosetup-6.7.4.exe'));
    // Portable, for this account, silent: no uninstaller, registry entry or file association.
    expect(inno?.args).toEqual([
      '/PORTABLE=1',
      '/CURRENTUSER',
      '/VERYSILENT',
      '/SUPPRESSMSGBOXES',
      '/NORESTART',
      '/NOICONS',
      `/DIR=${repo.at('installer', 'out', 'innosetup')}`,
      `/LOG=${repo.at('installer', 'out', 'innosetup-install.log')}`,
    ]);

    expect(
      await runBuildSetup(
        ['--version', '2', '--default-data-dir', '{commonappdata}\\RampartTrialOther'],
        repo.buildOptions,
      ),
    ).toBe(0);
    const setupDir = repo.at('installer', 'out', 'setup');
    expect(repo.ran[1]).toEqual({
      file: repo.at('installer', 'out', 'innosetup', 'ISCC.exe'),
      args: [
        '/Qp',
        '/DAppVersion=2',
        '/DDefaultDataDir={commonappdata}\\RampartTrialOther',
        `/O${setupDir}`,
        repo.at('installer', 'inno', 'Rampart.iss'),
      ],
    });
    const sum = createHash('sha256').update('setup 2').digest('hex');
    expect(readFileSync(join(setupDir, 'Rampart-Setup-2.exe.sha256'), 'utf8')).toBe(
      `${sum}  Rampart-Setup-2.exe\n`,
    );
    expect(repo.lines.join('\n')).toContain(sum);

    // Without a default data folder, the script's own default stands.
    expect(await runBuildSetup(['--version', '1'], repo.buildOptions)).toBe(0);
    expect(repo.ran[2]?.args).toEqual([
      '/Qp',
      '/DAppVersion=1',
      `/O${setupDir}`,
      repo.at('installer', 'inno', 'Rampart.iss'),
    ]);
    expect(readdirSync(setupDir).sort()).toEqual([
      'Rampart-Setup-1.exe',
      'Rampart-Setup-1.exe.sha256',
      'Rampart-Setup-2.exe',
      'Rampart-Setup-2.exe.sha256',
    ]);
  });

  it('refuses what it would not build safely', async () => {
    for (const args of [
      [],
      ['--version'],
      ['--version', '1;2'],
      ['--version', '1', '--version', '2'],
      ['--version', '1', '--default-data-dir', "{commonappdata}\\it's"],
      ['--version', '1', '--default-data-dir', 'relative\\folder'],
      ['--version', '1', '--default-data-dir', '\\\\server\\share'],
      ['--version', '1', '--define', 'X=1'],
      ['--install-inno', '--version', '1'],
    ]) {
      const repo = fakeRepo();
      expect(await runBuildSetup(args, repo.buildOptions), args.join(' ')).toBe(1);
      expect(repo.lines.join('\n'), args.join(' ')).toContain(BUILD_SETUP_USAGE);
      expect(repo.ran, args.join(' ')).toEqual([]);
    }

    // A folder assemble didn't make, and a compiler that isn't there.
    const unmarked = fakeRepo({ marker: false });
    await runBuildSetup(['--install-inno'], unmarked.buildOptions);
    expect(await runBuildSetup(['--version', '1'], unmarked.buildOptions)).toBe(1);
    expect(unmarked.lines.join('\n')).toContain('installer/assemble.ts');
    expect(unmarked.ran).toHaveLength(1);
    const noCompiler = fakeRepo();
    expect(await runBuildSetup(['--version', '1'], noCompiler.buildOptions)).toBe(1);
    expect(noCompiler.lines.join('\n')).toContain('--install-inno');
    expect(noCompiler.ran).toEqual([]);

    // An Inno Setup installer that isn't the pinned one is never run.
    const swapped = fakeRepo({ innoBytes: 'another installer' });
    expect(await runBuildSetup(['--install-inno'], swapped.buildOptions)).toBe(1);
    expect(swapped.lines.join('\n')).toMatch(/innosetup.*SHA-256/);
    expect(swapped.ran).toEqual([]);

    // A compiler that fails leaves no Setup.exe and no .sha256 behind.
    const failing = fakeRepo();
    await runBuildSetup(['--install-inno'], failing.buildOptions);
    const run = failing.buildOptions.run;
    failing.buildOptions.run = (file, args) => {
      run(file, args);
      return { status: 2 };
    };
    expect(await runBuildSetup(['--version', '1'], failing.buildOptions)).toBe(1);
    expect(failing.lines.join('\n')).toContain('exit code 2');
    expect(readdirSync(failing.at('installer', 'out', 'setup'))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// The install checks: Setup.exe for real, on a CI windows runner only.

const system32 = (tool: string) =>
  win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', tool);
const programDir = win32.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Rampart');
const programData = process.env.ProgramData ?? 'C:\\ProgramData';
const dataDir = win32.join(programData, 'Rampart');
const otherDataDir = win32.join(programData, OTHER_DATA_DIR_NAME);
const uninstallRoot = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
const uninstallKey = `${uninstallRoot}\\{${APP_ID}}_is1`;
const rampartKey = 'HKLM\\SOFTWARE\\Rampart';

function tool(file: string, args: string[], timeout = 60_000) {
  const result = spawnSync(file, args, { encoding: 'utf8', timeout, windowsHide: true });
  return { status: result.status, out: `${result.stdout}${result.stderr}`, error: result.error };
}

/** A registry value from the 64-bit view, or null. */
function regValue(key: string, name: string): string | null {
  const result = tool(system32('reg.exe'), ['query', key, '/v', name, '/reg:64']);
  if (result.status !== 0) return null;
  const line = result.out.split(/\r?\n/).find((each) => each.trim().startsWith(`${name} `));
  return /REG_\w+\s+(.*)$/.exec(line?.trim() ?? '')?.[1] ?? null;
}

/** Every uninstall entry named Rampart, in both registry views. */
function rampartUninstallEntries(): string[] {
  const found: string[] = [];
  for (const view of ['/reg:64', '/reg:32']) {
    const result = tool(system32('reg.exe'), [
      'query',
      uninstallRoot,
      '/s',
      '/v',
      'DisplayName',
      view,
    ]);
    let key = '';
    for (const line of result.out.split(/\r?\n/)) {
      if (line.startsWith('HKEY_')) key = line.trim();
      else if (/^\s+DisplayName\s+REG_SZ\s+Rampart\b/.test(line)) found.push(`${view} ${key}`);
    }
  }
  return found;
}

/** `missing`, `running`, `stopped`, or what sc said otherwise. */
function serviceState(): string {
  const result = tool(system32('sc.exe'), ['query', SERVICE]);
  if (result.status === 1060) return 'missing';
  const state = /STATE\s*:\s*(\d+)/.exec(result.out)?.[1];
  return state === '4'
    ? 'running'
    : state === '1'
      ? 'stopped'
      : `state ${String(state)}: ${result.out}`;
}

function serviceAccount(): string {
  const result = tool(system32('sc.exe'), ['qc', SERVICE]);
  return /SERVICE_START_NAME\s*:\s*(.+)/.exec(result.out)?.[1]?.trim() ?? result.out;
}

/** The SID Windows gives the virtual account NT SERVICE\<name>: S-1-5-80 and SHA-1 of the name. */
function virtualAccountSid(name: string): string {
  const digest = createHash('sha1').update(Buffer.from(name.toUpperCase(), 'utf16le')).digest();
  const parts = [0, 4, 8, 12, 16].map((at) => String(digest.readUInt32LE(at)));
  return `S-1-5-80-${parts.join('-')}`;
}

/** Waits for `check` to hold, up to `ms`; its last answer. */
async function waitFor<T>(check: () => T | Promise<T>, ok: (value: T) => boolean, ms: number) {
  const until = Date.now() + ms;
  let value = await check();
  while (!ok(value) && Date.now() < until) {
    await new Promise((done) => setTimeout(done, 1_000));
    value = await check();
  }
  return value;
}

async function trialAnswer(path = '/'): Promise<Record<string, unknown> | string> {
  try {
    const response = await fetch(`http://127.0.0.1:${String(TRIAL_PORT)}${path}`, {
      signal: AbortSignal.timeout(90_000),
    });
    return (await response.json()) as Record<string, unknown>;
  } catch (error) {
    return String(error);
  }
}

/** The service's own logs, for a failure's message. */
function serviceLogs(): string {
  const logs = win32.join(programDir, 'trial', 'work', 'logs');
  if (!existsSync(logs)) return '(no service logs)';
  return readdirSync(logs)
    .map((name) => {
      try {
        return `--- ${name}\n${readFileSync(win32.join(logs, name), 'utf8').slice(-4_000)}`;
      } catch (error) {
        return `--- ${name}: ${String(error)}`;
      }
    })
    .join('\n');
}

/** Every file under `dir` with its SHA-256, and every folder, sorted. */
function snapshot(dir: string, at = ''): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(win32.join(dir, at), { withFileTypes: true })) {
    const path = at === '' ? entry.name : `${at}\\${entry.name}`;
    if (entry.isDirectory()) found.push(`${path}\\`, ...snapshot(dir, path));
    else {
      const bytes = readFileSync(win32.join(dir, path));
      found.push(`${path} ${createHash('sha256').update(bytes).digest('hex')}`);
    }
  }
  return found.sort();
}

describe('trial Setup.exe on a CI runner', () => {
  // Throws outside a CI windows runner when RAMPART_TRIAL_SETUP is set: the file fails here,
  // before any check below has run anything.
  const setupDir = trialSetupDir(process.env, process.platform);
  if (setupDir === null) {
    it.skip('needs RAMPART_TRIAL_SETUP on a CI windows runner', () => undefined);
    return;
  }
  const logDir = mkdtempSync(join(tmpdir(), 'rampart-trial-logs-'));
  const setupExe = (version: string) => win32.join(setupDir, `Rampart-Setup-${version}.exe`);
  const sentinel = win32.join(dataDir, 'trial-sentinel.txt');
  const installFile = win32.join(dataDir, 'config', 'install.json');
  let runs = 0;

  /** Runs a Setup.exe silently; its exit code and its log. */
  function runSetup(version: string) {
    runs += 1;
    const log = win32.join(logDir, `setup-${String(runs)}-v${version}.log`);
    const result = tool(
      setupExe(version),
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/LOG=${log}`],
      600_000,
    );
    const text = existsSync(log) ? readFileSync(log, 'utf8') : '(no log)';
    return { status: result.status, error: result.error, log: text };
  }

  function expectSetupOk(result: ReturnType<typeof runSetup>) {
    expect(result.error).toBeUndefined();
    expect(result.status, `${result.log.slice(-6_000)}\n${serviceLogs()}`).toBe(0);
  }

  /** The service, answering as its virtual account at `version`. */
  async function expectServiceAt(version: string) {
    // A start Setup asked for may still be pending: WinSW's first start on a runner takes ~20 s.
    const state = await waitFor(serviceState, (value) => value === 'running', 120_000);
    expect(state, serviceLogs()).toBe('running');
    expect(serviceAccount().toLowerCase()).toBe(ACCOUNT.toLowerCase());
    const answer = await waitFor(
      () => trialAnswer(),
      (value) => typeof value === 'object' && value.version === version,
      60_000,
    );
    expect(answer, serviceLogs()).toMatchObject({ service: SERVICE, version });
    if (typeof answer === 'string') throw new Error(answer);
    expect(String(answer.account).toLowerCase()).toBe(ACCOUNT.toLowerCase());
    expect(answer.sid).toBe(virtualAccountSid(SERVICE));
    return answer;
  }

  function expectOneUninstallEntry(version: string) {
    expect(rampartUninstallEntries()).toEqual([
      `/reg:64 ${uninstallKey.replace(/^HKLM/, 'HKEY_LOCAL_MACHINE')}`,
    ]);
    expect(regValue(uninstallKey, 'DisplayVersion')).toBe(version);
  }

  async function uninstall() {
    runs += 1;
    const log = win32.join(logDir, `uninstall-${String(runs)}.log`);
    const result = tool(
      win32.join(programDir, 'unins000.exe'),
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/LOG=${log}`],
      600_000,
    );
    expect(result.status, result.out).toBe(0);
    // The uninstaller may hand over to a copy of itself in the temp folder and return first.
    await waitFor(
      () => existsSync(programDir) || regValue(uninstallKey, 'DisplayName') !== null,
      (left) => !left,
      180_000,
    );
    return existsSync(log) ? readFileSync(log, 'utf8') : '(no log)';
  }

  it('Setup.exe ships with its SHA-256', () => {
    const names = readdirSync(setupDir).sort();
    expect(names).toEqual([
      'Rampart-Setup-1.exe',
      'Rampart-Setup-1.exe.sha256',
      'Rampart-Setup-2.exe',
      'Rampart-Setup-2.exe.sha256',
    ]);
    for (const version of ['1', '2']) {
      const exe = setupExe(version);
      const sum = createHash('sha256').update(readFileSync(exe)).digest('hex');
      // sha256sum's format, so `sha256sum -c` and Get-FileHash both check it.
      expect(readFileSync(`${exe}.sha256`, 'utf8')).toBe(`${sum}  Rampart-Setup-${version}.exe\n`);
    }
  });

  it('install: files, service as its virtual account, marker', { timeout: 900_000 }, async () => {
    // A clean runner: nothing of Rampart's yet.
    expect(serviceState()).toBe('missing');
    expect(rampartUninstallEntries()).toEqual([]);
    expect(regValue(rampartKey, 'DataDir')).toBeNull();
    expect(existsSync(dataDir)).toBe(false);
    expect(typeof (await trialAnswer())).toBe('string');

    const result = runSetup('1');
    expectSetupOk(result);
    expect(result.log).toContain(`Rampart data folder: ${dataDir} (this build's default)`);

    // The folder, file for file as assemble made it.
    const manifest = readFileSync(win32.join(programDir, 'MANIFEST.sha256'), 'utf8')
      .split('\n')
      .filter(Boolean);
    expect(manifest.length).toBeGreaterThan(1_000);
    const wrong: string[] = [];
    for (const line of manifest) {
      const [sum = '', name = ''] = line.split(/ {2}\*?/);
      const path = win32.join(programDir, ...name.split('/'));
      const actual = existsSync(path)
        ? createHash('sha256').update(readFileSync(path)).digest('hex')
        : 'missing';
      if (actual !== sum) wrong.push(`${name}: ${actual}`);
    }
    expect(wrong).toEqual([]);
    for (const name of ['RampartTrial.exe', 'RampartTrial.xml', 'hold.mjs']) {
      expect(existsSync(win32.join(programDir, 'trial', name)), name).toBe(true);
    }
    expect(existsSync(win32.join(programDir, 'unins000.exe'))).toBe(true);

    expectOneUninstallEntry('1');
    expect(regValue(rampartKey, 'DataDir')).toBe(dataDir);

    // install.json names the data folder, as the installed start reads it.
    const recorded = JSON.parse(
      readFileSync(installFile, 'utf8').replace(/^\uFEFF/, ''),
    ) as unknown;
    expect(recorded).toEqual({ schema: 1, dataDir });

    await expectServiceAt('1');
    expect(result.log).toContain(`The trial service runs as ${ACCOUNT}`);
  });

  it('the installed start locks its key to the service account', { timeout: 300_000 }, async () => {
    const result = await trialAnswer('/installed-start');
    expect(typeof result, JSON.stringify(result)).toBe('object');
    if (typeof result === 'string') return;
    expectStartedUpToTheDatabase(result);
    // Locked to NT SERVICE\RampartTrial and Administrators: what checkKeyFileLocked says when
    // that account asks it (whoami is the only thing it asks about the account).
    const sid = virtualAccountSid(SERVICE);
    const asService = checkKeyFileLocked(String(result.keyFile), {
      run: (file, args) => {
        if (file.toLowerCase().endsWith('whoami.exe')) {
          return { status: 0, stdout: `"${ACCOUNT.toLowerCase()}","${sid}"\r\n` };
        }
        const ran = spawnSync(file, args, { shell: false, windowsHide: true, timeout: 30_000 });
        return { status: ran.status, stdout: ran.stdout.toString('latin1'), error: ran.error };
      },
    });
    expect(asService).toEqual({ ok: true });
    // And not to the runner's account, which is only an Administrator here.
    const asRunner = checkKeyFileLocked(String(result.keyFile));
    // Exactly the service's SID besides Administrators: no entry for the runner's account at all.
    const runner = currentAccountSid();
    expect(asRunner).toEqual({
      ok: false,
      problems: [
        `gives access to ${sid}, which is not this account or Administrators`,
        `this account (${runner}) can't read it`,
      ],
    });
  });

  it(
    'upgrade keeps the recorded data folder and restarts the service',
    { timeout: 900_000 },
    async () => {
      writeFileSync(sentinel, randomBytes(32).toString('hex'));
      const before = { sentinel: readFileSync(sentinel), installFile: readFileSync(installFile) };
      const was = await expectServiceAt('1');

      const result = runSetup('2');
      expectSetupOk(result);
      // Version 2's own default is another folder; the recorded one wins.
      expect(result.log).toContain(
        `Rampart data folder: ${dataDir} (recorded; this build's default is ${otherDataDir})`,
      );
      expect(existsSync(otherDataDir)).toBe(false);
      expect(regValue(rampartKey, 'DataDir')).toBe(dataDir);
      expect(readFileSync(sentinel)).toEqual(before.sentinel);
      expect(readFileSync(installFile)).toEqual(before.installFile);
      expect(result.log).toContain(`Keeping ${installFile}`);

      // Stopped before the files were replaced (hold.mjs holds one exclusively), started after.
      const now = await expectServiceAt('2');
      expect(now.pid).not.toBe(was.pid);
      expect(result.log.indexOf('RampartTrial.exe stopwait')).toBeGreaterThan(-1);
      expectOneUninstallEntry('2');
    },
  );

  it(
    'reinstalling the same version changes nothing in the data',
    { timeout: 900_000 },
    async () => {
      const before = snapshot(dataDir);
      expect(before).toContain(
        'trial-sentinel.txt ' + createHash('sha256').update(readFileSync(sentinel)).digest('hex'),
      );
      expectSetupOk(runSetup('2'));
      expect(snapshot(dataDir)).toEqual(before);
      await expectServiceAt('2');
      expectOneUninstallEntry('2');
    },
  );

  it('uninstall keeps the data and a reinstall finds it', { timeout: 900_000 }, async () => {
    const before = snapshot(dataDir);
    const log = await uninstall();
    expect(await waitFor(serviceState, (state) => state === 'missing', 60_000), log).toBe(
      'missing',
    );
    expect(existsSync(programDir), log).toBe(false);
    expect(rampartUninstallEntries()).toEqual([]);
    expect(typeof (await trialAnswer())).toBe('string');
    // The data folder and its record stay.
    expect(snapshot(dataDir)).toEqual(before);
    expect(regValue(rampartKey, 'DataDir')).toBe(dataDir);

    // Setup finds them again: the recorded folder, its install.json untouched.
    const result = runSetup('1');
    expectSetupOk(result);
    expect(result.log).toContain(`Rampart data folder: ${dataDir} (recorded;`);
    expect(snapshot(dataDir)).toEqual(before);
    await expectServiceAt('1');
    expectOneUninstallEntry('1');

    // And it goes again, leaving the data.
    await uninstall();
    expect(await waitFor(serviceState, (state) => state === 'missing', 60_000)).toBe('missing');
    expect(snapshot(dataDir)).toEqual(before);
  });
});
