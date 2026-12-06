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

  it('generates with streaming off and reports timings', async () => {
    const client = createOllamaClient({ baseUrl: fake.baseUrl });

    const result = await client.generate({
      model: 'qwen3:0.6b',
      prompt: 'Write the statement.',
      timeoutMs: 5_000,
    });
    // Nanoseconds become seconds; the text is the answer's `response`.
    expect(result).toEqual({
      text: 'The shop keeps its records in order.',
      evalTokens: 120,
      evalSeconds: 2.4,
      loadSeconds: 0.35,
      totalSeconds: 3,
    });

    // One POST, JSON, streaming off, the fixed options, and no `think` key when none was given.
    expect(fake.requests).toHaveLength(1);
    const posted = fake.requests[0];
    expect([posted?.method, posted?.path]).toEqual(['POST', '/api/generate']);
    expect(posted?.json).toStrictEqual({
      model: 'qwen3:0.6b',
      prompt: 'Write the statement.',
      stream: false,
      options: { temperature: 0.2, num_predict: 600 },
    });
    expect(Object.keys(posted?.json as object)).not.toContain('think');

    // `think` goes over only when given, false and true alike.
    await client.generate({ model: 'qwen3:0.6b', prompt: 'p', timeoutMs: 5_000, think: false });
    expect(fake.requests[1]?.json).toStrictEqual({
      model: 'qwen3:0.6b',
      prompt: 'p',
      stream: false,
      options: { temperature: 0.2, num_predict: 600 },
      think: false,
    });
    await client.generate({ model: 'qwen3:0.6b', prompt: 'p', timeoutMs: 5_000, think: true });
    expect((fake.requests[2]?.json as { think?: unknown }).think).toBe(true);

    // A model whose answer carries no eval or load timings gives nulls, and total still counts.
    const bare = await client.generate({ model: 'bare:1b', prompt: 'p', timeoutMs: 5_000 });
    expect(bare).toEqual({
      text: 'A canned draft.',
      evalTokens: null,
      evalSeconds: null,
      loadSeconds: null,
      totalSeconds: 1,
    });

    // An empty answer is still an answer: `response: ""` is text.
    fake.nextAnswers.push({
      status: 200,
      body: JSON.stringify({ response: '', done: true, total_duration: 500_000_000 }),
    });
    await expect(
      client.generate({ model: 'qwen3:0.6b', prompt: 'p', timeoutMs: 5_000 }),
    ).resolves.toEqual({
      text: '',
      evalTokens: null,
      evalSeconds: null,
      loadSeconds: null,
      totalSeconds: 0.5,
    });

    // The whole prompt goes over as given, however long: 20,000 characters here.
    const long = 'x'.repeat(20_000);
    await client.generate({ model: 'qwen3:0.6b', prompt: long, timeoutMs: 5_000 });
    expect((fake.requests.at(-1)?.json as { prompt: string }).prompt).toBe(long);

    // With `checkFirst`, the tags are read before the generate, and a present tag goes through.
    fake.requests.length = 0;
    await client.generate({ model: 'qwen3:0.6b', prompt: 'p', timeoutMs: 5_000, checkFirst: true });
    expect(fake.requests.map((seen) => seen.path)).toEqual(['/api/tags', '/api/generate']);

    // A time limit that isn't a positive number is a programming error, before any request.
    fake.requests.length = 0;
    await expect(
      client.generate({ model: 'qwen3:0.6b', prompt: 'p', timeoutMs: 0 }),
    ).rejects.toThrow(RangeError);
    await expect(
      client.generate({ model: 'qwen3:0.6b', prompt: 'p', timeoutMs: Number.NaN }),
    ).rejects.toThrow(RangeError);
    expect(fake.requests).toEqual([]);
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
