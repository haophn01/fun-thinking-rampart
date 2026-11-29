import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// docker-compose.install.yml: an install's own Postgres and bucket, apart from the dev file whose
// credentials are public. The runbook (docs/runbook-sqlite-to-postgres.md) starts it with the
// install's env file loaded; tests/repo/runbook.test.ts checks that the two agree.

interface Service {
  image?: string;
  environment?: Record<string, unknown>;
  ports?: string[];
  expose?: unknown[];
  volumes?: string[];
  healthcheck?: { test?: string[] | string };
  depends_on?: Record<string, { condition?: string }>;
  entrypoint?: string[] | string;
  command?: string[] | string;
  restart?: string;
  security_opt?: string[];
  privileged?: boolean;
  network_mode?: string;
  cap_add?: unknown[];
  pid?: string;
  ipc?: string;
  logging?: { driver?: string; options?: Record<string, unknown> };
  stop_grace_period?: string;
}
interface Volume {
  name?: string;
  external?: boolean;
}
interface Compose {
  name?: string;
  services?: Record<string, Service>;
  volumes?: Record<string, Volume | null>;
}

const root = join(import.meta.dirname, '..', '..');
const INSTALL_FILE = join(root, 'docker-compose.install.yml');

function installText(): string {
  expect(existsSync(INSTALL_FILE), 'docker-compose.install.yml').toBe(true);
  return readFileSync(INSTALL_FILE, 'utf8').replace(/\r\n/g, '\n');
}

function load(path: string): Compose {
  return parse(readFileSync(path, 'utf8')) as Compose;
}

/** The variables an install's env file sets for compose, and the only ones the file reads. */
const INSTALL_VARIABLES = [
  'RAMPART_INSTALL_PG_PASSWORD',
  'RAMPART_INSTALL_S3_SECRET',
  'RAMPART_INSTALL_PG_PORT',
  'RAMPART_INSTALL_S3_PORT',
  'RAMPART_INSTALL_VOLUME_PREFIX',
] as const;

/** `${NAME:?message}`: compose refuses to run while NAME is unset or empty, naming it. */
const required = (name: string) => `\\$\\{${name}:\\?[^}]+\\}`;

/** A published port on loopback whose host port is a required variable, and nothing else. */
const portPattern = (name: string, containerPort: number) =>
  new RegExp(`^127\\.0\\.0\\.1:${required(name)}:${String(containerPort)}$`);

/** A command or healthcheck as one string, whichever form compose was given. */
function joined(value: string[] | string | undefined): string {
  return Array.isArray(value) ? value.join(' ') : (value ?? '');
}

/** Every key and string value in the parsed file: what compose interpolates (not comments). */
function strings(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(strings);
  if (node !== null && typeof node === 'object') {
    return Object.entries(node).flatMap(([key, value]) => [key, ...strings(value)]);
  }
  return [];
}

function service(compose: Compose, name: string): Service {
  const found = compose.services?.[name];
  expect(found, `service ${name}`).toBeDefined();
  return found ?? {};
}

