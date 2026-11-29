import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Service {
  image?: string;
  environment?: Record<string, unknown>;
  ports?: string[];
  volumes?: string[];
  healthcheck?: { test?: string[] | string };
  depends_on?: Record<string, { condition?: string }>;
  entrypoint?: string[] | string;
  command?: string[] | string;
  restart?: string;
  security_opt?: string[];
  privileged?: boolean;
  network_mode?: string;
}
interface Compose {
  services?: Record<string, Service>;
  volumes?: Record<string, unknown>;
}
interface Workflow {
  jobs?: Record<
    string,
    { env?: Record<string, unknown>; steps?: { uses?: string; with?: Record<string, unknown> }[] }
  >;
}

const root = join(import.meta.dirname, '..', '..');

function loadCompose(): Compose {
  return parse(readFileSync(join(root, 'docker-compose.yml'), 'utf8')) as Compose;
}

function loadWorkflow(): Workflow {
  return parse(readFileSync(join(root, '.github', 'workflows', 'pod-ci.yml'), 'utf8')) as Workflow;
}

function service(name: string): Service {
  const found = loadCompose().services?.[name];
  expect(found, `service ${name}`).toBeDefined();
  return found ?? {};
}

/** A published port bound to loopback, with a host port the developer can move: `${VAR:-n}`. */
const LOCAL_PORT = /^127\.0\.0\.1:\$\{[A-Z][A-Z0-9_]*:-\d+\}:\d+$/;

/** The host port's default, from `127.0.0.1:${VAR:-n}:m`. */
function defaultHostPort(port: string): string | undefined {
  return /:-(\d+)\}/.exec(port)?.[1];
}

/** A command or healthcheck as one string, whichever form compose was given. */
function joined(value: string[] | string | undefined): string {
  return Array.isArray(value) ? value.join(' ') : (value ?? '');
}

/**
 * The ubuntu value of a verify env entry: a plain value, or the ubuntu branch of
 * `${{ matrix.os == 'ubuntu-latest' && '<a>' || '<b>' }}` (ci-workflow.test.ts checks the form).
 */
function ubuntuValue(value: unknown): string {
  const text = String(value);
  return /^\$\{\{\s*matrix\.os\s*==\s*'ubuntu-latest'\s*&&\s*'([^']+)'/.exec(text)?.[1] ?? text;
}

