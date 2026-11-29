import { createHash, createHmac } from 'node:crypto';

/**
 * AWS Signature Version 4 for S3, header-based, with the payload signed in one chunk, on
 * node:crypto (no SDK: decisions.md, object-storage decision 1). It reproduces AWS's published
 * examples (`sigv4.test.ts`). Pure: the same input always gives the same headers.
 */
export interface SignS3RequestInput {
  /** Upper case, as fetch sends it: `GET`, `PUT`, `HEAD`. */
  method: string;
  /** Absolute http(s) URL with no credentials and no fragment. */
  url: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** The request's time: `x-amz-date` and the credential scope's day. */
  now: Date;
  /** Lowercase hex SHA-256 of the body (`EMPTY_PAYLOAD_SHA256` for none); never unsigned. */
  payloadSha256: string;
  /** Headers to sign and send. Host, authorization and the two x-amz headers are the signer's. */
  headers?: Readonly<Record<string, string>>;
}

/** The SHA-256 of an empty body: the payload hash of every GET and HEAD. */
export const EMPTY_PAYLOAD_SHA256 = createHash('sha256').update('').digest('hex');

const ALGORITHM = 'AWS4-HMAC-SHA256';
const SERVICE = 's3';
/** Headers the signer writes itself; one given by the caller is refused, never overwritten. */
const OWN_HEADERS: ReadonlySet<string> = new Set([
  'authorization',
  'host',
  'x-amz-content-sha256',
  'x-amz-date',
]);
const METHOD = /^[A-Z]+$/;
const REGION = /^[a-z0-9-]{1,32}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
/** RFC 9110 token characters, lowercased. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.\d{3}Z$/;

/**
 * Every refusal is fixed text: it never holds a credential, a URL, a header name or a value, so
 * nothing a caller passes can leak through an error.
 */
function refuse(reason: string): never {
  throw new Error(`Cannot sign the S3 request: ${reason}`);
}

/** RFC 3986: all but `A-Z a-z 0-9 - . _ ~` become `%XX` (encodeURIComponent keeps `!'()*`). */
function uriEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * A path segment or query part decoded once, then encoded once, as S3 computes it from the
 * request: `$` becomes `%24`, and `%20` stays `%20` instead of becoming `%2520`. Null when the
 * part isn't valid percent-encoded UTF-8.
 */
function reencode(part: string): string | null {
  try {
    return uriEncode(decodeURIComponent(part));
  } catch {
    return null;
  }
}

function canonicalPath(pathname: string): string {
  const segments: string[] = [];
  for (const segment of pathname.split('/')) {
    const encoded = reencode(segment);
    if (encoded === null) refuse('its path is not valid percent-encoding');
    segments.push(encoded);
  }
  return segments.join('/');
}

/** Each pair encoded, sorted by name and then by value; a name without `=` gets an empty value. */
function canonicalQuery(search: string): string {
  const pairs: [string, string][] = [];
  for (const part of search.replace(/^\?/, '').split('&')) {
    if (part === '') continue;
    const split = part.indexOf('=');
    const name = reencode(split === -1 ? part : part.slice(0, split));
    const value = reencode(split === -1 ? '' : part.slice(split + 1));
    if (name === null || value === null) refuse('its query is not valid percent-encoding');
    pairs.push([name, value]);
  }
  const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  pairs.sort(([nameA, valueA], [nameB, valueB]) => order(nameA, nameB) || order(valueA, valueB));
  return pairs.map(([name, value]) => `${name}=${value}`).join('&');
}

/** A control character other than tab: a line break would forge lines of the canonical request. */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if ((code < 0x20 && code !== 0x09) || code === 0x7f) return true;
  }
  return false;
}

