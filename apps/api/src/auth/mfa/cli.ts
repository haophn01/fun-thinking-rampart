// `pnpm admin:reset-mfa <email>`: local recovery for a user who lost their authenticator and
// recovery codes. It opens the existing database at DATABASE_URL (never creating or migrating
// one), chains any audit events written before the hash chain (once, as the server's start
// would), runs the same `resetMfa` as the admin route inside one transaction, and prints plain
// text. It never prints a secret, a code, a hash or the database password, and a database error
// only by its code and the names it gives, as the logger logs one (`describeFailure`).
import { eq, sql } from 'drizzle-orm';
import { chainAuditLog } from '../../audit/chain';
import { loadConfig } from '../../config';
import { first, openPgDb, writeTx, type AppDb } from '../../db';
import { user } from '../../db/tables';
import { createLogger } from '../../logger';
import { describeUrl, redactPassword } from '../../security/database-url';
import { resetMfa } from './reset';

const USAGE = 'Usage: pnpm admin:reset-mfa <email>';
const NO_URL = 'DATABASE_URL is not set: Rampart keeps its data in Postgres (see the Smoke recipe)';
const NOT_MIGRATED = 'Start Rampart once to update the database, then run this again.';

export interface CliResult {
  code: 0 | 1 | 2;
  message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** `error` as the logger's `err` serializer gives it, read back from one captured line. */
function asLogged(error: unknown): Record<string, unknown> {
  let line = '';
  const capture = createLogger('error', {
    write: (chunk: string) => {
      line = chunk;
    },
  });
  capture.error({ err: error });
  const parsed: unknown = JSON.parse(line);
  return isRecord(parsed) && isRecord(parsed.err) ? parsed.err : {};
}

/**
 * The names a database error is logged by: the logger keeps only its type, code, constraint,
 * table and column (never its message, statement, parameters or detail). Null for another error.
 */
function databaseErrorText(logged: Record<string, unknown>): string | null {
  if ('message' in logged) return null;
  const code = typeof logged.errorCode === 'string' ? logged.errorCode : 'with no code';
  const names = (['constraint', 'table', 'column'] as const)
    .filter((name) => typeof logged[name] === 'string')
    .map((name) => `${name} ${String(logged[name])}`);
  const words = typeof logged.errorCode === 'string' ? PLAIN_WORDS[logged.errorCode] : undefined;
  return `database error ${code}${words === undefined ? '' : `: ${words}`}${names.length > 0 ? ` (${names.join(', ')})` : ''}`;
}

/** What the SQLSTATEs an IT person meets most often mean, since the server's message isn't shown. */
const PLAIN_WORDS: Readonly<Record<string, string>> = {
  '3D000': "the database doesn't exist",
  '28P01': 'the password was refused',
  '28000': "this role can't sign in",
  '42501': "the database role doesn't have the right to do this",
  '53300': 'the server has too many connections',
  '57P03': 'the server is starting up or shutting down',
};

/**
 * What a failure prints: a database error, or an error holding one, by the logger's rule (its
 * code and names, never its values); any other error by its message, without the URL's password.
 */
export function describeFailure(error: unknown, databaseUrl: string | null): string {
  const logged = asLogged(error);
  const own = databaseErrorText(logged);
  if (own !== null) return own;
  // An error that holds a database error keeps its own message; its cause is logged by the rule.
  const cause = isRecord(logged.cause) ? databaseErrorText(logged.cause) : null;
  const message =
    typeof logged.message === 'string' && logged.message !== ''
      ? logged.message
      : error instanceof Error
        ? error.message
        : 'unknown error';
  const safe = databaseUrl === null ? message : redactPassword(message, databaseUrl);
  return cause === null ? safe : `${safe}: ${cause}`;
}

/** Whether the database has the schema this CLI needs (the MFA columns), without changing it. */
async function hasSchema(db: AppDb): Promise<boolean> {
  const rows = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from information_schema.columns
    where table_schema = 'public' and table_name = 'user' and column_name = 'mfa_enrolled_at'`);
  return first(rows)?.n === 1;
}

/** Runs the reset for `args` against the database at `databaseUrl`; touches nothing else. */
export async function runResetMfa(
  args: readonly string[],
  databaseUrl: string | null,
  now: Date = new Date(),
): Promise<CliResult> {
  const [rawEmail, ...extra] = args;
  if (rawEmail === undefined || extra.length > 0) return { code: 2, message: USAGE };
  const email = rawEmail.trim().toLowerCase();
  if (databaseUrl === null) return { code: 1, message: NO_URL };

  const handle = openPgDb(databaseUrl, { max: 1 });
  try {
    let migrated: boolean;
    try {
      migrated = await hasSchema(handle.db);
    } catch (error) {
      return {
        code: 1,
        message: `Could not reach the database at ${describeUrl(databaseUrl)}: ${describeFailure(error, databaseUrl)}`,
      };
    }
    if (!migrated) return { code: 1, message: NOT_MIGRATED };

    // Before the reset's event, so it links into a chain that covers every earlier event.
    await chainAuditLog(handle.db);
    // writeTx takes the write lock: the running app may append events from its own pool.
    const outcome = await writeTx(handle.db, async (tx) => {
      const row = first(
        await tx.select({ id: user.id }).from(user).where(eq(user.email, email)).limit(1),
      );
      if (!row) return 'unknown' as const;
      return (await resetMfa(tx, row.id, { actorUserId: null, requestId: null, now }))
        ? ('reset' as const)
        : ('nothing' as const);
    });
    if (outcome === 'unknown') return { code: 1, message: `No user with the email ${email}.` };
    if (outcome === 'nothing') {
      return { code: 0, message: `${email} has no two-step sign-in set up. Nothing changed.` };
    }
    return {
      code: 0,
      message: `Two-step sign-in reset for ${email}. They set it up again at their next sign-in, and all their sessions have ended.`,
    };
  } finally {
    await handle.close();
  }
}

async function main(): Promise<void> {
  let url: string | null = null;
  try {
    const config = loadConfig(process.env);
    url = config.databaseUrl;
    const result = await runResetMfa(process.argv.slice(2), url);
    (result.code === 0 ? console.log : console.error)(result.message);
    process.exitCode = result.code;
  } catch (error) {
    console.error(`Could not reset: ${describeFailure(error, url)}`);
    process.exitCode = 1;
  }
}

await main();
