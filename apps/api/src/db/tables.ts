// The app's tables and enum lists. Every `src/` file imports them from here, never from
// `db/schema` directly, so the engine switch (X1) changes only this file and `index.ts`.
export * from '../../db/schema';
