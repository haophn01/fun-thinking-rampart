import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ResponseContractError, respond } from './respond';
import { createHarness, type Harness } from './testing/harness';

const itemSchema = z.object({ id: z.string(), count: z.number().int().nonnegative() });

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function appWith(routes: (instance: FastifyInstance) => void): Promise<FastifyInstance> {
  harness = await createHarness({ logLevel: 'silent' });
  routes(harness.app);
  return harness.app;
}

describe('respond', () => {
  it('rejects off-contract responses', async () => {
    const server = await appWith((instance) => {
      // Type-correct but off-contract: a negative count.
      instance.get('/api/test/bad', () => respond(itemSchema, { id: 'a', count: -1 }));
      instance.get('/api/test/good', () => respond(itemSchema, { id: 'a', count: 2 }));
    });

    const bad = await server.inject({ url: '/api/test/bad' });
    expect(bad.statusCode).toBe(500);
    expect(bad.json()).toEqual({
      error: {
        code: 'internal_error',
        message: 'Internal server error',
        requestId: bad.headers['x-request-id'],
      },
    });

    const good = await server.inject({ url: '/api/test/good' });
    expect(good.statusCode).toBe(200);
    expect(good.json()).toEqual({ id: 'a', count: 2 });
  });

  it('strips keys the schema does not declare', () => {
    const payload = { id: 'a', count: 1, passwordHash: 'x' };
    expect(respond(itemSchema, payload)).toEqual({ id: 'a', count: 1 });
    // The input is left as it was.
    expect(payload.passwordHash).toBe('x');
  });

  it('throws ResponseContractError carrying the issues', () => {
    expect(() => respond(itemSchema, { id: 'a', count: 1.5 })).toThrow(ResponseContractError);
    try {
      respond(itemSchema, { id: 'a', count: 1.5 });
    } catch (error) {
      expect((error as ResponseContractError).issues[0]?.path).toEqual(['count']);
    }
  });
});
