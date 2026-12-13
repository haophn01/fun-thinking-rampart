import { describe, expect, it } from 'vitest';
import {
  ANTIVIRUS_SAMPLE_WARNING,
  BLOCKED_FILES_URL,
  BLOCKED_TEXT,
  FILE_CHECK_URL,
  FILE_SCAN_NOT_CHECKED,
  NOT_CHECKED_TEXT,
  REFUSED_NEXT_STEPS,
  REFUSED_PLACES,
  REFUSED_UPLOADS_URL,
  SCAN_STAMPS,
  SCAN_STATES,
  THREAT_REFUSED_TEXT,
  UNCHECKED_REFUSED_TEXT,
  UPLOAD_MAX_BYTES,
  UPLOAD_STEPS,
  VIRUS_CHECK_DEFAULT,
  VIRUS_CHECK_URL,
  bannedWordsIn,
  blockedFileSchema,
  blockedFilesResponseSchema,
  fileCheckLastPassSchema,
  fileCheckStateSchema,
  fileScanViewSchema,
  refusedUploadReviewedUrl,
  refusedUploadResponseSchema,
  refusedUploadSchema,
  refusedUploadsResponseSchema,
  uploadThreatFoundDetailsSchema,
  virusCheckFromStored,
  virusCheckRequestSchema,
  virusCheckResponseSchema,
} from './index';

const AT = '2026-12-12T10:00:00.000Z';
const LATER = '2026-12-12T10:05:00.000Z';
const SHA = 'a'.repeat(64);
const ID = '7d2f1c3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f';
const ADA = { id: 'u-1', displayName: 'Ada Admin' };

/** Every value `schema` refuses, by its JSON, so a failure names the case. */
function refusals(
  schema: { safeParse(value: unknown): { success: boolean } },
  values: unknown[],
): string[] {
  return values.filter((value) => schema.safeParse(value).success).map((v) => JSON.stringify(v));
}

