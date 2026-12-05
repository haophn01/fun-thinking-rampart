// A power cut in the middle of a restore, for installer-backup.test.ts (sprint beta-safety, C2):
//
//   node tests/repo/helpers/restore-cut.ts <step> apply --data-dir <dir> --app-dir <app>
//
// It runs the repo's restore.ts `runRestore` with the real tools and services, as the restore
// task does, and ends the process at once (exit 75) when the journal names <step>: the journal is
// on disk, and nothing after it runs, not a put-back and not a `finally`, as when the power goes.
// A normal restore never writes `rolling-back`, so for that step Rampart's start with the
// backup's data is refused first, and the put-back that follows is what is cut.
//
// It stops Rampart, drops and renames its databases and replaces its keys, so it refuses to run
// anywhere CI=true and RUNNER_OS=Windows aren't both set: only installer-backup.test.ts runs it,
// on the backup-update job's throwaway runner. Node 24 runs this file directly (type stripping).
import { writeSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTool } from '../../../installer/setup/data-folder.ts';
import {
  JOURNAL_STEPS,
  httpHealth,
  runRestore,
  serviceControl,
  type JournalStep,
  type RestoreDeps,
} from '../../../installer/setup/restore.ts';

/** The exit code of a run that was cut where it was asked to be. */
export const CUT_EXIT = 75;

export const CUT_USAGE = 'usage: node restore-cut.ts <step> apply --data-dir <dir> --app-dir <app>';

/** Why this process may not run a restore here; null on a CI windows runner. */
export function cutRefusal(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  if (env.CI === 'true' && env.RUNNER_OS === 'Windows' && platform === 'win32') return null;
  return (
    "refusing to cut a restore short: this isn't a CI windows runner (CI=true and " +
    'RUNNER_OS=Windows), and the restore stops Rampart and replaces its data'
  );
}

const isStep = (value: string | undefined): value is JournalStep =>
  JOURNAL_STEPS.some((step) => step === value);

/** The step to cut at and the arguments for `runRestore`, or why they can't be used. */
export function parseCut(
  argv: readonly string[],
): { step: JournalStep; argv: string[] } | { problem: string } {
  const [step, ...rest] = argv;
  if (!isStep(step)) {
    return { problem: `the first argument must be a journal step: ${JOURNAL_STEPS.join(', ')}` };
  }
  if (rest[0] !== 'apply') return { problem: 'the step must be followed by apply and its options' };
  return { step, argv: rest };
}

/**
 * `deps` that end the process at `step`'s checkpoint, through `exit`, which never returns. At
 * `rolling-back` Rampart's start is refused, so the run has something to put back.
 */
export function cutDeps(
  step: JournalStep,
  deps: RestoreDeps,
  exit: (code: number) => never,
): RestoreDeps {
  const services: RestoreDeps['services'] =
    step === 'rolling-back'
      ? {
          stop: deps.services.stop,
          start: (name) =>
            Promise.reject(
              new Error(`${name}'s start is refused, so the restore puts back what it changed`),
            ),
        }
      : deps.services;
  return {
    ...deps,
    services,
    checkpoint: (reached) => {
      if (reached === step) exit(CUT_EXIT);
    },
  };
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const refused = cutRefusal(process.env, process.platform);
  const parsed = parseCut(process.argv.slice(2));
  if (refused !== null || 'problem' in parsed) {
    process.stderr.write(
      `${CUT_USAGE}\n${refused ?? ('problem' in parsed ? parsed.problem : '')}\n`,
    );
    process.exitCode = 2;
  } else {
    const now = () => new Date();
    const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
    const real: RestoreDeps = {
      run: runTool,
      services: serviceControl({ run: runTool, now, sleep }),
      health: httpHealth,
      out: (line) => writeSync(1, `${line}\n`),
      err: (line) => writeSync(2, `${line}\n`),
      now,
      sleep,
    };
    const deps = cutDeps(parsed.step, real, (code) => {
      writeSync(2, `restore-cut: cut short at ${parsed.step}\n`);
      process.exit(code);
    });
    void runRestore(parsed.argv, deps).then((code) => {
      process.exitCode = code;
    });
  }
}
