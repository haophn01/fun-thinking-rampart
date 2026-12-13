import { healthResponseSchema } from '@rampart/api/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiGet, apiSend, clearGetCache, peekGet, prefetchGet } from './client';

const OK = { status: 'ok', db: 'ok' };

function stubFetch(answer: () => unknown = () => OK) {
  const fetchMock = vi.fn<(path: string) => Promise<Response>>(() => {
    return Promise.resolve(new Response(JSON.stringify(answer()), { status: 200 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const gets = (fetchMock: ReturnType<typeof stubFetch>, path: string) =>
  fetchMock.mock.calls.filter(([p]) => p === path).length;

afterEach(() => {
  vi.unstubAllGlobals();
  clearGetCache();
});

describe('the read cache', () => {
  it('keeps the last answer to a GET, for a page to show at once', async () => {
    stubFetch();
    expect(peekGet('/api/health', healthResponseSchema)).toBeUndefined();
    await apiGet('/api/health', healthResponseSchema);
    expect(peekGet('/api/health', healthResponseSchema)).toEqual(OK);
  });

  it('never answers a GET from the cache: every GET asks the api', async () => {
    const fetchMock = stubFetch();
    await apiGet('/api/health', healthResponseSchema);
    await apiGet('/api/health', healthResponseSchema);
    expect(gets(fetchMock, '/api/health')).toBe(2);
  });

  it("gives an early read to the page's first GET of that path, once", async () => {
    const fetchMock = stubFetch();
    prefetchGet(['/api/health']);
    prefetchGet(['/api/health']);
    await apiGet('/api/health', healthResponseSchema);
    expect(gets(fetchMock, '/api/health')).toBe(1);
    // A retry or a "check now" after that asks afresh.
    await apiGet('/api/health', healthResponseSchema);
    expect(gets(fetchMock, '/api/health')).toBe(2);
  });

  it('is emptied by a write, and a read from before the write never fills it', async () => {
    let release: (() => void) | undefined;
    const fetchMock = vi.fn((_path: string, init?: RequestInit) => {
      if (init?.method === 'POST') return Promise.resolve(new Response(null, { status: 204 }));
      return new Promise<Response>((resolve) => {
        release = () => {
          resolve(new Response(JSON.stringify(OK), { status: 200 }));
        };
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const before = apiGet('/api/health', healthResponseSchema);
    await apiSend('POST', '/api/anything');
    release?.();
    await before;
    expect(peekGet('/api/health', healthResponseSchema)).toBeUndefined();

    stubFetch();
    await apiGet('/api/health', healthResponseSchema);
    expect(peekGet('/api/health', healthResponseSchema)).toEqual(OK);
    await apiSend('POST', '/api/anything');
    expect(peekGet('/api/health', healthResponseSchema)).toBeUndefined();
  });

  it('shows nothing that does not fit the schema', async () => {
    stubFetch(() => ({ unexpected: true }));
    prefetchGet(['/api/health']);
    await vi.waitFor(() => {
      expect(vi.mocked(fetch)).toHaveBeenCalled();
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(peekGet('/api/health', healthResponseSchema)).toBeUndefined();
  });
});
