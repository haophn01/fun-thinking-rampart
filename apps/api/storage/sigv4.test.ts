import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { EMPTY_PAYLOAD_SHA256, signS3Request, type SignS3RequestInput } from './sigv4';

// AWS's published Signature Version 4 examples for S3, from "Signature Calculations for the
// Authorization Header: Transferring Payload in a Single Chunk (AWS Signature Version 4)":
// https://docs.aws.amazon.com/AmazonS3/latest/developerguide/sig-v4-header-based-auth.html
// (read 2026-11-29; the older API/sig-v4-header-based-auth.html address now redirects to the API
// index). Every key, request, canonical request and signature below is copied from that page.
const AWS_EXAMPLE = {
  region: 'us-east-1',
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE', // gitleaks:allow
  // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — AWS's published example key, not a secret
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', // gitleaks:allow
  // "Request timestamp of 20130524T000000Z (Fri, 24 May 2013 00:00:00 GMT)."
  now: new Date('2013-05-24T00:00:00Z'),
};

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** The page's canonical request for its GET Object example, line by line. */
const AWS_GET_OBJECT_CANONICAL_REQUEST = [
  'GET',
  '/test.txt',
  '',
  'host:examplebucket.s3.amazonaws.com',
  'range:bytes=0-9',
  'x-amz-content-sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  'x-amz-date:20130524T000000Z',
  '',
  'host;range;x-amz-content-sha256;x-amz-date',
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
].join('\n');

// Made-up credentials for the cases AWS has no example for.
const KEY_ID = 'RAMPARTTESTKEY000001'; // gitleaks:allow
// nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up test value, not a secret
const SECRET = 'rampart-sigv4-test-secret-0a1b2c3d4e5f'; // gitleaks:allow
const AT = new Date('2026-11-29T10:15:30.456Z');
const AMZ_DATE = '20261129T101530Z';

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/**
 * The signature AWS's steps give for a canonical request: the StringToSign, then the signing-key
 * HMAC chain, as the page writes them. It is checked against the page's own GET Object canonical
 * request and signature, then used to show exactly what a request signs.
 */
function awsSignature(
  canonicalRequest: string,
  amzDate: string,
  region: string,
  secretAccessKey: string,
): string {
  const day = amzDate.slice(0, 8);
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    `${day}/${region}/s3/aws4_request`,
    sha256(canonicalRequest),
  ].join('\n');
  let key = createHmac('sha256', `AWS4${secretAccessKey}`).update(day).digest();
  for (const part of [region, 's3', 'aws4_request']) {
    key = createHmac('sha256', key).update(part).digest();
  }
  return createHmac('sha256', key).update(stringToSign).digest('hex');
}

/** A canonical request for a bodiless request that signs only host and the two x-amz headers. */
function bodilessCanonical(method: string, path: string, query: string, host: string): string {
  return [
    method,
    path,
    query,
    `host:${host}`,
    `x-amz-content-sha256:${EMPTY_SHA256}`,
    `x-amz-date:${AMZ_DATE}`,
    '',
    'host;x-amz-content-sha256;x-amz-date',
    EMPTY_SHA256,
  ].join('\n');
}

/** The `Signature=` part of an Authorization header. */
function signatureOf(authorization: string | undefined): string {
  return /,Signature=([0-9a-f]{64})$/.exec(authorization ?? '')?.[1] ?? 'no signature';
}

const TEST_INPUT: SignS3RequestInput = {
  method: 'GET',
  url: 'http://s3.test/rampart',
  region: 'us-east-1',
  accessKeyId: KEY_ID,
  secretAccessKey: SECRET,
  now: AT,
  payloadSha256: EMPTY_PAYLOAD_SHA256,
};

