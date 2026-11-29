import { describe, expect, it } from 'vitest';
import {
  describeUrl,
  isLoopbackHost,
  parseUrl,
  readDatabaseUrl,
  redactPassword,
} from './database-url';

// nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up password for the parse tests
const PASSWORD = 'p@ss/w:rd u1'; // gitleaks:allow
const ENCODED = encodeURIComponent(PASSWORD);

/** The reason `value` is refused; fails when it is read. */
function problemOf(value: string): string {
  const reading = readDatabaseUrl(value);
  if (reading.problem === null) return expect.unreachable(`expected ${value} to be refused`);
  return reading.problem;
}

describe('readDatabaseUrl', () => {
  it("reads where a URL connects from the URL's own parts", () => {
    expect(readDatabaseUrl(`postgres://ra%40mp:${ENCODED}@db.internal:6543/my%20db`)).toEqual({
      problem: null,
      target: {
        host: 'db.internal',
        port: 6543,
        database: 'my db',
        user: 'ra@mp',
        password: PASSWORD,
        sslmode: null,
        channelBinding: null,
        applicationName: null,
      },
    });
    // No port is 5432; an IPv6 host loses its brackets; no password is empty; the scheme's case
    // and postgresql:// don't matter.
    expect(readDatabaseUrl('POSTGRESQL://rampart@[::1]/rampart').target).toEqual({
      host: '::1',
      port: 5432,
      database: 'rampart',
      user: 'rampart',
      password: '',
      sslmode: null,
      channelBinding: null,
      applicationName: null,
    });
    // The three parameters it keeps, each read as given.
    expect(
      readDatabaseUrl(
        'postgres://rampart@db.internal/rampart?sslmode=verify-full&channel_binding=require&application_name=rampart%20worker',
      ).target,
    ).toMatchObject({
      sslmode: 'verify-full',
      channelBinding: 'require',
      applicationName: 'rampart worker',
    });
    // A parameter's name is read decoded, as postgres.js reads it; a #fragment means nothing to
    // either and is left out, as before.
    expect(
      readDatabaseUrl('postgres://rampart@db.internal/rampart?ssl%6Dode=require#u1').target,
    ).toMatchObject({ host: 'db.internal', database: 'rampart', sslmode: 'require' });
    expect(readDatabaseUrl('postgres://rampart@db.internal/rampart?ho%73t=elsewhere').problem).toBe(
      'must not carry the parameter host (only sslmode, channel_binding and application_name)',
    );
    // A malformed escape is kept as written, as postgres.js keeps it.
    // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up password with a bad escape
    const malformed = 'postgres://rampart:50%zz@db.internal/rampart'; // gitleaks:allow
    expect(readDatabaseUrl(malformed).target?.password).toBe('50%zz');
  });

  it('refuses what it would read differently from postgres.js, naming the part', () => {
    const refused: [value: string, problem: string][] = [
      ['not a url', 'must be a postgres:// URL'],
      [`postgres://rampart@db.internal/rampart `, 'must be a postgres:// URL'],
      ['http://rampart@db.internal/rampart', 'must start with postgres:// or postgresql://'],
      ['postgres:///rampart', 'must name a host'],
      ['postgres://rampart@db.one,db.two/rampart', 'must name one host, by name or IP address'],
      ['postgres://rampart@%2Ftmp/rampart', 'must name one host, by name or IP address'],
      ['postgres://rampart@db%2Einternal/rampart', 'must name one host, by name or IP address'],
      ['postgres://rampart@db.internal:0/rampart', 'must give a port from 1 to 65535'],
      ['postgres://rampart@db.internal', 'must name exactly one database'],
      ['postgres://rampart@db.internal/a/b', 'must name exactly one database'],
      [`postgres://:${ENCODED}@db.internal/rampart`, 'must name a user'],
      ['postgres://db.internal/rampart', 'must name a user'],
      [
        'postgres://rampart@db.internal/rampart?host=elsewhere',
        'must not carry the parameter host (only sslmode, channel_binding and application_name)',
      ],
      [
        'postgres://rampart@db.internal/rampart?ssl=1&port=2&ssl=3',
        'must not carry the parameters ssl, port (only sslmode, channel_binding and application_name)',
      ],
      [
        'postgres://rampart@db.internal/rampart?u1%2Fsecret=1',
        'must not carry a parameter other than sslmode, channel_binding and application_name',
      ],
      [
        'postgres://rampart@db.internal/rampart?sslmode=REQUIRE',
        'sslmode must be one of disable, allow, prefer, require, verify-ca, verify-full',
      ],
      [
        'postgres://rampart@db.internal/rampart?sslmode=require&sslmode=require',
        'must give sslmode at most once',
      ],
      [
        'postgres://rampart@db.internal/rampart?channel_binding=always',
        'channel_binding must be one of disable, prefer, require',
      ],
      [
        'postgres://rampart@db.internal/rampart?application_name=a%07b',
        'application_name must not hold a control character',
      ],
    ];
    for (const [value, problem] of refused) expect(problemOf(value), value).toBe(problem);
    // No reason repeats a value: not the password, not a parameter's value or odd name.
    const reasons = refused.map(([value]) => problemOf(value)).join('\n');
    for (const value of [PASSWORD, ENCODED, 'elsewhere', 'secret', 'always', 'db.one']) {
      expect(reasons).not.toContain(value);
    }
  });
});

