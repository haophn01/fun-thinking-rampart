import type { Config } from '../config';
import {
  STATUS_CHECKS,
  type StatusAnswer,
  type StatusCheck,
  type StatusCheckId,
  type StatusResponse,
} from '../contract';
import { startMode } from '../security/installed-start';
import { readInstallInfo } from './install-file';
import {
  couldntCheck,
  plainDetail,
  probeChecks,
  probePc,
  type PcCheckId,
  type PcChecks,
} from './probes';

// The status page's checks (contract "Ops api" › Status): `running`, then the two the PC probe
// answers, and the one answer on top. Only an installed Rampart on Windows probes its PC; the
// probe's result is cached, and a probe that runs too long is killed, so it never holds the page.

/** How long a probe's result is used before the next request runs it again. */
export const STATUS_CACHE_MS = 5 * 60_000;
/** `fresh=true` runs the probe again only once the last run is at least this old. */
export const FRESH_EVERY_MS = 10_000;
/** A probe still running after this is killed, and its checks are —. */
export const PROBE_TIMEOUT_MS = 15_000;

/** The PC Rampart runs on, as the status checks see it; tests pass a fake one. */
export interface OpsMachine {
  /** The OS: only Windows is probed. */
  platform: NodeJS.Platform;
  /**
   * Runs the PC probe for the data folder `dataDir` and resolves with what it printed (see
   * `probes.ts`); rejects when it can't run. `signal` aborts it: the run must then stop.
   */
  runProbe: (dataDir: string, signal: AbortSignal) => Promise<string>;
}

/** This PC, probed for real. */
export const REAL_MACHINE: OpsMachine = { platform: process.platform, runProbe: probePc };

/** The one log call the checks make: a pino logger fits. */
export interface StatusLog {
  warn(fields: Record<string, unknown>, message: string): void;
}

/** What a todo says for each check that can be NO GO, and the "Show me how" steps it points to. */
// stand-in for A4: only the PC checks have a todo yet; `answerFor` skips ids without one.
const TODOS: Partial<
  Record<StatusCheckId, Omit<Extract<StatusAnswer, { kind: 'todo' }>, 'kind' | 'check'>>
> = {
  network: {
    title: 'Set this network to Private',
    text: 'Windows treats the network this computer is on as public, so the other computers in the shop can’t reach Rampart.',
    action: { kind: 'steps', steps: 'network-private', label: 'Show me how' },
  },
  'disk-encrypted': {
    title: 'Turn on BitLocker',
    text: 'The drive Rampart keeps its data on isn’t encrypted. Turn on BitLocker, so a stolen computer doesn’t give your data away.',
    action: { kind: 'steps', steps: 'bitlocker-on', label: 'Show me how' },
  },
};

/** The first NO GO in `STATUS_CHECKS` order as the one thing to do, or All OK. Never an —. */
export function answerFor(checks: readonly StatusCheck[]): StatusAnswer {
  for (const id of STATUS_CHECKS) {
    const todo = TODOS[id];
    if (todo === undefined) continue;
    if (checks.some((check) => check.id === id && check.state === 'nogo')) {
      return { kind: 'todo', check: id, ...todo };
    }
  }
  return { kind: 'ok' };
}

/** Why a Rampart that isn't installed on Windows doesn't check its PC, as its two checks. */
const NOT_CHECKED_LINES: Record<PcCheckId, string> = {
  network: 'Not checked: only Rampart installed on a Windows computer checks this',
  'disk-encrypted': 'Not checked: only Rampart installed on a Windows computer checks this',
};

// stand-in for A4: the backup, test, Recovery Sheet and update checks aren't built yet, so each
// is always — with this line, never a GO.
export const NOT_CHECKED_YET_LINE = 'Not checked yet';
type LaterCheckId = Exclude<StatusCheckId, 'running' | PcCheckId>;
const notCheckedYet = (id: LaterCheckId): StatusCheck => ({
  id,
  state: 'na',
  line: NOT_CHECKED_YET_LINE,
  details: [],
});

function notChecked(why: string): PcChecks {
  const one = (id: PcCheckId): StatusCheck => ({
    id,
    state: 'na',
    line: NOT_CHECKED_LINES[id],
    details: [why],
  });
  return { network: one('network'), 'disk-encrypted': one('disk-encrypted') };
}

/** One run of the probe: when it started on the app clock, and its result once it has one. */
interface Run {
  startedAt: number;
  done: boolean;
  result: Promise<PcChecks>;
}

export interface StatusChecks {
  /** The status answer; `fresh` asks for a new probe run (at most every 10 s). */
  read(options: { fresh: boolean; log: StatusLog }): Promise<StatusResponse>;
}

export interface StatusOptions {
  config: Config;
  machine: OpsMachine;
  /** The app clock: the cache's ages come from it. The 15 s kill runs on real timers. */
  now: () => Date;
}

