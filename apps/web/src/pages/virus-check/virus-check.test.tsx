import {
  BLOCKED_FILES_URL,
  REFUSED_NEXT_STEPS,
  REFUSED_UPLOADS_URL,
  SCAN_STAMPS,
  VIRUS_CHECK_URL,
  bannedWordsIn,
  refusedUploadReviewedUrl,
  type BlockedFile,
  type RefusedUpload,
} from '@rampart/api/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';

vi.setConfig({ testTimeout: 20_000 });

interface Call {
  method: string;
  path: string;
  body: unknown;
}
type Handler = (call: Call) => Response | Promise<Response>;

function json(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

function failure(status: number, code: string) {
  return json(status, { error: { code, message: code, requestId: 'r' } });
}

const AT = '2026-12-04T10:00:00.000Z';
const LATER = '2026-12-05T15:30:00.000Z';
const ADMIN = { id: 'u-1', email: 'ada@example.com', displayName: 'Ada Admin', role: 'admin' };
const CONTRIBUTOR = {
  id: 'u-2',
  email: 'cy@example.com',
  displayName: 'Cy Contributor',
  role: 'contributor',
};

const SHA_A = 'a1'.repeat(32);
const SHA_B = 'b2'.repeat(32);
const SHA_C = 'c3'.repeat(32);
const SHA_D = 'd4'.repeat(32);

/** Waiting for review: an evidence item that still exists, found by a named antivirus. */
const WAITING: RefusedUpload = {
  id: '00000000-0000-4000-8000-000000000001',
  fileName: 'boundary-export-march.xlsx',
  sha256: SHA_A,
  size: 4096,
  threat: 'Malware found',
  antivirus: 'Norton 360',
  place: 'evidence',
  itemId: 'ev-1',
  itemTitle: 'Boundary protection export',
  uploadedBy: { id: 'u-2', displayName: 'Cy Contributor' },
  uploadedAt: AT,
  reviewedAt: null,
  reviewedBy: null,
};

/** Already reviewed: a policy that is gone, and no antivirus name. */
const REVIEWED: RefusedUpload = {
  id: '00000000-0000-4000-8000-000000000002',
  fileName: 'access-policy.docx',
  sha256: SHA_B,
  size: 1,
  threat: "Blocked by your antivirus's policy",
  antivirus: null,
  place: 'policy',
  itemId: 'po-9',
  itemTitle: '',
  uploadedBy: { id: 'u-1', displayName: 'Ada Admin' },
  uploadedAt: AT,
  reviewedAt: LATER,
  reviewedBy: { id: 'u-1', displayName: 'Ada Admin' },
};

const BLOCKED: BlockedFile = {
  sha256: SHA_C,
  threat: 'Malware found',
  antivirus: 'Windows Security',
  checkedAt: LATER,
  uses: [
    {
      place: 'evidence',
      itemId: 'ev-2',
      itemTitle: 'Scan of visitor log',
      version: 3,
      fileName: 'visitors.pdf',
    },
    {
      place: 'policy',
      itemId: 'po-1',
      itemTitle: 'Media protection policy',
      version: 1,
      fileName: 'media.pdf',
    },
    { place: 'policy', itemId: 'po-7', itemTitle: '', version: 2, fileName: 'old-media.pdf' },
  ],
};

/** A blocked file no version uses any more, with no antivirus name. */
const UNUSED: BlockedFile = {
  sha256: SHA_D,
  threat: "Blocked by your antivirus's policy",
  antivirus: null,
  checkedAt: LATER,
  uses: [],
};

function fakeApi(user: unknown, routes: Record<string, Handler>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const call: Call = {
        method: init.method ?? 'GET',
        path: input.split('?')[0] ?? '',
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      };
      calls.push(call);
      const handler =
        routes[`${call.method} ${call.path}`] ??
        (call.path === '/api/session'
          ? () => json(200, { setupRequired: false, user, csrfToken: 'csrf-1', signInNotice: null })
          : call.path === '/api/health'
            ? () => json(200, { status: 'ok', db: 'ok' })
            : call.path === '/api/ops/wizard'
              ? () => json(200, { required: false, steps: [], finishedAt: null })
              : call.path === '/api/audit'
                ? () => json(200, { events: [], nextBefore: null })
                : call.path === '/api/users'
                  ? () => json(200, { users: [] })
                  : () => failure(404, 'not_found'));
      return Promise.resolve(handler(call));
    }),
  );
  return {
    sent: (key: string) => calls.filter((c) => `${c.method} ${c.path}` === key),
    paths: () => calls.map((c) => c.path),
  };
}

