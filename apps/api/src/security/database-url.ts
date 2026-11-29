// Reading a database URL, and naming one in a message without its credentials: the CLI,
// db:migrate and the test setup all report connection failures, and none may print the password.
//
// postgres.js 4.1.1 takes settings from a URL's query (host, port, database, user, ssl, server
// options and more) and from PG* variables for whatever a URL leaves out. So a URL is read here,
// by one rule, into the parts the app connects with, and anything else in it is refused:
// `loadConfig`, `openPgDb` and the migration tool all go through `readDatabaseUrl`.

/** The sslmodes a URL may give, spelled as libpq spells them. */
export const SSL_MODES = [
  'disable',
  'allow',
  'prefer',
  'require',
  'verify-ca',
  'verify-full',
] as const;
export type SslMode = (typeof SSL_MODES)[number];

/**
 * channel_binding as libpq spells it. postgres.js 4.1.1 honours it: require refuses a login that
 * isn't SCRAM-SHA-256-PLUS bound to the server's TLS certificate (a cleartext or MD5 password, or
 * a server that doesn't offer the binding), and prefer, its default, binds when it can.
 */
export const CHANNEL_BINDINGS = ['disable', 'prefer', 'require'] as const;
export type ChannelBinding = (typeof CHANNEL_BINDINGS)[number];

/** The only query parameters a database URL may carry, each at most once. */
export const DATABASE_URL_PARAMETERS = ['sslmode', 'channel_binding', 'application_name'] as const;

/** Where a URL connects and as whom, from its own parts. */
export interface DatabaseTarget {
  /** A host name or an IP address; an IPv6 address without its brackets. */
  host: string;
  /** The URL's port, or 5432 when it has none. */
  port: number;
  /** Decoded, as postgres.js decodes it. */
  database: string;
  /** Decoded. */
  user: string;
  /** Decoded; empty when the URL has none. Never log it. */
  password: string;
  sslmode: SslMode | null;
  channelBinding: ChannelBinding | null;
  applicationName: string | null;
}

/** A URL's target, or why it is refused: a reason that never holds any part of the URL. */
export type DatabaseUrlReading =
  { target: DatabaseTarget; problem: null } | { target: null; problem: string };

const DEFAULT_PORT = 5432;

/** One host: a name of letters, digits, dots, hyphens and underscores, or a bracketed IPv6. */
const ONE_HOST = /^(?:[A-Za-z0-9._-]+|\[[0-9A-Fa-f:.]+\])$/;

/**
 * A parameter name that can be shown. Anything else could be part of a password typed into the
 * wrong place, so it is refused without being named.
 */
const SHOWN_NAME = /^[A-Za-z][A-Za-z0-9_]{0,62}$/;

const KEPT = 'only sslmode, channel_binding and application_name';

/** The names that mean this computer, as `readDatabaseUrl` gives a host (IPv6 without brackets). */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', 'localhost']);

/**
 * True for exactly `127.0.0.1`, `::1` and `localhost` (in any case): the hosts a database URL may
 * name without TLS. Anything else, `127.0.0.2`, `0.0.0.0` and `localhost.` included, is another
 * computer as far as these rules go. The URL parser already writes a long IPv6 loopback as `::1`.
 */
export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.toLowerCase());
}

