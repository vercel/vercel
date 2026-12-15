import { join } from 'path';
import { rm, writeFile } from 'fs/promises';
import stripAnsi from 'strip-ansi';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import api from '../../../../src/commands/api';
import { runTagOperation } from '../../../../src/commands/api/index';
import { API_BASE_URL } from '../../../../src/commands/api/constants';
import {
  buildRequestForResolvedOperation,
  getMissingRequiredOperationParams,
  getUnsetOptionalOperationParams,
  parseOperationKeyValuePairs,
} from '../../../../src/commands/api/operation-request-builder';
import {
  appendQueryParams,
  buildRequest,
  generateCurlCommand,
  InvalidQueryParamError,
  parseQueryParams,
} from '../../../../src/commands/api/request-builder';
import type { EndpointInfo } from '../../../../src/commands/api/types';
import output from '../../../../src/output-manager';
import getGlobalPathConfig from '../../../../src/util/config/global-path';
import chars from '../../../../src/util/output/chars';
import {
  CACHE_FILE,
  OPENAPI_URL,
} from '../../../../src/util/openapi/constants';
import { takeCliError } from '../../../../src/util/telemetry/cli-error';

/** The query string parameters of a request path, in order. */
function queryEntries(url: string): Array<[string, string]> {
  return [...new URL(url, API_BASE_URL).searchParams.entries()];
}

const cachedSpecPath = () => join(getGlobalPathConfig(), CACHE_FILE);

// Puts a fresh spec in the CLI's cache and refuses a fetch of the public
// spec, so a test that loses the cache fails instead of using the network.
async function useCachedSpec(paths: Record<string, unknown>) {
  await writeFile(
    cachedSpecPath(),
    JSON.stringify({
      fetchedAt: Date.now(),
      spec: {
        openapi: '3.0.3',
        info: { title: 'Test API', version: '1.0.0' },
        paths,
      },
    })
  );
  const realFetch = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    vi.fn((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(input).startsWith(OPENAPI_URL)) {
        throw new Error('The spec must come from the cache');
      }
      return realFetch(input, init);
    })
  );
}

