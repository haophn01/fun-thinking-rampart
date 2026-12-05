import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bannedWordsIn } from '../../apps/api/src/contract/ops';
import { SETUP_STEPS, type SetupStep } from '../../installer/build-setup';
import { APP, BACKUP, OWNER } from '../../installer/setup/database';
import { RULE_NAME } from '../../installer/setup/firewall';
import { SERVICE_IDS } from '../../installer/setup/services';
import { TASK_FOLDER, TASK_NAME } from '../../installer/setup/tasks';
import { PREVIOUS_FOLDER } from '../../installer/setup/update';

// What the install guide says Setup changes: the plain list in "Check before you trust it" and the
// IT helper's table, held to the code. The rows are the contract's (sprint beta-on-my-pc, "What
// Setup changes, and what uninstall leaves"). A new Setup step or script entry that no row owns
// fails here, so the guide can't fall behind what Setup does.

const root = join(import.meta.dirname, '..', '..');
const GUIDE = 'docs/install-guide.md';

function read(path: string): string {
  expect(existsSync(join(root, path)), `${path} exists`).toBe(true);
  return readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n');
}

type RowId =
  | 'program'
  | 'previous'
  | 'data'
  | 'registry'
  | 'entry'
  | 'services'
  | 'task'
  | 'firewall'
  | 'root'
  | 'shortcuts'
  | 'listeners'
  | 'runtime';

/** The contract's rows, in its order: the label both lists use, and what uninstall does to it. */
const ROWS: { id: RowId; label: string; uninstall: string; withData: string; plainEnd: string }[] =
  [
    {
      id: 'program',
      label: "Rampart's program",
      uninstall: 'removed',
      withData: 'removed',
      plainEnd: 'Uninstall removes it.',
    },
    {
      id: 'previous',
      label: 'The last version',
      uninstall: 'removed',
      withData: 'removed',
      plainEnd: 'Uninstall removes it.',
    },
    {
      id: 'data',
      label: 'Your data',
      uninstall: 'kept',
      withData: 'removed',
      plainEnd: 'Uninstall keeps it, unless you tick **Also delete my data**.',
    },
    {
      id: 'registry',
      label: 'Where your data is',
      uninstall: 'kept',
      withData: 'removed',
      plainEnd: 'Uninstall keeps it, unless you tick **Also delete my data**.',
    },
    {
      id: 'entry',
      label: "Rampart in Windows' list of apps",
      uninstall: 'removed',
      withData: 'removed',
      plainEnd: 'Uninstall removes it.',
    },
    {
      id: 'services',
      label: 'Three programs that run all the time',
      uninstall: 'removed',
      withData: 'removed',
      plainEnd: 'Uninstall removes them.',
    },
    {
      id: 'task',
      label: 'A job for putting a backup back',
      uninstall: 'removed',
      withData: 'removed',
      plainEnd: 'Uninstall removes it.',
    },
    {
      id: 'firewall',
      label: "A rule for your shop's network",
      uninstall: 'removed',
      withData: 'removed',
      plainEnd: 'Uninstall removes it.',
    },
    {
      id: 'root',
      label: "A trusted stamp for Rampart's address",
      uninstall: 'removed',
      withData: 'removed',
      plainEnd: 'Uninstall removes it.',
    },
    {
      id: 'shortcuts',
      label: 'Two shortcuts',
      uninstall: 'removed',
      withData: 'removed',
      plainEnd: 'Uninstall removes them.',
    },
    {
      id: 'listeners',
      label: 'What waits for connections',
      uninstall: 'gone',
      withData: 'gone',
      plainEnd: 'It stops when Rampart does.',
    },
    {
      id: 'runtime',
      label: 'A Microsoft add-on',
      uninstall: 'kept',
      withData: 'kept',
      plainEnd: 'Uninstall leaves it.',
    },
  ];

/** The row each Setup step changes the PC in (`null`: it only reads and waits). */
const STEP_ROW: Record<SetupStep, RowId | null> = {
  vcredist: 'runtime',
  'install-file': 'data',
  ports: 'data',
  configure: 'program',
  register: 'services',
  task: 'task',
  acl: 'data',
  init: 'data',
  postgres: 'listeners',
  provision: 'data',
  migrate: 'data',
  rampart: 'listeners',
  caddyfile: 'data',
  caddy: 'listeners',
  trust: 'root',
  firewall: 'firewall',
  health: null,
};

