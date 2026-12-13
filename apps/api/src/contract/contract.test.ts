import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  ERROR_STATUS,
  PRODUCT_NAME,
  errorEnvelopeSchema,
  healthResponseSchema,
  type ErrorCode,
} from './index';

const contractDir = import.meta.dirname;

/** Every module specifier a file imports or re-exports, static or dynamic. */
function importSpecifiers(source: string): string[] {
  const patterns = [
    /\bimport\s[^'"]*?from\s*['"]([^'"]+)['"]/g,
    /\bexport\s[^'"]*?from\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  return patterns.flatMap((pattern) =>
    [...source.matchAll(pattern)].map((match) => match[1] ?? ''),
  );
}

describe('api contract', () => {
  it('contract is browser-safe', () => {
    const files = readdirSync(contractDir).filter(
      (name) => name.endsWith('.ts') && !name.endsWith('.test.ts'),
    );
    expect(files).toEqual(expect.arrayContaining(['index.ts', 'health.ts', 'error.ts']));

    for (const file of files) {
      const specifiers = importSpecifiers(readFileSync(join(contractDir, file), 'utf8'));
      for (const specifier of specifiers) {
        expect(
          specifier === 'zod' || specifier.startsWith('./'),
          `${file} imports "${specifier}"`,
        ).toBe(true);
      }
    }

    expect(PRODUCT_NAME).toBe('Rampart');
  });

  it('the scanner sees every import form', () => {
    const sample = [
      "import { z } from 'zod';",
      "import type { X } from 'node:fs';",
      "export * from './health';",
      "import 'side-effect';",
      "const m = await import('fastify');",
    ].join('\n');
    expect(importSpecifiers(sample)).toEqual(
      expect.arrayContaining(['zod', 'node:fs', './health', 'side-effect', 'fastify']),
    );
  });

  it('health and error schemas match the contract', () => {
    expect(healthResponseSchema.parse({ status: 'ok', db: 'ok' })).toEqual({
      status: 'ok',
      db: 'ok',
    });
    expect(healthResponseSchema.safeParse({ status: 'ok' }).success).toBe(false);

    const codes: readonly ErrorCode[] = ERROR_CODES;
    expect(codes).toEqual([
      'not_found',
      'validation_failed',
      'payload_too_large',
      'db_unavailable',
      'internal_error',
      'unauthenticated',
      'invalid_credentials',
      'forbidden',
      'csrf_failed',
      'setup_complete',
      'email_taken',
      'last_admin',
      'unsupported_media_type',
      'too_many_attempts',
      'poam_ineligible',
      'poam_item_exists',
      'poam_item_closed',
      'closeout_not_ready',
      'cui_file_refused',
      'evidence_not_cui',
      'unsupported_file_type',
      'file_integrity_failed',
      'provider_in_use',
      'password_too_common',
      'password_reused',
      'password_change_required',
      'session_locked',
      'notice_not_acknowledged',
      'mfa_required',
      'invalid_mfa_code',
      'mfa_wrong_step',
      'file_refused',
      'wizard_incomplete',
      'trust_unavailable',
      'backup_place_unusable',
      'backups_not_ready',
      'backup_busy',
      'backup_not_found',
      'recovery_words_wrong',
      'recovery_sheet_not_pending',
      'restore_unlock_failed',
      'restore_newer_version',
      'restore_unavailable',
      'restore_task_failed',
      'cui_files_unavailable',
      'ai_unavailable',
      'ai_ollama_not_running',
      'ai_model_missing',
      'ai_off',
      'ai_nothing_to_say',
      'ai_draft_waiting',
      'ai_draft_not_waiting',
      'ai_setting_changed',
      'upload_threat_found',
      'upload_not_checked',
      'file_threat_blocked',
    ]);
    expect(ERROR_STATUS.file_refused).toBe(415);

    const envelope = { error: { code: 'not_found', message: 'No route', requestId: 'abc' } };
    expect(errorEnvelopeSchema.parse(envelope)).toEqual(envelope);
    expect(
      errorEnvelopeSchema.safeParse({ error: { code: 'not_found', message: 'x' } }).success,
    ).toBe(false);
  });
  it('the AI error codes', () => {
    const ai = {
      ai_unavailable: 404,
      ai_ollama_not_running: 409,
      ai_model_missing: 409,
      ai_off: 409,
      ai_nothing_to_say: 409,
      ai_draft_waiting: 409,
      ai_draft_not_waiting: 409,
      ai_setting_changed: 409,
    };
    // ai-drafts appends its codes, in this order, after cui-and-open's.
    const start = ERROR_CODES.indexOf('ai_unavailable');
    expect(ERROR_CODES[start - 1]).toBe('cui_files_unavailable');
    expect(ERROR_CODES.slice(start, start + Object.keys(ai).length)).toEqual(Object.keys(ai));
    const status: Record<string, number | undefined> = ERROR_STATUS;
    for (const [code, expected] of Object.entries(ai)) expect(status[code], code).toBe(expected);
  });

  it('the virus check error codes', () => {
    const scan = {
      upload_threat_found: 422,
      upload_not_checked: 409,
      file_threat_blocked: 409,
    };
    // The scan sprint appends its three codes last, in this order, after ai-drafts'.
    expect(ERROR_CODES.slice(-Object.keys(scan).length)).toEqual(Object.keys(scan));
    expect(ERROR_CODES.at(-Object.keys(scan).length - 1)).toBe('ai_setting_changed');
    const status: Record<string, number | undefined> = ERROR_STATUS;
    for (const [code, expected] of Object.entries(scan)) expect(status[code], code).toBe(expected);
  });
});