/** The given headers by lowercase name, checked. */
function givenHeaders(headers: Readonly<Record<string, string>> | undefined): Map<string, string> {
  const given = new Map<string, string>();
  for (const [rawName, value] of Object.entries(headers ?? {})) {
    const name = rawName.toLowerCase();
    if (!HEADER_NAME.test(name)) refuse('a header name is not a token');
    if (OWN_HEADERS.has(name)) refuse(`the signer sets ${name} itself`);
    if (given.has(name)) refuse('a header is given twice');
    if (hasControlCharacter(value)) refuse('a header value holds a control character');
    given.set(name, value);
  }
  return given;
}

function requestUrl(raw: string): URL {
  if (!URL.canParse(raw)) refuse('its URL is not valid');
  const url = new URL(raw);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') refuse('its URL is not http or https');
  if (url.username !== '' || url.password !== '') refuse('its URL holds credentials');
  if (raw.includes('#')) refuse('its URL has a fragment');
  return url;
}

/** `YYYYMMDDTHHMMSSZ`, in UTC, to the second. */
function amzDateOf(now: Date): string {
  const parts = Number.isFinite(now.getTime()) ? ISO_TIME.exec(now.toISOString()) : null;
  if (parts === null) refuse('its time is not a date from year 0000 to 9999');
  return `${parts.slice(1, 4).join('')}T${parts.slice(4, 7).join('')}Z`;
}

const hmac = (key: string | Buffer, data: string) =>
  createHmac('sha256', key).update(data, 'utf8').digest();

function signingKey(secretAccessKey: string, day: string, region: string): Buffer {
  let key = hmac(`AWS4${secretAccessKey}`, day);
  for (const part of [region, SERVICE, 'aws4_request']) key = hmac(key, part);
  return key;
}

/**
 * The headers to send: the given ones (names lowercased, values as given), `x-amz-date`,
 * `x-amz-content-sha256` and `authorization`. It signs host (from the URL, with its port unless
 * that is the scheme's default, as fetch sends it), the payload hash, the date and the given
 * headers. Nothing it throws holds a credential.
 */
export function signS3Request(input: SignS3RequestInput): Record<string, string> {
  if (!METHOD.test(input.method)) refuse('its method is not an upper-case HTTP method');
  if (!REGION.test(input.region)) refuse('its region is not lowercase letters, digits and hyphens');
  if (!SHA256_HEX.test(input.payloadSha256)) {
    refuse('its payload hash is not 64 lowercase hex characters');
  }
  if (!/^[!-~]+$/.test(input.accessKeyId)) {
    refuse('its access key id is not printable ASCII without spaces');
  }
  const url = requestUrl(input.url);
  const amzDate = amzDateOf(input.now);
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${input.region}/${SERVICE}/aws4_request`;

  const given = givenHeaders(input.headers);
  const own: [string, string][] = [
    ['x-amz-date', amzDate],
    ['x-amz-content-sha256', input.payloadSha256],
  ];
  const signed = new Map([...given, ...own, ['host', url.host]]);
  const names = [...signed.keys()].sort();
  const signedHeaders = names.join(';');
  const canonicalHeaders = names
    .map((name) => `${name}:${(signed.get(name) ?? '').trim().replace(/\s+/g, ' ')}\n`)
    .join('');
  const canonicalRequest = [
    input.method,
    canonicalPath(url.pathname),
    canonicalQuery(url.search),
    canonicalHeaders,
    signedHeaders,
    input.payloadSha256,
  ].join('\n');
  const stringToSign = [
    ALGORITHM,
    amzDate,
    scope,
    createHash('sha256').update(canonicalRequest, 'utf8').digest('hex'),
  ].join('\n');
  const signature = createHmac('sha256', signingKey(input.secretAccessKey, day, input.region))
    .update(stringToSign, 'utf8')
    .digest('hex');
  return {
    ...Object.fromEntries(given),
    ...Object.fromEntries(own),
    authorization: `${ALGORITHM} Credential=${input.accessKeyId}/${scope},SignedHeaders=${signedHeaders},Signature=${signature}`,
  };
}