it("signs AWS's GET Object example", () => {
  // GET /test.txt HTTP/1.1
  // Host: examplebucket.s3.amazonaws.com
  // Authorization: SignatureToBeCalculated
  // Range: bytes=0-9
  // x-amz-content-sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
  // x-amz-date: 20130524T000000Z
  const headers = signS3Request({
    ...AWS_EXAMPLE,
    method: 'GET',
    url: 'https://examplebucket.s3.amazonaws.com/test.txt',
    payloadSha256: EMPTY_PAYLOAD_SHA256,
    headers: { Range: 'bytes=0-9' },
  });
  expect(EMPTY_PAYLOAD_SHA256).toBe(EMPTY_SHA256);
  expect(headers).toEqual({
    range: 'bytes=0-9',
    'x-amz-date': '20130524T000000Z',
    'x-amz-content-sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    authorization:
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41', // gitleaks:allow
  });
});

it("signs AWS's PUT Object example", () => {
  // PUT test$file.text HTTP/1.1
  // Host: examplebucket.s3.amazonaws.com
  // Date: Fri, 24 May 2013 00:00:00 GMT
  // Authorization: SignatureToBeCalculated
  // x-amz-date: 20130524T000000Z
  // x-amz-storage-class: REDUCED_REDUNDANCY
  // x-amz-content-sha256: 44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072
  //
  // <Payload>, "Welcome to Amazon S3."
  const payload = new TextEncoder().encode('Welcome to Amazon S3.');
  const payloadSha256 = createHash('sha256').update(payload).digest('hex');
  expect(payloadSha256).toBe('44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072');
  const headers = signS3Request({
    ...AWS_EXAMPLE,
    method: 'PUT',
    url: 'https://examplebucket.s3.amazonaws.com/test$file.text',
    payloadSha256,
    headers: {
      Date: 'Fri, 24 May 2013 00:00:00 GMT',
      'x-amz-storage-class': 'REDUCED_REDUNDANCY',
    },
  });
  expect(signatureOf(headers.authorization)).toBe(
    '98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd',
  );
  expect(headers).toEqual({
    date: 'Fri, 24 May 2013 00:00:00 GMT',
    'x-amz-storage-class': 'REDUCED_REDUNDANCY',
    'x-amz-date': '20130524T000000Z',
    'x-amz-content-sha256': '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072',
    authorization:
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class,Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd', // gitleaks:allow
  });
});

it("signs AWS's GET Bucket Lifecycle and List Objects examples", () => {
  const get = (url: string) =>
    signS3Request({ ...AWS_EXAMPLE, method: 'GET', url, payloadSha256: EMPTY_PAYLOAD_SHA256 })
      .authorization;
  const credential =
    'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;x-amz-content-sha256;x-amz-date'; // gitleaks:allow
  // GET ?lifecycle HTTP/1.1: a parameter without a value signs as "lifecycle=".
  expect(get('https://examplebucket.s3.amazonaws.com/?lifecycle')).toBe(
    `${credential},Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543`,
  );
  // GET ?max-keys=2&prefix=J HTTP/1.1, and the same pairs given in the other order.
  const list = `${credential},Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7`;
  expect(get('https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J')).toBe(list);
  expect(get('https://examplebucket.s3.amazonaws.com/?prefix=J&max-keys=2')).toBe(list);
});

