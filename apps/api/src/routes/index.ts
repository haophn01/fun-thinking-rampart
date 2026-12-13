import cookie from '@fastify/cookie';
import type { FastifyInstance } from 'fastify';
import type { AppDb } from '../db';
import type { FileStore } from '../../storage';
import { registerDraftJobs } from '../ai/jobs';
import type { OllamaClient } from '../ai/ollama';
import type { Config } from '../config';
import { registerAssessmentRoutes } from '../assessment/routes';
import { registerAuditRoutes } from '../audit/list';
import { registerGuard } from '../auth/guard';
import { registerMfaRoutes } from '../auth/mfa/routes';
import { registerAuthRoutes } from '../auth/routes';
import { registerSessionRoutes } from '../auth/session-routes';
import { registerEvidenceRoutes } from '../evidence/routes';
import { registerPoamRoutes } from '../poam/routes';
import { registerPolicyRoutes } from '../policies/routes';
import { registerOpsRoutes } from '../ops/routes';
import type { OpsRunners } from '../ops/runners';
import type { OpsMachine } from '../ops/status';
import { markGuardedScope } from '../security/route-table';
import type { DerivedKeys } from '../security/secrets';
import type { AntivirusInfo, Scanner } from '../uploads/scan';
import { registerSettingsRoutes } from '../settings/routes';
import { registerSspDataRoutes } from '../ssp-data/routes';
import { registerSspRoutes } from '../ssp/routes';
import { registerSystemProfileRoutes } from '../system-profile/routes';
import { registerUserRoutes } from '../users/routes';

/** What every api route needs. */
export interface ApiDeps {
  /** The loaded settings: hosted mode picks the session cookie, for one. */
  config: Config;
  db: AppDb;
  /** Derived from the master key: never log them. */
  keys: DerivedKeys;
  /** The app clock: every expiry, lockout, audit `at` and "today" comes from it. */
  now: () => Date;
  /** Evidence and policy files, content-addressed by SHA-256. */
  store: FileStore;
  /** The PC the status page checks (its OS and its probe); tests pass a fake one. */
  machine: OpsMachine;
  /**
   * What the ops api runs outside itself: the backup engine, the restore task and the update
   * feed, and whether the app runs the backup schedule. Tests pass fakes that record calls.
   */
  ops: OpsRunners;
  /**
   * Ollama on this PC. It opens no connection until it is called, and only the AI parts call it,
   * and only while AI drafts are on (or being turned on). Tests pass a fake.
   */
  ollama: OllamaClient;
  /**
   * Asks this PC's antivirus about an upload's bytes, through AMSI (uploads/scan.ts). Nothing
   * loads until the first scan. Tests get the harness's fake.
   */
  scanner: Scanner;
  /** What Windows says about this PC's antivirus. Never rejects. Tests get a settable stub. */
  antivirus: AntivirusInfo;
}

/**
 * Registers the session-guarded api in its own encapsulated plugin. The guard denies by default:
 * a route here needs a signed-in user unless it sets `config: { public: true }`, and every write
 * on a session needs the CSRF header. Health and test-only routes on the root stay unguarded.
 */
export function registerApiRoutes(app: FastifyInstance, deps: ApiDeps): void {
  void app.register(async (api) => {
    // Before any route here, so the route table lists each of them as guarded.
    markGuardedScope(api);
    // Loaded first, so `request.cookies` is set before the guard's hook reads it.
    await api.register(cookie);
    registerGuard(api, deps);
    registerAuthRoutes(api, deps);
    registerSessionRoutes(api, deps);
    registerMfaRoutes(api, deps);
    registerUserRoutes(api, deps);
    registerSettingsRoutes(api, deps);
    registerAuditRoutes(api, deps);
    registerAssessmentRoutes(api, deps);
    registerPoamRoutes(api, deps);
    registerEvidenceRoutes(api, deps);
    registerPolicyRoutes(api, deps);
    registerSystemProfileRoutes(api, deps);
    registerSspRoutes(api, deps);
    registerSspDataRoutes(api, deps);
    registerOpsRoutes(api, deps);
    // Not a route: the AI draft jobs start once the app is ready and stop when it closes.
    registerDraftJobs(api, deps);
  });
}