/** Rampart.iss's `[Files]`, `[Dirs]` and `[Registry]` entries, each with the row it changes. */
function scriptEntries(): { section: string; line: string; row: RowId | null }[] {
  const script = read('installer/inno/Rampart.iss');
  const entries: { section: string; line: string; row: RowId | null }[] = [];
  let section = '';
  for (const line of script.split('\n')) {
    const header = /^\[(\w+)\]\s*$/.exec(line);
    if (header !== null) {
      section = header[1] ?? '';
      continue;
    }
    if (!['Files', 'Dirs', 'Registry'].includes(section)) continue;
    if (line.trim() === '' || line.startsWith(';') || line.startsWith('#')) continue;
    let row: RowId | null | undefined;
    if (section === 'Dirs' && /^Name: "\{code:DataDir\}/.test(line)) row = 'data';
    if (section === 'Files') {
      const dest = /DestDir: "([^"]+)"/.exec(line)?.[1] ?? '';
      if (dest.startsWith('{app}')) row = 'program';
      // Setup's own temp folder is gone when Setup ends: not a change to the PC.
      else if (dest.startsWith('{tmp}')) row = null;
    }
    if (
      section === 'Registry' &&
      /Root: HKLM64; Subkey: "\{code:SetUpRampart\}"; ValueType: string; ValueName: "DataDir"/.test(
        line,
      )
    ) {
      row = 'registry';
    }
    if (row === undefined) throw new Error(`[${section}] entry has no row in the guide: ${line}`);
    entries.push({ section, line, row });
  }
  return entries;
}

/** The text of the `## ` section whose heading starts with `start`, up to the next one. */
function section(text: string, start: string): string {
  const at = text.indexOf(`\n## ${start}`);
  expect(at, `the guide has "## ${start}"`).toBeGreaterThan(-1);
  const next = text.indexOf('\n## ', at + 1);
  return text.slice(at, next === -1 ? undefined : next);
}

/** The `### ` part of a section. */
function subsection(text: string, start: string): string {
  const at = text.indexOf(`\n### ${start}`);
  expect(at, `the guide has "### ${start}"`).toBeGreaterThan(-1);
  const next = text.slice(at + 1).search(/\n#{2,3} /);
  return text.slice(at, next === -1 ? undefined : at + 1 + next);
}

interface TableRow {
  cells: string[];
}

/** The rows of the first table in a text, without the header and its rule. */
function tableRows(text: string): TableRow[] {
  const lines = text.split('\n').filter((line) => line.startsWith('|'));
  return lines.slice(2).map((line) => ({
    cells: line
      .slice(1, -1)
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim()),
  }));
}

const backticked = (text: string): string[] =>
  [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1] ?? '');

function itTable(): TableRow[] {
  const helper = section(read(GUIDE), 'Details for your IT helper');
  return tableRows(subsection(helper, 'What Setup changes, exactly'));
}

