import type { MatrixEntry } from '../security/route-matrix';

const INSTALL_WIDE = { notApplicable: 'one install-wide ops setting, not an assessment’s row' };

/** The access matrix's entries for `registerAiRoutes`' routes, spread into `ROUTE_MATRIX`. */
export const AI_ROUTE_MATRIX: Readonly<Record<string, MatrixEntry>> = {
  // The AI drafts setting and what it says about Ollama: any signed-in user (the SSP page asks).
  'GET /api/ops/ai': {
    access: 'session',
    sample: { url: '/api/ops/ai' },
    idor: INSTALL_WIDE,
  },
  // Changing it: admins, and only on an installed Rampart (elsewhere 404 `ai_unavailable`, after
  // the role and the body are checked). The sample turns AI off, which never contacts Ollama.
  'PUT /api/ops/ai': {
    access: 'admin',
    sample: { url: '/api/ops/ai', body: { on: false } },
    idor: INSTALL_WIDE,
  },
  // Exactly what a draft would send for a requirement of the active assessment: any signed-in
  // user, with AI on or off.
  'GET /api/ops/ai/preview/:requirementId': {
    access: 'session',
    sample: { url: '/api/ops/ai/preview/AC.L2-3.1.1' },
    idor: {
      notApplicable:
        'catalog ids are the same for every assessment; the prompt is the active one’s',
    },
  },
};
