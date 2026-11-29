// `corepack pnpm migrate:sqlite-to-postgres --sqlite <file> --files <folder> [--check]`: copies a
// Rampart install from SQLite and its files folder into an empty Postgres and the bucket, and
// verifies it (see runCli and migrateSqliteToPostgres). Exits 0 only after RESULT: OK.
import { runCli } from './run';

process.exitCode = await runCli(process.argv.slice(2), process.env, {
  out: (line) => {
    process.stdout.write(`${line}\n`);
  },
  err: (line) => {
    process.stderr.write(`${line}\n`);
  },
});