/** What a row's "Code names" cell must hold, read from the code. */
function codeNames(): Record<RowId, string[]> {
  const script = read('installer/inno/Rampart.iss');
  const appId = /^AppId=\{(\{[0-9A-F-]+\})/m.exec(script)?.[1] ?? '';
  expect(appId).toMatch(/^\{[0-9A-F]{8}-/);
  expect(script).toContain('DefaultDirName={autopf}\\Rampart');
  expect(script).toContain('#define DefaultDataDir "{commonappdata}\\Rampart"');
  expect(script).toContain('{autoprograms}\\Rampart.url');
  expect(script).toContain('{autodesktop}\\Rampart.url');
  expect(script).toContain('procedure CreateShortcuts;');
  return {
    program: ['C:\\Program Files\\Rampart'],
    previous: [PREVIOUS_FOLDER],
    data: ['C:\\ProgramData\\Rampart', OWNER, APP, BACKUP],
    registry: ['HKLM\\SOFTWARE\\Rampart', 'DataDir'],
    entry: [`${appId}_is1`],
    services: [...SERVICE_IDS],
    task: [TASK_NAME, TASK_FOLDER],
    firewall: [RULE_NAME],
    root: ['LocalMachine\\Root'],
    shortcuts: ['Rampart.url'],
    listeners: ['127.0.0.1'],
    runtime: ['Visual C++'],
  };
}

describe('the install guide says what Setup changes', () => {
  it('the guide lists exactly what Setup changes', () => {
    const rows = itTable();
    const problems: string[] = [];

    // The same rows as the contract, in its order, with its uninstall column.
    expect(rows.map((row) => row.cells[0])).toEqual(ROWS.map((row) => row.label));
    const names = codeNames();
    for (const [at, expected] of ROWS.entries()) {
      const cells = rows[at]?.cells ?? [];
      // | What | Code names | Made by | Uninstall | With "Also delete my data" |
      expect(cells.length, expected.label).toBe(5);
      const [, named = '', madeBy = '', uninstall, withData] = cells;
      if (uninstall !== expected.uninstall) {
        problems.push(`${expected.label}: uninstall says ${String(uninstall)}`);
      }
      if (withData !== expected.withData) {
        problems.push(`${expected.label}: with data says ${String(withData)}`);
      }
      // Each thing is named as the code names it.
      for (const name of names[expected.id]) {
        if (!backticked(named).some((token) => token.includes(name))) {
          problems.push(`${expected.label}: does not name ${name}`);
        }
      }

      // Made by: exactly the Setup steps that change this row, and the script's sections.
      const made = backticked(madeBy);
      const steps = made.filter((token) => (SETUP_STEPS as readonly string[]).includes(token));
      const owned = SETUP_STEPS.filter((step) => STEP_ROW[step] === expected.id);
      expect(steps, `${expected.label}: steps`).toEqual(owned);
      for (const section of ['[Files]', '[Dirs]', '[Registry]']) {
        const owns = scriptEntries().some(
          (entry) => `[${entry.section}]` === section && entry.row === expected.id,
        );
        expect(made.includes(section), `${expected.label}: ${section}`).toBe(owns);
      }
    }

    // Every step, and every script entry, has a row; `health` and `{tmp}` change nothing.
    expect(Object.keys(STEP_ROW)).toEqual([...SETUP_STEPS]);
    expect(scriptEntries().length).toBeGreaterThan(10);
    for (const entry of scriptEntries()) {
      if (entry.row === null) expect(entry.line, 'only {tmp} is no change').toContain('{tmp}');
    }
    const made = rows.flatMap((row) => backticked(row.cells[2] ?? ''));
    expect(made).toContain('update.ts prepare');
    expect(read('installer/setup/update.ts')).toContain("'prepare'");
    expect(made).toContain('CreateShortcuts');
    expect(problems).toEqual([]);
  });

  it('the plain list and the IT list match row for row', () => {
    const text = read(GUIDE);
    const plain = section(text, '2. Check before you trust it');
    const items = [...plain.matchAll(/^- \*\*([^*\n]+?)\.\*\* (.+)$/gm)].map((m) => ({
      label: m[1] ?? '',
      body: m[2] ?? '',
    }));
    // The same labels as the IT table, in the same order, each saying what uninstall does.
    expect(items.map((item) => item.label)).toEqual(itTable().map((row) => row.cells[0]));
    expect(items.map((item) => item.label)).toEqual(ROWS.map((row) => row.label));
    for (const [at, row] of ROWS.entries()) {
      expect(items[at]?.body, row.label).toMatch(
        new RegExp(`${row.plainEnd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
      );
      expect(bannedWordsIn(items[at]?.body ?? ''), row.label).toEqual([]);
      expect(bannedWordsIn(row.label), row.label).toEqual([]);
    }
    // What stays after an uninstall, said in plain words and then with Windows' own record.
    expect(plain).toContain('Windows keeps');
    expect(bannedWordsIn(plain.replace(/```[\s\S]*?```/g, ' '))).toEqual([]);
  });

  it('Check before you trust it says how to check the download', () => {
    const plain = section(read(GUIDE), '2. Check before you trust it');
    expect(plain).toContain('Get-FileHash -Algorithm SHA256');
    expect(plain).toContain('.sha256');
    expect(plain).toMatch(/compare/i);
    expect(plain).toContain('**More info**');
    expect(plain).toContain('**Run anyway**');
    expect(plain).toMatch(/unsigned/);
    expect(plain).toContain('SmartScreen');
    expect(plain).toMatch(/if (they|the two) (don.t|do not) match/i);
  });

  it("the IT section describes the check and what stays in the code's words", () => {
    const helper = subsection(
      section(read(GUIDE), 'Details for your IT helper'),
      'What Setup changes, exactly',
    );
    const check = read('installer/setup/check.ts');
    // The check: what it reads, the one program it only names, its exit 1 and its log lines.
    for (const tool of [
      'netsh interface ipv4 show excludedportrange',
      'netstat -a -n -o',
      'tasklist',
    ]) {
      expect(helper, tool).toContain(tool);
      expect(check, tool).toContain(tool.split(' ')[0] ?? '');
    }
    for (const words of ['noRoom', 'cantCheck']) {
      expect(helper).toContain(words);
      const sentence = new RegExp(`${words}:\\s*\\n?\\s*["']([^"'\\n]+(?:'[^"\\n]+)*)["']`).exec(
        check,
      );
      expect(sentence?.[1], words).toBeDefined();
    }
    for (const line of [
      'check: ports https',
      'check: 5432 has another program',
      'check: loopback TLS re-signed by',
      'check: changed nothing',
    ]) {
      expect(helper, line).toContain(line);
      expect(check, line).toContain(line);
    }
    expect(helper).toContain('5432');
    expect(helper).toContain('Setup Log');
    expect(helper).toContain('%TEMP%');
    // What stays after an uninstall, as the uninstall logs it.
    const tasks = read('installer/setup/tasks.ts');
    expect(tasks).toContain("Windows still holds ${account}'s profile");
    expect(helper).toContain("Windows still holds NT SERVICE\\<name>'s profile");
    for (const id of SERVICE_IDS) expect(helper).toContain(`C:\\Windows\\ServiceProfiles\\${id}`);
    expect(helper).toContain('ProfileList');
    expect(helper).toContain('HKLM\\SYSTEM\\CurrentControlSet\\Services\\EventLog\\Application');
    expect(tasks).toContain(
      "'HKLM:\\\\SYSTEM\\\\CurrentControlSet\\\\Services\\\\EventLog\\\\Application'",
    );
  });
});
