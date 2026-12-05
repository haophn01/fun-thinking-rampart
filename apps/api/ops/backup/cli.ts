// The backup engine's entry (`dist/backup.js`, contract "The engine"):
//   node backup.js <command> --data-dir <dir> [--parent-pid <pid>] [args]
//   node backup.js export --out <folder> [--pg-bin <folder>]
// Everything the engine does is `runCli` in engine.ts, and `export` is `runExportCli` in
// export.ts; this only hands them the process's own streams.
import { readAll, runCli, type CliIo } from './engine';
import { runExportCli } from './export';

const io: CliIo = {
  env: process.env,
  readStdin: () => readAll(process.stdin),
  out: (line) => {
    process.stdout.write(`${line}\n`);
  },
  err: (line) => {
    process.stderr.write(`${line}\n`);
  },
};
const [command, ...rest] = process.argv.slice(2);
process.exitCode =
  command === 'export' ? await runExportCli(rest, io) : await runCli(process.argv.slice(2), io);
