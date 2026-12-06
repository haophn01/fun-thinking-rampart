// The clean uninstall (sprint beta-on-my-pc, U1; contract "What Setup changes, and what uninstall
// leaves" and "The leftover scan").
//
// The scan's rules run everywhere, from fixtures, and its reader runs on any Windows: it only
// reads. The uninstall checks run Setup.exe for real: they register Windows services, a task, a
// firewall rule and a root, then uninstall them, so they run only on a CI windows runner
// (pod-ci.yml's beta-pc job: CI=true and RUNNER_OS=Windows, with RAMPART_SETUP_DIR set to the
// folder of Setup.exe files and RAMPART_BASELINE to the scan the job took before anything
// installed). With RAMPART_SETUP_DIR set anywhere else the file fails before anything runs:
// nothing installs on a developer's machine. The checks start by uninstalling any Rampart with
// "Also delete my data", and leave none behind, except what Windows keeps of the three removed
// service accounts' profiles until it restarts (machine-snapshot.ts's WINDOWS_KEEPS_PROFILES):
// exactly those, each one the uninstall's log says it left. Their Setup and uninstall logs, and each scan's
// differences, go to test-results/beta-pc/ for the job's artifact.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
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
import { beforeAll, describe, expect, it } from 'vitest';
import { SERVICES, virtualAccountSid } from '../../installer/setup/data-folder.ts';
import {
  ENTRY_KINDS,
  SCAN_SCRIPT,
  SERVICE_IDS,
  WINDOWS_KEEPS_PROFILES,
  compareSnapshots,
  describeLeftover,
  rampartMarks,
  rampartReason,
  readSnapshot,
  serviceSid,
  setAsideWhatWindowsKeeps,
  takeSnapshot,
  windowsKeepsProfiles,
  type Leftover,
  type Entry,
  type EntryRef,
  type Marks,
  type Snapshot,
} from './helpers/machine-snapshot.ts';

const root = join(import.meta.dirname, '..', '..');
const helperPath = join(import.meta.dirname, 'helpers', 'machine-snapshot.ts');
const REFUSAL = 'refusing to run the beta install checks outside CI';

// ---------------------------------------------------------------------------------------------
// The scan's rules, from fixtures.

const MARKS: Marks = {
  programDir: 'C:\\Program Files\\Rampart',
  previousDir: 'C:\\Program Files\\Rampart-previous',
  dataDir: 'C:\\ProgramData\\Rampart',
  sids: SERVICE_IDS.map(serviceSid),
};

const entry = (
  kind: Entry['kind'],
  id: string,
  names: string[] = [],
  paths: string[] = [],
): Entry => ({ kind, id, names, paths });

const snapshot = (entries: Entry[]): Snapshot => ({
  schema: 1,
  takenAt: '2026-12-05T00:00:00.000Z',
  entries,
  problems: [],
});