/** The review screen's two lists, answered as given. */
function lists(uploads: RefusedUpload[], files: BlockedFile[]): Record<string, Handler> {
  return {
    [`GET ${REFUSED_UPLOADS_URL}`]: () => json(200, { uploads }),
    [`GET ${BLOCKED_FILES_URL}`]: () => json(200, { files }),
  };
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthedApp />
    </MemoryRouter>,
  );
}

async function openPage() {
  const view = renderAt('/settings/virus-check');
  await screen.findByRole('heading', { level: 1, name: 'Virus check' });
  return view;
}

const region = (name: RegExp) => screen.getByRole('region', { name });
const refusedRows = () => within(region(/Refused uploads/)).getAllByRole('article');
const blockedRows = () => within(region(/Blocked stored files/)).getAllByRole('article');

/** The page's words as a reader sees them, without "Details for your IT helper". */
function mainText(root: HTMLElement): string {
  const clone = root.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[hidden]').forEach((node) => {
    node.remove();
  });
  const ask = [...clone.querySelectorAll('button')].find((button) =>
    button.textContent.startsWith('Details for your IT helper'),
  );
  ask?.closest('div')?.remove();
  return clone.textContent;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('who sees Virus check', () => {
  it('an admin sees the section and turns refusing on, then off', async () => {
    const user = userEvent.setup();
    let refuse = false;
    const api = fakeApi(ADMIN, {
      [`GET ${VIRUS_CHECK_URL}`]: () => json(200, { refuseUnavailable: refuse, changedAt: null }),
      [`PUT ${VIRUS_CHECK_URL}`]: (call) => {
        refuse = (call.body as { refuseUnavailable: boolean }).refuseUnavailable;
        return json(200, { refuseUnavailable: refuse, changedAt: AT });
      },
    });
    renderAt('/settings');
    const panel = within(await screen.findByRole('region', { name: /Virus check/ }));
    const box = await panel.findByRole('checkbox', { name: /Refuse files no antivirus can check/ });
    expect(box).not.toBeChecked();

    await user.click(box);
    await waitFor(() => {
      expect(api.sent(`PUT ${VIRUS_CHECK_URL}`)).toHaveLength(1);
    });
    expect(api.sent(`PUT ${VIRUS_CHECK_URL}`)[0]?.body).toEqual({ refuseUnavailable: true });
    expect(await panel.findByText('Saved ✓')).toBeVisible();
    expect(box).toBeChecked();

    await user.click(box);
    await waitFor(() => {
      expect(api.sent(`PUT ${VIRUS_CHECK_URL}`)).toHaveLength(2);
    });
    expect(api.sent(`PUT ${VIRUS_CHECK_URL}`)[1]?.body).toEqual({ refuseUnavailable: false });
    await waitFor(() => {
      expect(box).not.toBeChecked();
    });

    // The link goes to the review screen.
    expect(panel.getByRole('link', { name: /refused uploads and blocked files/i })).toHaveAttribute(
      'href',
      '/settings/virus-check',
    );
  });

  it('the section shows the setting as stored, and sends one request at a time', async () => {
    const user = userEvent.setup();
    let release: (() => void) | undefined;
    const api = fakeApi(ADMIN, {
      [`GET ${VIRUS_CHECK_URL}`]: () => json(200, { refuseUnavailable: true, changedAt: AT }),
      [`PUT ${VIRUS_CHECK_URL}`]: () =>
        new Promise<Response>((resolve) => {
          release = () => {
            resolve(json(200, { refuseUnavailable: false, changedAt: LATER }));
          };
        }),
    });
    renderAt('/settings');
    const panel = within(await screen.findByRole('region', { name: /Virus check/ }));
    const box = await panel.findByRole('checkbox', { name: /Refuse files no antivirus can check/ });
    expect(box).toBeChecked();

    await user.click(box);
    // The tick moves at once, before the answer, and stays usable.
    expect(box).not.toBeChecked();
    expect(box).toBeEnabled();
    // A second change waits for the first: one request goes at a time.
    await user.click(box);
    expect(api.sent(`PUT ${VIRUS_CHECK_URL}`)).toHaveLength(1);
    release?.();
    await waitFor(() => {
      expect(api.sent(`PUT ${VIRUS_CHECK_URL}`)).toHaveLength(2);
    });
    release?.();
    expect(await panel.findByText('Saved ✓')).toBeVisible();
    expect(box).not.toBeChecked();
  });

  it('a refused change undoes the tick and says why in plain words', async () => {
    const user = userEvent.setup();
    fakeApi(ADMIN, {
      [`GET ${VIRUS_CHECK_URL}`]: () => json(200, { refuseUnavailable: false, changedAt: null }),
      [`PUT ${VIRUS_CHECK_URL}`]: () => failure(403, 'forbidden'),
    });
    renderAt('/settings');
    const panel = within(await screen.findByRole('region', { name: /Virus check/ }));
    const box = await panel.findByRole('checkbox', { name: /Refuse files no antivirus can check/ });
    await user.click(box);
    expect(
      await panel.findByText(/Couldn't save, so your change was undone\. Try again\./),
    ).toBeVisible();
    expect(box).not.toBeChecked();
    expect(panel.queryByText('Saved ✓')).toBeNull();
  });

  it('a setting that cannot be loaded says so, and Retry loads it again', async () => {
    const user = userEvent.setup();
    let answer = () => failure(500, 'internal');
    const api = fakeApi(ADMIN, { [`GET ${VIRUS_CHECK_URL}`]: () => answer() });
    renderAt('/settings');
    const panel = within(await screen.findByRole('region', { name: /Virus check/ }));
    expect(await panel.findByText(/Couldn't load the virus check setting/)).toBeVisible();
    answer = () => json(200, { refuseUnavailable: true, changedAt: AT });
    await user.click(panel.getByRole('button', { name: 'Retry' }));
    expect(
      await panel.findByRole('checkbox', { name: /Refuse files no antivirus can check/ }),
    ).toBeChecked();
    expect(api.sent(`GET ${VIRUS_CHECK_URL}`)).toHaveLength(2);
  });

  it('a contributor sees neither the section nor the page, and nothing is asked', async () => {
    const api = fakeApi(CONTRIBUTOR, {});
    const view = renderAt('/settings');
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    expect(screen.queryByRole('region', { name: /Virus check/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /refused uploads/i })).toBeNull();
    view.unmount();

    renderAt('/settings/virus-check');
    expect(await screen.findByText('Only an admin can see the virus check.')).toBeVisible();
    expect(screen.queryByRole('region', { name: /Refused uploads/ })).toBeNull();
    expect(screen.queryByRole('region', { name: /Blocked stored files/ })).toBeNull();
    const asked = api.paths();
    for (const url of [VIRUS_CHECK_URL, REFUSED_UPLOADS_URL, BLOCKED_FILES_URL]) {
      expect(asked).not.toContain(url);
    }
  });

  it('an admin whose role was taken away meanwhile is told the page is for admins', async () => {
    fakeApi(ADMIN, {
      [`GET ${REFUSED_UPLOADS_URL}`]: () => failure(403, 'forbidden'),
      [`GET ${BLOCKED_FILES_URL}`]: () => failure(403, 'forbidden'),
    });
    await openPage();
    expect(await screen.findByText('Only an admin can see the virus check.')).toBeVisible();
  });
});

describe('reviewing refused uploads', () => {
  it('each refusal shows its name, fingerprint, threat, uploader, time and next steps', async () => {
    fakeApi(ADMIN, lists([WAITING, REVIEWED], []));
    await openPage();
    await waitFor(() => {
      expect(refusedRows()).toHaveLength(2);
    });
    const [first, second] = refusedRows().map((row) => within(row));
    if (!first || !second) throw new Error('two rows');

    // Newest first, as the api sends them.
    expect(first.getByRole('heading', { name: WAITING.fileName })).toBeVisible();
    expect(second.getByRole('heading', { name: REVIEWED.fileName })).toBeVisible();

    // The fingerprint, whole, in its own mono element.
    const print = first.getByText(SHA_A);
    expect(print.tagName).toBe('CODE');
    expect(first.getByText(SCAN_STAMPS.threat)).toBeVisible();
    expect(first.getByText('Malware found')).toBeVisible();
    expect(first.getByText('Norton 360')).toBeVisible();
    expect(first.getByText('Cy Contributor')).toBeVisible();
    expect(first.getByText(new Date(AT).toLocaleString())).toBeVisible();
    expect(first.getByText('Evidence: Boundary protection export')).toBeVisible();
    for (const step of REFUSED_NEXT_STEPS) expect(first.getByText(step)).toBeVisible();
    expect(first.getByRole('button', { name: 'Mark reviewed' })).toBeEnabled();

    // A gone item and no antivirus name read as plain words, never a blank.
    expect(second.getByText('Policy: (item no longer exists)')).toBeVisible();
    expect(second.getByText('Your antivirus')).toBeVisible();
    expect(
      second.getByText(`Reviewed by Ada Admin, ${new Date(LATER).toLocaleString()}`),
    ).toBeVisible();
    expect(second.queryByRole('button', { name: 'Mark reviewed' })).toBeNull();
  });

  it('Mark reviewed posts once and shows who reviewed it', async () => {
    const user = userEvent.setup();
    let release: (() => void) | undefined;
    const api = fakeApi(ADMIN, {
      ...lists([WAITING], []),
      [`POST ${refusedUploadReviewedUrl(WAITING.id)}`]: () =>
        new Promise<Response>((resolve) => {
          release = () => {
            resolve(
              json(200, {
                upload: {
                  ...WAITING,
                  reviewedAt: LATER,
                  reviewedBy: { id: 'u-1', displayName: 'Ada Admin' },
                },
              }),
            );
          };
        }),
    });
    await openPage();
    const row = within(
      await within(await screen.findByRole('region', { name: /Refused uploads/ })).findByRole(
        'article',
      ),
    );
    const button = row.getByRole('button', { name: 'Mark reviewed' });
    await user.click(button);
    expect(button).toBeDisabled();
    await user.click(button);
    release?.();
    expect(
      await row.findByText(`Reviewed by Ada Admin, ${new Date(LATER).toLocaleString()}`),
    ).toBeVisible();
    expect(row.queryByRole('button', { name: 'Mark reviewed' })).toBeNull();
    expect(api.sent(`POST ${refusedUploadReviewedUrl(WAITING.id)}`)).toHaveLength(1);
    // The next steps stay: reviewing it is a note, not a release.
    for (const step of REFUSED_NEXT_STEPS) expect(row.getByText(step)).toBeVisible();
  });

  it('a failed Mark reviewed says so plainly and can be tried again', async () => {
    const user = userEvent.setup();
    let answer = () => failure(500, 'internal');
    const api = fakeApi(ADMIN, {
      ...lists([WAITING], []),
      [`POST ${refusedUploadReviewedUrl(WAITING.id)}`]: () => answer(),
    });
    await openPage();
    const row = within(
      await within(await screen.findByRole('region', { name: /Refused uploads/ })).findByRole(
        'article',
      ),
    );
    await user.click(row.getByRole('button', { name: 'Mark reviewed' }));
    expect(await row.findByText("Couldn't mark it reviewed. Try again.")).toBeVisible();
    answer = () =>
      json(200, {
        upload: {
          ...WAITING,
          reviewedAt: LATER,
          reviewedBy: { id: 'u-1', displayName: 'Ada Admin' },
        },
      });
    await user.click(row.getByRole('button', { name: 'Mark reviewed' }));
    expect(await row.findByText(/^Reviewed by Ada Admin/)).toBeVisible();
    expect(row.queryByText("Couldn't mark it reviewed. Try again.")).toBeNull();
    expect(api.sent(`POST ${refusedUploadReviewedUrl(WAITING.id)}`)).toHaveLength(2);
  });

  it('lists that cannot be loaded say so, and Retry loads them again', async () => {
    const user = userEvent.setup();
    let ok = false;
    const api = fakeApi(ADMIN, {
      [`GET ${REFUSED_UPLOADS_URL}`]: () =>
        ok ? json(200, { uploads: [WAITING] }) : failure(500, 'internal'),
      [`GET ${BLOCKED_FILES_URL}`]: () => json(200, { files: [] }),
    });
    await openPage();
    expect(await screen.findByText(/Couldn't load the refused uploads/)).toBeVisible();
    ok = true;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(refusedRows()).toHaveLength(1);
    });
    expect(api.sent(`GET ${REFUSED_UPLOADS_URL}`)).toHaveLength(2);
  });

  it('the page links back to Settings', async () => {
    fakeApi(ADMIN, lists([], []));
    await openPage();
    expect(screen.getByRole('link', { name: /Back to Settings/ })).toHaveAttribute(
      'href',
      '/settings',
    );
  });
});

describe('blocked stored files', () => {
  it('blocked files list each use', async () => {
    fakeApi(ADMIN, lists([], [BLOCKED, UNUSED]));
    await openPage();
    await waitFor(() => {
      expect(blockedRows()).toHaveLength(2);
    });
    const [first, second] = blockedRows().map((row) => within(row));
    if (!first || !second) throw new Error('two rows');

    expect(first.getByText(SHA_C).tagName).toBe('CODE');
    expect(first.getByText(SCAN_STAMPS.blocked)).toBeVisible();
    expect(first.getByText('Malware found')).toBeVisible();
    expect(first.getByText('Windows Security')).toBeVisible();
    expect(first.getByText(new Date(LATER).toLocaleString())).toBeVisible();
    const uses = within(first.getByRole('list', { name: 'Where it is used' }))
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(uses).toEqual([
      'Evidence: Scan of visitor log · version 3 · visitors.pdf',
      'Policy: Media protection policy · version 1 · media.pdf',
      'Policy: (item no longer exists) · version 2 · old-media.pdf',
    ]);

    // No use left, and no antivirus name: plain words, not blanks.
    expect(second.getByText(SHA_D).tagName).toBe('CODE');
    expect(second.getByText('No item uses this file now.')).toBeVisible();
    expect(second.getByText('Your antivirus')).toBeVisible();
    expect(second.queryByRole('list', { name: 'Where it is used' })).toBeNull();
  });

  it('empty lists say so plainly', async () => {
    fakeApi(ADMIN, lists([], []));
    await openPage();
    expect(
      within(await screen.findByRole('region', { name: /Refused uploads/ })).getByText(
        'No upload has been refused.',
      ),
    ).toBeVisible();
    expect(
      within(region(/Blocked stored files/)).getByText('No stored file is blocked.'),
    ).toBeVisible();
    expect(screen.queryAllByRole('article')).toHaveLength(0);
  });

  it('a blocked files list that cannot be loaded says so', async () => {
    fakeApi(ADMIN, {
      [`GET ${REFUSED_UPLOADS_URL}`]: () => json(200, { uploads: [] }),
      [`GET ${BLOCKED_FILES_URL}`]: () => failure(500, 'internal'),
    });
    await openPage();
    expect(await screen.findByText(/Couldn't load the refused uploads/)).toBeVisible();
  });
});

describe('the virus check screens are in plain words', () => {
  it('the page and the section hold no banned word, full, empty, failed or forbidden', async () => {
    const user = userEvent.setup();
    const reviewedAnswer = {
      upload: {
        ...WAITING,
        reviewedAt: LATER,
        reviewedBy: { id: 'u-1', displayName: 'Ada Admin' },
      },
    };
    // Full, then after Mark reviewed.
    fakeApi(ADMIN, {
      ...lists([WAITING, REVIEWED], [BLOCKED, UNUSED]),
      [`POST ${refusedUploadReviewedUrl(WAITING.id)}`]: () => json(200, reviewedAnswer),
    });
    let view = await openPage();
    await waitFor(() => {
      expect(blockedRows()).toHaveLength(2);
    });
    const text = mainText(view.container);
    expect(text).toContain(REFUSED_NEXT_STEPS[0]);
    expect(bannedWordsIn(text)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Mark reviewed' }));
    await screen.findAllByText(/^Reviewed by Ada Admin/);
    expect(bannedWordsIn(mainText(view.container))).toEqual([]);
    view.unmount();

    // Empty.
    fakeApi(ADMIN, lists([], []));
    view = await openPage();
    await screen.findByText('No stored file is blocked.');
    expect(bannedWordsIn(mainText(view.container))).toEqual([]);
    view.unmount();

    // Failed, then forbidden.
    fakeApi(ADMIN, { [`GET ${REFUSED_UPLOADS_URL}`]: () => failure(500, 'internal') });
    view = await openPage();
    await screen.findByText(/Couldn't load the refused uploads/);
    expect(bannedWordsIn(mainText(view.container))).toEqual([]);
    view.unmount();
    fakeApi(CONTRIBUTOR, {});
    view = renderAt('/settings/virus-check');
    await screen.findByText('Only an admin can see the virus check.');
    expect(bannedWordsIn(mainText(view.container))).toEqual([]);
    view.unmount();

    // The Settings section, off, on, failed.
    fakeApi(ADMIN, {
      [`GET ${VIRUS_CHECK_URL}`]: () => json(200, { refuseUnavailable: false, changedAt: null }),
      [`PUT ${VIRUS_CHECK_URL}`]: () => failure(500, 'internal'),
    });
    renderAt('/settings');
    const section = await screen.findByRole('region', { name: /Virus check/ });
    const box = await within(section).findByRole('checkbox', {
      name: /Refuse files no antivirus can check/,
    });
    expect(bannedWordsIn(mainText(section))).toEqual([]);
    await user.click(box);
    await within(section).findByText(/Couldn't save, so your change was undone/);
    expect(bannedWordsIn(mainText(section))).toEqual([]);
  });

  it('no copy suggests Rampart replaces the antivirus or finds threats in PDFs itself', async () => {
    fakeApi(ADMIN, {
      ...lists([WAITING], [BLOCKED]),
      [`GET ${VIRUS_CHECK_URL}`]: () => json(200, { refuseUnavailable: false, changedAt: null }),
    });
    const view = await openPage();
    await waitFor(() => {
      expect(blockedRows()).toHaveLength(1);
    });
    const page = mainText(view.container);
    view.unmount();
    renderAt('/settings');
    const section = await screen.findByRole('region', { name: /Virus check/ });
    await within(section).findByRole('checkbox');
    for (const text of [page, mainText(section)]) {
      expect(text).not.toMatch(/Rampart (scans|found|detects|quarantines|removes|deletes)/i);
      expect(text).not.toMatch(/PDF/);
    }
    // The section says whose antivirus answers.
    expect(mainText(section)).toMatch(/antivirus (already )?on this computer/);
  });
});
