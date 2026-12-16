import {
  isOpenRecord,
  type ProxyRequestRecord,
  type RecordedBody,
} from '#storm/testserver-sdk';
import { expect } from 'vitest';

// Assertions over the proxy's records.

/**
 * What these helpers read of a record. `open` is set while the request's
 * exchange hasn't ended, and `status` is missing then, and when Testserver
 * couldn't be reached.
 */
export type ApiRequest = Pick<
  ProxyRequestRecord,
  'method' | 'path' | 'query' | 'requestBody'
> & { readonly status?: number; readonly open?: true };

/** A run's requests, or anything that carries them, such as a CLI result. */
export type ApiRequests<R extends ApiRequest = ApiRequest> =
  | readonly R[]
  | { readonly requests: readonly R[] };

/**
 * Testserver's status for `record`, or `undefined` if it couldn't be reached
 * or the exchange is still open.
 */
export function statusOf(record: ProxyRequestRecord): number | undefined {
  if (isOpenRecord(record)) return undefined;
  return 'status' in record ? record.status : undefined;
}

/** `STATUS`, `open` for a request still open, or `unreachable`. */
function statusText(record: ApiRequest): string {
  if (record.open) return 'open';
  return record.status === undefined ? 'unreachable' : String(record.status);
}

/**
 * The decoded value of a JSON body. Throws when the body is missing or isn't
 * JSON, naming what it was.
 */
export function jsonBody(body: RecordedBody | undefined): unknown {
  if (body?.kind === 'json') return body.value;
  throw new Error(
    `expected a JSON body, got ${body === undefined ? 'none' : `a ${body.kind} body`}`
  );
}

/**
 * `METHOD /path STATUS` for each proxied request, in the records' order
 * (arrival), without the query string, for asserting which endpoint failed
 * and with what status:
 * `expect(requestLines(r.requests)).toContain('GET /v2/user 403')`. A request
 * whose exchange was still open when it was read shows `open`; one Testserver
 * couldn't be reached for shows `unreachable`.
 */
export function requestLines(requests: readonly ApiRequest[]): string[] {
  return requests.map(r => `${r.method} ${r.path} ${statusText(r)}`);
}

export const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type WriteMethod = (typeof WRITE_METHODS)[number];

export interface ExpectedApiWrite {
  method: WriteMethod;
  /**
   * Path template without the query string. A `:name` segment matches any one
   * segment, such as `/v10/projects/:idOrName/env`.
   */
  path: string;
  /** Values the template's `:name` segments must have. */
  params?: Record<string, unknown>;
  /** Query keys to check; other keys, such as `teamId`, are ignored. */
  query?: Record<string, unknown>;
  /**
   * Key body fields. Objects match as a subset at every level, as with
   * `toMatchObject`; arrays must match in length.
   */
  body?: unknown;
  status?: number;
}

/**
 * The template's `:name` values when `path` matches `template`, or
 * `undefined` when it doesn't.
 */
export function matchPathTemplate(
  template: string,
  path: string
): Record<string, string> | undefined {
  const want = template.split('/');
  const got = path.split('/');
  if (want.length !== got.length) return undefined;
  const params: Record<string, string> = {};
  for (const [i, segment] of want.entries()) {
    const actual = got[i];
    if (segment.length > 1 && segment.startsWith(':')) {
      if (!actual) return undefined;
      params[segment.slice(1)] = decodeURIComponent(actual);
    } else if (segment !== actual) {
      return undefined;
    }
  }
  return params;
}

function isWrite(record: ApiRequest): boolean {
  return (WRITE_METHODS as readonly string[]).includes(record.method);
}

/**
 * The fields `expectApiWrites` compares. A path that matches its expected
 * template is shown as the template, with the values in `params`. A JSON
 * body is compared by its value; any other body as recorded. An open record
 * has no status.
 */
function project(
  record: ApiRequest,
  expected: ExpectedApiWrite | undefined
): Record<string, unknown> {
  const params = expected
    ? matchPathTemplate(expected.path, record.path)
    : undefined;
  const { requestBody } = record;
  const body = requestBody?.kind === 'json' ? requestBody.value : requestBody;
  return {
    method: record.method,
    path: params && expected ? expected.path : record.path,
    ...(params ? { params } : {}),
    query: record.query,
    ...(body !== undefined ? { body } : {}),
    status: record.open ? undefined : record.status,
  };
}

function withoutUndefined(write: ExpectedApiWrite): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(write).filter(([, value]) => value !== undefined)
  );
}

/**
 * Assert the POST, PUT, PATCH and DELETE requests a run sent, in order and
 * with nothing extra. Reads aren't checked: the CLI makes reads that aren't
 * part of a command's behavior, and sends some of them concurrently.
 *
 * ```ts
 * expectApiWrites(r, [
 *   {
 *     method: 'POST',
 *     path: '/v10/projects/:idOrName/env',
 *     params: { idOrName: project.id },
 *     body: { key: 'GREETING', target: ['production'] },
 *   },
 * ]);
 * ```
 */
export function expectApiWrites(
  source: ApiRequests,
  expected: readonly ExpectedApiWrite[]
): void {
  for (const write of expected) {
    if (write.path.includes('?')) {
      throw new Error(
        `expectApiWrites: put the query for ${write.path} in \`query\`, not the path`
      );
    }
  }
  const requests = 'requests' in source ? source.requests : source;
  const writes = requests.filter(isWrite);
  const lines = requestLines(writes);
  const message = `API writes sent (${writes.length}):${
    lines.length ? `\n  ${lines.join('\n  ')}` : ' none'
  }`;
  expect(
    writes.map((write, i) => project(write, expected[i])),
    message
  ).toMatchObject(expected.map(withoutUndefined));
}
