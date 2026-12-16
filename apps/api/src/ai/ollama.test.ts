import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  createOllamaClient,
  DEFAULT_OLLAMA_URL,
  findModel,
  OllamaError,
  SHORT_TIMEOUT_MS,
} from './ollama';
import { startFakeOllama, type CannedAnswer, type FakeOllama } from './testing/fake-ollama';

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
      { name: 'plain:latest', size: 34, text: 'The latest.' },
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
      { name: 'plain:latest', sizeBytes: 34, parameterSize: null, quantization: null },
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
      promptTokens: null,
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
      promptTokens: null,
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
      promptTokens: null,
    });

    // The whole prompt goes over as given, however long: 20,000 characters here.
    const long = 'x'.repeat(20_000);
    await client.generate({ model: 'qwen3:0.6b', prompt: long, timeoutMs: 5_000 });
    expect((fake.requests.at(-1)?.json as { prompt: string }).prompt).toBe(long);

    // An empty prompt goes over as an empty prompt.
    await client.generate({ model: 'qwen3:0.6b', prompt: '', timeoutMs: 5_000 });
    expect((fake.requests.at(-1)?.json as { prompt: unknown }).prompt).toBe('');

    // With `checkFirst`, the tags are read before the generate, and a present tag goes through;
    // a tag without a `:` is `:latest` in the listing, as Ollama reads it.
    fake.requests.length = 0;
    await client.generate({ model: 'qwen3:0.6b', prompt: 'p', timeoutMs: 5_000, checkFirst: true });
    expect(fake.requests.map((seen) => seen.path)).toEqual(['/api/tags', '/api/generate']);
    fake.requests.length = 0;
    const latest = await client.generate({
      model: 'plain',
      prompt: 'p',
      timeoutMs: 5_000,
      checkFirst: true,
    });
    expect(latest.text).toBe('The latest.');
    expect(fake.requests.map((seen) => seen.path)).toEqual(['/api/tags', '/api/generate']);

    // A time limit that isn't a positive number is a programming error, before any request.
    fake.requests.length = 0;
    await expect(
      client.generate({ model: 'qwen3:0.6b', prompt: 'p', timeoutMs: 0 }),
    ).rejects.toThrow(RangeError);
    await expect(
      client.generate({ model: 'qwen3:0.6b', prompt: 'p', timeoutMs: Number.NaN }),
    ).rejects.toThrow(RangeError);
    await expect(
      client.generate({ model: 'qwen3:0.6b', prompt: 'p', timeoutMs: -1 }),
    ).rejects.toThrow(RangeError);
    expect(fake.requests).toEqual([]);
  });

  it('each failure is a plain-words error of its kind', async () => {
    const PROMPT = 'SENTINEL-PROMPT-7f3a: the shop statement';
    const BODY = 'SENTINEL-BODY-c41e';
    const errors: OllamaError[] = [];
    const failing = async (promise: Promise<unknown>): Promise<OllamaError> => {
      const error = await ollamaError(promise);
      errors.push(error);
      return error;
    };
    const client = createOllamaClient({ baseUrl: fake.baseUrl });
    const ask = (model = 'qwen3:0.6b', timeoutMs = 5_000) =>
      client.generate({ model, prompt: PROMPT, timeoutMs });

    // A closed port: the connection is refused, so Ollama isn't running. Node's own fetch.
    const closed = createOllamaClient({
      baseUrl: `http://127.0.0.1:${String(await closedPort())}`,
    });
    for (const promise of [
      closed.version(),
      closed.models(),
      closed.generate({ model: 'm', prompt: PROMPT, timeoutMs: 5_000 }),
    ]) {
      const error = await failing(promise);
      expect(error.kind).toBe('not_running');
      expect(error.message).toBe("Ollama isn't running on this computer");
    }
    // Any other rejection of fetch (a reset, a DNS failure) reads the same.
    const reset = createOllamaClient({
      baseUrl: fake.baseUrl,
      fetch: () => Promise.reject(new TypeError(`fetch failed ${BODY}`)),
    });
    expect((await failing(reset.version())).kind).toBe('not_running');

    // A 404 on generate: the model isn't there, and the message names the tag.
    const missing = await failing(ask('nope:1b'));
    expect(missing.kind).toBe('model_missing');
    expect(missing.message).toBe(
      "The model nope:1b isn't in Ollama on this computer; pull it first",
    );
    // Asked to check first, the tags are read, the tag isn't there, and no generate is sent.
    fake.requests.length = 0;
    const unlisted = await failing(
      client.generate({ model: 'nope:1b', prompt: PROMPT, timeoutMs: 5_000, checkFirst: true }),
    );
    expect(unlisted.kind).toBe('model_missing');
    expect(unlisted.message).toContain('nope:1b');
    expect(fake.requests.map((seen) => seen.path)).toEqual(['/api/tags']);
    // A 404 on version or tags isn't a missing model: something else answered.
    fake.nextAnswers.push({ status: 404, body: '404 page not found', contentType: 'text/plain' });
    const notOllama = await failing(client.version());
    expect(notOllama.kind).toBe('unexpected_answer');
    expect(notOllama.message).toBe('Ollama answered something unexpected (HTTP 404)');

    // A hang past timeoutMs: stopped, within timeoutMs + 1 s, the limit named in seconds.
    fake.hang = true;
    const started = performance.now();
    const hung = await failing(ask('qwen3:0.6b', 300));
    const elapsed = performance.now() - started;
    fake.hang = false;
    expect(hung.kind).toBe('timed_out');
    expect(hung.message).toBe('The model took longer than 0.3 s and was stopped');
    expect(elapsed).toBeGreaterThanOrEqual(250);
    expect(elapsed).toBeLessThan(1_300);
    // version() and models() have their own limit, 5 s by default; a hang there is stopped too.
    expect(SHORT_TIMEOUT_MS).toBe(5_000);
    const quick = createOllamaClient({ baseUrl: fake.baseUrl, shortTimeoutMs: 200 });
    fake.hang = true;
    const hungStarted = performance.now();
    const hungVersion = await failing(quick.version());
    const hungModels = await failing(quick.models());
    const hungElapsed = performance.now() - hungStarted;
    fake.hang = false;
    expect([hungVersion.kind, hungModels.kind]).toEqual(['timed_out', 'timed_out']);
    expect(hungVersion.message).toBe('The model took longer than 0.2 s and was stopped');
    expect(hungElapsed).toBeLessThan(2_400);
    // With the default limit, the signal firing reads the same way, naming 5 s.
    const slow = createOllamaClient({
      baseUrl: fake.baseUrl,
      fetch: () => Promise.reject(new DOMException('The operation was aborted', 'TimeoutError')),
    });
    const slowVersion = await failing(slow.version());
    expect(slowVersion.kind).toBe('timed_out');
    expect(slowVersion.message).toBe('The model took longer than 5 s and was stopped');

    // A slow answer under the limit is an answer; one over it is stopped.
    fake.delayMs = 100;
    await expect(ask('qwen3:0.6b', 2_000)).resolves.toMatchObject({ totalSeconds: 3 });
    const late = await failing(ask('qwen3:0.6b', 50));
    expect(late.kind).toBe('timed_out');
    fake.delayMs = 0;

    // Anything that isn't the shape expected, each named in the message's parenthesis.
    const unexpected: [canned: string | CannedAnswer, what: string][] = [
      [`<html>${BODY}</html>`, "the answer wasn't JSON"],
      [JSON.stringify([BODY]), "the answer wasn't JSON"],
      [JSON.stringify({ response: BODY, done: false }), "done wasn't true"],
      [JSON.stringify({ response: BODY }), "done wasn't true"],
      [JSON.stringify({ response: 7, done: true, total_duration: 1 }), "response wasn't text"],
      [JSON.stringify({ response: BODY, done: true }), 'total_duration was missing'],
      [{ status: 500, body: BODY }, 'HTTP 500'],
      [{ status: 400, body: JSON.stringify({ error: BODY }) }, 'HTTP 400'],
      [{ status: 302, body: '', headers: { location: `${fake.baseUrl}/api/version` } }, 'HTTP 302'],
    ];
    for (const [canned, what] of unexpected) {
      fake.requests.length = 0;
      fake.nextAnswers.push(typeof canned === 'string' ? { status: 200, body: canned } : canned);
      const error = await failing(ask());
      expect(error.kind, what).toBe('unexpected_answer');
      expect(error.message, what).toBe(`Ollama answered something unexpected (${what})`);
      // One request each: a redirect is never followed.
      expect(fake.requests, what).toHaveLength(1);
    }
    // The listing has its own shape.
    for (const [body, what] of [
      [JSON.stringify({}), 'models was missing'],
      [JSON.stringify({ models: [{ size: 1 }] }), 'a model without a name'],
      [JSON.stringify({ models: [{ name: 'x:1b' }] }), 'a model without a size'],
      [JSON.stringify({ models: ['x:1b'] }), 'a model that is not an object'],
    ]) {
      fake.nextAnswers.push({ status: 200, body: body ?? '' });
      const error = await failing(client.models());
      expect(error.kind, what).toBe('unexpected_answer');
      expect(error.message, what).toBe(`Ollama answered something unexpected (${what ?? ''})`);
    }
    fake.nextAnswers.push({ status: 200, body: JSON.stringify({ versions: BODY }) });
    expect((await failing(client.version())).message).toBe(
      'Ollama answered something unexpected (version was missing)',
    );

    // Every error is an OllamaError with no cause, and no message holds the prompt or a body.
    expect(errors.length).toBeGreaterThan(20);
    for (const error of errors) {
      expect(error).toBeInstanceOf(OllamaError);
      expect(error.name).toBe('OllamaError');
      expect(error.cause).toBeUndefined();
      expect(error.message).not.toContain('SENTINEL');
      expect(String(error)).not.toContain('SENTINEL');
      expect(JSON.stringify(error)).not.toContain('SENTINEL');
    }
    expect(new Set(errors.map((error) => error.kind))).toEqual(
      new Set(['not_running', 'model_missing', 'timed_out', 'unexpected_answer']),
    );
  });

  it('only this computer', async () => {
    // A fetch that records every call: with a refused address it must stay at zero.
    const calls: string[] = [];
    const spy = (url: string) => {
      calls.push(url);
      return Promise.reject(new Error('no request may reach here'));
    };
    const refused = [
      'http://example.com:11434',
      'https://ollama.example.com',
      'http://192.168.1.20:11434',
      'http://10.0.0.5',
      'http://127.0.0.1.example.com:11434',
      'http://127.0.0.2:11434',
      'http://0.0.0.0:11434',
      'http://[::]:11434',
      'http://[fe80::1]:11434',
      'http://my-pc:11434',
      'http://localhost.localdomain:11434',
      '127.0.0.1:11434',
      'localhost:11434',
      'ollama',
      '',
      'ftp://127.0.0.1:11434',
      'file:///C:/ollama',
      'http://',
      'not a url at all',
    ];
    for (const baseUrl of refused) {
      let error: unknown;
      try {
        createOllamaClient({ baseUrl, fetch: spy });
      } catch (thrown) {
        error = thrown;
      }
      expect(error, baseUrl).toBeInstanceOf(OllamaError);
      expect((error as OllamaError).kind, baseUrl).toBe('not_local');
      expect((error as OllamaError).message, baseUrl).toMatch(/this computer|web address/);
      expect((error as OllamaError).message, baseUrl).not.toContain('example');
    }
    expect(calls).toEqual([]);

    // 127.0.0.1, localhost and [::1] are this computer, on any port, http or https, with or
    // without a path or a trailing slash; the request then goes to that address.
    const accepted = [
      'http://127.0.0.1:11434',
      'http://127.0.0.1',
      'https://127.0.0.1:4443',
      'http://localhost:11434',
      'http://localhost:11434/',
      'http://LOCALHOST:11434',
      'http://[::1]:11434',
      'http://[::1]',
      'http://127.0.0.1:65535',
    ];
    for (const baseUrl of accepted) {
      calls.length = 0;
      const client = createOllamaClient({ baseUrl, fetch: spy });
      expect(client.baseUrl, baseUrl).toBe(baseUrl.replace(/\/+$/, ''));
      await expect(client.version(), baseUrl).rejects.toMatchObject({ kind: 'not_running' });
      expect(calls, baseUrl).toEqual([`${baseUrl.replace(/\/+$/, '')}/api/version`]);
    }

    // The default is accepted without a word.
    expect(createOllamaClient({ fetch: spy }).baseUrl).toBe(DEFAULT_OLLAMA_URL);
    // And the fake, on 127.0.0.1, answers for real.
    await expect(createOllamaClient({ baseUrl: fake.baseUrl }).version()).resolves.toBe('0.40.21');
  });

  it('keep alive', async () => {
    const client = createOllamaClient({ baseUrl: fake.baseUrl });
    const base = { model: 'qwen3:0.6b', prompt: 'p', timeoutMs: 5_000 };

    // Not given: no `keep_alive` key, so Ollama's own default holds.
    await client.generate(base);
    expect(Object.keys(fake.requests[0]?.json as object)).not.toContain('keep_alive');

    // A duration string and a number of seconds each go over as given, 0 (unload now) included.
    await client.generate({ ...base, keepAlive: '5m' });
    await client.generate({ ...base, keepAlive: 0 });
    await client.generate({ ...base, keepAlive: 300 });
    expect(
      fake.requests.slice(1).map((seen) => (seen.json as { keep_alive?: unknown }).keep_alive),
    ).toEqual(['5m', 0, 300]);
    expect(fake.requests[2]?.json).toStrictEqual({
      model: 'qwen3:0.6b',
      prompt: 'p',
      stream: false,
      options: { temperature: 0.2, num_predict: 600 },
      keep_alive: 0,
    });

    // Rampart asks only through the generate request: nothing else reaches Ollama.
    expect(fake.requests.map((seen) => seen.path)).toEqual(Array(4).fill('/api/generate'));
  });

  it('generate reports prompt tokens', async () => {
    const client = createOllamaClient({ baseUrl: fake.baseUrl });
    const ask = () => client.generate({ model: 'qwen3:0.6b', prompt: 'p', timeoutMs: 5_000 });
    const answerWith = (extra: Record<string, unknown>): CannedAnswer => ({
      status: 200,
      body: JSON.stringify({ response: 'r', done: true, total_duration: 1_000_000_000, ...extra }),
    });

    // Ollama's `prompt_eval_count` is how many tokens the prompt took: a count, 0 included.
    fake.nextAnswers.push(answerWith({ prompt_eval_count: 612, eval_count: 90 }));
    await expect(ask()).resolves.toMatchObject({ promptTokens: 612, evalTokens: 90 });
    fake.nextAnswers.push(answerWith({ prompt_eval_count: 0 }));
    await expect(ask()).resolves.toMatchObject({ promptTokens: 0 });

    // Missing (Ollama leaves it out when the prompt was cached), negative, or not a finite
    // number: null, never a guess, and the answer is still read.
    for (const odd of [undefined, -1, '612', null, true, {}, [612]]) {
      fake.nextAnswers.push(answerWith(odd === undefined ? {} : { prompt_eval_count: odd }));
      const result = await ask();
      expect(result.promptTokens, JSON.stringify(odd)).toBeNull();
      expect(result.text).toBe('r');
    }
    // A number too large for a double parses as Infinity: not a count either.
    fake.nextAnswers.push({
      status: 200,
      body: '{"response":"r","done":true,"total_duration":1000000000,"prompt_eval_count":1e400}',
    });
    await expect(ask()).resolves.toMatchObject({ promptTokens: null, text: 'r' });

    // The fake reports it when a model has one: a fixed count, or one counted from the prompt.
    const counted = await startFakeOllama({
      models: [
        { name: 'fixed:1b', promptEvalCount: 7 },
        { name: 'count:1b', promptEvalCount: (prompt) => prompt.length },
      ],
    });
    try {
      const other = createOllamaClient({ baseUrl: counted.baseUrl });
      const fixed = await other.generate({ model: 'fixed:1b', prompt: 'abc', timeoutMs: 5_000 });
      expect(fixed.promptTokens).toBe(7);
      const long = await other.generate({
        model: 'count:1b',
        prompt: 'x'.repeat(40),
        timeoutMs: 5_000,
      });
      expect(long.promptTokens).toBe(40);
    } finally {
      await counted.close();
    }
  });

  it('the model lookup reads a tag without a colon as :latest', () => {
    const listing = [
      { name: 'qwen3:4b-instruct', sizeBytes: 1, parameterSize: null, quantization: null },
      { name: 'plain:latest', sizeBytes: 2, parameterSize: null, quantization: null },
      { name: 'bare', sizeBytes: 3, parameterSize: null, quantization: null },
    ];
    expect(findModel(listing, 'qwen3:4b-instruct')?.sizeBytes).toBe(1);
    expect(findModel(listing, 'plain')?.sizeBytes).toBe(2);
    expect(findModel(listing, 'plain:latest')?.sizeBytes).toBe(2);
    // A listing name written without its tag still matches the bare name.
    expect(findModel(listing, 'bare')?.sizeBytes).toBe(3);
    // Another tag of the same model, or a prefix, is not the model.
    expect(findModel(listing, 'qwen3')).toBeUndefined();
    expect(findModel(listing, 'qwen3:4b')).toBeUndefined();
    expect(findModel(listing, 'plain:1b')).toBeUndefined();
    expect(findModel([], 'plain')).toBeUndefined();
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
