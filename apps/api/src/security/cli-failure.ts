// How the commands an IT person runs on the Rampart computer (`admin:reset-mfa`,
// `admin:reset-password`) print a failure: a database error by its code and the names it gives,
// as the logger logs one, never its message, statement, parameters or the database password.
import { describeDatabaseError } from '../logger';
import { redactPassword } from './database-url';

/**
 * A database error by the names the logger logs it by (`describeDatabaseError`: its type, code,
 * constraint, table and column, never its message, statement, parameters or detail). Null for
 * another error.
 */
function databaseErrorText(error: unknown): string | null {
  const logged = describeDatabaseError(error);
  if (logged === null) return null;
  const code = logged.errorCode ?? 'with no code';
  const names = (['constraint', 'table', 'column'] as const)
    .filter((name) => logged[name] !== undefined)
    .map((name) => `${name} ${logged[name] ?? ''}`);
  const words = logged.errorCode === undefined ? undefined : PLAIN_WORDS[logged.errorCode];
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
  const own = databaseErrorText(error);
  if (own !== null) return own;
  // An error that holds a database error keeps its own message; its cause is told by the rule.
  const cause = error instanceof Error ? databaseErrorText(error.cause) : null;
  const message = error instanceof Error && error.message !== '' ? error.message : 'unknown error';
  const safe = databaseUrl === null ? message : redactPassword(message, databaseUrl);
  return cause === null ? safe : `${safe}: ${cause}`;
}