describe('docker-compose.install.yml', () => {
  it("an install's services are pinned, private and persistent", () => {
    // The check itself: a default, a bare variable, a fixed port, an open bind and a bare port
    // all fail.
    const pgPort = portPattern('RAMPART_INSTALL_PG_PORT', 5432);
    for (const bad of [
      '127.0.0.1:${RAMPART_INSTALL_PG_PORT:-3801}:5432',
      '127.0.0.1:${RAMPART_INSTALL_PG_PORT}:5432',
      '127.0.0.1:3801:5432',
      '0.0.0.0:${RAMPART_INSTALL_PG_PORT:?set it}:5432',
      '${RAMPART_INSTALL_PG_PORT:?set it}:5432',
      '5432',
    ]) {
      expect(pgPort.test(bad), bad).toBe(false);
    }
    expect(pgPort.test('127.0.0.1:${RAMPART_INSTALL_PG_PORT:?set it}:5432')).toBe(true);

    const text = installText();
    const install = parse(text) as Compose;
    const dev = load(join(root, 'docker-compose.yml'));

    // Its own project, with the dev file's three services on the dev file's image digests.
    expect(install.name).toBe('rampart-install');
    expect(Object.keys(install.services ?? {})).toEqual(['postgres', 'rustfs', 'rustfs-init']);
    for (const name of ['postgres', 'rustfs', 'rustfs-init']) {
      const image = service(install, name).image;
      expect(image, name).toMatch(/@sha256:[0-9a-f]{64}$/);
      expect(image, name).toBe(service(dev, name).image);
    }

    // Every setting the file reads is one of the install's five, each required with no default,
    // and each one is read. No secret, port or volume is written as a literal.
    const values = strings(install);
    const used = values.flatMap((value) =>
      [...value.matchAll(/\$\{([^}]*)\}/g)].map((match) => match[1] ?? ''),
    );
    for (const expression of used) {
      expect(expression, expression).toMatch(/^[A-Z][A-Z0-9_]*:\?\S/);
    }
    const names = new Set(used.map((expression) => expression.split(':')[0]));
    expect([...names].sort()).toEqual([...INSTALL_VARIABLES].sort());
    for (const value of values) {
      expect(value.replace(/\$\{[^}]*\}/g, ''), 'a $NAME without braces').not.toMatch(/\$/);
    }
    expect(text).not.toContain('rampart-dev-secret'); // gitleaks:allow (the dev file's public value)

    const postgres = service(install, 'postgres');
    const rustfs = service(install, 'rustfs');
    const init = service(install, 'rustfs-init');

    // Postgres: its password from the env file, and a database whose case folding is ASCII only,
    // as SQLite's NOCASE was (citext follows the database's ctype).
    const pgEnv = postgres.environment ?? {};
    expect(Object.keys(pgEnv).sort()).toEqual([
      'POSTGRES_DB',
      'POSTGRES_INITDB_ARGS',
      'POSTGRES_PASSWORD',
      'POSTGRES_USER',
    ]);
    expect(pgEnv.POSTGRES_USER).toBe('rampart');
    expect(pgEnv.POSTGRES_DB).toBe('rampart');
    expect(String(pgEnv.POSTGRES_PASSWORD)).toMatch(
      new RegExp(`^${required('RAMPART_INSTALL_PG_PASSWORD')}$`),
    );
    expect(pgEnv.POSTGRES_INITDB_ARGS).toBe('--locale=C --encoding=UTF8');
    expect(postgres.ports).toHaveLength(1);
    expect(postgres.ports?.[0]).toMatch(pgPort);
    expect(joined(postgres.healthcheck?.test)).toContain('pg_isready -U rampart -d rampart');

    // RustFS: its root secret from the env file, the S3 port only, and no console at all.
    const s3Env = rustfs.environment ?? {};
    expect(s3Env.RUSTFS_ACCESS_KEY).toBe('rampart');
    expect(String(s3Env.RUSTFS_SECRET_KEY)).toMatch(
      new RegExp(`^${required('RAMPART_INSTALL_S3_SECRET')}$`),
    );
    expect(s3Env.RUSTFS_REGION).toBe('us-east-1');
    expect(s3Env.RUSTFS_ADDRESS).toBe(':9000');
    expect(s3Env.RUSTFS_CONSOLE_ENABLE).toBe('false');
    expect(s3Env.RUSTFS_CONSOLE_ADDRESS).toBeUndefined();
    expect(rustfs.ports).toHaveLength(1);
    expect(rustfs.ports?.[0]).toMatch(portPattern('RAMPART_INSTALL_S3_PORT', 9000));
    expect(rustfs.expose).toBeUndefined();
    expect(joined(rustfs.healthcheck?.test)).toContain('http://127.0.0.1:9000/health/ready');

    // The init makes the private bucket rampart once RustFS is healthy, signing in as its root
    // user with the env file's secret, and stops at the first failure. It publishes nothing.
    expect(init.depends_on).toEqual({ rustfs: { condition: 'service_healthy' } });
    expect(String(init.environment?.RC_HOST_local)).toMatch(
      new RegExp(`^http://rampart:${required('RAMPART_INSTALL_S3_SECRET')}@rustfs:9000$`),
    );
    expect(joined(init.entrypoint)).toBe('sh -ec');
    const script = joined(init.command);
    expect(script).toContain('rc bucket create local/rampart --ignore-existing');
    expect(script).toContain('rc bucket anonymous set private local/rampart');
    expect(init.ports).toBeUndefined();
    expect(init.volumes).toBeUndefined();
    expect(init.restart).toBe('no');

    // The data lives in two volumes named by the prefix and made outside compose: external, so
    // no compose command creates or deletes them, `down -v` included.
    const volume = (key: string, suffix: string) => {
      const declared = install.volumes?.[key] ?? {};
      expect(declared.external, key).toBe(true);
      expect(String(declared.name), key).toMatch(
        new RegExp(`^${required('RAMPART_INSTALL_VOLUME_PREFIX')}-${suffix}$`),
      );
    };
    expect(Object.keys(install.volumes ?? {})).toEqual(['pgdata', 's3data']);
    volume('pgdata', 'pgdata');
    volume('s3data', 's3data');
    expect(postgres.volumes).toEqual(['pgdata:/var/lib/postgresql/data']);
    expect(rustfs.volumes).toEqual(['s3data:/data']);

    // Both services come back when Docker restarts, unless someone stopped them, and keep their
    // logs bounded; Postgres gets time to stop cleanly before a cold backup.
    for (const [name, each] of [
      ['postgres', postgres],
      ['rustfs', rustfs],
    ] as const) {
      expect(each.restart, name).toBe('unless-stopped');
      expect(each.logging, name).toEqual({
        driver: 'json-file',
        options: { 'max-size': '10m', 'max-file': '3' },
      });
    }
    expect(postgres.stop_grace_period).toBe('1m');

    // No privilege beyond the image's own: no new privileges, and nothing privileged or shared
    // with the host.
    for (const [name, each] of Object.entries(install.services ?? {})) {
      expect(each.security_opt, name).toEqual(['no-new-privileges:true']);
      expect(each.privileged, name).toBeUndefined();
      expect(each.network_mode, name).toBeUndefined();
      expect(each.cap_add, name).toBeUndefined();
      expect(each.pid, name).toBeUndefined();
      expect(each.ipc, name).toBeUndefined();
    }
  });
});
