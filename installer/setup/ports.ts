// `ports.ts pick --data-dir <dir>` (sprint installer, contract "Setup's steps"): picks the three
// ports Rampart uses and records them as install.json's `ports`.
//
//   https     443, then 8443, 9443 and 10443
//   app       41080-41099
//   postgres  41180-41199
//
// Every candidate is bind-checked on 127.0.0.1 only, https's too (sprint beta-on-my-pc): a listen
// on every address could make Windows ask to let node.exe through its firewall, and "Allow" would
// add a rule that outlives Rampart. netstat already lists a listener on any address, and Caddy's
// own start still fails Setup in plain words if the port is taken.
//
// A port in one of Windows' reserved ranges (`netsh interface ipv4 show excludedportrange
// protocol=tcp`), one something listens on (`netstat -a -n -o`, IPv4 and IPv6), or one that
// won't bind is skipped. A recorded port is kept while it is free. With none left, it exits 1.
import {
  canBind,
  PORT_CHOICES,
  pickPorts,
  readPortFacts,
  recordedPorts,
  type Bind,
  type PortSkip,
} from './check.ts';
import { updateInstallFile, readInstallRecord } from './install-file.ts';
import {
  consoleIo,
  folderFlag,
  invokedDirectly,
  runStep,
  runTool,
  StepError,
  type Io,
  type RunTool,
} from './run.ts';

// The reader and the picker live in check.ts, which the pre-install check shares.
export {
  canBind,
  parseExcludedRanges,
  parseListeningPorts,
  PORT_CHOICES,
  pickPorts,
  type PortKind,
  type Ports,
} from './check.ts';

export interface PortsDeps {
  io: Io;
  run: RunTool;
  env: NodeJS.ProcessEnv;
  /** canBind unless a test gives its own. */
  canBind?: Bind;
}

const PLAIN_NONE =
  'Setup found no free connection point on this computer for Rampart. Restart the computer, then run Setup again.';

/** A skip as a log line. */
function skipDetail({ port, why }: PortSkip): string {
  if (why === 'reserved') return `${String(port)} is reserved by Windows`;
  if (why === 'listener') return `${String(port)} has a listener`;
  return `${String(port)} won't bind on 127.0.0.1`;
}

export function runPorts(argv: readonly string[], deps: PortsDeps): Promise<number> {
  return runStep(
    'ports',
    argv,
    {
      pick: {
        flags: ['--data-dir'],
        run: async (flags) => {
          const dataDir = folderFlag(flags, '--data-dir');
          const record = readInstallRecord(dataDir);
          const picked = await pickPorts(
            recordedPorts(record?.ports),
            readPortFacts(deps.run, deps.env, PLAIN_NONE),
            deps.canBind ?? canBind,
          );
          if (!picked.ok) {
            throw new StepError(PLAIN_NONE, [
              `no free ${picked.kind} port in ${PORT_CHOICES[picked.kind].label}`,
              ...picked.skipped.filter((skip) => skip.kind === picked.kind).map(skipDetail),
            ]);
          }
          const { ports } = picked;
          await updateInstallFile(dataDir, (current) => ({ ...current, ports }));
          return [
            `ports: https ${String(ports.https)}, app ${String(ports.app)}, postgres ${String(ports.postgres)}`,
          ];
        },
      },
    },
    deps.io,
  );
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = await runPorts(process.argv.slice(2), {
    io: consoleIo,
    run: runTool,
    env: process.env,
  });
}
