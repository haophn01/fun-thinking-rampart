import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createOllamaClient, DEFAULT_OLLAMA_URL, OllamaError } from './ollama';
import { startFakeOllama, type FakeOllama } from './testing/fake-ollama';

// The client against a fake Ollama on 127.0.0.1 (no real Ollama anywhere in these tests), with
// Node's own fetch, so what the wire carries is what is checked.

let fake: FakeOllama;

beforeAll(async () => {
  fake = await startFakeOllama({
    version: '0.40.21',
    models: [
      {
        name: 'qwen3:0.6b',
        size: 522_653_767,
        parameterSize: '751.63M',
        quantization: 'Q8_0',
        text: 'The shop keeps its records in order.',
        evalCount: 120,
        evalDurationNs: 2_400_000_000,
        loadDurationNs: 350_000_000,
        totalDurationNs: 3_000_000_000,
      },
      { name: 'bare:1b', size: 12 },
    ],
  });
});

afterAll(async () => {
  await fake.close();
});

afterEach(() => {
  fake.requests.length = 0;
  fake.nextAnswers.length = 0;
  fake.hang = false;
  fake.delayMs = 0;
});

describe('the Ollama client', () => {
  it('reads the version and the model list', async () => {
    const client = createOllamaClient({ baseUrl: fake.baseUrl });

    await expect(client.version()).resolves.toBe('0.40.21');
    expect(fake.requests.map((seen) => [seen.method, seen.path])).toEqual([
      ['GET', '/api/version'],
    ]);

    // size, details.parameter_size and details.quantization_level map over; absent ones are null.
    await expect(client.models()).resolves.toEqual([
      {
        name: 'qwen3:0.6b',
        sizeBytes: 522_653_767,
        parameterSize: '751.63M',
        quantization: 'Q8_0',
      },
      { name: 'bare:1b', sizeBytes: 12, parameterSize: null, quantization: null },
    ]);
    expect(fake.requests.at(-1)?.path).toBe('/api/tags');

    // A listing with no `details` at all maps to nulls too; an empty listing is an empty list.
    fake.nextAnswers.push({
      status: 200,
      body: JSON.stringify({ models: [{ name: 'old:1b', size: 7 }] }),
    });
    await expect(client.models()).resolves.toEqual([
      { name: 'old:1b', sizeBytes: 7, parameterSize: null, quantization: null },
    ]);
    fake.nextAnswers.push({ status: 200, body: JSON.stringify({ models: [] }) });
    await expect(client.models()).resolves.toEqual([]);

    // The version changes with the fake's, and a trailing slash on the base URL is harmless.
    fake.version = '0.41.0';
    const slashed = createOllamaClient({ baseUrl: `${fake.baseUrl}/` });
    await expect(slashed.version()).resolves.toBe('0.41.0');
    expect(fake.requests.at(-1)?.path).toBe('/api/version');
    fake.version = '0.40.21';

    // The default base URL is Ollama's own port on this computer.
    expect(createOllamaClient().baseUrl).toBe(DEFAULT_OLLAMA_URL);
    expect(DEFAULT_OLLAMA_URL).toBe('http://127.0.0.1:11434');
  });
});

// Kept for the later tests: a port nothing listens on, and the error a promise rejects with.
export async function closedPort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((done) => {
    server.close(() => {
      done();
    });
  });
  return port;
}

export async function ollamaError(promise: Promise<unknown>): Promise<OllamaError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof OllamaError) return error;
    throw error;
  }
  return expect.unreachable('expected an OllamaError');
}