/** The status checks of one app: its probe cache lives as long as the app. */
export function createStatusChecks({ config, machine, now }: StatusOptions): StatusChecks {
  const since = now().toISOString();
  let last: Run | null = null;

  /** Runs the probe with its 15 s limit: a run past it is aborted (killed) and answers —. */
  async function probe(dataDir: string, log: StatusLog): Promise<PcChecks> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = couldntCheck(
      `The check took longer than ${String(PROBE_TIMEOUT_MS / 1000)} s and was stopped`,
    );
    const deadline = new Promise<PcChecks>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        log.warn({ timeoutMs: PROBE_TIMEOUT_MS }, 'status probe timed out');
        resolve(timedOut);
      }, PROBE_TIMEOUT_MS);
    });
    // A probe that throws instead of rejecting is caught the same way.
    const ran = new Promise<string>((resolve) => {
      resolve(machine.runProbe(dataDir, controller.signal));
    }).then(
      (stdout) => probeChecks(stdout),
      (error: unknown) => {
        if (controller.signal.aborted) return timedOut;
        const reason = plainDetail(error instanceof Error ? error.message : String(error));
        log.warn({ reason }, 'status probe failed');
        return couldntCheck(`The check couldn’t run: ${reason}`);
      },
    );
    try {
      return await Promise.race([ran, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The cached result, or a new run when it is too old; a run in flight is shared. */
  function pcChecks(dataDir: string, fresh: boolean, log: StatusLog): Promise<PcChecks> {
    const at = now().getTime();
    if (last !== null) {
      const age = at - last.startedAt;
      const fresher = fresh ? FRESH_EVERY_MS : STATUS_CACHE_MS;
      // A clock moved back makes the age negative: that reads as stale, so it never sticks.
      if (!last.done || (age >= 0 && age < fresher)) return last.result;
    }
    const run: Run = { startedAt: at, done: false, result: probe(dataDir, log) };
    void run.result.then(() => {
      run.done = true;
    });
    last = run;
    return run.result;
  }

  return {
    async read({ fresh, log }) {
      const dataDir = config.installed && machine.platform === 'win32' ? config.dataDir : null;
      const probed = dataDir !== null;
      const pc =
        dataDir !== null
          ? await pcChecks(dataDir, fresh, log)
          : notChecked(
              !config.installed
                ? `Rampart runs in ${startMode(config)} mode here, not installed by Setup`
                : machine.platform !== 'win32'
                  ? `This computer runs ${machine.platform}, not Windows`
                  : 'No data folder is set',
            );
      const running: StatusCheck = {
        id: 'running',
        state: 'go',
        line: 'Rampart is running',
        details: [`Answering since ${since}`],
      };
      // In STATUS_CHECKS order.
      const checks = [
        running,
        notCheckedYet('backup'),
        notCheckedYet('backup-test'),
        notCheckedYet('recovery-sheet'),
        pc.network,
        pc['disk-encrypted'],
        notCheckedYet('updates'),
      ];
      const checkedAt = probed && last !== null ? new Date(last.startedAt).toISOString() : null;
      return { answer: answerFor(checks), checks, details: statusDetails(config, checkedAt, log) };
    },
  };
}

/**
 * "Details for your IT helper": the version, the mode, the ports, the server names and the data
 * folder, from install.json when installed. Never the database URL, a password or a key.
 */
export function statusDetails(config: Config, checkedAt: string | null, log: StatusLog): string[] {
  const mode = startMode(config);
  if (!config.installed || config.dataDir === null) {
    return [
      'Version: not recorded (not installed by Setup)',
      `Mode: ${mode}`,
      `Ports: app ${String(config.port)}`,
      'Server names: none recorded',
      'Data folder: none (not installed)',
    ];
  }
  const read = readInstallInfo(config.dataDir);
  if (!read.ok) {
    log.warn({ problem: read.problem }, 'install.json unreadable for the status page');
    return [
      'Version: not recorded',
      `Mode: ${mode}`,
      `Ports: app ${String(config.port)}`,
      `install.json ${read.problem}`,
      `Data folder: ${config.dataDir}`,
      ...(checkedAt === null ? [] : [`Computer checked: ${checkedAt}`]),
    ];
  }
  const { info } = read;
  if (info.badKeys.length > 0) {
    log.warn({ keys: info.badKeys }, 'install.json keys unreadable for the status page');
  }
  const portText = (port: number | null) => (port === null ? 'not recorded' : String(port));
  // The recorded app port, and the one this process listens on when they differ.
  const appPort =
    info.ports.app === null || info.ports.app === config.port
      ? String(config.port)
      : `${String(info.ports.app)} (listening on ${String(config.port)})`;
  return [
    `Version: ${info.version ?? 'not recorded'}`,
    `Mode: ${mode}`,
    `Ports: HTTPS ${portText(info.ports.https)}, app ${appPort}, Postgres ${portText(info.ports.postgres)}`,
    `Server names: ${info.serverNames.length === 0 ? 'none recorded' : info.serverNames.join(', ')}`,
    `Data folder: ${config.dataDir}`,
    ...(checkedAt === null ? [] : [`Computer checked: ${checkedAt}`]),
  ];
}
