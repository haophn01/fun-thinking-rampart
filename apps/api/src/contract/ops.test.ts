import { describe, expect, it } from 'vitest';
import {
  AUDIT_ACTIONS,
  AUDIT_ENTITY_TYPES,
  ERROR_CODES,
  ERROR_STATUS,
  PLAIN_WORDS_BANNED,
  PROJECT_HELP_LINKS,
  STATUS_CHECKS,
  STEPS_IDS,
  TRUST_ROOT_URL,
  TRUST_WINDOWS_URL,
  WIZARD_MARKABLE_STEPS,
  WIZARD_STEPS,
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
    expect(WIZARD_STEPS).toEqual(['account', 'two-step', 'helper', 'trust']);
    expect(WIZARD_MARKABLE_STEPS).toEqual(['helper', 'trust']);
    expect(STATUS_CHECKS).toEqual(['running', 'network', 'disk-encrypted']);
    expect(STEPS_IDS).toEqual(['network-private', 'bitlocker-on']);
    expect(PROJECT_HELP_LINKS).toEqual([]);
    expect([TRUST_WINDOWS_URL, TRUST_ROOT_URL]).toEqual([
      '/api/ops/trust/windows',
      '/api/ops/trust/root.crt',
    ]);

    // The two error codes and the audit names the ops api adds.
    expect(ERROR_CODES.slice(-2)).toEqual(['wizard_incomplete', 'trust_unavailable']);
    expect([ERROR_STATUS.wizard_incomplete, ERROR_STATUS.trust_unavailable]).toEqual([409, 404]);
    expect(AUDIT_ACTIONS.slice(-3)).toEqual([
      'ops.helper_updated',
      'ops.wizard_step_done',
      'ops.wizard_finished',
    ]);
    expect(AUDIT_ENTITY_TYPES.at(-1)).toBe('ops_settings');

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
    expect(statusCheckSchema.parse(network)).toEqual(network);
    expect(statusCheckSchema.safeParse({ ...network, state: 'maybe' }).success).toBe(false);
    expect(statusCheckSchema.safeParse({ ...network, id: 'backup' }).success).toBe(false);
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
    expect(statusResponseSchema.parse(status)).toEqual(status);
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