/** What a clean runner holds, in every place the scan reads. */
const RUNNER: Entry[] = [
  entry('service', 'Spooler', ['Spooler', 'Print Spooler'], ['C:\\Windows\\System32\\spoolsv.exe']),
  entry(
    'task',
    '\\Microsoft\\Windows\\Defrag\\ScheduledDefrag',
    ['ScheduledDefrag'],
    ['%windir%\\system32\\defrag.exe'],
  ),
  entry('task-folder', '\\Microsoft', ['Microsoft']),
  entry(
    'firewall-rule',
    'CoreNet-DHCP-In',
    ['CoreNet-DHCP-In', 'Core Networking - DHCP'],
    ['%SystemRoot%\\system32\\svchost.exe'],
  ),
  entry('certificate', 'LocalMachine\\Root CABD2A79A1076A31F21D253635CB039D4329A5E8', [
    'CN=ISRG Root X1, O=Internet Security Research Group, C=US',
    'CN=ISRG Root X1, O=Internet Security Research Group, C=US',
  ]),
  entry('registry-key', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\7-Zip', ['7-Zip']),
  entry(
    'registry-key',
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList\\S-1-5-19',
    ['S-1-5-19'],
    ['C:\\Windows\\ServiceProfiles\\LocalService'],
  ),
  entry('folder-item', 'C:\\Program Files\\Git', ['Git'], ['C:\\Program Files\\Git']),
  entry(
    'listener',
    'TCP 0.0.0.0:135 C:\\Windows\\System32\\svchost.exe',
    ['svchost.exe'],
    ['C:\\Windows\\System32\\svchost.exe'],
  ),
];

describe('the leftover scan', () => {
  it("a leftover of Rampart's is found wherever Windows keeps it", () => {
    const [postgresSid = '', rampartSid = '', caddySid = ''] = MARKS.sids;
    // One of Rampart's in each place the scan reads, each found by a different rule.
    const rampart: Entry[] = [
      // By a name holding "rampart", in any case.
      entry(
        'service',
        'RampartPostgres',
        ['RampartPostgres', 'RampartPostgres'],
        ['"C:\\Program Files\\Rampart\\services\\RampartPostgres.exe"'],
      ),
      entry('task-folder', '\\Rampart', ['Rampart']),
      entry('task', '\\Rampart\\Rampart restore', ['Rampart restore']),
      entry(
        'firewall-rule',
        '{5A0C}',
        ['{5A0C}', 'Rampart HTTPS'],
        ['C:\\Program Files\\Rampart\\caddy\\caddy.exe'],
      ),
      entry(
        'registry-key',
        'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Services\\EventLog\\Application\\RAMPARTCADDY',
        ['RAMPARTCADDY'],
      ),
      entry('registry-key', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Rampart', ['Rampart']),
      // The uninstall entry is found by its display name; its key is the AppId.
      entry(
        'registry-key',
        'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{0EF8D47F-2113-40E7-B2A4-0D0F1CD968CF}_is1',
        ['{0EF8D47F-2113-40E7-B2A4-0D0F1CD968CF}_is1', 'Rampart', 'Rampart'],
        ['C:\\Program Files\\Rampart\\', '"C:\\Program Files\\Rampart\\unins000.exe"'],
      ),
      entry(
        'folder-item',
        'C:\\Windows\\ServiceProfiles\\RampartCaddy',
        ['RampartCaddy'],
        ['C:\\Windows\\ServiceProfiles\\RampartCaddy'],
      ),
      entry(
        'folder-item',
        'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Rampart.url',
        ['Rampart.url'],
        ['C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Rampart.url'],
      ),
      // By a path in the program folder, Rampart-previous or the data folder, whatever its name.
      entry(
        'listener',
        'UDP 0.0.0.0:443 C:\\Program Files\\Rampart\\caddy\\caddy.exe',
        ['caddy.exe'],
        ['C:\\Program Files\\Rampart\\caddy\\caddy.exe'],
      ),
      entry(
        'listener',
        'TCP 127.0.0.1:41180 C:\\PROGRAM FILES\\RAMPART\\pgsql\\bin\\postgres.exe',
        ['postgres.exe'],
        ['C:\\PROGRAM FILES\\RAMPART\\pgsql\\bin\\postgres.exe'],
      ),
      entry(
        'firewall-rule',
        'TCP Query User{9F}',
        ['TCP Query User{9F}', 'node.exe'],
        ['C:\\Program Files\\Rampart-previous\\node\\node.exe'],
      ),
      entry(
        'task',
        '\\Other\\Clean up',
        ['Clean up'],
        ['C:\\Windows\\System32\\cmd.exe', '/c del C:\\ProgramData\\Rampart\\logs\\old.txt'],
      ),
      // By the SID of one of the three service accounts.
      entry(
        'registry-key',
        `HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList\\${postgresSid}`,
        [postgresSid],
        ['C:\\Windows\\ServiceProfiles\\PG'],
      ),
      entry('folder-item', `C:\\ProgramData\\Microsoft\\Crypto\\${rampartSid}`, [rampartSid]),
      entry('task', '\\Other\\Owned', ['Owned'], [`/sid ${caddySid}`]),
      // A certificate Caddy issued, or Caddy's own root, by its subject or issuer.
      entry('certificate', 'LocalMachine\\Root 1111', [
        'CN=Caddy Local Authority - 2026 ECC Root',
        'CN=Caddy Local Authority - 2026 ECC Root',
      ]),
      entry('certificate', 'LocalMachine\\CA 2222', [
        'CN=Caddy Local Authority - ECC Intermediate',
        'CN=Caddy Local Authority - 2026 ECC Root',
      ]),
      entry('certificate', 'LocalMachine\\My 3333', [
        'CN=pc-01',
        'CN=caddy local authority - ECC Intermediate',
      ]),
    ];
    // Unrelated churn: what a runner changes on its own, and names that only look alike.
    const churn: Entry[] = [
      entry(
        'listener',
        'UDP 0.0.0.0:61234 C:\\Windows\\System32\\svchost.exe',
        ['svchost.exe'],
        ['C:\\Windows\\System32\\svchost.exe'],
      ),
      entry('task', '\\Microsoft\\Windows\\UpdateOrchestrator\\Schedule Scan', ['Schedule Scan']),
      // Another program's folder that starts like Rampart's is no path of Rampart's.
      entry(
        'listener',
        'TCP 0.0.0.0:9000 C:\\Program Files\\Ramparts2\\x.exe',
        ['x.exe'],
        ['C:\\Program Files\\Ramparts2\\x.exe'],
      ),
      entry(
        'folder-item',
        'C:\\ProgramData\\RampTools',
        ['RampTools'],
        ['C:\\ProgramData\\RampTools'],
      ),
      // A SID that starts like one of Rampart's is another account's.
      entry('registry-key', `HKEY_LOCAL_MACHINE\\SOFTWARE\\X\\${postgresSid}7`, [
        `${postgresSid}7`,
      ]),
      entry('registry-key', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Y', ['Y'], [`x-${caddySid}-1`]),
      entry('registry-key', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Z', ['Z'], [`id 1${rampartSid}`]),
      // Another service account; and a certificate that only names Caddy.
      entry(
        'registry-key',
        'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList\\S-1-5-80-1-2-3-4-5',
        ['S-1-5-80-1-2-3-4-5'],
      ),
      entry('certificate', 'LocalMachine\\My 4444', ['CN=caddy.example', 'CN=Example CA']),
    ];
    // A runner entry that changed: it went away.
    const gone = RUNNER[0];
    const baseline = snapshot([
      ...RUNNER,
      entry('listener', 'TCP 0.0.0.0:3389 svchost', ['svchost.exe']),
    ]);
    const after = snapshot([...RUNNER.slice(1), ...churn, ...rampart]);

    const found = compareSnapshots(baseline, after, MARKS);
    expect(found.leftovers.map(({ entry: each }) => each)).toEqual(rampart);
    // Every place the scan reads has a finding.
    expect(new Set(found.leftovers.map(({ entry: each }) => each.kind))).toEqual(
      new Set(ENTRY_KINDS),
    );
    for (const leftover of found.leftovers) {
      expect(describeLeftover(leftover)).toMatch(
        /holds rampart|is in C:\\Program|is in C:\\ProgramData\\Rampart|names S-1-5-80|is Caddy's/,
      );
    }
    const profile = rampart.find((each) => each.id.endsWith(`\\ProfileList\\${postgresSid}`));
    expect(profile).toBeDefined();
    expect(rampartReason(profile ?? entry('task', ''), MARKS)).toBe(
      `it names ${postgresSid}, a Rampart service's account`,
    );
    // Churn is kept for the log, never counted.
    expect(found.added).toEqual(churn);
    expect(found.removed).toEqual([gone, baseline.entries.at(-1)]);

    // One of Rampart's that the runner already held is no leftover; an id differs only in case.
    const held = compareSnapshots(
      snapshot([...RUNNER, entry('task-folder', '\\rampart', ['rampart'])]),
      snapshot([...RUNNER, entry('task-folder', '\\Rampart', ['Rampart'])]),
      MARKS,
    );
    expect(held.leftovers).toEqual([]);
    // The same entry in two places is two entries: a kind of its own each.
    const twice = compareSnapshots(
      snapshot([entry('service', 'Rampart', ['Rampart'])]),
      snapshot([
        entry('service', 'Rampart', ['Rampart']),
        entry('registry-key', 'Rampart', ['Rampart']),
      ]),
      MARKS,
    );
    expect(twice.leftovers.map(({ entry: each }) => each.kind)).toEqual(['registry-key']);
    // Empty snapshots: nothing either way.
    expect(compareSnapshots(snapshot([]), snapshot([]), MARKS)).toEqual({
      leftovers: [],
      added: [],
      removed: [],
    });
    // Nothing came: no leftover, however full the PC.
    expect(compareSnapshots(after, after, MARKS).leftovers).toEqual([]);

    // The SIDs are the three accounts' own, as Setup's steps compute them and `sc showsid` prints.
    expect([...SERVICE_IDS].sort()).toEqual([...SERVICES].sort());
    for (const id of SERVICE_IDS) expect(serviceSid(id)).toBe(virtualAccountSid(id));
    expect(serviceSid('Rampart')).toBe(
      'S-1-5-80-1434577199-3492376752-224043170-21764410-2736751054',
    );
    // What Windows keeps of the three removed accounts: six entries, computed from the services'
    // names with Setup's own SID computation, never copied.
    const profileList =
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList';
    const keeps = (systemRoot: string) =>
      SERVICES.flatMap((id) => [
        `folder-item ${systemRoot}\\ServiceProfiles\\${id}`,
        `registry-key ${profileList}\\${virtualAccountSid(id)}`,
      ]).sort();
    const named = (refs: readonly EntryRef[]) => refs.map(({ kind, id }) => `${kind} ${id}`).sort();
    expect(named(windowsKeepsProfiles('D:\\Win'))).toEqual(keeps('D:\\Win'));
    expect(named(WINDOWS_KEEPS_PROFILES)).toEqual(keeps(process.env.SystemRoot ?? 'C:\\Windows'));
    expect(WINDOWS_KEEPS_PROFILES).toHaveLength(6);
    // Only those six are set aside, by kind and exact id: a profile of any other name or SID, or
    // the same name in another place, stays a leftover.
    const profileOf = (service: string): Entry[] => [
      entry('folder-item', `C:\\Windows\\ServiceProfiles\\${service}`, [service]),
      entry(
        'registry-key',
        `${profileList}\\${serviceSid(service)}`,
        [],
        [`C:\\Windows\\ServiceProfiles\\${service}`],
      ),
    ];
    const rampartSidNow = serviceSid('Rampart');
    const nearMisses = [
      ...profileOf('RampartOld'),
      entry('folder-item', 'C:\\Windows\\ServiceProfiles\\Rampart.bak', ['Rampart.bak']),
      entry('folder-item', 'C:\\Windows\\ServiceProfiles2\\Rampart', ['Rampart']),
      entry('registry-key', `${profileList}\\${rampartSidNow}.bak`),
      entry('registry-key', `${profileList}.bak\\${rampartSidNow}`),
      entry('registry-key', 'C:\\Windows\\ServiceProfiles\\Rampart', ['Rampart']),
      entry('folder-item', `${profileList}\\${rampartSidNow}`, [rampartSidNow]),
      entry('folder-item', 'C:\\ProgramData\\Rampart', ['Rampart']),
    ];
    const kept = [
      ...profileOf('Rampart'),
      ...profileOf('RampartPostgres'),
      entry('folder-item', 'c:\\windows\\serviceprofiles\\rampartcaddy', ['rampartcaddy']),
      entry('registry-key', `${profileList}\\${serviceSid('RampartCaddy')}`),
    ];
    const split = setAsideWhatWindowsKeeps(
      compareSnapshots(snapshot([]), snapshot([...kept, ...nearMisses]), MARKS).leftovers,
      windowsKeepsProfiles('C:\\Windows'),
    );
    expect(split.kept.map(({ entry: each }) => each)).toEqual(kept);
    expect(split.rest.map(({ entry: each }) => each)).toEqual(
      nearMisses.filter((each) => each.id !== `${profileList}\\${serviceSid('RampartOld')}`),
    );
    expect(setAsideWhatWindowsKeeps([], windowsKeepsProfiles('C:\\Windows'))).toEqual({
      kept: [],
      rest: [],
    });

    // The marks on a PC: Setup's default folders, from the environment.
    expect(
      rampartMarks({ ProgramW6432: 'D:\\Apps', ProgramFiles: 'C:\\X', ProgramData: 'E:\\Data' }),
    ).toEqual({
      programDir: 'D:\\Apps\\Rampart',
      previousDir: 'D:\\Apps\\Rampart-previous',
      dataDir: 'E:\\Data\\Rampart',
      sids: MARKS.sids,
    });
    expect(rampartMarks({})).toEqual(MARKS);

    // A snapshot file that isn't one is refused.
    expect(() => readSnapshot('{"schema":2,"entries":[]}')).toThrow(/schema 1/);
    expect(readSnapshot(JSON.stringify(after)).entries).toHaveLength(after.entries.length);
  });

  it('the scan only reads this computer', { timeout: 120_000 }, () => {
    // Its file needs nothing but Node: it runs as `node machine-snapshot.ts` on a bare runner.
    const source = readFileSync(helperPath, 'utf8');
    const imports = [...source.matchAll(/^import\s[^;]*?from\s+'([^']+)'/gm)].map((m) => m[1]);
    expect(imports.length).toBeGreaterThan(0);
    for (const name of imports) expect(name, String(name)).toMatch(/^node:/);
    expect(source).not.toMatch(/\b(?:rmSync|unlinkSync|rmdirSync|renameSync|mkdirSync)\b/);

    // Its script only gets and lists: every command it names is one that reads, and no object it
    // opens is asked to change. Registry keys are opened read-only.
    const commands = new Set(SCAN_SCRIPT.match(/\b[A-Z][A-Za-z]+-[A-Z][A-Za-z]+\b/g));
    expect([...commands].sort()).toEqual(
      [
        'Add-Entry',
        'ConvertTo-Json',
        'ForEach-Object',
        'Get-ChildItem',
        'Get-CimInstance',
        'Get-NetFirewallApplicationFilter',
        'Get-NetFirewallRule',
        'Get-NetTCPConnection',
        'Get-NetUDPEndpoint',
        'Join-Path',
        'New-Object',
        'Note-Denied',
        'Read-Part',
        'Sort-Object',
        'Where-Object',
      ].sort(),
    );
    expect(SCAN_SCRIPT).not.toMatch(
      /\.(?:Delete\w*|Set\w*|Create\w*|Register\w*|Remove\w*|Run|Stop|Start|Write\w*)\s*\(|Invoke-|Out-File|>\s*\S|\bnetsh\b|\bsc(?:\.exe)?\s/i,
    );
    for (const match of SCAN_SCRIPT.matchAll(/OpenSubKey\(([^)]*)\)/g)) {
      expect(match[1], match[0]).toMatch(/, \$false$/);
    }
    expect(SCAN_SCRIPT).toContain("OpenBaseKey('LocalMachine', 'Registry64')");
    expect(SCAN_SCRIPT).toContain("$opened.Open('ReadOnly, OpenExistingOnly')");
    expect(SCAN_SCRIPT).not.toMatch(/ReadWrite|MaxAllowed|Get-ChildItem -LiteralPath \('Cert:/);

    if (process.platform !== 'win32') return;
    // On this Windows, run as CI's job runs it: every place is read, and only `--out` is written.
    const folder = mkdtempSync(join(tmpdir(), 'rampart-scan-'));
    try {
      const out = join(folder, 'scan.json');
      const child = spawnSync(process.execPath, [helperPath, '--out', out], {
        encoding: 'utf8',
        timeout: 110_000,
        windowsHide: true,
      });
      expect(child.status, `${child.stdout}${child.stderr}`).toBe(0);
      expect(child.stdout).toMatch(/^machine-snapshot: service \d+, task \d+, /);
      expect(readdirSync(folder)).toEqual(['scan.json']);
      const read = readSnapshot(readFileSync(out, 'utf8'));
      for (const kind of ENTRY_KINDS) {
        expect(read.entries.filter((each) => each.kind === kind).length, kind).toBeGreaterThan(0);
      }
      // Windows itself is in it, by the names the rules read.
      expect(
        read.entries.some((each) => each.kind === 'service' && /^EventLog$/i.test(each.id)),
      ).toBe(true);
      expect(
        read.entries.some(
          (each) => /\\ProfileList\\S-1-5-18$/.test(each.id) && each.paths.length === 1,
        ),
      ).toBe(true);
      // Reading it again finds the same places, give or take what the PC did meanwhile.
      const again = takeSnapshot();
      const ids = new Set(
        read.entries.filter((each) => each.kind === 'registry-key').map((e) => e.id),
      );
      const same = again.entries.filter((each) => each.kind === 'registry-key' && ids.has(each.id));
      expect(same.length).toBeGreaterThan(ids.size * 0.95);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The guard.

/**
 * The folder of Setup.exe files, or null to skip: only a CI windows runner may install.
 * RAMPART_SETUP_DIR set anywhere else is an error, not a skip.
 */
function setupDirFor(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  const dir = env.RAMPART_SETUP_DIR ?? '';
  if (dir === '') return null;
  if (env.CI !== 'true' || env.RUNNER_OS !== 'Windows' || platform !== 'win32') {
    throw new Error(
      `RAMPART_SETUP_DIR is set, but this isn't a CI windows runner (CI=true and ` +
        `RUNNER_OS=Windows): ${REFUSAL}, since Setup.exe installs Windows services`,
    );
  }
  return dir;
}

describe('the beta install checks guard', () => {
  it('the beta install checks run only on a CI windows runner', { timeout: 120_000 }, () => {
    const ci = { CI: 'true', RUNNER_OS: 'Windows' };
    expect(setupDirFor({}, 'win32')).toBeNull();
    expect(setupDirFor(ci, 'win32')).toBeNull();
    expect(setupDirFor({ ...ci, RAMPART_SETUP_DIR: 'C:\\s' }, 'win32')).toBe('C:\\s');
    for (const [env, platform] of [
      [{ RAMPART_SETUP_DIR: 'C:\\s' }, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s', CI: 'true' }, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s', RUNNER_OS: 'Windows' }, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s', CI: '1', RUNNER_OS: 'Windows' }, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s', CI: 'true', RUNNER_OS: 'Linux' }, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s', ...ci }, 'linux'],
    ] as const) {
      expect(() => setupDirFor(env, platform), JSON.stringify(env)).toThrow(REFUSAL);
    }

    // And as vitest runs this file: with RAMPART_SETUP_DIR set and no CI, the file fails before
    // any check runs. The folder holds no Setup.exe, so one that ran would fail another way.
    const fake = mkdtempSync(join(tmpdir(), 'rampart-beta-guard-'));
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
          'tests/repo/installer-beta-uninstall.test.ts',
          '-t',
          'Setup.exe uninstall on a CI runner',
        ],
        {
          cwd: root,
          env: {
            ...env,
            RAMPART_SETUP_DIR: fake,
            RAMPART_BASELINE: join(fake, 'none.json'),
            NO_COLOR: '1',
          },
          encoding: 'utf8',
          timeout: 110_000,
        },
      );
      const output = `${child.stdout}${child.stderr}`;
      expect(child.status, output).not.toBe(0);
      expect(output).toContain(REFUSAL);
      expect(output).not.toMatch(/ENOENT|Rampart-Setup-2\.exe|unins000/);
      expect(readdirSync(fake)).toEqual([]);
    } finally {
      rmSync(fake, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The uninstall checks: Setup.exe for real, on a CI windows runner only, one after another on the
// same runner (each starts from the state the one before left).

const system32 = (tool: string) =>
  win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', tool);
const programDir = win32.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Rampart');
const dataDir = win32.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Rampart');
const installFile = win32.join(dataDir, 'config', 'install.json');
const marker = win32.join(dataDir, 'beta-uninstall-marker.txt');
const rampartKey = 'HKLM\\SOFTWARE\\Rampart';
const uninstallKey =
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{0EF8D47F-2113-40E7-B2A4-0D0F1CD968CF}_is1';
const logDir = join(root, 'test-results', 'beta-pc');

function tool(file: string, args: string[], timeout = 60_000) {
  const result = spawnSync(file, args, { encoding: 'utf8', timeout, windowsHide: true });
  return { status: result.status, out: `${result.stdout}${result.stderr}`, error: result.error };
}

function regValue(key: string, name: string): string | null {
  const result = tool(system32('reg.exe'), ['query', key, '/v', name, '/reg:64']);
  if (result.status !== 0) return null;
  const line = result.out.split(/\r?\n/).find((each) => each.trim().startsWith(`${name} `));
  return /REG_\w+\s+(.*)$/.exec(line?.trim() ?? '')?.[1] ?? null;
}

function serviceState(id: string): string {
  const result = tool(system32('sc.exe'), ['query', id]);
  if (result.status === 1060) return 'missing';
  const state = /STATE\s*:\s*(\d+)/.exec(result.out)?.[1];
  return state === '4' ? 'running' : state === '1' ? 'stopped' : `state ${String(state)}`;
}

interface Installed {
  ports: { https: number; app: number; postgres: number };
  database: { name: string; owner: string; app: string; createdAt: string };
}

const installRecord = () => JSON.parse(readFileSync(installFile, 'utf8')) as Installed;

async function waitFor<T>(check: () => T | Promise<T>, ok: (value: T) => boolean, ms: number) {
  const until = Date.now() + ms;
  let value = await check();
  while (!ok(value) && Date.now() < until) {
    await new Promise((done) => setTimeout(done, 2_000));
    value = await check();
  }
  return value;
}

async function appHealth(): Promise<number> {
  try {
    const response = await fetch(
      `http://127.0.0.1:${String(installRecord().ports.app)}/api/health`,
      { signal: AbortSignal.timeout(10_000) },
    );
    return response.status;
  } catch {
    return 0;
  }
}

let runs = 0;

function logPath(name: string): string {
  runs += 1;
  mkdirSync(logDir, { recursive: true });
  return win32.join(logDir, `uninstall-${String(runs)}-${name}`);
}

/** Runs a Setup.exe silently; its exit code and its log (kept for the job's artifact). */
function runSetup(setupDir: string, name: string) {
  const log = logPath(`${name}.log`);
  const result = tool(
    win32.join(setupDir, `${name}.exe`),
    ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/LOG=${log}`],
    1_200_000,
  );
  const text = existsSync(log) ? readFileSync(log, 'utf8') : '(no log)';
  return { status: result.status, error: result.error, log: text };
}

/** Uninstalls silently, with or without "Also delete my data"; its log. */
async function uninstall(deleteData: boolean): Promise<string> {
  const log = logPath(`unins000${deleteData ? '-delete' : ''}.log`);
  const result = tool(
    win32.join(programDir, 'unins000.exe'),
    [
      '/VERYSILENT',
      '/SUPPRESSMSGBOXES',
      '/NORESTART',
      ...(deleteData ? ['/DELETEDATA=yes'] : []),
      `/LOG=${log}`,
    ],
    900_000,
  );
  expect(result.status, result.out).toBe(0);
  // The uninstaller hands over to a copy of itself in the temp folder and may return first.
  await waitFor(
    () => existsSync(programDir) || regValue(uninstallKey, 'DisplayName') !== null,
    (left) => !left,
    300_000,
  );
  return existsSync(log) ? readFileSync(log, 'utf8') : '(no log)';
}

async function installAndServe(setupDir: string): Promise<void> {
  const setup = runSetup(setupDir, 'Rampart-Setup-2');
  expect(setup.error).toBeUndefined();
  expect(setup.status, setup.log.slice(-8_000)).toBe(0);
  const states = await waitFor(
    () => SERVICE_IDS.map(serviceState),
    (value) => value.every((state) => state === 'running'),
    180_000,
  );
  expect(states).toEqual(['running', 'running', 'running']);
  expect(await waitFor(appHealth, (status) => status === 200, 180_000)).toBe(200);
}

const ids = (leftovers: readonly Leftover[]) =>
  leftovers.map(({ entry: each }) => `${each.kind} ${each.id}`).sort();

/** Rampart's leftovers after an uninstall: what Windows keeps of its accounts, and the rest. */
interface Settled {
  kept: Leftover[];
  rest: Leftover[];
}

/**
 * Each profile Windows kept is one the uninstall's log says it left, by its account's SID: a
 * profile left without a word, or left by anything else, fails.
 */
function expectSaidHeld(kept: readonly Leftover[], log: string): void {
  for (const { entry: each } of kept) {
    if (each.kind !== 'registry-key') continue;
    const sid = each.id.slice(each.id.lastIndexOf('\\') + 1);
    expect(log).toContain(
      `'s profile (${sid}); it stays, and is Windows' own record of a removed service account`,
    );
  }
}

describe('Setup.exe uninstall on a CI runner', () => {
  // Throws outside a CI windows runner when RAMPART_SETUP_DIR is set: the file fails here,
  // before any check below has run anything.
  const setupDir = setupDirFor(process.env, process.platform);
  if (setupDir === null) {
    it.skip('needs RAMPART_SETUP_DIR on a CI windows runner', () => undefined);
    return;
  }
  const baselineFile = process.env.RAMPART_BASELINE ?? '';
  if (baselineFile === '' || !existsSync(baselineFile)) {
    throw new Error(`RAMPART_BASELINE must name the scan the job took first (${baselineFile})`);
  }
  const baseline = readSnapshot(readFileSync(baselineFile, 'utf8'));
  const marks = rampartMarks();
  let scans = 0;

  /**
   * Scans until Rampart's leftovers, with what Windows keeps of its removed accounts set aside
   * (WINDOWS_KEEPS_PROFILES, exactly), are `expected` (Windows lets go of a removed service a
   * little after the uninstaller ends), up to 3 minutes; the last scan's, also written to the
   * job's logs with the churn.
   */
  async function settle(expected: string[]): Promise<Settled> {
    const { comparison: last, problems } = await waitFor(
      () => {
        const after = takeSnapshot();
        return { comparison: compareSnapshots(baseline, after, marks), problems: after.problems };
      },
      ({ comparison }) =>
        JSON.stringify(ids(setAsideWhatWindowsKeeps(comparison.leftovers).rest)) ===
        JSON.stringify(expected),
      180_000,
    );
    scans += 1;
    mkdirSync(logDir, { recursive: true });
    const split = setAsideWhatWindowsKeeps(last.leftovers);
    const record = {
      leftovers: split.rest.map(describeLeftover),
      windowsKeeps: split.kept.map(describeLeftover),
      unread: problems,
      added: last.added,
      removed: last.removed,
    };
    writeFileSync(
      win32.join(logDir, `scan-${String(scans)}.json`),
      `${JSON.stringify(record, null, 1)}\n`,
    );
    return split;
  }

  /** What the first check recorded, for the second to find again. */
  let markerText = '';
  let recorded: Installed | null = null;

  beforeAll(async () => {
    // A baseline that missed a whole place would hide every leftover there.
    for (const kind of ENTRY_KINDS) {
      const count = baseline.entries.filter((each) => each.kind === kind).length;
      expect(
        count,
        `${kind} in the baseline; unread: ${baseline.problems.join(' | ')}`,
      ).toBeGreaterThan(0);
    }
    if (existsSync(win32.join(programDir, 'unins000.exe'))) await uninstall(true);
    expect(existsSync(dataDir), 'a data folder no uninstall deleted').toBe(false);
  }, 1_200_000);

  it('uninstall keeps only the data', { timeout: 2_400_000 }, async () => {
    await installAndServe(setupDir);
    markerText = `u1 ${randomBytes(16).toString('hex')}`;
    writeFileSync(marker, markerText, { flag: 'wx' });
    recorded = installRecord();

    const log = await uninstall(false);
    const found = await settle([
      `folder-item ${dataDir}`,
      `registry-key HKEY_LOCAL_MACHINE\\SOFTWARE\\Rampart`,
    ]);
    expect(found.rest.map(describeLeftover).sort(), log.slice(-2_000)).toEqual([
      `folder-item ${dataDir} (its name Rampart holds rampart)`,
      'registry-key HKEY_LOCAL_MACHINE\\SOFTWARE\\Rampart (its name Rampart holds rampart)',
    ]);
    expectSaidHeld(found.kept, log);
    // The data folder, with the marker intact, and its record: DataDir, and nothing else.
    expect(readFileSync(marker, 'utf8')).toBe(markerText);
    expect(existsSync(win32.join(dataDir, 'data', 'PG_VERSION'))).toBe(true);
    expect(regValue(rampartKey, 'DataDir')).toBe(dataDir);
    const values = tool(system32('reg.exe'), ['query', rampartKey, '/reg:64']).out;
    expect(
      values.split(/\r?\n/).filter((line) => /^\s{4}\S/.test(line) || /^HKEY_/.test(line)),
    ).toEqual([
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\Rampart',
      expect.stringMatching(/^ {4}DataDir {4}REG_SZ {4}/),
    ]);
    // No listener of Rampart's, TCP or UDP.
    const after = takeSnapshot();
    expect(
      after.entries.filter(
        (each) => each.kind === 'listener' && rampartReason(each, marks) !== null,
      ),
    ).toEqual([]);
  });

  it(
    'uninstall with "Also delete my data" leaves nothing of Rampart\'s',
    { timeout: 2_400_000 },
    async () => {
      // A reinstall finds the data, and the marker, where the uninstall kept them.
      await installAndServe(setupDir);
      expect(readFileSync(marker, 'utf8')).toBe(markerText);
      expect(installRecord().database).toEqual(recorded?.database);
      expect(installRecord().ports).toEqual(recorded?.ports);

      const log = await uninstall(true);
      const found = await settle([]);
      expect(found.rest.map(describeLeftover), log.slice(-2_000)).toEqual([]);
      expectSaidHeld(found.kept, log);
      expect(existsSync(dataDir)).toBe(false);
      expect(regValue(rampartKey, 'DataDir')).toBeNull();
    },
  );
});