describe('describeUrl and redactPassword', () => {
  it('name a URL without its credentials', () => {
    const url = `postgres://ra%40mp:${ENCODED}@db.internal:6543/rampart?sslmode=require`;
    expect(describeUrl(url)).toBe('db.internal:6543/rampart');
    expect(describeUrl('postgres://rampart@[::1]/rampart')).toBe('[::1]:5432/rampart');
    expect(describeUrl('not a url')).toBe('an unparsable URL');
    const text = `failed for ${url} with ${PASSWORD}`;
    const redacted = redactPassword(text, url);
    expect(redacted).not.toContain(PASSWORD);
    expect(redacted).not.toContain(ENCODED);
    expect(redacted).toBe(`failed for ${url.replace(ENCODED, '***')} with ***`);
  });
});

describe('isLoopbackHost', () => {
  it('isLoopbackHost knows exactly the loopback names', () => {
    for (const host of ['127.0.0.1', '::1', 'localhost', 'LOCALHOST', 'LocalHost']) {
      expect(isLoopbackHost(host), host).toBe(true);
    }
    for (const host of [
      '127.0.0.2',
      '127.1',
      '0.0.0.0',
      'localhost.',
      'localhost.localdomain',
      'my-localhost',
      '[::1]',
      '0:0:0:0:0:0:0:1',
      '::ffff:127.0.0.1',
      '::',
      ' 127.0.0.1',
      '',
      'db.internal',
      '10.0.0.5',
    ]) {
      expect(isLoopbackHost(host), host).toBe(false);
    }
  });

  it('reads the host as readDatabaseUrl gives it, brackets and spelling resolved', () => {
    const hostOf = (url: string) => readDatabaseUrl(url).target?.host ?? '';
    // The URL parser writes an IPv6 address in its short form, so the long form is loopback too.
    for (const url of [
      'postgres://u@127.0.0.1/db',
      'postgres://u@[::1]:5433/db',
      'postgres://u@[0:0:0:0:0:0:0:1]/db',
      'postgres://u@LocalHost/db',
    ]) {
      expect(isLoopbackHost(hostOf(url)), url).toBe(true);
    }
    for (const url of ['postgres://u@127.0.0.2/db', 'postgres://u@localhost./db']) {
      expect(isLoopbackHost(hostOf(url)), url).toBe(false);
    }
  });
});

describe('parseUrl', () => {
  it('parses a URL, and refuses one with whitespace anywhere or none at all', () => {
    expect(parseUrl('https://objects.example.test')?.hostname).toBe('objects.example.test');
    for (const bad of [
      '',
      'not a url',
      ' https://x.test',
      'https://x.test ',
      'https://x.test/a\tb',
    ]) {
      expect(parseUrl(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});
