import { describe, expect, it } from 'vitest';
import {
  AI_DEFAULT_MODEL,
  AI_DEFAULT_QUIET_HOURS,
  AUDIT_ACTIONS,
  AUDIT_ENTITY_TYPES,
  BACKUP_PLACE_REFUSALS,
  CUI_ASSET_NOTE,
  CUI_CHECKLIST,
  CUI_FILES_URL,
  ENGINE_COMMANDS,
  ENGINE_ERROR_CODES,
  ERROR_CODES,
  ERROR_STATUS,
  HELPER_COPY_NOTE,
  PLAIN_WORDS_BANNED,
  PROJECT_HELP_LINKS,
  STATUS_CHECKS,
  STATUS_LINKS,
  STEPS_IDS,
  TRUST_ROOT_URL,
  TRUST_WINDOWS_URL,
  UPDATE_FEED_URL,
  WIZARD_MARKABLE_STEPS,
  WIZARD_STEP_IDS,
  WIZARD_STEPS,
  backupFileNameSchema,
  backupHeaderSchema,
  backupKdfSchema,
  backupListEntrySchema,
  backupPlaceUnusableDetailsSchema,
  backupPlacesResponseSchema,
  backupRunResponseSchema,
  backupSlotSchema,
  backupsResponseSchema,
  cuiFilesRequestSchema,
  cuiFilesResponseSchema,
  engineProgressSchema,
  engineResultLineSchema,
  engineResultSchemas,
  engineSecretSchema,
  engineStateSchema,
  recoverySheetCheckRequestSchema,
  recoverySheetConfirmRequestSchema,
  recoverySheetCreatedSchema,
  recoverySheetStateSchema,
  recoveryWordsWrongDetailsSchema,
  restoreListQuerySchema,
  restoreListResponseSchema,
  restoreNoticeSchema,
  restoreRequestSchema,
  restoreResultFileSchema,
  restoreStartedResponseSchema,
  restoreStateResponseSchema,
  saveBackupPlaceRequestSchema,
  setupRestoreResponseSchema,
  stagedRestoreSchema,
  statusActionSchema,
  updateCheckResponseSchema,
  updateDismissResponseSchema,
  updateResultFileSchema,
  bannedWordsIn,
  helpResponseSchema,
  helperResponseSchema,
  opsSettingSchemas,
  statusAnswerSchema,
  statusCheckSchema,
  statusQuerySchema,
  statusResponseSchema,
  trustResponseSchema,
  updateHelperRequestSchema,
  wizardIncompleteDetailsSchema,
  wizardResponseSchema,
  wizardStepParamSchema,
} from './index';

const SHA256 = 'ab'.repeat(32);
const AT = '2026-12-03T10:15:00.000Z';
const BACKUP_ID = '6f1c1e2a-3b4c-4d5e-8f60-718293a4b5c6';
const INSTALL_ID = '0a1b2c3d-4e5f-4a6b-9c7d-8e9f0a1b2c3d';
const SHEET_ID = '11111111-2222-4333-8444-555555555555';
const FILE = 'Rampart-backup-20261203T101500Z.rampart';
const USER_ID = '3c9d2f4e-8a1b-4c7d-9e2f-5a6b7c8d9e0f';
const HELPER = { name: 'Dana Ruiz', phone: '+1 (555) 010-2000', email: 'dana@example.com' };

