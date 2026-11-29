import { afterEach, expect, it } from 'vitest';
import { user } from '../../db/pg/schema';
import { describePg } from '../testing/pg/env';
import { createHarnessDb, type HarnessDb } from '../testing/pg/harness-db';
import { usersListOrder } from './routes';

const open: HarnessDb[] = [];
afterEach(async () => {
  for (const h of open.splice(0)) await h.close();
});

describePg('the users list order on Postgres', () => {
  it('folds ASCII case only, then sorts by display name, email and id', async () => {
    const h = await createHarnessDb();
    open.push(h);
    const at = h.clock.now().toISOString();
    const names: [email: string, displayName: string][] = [
      ['lower-bob@example.com', 'bob'],
      ['upper-bob@example.com', 'Bob'],
      ['eclair@example.com', 'éclair'],
      ['emile@example.com', 'Émile'],
      ['carl@example.com', 'Carl'],
      ['b-twin@example.com', 'Twin'],
      ['a-twin@example.com', 'Twin'],
    ];
    await h.db.insert(user).values(
      names.map(([email, displayName], index) => ({
        id: `user-${String(index)}`,
        email,
        displayName,
        role: 'contributor' as const,
        passwordHash: 'not-a-hash',
        passwordChangedAt: at,
        createdAt: at,
        updatedAt: at,
      })),
    );

    const rows = h.db
      .select({ displayName: user.displayName, email: user.email })
      .from(user)
      .orderBy(...usersListOrder(user));
    await expect(rows).resolves.toEqual([
      { displayName: 'Bob', email: 'upper-bob@example.com' },
      { displayName: 'bob', email: 'lower-bob@example.com' },
      { displayName: 'Carl', email: 'carl@example.com' },
      { displayName: 'Twin', email: 'a-twin@example.com' },
      { displayName: 'Twin', email: 'b-twin@example.com' },
      { displayName: 'Émile', email: 'emile@example.com' },
      { displayName: 'éclair', email: 'eclair@example.com' },
    ]);
  });
});
