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

describe('docker-compose.yml', () => {
  it('dev services are pinned, local-only and healthy', () => {
    // The port check itself: an open bind, a fixed host port or a bare port fails.
    for (const bad of ['5432:5432', '0.0.0.0:5432:5432', '127.0.0.1:5432:5432', '5432']) {
      expect(LOCAL_PORT.test(bad), bad).toBe(false);
    }
    expect(LOCAL_PORT.test('127.0.0.1:${POSTGRES_PORT:-5432}:5432')).toBe(true);

    const compose = loadCompose();
    // MinIO joins when a pullable image is chosen (see pod-docs/decisions.md).
    expect(Object.keys(compose.services ?? {})).toEqual(['postgres']);

    const postgres = service('postgres');
    // Postgres 17, pinned by digest (ci-workflow.test.ts checks every image's pin).
    expect(postgres.image).toMatch(/^postgres:17(?:\.\d+)*(?:-[\w.-]+)?@sha256:[0-9a-f]{64}$/);
    expect(postgres.ports).toEqual(['127.0.0.1:${POSTGRES_PORT:-5432}:5432']);
    const healthcheck = postgres.healthcheck?.test;
    const probe = Array.isArray(healthcheck) ? healthcheck.join(' ') : (healthcheck ?? '');
    expect(probe).toContain('pg_isready');
    // Data lives in a named volume, declared at the top level, not a host folder.
    const [volume] = postgres.volumes ?? [];
    const volumeName = volume?.split(':')[0] ?? '';
    expect(volume).toBe(`${volumeName}:/var/lib/postgresql/data`);
    expect(Object.keys(compose.volumes ?? {})).toContain(volumeName);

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
  });
});
