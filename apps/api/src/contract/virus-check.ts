import { z } from 'zod';
import { userRefSchema } from './common';
import { UPLOAD_MAX_BYTES, fileNameSchema, sha256Schema } from './files';

// The virus check (sprint scan): every upload is checked by the antivirus this PC already has,
// through Windows' antimalware scan interface, before it is stored. Rampart only asks; it never
// starts, stops or changes any antivirus, keeps no copy of a refused file and has no "release".
// The shapes, addresses and words the api and the web share live here; the setting and the last
// re-check are stored as `ops_settings` (`opsSettingSchemas.virusCheck` and `fileCheck`).

// ---------- addresses ----------

/** `GET` and `PUT` (admin) of the virus check setting. */
export const VIRUS_CHECK_URL = '/api/ops/virus-check';
/** `GET` (admin): every refused upload, newest first. */
export const REFUSED_UPLOADS_URL = '/api/ops/refused-uploads';
/** `POST` (admin): marks one refused upload reviewed. */
export const refusedUploadReviewedUrl = (id: string): string =>
  `${REFUSED_UPLOADS_URL}/${encodeURIComponent(id)}/reviewed`;
/** `GET` (admin): the stored files whose download is blocked. */
export const BLOCKED_FILES_URL = '/api/ops/blocked-files';
/** `POST` (admin) starts "Check all files now"; `GET` says whether one runs and the last pass. */
export const FILE_CHECK_URL = '/api/ops/files/check';

// ---------- a stored file's scan ----------

/** A stored file's last answer: no row (or no answer yet) reads as `not_checked`. */
export const SCAN_STATES = ['clean', 'not_checked', 'threat'] as const;
export type ScanState = (typeof SCAN_STATES)[number];

/** The antivirus that answered, as Windows names it (several are joined with ", "). */
export const antivirusNameSchema = z.string().min(1).max(500);
/** What the antivirus called the threat. AMSI gives no name, so it is never invented. */
export const threatNameSchema = z.string().min(1).max(200);

/**
 * A stored file's scan as a file version shows it (`fileVersionSchema.scan`). A threat names its
 * threat and nothing else does; a clean or threat answer says when; a file never checked has
 * every field null.
 */
export const fileScanViewSchema = z
  .object({
    state: z.enum(SCAN_STATES),
    antivirus: antivirusNameSchema.nullable(),
    threat: threatNameSchema.nullable(),
    checkedAt: z.iso.datetime().nullable(),
  })
  .superRefine((view, ctx) => {
    if ((view.state === 'threat') !== (view.threat !== null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['threat'],
        message: 'a threat names its threat, and only a threat does',
      });
    }
    if (view.state !== 'not_checked' && view.checkedAt === null) {
      ctx.addIssue({ code: 'custom', path: ['checkedAt'], message: 'an answer says when' });
    }
  });
export type FileScanView = z.infer<typeof fileScanViewSchema>;

/** The scan of a file with no record: not checked, nothing known. */
export const FILE_SCAN_NOT_CHECKED: Readonly<FileScanView> = Object.freeze({
  state: 'not_checked',
  antivirus: null,
  threat: null,
  checkedAt: null,
});

// ---------- refused uploads ----------

/** Where a refused upload was going. CUI references hold no file, so they are never scanned. */
export const REFUSED_PLACES = ['evidence', 'policy'] as const;
export type RefusedPlace = (typeof REFUSED_PLACES)[number];

/**
 * One refused upload, as the admin's review list shows it: never the file's bytes. Reviewed means
 * both who and when, or neither.
 */
export const refusedUploadSchema = z
  .strictObject({
    id: z.uuid(),
    fileName: fileNameSchema,
    sha256: sha256Schema,
    size: z.number().int().min(1).max(UPLOAD_MAX_BYTES),
    threat: threatNameSchema,
    antivirus: antivirusNameSchema.nullable(),
    place: z.enum(REFUSED_PLACES),
    itemId: z.string().min(1),
    itemTitle: z.string(),
    uploadedBy: userRefSchema,
    uploadedAt: z.iso.datetime(),
    reviewedAt: z.iso.datetime().nullable(),
    reviewedBy: userRefSchema.nullable(),
  })
  .refine((upload) => (upload.reviewedAt === null) === (upload.reviewedBy === null), {
    message: 'reviewed means both who and when, or neither',
    path: ['reviewedBy'],
  });
export type RefusedUpload = z.infer<typeof refusedUploadSchema>;

/** `GET /api/ops/refused-uploads`: newest first. */
export const refusedUploadsResponseSchema = z.object({ uploads: z.array(refusedUploadSchema) });
export type RefusedUploadsResponse = z.infer<typeof refusedUploadsResponseSchema>;

/** `POST /api/ops/refused-uploads/:id/reviewed`: the upload as it now stands. */
export const refusedUploadResponseSchema = z.object({ upload: refusedUploadSchema });
export type RefusedUploadResponse = z.infer<typeof refusedUploadResponseSchema>;

/** `details` of 422 `upload_threat_found`: the threat, and the file's fingerprint. */
export const uploadThreatFoundDetailsSchema = z.object({
  threat: threatNameSchema,
  sha256: sha256Schema,
});
export type UploadThreatFoundDetails = z.infer<typeof uploadThreatFoundDetailsSchema>;

// ---------- blocked files ----------

/** One version that uses a stored file. */
export const storedFileUseSchema = z.object({
  place: z.enum(REFUSED_PLACES),
  itemId: z.string().min(1),
  itemTitle: z.string(),
  version: z.number().int().min(1),
  fileName: z.string(),
});
export type StoredFileUse = z.infer<typeof storedFileUseSchema>;

