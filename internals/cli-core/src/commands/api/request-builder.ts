import { readFile } from 'fs/promises';
import { resolve } from 'path';
import type { JSONObject, JSONValue } from '@vercel-internals/types';
import type { RequestConfig, ParsedFlags } from './types';

/**
 * Build a request configuration from CLI flags
 */
export async function buildRequest(
  endpoint: string,
  flags: ParsedFlags
): Promise<RequestConfig> {
  const headers: Record<string, string> = {};
  let body: JSONObject | string | undefined;

  // Parse custom headers (-H key:value)
  const customHeaders = flags['--header'] || [];
  for (const header of customHeaders) {
    const colonIndex = header.indexOf(':');
    if (colonIndex > 0) {
      const key = header.substring(0, colonIndex).trim();
      const value = header.substring(colonIndex + 1).trim();
      headers[key] = value;
    }
  }

  // Build body from fields
  const fields = flags['--field'] || [];
  const rawFields = flags['--raw-field'] || [];

  if (fields.length > 0 || rawFields.length > 0) {
    body = {};

    // Parse typed fields (-F key=value)
    for (const field of fields) {
      const { key, value } = await parseField(field, true);
      body[key] = value;
    }

    // Parse raw (string) fields (-f key=value)
    for (const field of rawFields) {
      const { key, value } = await parseField(field, false);
      body[key] = value;
    }
  }

  // Read body from file (--input)
  if (flags['--input']) {
    const inputPath = flags['--input'];
    if (inputPath === '-') {
      body = await readStdin();
    } else {
      body = await readFile(resolve(inputPath), 'utf-8');
    }

    // Try to parse as JSON
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body) as JSONObject;
      } catch {
        // Keep as string if not valid JSON
      }
    }
  }

  // Determine method. A JSON body such as false, 0, or null is still a body.
  const hasBody = body !== undefined;
  let method = flags['--method']?.toUpperCase() || 'GET';
  if (!flags['--method'] && hasBody) {
    method = 'POST';
  }

  return {
    url: appendQueryParams(endpoint, flags['--query']),
    ...getRedactedUrl(endpoint, flags['--query']),
    method,
    headers,
    body,
  };
}

/** The text that a log line shows in the place of a `--query` value. */
export const REDACTED_QUERY_VALUE = '<redacted>';

/**
 * Return the `redactedUrl` field of a request that has `--query` values.
 *
 * @param url The request path before the `--query` values.
 * @param pairs The values of `--query`.
 * @returns An object with `redactedUrl`, or an empty object when `--query`
 *   is not given.
 * @example
 * getRedactedUrl('/v9/projects?limit=5', ['search=acme']);
 * // { redactedUrl: '/v9/projects?limit=5&search=<redacted>' }
 */
export function getRedactedUrl(
  url: string,
  pairs: readonly string[] | undefined
): { redactedUrl?: string } {
  if (!pairs || pairs.length === 0) {
    return {};
  }
  return { redactedUrl: appendQueryParams(url, pairs, { redactValues: true }) };
}

/**
 * A `--query` value that is not `KEY=VALUE`. This is a usage error. The
 * message gives the position of the value and never shows the value, because
 * it can be a secret.
 */
export class InvalidQueryParamError extends Error {
  code = 'invalid_arguments';
}

/**
 * The characters of a `--query` key: letters, digits, `_`, `.`, `-`, `[`,
 * and `]`. Each query parameter of the Vercel API has a name of these
 * characters. Text with other characters before the first `=` is not a query
 * parameter. An example is a jq expression, which `gh api -q` accepts.
 */
const QUERY_PARAM_KEY = /^[A-Za-z0-9_.\-[\]]+$/;

const positionList = new Intl.ListFormat('en', {
  style: 'long',
  type: 'conjunction',
});

/** The most positions that the error shows. */
const MAX_SHOWN_POSITIONS = 5;

