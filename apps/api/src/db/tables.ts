// The app's tables and enum lists. Every `src/` file imports them from here, never from
// `db/pg/schema` or `db/schema` directly. The Postgres schema re-exports the enum lists (`ROLES`,
// ...) from the legacy SQLite schema, so both engines share one copy of each list.
export * from '../../db/pg/schema';