describe('virus check contract', () => {
  it('the virus check shapes', () => {
    expect(SCAN_STATES).toEqual(['clean', 'not_checked', 'threat']);
    expect(REFUSED_PLACES).toEqual(['evidence', 'policy']);

    // A file's scan, as a version shows it. A file with no record reads as not checked.
    const clean = { state: 'clean', antivirus: 'Norton 360', threat: null, checkedAt: AT };
    const threat = {
      state: 'threat',
      antivirus: 'Windows Security',
      threat: 'Malware found',
      checkedAt: AT,
    };
    const unnamed = { ...clean, antivirus: null };
    for (const view of [clean, threat, unnamed, FILE_SCAN_NOT_CHECKED]) {
      expect(fileScanViewSchema.parse(view)).toEqual(view);
    }
    expect(FILE_SCAN_NOT_CHECKED).toEqual({
      state: 'not_checked',
      antivirus: null,
      threat: null,
      checkedAt: null,
    });
    // A not-checked file that was tried keeps when.
    expect(fileScanViewSchema.parse({ ...FILE_SCAN_NOT_CHECKED, checkedAt: AT }).checkedAt).toBe(
      AT,
    );
    // The longest names fit; one more character doesn't.
    expect(fileScanViewSchema.safeParse({ ...threat, threat: 'x'.repeat(200) }).success).toBe(true);
    expect(fileScanViewSchema.safeParse({ ...threat, antivirus: 'x'.repeat(500) }).success).toBe(
      true,
    );
    expect(
      refusals(fileScanViewSchema, [
        // A threat names its threat; nothing else does.
        { ...threat, threat: null },
        { ...threat, threat: '' },
        { ...clean, threat: 'Malware found' },
        { ...FILE_SCAN_NOT_CHECKED, threat: 'Malware found' },
        // A clean or threat answer says when.
        { ...clean, checkedAt: null },
        { ...threat, checkedAt: null },
        { ...clean, state: 'infected' },
        { ...clean, antivirus: '' },
        { ...threat, threat: 'x'.repeat(201) },
        { ...clean, antivirus: 'x'.repeat(501) },
        { ...clean, checkedAt: 'today' },
        null,
      ]),
    ).toEqual([]);

    // A refused upload, as the review list shows it: never the bytes.
    const refused = {
      id: ID,
      fileName: 'invoice.pdf',
      sha256: SHA,
      size: 1,
      threat: 'EICAR test file',
      antivirus: null,
      place: 'evidence',
      itemId: ID,
      itemTitle: 'Access policy',
      uploadedBy: ADA,
      uploadedAt: AT,
      reviewedAt: null,
      reviewedBy: null,
    };
    const reviewed = { ...refused, place: 'policy', reviewedAt: LATER, reviewedBy: ADA };
    for (const upload of [refused, reviewed, { ...refused, size: UPLOAD_MAX_BYTES }]) {
      expect(refusedUploadSchema.parse(upload)).toEqual(upload);
    }
    expect(refusedUploadsResponseSchema.parse({ uploads: [] })).toEqual({ uploads: [] });
    expect(
      refusedUploadsResponseSchema.parse({ uploads: [refused, reviewed] }).uploads,
    ).toHaveLength(2);
    expect(refusedUploadResponseSchema.parse({ upload: reviewed })).toEqual({ upload: reviewed });
    expect(
      refusals(refusedUploadSchema, [
        { ...refused, size: 0 },
        { ...refused, size: UPLOAD_MAX_BYTES + 1 },
        { ...refused, size: 1.5 },
        { ...refused, sha256: 'a'.repeat(63) },
        { ...refused, sha256: 'a'.repeat(65) },
        { ...refused, sha256: 'A'.repeat(64) },
        { ...refused, place: 'ssp' },
        { ...refused, place: 'Evidence' },
        { ...refused, threat: '' },
        { ...refused, threat: null },
        { ...refused, fileName: '' },
        { ...refused, fileName: 'a/b.pdf' },
        { ...refused, id: 'not-a-uuid' },
        // Reviewed means both who and when, or neither.
        { ...refused, reviewedAt: LATER },
        { ...refused, reviewedBy: ADA },
        { ...refused, uploadedBy: null },
        { ...refused, bytes: 'JVBERi0=' },
      ]),
    ).toEqual([]);
    expect(
      refusedUploadsResponseSchema.safeParse({ uploads: [{ ...refused, size: 0 }] }).success,
    ).toBe(false);

    // A stored file the antivirus later found a threat in, with every place it is used.
    const use = {
      place: 'policy',
      itemId: ID,
      itemTitle: 'Access policy',
      version: 2,
      fileName: 'policy.docx',
    };
    const blocked = {
      sha256: SHA,
      threat: 'Malware found',
      antivirus: 'Norton 360',
      checkedAt: AT,
      uses: [use, { ...use, place: 'evidence', version: 1 }],
    };
    expect(blockedFileSchema.parse(blocked)).toEqual(blocked);
    expect(blockedFileSchema.parse({ ...blocked, uses: [], antivirus: null }).uses).toEqual([]);
    expect(blockedFilesResponseSchema.parse({ files: [blocked] })).toEqual({ files: [blocked] });
    expect(blockedFilesResponseSchema.parse({ files: [] })).toEqual({ files: [] });
    expect(
      refusals(blockedFileSchema, [
        { ...blocked, threat: '' },
        { ...blocked, threat: null },
        { ...blocked, sha256: 'a'.repeat(63) },
        { ...blocked, sha256: 'F'.repeat(64) },
        { ...blocked, checkedAt: null },
        { ...blocked, uses: [{ ...use, place: 'ssp' }] },
        { ...blocked, uses: [{ ...use, version: 0 }] },
      ]),
    ).toEqual([]);

    // The re-check: whether one runs, and the last pass, or null before the first.
    const lastPass = {
      startedAt: AT,
      finishedAt: LATER,
      checked: 4,
      clean: 1,
      threats: 1,
      notChecked: 1,
      missing: 1,
      by: 'u-1',
    };
    for (const state of [
      { running: false, lastPass: null },
      { running: true, lastPass },
      { running: false, lastPass: { ...lastPass, by: null } },
      {
        running: false,
        lastPass: {
          ...lastPass,
          finishedAt: AT,
          checked: 0,
          clean: 0,
          threats: 0,
          notChecked: 0,
          missing: 0,
        },
      },
    ]) {
      expect(fileCheckStateSchema.parse(state)).toEqual(state);
    }
    expect(
      refusals(fileCheckLastPassSchema, [
        { ...lastPass, checked: -1 },
        { ...lastPass, threats: 0.5 },
        { ...lastPass, finishedAt: AT, startedAt: LATER },
        { ...lastPass, by: '' },
        { ...lastPass, startedAt: 'yesterday' },
      ]),
    ).toEqual([]);
    expect(refusals(fileCheckStateSchema, [{ running: false }, { lastPass: null }])).toEqual([]);

    // 422 `upload_threat_found` says which threat, and the fingerprint.
    const details = { threat: 'Malware found', sha256: SHA };
    expect(uploadThreatFoundDetailsSchema.parse(details)).toEqual(details);
    expect(
      refusals(uploadThreatFoundDetailsSchema, [
        { ...details, threat: '' },
        { ...details, sha256: 'A'.repeat(64) },
        { threat: 'Malware found' },
      ]),
    ).toEqual([]);

    // The addresses.
    expect(VIRUS_CHECK_URL).toBe('/api/ops/virus-check');
    expect(REFUSED_UPLOADS_URL).toBe('/api/ops/refused-uploads');
    expect(refusedUploadReviewedUrl(ID)).toBe(`/api/ops/refused-uploads/${ID}/reviewed`);
    expect(BLOCKED_FILES_URL).toBe('/api/ops/blocked-files');
    expect(FILE_CHECK_URL).toBe('/api/ops/files/check');
  });

  it('the virus check setting', () => {
    // PUT's body: exactly one boolean.
    for (const body of [{ refuseUnavailable: true }, { refuseUnavailable: false }]) {
      expect(virusCheckRequestSchema.parse(body)).toEqual(body);
    }
    expect(
      refusals(virusCheckRequestSchema, [
        {},
        { refuseUnavailable: true, extra: 1 },
        { refuseUnavailable: true, changedAt: AT },
        { refuseUnavailable: 'true' },
        { refuseUnavailable: 1 },
        { refuseUnavailable: null },
        null,
      ]),
    ).toEqual([]);

    // GET's answer, and what a stored value reads as. No row, or an unreadable one, is off.
    expect(VIRUS_CHECK_DEFAULT).toEqual({ refuseUnavailable: false, changedAt: null });
    expect(virusCheckResponseSchema.parse(VIRUS_CHECK_DEFAULT)).toEqual(VIRUS_CHECK_DEFAULT);
    for (const stored of [
      undefined,
      null,
      {},
      { refuseUnavailable: 'yes', changedAt: AT, changedBy: 'u-1' },
      { refuseUnavailable: true, changedAt: AT },
      { refuseUnavailable: true, changedAt: 'today', changedBy: 'u-1' },
    ]) {
      expect(virusCheckFromStored(stored), JSON.stringify(stored)).toEqual(VIRUS_CHECK_DEFAULT);
    }
    expect(
      virusCheckFromStored({ refuseUnavailable: true, changedAt: AT, changedBy: 'u-1' }),
    ).toEqual({ refuseUnavailable: true, changedAt: AT });
    expect(
      virusCheckFromStored({ refuseUnavailable: false, changedAt: AT, changedBy: 'u-1' }),
    ).toEqual({ refuseUnavailable: false, changedAt: AT });
    // The default is never changed by a reader.
    expect(Object.isFrozen(VIRUS_CHECK_DEFAULT)).toBe(true);
    expect(refusals(virusCheckResponseSchema, [{ refuseUnavailable: true }, {}])).toEqual([]);
  });

  it('the virus check words are plain', () => {
    expect(UPLOAD_STEPS).toEqual(['Upload', 'Virus check', 'Saved']);
    expect(SCAN_STAMPS).toEqual({
      clean: 'SCANNED · CLEAN',
      threat: 'REFUSED · THREAT FOUND',
      not_checked: 'NOT CHECKED',
      blocked: 'BLOCKED · THREAT FOUND',
    });
    expect(THREAT_REFUSED_TEXT('invoice.pdf')).toBe(
      "Your antivirus found a threat in invoice.pdf, so Rampart didn't save it. The Audit log records it.",
    );
    expect(NOT_CHECKED_TEXT).toBe(
      "Saved, but no antivirus on this computer answered, so it wasn't checked for viruses.",
    );
    expect(UNCHECKED_REFUSED_TEXT).toBe(
      "No antivirus on this computer answered, and an admin chose to refuse files that can't be checked, so Rampart didn't save it.",
    );
    expect(BLOCKED_TEXT).toBe(
      'Your antivirus later found a threat in this file, so nobody can download it. An admin can see it under Settings › Virus check.',
    );
    expect(ANTIVIRUS_SAMPLE_WARNING).toBe(
      'Windows Security is set to send every sample file to Microsoft. If you keep CUI on this computer, set it to send none automatically.',
    );
    // The next steps: no copy kept, where to look, and that the PC's antivirus decides.
    const steps = REFUSED_NEXT_STEPS.join(' ');
    expect(REFUSED_NEXT_STEPS.length).toBeGreaterThan(0);
    expect(steps).toMatch(/kept no copy/);
    expect(steps).toMatch(/Windows Security › Virus & threat protection › Protection history/);
    expect(steps).toMatch(/Norton: Security History/);
    expect(steps).toMatch(/Your antivirus decides what happens to the file/);

    for (const text of [
      ...UPLOAD_STEPS,
      ...Object.values(SCAN_STAMPS),
      THREAT_REFUSED_TEXT('invoice.pdf'),
      NOT_CHECKED_TEXT,
      UNCHECKED_REFUSED_TEXT,
      BLOCKED_TEXT,
      ANTIVIRUS_SAMPLE_WARNING,
      ...REFUSED_NEXT_STEPS,
    ]) {
      expect(text.trim(), text).not.toBe('');
      expect(bannedWordsIn(text), text).toEqual([]);
    }
  });
});