/**
 * Parse `--query` values into key-value pairs.
 *
 * The first `=` separates the key from the value. The key must have one or
 * more of these characters: letters, digits, `_`, `.`, `-`, `[`, and `]`. The
 * value can be empty and can contain `=`. The value stays a string. There is
 * no type parsing and no `@file` syntax.
 *
 * @param pairs The values of `--query`, in the order of the command line.
 * @returns The key-value pairs, in the same order.
 * @throws {InvalidQueryParamError} If a value has no `=`, or its key is empty
 *   or has a character that a key cannot have.
 * @example
 * parseQueryParams(['limit=5', 'flag=', 'filter[name]=a=b']);
 * // [['limit', '5'], ['flag', ''], ['filter[name]', 'a=b']]
 */
export function parseQueryParams(
  pairs: readonly string[] | undefined
): Array<[key: string, value: string]> {
  const params: Array<[string, string]> = [];
  const invalid: number[] = [];
  (pairs ?? []).forEach((pair, index) => {
    const eqIndex = pair.indexOf('=');
    const key = eqIndex === -1 ? '' : pair.slice(0, eqIndex);
    if (!QUERY_PARAM_KEY.test(key)) {
      invalid.push(index + 1);
      return;
    }
    params.push([key, pair.slice(eqIndex + 1)]);
  });
  if (invalid.length > 0) {
    const shown = invalid.slice(0, MAX_SHOWN_POSITIONS).map(String);
    const hidden = invalid.length - shown.length;
    const positions = positionList.format(
      hidden > 0 ? [...shown, `${hidden} more`] : shown
    );
    throw new InvalidQueryParamError(
      `Can't build the request. --query ${
        invalid.length === 1
          ? `value ${positions} isn't`
          : `values ${positions} aren't`
      } KEY=VALUE.`
    );
  }
  return params;
}

/**
 * Return the keys of the `--query` values.
 *
 * @param pairs The values of `--query`.
 * @returns The set of keys.
 * @throws {InvalidQueryParamError} If a value is not `KEY=VALUE`.
 */
export function getQueryParamKeys(
  pairs: readonly string[] | undefined
): Set<string> {
  return new Set(parseQueryParams(pairs).map(([key]) => key));
}

/**
 * Append `--query` values to the query string of a request path.
 *
 * The function does not change the text of `url`. It adds each pair after the
 * query string that `url` has, and before a fragment. It does not remove or
 * replace a parameter that has the same key. Each key and each value is
 * percent-encoded, so a pair cannot change the host, the path, or another
 * parameter.
 *
 * @param url The request path, with or without a query string.
 * @param pairs The values of `--query`, in the order of the command line.
 * @param options.redactValues Write `<redacted>` in the place of each value.
 *   Use the result in a log line. Do not send it.
 * @returns The request path with the pairs in its query string.
 * @throws {InvalidQueryParamError} If a value is not `KEY=VALUE`.
 * @example
 * appendQueryParams('/v6/deployments', ['projectId=prj_123', 'limit=5']);
 * // '/v6/deployments?projectId=prj_123&limit=5'
 * appendQueryParams('/v9/projects?limit=5', ['search=a b&c']);
 * // '/v9/projects?limit=5&search=a%20b%26c'
 * appendQueryParams('/v9/projects', ['search=acme'], { redactValues: true });
 * // '/v9/projects?search=<redacted>'
 */
export function appendQueryParams(
  url: string,
  pairs: readonly string[] | undefined,
  { redactValues = false }: { redactValues?: boolean } = {}
): string {
  const params = parseQueryParams(pairs).map(
    ([key, value]): [string, string] => [key, redactValues ? '' : value]
  );
  if (params.length === 0) {
    return url;
  }

  // `URLSearchParams` encodes each character that has a meaning in a URL. It
  // writes a space as `+`. `%20` has the same meaning and is clear in a
  // generated curl command. A `+` in the input is `%2B` at this point.
  const query = params
    .map(
      ([key, value]) =>
        new URLSearchParams([[key, value]]).toString().replace(/\+/g, '%20') +
        (redactValues ? REDACTED_QUERY_VALUE : '')
    )
    .join('&');

  const hashIndex = url.indexOf('#');
  const path = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const fragment = hashIndex === -1 ? '' : url.slice(hashIndex);

  let separator = '?';
  if (path.includes('?')) {
    separator = path.endsWith('?') || path.endsWith('&') ? '' : '&';
  }
  return `${path}${separator}${query}${fragment}`;
}

/**
 * Parse a field string into key-value pair
 * @param field - The field string (key=value)
 * @param typed - Whether to parse value types (bool, int, file)
 */
export async function parseCliKeyValueField(
  field: string,
  typed: boolean
): Promise<{ key: string; value: JSONValue }> {
  return parseField(field, typed);
}

async function parseField(
  field: string,
  typed: boolean
): Promise<{ key: string; value: JSONValue }> {
  const eqIndex = field.indexOf('=');
  if (eqIndex === -1) {
    throw new Error(`Invalid field format: ${field}. Expected key=value`);
  }

  const key = field.substring(0, eqIndex);
  let value: JSONValue = field.substring(eqIndex + 1);

  if (typed && typeof value === 'string') {
    // File reference (@filename)
    if (value.startsWith('@')) {
      const filePath = value.substring(1);
      if (filePath === '-') {
        value = await readStdin();
      } else {
        value = await readFile(resolve(filePath), 'utf-8');
      }
      // Try to parse file contents as JSON
      if (typeof value === 'string') {
        try {
          value = JSON.parse(value);
        } catch {
          // Keep as string
        }
      }
    } else if (value === 'true') {
      value = true;
    } else if (value === 'false') {
      value = false;
    } else if (value === 'null') {
      value = null;
    } else if (/^-?\d+$/.test(value)) {
      value = parseInt(value, 10);
    } else if (/^-?\d*\.\d+$/.test(value)) {
      value = parseFloat(value);
    } else if (value.startsWith('[') || value.startsWith('{')) {
      // Try to parse JSON arrays and objects
      try {
        value = JSON.parse(value);
      } catch {
        // Keep as string if not valid JSON
      }
    }
  }

  return { key, value };
}

/**
 * Read all input from stdin
 */
export async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks as unknown as readonly Uint8Array[]).toString(
    'utf-8'
  );
}

/**
 * Format output data
 */
export function formatOutput(
  data: unknown,
  options: { raw?: boolean }
): string {
  if (options.raw) {
    if (typeof data === 'string') {
      return data;
    }
    return JSON.stringify(data);
  }

  // Pretty print JSON with 2-space indentation
  return JSON.stringify(data, null, 2);
}

const ALLOWED_METHODS = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
]);

const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function normalizeMethod(method: string): string {
  const normalized = method.toUpperCase();
  if (!ALLOWED_METHODS.has(normalized)) {
    throw new Error(`Invalid HTTP method: ${method}`);
  }
  return normalized;
}

function assertHeaderName(name: string): void {
  if (!HEADER_NAME_PATTERN.test(name)) {
    throw new Error(`Invalid header name: ${name}`);
  }
}

/**
 * Generate a curl command from a RequestConfig.
 *
 * The command has the `--query` values, not `redactedUrl`. It is the result
 * that the user asked for with `--generate=curl`, it goes to stdout, and it
 * must run as it is.
 */
export function generateCurlCommand(
  config: RequestConfig,
  baseUrl: string
): string {
  const method = normalizeMethod(config.method);
  const parts: string[] = ['curl'];

  // Method (if not GET)
  if (method !== 'GET') {
    parts.push(`-X ${method}`);
  }

  // Authorization header with placeholder
  parts.push(`-H 'Authorization: Bearer <TOKEN>'`);

  // Headers
  for (const [key, value] of Object.entries(config.headers)) {
    assertHeaderName(key);
    const header = `${key}: ${value}`;
    parts.push(`-H '${escapeShellArg(header)}'`);
  }

  // Body
  if (method !== 'GET' && config.body !== undefined) {
    const bodyStr =
      typeof config.body === 'string'
        ? config.body
        : JSON.stringify(config.body);
    parts.push(`-H 'Content-Type: application/json'`);
    parts.push(`-d '${escapeShellArg(bodyStr)}'`);
  }

  // URL (with placeholder for auth header)
  const fullUrl = `${baseUrl}${config.url}`;
  parts.push(`'${escapeShellArg(fullUrl)}'`);

  return parts.join(' \\\n  ');
}

/**
 * Escape a string for use in a shell single-quoted argument
 */
function escapeShellArg(str: string): string {
  // In single quotes, only single quotes need escaping
  // We escape by ending the quote, adding escaped quote, and starting new quote
  return str.replace(/'/g, "'\\''");
}
