import { spawn, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { asc } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { openPgDb } from '../db';
import { auditEvent } from '../db/tables';
import { leaseDatabase, type Lease } from '../testing/pg/databases';
import { verifyAuditChain } from './chain';
import { suiteTempDir } from '../testing/temp-dir';

const newTempDir = suiteTempDir();

const apiRoot = resolve(import.meta.dirname, '..', '..');
/** A1's own port, so this never meets the human's app or another slice's server. */
const PORT = 3812; // outside the ranges Windows reserves (see known-issues/windows-excluded-port-ranges.md)
const LEGACY_EVENTS = 12;

const dirs: string[] = [];
const leases: Lease[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const lease of leases.splice(0)) await lease.release();
});

function tempDir(): string {
  const dir = newTempDir('prepare');
  dirs.push(dir);
  return dir;
}

/**
 * A migrated database holding audit events with no hash, as the code before the chain stored
 * them: plain inserts, which the append-only trigger allows. Its pool is closed again, so the
 * spawned process is the only one writing. Returns the database's URL.
 */
async function legacyDb(): Promise<string> {
  const lease = await leaseDatabase();
  leases.push(lease);
  for (let i = 0; i < LEGACY_EVENTS; i += 1) {
    await lease.handle.db.insert(auditEvent).values({
      at: new Date(Date.UTC(2026, 10, 1, 9, i)).toISOString(),
      action: 'objective_result.updated',
      entityType: 'objective_result',
      entityId: `3.1.${String(i)}[a]`,
      before: i % 2 === 0 ? null : '{"status":"met"}',
      after: `{"status":"not_met","n":${String(i)}}`,
      requestId: i % 3 === 0 ? null : `old-${String(i)}`,
    });
  }
  return lease.url;
}

/** Every event is hashed and the chain verifies, over the whole log. */
async function expectChained(url: string): Promise<void> {
  const handle = openPgDb(url, { max: 1 });
  try {
    const rows = await handle.db.select().from(auditEvent).orderBy(asc(auditEvent.id));
    expect(rows).toHaveLength(LEGACY_EVENTS);
    expect(rows.every((row) => row.hash !== null)).toBe(true);
    expect(await verifyAuditChain(handle.db, new Date())).toMatchObject({
      ok: true,
      checked: LEGACY_EVENTS,
      total: LEGACY_EVENTS,
      headHash: rows.at(-1)?.hash,
    });
  } finally {
    await handle.close();
  }
}

function baseEnv(dir: string, databaseUrl: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    SYSTEMROOT: process.env.SYSTEMROOT ?? '',
    DATABASE_URL: databaseUrl,
    STORAGE_PATH: join(dir, 'files'),
    SECRET_KEY_PATH: join(dir, 'rampart-secret.key'),
  };
}

describe('the migrate command', () => {
  // Spawns tsx; Windows CI needs far more than vitest's 5 s.
  it('db:migrate chains a legacy log', { timeout: 120_000 }, async () => {
    const dir = tempDir();
    const url = await legacyDb();
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'db/migrate.ts'], {
      cwd: apiRoot,
      env: baseEnv(dir, url),
      encoding: 'utf8',
      timeout: 100_000,
    });
    const output = `${result.stdout}${result.stderr}`;
    expect(result.status, output).toBe(0);
    expect(output).toContain(`"chained":${String(LEGACY_EVENTS)}`);
    expect(output).toContain('audit events chained');
    expect(output).not.toContain('"level":40');
    await expectChained(url);

    // A second run is a no-op: nothing to chain, nothing logged about it.
    const again = spawnSync(process.execPath, ['--import', 'tsx', 'db/migrate.ts'], {
      cwd: apiRoot,
      env: baseEnv(dir, url),
      encoding: 'utf8',
      timeout: 100_000,
    });
    const againOutput = `${again.stdout}${again.stderr}`;
    expect(again.status, againOutput).toBe(0);
    expect(againOutput).not.toContain('chained');
    await expectChained(url);
  });
});

describe('the server', () => {
  // Spawns tsx and waits for it to listen; Windows CI needs far more than vitest's 5 s.
  it('the server chains a legacy log before it listens', { timeout: 120_000 }, async () => {
    const dir = tempDir();
    // Every migration applied, the events not yet hashed.
    const url = await legacyDb();
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
      cwd: apiRoot,
      env: { ...baseEnv(dir, url), API_PORT: String(PORT) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    const exited = new Promise<void>((done) =>
      child.once('exit', () => {
        done();
      }),
    );
    try {
      let health: { status: number; body: unknown } | null = null;
      const deadline = Date.now() + 90_000;
      while (health === null && Date.now() < deadline && child.exitCode === null) {
        try {
          const response = await fetch(`http://127.0.0.1:${String(PORT)}/api/health`);
          health = { status: response.status, body: await response.text() };
        } catch {
          await new Promise((wait) => setTimeout(wait, 250));
        }
      }
      expect(health, output).toEqual({ status: 200, body: '{"status":"ok","db":"ok"}' });
      // The answer came from this server: it chained this DB, then listened on this port. Two
      // loggers write, so lines can land out of order; their own times say which came first.
      const lines = output
        .split(/\r?\n/)
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line) as { time: number; msg: string; chained?: number });
      const chained = lines.find((line) => line.chained !== undefined);
      const listening = lines.find((line) =>
        line.msg.startsWith(`Server listening at http://127.0.0.1:${String(PORT)}`),
      );
      expect(chained?.chained, output).toBe(LEGACY_EVENTS);
      expect(listening, output).toBeDefined();
      expect(chained?.time, output).toBeLessThanOrEqual(listening?.time ?? -1);
    } finally {
      child.kill();
      await exited;
    }
    await expectChained(url);
  });
});
