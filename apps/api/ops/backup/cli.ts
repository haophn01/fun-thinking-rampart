// The backup engine's entry (`dist/backup.js`, contract "The engine"):
//   node backup.js <command> --data-dir <dir> [--parent-pid <pid>] [args]
// Everything it does is `runCli` in engine.ts; this only hands it the process's own streams.
import { readAll, runCli } from './engine';

process.exitCode = await runCli(process.argv.slice(2), {
  env: process.env,
  readStdin: () => readAll(process.stdin),
  out: (line) => {
    process.stdout.write(`${line}\n`);
  },
  err: (line) => {
    process.stderr.write(`${line}\n`);
  },
});
