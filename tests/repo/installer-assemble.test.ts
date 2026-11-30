import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import tsupConfig from '../../apps/api/tsup.config.ts';

const root = join(import.meta.dirname, '..', '..');
const apiRoot = join(root, 'apps', 'api');

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `rampart-assemble-${label}-`));
  temps.push(dir);
  return dir;
}

/** A plain environment for a spawned bundle: no DATABASE_URL, nothing from this shell. */
function plainEnv(): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH ?? '', SYSTEMROOT: process.env.SYSTEMROOT ?? '' };
}

describe('the api build', () => {
  // Builds the api with tsup into a temp folder, then runs each bundle; Windows CI is slow.
  it('tsup builds server, migrate, provision and reset-mfa', { timeout: 180_000 }, () => {
    const config = tsupConfig as unknown as Record<string, unknown>;
    expect(config.entry).toEqual({
      server: 'src/server.ts',
      migrate: 'db/migrate.ts',
      provision: 'db/provision.ts',
      'reset-mfa': 'src/auth/mfa/cli.ts',
    });
    // `pnpm start` runs dist/server.js, and the folder keeps that path.
    expect(config.outDir).toBe('dist');

    // dist/ in a folder of its own, beside a link to the api's node_modules, as in apps/api.
    const folder = tempDir('tsup');
    const out = join(folder, 'dist');
    mkdirSync(out);
    symlinkSync(join(apiRoot, 'node_modules'), join(folder, 'node_modules'), 'junction');
    const built = spawnSync(
      process.execPath,
      [join(apiRoot, 'node_modules', 'tsup', 'dist', 'cli-default.js'), '--out-dir', out],
      { cwd: apiRoot, encoding: 'utf8', env: plainEnv(), timeout: 170_000 },
    );
    expect(built.status, `${built.stdout}${built.stderr}`).toBe(0);
    // Each entry is one file of its own: no shared chunk the folder's layout doesn't name.
    expect(readdirSync(out).sort()).toEqual([
      'migrate.js',
      'migrate.js.map',
      'provision.js',
      'provision.js.map',
      'reset-mfa.js',
      'reset-mfa.js.map',
      'server.js',
      'server.js.map',
    ]);

    // Each bundle runs on its own and answers as its command does.
    const run = (file: string, args: string[]) => {
      const result = spawnSync(process.execPath, [join(out, file), ...args], {
        cwd: out,
        encoding: 'utf8',
        env: plainEnv(),
        timeout: 60_000,
      });
      return { status: result.status, out: `${result.stdout}${result.stderr}` };
    };
    const server = run('server.js', []);
    expect(server.status, server.out).toBe(1);
    expect(server.out).toContain('database-url-required');
    const migrate = run('migrate.js', ['--no-such-flag']);
    expect(migrate.status, migrate.out).toBe(1);
    expect(migrate.out).toContain('--app-role');
    const provision = run('provision.js', ['--no-such-flag']);
    expect(provision.status, provision.out).toBe(1);
    expect(provision.out).toContain('--database');
    const reset = run('reset-mfa.js', []);
    expect(reset.status, reset.out).toBe(2);
    expect(reset.out).toContain('Usage: pnpm admin:reset-mfa <email>');
  });
});
