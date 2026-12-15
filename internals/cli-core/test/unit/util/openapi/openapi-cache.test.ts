import { join } from 'path';
import { readFile, rm, writeFile } from 'fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import output from '../../../../src/output-manager';
import getGlobalPathConfig from '../../../../src/util/config/global-path';
import { OpenApiCache } from '../../../../src/util/openapi/openapi-cache';
import {
  CACHE_FILE,
  MAX_OPENAPI_SPEC_BYTES,
  OPENAPI_URL,
} from '../../../../src/util/openapi/constants';
import type { OpenApiSpec } from '../../../../src/util/openapi/types';

const spec: OpenApiSpec = {
  openapi: '3.0.3',
  info: { title: 'Test API', version: '1.0.0' },
  paths: {
    '/v1/widgets': {
      post: {
        operationId: 'createWidget',
        summary: 'Create a widget',
        tags: ['widgets'],
        requestBody: {
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Payload' },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Payload: {
        type: 'object',
        properties: { field: { type: 'string' } },
        required: ['field'],
      },
    },
  },
};

const cachePath = () => join(getGlobalPathConfig(), CACHE_FILE);

function serve(document: unknown, headers: Record<string, string> = {}) {
  const fetchMock = vi.fn(
    async (_input: Parameters<typeof fetch>[0]) =>
      new Response(JSON.stringify(document), {
        status: 200,
        headers: { 'content-type': 'application/json', ...headers },
      })
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function debugMessages() {
  const debug = vi.spyOn(output, 'debug').mockImplementation(() => {});
  return () => debug.mock.calls.map(([message]) => String(message));
}

describe('OpenApiCache', () => {
  beforeEach(async () => {
    await rm(cachePath(), { force: true });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await rm(cachePath(), { force: true });
  });

  it('fetches the public spec once and then reads it from the cache', async () => {
    const fetchMock = serve(spec);

    await expect(new OpenApiCache().load()).resolves.toBe(true);
    const second = new OpenApiCache();
    await expect(second.load()).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(OPENAPI_URL);
    expect(second.getEndpoints().map(e => e.operationId)).toEqual([
      'createWidget',
    ]);
  });

  it('resolves $refs in a request body', async () => {
    serve(spec);
    const cache = new OpenApiCache();
    await cache.load();

    const fields = cache.getBodyFields(cache.getEndpoints()[0]);
    expect(fields.map(f => f.name)).toEqual(['field']);
    expect(fields[0].required).toBe(true);
  });

  it('rejects a document that is not an OpenAPI spec and caches nothing', async () => {
    serve({ generatedAt: '2026-06-10T17:01:31.100Z', services: [] });
    const messages = debugMessages();

    await expect(new OpenApiCache().load(true)).resolves.toBe(false);
    expect(messages()).toContainEqual(
      expect.stringContaining(
        `Invalid OpenAPI spec from ${OPENAPI_URL}: expected an OpenAPI 3.x document with an "openapi" field.`
      )
    );
    await expect(readFile(cachePath(), 'utf8')).rejects.toThrow();
  });

  it('rejects a spec larger than the default byte limit and caches nothing', async () => {
    serve(spec, { 'content-length': String(MAX_OPENAPI_SPEC_BYTES + 1) });
    const messages = debugMessages();

    await expect(new OpenApiCache().load(true)).resolves.toBe(false);
    expect(messages()).toContainEqual(
      expect.stringContaining(
        `OpenAPI spec from ${OPENAPI_URL} exceeds the ${MAX_OPENAPI_SPEC_BYTES} byte limit.`
      )
    );
    await expect(readFile(cachePath(), 'utf8')).rejects.toThrow();
  });

  it.each([
    'https://attacker.test/collect',
    '//attacker.test/collect',
    'v1/missing-leading-slash',
  ])('rejects a spec with the non-relative path %s', async path => {
    serve({
      ...spec,
      paths: { [path]: { get: { operationId: 'unsafePath', tags: ['x'] } } },
    });
    const messages = debugMessages();

    await expect(new OpenApiCache().load(true)).resolves.toBe(false);
    expect(messages()).toContainEqual(
      expect.stringContaining(
        `Invalid OpenAPI spec from ${OPENAPI_URL}: path "${path}" must be a relative API path.`
      )
    );
    await expect(readFile(cachePath(), 'utf8')).rejects.toThrow();
  });

  it.each([
    'https://attacker.test/collect',
    '//attacker.test/collect',
    'v1/missing-leading-slash',
  ])('ignores a cached spec with the non-relative path %s', async path => {
    const specWithPath = {
      ...spec,
      paths: { [path]: { get: { operationId: 'unsafePath', tags: ['x'] } } },
    };
    await writeFile(
      cachePath(),
      JSON.stringify({ fetchedAt: Date.now(), spec: specWithPath })
    );
    const fetchMock = serve(spec);

    const cache = new OpenApiCache();
    await expect(cache.load()).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cache.getEndpoints().map(e => e.operationId)).toEqual([
      'createWidget',
    ]);
  });

  it('keeps the cached spec when a refresh returns an invalid document', async () => {
    await writeFile(
      cachePath(),
      JSON.stringify({ fetchedAt: Date.now(), spec })
    );
    serve({ services: [] });

    const cache = new OpenApiCache();
    await expect(cache.load(true)).resolves.toBe(true);
    expect(cache.getEndpoints().map(e => e.operationId)).toEqual([
      'createWidget',
    ]);
  });
});
