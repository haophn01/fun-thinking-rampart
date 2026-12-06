import type { FastifyBaseLogger, FastifyReply, FastifyRequest } from 'fastify';
import { pino, type DestinationStream, type LogFn, type Logger } from 'pino';
import type { LogLevel } from './config';
import { redactSecrets } from './security/secret-values';

/**
 * Keys whose value is a credential wherever it shows up: passwords, the CSRF and session tokens,
 * and the MFA codes and secrets later sprints add. `code` is censored too, so a log field holding
 * an error code needs another name (`errorCode`).
 */
export const SECRET_KEYS = [
  'password',
  'currentPassword',
  'newPassword',
  'csrfToken',
  'token',
  'code',
  'recoveryCode',
  'secret',
  // sec-mfa: the enrollment URI carries the TOTP secret; recovery codes are shown once.
  'otpauthUri',
  'recoveryCodes',
  // beta-safety: the Recovery Sheet's words (and the yearly check's one word), a restore's way to
  // open a backup, the backup password, and a new sheet. Words are short and many, so they are
  // never remembered by value.
  'words',
  'word',
  'unlock',
  'backupPassword',
  'sheet',
] as const;

/** Secrets that must never reach a log line. */
export const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["proxy-authorization"]',
  // Bound to the session, so not a credential alone, but it never belongs in a log.
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  // Credential keys a log call might carry, at the top level and one level down (`body.x`).
  ...SECRET_KEYS.flatMap((key) => [key, `*.${key}`]),
];

function serializeRequest(request: FastifyRequest) {
  return {
    method: request.method,
    url: request.url,
    // A copy, so redaction never touches the live headers.
    headers: { ...request.headers },
    remoteAddress: request.ip,
  };
}

function serializeReply(reply: FastifyReply) {
  return { statusCode: reply.statusCode, headers: reply.getHeaders() };
}

// ---------- database errors: logged by their code, never their values ----------

/**
 * What a line says when its error is the database's and the call gave no message: pino would
 * take the error's own, which for a database error can hold the statement and its values.
 */
export const DATABASE_ERROR_MESSAGE = 'database error';

/** An error as pino takes one: anything with a string message. */
type ErrorLike = Error & Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isErrorLike(value: unknown): value is ErrorLike {
  return isRecord(value) && typeof value.message === 'string';
}

/** Its class, as pino names it: its constructor's name, else its `name`. */
function typeName(error: ErrorLike): string {
  const { constructor } = error as { constructor?: unknown };
  return typeof constructor === 'function' && constructor.name !== ''
    ? constructor.name
    : error.name;
}

/**
 * drizzle's query error, whose message and stack hold the statement and every parameter, and
 * postgres.js's server error, whose message can hold a value and whose detail a whole row.
 */
const DATABASE_ERROR_TYPES: ReadonlySet<string> = new Set(['DrizzleQueryError', 'PostgresError']);

/**
 * Fields that mark any error as the database's: a statement, its parameters, or what the server
 * says about a row. postgres.js sets the statement and parameters without enumerating them.
 */
const DATABASE_ERROR_FIELDS = [
  'query',
  'params',
  'parameters',
  'detail',
  'hint',
  'where',
  'internal_query',
] as const;

function isDatabaseError(error: ErrorLike): boolean {
  return (
    DATABASE_ERROR_TYPES.has(typeName(error)) ||
    DATABASE_ERROR_TYPES.has(error.name) ||
    DATABASE_ERROR_FIELDS.some((field) => Object.hasOwn(error, field))
  );
}

/**
 * The errors pino's serializer reaches inside `error`: its cause (whose message and stack pino
 * appends to the error's own), an AggregateError's errors, and any error among its fields.
 */
function errorsInside(error: ErrorLike): ErrorLike[] {
  const inside: unknown[] = [error.cause];
  const { errors } = error;
  if (Array.isArray(errors)) inside.push(...(errors as unknown[]));
  for (const key in error) inside.push(error[key]);
  return inside.filter(isErrorLike);
}

/** Whether `error` or any error inside it is the database's. */
function holdsDatabaseError(error: ErrorLike, seen = new Set<object>()): boolean {
  if (seen.has(error)) return false;
  seen.add(error);
  return (
    isDatabaseError(error) || errorsInside(error).some((inner) => holdsDatabaseError(inner, seen))
  );
}

/** A code or a name a database error is logged by: an identifier, never free text. */
const IDENTIFIER = /^[A-Za-z0-9_$]{1,63}$/;