/** Parses a URL, or null. Whitespace anywhere is refused: the parser would trim it. */
export function parseUrl(value: string): URL | null {
  if (/\s/.test(value)) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** Percent-decoded, or as written when an escape is malformed, as postgres.js decodes it. */
function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Whether `text` holds a C0 control character or DEL. */
function hasControl(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

type KeptParameters = Pick<DatabaseTarget, 'sslmode' | 'channelBinding' | 'applicationName'>;

/** The three parameters a URL may carry, or why its query is refused. */
function readParameters(query: URLSearchParams): KeptParameters | string {
  const named: string[] = [];
  let unnamed = false;
  for (const name of query.keys()) {
    if ((DATABASE_URL_PARAMETERS as readonly string[]).includes(name)) continue;
    if (!SHOWN_NAME.test(name)) unnamed = true;
    else if (!named.includes(name)) named.push(name);
  }
  if (named.length > 0) {
    const noun = named.length === 1 ? 'parameter' : 'parameters';
    return `must not carry the ${noun} ${named.join(', ')} (${KEPT})`;
  }
  if (unnamed) {
    return 'must not carry a parameter other than sslmode, channel_binding and application_name';
  }

  for (const name of DATABASE_URL_PARAMETERS) {
    if (query.getAll(name).length > 1) return `must give ${name} at most once`;
  }
  const sslmode = query.get('sslmode');
  if (sslmode !== null && !(SSL_MODES as readonly string[]).includes(sslmode)) {
    return `sslmode must be one of ${SSL_MODES.join(', ')}`;
  }
  const channelBinding = query.get('channel_binding');
  if (
    channelBinding !== null &&
    !(CHANNEL_BINDINGS as readonly string[]).includes(channelBinding)
  ) {
    return `channel_binding must be one of ${CHANNEL_BINDINGS.join(', ')}`;
  }
  const applicationName = query.get('application_name');
  if (applicationName !== null && hasControl(applicationName)) {
    return 'application_name must not hold a control character';
  }
  return {
    sslmode: sslmode as SslMode | null,
    channelBinding: channelBinding as ChannelBinding | null,
    applicationName,
  };
}

/**
 * Where `value` connects, from its own parts only, or why it is refused. A refusal names the part
 * or the parameter, never a value. Refused, besides a URL that isn't one: more than one host or a
 * host postgres.js would decode (it can name a socket path), port 0 and no user (postgres.js
 * would take PGPORT or PGUSER), anything but one database, and any query parameter but sslmode,
 * channel_binding and application_name, each at most once.
 */
export function readDatabaseUrl(value: string): DatabaseUrlReading {
  const refuse = (problem: string): DatabaseUrlReading => ({ target: null, problem });
  const url = parseUrl(value);
  if (url === null) return refuse('must be a postgres:// URL');
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    return refuse('must start with postgres:// or postgresql://');
  }
  if (url.hostname === '') return refuse('must name a host');
  if (!ONE_HOST.test(url.hostname)) return refuse('must name one host, by name or IP address');
  const port = url.port === '' ? DEFAULT_PORT : Number(url.port);
  if (port < 1) return refuse('must give a port from 1 to 65535');
  const segments = url.pathname.split('/').slice(1);
  const [database] = segments;
  if (segments.length !== 1 || database === undefined || database === '') {
    return refuse('must name exactly one database');
  }
  const user = decoded(url.username);
  if (user === '') return refuse('must name a user');
  const parameters = readParameters(url.searchParams);
  if (typeof parameters === 'string') return refuse(parameters);
  return {
    problem: null,
    target: {
      host: url.hostname.replace(/^\[(.*)\]$/, '$1'),
      port,
      database: decoded(database),
      user,
      password: decoded(url.password),
      ...parameters,
    },
  };
}

/** `text` with the URL's password (raw and decoded) replaced, so no message can leak it. */
export function redactPassword(text: string, url: string): string {
  let password: string;
  try {
    password = new URL(url).password;
  } catch {
    return text;
  }
  if (password === '') return text;
  let decodedPassword = password;
  try {
    decodedPassword = decodeURIComponent(password);
  } catch {
    // A malformed escape: only the raw form can appear.
  }
  return text.split(password).join('***').split(decodedPassword).join('***');
}

/**
 * host:port/database of a URL, never its credentials. For a URL `readDatabaseUrl` reads, that is
 * exactly where `openPgDb` connects.
 */
export function describeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}:${parsed.port || '5432'}${parsed.pathname}`;
  } catch {
    return 'an unparsable URL';
  }
}