it('signs host and the x-amz headers', () => {
  // The oracle first reproduces the page's printed StringToSign hash and signature.
  expect(sha256(AWS_GET_OBJECT_CANONICAL_REQUEST)).toBe(
    '7344ae5b7ee6c3e7e6b0fe0640412a37625d1fbfff95c48bbb2dc43964946972',
  );
  expect(
    awsSignature(
      AWS_GET_OBJECT_CANONICAL_REQUEST,
      '20130524T000000Z',
      AWS_EXAMPLE.region,
      AWS_EXAMPLE.secretAccessKey,
    ),
  ).toBe('f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');

  // A PUT to a non-default port: host keeps the port, and only host, the payload hash, the date
  // and the given header are signed (no content-length, no user-agent).
  const sha = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const put = signS3Request({
    ...TEST_INPUT,
    method: 'PUT',
    url: `http://127.0.0.1:5450/rampart/files/${sha}`,
    payloadSha256: sha,
    headers: { 'Content-Type': 'application/octet-stream' },
  });
  const putCanonical = [
    'PUT',
    `/rampart/files/${sha}`,
    '',
    'content-type:application/octet-stream',
    'host:127.0.0.1:5450',
    `x-amz-content-sha256:${sha}`,
    `x-amz-date:${AMZ_DATE}`,
    '',
    'content-type;host;x-amz-content-sha256;x-amz-date',
    sha,
  ].join('\n');
  expect(put).toEqual({
    'content-type': 'application/octet-stream',
    'x-amz-date': AMZ_DATE,
    'x-amz-content-sha256': sha,
    authorization: `AWS4-HMAC-SHA256 Credential=${KEY_ID}/20261129/us-east-1/s3/aws4_request,SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date,Signature=${awsSignature(putCanonical, AMZ_DATE, 'us-east-1', SECRET)}`,
  });

  // A default port is left out of host, as fetch leaves it out of the Host header.
  const hosts: [string, string][] = [
    ['http://127.0.0.1:80/rampart', '127.0.0.1'],
    ['https://s3.example.test:443/rampart', 's3.example.test'],
    ['https://s3.example.test/rampart', 's3.example.test'],
    ['http://s3.example.test:443/rampart', 's3.example.test:443'],
    ['https://S3.Example.Test:8443/rampart', 's3.example.test:8443'],
  ];
  for (const [url, host] of hosts) {
    const head = signS3Request({ ...TEST_INPUT, method: 'HEAD', url });
    expect(Object.keys(head).sort(), url).toEqual([
      'authorization',
      'x-amz-content-sha256',
      'x-amz-date',
    ]);
    expect(head.authorization, url).toContain(
      ',SignedHeaders=host;x-amz-content-sha256;x-amz-date,',
    );
    expect(signatureOf(head.authorization), url).toBe(
      awsSignature(bodilessCanonical('HEAD', '/rampart', '', host), AMZ_DATE, 'us-east-1', SECRET),
    );
  }
});

