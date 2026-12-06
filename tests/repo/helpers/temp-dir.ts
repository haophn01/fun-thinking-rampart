// The repo suites' temp folders come from the api's helper: one place makes them, marks them and
// removes them after the suite (apps/api/src/testing/temp-dir.ts).
export {
  DEFAULT_LEFTOVERS_DIR,
  dropTempDir,
  makeTempDir,
  STALE_AFTER_MS,
  TEMP_MARKER,
  suiteTempDir,
  type TempDirDeps,
} from '../../../apps/api/src/testing/temp-dir.ts';
