import { describe, expect, test } from 'vitest';
import type { ProxyRequestRecord } from '#storm/testserver-sdk';
import {
  type ApiRequest,
  expectApiWrites,
  jsonBody,
  matchPathTemplate,
  requestLines,
  statusOf,
} from './requests.ts';

function request(overrides: Partial<ApiRequest>): ApiRequest {
  return {
    method: 'GET',
    path: '/v2/user',
    query: {},
    status: 200,
    ...overrides,
  };
}

const envWrite = request({
  method: 'POST',
  path: '/v10/projects/prj_1/env',
  query: { teamId: 'team_1', upsert: ['a', 'b'] },
  requestBody: {
    kind: 'json',
    value: { key: 'GREETING', value: 'hello', target: ['production'] },
  },
  status: 201,
});

describe('matchPathTemplate', () => {
  test('returns the :name values of a matching path, decoded', () => {
    expect(
      matchPathTemplate(
        '/v10/projects/:idOrName/env',
        '/v10/projects/a%2Fb/env'
      )
    ).toEqual({ idOrName: 'a/b' });
  });

  test('matches a template without parameters exactly', () => {
    expect(matchPathTemplate('/v2/user', '/v2/user')).toEqual({});
    expect(matchPathTemplate('/v2/user', '/v2/users')).toBeUndefined();
  });

  test('rejects a different segment count or an empty parameter', () => {
    expect(
      matchPathTemplate('/v9/projects/:id', '/v9/projects/p/env')
    ).toBeUndefined();
    expect(matchPathTemplate('/v9/projects/:id', '/v9/projects/')).toBe(
      undefined
    );
  });
});

describe('requestLines', () => {
  test('lists method, path and status without the query', () => {
    expect(requestLines([request({ status: 403 }), envWrite])).toEqual([
      'GET /v2/user 403',
      'POST /v10/projects/prj_1/env 201',
    ]);
  });

  test('marks a request Testserver could not be reached for', () => {
    const { status: _, ...unreachable } = request({});
    expect(requestLines([unreachable])).toEqual(['GET /v2/user unreachable']);
  });

  test('marks a request whose exchange is still open', () => {
    const { status: _, ...rest } = request({});
    expect(requestLines([{ ...rest, open: true }, request({})])).toEqual([
      'GET /v2/user open',
      'GET /v2/user 200',
    ]);
  });
});

describe('statusOf', () => {
  const base = {
    method: 'GET',
    url: '/v2/user',
    path: '/v2/user',
    query: {},
    requestHeaders: { authorization: 'Bearer <token>' },
    startedAt: 0,
    durationMs: 1,
  };

  test("gives Testserver's status, or undefined when unreachable", () => {
    const answered: ProxyRequestRecord = {
      ...base,
      status: 403,
      responseHeaders: {},
    };
    const unreachable: ProxyRequestRecord = { ...base, error: 'ECONNREFUSED' };
    expect(statusOf(answered)).toBe(403);
    expect(statusOf(unreachable)).toBeUndefined();
  });

  test('gives undefined for an open record', () => {
    const open: ProxyRequestRecord = { ...base, open: true };
    expect(statusOf(open)).toBeUndefined();
  });
});

describe('jsonBody', () => {
  test('gives the value of a JSON body', () => {
    expect(jsonBody({ kind: 'json', value: { a: 1 } })).toEqual({ a: 1 });
    expect(jsonBody({ kind: 'json', value: null })).toBeNull();
  });

  test('throws for a missing or non-JSON body, naming it', () => {
    expect(() => jsonBody(undefined)).toThrow('expected a JSON body, got none');
    expect(() => jsonBody({ kind: 'text', text: 'hi' })).toThrow(
      'expected a JSON body, got a text body'
    );
  });
});

describe('expectApiWrites', () => {
  test('passes on the writes in order, ignoring reads and extra fields', () => {
    expectApiWrites({ requests: [request({}), envWrite, request({})] }, [
      {
        method: 'POST',
        path: '/v10/projects/:idOrName/env',
        params: { idOrName: 'prj_1' },
        query: { teamId: 'team_1', upsert: ['a', 'b'] },
        body: { key: 'GREETING', target: ['production'] },
        status: 201,
      },
    ]);
  });

  test('accepts a plain array and an empty expectation', () => {
    expectApiWrites([request({})], []);
  });

  test('fails on an unexpected write, listing the writes sent', () => {
    expect(() => expectApiWrites([envWrite], [])).toThrow(
      /API writes sent \(1\):\n {2}POST \/v10\/projects\/prj_1\/env 201/
    );
  });

  test('compares an open write as having no status', () => {
    const { status: _, ...rest } = envWrite;
    const open: ApiRequest = { ...rest, open: true };
    expectApiWrites(
      [open],
      [{ method: 'POST', path: '/v10/projects/:idOrName/env' }]
    );
  });

  test('fails on an open write expected with a status, listing it as open', () => {
    const { status: _, ...rest } = envWrite;
    const open: ApiRequest = { ...rest, open: true };
    expect(() =>
      expectApiWrites(
        [open],
        [{ method: 'POST', path: '/v10/projects/:idOrName/env', status: 201 }]
      )
    ).toThrow(
      /API writes sent \(1\):\n {2}POST \/v10\/projects\/prj_1\/env open/
    );
  });

  test('compares a non-JSON body as recorded', () => {
    const form = request({
      method: 'POST',
      path: '/v1/form',
      requestBody: { kind: 'form', fields: { a: '1' } },
    });
    expectApiWrites(
      [form],
      [
        {
          method: 'POST',
          path: '/v1/form',
          body: { kind: 'form', fields: { a: '1' } },
        },
      ]
    );
  });

  test('fails on a body mismatch', () => {
    expect(() =>
      expectApiWrites(
        [envWrite],
        [
          {
            method: 'POST',
            path: '/v10/projects/:idOrName/env',
            body: { key: 'OTHER' },
          },
        ]
      )
    ).toThrow(/API writes sent/);
  });

  test('fails on a param mismatch', () => {
    expect(() =>
      expectApiWrites(
        [envWrite],
        [
          {
            method: 'POST',
            path: '/v10/projects/:idOrName/env',
            params: { idOrName: 'prj_2' },
          },
        ]
      )
    ).toThrow(/API writes sent/);
  });

  test('refuses a query in the expected path', () => {
    expect(() =>
      expectApiWrites([envWrite], [{ method: 'POST', path: '/v1/x?a=b' }])
    ).toThrow('put the query for /v1/x?a=b in `query`');
  });
});
