import { describe, expect, it } from 'vitest';
import {
  STALE_AFTER_MS,
  runTestDatabases,
  staleTestDatabases,
  staleTestRoles,
  sweepStaleTestObjects,
} from './global-setup';

const NOW = new Date('2026-11-28T12:00:00.000Z');
const nowSeconds = NOW.getTime() / 1000;

/** A test database name made `ageSeconds` before NOW, with `suffix` after the run id. */
function aged(ageSeconds: number, suffix: string, hex = 'abcdef01'): string {
  return `rampart_t_${String(nowSeconds - ageSeconds)}_${hex}${suffix}`;
}

describe('test database cleanup', () => {
  it('cleanup touches only stale or own databases', () => {
    const sixHours = STALE_AFTER_MS / 1000;
    expect(sixHours).toBe(6 * 3600);
    const old = [
      aged(sixHours + 1, '_tpl'),
      aged(sixHours + 1, '_w1_0'),
      aged(sixHours * 10, '_s_trig'),
      aged(sixHours + 60, ''),
    ];
    const young = [
      aged(sixHours, '_tpl'),
      aged(sixHours - 1, '_w2_3'),
      aged(0, '_s_fill'),
      aged(-60, '_w1_0'),
    ];
    const foreign = [
      'rampart',
      'postgres',
      'template1',
      'rampart_t_role_1795800000000',
      'rampart_t_12_nothex00_tpl',
      'rampart_t_12_abcdef0_tpl',
      'rampart_t__abcdef01_tpl',
      'rampart_t_12_abcdef01x',
      'xrampart_t_12_abcdef01_tpl',
      'RAMPART_T_12_abcdef01_tpl',
    ];
    expect(staleTestDatabases([...foreign, ...young, ...old], NOW)).toEqual(old);

    const runId = `rampart_t_${String(nowSeconds)}_0123abcd`;
    const own = [`${runId}_tpl`, `${runId}_w1_0`, `${runId}_w12_7`];
    const others = [
      `rampart_t_${String(nowSeconds)}_0123abce_tpl`,
      `rampart_t_${String(nowSeconds - 1)}_0123abcd_tpl`,
      `${runId}x_tpl`,
      runId,
      `x${runId}_tpl`,
      'rampart',
    ];
    expect(runTestDatabases([...others, ...own], runId)).toEqual(own);
  });

  it('stale rampart_t_ roles are dropped after their databases', async () => {
    const sixHours = STALE_AFTER_MS / 1000;
    const oldRoles = [aged(sixHours + 1, '_owner'), aged(sixHours * 3, '_app', '0123abcd')];
    const youngRoles = [aged(sixHours, '_owner'), aged(10, '_app'), aged(-5, '_grp')];
    const foreignRoles = [
      'rampart',
      'postgres',
      'rampart_owner',
      'rampart_app',
      'pg_monitor',
      aged(sixHours + 1, ''),
      'rampart_t_12_abcdef01',
      'rampart_t_12_abcdef0_app',
      'RAMPART_T_12_abcdef01_app',
      'xrampart_t_12_abcdef01_app',
    ];
    expect(staleTestRoles([...foreignRoles, ...youngRoles, ...oldRoles], NOW)).toEqual(oldRoles);

    const oldDatabases = [aged(sixHours + 1, '_prov'), aged(sixHours + 1, '_tpl')];
    const calls: string[] = [];
    await sweepStaleTestObjects(
      {
        databases: () => Promise.resolve([...oldDatabases, aged(1, '_w1_0'), 'rampart']),
        roles: () => Promise.resolve([...foreignRoles, ...youngRoles, ...oldRoles]),
        dropDatabase: (name) => {
          calls.push(`database ${name}`);
          return Promise.resolve();
        },
        dropRole: (name) => {
          calls.push(`role ${name}`);
          // A role something still depends on stays, and the sweep goes on.
          return name === oldRoles[0]
            ? Promise.reject(Object.assign(new Error('role is still used'), { code: '2BP01' }))
            : Promise.resolve();
        },
      },
      NOW,
    );
    expect(calls).toEqual([
      ...oldDatabases.map((name) => `database ${name}`),
      ...oldRoles.map((name) => `role ${name}`),
    ]);

    // Any other failure still fails the setup.
    await expect(
      sweepStaleTestObjects(
        {
          databases: () => Promise.resolve([]),
          roles: () => Promise.resolve(oldRoles),
          dropDatabase: () => Promise.resolve(),
          dropRole: () => Promise.reject(Object.assign(new Error('denied'), { code: '42501' })),
        },
        NOW,
      ),
    ).rejects.toThrow('denied');
  });
});