describe('api --query', () => {
  describe('appendQueryParams', () => {
    it('adds the pairs as the query string of a path that has none', () => {
      expect(
        appendQueryParams('/v6/deployments', ['projectId=prj_123', 'limit=5'])
      ).toBe('/v6/deployments?projectId=prj_123&limit=5');
    });

    it.each([
      { label: 'undefined', pairs: undefined },
      { label: 'an empty list', pairs: [] },
    ])('returns the path as it is for $label', ({ pairs }) => {
      for (const url of ['/v2/user', '/v9/projects?limit=5', '/v2/user?#a']) {
        expect(appendQueryParams(url, pairs)).toBe(url);
      }
    });

    it.each([
      {
        label: 'a query string',
        url: '/v9/projects?limit=5',
        expected: '/v9/projects?limit=5&search=acme',
      },
      {
        label: 'a query string that ends in ?',
        url: '/v9/projects?',
        expected: '/v9/projects?search=acme',
      },
      {
        label: 'a query string that ends in &',
        url: '/v9/projects?limit=5&',
        expected: '/v9/projects?limit=5&search=acme',
      },
      {
        label: 'a fragment',
        url: '/v9/projects#top',
        expected: '/v9/projects?search=acme#top',
      },
      {
        label: 'a query string and a fragment',
        url: '/v9/projects?limit=5#top?x=1',
        expected: '/v9/projects?limit=5&search=acme#top?x=1',
      },
    ])('keeps the text of a path that has $label', ({ url, expected }) => {
      const result = appendQueryParams(url, ['search=acme']);
      expect(result).toBe(expected);
      // The request has the parameter. A fragment is not sent.
      expect(new URL(result, API_BASE_URL).searchParams.get('search')).toBe(
        'acme'
      );
    });

    it('keeps a repeated key repeated, in the order of the command line', () => {
      expect(appendQueryParams('/v1/items', ['a=1', 'b=2', 'a=3'])).toBe(
        '/v1/items?a=1&b=2&a=3'
      );
    });

    it('does not remove or replace a parameter that the path has', () => {
      const result = appendQueryParams('/v9/projects?limit=5&teamId=team_a', [
        'limit=1',
        'teamId=team_b',
      ]);
      expect(result).toBe(
        '/v9/projects?limit=5&teamId=team_a&limit=1&teamId=team_b'
      );
    });

    it('accepts an empty value, and splits at the first =', () => {
      expect(appendQueryParams('/v1/items', ['flag=', 'filter=a=b'])).toBe(
        '/v1/items?flag=&filter=a%3Db'
      );
      expect(parseQueryParams(['flag=', 'filter=a=b', 'x==='])).toEqual([
        ['flag', ''],
        ['filter', 'a=b'],
        ['x', '=='],
      ]);
    });

    it.each([
      'projectId',
      'per_page',
      'skip-metadata',
      'filter[name]',
      'expand[]',
      'metadata.owner',
      'a.b[0].c-d_e',
      '0',
    ])('accepts the key %s', key => {
      expect(parseQueryParams([`${key}=1`])).toEqual([[key, '1']]);
      expect(
        queryEntries(appendQueryParams('/v1/items', [`${key}=1`]))
      ).toEqual([[key, '1']]);
    });

    it.each([
      { label: 'an ampersand', key: 'q', value: 'a&b=c' },
      { label: 'an equals sign', key: 'q', value: 'a=b' },
      { label: 'a number sign', key: 'q', value: 'a#b' },
      { label: 'a question mark', key: 'q', value: 'a?b=c' },
      { label: 'a space', key: 'q', value: 'a b' },
      { label: 'a plus sign', key: 'q', value: 'a+b' },
      { label: 'a percent sign', key: 'q', value: '100%' },
      { label: 'a percent sequence', key: 'q', value: '%2F%26%3D%00' },
      { label: 'a slash and dots', key: 'q', value: '../../v1/secrets' },
      { label: 'a full URL', key: 'q', value: 'https://evil.example/?a=1#b' },
      { label: 'quotes', key: 'q', value: `it's "quoted" \`x\` $(id)` },
      { label: 'a line break', key: 'q', value: 'a\r\nHost: evil.example' },
      { label: 'a backslash', key: 'q', value: 'a\\b' },
      { label: 'a glob', key: 'q', value: '*?[a-z]{1,2}~' },
      { label: 'Unicode text', key: 'q', value: 'héllo wörld 你好 🚀' },
      { label: 'a key with brackets', key: 'filter[name]', value: 'a&b' },
      { label: 'a key with dots', key: '..', value: '/../x' },
    ])('sends $label as data', ({ key, value }) => {
      for (const url of ['/v1/items', '/v1/items?first=1', '/v1/items#top']) {
        const before = new URL(url, API_BASE_URL);
        const result = appendQueryParams(url, [`${key}=${value}`]);
        const after = new URL(result, API_BASE_URL);

        // The pair is one parameter, with the exact key and value.
        expect(queryEntries(result)).toEqual([
          ...queryEntries(url),
          [key, value],
        ]);
        // The pair cannot change the host, the path, or the fragment.
        expect(after.origin).toBe(API_BASE_URL);
        expect(after.pathname).toBe(before.pathname);
        expect(after.hash).toBe(before.hash);
        // The added text has no character with a meaning in a URL or a shell.
        expect(result.slice(url.replace(/#.*/, '').length)).toMatch(
          /^[?&][A-Za-z0-9%*._-]+=[A-Za-z0-9%*._-]*(#top)?$/
        );
      }
    });

    it('writes a space as %20, and a plus sign as %2B', () => {
      expect(appendQueryParams('/v1/items', ['q=a b+c'])).toBe(
        '/v1/items?q=a%20b%2Bc'
      );
    });

    it('checks and encodes one million characters in linear time', () => {
      // A space is `%20`, not the `+` of `URLSearchParams`, so each character
      // of this value is three characters in the URL.
      const value = '+ &'.repeat(333_334);
      const result = appendQueryParams('/v1/items', [`q=${value}`]);
      expect(result).toHaveLength('/v1/items?q='.length + value.length * 3);
      expect(result).not.toMatch(/[+ &]/);

      // The key grammar refuses a long key that fails at its last character.
      const start = performance.now();
      expect(() => parseQueryParams([`${'a'.repeat(1_000_000)} =1`])).toThrow(
        InvalidQueryParamError
      );
      expect(performance.now() - start).toBeLessThan(1000);
    });

    it.each([
      { label: 'no equals sign', pairs: ['vca_secret'], positions: '1' },
      { label: 'an empty key', pairs: ['=vca_secret'], positions: '1' },
      { label: 'only an equals sign', pairs: ['='], positions: '1' },
      { label: 'an empty string', pairs: [''], positions: '1' },
      {
        label: 'a jq expression, as gh api -q accepts',
        pairs: ['.projects[] | select(.name=="vca_secret")'],
        positions: '1',
      },
      {
        label: 'a key with a space',
        pairs: ['a b=vca_secret'],
        positions: '1',
      },
      { label: 'a key with |', pairs: ['a|b=vca_secret'], positions: '1' },
      { label: 'a key with (', pairs: ['a(b=vca_secret'], positions: '1' },
      { label: 'a key with &', pairs: ['a&b=vca_secret'], positions: '1' },
      { label: 'a key with ?', pairs: ['?a=vca_secret'], positions: '1' },
      { label: 'a key with #', pairs: ['a#b=vca_secret'], positions: '1' },
      { label: 'a key with /', pairs: ['/../x=vca_secret'], positions: '1' },
      { label: 'a key with %', pairs: ['a%20b=vca_secret'], positions: '1' },
      { label: 'a key with quotes', pairs: ["'a'=vca_secret"], positions: '1' },
      {
        label: 'a key with a line break',
        pairs: ['a\nb=vca_secret'],
        positions: '1',
      },
      {
        label: 'a key that is not ASCII',
        pairs: ['ключ=vca_secret'],
        positions: '1',
      },
      {
        label: 'the second value',
        pairs: ['limit=5', 'vca_secret'],
        positions: '2',
      },
      {
        label: 'two values',
        pairs: ['limit=5', 'vca_secret', 'ok=1', '=vca_secret'],
        positions: '2 and 4',
      },
      {
        label: 'three values',
        pairs: ['vca_secret', 'a b=vca_secret', 'ok=1', '=vca_secret'],
        positions: '1, 2, and 4',
      },
      {
        label: 'more values than the error shows',
        pairs: ['a', 'b', 'c', 'ok=1', 'd', 'e', 'f', 'g'],
        positions: '1, 2, 3, 5, 6, and 2 more',
      },
    ])('refuses $label, and shows the position and not the value', ({
      pairs,
      positions,
    }) => {
      for (const run of [
        () => appendQueryParams('/v1/items', pairs),
        () => parseQueryParams(pairs),
      ]) {
        let thrown: unknown;
        try {
          run();
        } catch (err) {
          thrown = err;
        }
        expect(thrown).toBeInstanceOf(InvalidQueryParamError);
        const { message } = thrown as InvalidQueryParamError;
        expect(message).toBe(
          /^\d+$/.test(positions)
            ? `Can't build the request. --query value ${positions} isn't KEY=VALUE.`
            : `Can't build the request. --query values ${positions} aren't KEY=VALUE.`
        );
        expect(message).not.toContain('vca_secret');
      }
    });
  });

  describe('buildRequest', () => {
    it('adds the pairs to the URL, with no body and no change of method', async () => {
      const result = await buildRequest('/v6/deployments', {
        '--query': ['projectId=prj_123', 'limit=5'],
      });
      expect(result).toEqual({
        url: '/v6/deployments?projectId=prj_123&limit=5',
        redactedUrl: '/v6/deployments?projectId=<redacted>&limit=<redacted>',
        method: 'GET',
        headers: {},
        body: undefined,
      });
    });

    it('makes a URL for a log line that has the keys and not the values', async () => {
      const result = await buildRequest('/v1/items?typed=1#top', {
        '--query': ['token=vca_secret', 'filter[name]=vca_secret', 'empty='],
      });
      expect(result.redactedUrl).toBe(
        '/v1/items?typed=1&token=<redacted>&filter%5Bname%5D=<redacted>&empty=<redacted>#top'
      );
      expect(result.url).toBe(
        '/v1/items?typed=1&token=vca_secret&filter%5Bname%5D=vca_secret&empty=#top'
      );

      // A request without the option has no second URL.
      expect(await buildRequest('/v1/items?typed=1', {})).not.toHaveProperty(
        'redactedUrl'
      );
      expect(
        await buildRequest('/v1/items?typed=1', { '--query': [] })
      ).not.toHaveProperty('redactedUrl');
    });

    it('keeps the method of --method', async () => {
      const result = await buildRequest('/v1/items', {
        '--method': 'delete',
        '--query': ['id=1'],
      });
      expect(result.method).toBe('DELETE');
      expect(result.url).toBe('/v1/items?id=1');
      expect(result.body).toBeUndefined();
    });

    it('keeps the fields in the body, and the pairs in the URL', async () => {
      const result = await buildRequest('/v10/projects', {
        '--field': ['name=my-project'],
        '--raw-field': ['framework=nextjs'],
        '--query': ['name=from-query'],
      });
      expect(result.method).toBe('POST');
      expect(result.body).toEqual({ name: 'my-project', framework: 'nextjs' });
      expect(result.url).toBe('/v10/projects?name=from-query');
    });

    it('does not parse a type or read a file for a value', async () => {
      const result = await buildRequest('/v1/items', {
        '--query': ['a=true', 'b=42', 'c=@package.json', 'd=[1]', 'e=null'],
      });
      expect(queryEntries(result.url)).toEqual([
        ['a', 'true'],
        ['b', '42'],
        ['c', '@package.json'],
        ['d', '[1]'],
        ['e', 'null'],
      ]);
    });

    it('makes a curl command that a shell reads as one URL', async () => {
      const config = await buildRequest('/v1/items?first=1', {
        '--query': [`q=it's $(id) & more`, 'limit=5'],
      });
      const curl = generateCurlCommand(config, API_BASE_URL);
      expect(curl.split(' \\\n  ').at(-1)).toBe(
        `'${API_BASE_URL}/v1/items?first=1&q=it%27s%20%24%28id%29%20%26%20more&limit=5'`
      );
    });
  });

  describe('an OpenAPI operation', () => {
    const endpoint: EndpointInfo = {
      path: '/v1/things/{id}',
      method: 'GET',
      operationId: 'listThings',
      summary: '',
      description: '',
      tags: ['things'],
      parameters: [
        { name: 'id', in: 'path', required: true, description: '' },
        { name: 'kind', in: 'query', required: true, description: '' },
        { name: 'limit', in: 'query', required: false, description: '' },
        { name: 'teamId', in: 'query', required: false, description: '' },
      ],
    };

    it('adds the pairs after the parameters of the operation', async () => {
      const result = await buildRequestForResolvedOperation(
        endpoint,
        [],
        { '--query': ['search=a b', 'kind=second'] },
        ['id=thing_1', 'kind=first', 'limit=5']
      );
      expect(result.method).toBe('GET');
      expect(result.body).toBeUndefined();
      expect(result.url).toBe(
        '/v1/things/thing_1?kind=first&limit=5&search=a%20b&kind=second'
      );
      expect(result.redactedUrl).toBe(
        '/v1/things/thing_1?kind=first&limit=5&search=<redacted>&kind=<redacted>'
      );
    });

    it('accepts a required query parameter from --query', async () => {
      const flags = { '--query': ['kind=first'] };
      const parsed = await parseOperationKeyValuePairs(endpoint, [], flags, [
        'id=thing_1',
      ]);

      expect(
        getMissingRequiredOperationParams(endpoint, [], parsed, flags).query
      ).toEqual([]);
      expect(
        getMissingRequiredOperationParams(endpoint, [], parsed, {}).query.map(
          p => p.name
        )
      ).toEqual(['kind']);

      const result = await buildRequestForResolvedOperation(
        endpoint,
        [],
        flags,
        ['id=thing_1']
      );
      expect(result.url).toBe('/v1/things/thing_1?kind=first');
      await expect(
        buildRequestForResolvedOperation(endpoint, [], {}, ['id=thing_1'])
      ).rejects.toThrow('Missing required query option "kind"');
    });

    it('does not offer a parameter that --query supplies', async () => {
      const flags = { '--query': ['limit=5', 'teamId=team_a'] };
      const parsed = await parseOperationKeyValuePairs(endpoint, [], flags, [
        'id=thing_1',
        'kind=first',
      ]);
      expect(
        getUnsetOptionalOperationParams(endpoint, [], parsed, flags).query
      ).toEqual([]);
      expect(
        getUnsetOptionalOperationParams(endpoint, [], parsed, {}).query.map(
          p => p.name
        )
      ).toEqual(['limit', 'teamId']);
    });
  });

  describe('the command', () => {
    /** Records each request that the mock API gets for `path`. */
    function recordRequests(
      method: 'get' | 'post' | 'delete',
      path: string,
      body: (index: number) => unknown = () => ({ ok: true })
    ) {
      const requests: Array<{ url: string; body: unknown }> = [];
      client.scenario[method](path, (req, res) => {
        requests.push({ url: req.originalUrl, body: req.body });
        res.json(body(requests.length - 1));
      });
      return requests;
    }

    it.each([
      {
        label: '-q KEY=VALUE',
        argv: ['-q', 'projectId=prj_123', '-q', 'limit=5'],
      },
      {
        label: '--query KEY=VALUE',
        argv: ['--query', 'projectId=prj_123', '--query', 'limit=5'],
      },
      {
        label: '--query=KEY=VALUE',
        argv: ['--query=projectId=prj_123', '--query=limit=5'],
      },
    ])('sends a GET request with the parameters of $label', async ({
      argv,
    }) => {
      const requests = recordRequests('get', '/v6/deployments');

      client.setArgv('api', '/v6/deployments', ...argv);
      const exitCode = await api(client);

      expect(exitCode, client.stderr.getFullOutput()).toBe(0);
      expect(requests).toEqual([
        { url: '/v6/deployments?projectId=prj_123&limit=5', body: {} },
      ]);
    });

    it('accepts the options before the endpoint', async () => {
      const requests = recordRequests('get', '/v6/deployments');

      client.setArgv('api', '-q', 'limit=5', '/v6/deployments');
      expect(await api(client)).toBe(0);
      expect(requests.map(request => request.url)).toEqual([
        '/v6/deployments?limit=5',
      ]);
    });

    it('adds the parameters after the query string of the endpoint', async () => {
      const requests = recordRequests('get', '/v5/test-query');

      client.setArgv(
        'api',
        '/v5/test-query?a=1&b=typed+value',
        '-q',
        'c=2',
        '-q',
        'a=3'
      );
      expect(await api(client)).toBe(0);
      expect(requests.map(request => request.url)).toEqual([
        '/v5/test-query?a=1&b=typed+value&c=2&a=3',
      ]);
    });

    it('sends the characters of a value as data', async () => {
      const requests = recordRequests('get', '/v5/test-query');
      const value = 'a b&c=d#e?f+g/../h%2F 你好';

      client.setArgv('api', '/v5/test-query', '-q', `search=${value}`);
      expect(await api(client)).toBe(0);
      expect(requests).toHaveLength(1);
      expect(new URL(requests[0].url, API_BASE_URL).pathname).toBe(
        '/v5/test-query'
      );
      expect(queryEntries(requests[0].url)).toEqual([['search', value]]);
    });

    it('does not change the method, and does not make a body', async () => {
      const requests = recordRequests('delete', '/v5/test-query');
      client.dangerouslySkipPermissions = true;

      client.setArgv('api', '/v5/test-query', '-X', 'DELETE', '-q', 'id=1');
      expect(await api(client)).toBe(0);
      expect(requests).toEqual([{ url: '/v5/test-query?id=1', body: {} }]);
    });

    it('keeps -F fields in the body of a POST request', async () => {
      const requests = recordRequests('post', '/v5/test-query');

      client.setArgv(
        'api',
        '/v5/test-query',
        '-F',
        'name=my-project',
        '-q',
        'name=from-query'
      );
      expect(await api(client)).toBe(0);
      expect(requests).toEqual([
        {
          url: '/v5/test-query?name=from-query',
          body: { name: 'my-project' },
        },
      ]);
    });

    describe('the team of the request', () => {
      it('adds the current team to the other parameters', async () => {
        client.config.currentTeam = 'team_abc123';
        const requests = recordRequests('get', '/v9/projects');

        client.setArgv('api', '/v9/projects', '-q', 'limit=1');
        expect(await api(client)).toBe(0);
        expect(requests).toHaveLength(1);
        expect(queryEntries(requests[0].url)).toEqual([
          ['limit', '1'],
          ['teamId', 'team_abc123'],
        ]);
      });

      it('sends the teamId of --query, and adds no second teamId', async () => {
        // `--scope` sets the current team of the run.
        client.config.currentTeam = 'team_abc123';
        const requests = recordRequests('get', '/v9/projects');

        client.setArgv('api', '/v9/projects', '-q', 'teamId=team_explicit');
        expect(await api(client)).toBe(0);
        expect(requests.map(request => request.url)).toEqual([
          '/v9/projects?teamId=team_explicit',
        ]);
      });

      it.each([
        'teamId=team_explicit',
        'teamId=',
      ])('sends %s as the same request as the endpoint with it', async pair => {
        client.config.currentTeam = 'team_abc123';
        const requests = recordRequests('get', '/v9/projects');

        client.setArgv('api', `/v9/projects?${pair}`);
        expect(await api(client)).toBe(0);
        client.setArgv('api', '/v9/projects', '-q', pair);
        expect(await api(client)).toBe(0);

        expect(requests.map(request => request.url)).toEqual([
          `/v9/projects?${pair}`,
          `/v9/projects?${pair}`,
        ]);
      });

      it('leaves out the current team for an orgId of --query', async () => {
        client.config.currentTeam = 'team_abc123';
        const requests = recordRequests('get', '/v2/budgets');

        client.setArgv('api', '/v2/budgets', '-q', 'orgId=org_123');
        expect(await api(client)).toBe(0);
        expect(requests.map(request => request.url)).toEqual([
          '/v2/budgets?orgId=org_123',
        ]);
      });
    });

    it('sends the parameters with each page of --paginate', async () => {
      const requests = recordRequests('get', '/v6/deployments', index => ({
        deployments: [{ uid: `dpl_${index}` }],
        pagination: { next: index === 0 ? 1700000000000 : null },
      }));

      client.setArgv(
        'api',
        '/v6/deployments',
        '--paginate',
        '-q',
        'projectId=prj_123',
        '-q',
        'limit=2',
        '-q',
        'state=READY',
        '-q',
        'state=ERROR'
      );
      expect(await api(client)).toBe(0);
      expect(requests.map(request => queryEntries(request.url))).toEqual([
        [
          ['projectId', 'prj_123'],
          ['limit', '2'],
          ['state', 'READY'],
          ['state', 'ERROR'],
        ],
        [
          ['projectId', 'prj_123'],
          ['limit', '2'],
          ['state', 'READY'],
          ['state', 'ERROR'],
          ['until', '1700000000000'],
        ],
      ]);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual([
        { uid: 'dpl_0' },
        { uid: 'dpl_1' },
      ]);
    });

    it('prints the parameters in the URL of --generate=curl', async () => {
      const fetchMock = vi.fn(async () => {
        throw new Error('no request is expected');
      });
      vi.stubGlobal('fetch', fetchMock);

      client.setArgv(
        'api',
        '/v6/deployments',
        '--generate=curl',
        '-q',
        'projectId=prj_123',
        '-q',
        'q=a b'
      );
      expect(await api(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toBe(
        "curl \\\n  -H 'Authorization: Bearer <TOKEN>' \\\n  'https://api.vercel.com/v6/deployments?projectId=prj_123&q=a%20b'\n"
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    describe('the values in debug and verbose output', () => {
      const MARKER = 'vca_marker_value';

      afterEach(() => {
        vi.restoreAllMocks();
      });

      it.each([
        { options: ['--debug'], pages: 1 },
        { options: ['--debug', '--silent'], pages: 1 },
        { options: ['--debug', '--verbose'], pages: 1 },
        { options: ['--verbose'], pages: 1 },
        { options: ['--verbose', '--silent'], pages: 1 },
        { options: ['--paginate', '--debug'], pages: 2 },
        { options: ['--paginate', '--debug', '--verbose'], pages: 2 },
      ])('has the keys and not the values with $options', async ({
        options,
        pages,
      }) => {
        const requests = recordRequests('get', '/v6/deployments', index => ({
          deployments: [{ uid: `dpl_${index}` }],
          pagination: { next: index + 1 < pages ? 1700000000000 : null },
        }));
        // The spy calls the real function, so `--debug` lines are on stderr.
        const debug = vi.spyOn(output, 'debug');

        client.setArgv(
          'api',
          '/v6/deployments?typed=1',
          ...options,
          '-q',
          `token=${MARKER}`,
          '-q',
          `filter[name]=${MARKER}`
        );
        expect(await api(client), client.stderr.getFullOutput()).toBe(0);

        // Each request has the values.
        expect(requests).toHaveLength(pages);
        for (const request of requests) {
          expect(queryEntries(request.url)).toEqual(
            expect.arrayContaining([
              ['typed', '1'],
              ['token', MARKER],
              ['filter[name]', MARKER],
            ])
          );
        }

        // No stream and no debug line has a value.
        const lines = debug.mock.calls.map(([line]) => stripAnsi(String(line)));
        expect(client.stderr.getFullOutput()).not.toContain(MARKER);
        expect(lines.join('\n')).not.toContain(MARKER);
        if (!options.includes('--silent')) {
          expect(client.stdout.getFullOutput()).not.toContain(MARKER);
        }

        // `--debug` prints one line for each request, without a query string.
        expect(
          lines.filter(line => /→ GET \S+\/v6\/deployments$/.test(line))
        ).toHaveLength(options.includes('--debug') ? pages : 0);
        expect(lines.filter(line => line.includes('?'))).toEqual(
          options.includes('--verbose')
            ? [
                // `--verbose` keeps the query string of the endpoint and the
                // key of each `--query` parameter.
                'Request: GET /v6/deployments?typed=1&token=<redacted>&filter%5Bname%5D=<redacted>',
              ]
            : []
        );
      });

      it('has the keys and not the values in the warning of an agent that skips the DELETE confirmation', async () => {
        const requests = recordRequests('delete', '/v5/test-query');
        client.isAgent = true;

        client.setArgv(
          'api',
          '/v5/test-query?typed=1',
          '-X',
          'DELETE',
          '--dangerously-skip-permissions',
          '-q',
          `token=${MARKER}`
        );
        expect(await api(client), client.stderr.getFullOutput()).toBe(0);

        expect(requests.map(request => request.url)).toEqual([
          `/v5/test-query?typed=1&token=${MARKER}`,
        ]);
        const stderr = stripAnsi(client.stderr.getFullOutput());
        expect(stderr).toContain(
          'This operation will delete data: /v5/test-query?typed=1&token=<redacted>\n'
        );
        expect(stderr).not.toContain(MARKER);
      });
    });

    describe('a value that is not KEY=VALUE', () => {
      function refuseEveryFetch() {
        const fetchMock = vi.fn(async () => {
          throw new Error('no request is expected');
        });
        vi.stubGlobal('fetch', fetchMock);
        return fetchMock;
      }

      it.each([
        {
          label: 'no equals sign',
          argv: ['/v2/user', '-q', 'vca_secret'],
          position: 1,
        },
        {
          label: 'an empty key',
          argv: ['/v2/user', '--query==vca_secret'],
          position: 1,
        },
        {
          // `gh api -q` takes a jq expression. This one has a `=`.
          label: 'a jq expression',
          argv: ['/v2/user', '-q', '.projects[] | select(.name=="vca_secret")'],
          position: 1,
        },
        {
          label: 'a key with a space',
          argv: ['/v2/user', '-q', 'vca_secret key=1'],
          position: 1,
        },
        {
          label: 'a valid pair before it',
          argv: ['/v2/user', '-q', 'limit=5', '-q', 'vca_secret'],
          position: 2,
        },
        {
          label: '--generate=curl',
          argv: ['/v2/user', '--generate=curl', '-q', 'vca_secret'],
          position: 1,
        },
        {
          label: '--paginate',
          argv: ['/v2/user', '--paginate', '-q', 'vca_secret'],
          position: 1,
        },
        {
          // The check comes before the CLI reads the file of `--input`.
          label: '--input',
          argv: ['/v2/user', '--input', '/no/such/file', '-q', 'vca_secret'],
          position: 1,
        },
        {
          label: 'a method and a field',
          argv: ['/v2/user', '-X', 'POST', '-F', 'a=b', '-q', 'vca_secret'],
          position: 1,
        },
        {
          // The check comes before the endpoint prompt.
          label: 'no endpoint, at a terminal',
          argv: ['-q', 'vca_secret'],
          position: 1,
        },
      ])('is a usage error with $label', async ({ argv, position }) => {
        const fetchMock = refuseEveryFetch();

        client.setArgv('api', ...argv);
        takeCliError();
        const exitCode = await api(client);

        expect(exitCode).toBe(2);
        expect(stripAnsi(client.stderr.getFullOutput())).toBe(
          `${chars.fatal} Can't build the request. --query value ${position} isn't KEY=VALUE.\n` +
            '\n  See all options:\n    vercel api --help\n'
        );
        // Not the value, not on a stream, and not in telemetry.
        expect(client.getFullOutput()).not.toContain('vca_secret');
        expect(client.stdout.getFullOutput()).toBe('');
        expect(takeCliError()).toEqual(
          expect.objectContaining({ code: 'invalid_arguments' })
        );
        expect(
          JSON.stringify(client.telemetryEventStore.readonlyEvents)
        ).not.toContain('vca_secret');
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it('names each value that is not KEY=VALUE', async () => {
        const fetchMock = refuseEveryFetch();

        client.setArgv(
          'api',
          '/v2/user',
          '-q',
          'vca_secret',
          '-q',
          'limit=5',
          '-q',
          '=vca_secret'
        );
        expect(await api(client)).toBe(2);
        expect(stripAnsi(client.stderr.getFullOutput())).toContain(
          `${chars.fatal} Can't build the request. --query values 1 and 3 aren't KEY=VALUE.\n`
        );
        expect(client.getFullOutput()).not.toContain('vca_secret');
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it('is a usage error when the option has no value', async () => {
        const fetchMock = refuseEveryFetch();

        client.setArgv('api', '/v2/user', '-q');
        const exitCode = await api(client);

        expect(exitCode).toBe(2);
        expect(client.stderr.getFullOutput()).toContain('--query');
        expect(fetchMock).not.toHaveBeenCalled();
      });
    });

    it('is in the help of api with an example, and is not an option of api list', async () => {
      client.setArgv('api', '--help');
      expect(await api(client)).toBe(0);
      const help = stripAnsi(client.getFullOutput());
      expect(help).toMatch(/-q, --query <KEY=VALUE>/);
      expect(help).toContain(
        'vercel api /v6/deployments -q projectId=prj_abc123 -q limit=5'
      );

      client.reset();
      client.setArgv('api', 'list', '--help');
      expect(await api(client)).toBe(0);
      expect(stripAnsi(client.getFullOutput())).not.toContain('--query');

      const fetchMock = vi.fn(async () => {
        throw new Error('no request is expected');
      });
      vi.stubGlobal('fetch', fetchMock);
      client.reset();
      client.setArgv('api', 'list', '-q', 'limit=5');
      expect(await api(client)).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        'unknown or unexpected option: -q'
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    describe('telemetry', () => {
      it.each([
        { argv: ['-q', 'token=vca_secret'], value: 'ONE' },
        {
          argv: ['-q', 'token=vca_secret', '-q', 'vca_secret_key=1'],
          value: 'MANY',
        },
      ])('records how many values the option has: $value', async ({
        argv,
        value,
      }) => {
        recordRequests('get', '/v6/deployments');

        client.setArgv('api', '/v6/deployments', ...argv);
        expect(await api(client)).toBe(0);

        const events = client.telemetryEventStore.readonlyEvents;
        expect(events.filter(event => event.key === 'option:query')).toEqual([
          expect.objectContaining({ key: 'option:query', value }),
        ]);
        // The endpoint is the argument, without the values of the option.
        expect(
          events.find(event => event.key === 'argument:endpoint')?.value
        ).toBe('/v6/deployments');
        expect(JSON.stringify(events)).not.toContain('vca_secret');
      });
    });
  });

  describe('the endpoint prompt', () => {
    // `vercel api` with no endpoint, at a terminal: a person picks the
    // endpoint, then answers a prompt for each parameter.
    const paths = {
      '/v1/things/{id}': {
        get: {
          operationId: 'listThings',
          tags: ['things'],
          parameters: [
            { name: 'id', in: 'path', required: true },
            { name: 'kind', in: 'query', required: true },
            { name: 'limit', in: 'query' },
            { name: 'cursor', in: 'query' },
            { name: 'teamId', in: 'query' },
          ],
        },
      },
    };

    /**
     * Answers the prompts: picks the endpoint, gives `PROMPTED` for each text
     * prompt, and selects `selected` in each list of optional parameters.
     * Returns the text prompts and the lists that the command showed.
     */
    function answerPrompts(selected: string[] = []) {
      const asked: string[] = [];
      const offered: string[][] = [];
      vi.spyOn(client.input, 'search').mockImplementation((async (opts: {
        source: (
          term: string | undefined,
          opt: { signal: AbortSignal }
        ) => Promise<Array<{ value: { path: string } }>>;
      }) => {
        const choices = await opts.source(undefined, {
          signal: new AbortController().signal,
        });
        return choices.find(choice => choice.value.path === '/v1/things/{id}')
          ?.value;
      }) as never);
      vi.spyOn(client.input, 'text').mockImplementation((async (opts: {
        message: string;
      }) => {
        asked.push(stripAnsi(opts.message));
        return 'PROMPTED';
      }) as never);
      vi.spyOn(client.input, 'checkbox').mockImplementation((async (opts: {
        choices: Array<{ value: string }>;
      }) => {
        const values = opts.choices.map(choice => choice.value);
        offered.push(values);
        return selected.filter(value => values.includes(value));
      }) as never);
      return { asked, offered };
    }

    function recordThings() {
      const urls: string[] = [];
      client.scenario.get('/v1/things/:id', (req, res) => {
        urls.push(req.originalUrl);
        res.json({ things: [] });
      });
      return urls;
    }

    afterEach(async () => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      await rm(cachedSpecPath(), { force: true });
    });

    it('does not ask for a required parameter that --query supplies, and does not offer an optional one', async () => {
      await useCachedSpec(paths);
      const urls = recordThings();
      const { asked, offered } = answerPrompts();

      // `id` is a path parameter. A `--query` value with that key is a query
      // parameter, and the path parameter keeps its prompt.
      client.setArgv(
        'api',
        '-q',
        'kind=first',
        '-q',
        'limit=5',
        '-q',
        'id=from-query'
      );
      expect(await api(client), client.stderr.getFullOutput()).toBe(0);

      expect(asked).toEqual(['Enter value for {id}:']);
      expect(offered).toEqual([['cursor']]);
      expect(urls).toEqual([
        '/v1/things/PROMPTED?kind=first&limit=5&id=from-query',
      ]);
    });

    it('asks for a required parameter that --query does not supply', async () => {
      await useCachedSpec(paths);
      const urls = recordThings();
      const { asked, offered } = answerPrompts(['cursor']);

      client.setArgv('api', '-q', 'limit=5');
      expect(await api(client), client.stderr.getFullOutput()).toBe(0);

      expect(asked).toEqual([
        'Enter value for {id}:',
        'Enter value for kind:',
        'Enter value for cursor:',
      ]);
      expect(offered).toEqual([['cursor']]);
      expect(urls).toEqual([
        '/v1/things/PROMPTED?kind=PROMPTED&cursor=PROMPTED&limit=5',
      ]);
    });

    it('shows no list when --query supplies each optional parameter', async () => {
      await useCachedSpec(paths);
      const urls = recordThings();
      const { asked, offered } = answerPrompts();

      client.setArgv(
        'api',
        '-q',
        'kind=first',
        '-q',
        'limit=5',
        '-q',
        'cursor=abc'
      );
      expect(await api(client), client.stderr.getFullOutput()).toBe(0);

      expect(asked).toEqual(['Enter value for {id}:']);
      expect(offered).toEqual([]);
      expect(urls).toEqual([
        '/v1/things/PROMPTED?kind=first&limit=5&cursor=abc',
      ]);
    });
  });

  describe('runTagOperation', () => {
    const paths = {
      '/v1/things': {
        get: {
          operationId: 'listThings',
          tags: ['things'],
          parameters: [
            { name: 'kind', in: 'query', required: true },
            { name: 'limit', in: 'query' },
          ],
        },
      },
    };

    afterEach(async () => {
      vi.unstubAllGlobals();
      await rm(cachedSpecPath(), { force: true });
    });

    it('sends the parameters, and accepts a required one from --query', async () => {
      await useCachedSpec(paths);
      const urls: string[] = [];
      client.scenario.get('/v1/things', (req, res) => {
        urls.push(req.originalUrl);
        res.json({ things: [] });
      });

      const exitCode = await runTagOperation(client, {
        tag: 'things',
        operationId: 'listThings',
        flags: { '--query': ['kind=first', 'search=a b'] },
        positionalOperationFields: ['limit=5'],
      });

      expect(exitCode, client.stderr.getFullOutput()).toBe(0);
      expect(urls).toEqual(['/v1/things?limit=5&kind=first&search=a%20b']);
      const events = client.telemetryEventStore.readonlyEvents;
      expect(events.filter(event => event.key === 'option:query')).toEqual([
        expect.objectContaining({ value: 'MANY' }),
      ]);
    });

    it('refuses a value that is not KEY=VALUE before the spec loads', async () => {
      const fetchMock = vi.fn(async () => {
        throw new Error('no request is expected');
      });
      vi.stubGlobal('fetch', fetchMock);

      const exitCode = await runTagOperation(client, {
        tag: 'things',
        operationId: 'listThings',
        flags: { '--query': ['vca_secret'] },
        positionalOperationFields: [],
      });

      expect(exitCode).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        "Can't build the request. --query value 1 isn't KEY=VALUE."
      );
      expect(client.getFullOutput()).not.toContain('vca_secret');
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});
