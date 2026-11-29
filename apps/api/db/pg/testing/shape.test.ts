import { describe, expect, it } from 'vitest';
import { openDb, runMigrations } from '../../client';
import { compareShapes, readSqliteShape, type SchemaShape, type TableShape } from './shape';

/** The shape of a freshly migrated in-memory SQLite database. */
function sqliteShape(): SchemaShape {
  const handle = openDb(':memory:');
  try {
    runMigrations(handle.db);
    return readSqliteShape(handle.sqlite);
  } finally {
    handle.sqlite.close();
  }
}

function table(shape: SchemaShape, name: string): TableShape {
  const found = shape.tables[name];
  if (found === undefined) throw new Error(`no table ${name}`);
  return found;
}

describe('schema shape', () => {
  it("reads today's SQLite schema", () => {
    const shape = sqliteShape();
    expect(Object.keys(shape.tables)).toHaveLength(25);
    expect(Object.keys(shape.tables)).not.toContain('__drizzle_migrations');

    const booleans = Object.values(shape.tables).flatMap((t) =>
      t.columns.filter((c) => c.type === 'boolean').map((c) => `${t.name}.${c.name}`),
    );
    expect(booleans.sort()).toEqual([
      'evidence_item.contains_cui',
      'evidence_version.contains_cui',
      'session.mfa_pending',
      'system_role.privileged',
      'user.active',
      'user.must_change_password',
    ]);

    const user = table(shape, 'user');
    expect(user.columns.find((c) => c.name === 'email')).toEqual({
      name: 'email',
      type: 'text-nocase',
      notNull: true,
      default: null,
      autoIncrement: false,
    });
    expect(user.columns.find((c) => c.name === 'active')?.default).toBe('true');
    expect(user.columns.find((c) => c.name === 'created_at')?.default).toBe('iso-now');
    expect(user.checks).toEqual(['user_active_check', 'user_role_check']);
    expect(user.indexes).toEqual([
      { name: 'user_email_unique', columns: ['email'], unique: true, where: null },
    ]);

    const audit = table(shape, 'audit_event');
    expect(audit.columns[0]).toEqual({
      name: 'id',
      type: 'integer',
      notNull: true,
      default: null,
      autoIncrement: true,
    });
    expect(audit.columns.map((c) => c.name).slice(-2)).toEqual(['prev_hash', 'hash']);
    expect(table(shape, 'poam_item').columns.find((c) => c.name === 'milestones')?.default).toBe(
      "'[]'",
    );

    expect(table(shape, 'evidence_link').primaryKey).toEqual(['evidence_id', 'objective_id']);
    expect(table(shape, 'session').foreignKeys).toEqual([
      { columns: ['user_id'], table: 'user', references: ['id'], onDelete: 'cascade' },
    ]);
    expect(table(shape, 'poam_item').indexes).toContainEqual({
      name: 'poam_item_open_requirement_unique',
      columns: ['assessment_id', 'requirement_id'],
      unique: true,
      where: "status = 'open'",
    });

    expect(shape.triggers).toEqual([
      { name: 'audit_event_no_delete', table: 'audit_event', timing: 'BEFORE', event: 'DELETE' },
      { name: 'audit_event_no_update', table: 'audit_event', timing: 'BEFORE', event: 'UPDATE' },
    ]);
  });

  it('the comparator catches each kind of difference', () => {
    const base = sqliteShape();
    expect(Object.keys(base.tables)).toHaveLength(25);
    expect(compareShapes(base, structuredClone(base))).toEqual([]);

    /** The differences after `plant` changes a copy standing in for the Postgres side. */
    const differences = (plant: (pg: SchemaShape) => void): string[] => {
      const pg = structuredClone(base);
      plant(pg);
      return compareShapes(base, pg);
    };
    const column = (pg: SchemaShape, tableName: string, name: string) => {
      const found = table(pg, tableName).columns.find((c) => c.name === name);
      if (found === undefined) throw new Error(`no column ${tableName}.${name}`);
      return found;
    };

    expect(
      differences((pg) => {
        const asset = table(pg, 'asset');
        asset.columns = asset.columns.filter((c) => c.name !== 'owner');
      }),
    ).toEqual(['asset.owner: column only in sqlite']);

    expect(
      differences((pg) => {
        column(pg, 'policy', 'title').notNull = false;
      }),
    ).toEqual(['policy.title: notNull sqlite=true postgres=false']);

    expect(
      differences((pg) => {
        column(pg, 'user', 'email').type = 'text';
      }),
    ).toEqual(['user.email: type sqlite=text-nocase postgres=text']);

    expect(
      differences((pg) => {
        const ssp = table(pg, 'ssp_profile');
        ssp.checks = ssp.checks.filter((c) => c !== 'ssp_profile_review_cadence_check');
      }),
    ).toEqual(['ssp_profile.ssp_profile_review_cadence_check: check only in sqlite']);

    expect(
      differences((pg) => {
        const [fk] = table(pg, 'session').foreignKeys;
        if (fk) fk.onDelete = 'no action';
      }),
    ).toEqual(['session.fk(user_id): on delete sqlite=cascade postgres=no action']);

    expect(
      differences((pg) => {
        const index = table(pg, 'poam_item').indexes.find(
          (i) => i.name === 'poam_item_open_requirement_unique',
        );
        if (index) index.where = null;
      }),
    ).toEqual([
      "poam_item.poam_item_open_requirement_unique: where sqlite=status = 'open' postgres=none",
    ]);

    // The kinds the criterion doesn't name, so the comparator can't quietly skip them.
    expect(
      differences((pg) => {
        pg.tables = Object.fromEntries(
          Object.entries(pg.tables).filter(([name]) => name !== 'policy_link'),
        );
        table(pg, 'settings').primaryKey = [];
        column(pg, 'assessment', 'type').default = "'c3pao'";
        column(pg, 'audit_event', 'id').autoIncrement = false;
        const fk = table(pg, 'asset').foreignKeys.find((f) => f.columns[0] === 'assessment_id');
        if (fk) fk.table = 'policy';
        table(pg, 'session').indexes = [];
        pg.triggers = pg.triggers.filter((t) => t.name !== 'audit_event_no_delete');
        pg.triggers.push({ name: 'x_guard', table: 'user', timing: 'AFTER', event: 'INSERT' });
        const user = table(pg, 'user');
        const [first, second] = user.columns;
        if (first && second) user.columns.splice(0, 2, second, first);
      }),
    ).toEqual([
      'policy_link: table only in sqlite',
      "assessment.type: default sqlite='self' postgres='c3pao'",
      'asset.fk(assessment_id): references sqlite=assessment(id) postgres=policy(id)',
      'audit_event.id: autoIncrement sqlite=true postgres=false',
      'session.session_user_id_idx: index only in sqlite',
      'settings: primary key sqlite=(id) postgres=()',
      'user: column order sqlite=(id,email,display_name) postgres=(email,id,display_name)',
      'audit_event.audit_event_no_delete: trigger only in sqlite',
      'user.x_guard: trigger only in postgres',
    ]);
  });
});