describe('what signS3Request signs and refuses', () => {
  it('encodes each path segment once, as RFC 3986 asks', () => {
    const paths: [string, string][] = [
      ['http://s3.test', '/'],
      ['http://s3.test/', '/'],
      ['http://s3.test/rampart/files/', '/rampart/files/'],
      ['http://s3.test/rampart/a b+c', '/rampart/a%20b%2Bc'],
      ['http://s3.test/rampart/~-._AZaz09', '/rampart/~-._AZaz09'],
      ["http://s3.test/rampart/!*'()$&,;=:@", '/rampart/%21%2A%27%28%29%24%26%2C%3B%3D%3A%40'],
      ['http://s3.test/rampart/already%20encoded', '/rampart/already%20encoded'],
      ['http://s3.test/rampart/caf\u00e9', '/rampart/caf%C3%A9'],
      ['http://s3.test/rampart/caf%C3%A9', '/rampart/caf%C3%A9'],
    ];
    for (const [url, path] of paths) {
      const { authorization } = signS3Request({ ...TEST_INPUT, url });
      expect(signatureOf(authorization), url).toBe(
        awsSignature(bodilessCanonical('GET', path, '', 's3.test'), AMZ_DATE, 'us-east-1', SECRET),
      );
    }
  });

  it('sorts query pairs by name, then by value, and keeps empty values', () => {
    const queries: [string, string][] = [
      ['?b=2&a=1&a=0&c', 'a=0&a=1&b=2&c='],
      ['?a-b=1&a=2', 'a=2&a-b=1'],
      ['?k=%7E%20x&j=', 'j=&k=~%20x'],
      ['?list-type=2&prefix=files%2F', 'list-type=2&prefix=files%2F'],
    ];
    for (const [query, canonical] of queries) {
      const url = `http://s3.test/rampart${query}`;
      const { authorization } = signS3Request({ ...TEST_INPUT, url });
      expect(signatureOf(authorization), url).toBe(
        awsSignature(
          bodilessCanonical('GET', '/rampart', canonical, 's3.test'),
          AMZ_DATE,
          'us-east-1',
          SECRET,
        ),
      );
    }
  });

  it('signs header values trimmed, with inner runs of spaces collapsed', () => {
    const headers = signS3Request({
      ...TEST_INPUT,
      headers: { 'X-Amz-Meta-Note': '  two   words  ' },
    });
    // Sent as given (fetch trims the ends itself); signed in the canonical form.
    expect(headers['x-amz-meta-note']).toBe('  two   words  ');
    const canonical = [
      'GET',
      '/rampart',
      '',
      'host:s3.test',
      `x-amz-content-sha256:${EMPTY_SHA256}`,
      `x-amz-date:${AMZ_DATE}`,
      'x-amz-meta-note:two words',
      '',
      'host;x-amz-content-sha256;x-amz-date;x-amz-meta-note',
      EMPTY_SHA256,
    ].join('\n');
    expect(signatureOf(headers.authorization)).toBe(
      awsSignature(canonical, AMZ_DATE, 'us-east-1', SECRET),
    );
  });

  it('is pure: the same input gives the same headers, and nothing given changes', () => {
    const given = { 'Content-Type': 'application/octet-stream' };
    const input: SignS3RequestInput = { ...TEST_INPUT, method: 'PUT', headers: given };
    const first = signS3Request(input);
    expect(signS3Request(input)).toEqual(first);
    expect(given).toEqual({ 'Content-Type': 'application/octet-stream' });
    expect(input.now.toISOString()).toBe('2026-11-29T10:15:30.456Z');
    // A second later is another date, so another signature.
    const later = signS3Request({ ...input, now: new Date(AT.getTime() + 1000) });
    expect(later['x-amz-date']).toBe('20261129T101531Z');
    expect(later.authorization).not.toBe(first.authorization);
  });

  it('refuses what it cannot sign, and no error names a credential', () => {
    const refusals: [string, Partial<SignS3RequestInput>][] = [
      ['a host header', { headers: { Host: 'other.test' } }],
      ['an authorization header', { headers: { authorization: 'AWS4-HMAC-SHA256 x' } }],
      ['its own x-amz-date', { headers: { 'X-Amz-Date': '20200101T000000Z' } }],
      ['its own payload hash', { headers: { 'x-amz-content-sha256': EMPTY_SHA256 } }],
      ['a header given twice', { headers: { Range: 'bytes=0-1', range: 'bytes=0-2' } }],
      ['a line break in a value', { headers: { 'x-amz-meta-a': `one\r\n${SECRET}` } }],
      ['a header name that is not a token', { headers: { [`bad ${SECRET}`]: 'x' } }],
      ['an unsigned payload', { payloadSha256: 'UNSIGNED-PAYLOAD' }],
      ['an upper-case payload hash', { payloadSha256: EMPTY_SHA256.toUpperCase() }],
      ['an invalid date', { now: new Date(Number.NaN) }],
      ['a lower-case method', { method: 'get' }],
      ['not a URL', { url: `not a url ${SECRET}` }],
      ['a URL that is not http or https', { url: 'ftp://s3.test/rampart' }],
      ['a URL with credentials in it', { url: `http://${KEY_ID}:${SECRET}@s3.test/rampart` }],
      ['a URL with a fragment', { url: 'http://s3.test/rampart#part' }],
      ['a path that is not percent-encoding', { url: 'http://s3.test/rampart/%zz' }],
      ['a query that is not percent-encoding', { url: 'http://s3.test/rampart?a=%zz' }],
      ['a region that is not a region', { region: 'us-east-1/s3' }],
    ];
    for (const [label, change] of refusals) {
      let thrown: unknown = null;
      try {
        signS3Request({ ...TEST_INPUT, ...change });
      } catch (error) {
        thrown = error;
      }
      expect(thrown, label).toBeInstanceOf(Error);
      const text = [
        String(thrown),
        JSON.stringify(thrown),
        thrown instanceof Error ? (thrown.stack ?? '') : '',
      ].join(' ');
      expect(text, label).not.toContain(SECRET);
      expect(text, label).not.toContain(KEY_ID);
    }
  });
});