/** Each field a database error is logged with, and the error's field it is read from. */
const DATABASE_ERROR_NAMES = [
  // Not `code`: a log field of that name is censored as a credential (SECRET_KEYS).
  ['errorCode', 'code'],
  ['constraint', 'constraint_name'],
  ['table', 'table_name'],
  ['column', 'column_name'],
] as const;

/**
 * A database error as its class, its code (the SQLSTATE, or postgres.js's or Node's own) and the
 * constraint, table and column it names, each from it or the first of its causes that has one:
 * drizzle's error holds the server's as its cause. Never its message or stack, the statement,
 * a parameter, or the server's detail, hint or context.
 */
function databaseErrorFields(error: ErrorLike): Record<string, string> {
  const fields: Record<string, string> = { type: typeName(error) };
  const seen = new Set<object>();
  let at: unknown = error;
  while (isErrorLike(at) && !seen.has(at)) {
    seen.add(at);
    for (const [name, field] of DATABASE_ERROR_NAMES) {
      const value = at[field];
      if (!(name in fields) && typeof value === 'string' && IDENTIFIER.test(value)) {
        fields[name] = value;
      }
    }
    at = at.cause;
  }
  return fields;
}

/**
 * The fields the logger logs a database error by: its class, its code and the constraint, table
 * and column it names (`databaseErrorFields`), never its message, statement, parameters or the
 * server's detail. Null for any other error, even one holding a database error as its cause: a
 * caller describes that one by its own message, and its cause by this rule. For the CLIs, which
 * print a failure as the logger would log it.
 */
export function describeDatabaseError(error: unknown): Record<string, string> | null {
  return isErrorLike(error) && isDatabaseError(error) ? databaseErrorFields(error) : null;
}

/**
 * `error` as pino logs it, except that a database error is only `databaseErrorFields`, and an
 * error holding one keeps its own message and stack (pino would append each cause's), with every
 * error inside it, its cause included, serialized by this same rule.
 */
function serializeHolder(error: ErrorLike, seen: Set<object>): Record<string, unknown> {
  if (seen.has(error)) return { type: typeName(error) };
  seen.add(error);
  if (isDatabaseError(error)) return databaseErrorFields(error);
  const serialize = (value: unknown) => (isErrorLike(value) ? serializeHolder(value, seen) : value);
  const out: Record<string, unknown> = {
    type: typeName(error),
    message: error.message,
    stack: error.stack,
  };
  const { errors } = error;
  if (Array.isArray(errors)) out.aggregateErrors = (errors as unknown[]).map(serialize);
  for (const key in error) {
    if (!(key in out)) out[key] = serialize(error[key]);
  }
  if (!('cause' in out) && isErrorLike(error.cause)) out.cause = serialize(error.cause);
  return out;
}

/**
 * The `err` serializer, for every log call that passes an error: pino's own for an error that
 * holds no database error, so those log exactly as before; otherwise `serializeHolder`.
 */
function serializeError(value: unknown): unknown {
  if (!isErrorLike(value)) return value;
  if (!holdsDatabaseError(value)) return pino.stdSerializers.err(value);
  return serializeHolder(value, new Set());
}

/**
 * pino takes a line's message from its error when the call gives none, and Fastify's default
 * error handler gives the error's own message: for a database error, either would be its values.
 * Such a line says `DATABASE_ERROR_MESSAGE` instead.
 */
function logMethod(this: Logger, args: Parameters<LogFn>, method: LogFn): void {
  const [first, message, ...rest] = args as unknown[];
  const err = first instanceof Error ? first : isRecord(first) ? first.err : undefined;
  const ownMessage = !(first instanceof Error) && isRecord(first) && first.msg !== undefined;
  if (
    isErrorLike(err) &&
    isDatabaseError(err) &&
    !ownMessage &&
    (message === undefined || message === err.message)
  ) {
    method.apply(this, [first, DATABASE_ERROR_MESSAGE, ...rest]);
    return;
  }
  method.apply(this, args);
}

/**
 * The api's pino logger: JSON lines to stdout (or `stream`), with secrets redacted and database
 * errors logged by their code, never their values. Secrets are redacted twice over: by key path
 * (`REDACT_PATHS`), and each finished line through the log guard (`security/secret-values.ts`),
 * which replaces every remembered value wherever it sits. Typed as Fastify's base logger so
 * `loggerInstance` keeps the default `FastifyInstance` type.
 */
export function createLogger(level: LogLevel, stream?: DestinationStream): FastifyBaseLogger {
  const options = {
    level,
    redact: { paths: REDACT_PATHS, censor: '[Redacted]' },
    serializers: { req: serializeRequest, res: serializeReply, err: serializeError },
    hooks: { logMethod, streamWrite: redactSecrets },
  };
  return stream === undefined ? pino(options) : pino(options, stream);
}
