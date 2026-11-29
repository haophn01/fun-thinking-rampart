import { ConfigError, loadConfig } from '../../src/config';
import { parseArgs, USAGE } from './args';
import { describeError, Scrubber } from './errors';
import { migrateSqliteToPostgres } from './migrate';
import { failed, NOTHING_WRITTEN } from './report';
import { settingsProblems } from './settings';

// The command: its flags, its settings through the app's `loadConfig`, then the run. The usage
// goes to stderr after a flag error, to stdout for --help; every report line goes to stdout.

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
}

/** Runs the command for `argv` with the settings in `env`; resolves to its exit code. */
export async function runCli(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  io: CliIo,
): Promise<number> {
  const args = parseArgs(argv);
  if (args.kind === 'help') {
    io.out(USAGE);
    return 0;
  }
  if (args.kind === 'error') {
    io.err(args.message);
    io.err('');
    io.err(USAGE);
    return 1;
  }
  const refuse = (reason: string) => {
    io.out(failed(reason));
    io.out(NOTHING_WRITTEN);
    return 1;
  };
  try {
    let config;
    try {
      config = loadConfig(env);
    } catch (error) {
      // Its message names each bad setting and why, never a value.
      if (error instanceof ConfigError) return refuse(error.message);
      throw error;
    }
    const problems = settingsProblems(config);
    if (problems.length > 0) return refuse(problems.join('; '));
    const result = await migrateSqliteToPostgres({
      sqlitePath: args.sqlite,
      filesPath: args.files,
      check: args.check,
      config,
      print: (line) => {
        io.out(line);
      },
    });
    return result.ok ? 0 : 1;
  } catch (error) {
    // Nothing should reach here; if it does, it is described as any failure is, with no secret.
    const scrubber = new Scrubber(env.DATABASE_URL ?? '', [
      env.S3_SECRET_ACCESS_KEY ?? '',
      env.RAMPART_SECRET_KEY ?? '',
    ]);
    io.out(failed(describeError(error, scrubber)));
    return 1;
  }
}