describe('the ops contract', () => {
  it("the ops contract's shapes", () => {
    // The lists, word for word and in order.
    expect(PLAIN_WORDS_BANNED).toEqual([
      'certificate',
      'SSL',
      'TLS',
      'HTTPS',
      'port',
      'database',
      'Postgres',
      'Caddy',
      'service',
      'firewall',
      'DNS',
      'IP address',
      'root',
      'CA',
    ]);
    // The wizard shows every step, by id: the backup steps are between the helper and trust.
    expect(WIZARD_STEPS).toEqual(WIZARD_STEP_IDS);
    expect(WIZARD_MARKABLE_STEPS).toEqual(['helper', 'trust']);
    // The installer's checks and steps keep their order among the backup sprint's.
    expect(
      STATUS_CHECKS.filter((id) => ['running', 'network', 'disk-encrypted'].includes(id)),
    ).toEqual(['running', 'network', 'disk-encrypted']);
    expect(STEPS_IDS.slice(0, 2)).toEqual(['network-private', 'bitlocker-on']);
    expect(PROJECT_HELP_LINKS).toEqual([]);
    expect([TRUST_WINDOWS_URL, TRUST_ROOT_URL]).toEqual([
      '/api/ops/trust/windows',
      '/api/ops/trust/root.crt',
    ]);

    // The two error codes and the audit names the ops api adds (the backup sprint's come after).
    const wizardCode = ERROR_CODES.indexOf('wizard_incomplete');
    expect(ERROR_CODES.slice(wizardCode, wizardCode + 2)).toEqual([
      'wizard_incomplete',
      'trust_unavailable',
    ]);
    expect([ERROR_STATUS.wizard_incomplete, ERROR_STATUS.trust_unavailable]).toEqual([409, 404]);
    const helperAction = AUDIT_ACTIONS.indexOf('ops.helper_updated');
    expect(AUDIT_ACTIONS.slice(helperAction, helperAction + 3)).toEqual([
      'ops.helper_updated',
      'ops.wizard_step_done',
      'ops.wizard_finished',
    ]);
    expect(AUDIT_ENTITY_TYPES.indexOf('settings') + 1).toBe(
      AUDIT_ENTITY_TYPES.indexOf('ops_settings'),
    );

    // Get help, signed out: the helper or null, and the project's links.
    for (const answer of [
      { helper: HELPER, links: [] },
      { helper: { name: null, phone: '555 0100', email: null }, links: [] },
      { helper: null, links: [{ label: 'Project page', url: 'https://example.org/rampart' }] },
    ]) {
      expect(helpResponseSchema.parse(answer)).toEqual(answer);
    }
    expect(helpResponseSchema.safeParse({ helper: null }).success).toBe(false);
    expect(
      helpResponseSchema.safeParse({ helper: null, links: [{ label: 'x', url: 'http://a.b' }] })
        .success,
    ).toBe(false);
    expect(helperResponseSchema.parse({ helper: null })).toEqual({ helper: null });

    // PUT /api/ops/helper: trimmed and NFC, blanks become null, and all null clears.
    expect(
      updateHelperRequestSchema.parse({
        name: '  Jose\u0301 Ortiz ',
        phone: ' 555-0100 ',
        email: '',
      }),
    ).toEqual({ name: 'Jos\u00e9 Ortiz', phone: '555-0100', email: null });
    expect(updateHelperRequestSchema.parse({ name: ' ', phone: null, email: '\t' })).toEqual({
      name: null,
      phone: null,
      email: null,
    });
    expect(updateHelperRequestSchema.safeParse({ name: 'Dana', phone: null }).success).toBe(false);
    expect(updateHelperRequestSchema.safeParse({ ...HELPER, extra: 1 }).success).toBe(false);

    // The wizard.
    const wizard = {
      required: true,
      steps: [
        { id: 'account', done: true },
        { id: 'two-step', done: true },
        { id: 'helper', done: false },
        { id: 'trust', done: false },
      ],
      finishedAt: null,
    };
    expect(wizardResponseSchema.parse(wizard)).toEqual(wizard);
    expect(
      wizardResponseSchema.safeParse({ ...wizard, steps: [{ id: 'backup', done: true }] }).success,
    ).toBe(false);
    expect(wizardStepParamSchema.parse({ step: 'helper' })).toEqual({ step: 'helper' });
    for (const step of ['account', 'two-step', 'Helper', '']) {
      expect(wizardStepParamSchema.safeParse({ step }).success, step).toBe(false);
    }
    expect(wizardIncompleteDetailsSchema.parse({ steps: ['helper', 'trust'] })).toEqual({
      steps: ['helper', 'trust'],
    });
    expect(opsSettingSchemas.wizard.parse({ done: ['helper'], finishedAt: null })).toEqual({
      done: ['helper'],
      finishedAt: null,
    });
    expect(
      opsSettingSchemas.wizard.safeParse({ done: ['helper'], finishedAt: 'yesterday' }).success,
    ).toBe(false);
    expect(opsSettingSchemas.helper.parse(null)).toBeNull();

    // Status: each check, the one answer, and the page.
    const network = {
      id: 'network',
      state: 'nogo',
      line: 'Other computers can reach Rampart',
      details: ['Profile: Public'],
    };
    // A check without `warning` (an older api, or a fake) reads it as null.
    expect(statusCheckSchema.parse(network)).toEqual({ ...network, warning: null });
    const warned = { ...network, warning: 'Windows Security sends every sample.' };
    expect(statusCheckSchema.parse(warned)).toEqual(warned);
    expect(statusCheckSchema.parse({ ...network, warning: null })).toEqual({
      ...network,
      warning: null,
    });
    expect(statusCheckSchema.safeParse({ ...network, warning: '' }).success).toBe(false);
    expect(statusCheckSchema.safeParse({ ...network, state: 'maybe' }).success).toBe(false);
    expect(statusCheckSchema.safeParse({ ...network, id: 'printer' }).success).toBe(false);
    const todo = {
      kind: 'todo',
      check: 'network',
      title: 'Set this network to Private',
      text: 'Other computers on this network can’t open Rampart yet.',
      action: { kind: 'steps', steps: 'network-private', label: 'Show me how' },
    };
    expect(statusAnswerSchema.parse(todo)).toEqual(todo);
    expect(statusAnswerSchema.parse({ kind: 'ok' })).toEqual({ kind: 'ok' });
    expect(
      statusAnswerSchema.safeParse({ ...todo, action: { ...todo.action, steps: 'reboot' } })
        .success,
    ).toBe(false);
    const status = {
      answer: todo,
      checks: [
        { id: 'running', state: 'go', line: 'Rampart is running', details: [] },
        network,
        { id: 'disk-encrypted', state: 'na', line: 'Couldn’t check', details: ['Value: 0'] },
      ],
      details: ['Version 1.0.0', 'Mode: installed', 'Data folder: C:\\ProgramData\\Rampart'],
    };
    // A status without `restoreNotice` (an older api, or a fake) reads it as null.
    const parsedChecks = status.checks.map((one) => ({ ...one, warning: null }));
    expect(statusResponseSchema.parse(status)).toEqual({
      ...status,
      checks: parsedChecks,
      restoreNotice: null,
    });
    const notice = {
      outcome: 'rolled-back',
      at: AT,
      message:
        'A restore was cut short before it finished, so Rampart put your data back as it was before the restore.',
    };
    for (const outcome of ['restored', 'rolled-back', 'refused']) {
      const withNotice = { ...status, restoreNotice: { ...notice, outcome } };
      expect(statusResponseSchema.parse(withNotice), outcome).toEqual({
        ...withNotice,
        checks: parsedChecks,
      });
    }
    expect(statusResponseSchema.parse({ ...status, restoreNotice: null })).toEqual({
      ...status,
      checks: parsedChecks,
      restoreNotice: null,
    });
    for (const bad of [
      { ...notice, outcome: 'half' },
      { ...notice, at: 'yesterday' },
      { ...notice, message: '' },
      { outcome: 'restored', at: AT },
      'A restore was cut short.',
    ]) {
      expect(
        statusResponseSchema.safeParse({ ...status, restoreNotice: bad }).success,
        JSON.stringify(bad),
      ).toBe(false);
    }
    expect(statusQuerySchema.parse({ fresh: 'true' })).toEqual({ fresh: true });
    expect(statusQuerySchema.parse({})).toEqual({ fresh: false });
    expect(statusQuerySchema.safeParse({ fresh: '1' }).success).toBe(false);

    // Trust: ready, or why not.
    const trust = {
      available: true,
      address: 'https://shop-pc',
      names: ['SHOP-PC', 'shop-pc.local', '192.168.1.20'],
      rootSha256: SHA256,
      windowsFile: 'Trust-Rampart-SHOP-PC.cmd',
      otherFile: 'Rampart-SHOP-PC.crt',
    };
    expect(trustResponseSchema.parse(trust)).toEqual(trust);
    for (const reason of ['not_installed', 'not_ready']) {
      expect(trustResponseSchema.parse({ available: false, reason })).toEqual({
        available: false,
        reason,
      });
    }
    expect(trustResponseSchema.safeParse({ available: false, reason: 'gone' }).success).toBe(false);
    expect(
      trustResponseSchema.safeParse({ ...trust, rootSha256: SHA256.toUpperCase() }).success,
    ).toBe(false);
    expect(trustResponseSchema.safeParse({ ...trust, address: 'http://shop-pc' }).success).toBe(
      false,
    );
    expect(trustResponseSchema.safeParse({ ...trust, names: [] }).success).toBe(false);
  });

  it('the backup, restore and update shapes', () => {
    // The engine's words, and the wizard's six ids beside its four steps.
    expect(ENGINE_ERROR_CODES).toEqual([
      'not_set_up',
      'place_unreachable',
      'place_full',
      'database_unreachable',
      'busy',
      'unlock_failed',
      'lock_unreadable',
      'backup_damaged',
      'newer_version',
      'not_found',
      'internal',
    ]);
    expect(ENGINE_COMMANDS).toEqual(['run', 'test', 'relock', 'list', 'stage-restore']);
    expect(WIZARD_STEP_IDS).toEqual([
      'account',
      'two-step',
      'helper',
      'backup-place',
      'recovery-sheet',
      'trust',
    ]);
    expect(UPDATE_FEED_URL).toBeNull();
    expect(HELPER_COPY_NOTE).toBe(
      'Your helper can now open your backups. Name them in your SSP as someone with access to your backups.',
    );

    // The new error codes, in order, each with its status (cui-and-open's come after them).
    const backupCodes = ERROR_CODES.indexOf('backup_place_unusable');
    const codes = ERROR_CODES.slice(backupCodes, backupCodes + 10);
    expect(Object.fromEntries(codes.map((c) => [c, ERROR_STATUS[c]]))).toEqual({
      backup_place_unusable: 400,
      backups_not_ready: 409,
      backup_busy: 409,
      backup_not_found: 404,
      recovery_words_wrong: 400,
      recovery_sheet_not_pending: 409,
      restore_unlock_failed: 400,
      restore_newer_version: 409,
      restore_unavailable: 404,
      restore_task_failed: 500,
    });
    const backupActions = AUDIT_ACTIONS.indexOf('ops.backup_place_changed');
    expect(AUDIT_ACTIONS.slice(backupActions, backupActions + 9)).toEqual([
      'ops.backup_place_changed',
      'ops.backup_started',
      'ops.recovery_sheet_started',
      'ops.recovery_sheet_confirmed',
      'ops.recovery_sheet_checked',
      'ops.recovery_sheet_helper_copy',
      'ops.restore_started',
      'ops.update_checked',
      'ops.update_failure_dismissed',
    ]);

    // A backup's header: the fixed part and its two slots, each with scrypt settings in bounds.
    const kdf = { name: 'scrypt', N: 131072, r: 8, p: 1, salt: 'cd'.repeat(16) };
    const fixed = {
      backupId: BACKUP_ID,
      installId: INSTALL_ID,
      createdAt: AT,
      kind: 'daily',
      rampartVersion: '1.0.0',
      schema: { applied: 3, hash: SHA256 },
      cipher: 'aes-256-gcm',
      chunkBytes: 1048576,
      noncePrefix: 'ef'.repeat(8),
    };
    const sheetSlot = {
      method: 'sheet',
      id: SHEET_ID,
      kdf,
      nonce: '01'.repeat(12),
      wrapped: '02'.repeat(48),
    };
    const passwordSlot = { ...sheetSlot, method: 'password', id: '0123456789abcdef' };
    const header = { format: 1, fixed, slots: [sheetSlot, passwordSlot] };
    expect(backupHeaderSchema.parse(header)).toEqual(header);
    for (const N of [2 ** 14, 2 ** 20]) {
      expect(backupKdfSchema.safeParse({ ...kdf, N }).success, String(N)).toBe(true);
    }
    for (const bad of [
      { N: 2 ** 21 },
      { N: 2 ** 13 },
      { N: 131071 },
      { r: 0 },
      { r: 33 },
      { p: 17 },
      { salt: 'cd'.repeat(15) },
      { name: 'argon2id' },
    ]) {
      expect(backupKdfSchema.safeParse({ ...kdf, ...bad }).success, JSON.stringify(bad)).toBe(
        false,
      );
      expect(
        backupSlotSchema.safeParse({ ...sheetSlot, kdf: { ...kdf, ...bad } }).success,
        JSON.stringify(bad),
      ).toBe(false);
    }
    expect(backupSlotSchema.safeParse({ ...sheetSlot, id: '0123456789abcdef' }).success).toBe(
      false,
    );
    expect(backupSlotSchema.safeParse({ ...passwordSlot, id: SHEET_ID }).success).toBe(false);
    expect(backupSlotSchema.safeParse({ ...sheetSlot, wrapped: '02'.repeat(47) }).success).toBe(
      false,
    );
    expect(backupHeaderSchema.safeParse({ ...header, format: 2 }).success).toBe(false);
    expect(
      backupHeaderSchema.safeParse({ ...header, fixed: { ...fixed, kind: 'weekly' } }).success,
    ).toBe(false);

    // The file name, and one backup as listBackups reads it from its header.
    expect(backupFileNameSchema.parse(FILE)).toBe(FILE);
    for (const name of [
      'Rampart-backup-20261203T101500Z.rampart.partial',
      '..\\Rampart-backup-20261203T101500Z.rampart',
      'Rampart-backup-2026-12-03.rampart',
      'rampart-backup-20261203T101500Z.rampart',
    ]) {
      expect(backupFileNameSchema.safeParse(name).success, name).toBe(false);
    }
    const listed = {
      fileName: FILE,
      backupId: BACKUP_ID,
      installId: INSTALL_ID,
      createdAt: AT,
      kind: 'manual',
      rampartVersion: '1.0.0',
      bytes: 4096 + 1024,
      sheetCurrent: true,
      opensHere: true,
      damaged: false,
    };
    const damaged = {
      ...listed,
      backupId: null,
      installId: null,
      createdAt: null,
      kind: null,
      rampartVersion: null,
      sheetCurrent: false,
      opensHere: false,
      damaged: true,
    };
    expect(backupListEntrySchema.parse(listed)).toEqual(listed);
    expect(backupListEntrySchema.parse(damaged)).toEqual(damaged);
    expect(backupListEntrySchema.safeParse({ ...listed, bytes: -1 }).success).toBe(false);

    // The engine's state file: every field, and each part empty.
    const state = {
      schema: 1,
      lastBackup: {
        at: AT,
        outcome: 'ok',
        kind: 'daily',
        file: FILE,
        bytes: 5120,
        code: null,
        message: null,
      },
      lastGood: { at: AT, file: FILE, backupId: BACKUP_ID },
      lastTest: { at: AT, outcome: 'ok', backupId: BACKUP_ID, code: null, message: null },
      lastGoodTest: { at: AT, backupId: BACKUP_ID },
      relock: { at: AT, outcome: 'ok', pending: 0 },
    };
    expect(engineStateSchema.parse(state)).toEqual(state);
    const empty = {
      schema: 1,
      lastBackup: null,
      lastGood: null,
      lastTest: null,
      lastGoodTest: null,
      relock: null,
    };
    expect(engineStateSchema.parse(empty)).toEqual(empty);
    const failed = {
      at: AT,
      outcome: 'failed',
      kind: 'daily',
      file: null,
      bytes: null,
      code: 'place_full',
      message: 'The backup drive is full.',
    };
    expect(engineStateSchema.parse({ ...state, lastBackup: failed }).lastBackup).toEqual(failed);
    for (const bad of [
      { ...state, schema: 2 },
      { ...state, lastBackup: { ...state.lastBackup, outcome: 'maybe' } },
      { ...state, lastTest: { ...state.lastTest, outcome: 'skipped' } },
      { ...state, relock: { ...state.relock, outcome: 'partly' } },
      { ...state, lastBackup: { ...failed, code: null } },
      { ...state, lastBackup: { ...state.lastBackup, file: null } },
      { ...state, lastBackup: { ...failed, code: 'gone' } },
      { ...state, lastGood: { ...state.lastGood, file: 'notes.txt' } },
      { ...state, relock: { ...state.relock, pending: -1 } },
    ]) {
      expect(engineStateSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }

    // The engine's last line: an answer, or a code from its list, never anything else.
    const ran = {
      ok: true,
      command: 'run',
      result: { file: FILE, backupId: BACKUP_ID, bytes: 5120 },
    };
    expect(engineResultLineSchema.parse(ran)).toEqual(ran);
    expect(engineResultSchemas.run.parse(ran.result)).toEqual(ran.result);
    const refused = { ok: false, command: 'run', code: 'busy', message: 'Already running.' };
    expect(engineResultLineSchema.parse(refused)).toEqual(refused);
    for (const bad of [
      { ...refused, code: 'oops' },
      { ...refused, message: '' },
      { ...ran, command: 'format' },
      { ok: 'yes', command: 'run', result: {} },
    ]) {
      expect(engineResultLineSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    const results = {
      test: { backupId: BACKUP_ID, tables: 31, files: 4 },
      relock: { relocked: 2, current: 12, pending: 0 },
      list: { backups: [listed, damaged] },
      'stage-restore': { backupId: BACKUP_ID, rampartVersion: '1.0.0', stagedAt: AT },
    };
    for (const [command, result] of Object.entries(results)) {
      const schema = engineResultSchemas[command as keyof typeof engineResultSchemas];
      expect(schema.parse(result), command).toEqual(result);
    }
    expect(engineProgressSchema.parse({ phase: 'unlocked' })).toEqual({ phase: 'unlocked' });
    expect(engineProgressSchema.safeParse({ phase: '' }).success).toBe(false);

    // The secret the engine reads on stdin, and the restore request that carries it.
    const words = ['acid', 'bloom', 'cable', 'drum', 'eagle', 'fable'];
    for (const unlock of [
      { method: 'sheet', words },
      { method: 'password', password: 'ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345-6789' },
      { method: 'this-computer' },
    ]) {
      expect(engineSecretSchema.parse(unlock)).toEqual(unlock);
      expect(restoreRequestSchema.parse({ file: FILE, unlock })).toEqual({ file: FILE, unlock });
    }
    expect(engineSecretSchema.safeParse({ method: 'sheet', words: words.slice(1) }).success).toBe(
      false,
    );
    expect(
      restoreRequestSchema.safeParse({ file: `..\\${FILE}`, unlock: { method: 'this-computer' } })
        .success,
    ).toBe(false);

    // The staged restore, and the two result files the app reads after a restart.
    // `schema` is the backup's migrations, as in its manifest: the file has no version key.
    const staged = {
      backupId: BACKUP_ID,
      createdAt: AT,
      rampartVersion: '1.0.0',
      schema: { applied: 3, hash: SHA256 },
      tables: { assessment: 1, audit_event: 40, 'public.policy': 2 },
      files: [{ sha256: SHA256, bytes: 12 }],
      stagedAt: AT,
      unlockedWith: 'sheet',
    };
    expect(stagedRestoreSchema.parse(staged)).toEqual(staged);
    expect(stagedRestoreSchema.safeParse({ ...staged, schema: 1 }).success).toBe(false);
    expect(stagedRestoreSchema.safeParse({ ...staged, tables: { 'a.b.c': 1 } }).success).toBe(
      false,
    );
    expect(stagedRestoreSchema.safeParse({ ...staged, unlockedWith: 'guess' }).success).toBe(false);
    expect(stagedRestoreSchema.safeParse({ ...staged, tables: { x: -1 } }).success).toBe(false);
    for (const outcome of ['restored', 'rolled-back', 'refused']) {
      const result = { schema: 1, outcome, backupId: BACKUP_ID, at: AT, message: 'Done.' };
      expect(restoreResultFileSchema.parse(result)).toEqual(result);
    }
    expect(
      restoreResultFileSchema.safeParse({
        schema: 1,
        outcome: 'half',
        backupId: null,
        at: AT,
        message: 'x',
      }).success,
    ).toBe(false);
    const updated = {
      schema: 1,
      outcome: 'updated',
      from: '1.0.0',
      to: '1.1.0',
      at: AT,
      reason: null,
      backup: FILE,
    };
    expect(updateResultFileSchema.parse(updated)).toEqual(updated);
    const rolledBack = { ...updated, outcome: 'rolled-back', reason: 'It didn’t start.' };
    expect(updateResultFileSchema.parse(rolledBack)).toEqual(rolledBack);
    expect(updateResultFileSchema.safeParse({ ...updated, outcome: 'failed' }).success).toBe(false);

    // The four new settings.
    const place = { kind: 'usb', path: 'E:\\Rampart backups', savedAt: AT };
    expect(opsSettingSchemas.backupPlace.parse(place)).toEqual(place);
    expect(
      opsSettingSchemas.backupPlace.parse({ ...place, kind: 'network', path: '\\\\nas\\backups' }),
    ).toEqual({ ...place, kind: 'network', path: '\\\\nas\\backups' });
    expect(opsSettingSchemas.backupPlace.safeParse({ ...place, kind: 'cloud' }).success).toBe(
      false,
    );
    expect(
      opsSettingSchemas.backupPlace.safeParse({ ...place, path: `E:\\${'a'.repeat(198)}` }).success,
    ).toBe(false);
    const sheet = { sheetId: SHEET_ID, confirmedAt: AT, checkedAt: AT, helperCopyAt: null };
    expect(opsSettingSchemas.recoverySheet.parse(sheet)).toEqual(sheet);
    expect(opsSettingSchemas.recoverySheet.safeParse({ ...sheet, sheetId: 'x' }).success).toBe(
      false,
    );
    const check = {
      checkedAt: AT,
      state: 'available',
      latest: '1.1.0',
      url: 'https://github.com/rampart/releases/tag/v1.1.0',
    };
    expect(opsSettingSchemas.updateCheck.parse(check)).toEqual(check);
    expect(
      opsSettingSchemas.updateCheck.safeParse({ ...check, url: 'http://example.com' }).success,
    ).toBe(false);
    expect(opsSettingSchemas.updateDismissed.parse({ at: AT, resultAt: AT })).toEqual({
      at: AT,
      resultAt: AT,
    });

    // The routes' shapes.
    const backups = {
      available: true,
      place,
      placeReachable: true,
      running: null,
      lastBackup: state.lastBackup,
      lastGood: state.lastGood,
      lastTest: state.lastTest,
      backups: [listed],
    };
    expect(backupsResponseSchema.parse(backups)).toEqual(backups);
    expect(backupsResponseSchema.parse({ available: false })).toEqual({ available: false });
    const drive = {
      root: 'E:\\',
      label: 'BACKUP',
      kind: 'usb',
      freeBytes: 10,
      totalBytes: 20,
    };
    expect(backupPlacesResponseSchema.parse({ drives: [drive] })).toEqual({ drives: [drive] });
    expect(
      backupPlacesResponseSchema.safeParse({ drives: [{ ...drive, kind: 'cd' }] }).success,
    ).toBe(false);
    expect(saveBackupPlaceRequestSchema.parse({ kind: 'folder', path: 'F:\\x' })).toEqual({
      kind: 'folder',
      path: 'F:\\x',
    });
    expect(
      saveBackupPlaceRequestSchema.safeParse({ kind: 'folder', path: 'F:\\x', extra: 1 }).success,
    ).toBe(false);
    for (const reason of BACKUP_PLACE_REFUSALS) {
      expect(backupPlaceUnusableDetailsSchema.parse({ reason })).toEqual({ reason });
    }
    expect(BACKUP_PLACE_REFUSALS).toEqual([
      'invalid',
      'too_long',
      'inside_rampart',
      'same_disk',
      'not_found',
      'not_writable',
    ]);
    expect(backupRunResponseSchema.parse({ running: 'run' })).toEqual({ running: 'run' });
    const sheetState = {
      state: 'active',
      activeSince: AT,
      checkedAt: AT,
      checkDue: false,
      checkPosition: 4,
      helperCopyAt: null,
    };
    expect(recoverySheetStateSchema.parse(sheetState)).toEqual(sheetState);
    expect(recoverySheetStateSchema.safeParse({ ...sheetState, checkPosition: 7 }).success).toBe(
      false,
    );
    expect(recoverySheetStateSchema.safeParse({ ...sheetState, words }).success).toBe(false);
    const created = {
      sheetId: SHEET_ID,
      words,
      qr: { path: 'M0 0h1v1H0z', size: 29 },
      confirm: [2, 5],
    };
    expect(recoverySheetCreatedSchema.parse(created)).toEqual(created);
    for (const confirm of [[2, 2], [5, 2], [0, 3], [3, 7], [1]]) {
      expect(
        recoverySheetCreatedSchema.safeParse({ ...created, confirm }).success,
        JSON.stringify(confirm),
      ).toBe(false);
    }
    const confirmBody = { sheetId: SHEET_ID, words: { '2': 'bloom', '5': 'eagle' } };
    expect(recoverySheetConfirmRequestSchema.parse(confirmBody)).toEqual(confirmBody);
    for (const typed of [
      { '2': 'bloom' },
      { '2': 'a', '5': 'b', '6': 'c' },
      { '7': 'a', '2': 'b' },
    ]) {
      expect(
        recoverySheetConfirmRequestSchema.safeParse({ ...confirmBody, words: typed }).success,
        JSON.stringify(typed),
      ).toBe(false);
    }
    expect(recoveryWordsWrongDetailsSchema.parse({ positions: [5] })).toEqual({ positions: [5] });
    expect(recoverySheetCheckRequestSchema.parse({ position: 3, word: 'cable' })).toEqual({
      position: 3,
      word: 'cable',
    });
    expect(recoverySheetCheckRequestSchema.safeParse({ position: 0, word: 'x' }).success).toBe(
      false,
    );
    const restoreList = { available: true, place: 'E:\\Rampart backups', backups: [listed] };
    expect(restoreListResponseSchema.parse(restoreList)).toEqual(restoreList);
    expect(restoreListQuerySchema.parse({ place: 'E:\\x' })).toEqual({ place: 'E:\\x' });
    expect(restoreStartedResponseSchema.parse({ state: 'staging' })).toEqual({ state: 'staging' });
    for (const state of [
      'idle',
      'staging',
      'applying',
      'restored',
      'rolled-back',
      'refused',
      'failed',
    ]) {
      expect(restoreStateResponseSchema.parse({ state, at: null, message: null }).state).toBe(
        state,
      );
    }
    expect(
      restoreStateResponseSchema.safeParse({ state: 'done', at: null, message: null }).success,
    ).toBe(false);
    const setupRestore = { available: true, drives: [drive], backups: [listed] };
    expect(setupRestoreResponseSchema.parse(setupRestore)).toEqual(setupRestore);
    for (const state of ['up-to-date', 'available', 'offline', 'unavailable']) {
      const answer = { state, installed: '1.0.0', latest: null, url: null, checkedAt: AT };
      expect(updateCheckResponseSchema.parse(answer)).toEqual(answer);
    }
    expect(
      updateCheckResponseSchema.safeParse({
        state: 'newer',
        installed: null,
        latest: null,
        url: null,
        checkedAt: AT,
      }).success,
    ).toBe(false);
    expect(updateDismissResponseSchema.parse({ at: AT, resultAt: null })).toEqual({
      at: AT,
      resultAt: null,
    });
  });

  it('result.json may say a restore was cut short', () => {
    const result = {
      schema: 1,
      outcome: 'restored',
      backupId: BACKUP_ID,
      at: AT,
      message: 'Done.',
    };
    // Without the field, as every result before the journal: it parses, and stays without it.
    expect(restoreResultFileSchema.parse(result)).toEqual(result);
    expect('cutShort' in restoreResultFileSchema.parse(result)).toBe(false);
    // With it, on each outcome a recovery writes.
    for (const outcome of ['restored', 'rolled-back', 'refused']) {
      const cut = { ...result, outcome, backupId: null, cutShort: true };
      expect(restoreResultFileSchema.parse(cut), outcome).toEqual(cut);
    }
    // Any other value is refused: the restore task writes `true` or nothing.
    for (const cutShort of [false, 'true', 1, null, {}]) {
      expect(
        restoreResultFileSchema.safeParse({ ...result, cutShort }).success,
        JSON.stringify(cutShort),
      ).toBe(false);
    }
  });

  it("result.json may say a restore couldn't put everything back", () => {
    // The worst outcome has its own value, so every screen can show it as an error; a file from
    // before it (any of the other three) still parses as it did.
    const message =
      "Rampart couldn't restore this backup, and couldn't put everything back as it was. Ask your IT helper before using Rampart.";
    const result = { schema: 1, outcome: 'not-put-back', backupId: BACKUP_ID, at: AT, message };
    expect(restoreResultFileSchema.safeParse(result).success).toBe(true);
    expect(restoreResultFileSchema.parse(result)).toEqual(result);
    expect(restoreResultFileSchema.parse({ ...result, cutShort: true })).toEqual({
      ...result,
      cutShort: true,
    });
    for (const outcome of ['restored', 'rolled-back', 'refused']) {
      const older = { ...result, outcome, message: 'Done.' };
      expect(restoreResultFileSchema.parse(older), outcome).toEqual(older);
    }
    // The restore's state and the status page's notice carry it as it is.
    expect(restoreStateResponseSchema.parse({ state: 'not-put-back', at: AT, message })).toEqual({
      state: 'not-put-back',
      at: AT,
      message,
    });
    const notice = { outcome: 'not-put-back', at: AT, message };
    expect(restoreNoticeSchema.parse(notice)).toEqual(notice);
  });

  it('the status checks and actions for backups and updates', () => {
    // The two virus checks (sprint scan) sit after the Recovery Sheet: stored files first.
    expect(STATUS_CHECKS).toEqual([
      'running',
      'backup',
      'backup-test',
      'recovery-sheet',
      'stored-files',
      'antivirus',
      'network',
      'disk-encrypted',
      'updates',
    ]);
    expect(STEPS_IDS).toEqual([
      'network-private',
      'bitlocker-on',
      'backup-drive',
      'update-install',
      'update-failed',
      'antivirus-on',
    ]);
    expect(STATUS_LINKS).toEqual([
      '/backups',
      '/backups/recovery-sheet',
      '/backups/check',
      '/settings/virus-check',
    ]);
    // The wizard has a screen for every step now, so it shows all six.
    expect(WIZARD_STEPS).toEqual(WIZARD_STEP_IDS);
    expect(WIZARD_STEPS).toHaveLength(6);

    // Both kinds of action, on any check.
    const steps = { kind: 'steps', steps: 'backup-drive', label: 'Show me how' };
    const link = { kind: 'link', to: '/backups/check', label: 'Check your Recovery Sheet' };
    for (const action of [steps, link]) {
      expect(statusActionSchema.parse(action)).toEqual(action);
      const todo = { kind: 'todo', check: 'backup', title: 'Back up', text: 'Now.', action };
      expect(statusAnswerSchema.parse(todo)).toEqual(todo);
    }
    for (const bad of [
      { ...link, to: '/settings' },
      { ...link, to: 'https://example.com/backups' },
      { ...steps, steps: 'reboot' },
      { kind: 'button', label: 'Go' },
    ]) {
      expect(statusActionSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    for (const id of STATUS_CHECKS) {
      expect(statusCheckSchema.safeParse({ id, state: 'na', line: 'x', details: [] }).success).toBe(
        true,
      );
    }
  });

  it('the CUI files setting and its words', () => {
    // Its error code and its audit action.
    expect(ERROR_CODES).toContain('cui_files_unavailable');
    expect(ERROR_STATUS.cui_files_unavailable).toBe(404);
    expect(AUDIT_ACTIONS).toContain('ops.cui_files_changed');
    expect(AUDIT_ENTITY_TYPES).toContain('ops_settings');
    expect(CUI_FILES_URL).toBe('/api/ops/cui-files');

    // The stored setting: on or off, when, and by whom.
    const setting = { on: true, changedAt: AT, changedBy: USER_ID };
    expect(opsSettingSchemas.cuiFiles.parse(setting)).toEqual(setting);
    expect(opsSettingSchemas.cuiFiles.parse({ ...setting, on: false })).toEqual({
      ...setting,
      on: false,
    });
    for (const bad of [
      { ...setting, on: 'true' },
      { ...setting, changedAt: 'yesterday' },
      { ...setting, changedBy: '' },
      { on: true, changedAt: AT },
      null,
    ]) {
      expect(opsSettingSchemas.cuiFiles.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }

    // GET's answer: whether it can be turned on here, whether it is on, and since when.
    for (const answer of [
      { available: true, on: true, changedAt: AT },
      { available: false, on: false, changedAt: null },
    ]) {
      expect(cuiFilesResponseSchema.parse(answer)).toEqual(answer);
    }
    expect(cuiFilesResponseSchema.safeParse({ available: true, on: true }).success).toBe(false);

    // PUT's body: on only with `understood`, off on its own. Nothing else.
    expect(cuiFilesRequestSchema.parse({ on: true, understood: true })).toEqual({
      on: true,
      understood: true,
    });
    expect(cuiFilesRequestSchema.parse({ on: false })).toEqual({ on: false });
    for (const bad of [
      { on: true },
      { on: true, understood: false },
      { on: false, understood: true },
      { on: false, understood: false },
      { on: 'true', understood: true },
      { on: true, understood: 'yes' },
      { on: true, understood: true, extra: 1 },
      { understood: true },
      {},
      null,
    ]) {
      expect(cuiFilesRequestSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }

    // The words: the note before it is turned on, and the stricter checklist.
    expect(CUI_ASSET_NOTE).toBe(
      'With this on, Rampart keeps CUI. Your assessment then counts this computer as a CUI Asset: ' +
        'all 110 requirements apply to it, to its backups and to the people who look after it. ' +
        'Tell your assessor before you turn it on.',
    );
    expect(CUI_CHECKLIST).toEqual([
      'BitLocker on for the drive Rampart keeps its data on.',
      "Microsoft Defender on, and files scanned before you add them, because Rampart's CUI files are locked and can't be scanned.",
      'Admin accounts on this computer only for the people who need them.',
      'Backup drives handled like CUI: labelled, and locked away when not in use.',
      'This computer listed in your SSP as a CUI Asset.',
    ]);
    for (const text of [CUI_ASSET_NOTE, ...CUI_CHECKLIST]) {
      expect(bannedWordsIn(text), text).toEqual([]);
    }
  });

  it('the AI setting is an ops setting', () => {
    // One JSON value under the key `ai`: on, the hours, the model, when and by whom.
    expect(Object.keys(opsSettingSchemas)).toContain('ai');
    const setting = {
      on: true,
      quietHours: { startHour: 19, endHour: 6 },
      model: AI_DEFAULT_MODEL,
      changedAt: AT,
      changedBy: USER_ID,
    };
    expect(opsSettingSchemas.ai.parse(setting)).toEqual(setting);
    expect(opsSettingSchemas.ai.parse({ ...setting, on: false, model: 'phi4-mini:3.8b' })).toEqual({
      ...setting,
      on: false,
      model: 'phi4-mini:3.8b',
    });
    const withoutChangedBy: Partial<typeof setting> = { ...setting };
    delete withoutChangedBy.changedBy;
    for (const bad of [
      withoutChangedBy,
      { ...setting, changedBy: '' },
      { ...setting, changedBy: 'x'.repeat(65) },
      { ...setting, changedAt: null },
      { ...setting, changedAt: 'yesterday' },
      { ...setting, on: 'true' },
      { ...setting, quietHours: { startHour: 6, endHour: 6 } },
      { ...setting, quietHours: { startHour: 24, endHour: 6 } },
      { ...setting, model: 'two words' },
      { on: true },
      null,
    ]) {
      expect(opsSettingSchemas.ai.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(opsSettingSchemas.ai.parse({ ...setting, changedBy: 'x'.repeat(64) }).changedBy).toBe(
      'x'.repeat(64),
    );
    // The default hours are a stored value too.
    expect(opsSettingSchemas.ai.parse({ ...setting, quietHours: AI_DEFAULT_QUIET_HOURS })).toEqual({
      ...setting,
      quietHours: AI_DEFAULT_QUIET_HOURS,
    });
  });

  it('the virus check settings are ops settings', () => {
    // Two JSON values: the setting an admin changes, and the last re-check of stored files.
    expect(Object.keys(opsSettingSchemas)).toEqual(
      expect.arrayContaining(['virusCheck', 'fileCheck']),
    );

    const setting = { refuseUnavailable: true, changedAt: AT, changedBy: USER_ID };
    expect(opsSettingSchemas.virusCheck.parse(setting)).toEqual(setting);
    expect(opsSettingSchemas.virusCheck.parse({ ...setting, refuseUnavailable: false })).toEqual({
      ...setting,
      refuseUnavailable: false,
    });
    const withoutChangedBy: Partial<typeof setting> = { ...setting };
    delete withoutChangedBy.changedBy;
    for (const bad of [
      withoutChangedBy,
      { ...setting, changedBy: '' },
      { ...setting, changedBy: 'x'.repeat(65) },
      { ...setting, changedAt: null },
      { ...setting, refuseUnavailable: 'true' },
      { refuseUnavailable: true },
      null,
    ]) {
      expect(opsSettingSchemas.virusCheck.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(
      opsSettingSchemas.virusCheck.parse({ ...setting, changedBy: 'x'.repeat(64) }).changedBy,
    ).toBe('x'.repeat(64));

    // The last pass: its counts, and who started it (null for the night pass). Who is never left
    // out: the night pass names no one as null.
    const lastPass = {
      startedAt: AT,
      finishedAt: AT,
      checked: 3,
      clean: 2,
      threats: 1,
      notChecked: 0,
      missing: 0,
      by: USER_ID,
    };
    for (const stored of [{ lastPass }, { lastPass: { ...lastPass, by: null } }]) {
      expect(opsSettingSchemas.fileCheck.parse(stored)).toEqual(stored);
    }
    const withoutBy: Partial<typeof lastPass> = { ...lastPass };
    delete withoutBy.by;
    for (const bad of [
      { lastPass: withoutBy },
      { lastPass: { ...lastPass, by: '' } },
      { lastPass: { ...lastPass, missing: -1 } },
      { lastPass: null },
      {},
      null,
    ]) {
      expect(opsSettingSchemas.fileCheck.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('banned words are found as whole words, in any case', () => {
    expect(bannedWordsIn('All OK')).toEqual([]);
    expect(bannedWordsIn('Your Database needs a new Certificate')).toEqual([
      'certificate',
      'database',
    ]);
    expect(bannedWordsIn('Check the ip  ADDRESS and the dns')).toEqual(['DNS', 'IP address']);
    // A banned word's plain plural is the same word to the shop.
    expect(bannedWordsIn('two services on three ports')).toEqual(['port', 'service']);
    // Inside another word it isn't the word.
    expect(bannedWordsIn('We support passports, rooted cacti and a Cadillac')).toEqual([]);
    expect(bannedWordsIn('ca')).toEqual(['CA']);
  });
});
