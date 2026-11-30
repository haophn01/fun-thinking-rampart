import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..');

/** Whether git would ignore `path` (repo-relative), asking git itself, without the index. */
function ignored(path: string): boolean {
  try {
    execFileSync('git', ['check-ignore', '--no-index', '-q', path], { cwd: root, stdio: 'ignore' });
    return true;
  } catch (error) {
    // Exit 1 means "not ignored"; anything else is a real failure.
    if ((error as { status?: number }).status === 1) return false;
    throw error;
  }
}

describe('.gitignore', () => {
  it('keeps customer data and secrets out of the repo, wherever they sit', () => {
    // A customer's database, its journals, the two-step key and an install's env file (it holds
    // the install's passwords) must never be committed, even when copied outside apps/api/data.
    for (const path of [
      'apps/api/data/rampart.sqlite',
      'rampart.sqlite',
      'apps/web/rampart.sqlite',
      'some/copy/rampart.sqlite-wal',
      'some/copy/rampart.sqlite-shm',
      'some/copy/rampart.sqlite-journal',
      'backups/customer.db',
      'apps/web/rampart-secret.key',
      'install/rampart.env',
      '.env',
      '.env.local',
    ]) {
      expect(ignored(path), path).toBe(true);
    }
  });

  it('still tracks the source, the docs and the install file', () => {
    for (const path of [
      'apps/api/src/config.ts',
      'apps/api/db/migrations/0006_sec_auth.sql',
      'docker-compose.install.yml',
      'docs/runbook-sqlite-to-postgres.md',
      'USER-GUIDE.md',
    ]) {
      expect(ignored(path), path).toBe(false);
    }
  });

  it('keeps installer downloads and builds out of the repo', () => {
    // installer/fetch.ts downloads the pinned components into installer/.cache/, and the app
    // folder and Setup.exe are built into installer/out/: hundreds of MB, never committed.
    for (const path of [
      'installer/.cache/downloads/postgresql-17.12-2-windows-x64-binaries.zip',
      'installer/.cache/postgres/pgsql/bin/psql.exe',
      'installer/.cache/node/.verified',
      'installer/out/Rampart/node/node.exe',
      'installer/out/Rampart-Setup-0.1.0.exe',
    ]) {
      expect(ignored(path), path).toBe(true);
    }
    for (const path of [
      'installer/components.json',
      'installer/fetch.ts',
      'installer/COMPONENTS.md',
    ]) {
      expect(ignored(path), path).toBe(false);
    }
  });
});