/** A stored file the PC's antivirus later found a threat in: nobody can download it. */
export const blockedFileSchema = z.object({
  sha256: sha256Schema,
  threat: threatNameSchema,
  antivirus: antivirusNameSchema.nullable(),
  checkedAt: z.iso.datetime(),
  uses: z.array(storedFileUseSchema),
});
export type BlockedFile = z.infer<typeof blockedFileSchema>;

/** `GET /api/ops/blocked-files`. */
export const blockedFilesResponseSchema = z.object({ files: z.array(blockedFileSchema) });
export type BlockedFilesResponse = z.infer<typeof blockedFilesResponseSchema>;

// ---------- the re-check of stored files ----------

const countSchema = z.number().int().min(0);

/**
 * The last re-check pass: when, how many files it read and what each answered, and who started
 * it (`by` is null for the night pass; it is never left out).
 */
export const fileCheckLastPassSchema = z
  .object({
    startedAt: z.iso.datetime(),
    finishedAt: z.iso.datetime(),
    checked: countSchema,
    clean: countSchema,
    threats: countSchema,
    notChecked: countSchema,
    missing: countSchema,
    by: z.string().min(1).max(64).nullable(),
  })
  .refine((pass) => Date.parse(pass.finishedAt) >= Date.parse(pass.startedAt), {
    message: 'a pass finishes after it starts',
    path: ['finishedAt'],
  });
export type FileCheckLastPass = z.infer<typeof fileCheckLastPassSchema>;

/** The last pass as stored (`ops_settings` key `fileCheck`). */
export const fileCheckSettingSchema = z.object({ lastPass: fileCheckLastPassSchema });
export type FileCheckSetting = z.infer<typeof fileCheckSettingSchema>;

/** `GET` and `POST` (202) `/api/ops/files/check`: whether a pass runs, and the last one. */
export const fileCheckStateSchema = z.object({
  running: z.boolean(),
  lastPass: fileCheckLastPassSchema.nullable(),
});
export type FileCheckState = z.infer<typeof fileCheckStateSchema>;

// ---------- the setting ----------

/**
 * "Refuse uploads when no antivirus can check them", as stored (`ops_settings` key `virusCheck`):
 * the value, when it last changed and who changed it.
 */
export const virusCheckSettingSchema = z.object({
  refuseUnavailable: z.boolean(),
  changedAt: z.iso.datetime(),
  changedBy: z.string().min(1).max(64),
});
export type VirusCheckSetting = z.infer<typeof virusCheckSettingSchema>;

/** `GET /api/ops/virus-check`, and `PUT`'s answer. `changedAt` is null while never set. */
export const virusCheckResponseSchema = z.object({
  refuseUnavailable: z.boolean(),
  changedAt: z.iso.datetime().nullable(),
});
export type VirusCheckResponse = z.infer<typeof virusCheckResponseSchema>;

/** `PUT /api/ops/virus-check` (admin): exactly the one switch. */
export const virusCheckRequestSchema = z.strictObject({ refuseUnavailable: z.boolean() });
export type VirusCheckRequest = z.infer<typeof virusCheckRequestSchema>;

/** The setting with no row, or an unreadable one: off (uploads no antivirus checked are kept). */
export const VIRUS_CHECK_DEFAULT: Readonly<VirusCheckResponse> = Object.freeze({
  refuseUnavailable: false,
  changedAt: null,
});

/** What a stored value reads as: its own value when it parses, otherwise `VIRUS_CHECK_DEFAULT`. */
export function virusCheckFromStored(stored: unknown): VirusCheckResponse {
  const parsed = virusCheckSettingSchema.safeParse(stored);
  if (!parsed.success) return { ...VIRUS_CHECK_DEFAULT };
  return { refuseUnavailable: parsed.data.refuseUnavailable, changedAt: parsed.data.changedAt };
}

// ---------- words ----------

/** The inspection stamps an upload or a stored file ends on. */
export const SCAN_STAMPS = {
  clean: 'SCANNED · CLEAN',
  threat: 'REFUSED · THREAT FOUND',
  not_checked: 'NOT CHECKED',
  blocked: 'BLOCKED · THREAT FOUND',
} as const;

/** The upload tracker's three steps, in order. */
export const UPLOAD_STEPS = ['Upload', 'Virus check', 'Saved'] as const;

/** Told to the uploader when the antivirus found a threat in `fileName`. */
export const THREAT_REFUSED_TEXT = (fileName: string): string =>
  `Your antivirus found a threat in ${fileName}, so Rampart didn't save it. The Audit log records it.`;

/** Told when a file was stored but no antivirus answered. */
export const NOT_CHECKED_TEXT =
  "Saved, but no antivirus on this computer answered, so it wasn't checked for viruses.";

/** Told when no antivirus answered and the setting refuses files that can't be checked. */
export const UNCHECKED_REFUSED_TEXT =
  "No antivirus on this computer answered, and an admin chose to refuse files that can't be checked, so Rampart didn't save it.";

/** Shown on a stored file whose download is blocked. */
export const BLOCKED_TEXT =
  'Your antivirus later found a threat in this file, so nobody can download it. An admin can see it under Settings › Virus check.';

/**
 * What to do next about a refused upload, one sentence each: Rampart kept no copy, where the PC's
 * own antivirus shows what it did, and that the antivirus decides.
 */
export const REFUSED_NEXT_STEPS: readonly string[] = [
  'Rampart kept no copy of this file.',
  "To see what your antivirus did with it, open Windows Security › Virus & threat protection › Protection history, or your own antivirus's history (Norton: Security History).",
  'Your antivirus decides what happens to the file.',
];

/** The Status page's warning when Windows Security sends every sample to Microsoft. */
export const ANTIVIRUS_SAMPLE_WARNING =
  'Windows Security is set to send every sample file to Microsoft. If you keep CUI on this computer, set it to send none automatically.';