describe('docker-compose.yml', () => {
  it('dev services are pinned, local-only and healthy', () => {
    // The port check itself: an open bind, a fixed host port or a bare port fails.
    for (const bad of ['5432:5432', '0.0.0.0:5432:5432', '127.0.0.1:5432:5432', '5432']) {
      expect(LOCAL_PORT.test(bad), bad).toBe(false);
    }
    expect(LOCAL_PORT.test('127.0.0.1:${POSTGRES_PORT:-5432}:5432')).toBe(true);

    const compose = loadCompose();
    expect(Object.keys(compose.services ?? {})).toEqual(['postgres', 'rustfs', 'rustfs-init']);

    // Data lives in named volumes, declared at the top level, never a host folder.
    const namedVolume = (each: Service, path: string) => {
      const [volume] = each.volumes ?? [];
      const name = volume?.split(':')[0] ?? '';
      expect(volume).toBe(`${name}:${path}`);
      expect(Object.keys(compose.volumes ?? {})).toContain(name);
    };

    const postgres = service('postgres');
    // Postgres 17, pinned by digest (ci-workflow.test.ts checks every image's pin).
    expect(postgres.image).toMatch(/^postgres:17(?:\.\d+)*(?:-[\w.-]+)?@sha256:[0-9a-f]{64}$/);
    expect(postgres.ports).toEqual(['127.0.0.1:${POSTGRES_PORT:-5432}:5432']);
    expect(joined(postgres.healthcheck?.test)).toContain('pg_isready');
    namedVolume(postgres, '/var/lib/postgresql/data');

    // RustFS, the S3 stand-in (pod-docs/decisions.md): the API and its console, both movable.
    const rustfs = service('rustfs');
    expect(rustfs.image).toMatch(/^rustfs\/rustfs:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/);
    expect(rustfs.ports).toEqual([
      '127.0.0.1:${RUSTFS_PORT:-5446}:9000',
      '127.0.0.1:${RUSTFS_CONSOLE_PORT:-5447}:9001',
    ]);
    expect(joined(rustfs.healthcheck?.test)).toContain('http://127.0.0.1:9000/health/ready');
    namedVolume(rustfs, '/data');

    // The init makes the bucket with the CLI the RustFS image ships, once RustFS is healthy.
    // Rerunnable, and private: anonymous access is set to none.
    const init = service('rustfs-init');
    expect(init.image).toBe(rustfs.image);
    expect(init.depends_on).toEqual({ rustfs: { condition: 'service_healthy' } });
    expect(init.restart).toBe('no');
    expect(init.ports).toBeUndefined();
    const script = joined(init.command);
    expect(script).toContain('rc bucket create local/rampart --ignore-existing');
    expect(script).toContain('rc bucket anonymous set private local/rampart');
    // It stops at the first failure, so a refused create can't pass as done.
    expect(joined(init.entrypoint)).toBe('sh -ec');

    for (const [name, each] of Object.entries(compose.services ?? {})) {
      for (const port of each.ports ?? []) {
        expect(LOCAL_PORT.test(port), `${name} ${port}`).toBe(true);
      }
      expect(each.security_opt, name).toEqual(['no-new-privileges:true']);
      expect(each.privileged, name).toBeUndefined();
      expect(each.network_mode, name).toBeUndefined();
    }
  });

  it('CI and compose agree', () => {
    const postgres = service('postgres');
    const env = postgres.environment ?? {};
    const port = defaultHostPort(postgres.ports?.[0] ?? '');
    const fromCompose = `postgres://${String(env.POSTGRES_USER)}:${String(env.POSTGRES_PASSWORD)}@127.0.0.1:${String(port)}/${String(env.POSTGRES_DB)}`;
    expect(env).toEqual({
      POSTGRES_USER: 'rampart',
      POSTGRES_PASSWORD: 'rampart',
      POSTGRES_DB: 'rampart',
    });

    const verify = loadWorkflow().jobs?.verify;
    // ubuntu: the compose Postgres, at the URL the tests get.
    expect(verify?.env?.TEST_DATABASE_URL).toBe(fromCompose);
    // windows: the native Postgres the action installs, with the same user, database and port.
    const setup = verify?.steps?.find((step) =>
      step.uses?.startsWith('ikalnytskyi/action-setup-postgres@'),
    );
    expect(setup, 'setup-postgres step').toBeDefined();
    const url = new URL(fromCompose);
    expect(String(setup?.with?.username)).toBe(url.username);
    expect(String(setup?.with?.password)).toBe(url.password);
    expect(String(setup?.with?.database)).toBe(url.pathname.slice(1));
    expect(String(setup?.with?.port)).toBe(url.port);

    // ubuntu's S3 values are the compose RustFS: its default API port, root credentials and
    // region, and the bucket its init makes.
    const rustfs = service('rustfs');
    const rustfsEnv = rustfs.environment ?? {};
    const init = service('rustfs-init');
    const bucket = /rc bucket create local\/([a-z0-9.-]+) /.exec(joined(init.command))?.[1];
    const s3 = (name: string) => ubuntuValue(verify?.env?.[name]);
    expect(s3('TEST_S3_ENDPOINT')).toBe(
      `http://127.0.0.1:${String(defaultHostPort(rustfs.ports?.[0] ?? ''))}`,
    );
    expect(s3('TEST_S3_BUCKET')).toBe(bucket);
    expect(s3('TEST_S3_ACCESS_KEY')).toBe(String(rustfsEnv.RUSTFS_ACCESS_KEY));
    expect(s3('TEST_S3_SECRET')).toBe(String(rustfsEnv.RUSTFS_SECRET_KEY));
    expect(s3('TEST_S3_REGION')).toBe(String(rustfsEnv.RUSTFS_REGION));
    // The init signs in as the same root user.
    expect(String(init.environment?.RC_HOST_local)).toBe(
      `http://${String(rustfsEnv.RUSTFS_ACCESS_KEY)}:${String(rustfsEnv.RUSTFS_SECRET_KEY)}@rustfs:9000`,
    );

    // The e2e job's ubuntu bucket is the same RustFS: verify's values, entry for entry.
    const e2e = loadWorkflow().jobs?.e2e;
    for (const name of [
      'TEST_S3_ENDPOINT',
      'TEST_S3_BUCKET',
      'TEST_S3_ACCESS_KEY',
      'TEST_S3_SECRET',
      'TEST_S3_REGION',
    ]) {
      expect(e2e?.env?.[name], name).toBeDefined();
      expect(ubuntuValue(e2e?.env?.[name]), name).toBe(s3(name));
    }
  });
});
