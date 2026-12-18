import { join } from 'path';
import { rm, writeFile } from 'fs/promises';
import stripAnsi from 'strip-ansi';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { createTeam, useTeam } from '../../../mocks/team';
import { TEAM_NOT_CHOSEN } from '../../../../src/util/client';
import api from '../../../../src/commands/api';
import { runTagOperation } from '../../../../src/commands/api/index';
import getGlobalPathConfig from '../../../../src/util/config/global-path';
import {
  CACHE_FILE,
  OPENAPI_URL,
} from '../../../../src/util/openapi/constants';
import { takeCliError } from '../../../../src/util/telemetry/cli-error';
import chars from '../../../../src/util/output/chars';

const cachedSpecPath = () => join(getGlobalPathConfig(), CACHE_FILE);

// Puts a fresh spec in the CLI's cache and refuses a fetch of the public spec,
// so a test that loses the cache fails instead of using the network.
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

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(cachedSpecPath(), { force: true });
});

describe('api', () => {
  describe('--help', () => {
    it('prints help message', async () => {
      client.setArgv('api', '--help');
      const exitCode = await api(client);
      expect(exitCode).toEqual(0);
      expect(client.getFullOutput()).toContain(
        'Make authenticated HTTP requests to the Vercel API'
      );
    });
  });

  describe('endpoint validation', () => {
    it('should reject endpoint without leading slash', async () => {
      client.setArgv('api', 'v2/user');
      const exitCode = await api(client);
      expect(exitCode).toEqual(2);
      expect(client.getFullOutput()).toContain(
        'Use an API path starting with /'
      );
    });

    it('should reject protocol-relative URLs to prevent SSRF', async () => {
      client.setArgv('api', '//evil.com/steal-token');
      const exitCode = await api(client);
      expect(exitCode).toEqual(2);
      expect(client.getFullOutput()).toContain(
        'must be a Vercel API path, not an external URL'
      );
    });

    it('should reject URLs that resolve to external hosts', async () => {
      client.setArgv('api', '//attacker.com');
      const exitCode = await api(client);
      expect(exitCode).toEqual(2);
      expect(client.getFullOutput()).toContain(
        'must be a Vercel API path, not an external URL'
      );
    });
  });

  describe('GET requests', () => {
    it('makes GET request to endpoint', async () => {
      // Use a custom endpoint to avoid conflict with useUser()
      client.scenario.get('/v5/test-endpoint', (_req, res) => {
        res.json({ data: { id: 'test_123', name: 'testdata' } });
      });

      client.setArgv('api', '/v5/test-endpoint');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
      expect(client.stdout.getFullOutput()).toContain('test_123');
      expect(client.stdout.getFullOutput()).toContain('testdata');
    });

    it('includes team scope when configured', async () => {
      client.config.currentTeam = 'team_abc123';

      client.scenario.get('/v9/projects', (req, res) => {
        expect(req.query.teamId).toBe('team_abc123');
        res.json({ projects: [] });
      });

      client.setArgv('api', '/v9/projects');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
    });
  });

  describe('organization endpoints', () => {
    it('leaves out the current team for an organization endpoint', async () => {
      client.config.currentTeam = 'team_abc123';

      client.scenario.get('/v1/organizations/org_123/teams', (req, res) => {
        expect(req.query.teamId).toBeUndefined();
        res.json({ teams: [] });
      });

      client.setArgv('api', '/v1/organizations/org_123/teams');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
    });

    it('leaves out the current team for an orgId query parameter', async () => {
      client.config.currentTeam = 'team_abc123';

      client.scenario.get('/v2/budgets', (req, res) => {
        expect(req.query.orgId).toBe('org_123');
        expect(req.query.teamId).toBeUndefined();
        res.json({ budgets: [] });
      });

      client.setArgv('api', '/v2/budgets?orgId=org_123');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
    });

    it('sends the current team to create an organization', async () => {
      client.config.currentTeam = 'team_abc123';

      client.scenario.post('/v1/organizations', (req, res) => {
        expect(req.query.teamId).toBe('team_abc123');
        res.json({ organizationId: 'org_123' });
      });

      client.setArgv('api', '/v1/organizations', '-F', 'slug=acme');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
    });
  });

  describe('user-level endpoints', () => {
    afterEach(() => {
      vi.restoreAllMocks();
      client.isAgent = false;
      client.nonInteractive = false;
      client.ignoresSavedTeam = false;
    });

    it('leaves out the current team for /v6/user/tokens even when --scope is passed', async () => {
      client.config.currentTeam = 'team_abc123';

      client.scenario.get('/v6/user/tokens', (req, res) => {
        expect(req.query.teamId).toBeUndefined();
        res.json({ tokens: [] });
      });

      client.setArgv('api', '/v6/user/tokens', '--scope', 'acme');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
    });

    it('drops the saved team for /v5/user/tokens when --scope is not passed', async () => {
      client.config.currentTeam = 'team_abc123';

      client.scenario.get('/v5/user/tokens', (req, res) => {
        expect(req.query.teamId).toBeUndefined();
        res.json({ tokens: [] });
      });

      client.setArgv('api', '/v5/user/tokens');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
    });

    it('sends teamId for /v5/user/tokens when --scope is passed explicitly', async () => {
      client.config.currentTeam = 'team_abc123';

      client.scenario.get('/v5/user/tokens', (req, res) => {
        expect(req.query.teamId).toBe('team_abc123');
        res.json({ tokens: [] });
      });

      client.setArgv('api', '/v5/user/tokens', '--scope', 'acme');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
    });

    it('leaves out the current team for /v2/user', async () => {
      client.config.currentTeam = 'team_abc123';

      client.scenario.get('/v2/user', (req, res) => {
        expect(req.query.teamId).toBeUndefined();
        res.json({ user: { id: 'user_123', username: 'alice' } });
      });

      client.setArgv('api', '/v2/user');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
    });

    it('sends the current team for POST /v3/user/tokens', async () => {
      client.config.currentTeam = 'team_abc123';

      client.scenario.post('/v3/user/tokens', (req, res) => {
        expect(req.query.teamId).toBe('team_abc123');
        res.json({ token: { id: 'tok_123' } });
      });

      client.setArgv('api', '/v3/user/tokens', '-F', 'name=ci');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
    });

    describe('in an agent run with multiple teams and no --scope', () => {
      beforeEach(() => {
        useTeam('team_first');
        const secondTeam = createTeam('team_second');
        useUser({ version: 'northstar', defaultTeamId: secondTeam.id });
        client.isAgent = true;
        client.nonInteractive = true;
        client.ignoresSavedTeam = true;
        client.config.currentTeam = TEAM_NOT_CHOSEN;
      });

      it.each([
        ['/v2/user', { user: { id: 'user_1', username: 'alice' } }],
        ['/v5/user/tokens', { tokens: [] }],
        ['/v6/user/tokens', { tokens: [] }],
        ['/v2/teams', { teams: [] }],
      ])('calls %s without requiring --scope or adding teamId', async (path, body) => {
        let seenQuery: Record<string, unknown> | undefined;
        client.scenario.get(path, (req, res) => {
          seenQuery = req.query;
          res.json(body);
        });

        client.setArgv('api', path);
        const exitCode = await api(client);

        expect(exitCode).toEqual(0);
        expect(seenQuery?.teamId).toBeUndefined();
      });

      it('still requires --scope for POST /v3/user/tokens', async () => {
        const requests: unknown[] = [];
        client.scenario.post('/v3/user/tokens', (req, res) => {
          requests.push(req.query);
          res.json({ token: { id: 'tok_1' } });
        });
        vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
          throw new Error(`exit:${code ?? 0}`);
        }) as () => never);
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        client.setArgv('api', '/v3/user/tokens', '-F', 'name=ci');
        const exitCode = await api(client);

        expect(exitCode).toBe(1);
        expect(requests).toEqual([]);
        expect(JSON.parse(String(logSpy.mock.calls[0]?.[0]))).toMatchObject({
          status: 'action_required',
          reason: 'missing_scope',
        });
      });
    });
  });

  describe('POST requests', () => {
    it('makes POST request with -F fields', async () => {
      client.scenario.post('/v10/projects', (req, res) => {
        expect(req.body.name).toBe('my-project');
        res.json({ id: 'prj_123', name: 'my-project' });
      });

      client.setArgv('api', '/v10/projects', '-F', 'name=my-project');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
      expect(client.stdout.getFullOutput()).toContain('prj_123');
    });

    it('parses typed fields correctly', async () => {
      client.scenario.post('/v10/projects', (req, res) => {
        expect(req.body.public).toBe(true);
        expect(req.body.count).toBe(42);
        expect(req.body.name).toBe('test');
        res.json({ success: true });
      });

      client.setArgv(
        'api',
        '/v10/projects',
        '-F',
        'public=true',
        '-F',
        'count=42',
        '-F',
        'name=test'
      );
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
    });

    it('uses explicit method with -X', async () => {
      client.scenario.put('/v10/projects/prj_123', (req, res) => {
        expect(req.body.name).toBe('updated');
        res.json({ id: 'prj_123', name: 'updated' });
      });

      client.setArgv(
        'api',
        '/v10/projects/prj_123',
        '-X',
        'PUT',
        '-F',
        'name=updated'
      );
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
    });
  });

  describe('DELETE requests', () => {
    it('makes DELETE request', async () => {
      client.scenario.delete('/v13/deployments/dpl_abc123', (_req, res) => {
        res.json({ uid: 'dpl_abc123' });
      });

      // Skip confirmation prompt for this test (testing request, not confirmation)
      client.dangerouslySkipPermissions = true;

      client.setArgv('api', '/v13/deployments/dpl_abc123', '-X', 'DELETE');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
    });
  });

  describe('custom headers', () => {
    it('sends custom headers', async () => {
      client.scenario.get('/v5/test-headers', (req, res) => {
        expect(req.headers['x-custom-header']).toBe('custom-value');
        res.json({ success: true });
      });

      client.setArgv(
        'api',
        '/v5/test-headers',
        '-H',
        'X-Custom-Header: custom-value'
      );
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
    });
  });

  describe('output formatting', () => {
    it('pretty prints JSON by default', async () => {
      client.scenario.get('/v5/test-format', (_req, res) => {
        res.json({ data: { id: 'test_123' } });
      });

      client.setArgv('api', '/v5/test-format');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
      // Check for indented output (pretty print)
      const output = client.stdout.getFullOutput();
      expect(output).toContain('  '); // Has indentation
    });

    it('outputs raw JSON with --raw', async () => {
      client.scenario.get('/v5/test-raw', (_req, res) => {
        res.json({ data: { id: 'raw_123' } });
      });

      client.setArgv('api', '/v5/test-raw', '--raw');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
      const output = client.stdout.getFullOutput().trim();
      // Raw output should be compact (no extra indentation)
      expect(output).toBe('{"data":{"id":"raw_123"}}');
    });
  });

  describe('response content types', () => {
    const jsonl = '{"id":"line_1"}\n{"id":"line_2"}\n';

    it('writes NDJSON before the response ends', async () => {
      let release!: () => void;
      const gate = new Promise<void>(resolve => {
        release = resolve;
      });
      client.scenario.get('/v1/test-stream', async (_req, res) => {
        res.type('application/x-ndjson').write(jsonl);
        await gate;
        res.end(jsonl);
      });

      client.setArgv('api', '/v1/test-stream');
      const result = api(client);
      try {
        await vi.waitFor(() =>
          expect(client.stdout.getFullOutput()).toBe(jsonl)
        );
      } finally {
        release();
      }
      expect(await result).toBe(0);
      expect(client.stdout.getFullOutput()).toBe(jsonl + jsonl);
    });

    it('waits for drain when stdout applies backpressure', async () => {
      let releaseSecondChunk!: () => void;
      const gate = new Promise<void>(resolve => {
        releaseSecondChunk = resolve;
      });
      client.scenario.get('/v1/test-stream-backpressure', async (_req, res) => {
        res.type('application/x-ndjson').write(jsonl);
        await gate;
        res.end(jsonl);
      });

      const originalWrite = client.stdout.write.bind(client.stdout);
      let paused = false;
      const writeSpy = vi.spyOn(client.stdout, 'write').mockImplementation(((
        ...args: Parameters<typeof originalWrite>
      ) => {
        originalWrite(...args);
        if (!paused) {
          paused = true;
          setImmediate(() => {
            client.stdout.emit('drain');
            releaseSecondChunk();
          });
          return false;
        }
        return true;
      }) as typeof client.stdout.write);

      try {
        client.setArgv('api', '/v1/test-stream-backpressure');
        const exitCode = await api(client);

        expect(exitCode).toBe(0);
        expect(paused).toBe(true);
        expect(client.stdout.getFullOutput()).toBe(jsonl + jsonl);
      } finally {
        writeSpy.mockRestore();
      }
    });

    it('returns exit code 1 and prints an error when the stream disconnects mid-response', async () => {
      let destroyConnection!: () => void;
      const gate = new Promise<void>(resolve => {
        destroyConnection = resolve;
      });
      client.scenario.get('/v1/test-stream-disconnect', async (_req, res) => {
        res.type('application/jsonl').write(jsonl);
        await gate;
        res.destroy();
      });

      client.setArgv('api', '/v1/test-stream-disconnect');
      const result = api(client);
      try {
        await vi.waitFor(() =>
          expect(client.stdout.getFullOutput()).toBe(jsonl)
        );
      } finally {
        destroyConnection();
      }

      expect(await result).toBe(1);
      expect(client.stdout.getFullOutput()).toBe(jsonl);
      expect(client.stderr.getFullOutput()).toContain('Error:');
    });

    it('prints a JSON Lines body as text by default', async () => {
      client.scenario.get('/v1/test-jsonl', (_req, res) => {
        res.type('application/jsonl').send(jsonl);
      });

      client.setArgv('api', '/v1/test-jsonl');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
      expect(client.stdout.getFullOutput()).toBe(jsonl);
    });

    it('prints a JSON Lines body as text with --raw', async () => {
      client.scenario.get('/v1/test-jsonl-raw', (_req, res) => {
        res.type('application/jsonl; charset=utf-8').send(jsonl);
      });

      client.setArgv('api', '/v1/test-jsonl-raw', '--raw');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
      expect(client.stdout.getFullOutput()).toBe(jsonl);
    });

    it('parses JSON with a charset parameter', async () => {
      client.scenario.get('/v1/test-json-charset', (_req, res) => {
        res
          .type('application/json; charset=utf-8')
          .send(JSON.stringify({ id: 'charset_123' }));
      });

      client.setArgv('api', '/v1/test-json-charset', '--raw');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
      expect(client.stdout.getFullOutput()).toBe('{"id":"charset_123"}\n');
    });

    it('parses an application/json-*+json media type', async () => {
      client.scenario.get('/v1/test-json-patch', (_req, res) => {
        res
          .type('application/json-patch+json')
          .send(JSON.stringify([{ op: 'add', path: '/a', value: 1 }]));
      });

      client.setArgv('api', '/v1/test-json-patch', '--raw');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
      expect(client.stdout.getFullOutput()).toBe(
        '[{"op":"add","path":"/a","value":1}]\n'
      );
    });

    it('prints an application/stream+json body as text', async () => {
      client.scenario.get('/v1/test-stream-json', (_req, res) => {
        res.type('application/stream+json').send(jsonl);
      });

      client.setArgv('api', '/v1/test-stream-json', '--raw');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
      expect(client.stdout.getFullOutput()).toBe(jsonl);
    });
  });

  describe('output without a terminal', () => {
    function useSpecWithTableAndMutation() {
      return useCachedSpec({
        '/v1/things': {
          get: {
            operationId: 'listThings',
            tags: ['things'],
            responses: {
              '200': {
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      'x-vercel-cli': {
                        displayColumns: { name: 'things[].name' },
                      },
                    },
                  },
                },
              },
            },
          },
          patch: {
            operationId: 'updateThings',
            tags: ['things'],
          },
        },
      });
    }

    beforeEach(() => {
      (client.stdout as any).isTTY = false;
    });

    it('prints single-line JSON for an endpoint path', async () => {
      client.scenario.get('/v5/test-piped', (_req, res) => {
        res.json({ data: { id: 'piped_123' } });
      });

      client.setArgv('api', '/v5/test-piped');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
      expect(client.stdout.getFullOutput()).toBe(
        '{"data":{"id":"piped_123"}}\n'
      );
    });

    it('prints JSON instead of a table for an OpenAPI operation', async () => {
      await useSpecWithTableAndMutation();
      client.scenario.get('/v1/things', (_req, res) => {
        res.json({ things: [{ name: 'first' }] });
      });

      const exitCode = await runTagOperation(client, {
        tag: 'things',
        operationId: 'listThings',
        flags: {},
        positionalOperationFields: [],
      });

      expect(exitCode).toEqual(0);
      expect(client.stdout.getFullOutput()).toBe(
        '{"things":[{"name":"first"}]}\n'
      );
    });

    it('prints the response body instead of "Success" for a change', async () => {
      await useSpecWithTableAndMutation();
      client.scenario.patch('/v1/things', (_req, res) => {
        res.json({ updated: true });
      });

      const exitCode = await runTagOperation(client, {
        tag: 'things',
        operationId: 'updateThings',
        flags: {},
        positionalOperationFields: [],
      });

      expect(exitCode).toEqual(0);
      const output = client.stdout.getFullOutput();
      expect(output).toBe('{"updated":true}\n');
      expect(output).not.toContain('Success');
    });

    it('still honors --silent', async () => {
      client.scenario.get('/v5/test-piped-silent', (_req, res) => {
        res.json({ data: { id: 'silent_123' } });
      });

      client.setArgv('api', '/v5/test-piped-silent', '--silent');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
      expect(client.stdout.getFullOutput()).toBe('');
    });
  });

  describe('--include flag', () => {
    it('includes response headers when --include is used', async () => {
      client.scenario.get('/v5/test-include', (_req, res) => {
        res.set('X-Custom-Response', 'header-value');
        res.json({ data: { id: 'include_123' } });
      });

      client.setArgv('api', '/v5/test-include', '--include');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
      const output = client.stdout.getFullOutput();
      expect(output).toContain('HTTP');
      expect(output).toContain('200');
    });
  });

  describe('--silent flag', () => {
    it('suppresses output when --silent is used', async () => {
      client.scenario.get('/v5/test-silent', (_req, res) => {
        res.json({ data: { id: 'silent_123' } });
      });

      client.setArgv('api', '/v5/test-silent', '--silent');
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
      const output = client.stdout.getFullOutput();
      expect(output).toBe('');
    });
  });

  describe('error handling', () => {
    it('returns non-zero for error responses', async () => {
      client.scenario.get('/v2/nonexistent', (_req, res) => {
        res
          .status(404)
          .json({ error: { code: 'not_found', message: 'Not found' } });
      });

      client.setArgv('api', '/v2/nonexistent');
      takeCliError();
      const exitCode = await api(client);

      expect(exitCode).toEqual(1);
      expect(takeCliError()).toMatchObject({ code: 'not_found', status: 404 });
    });

    it('keeps a malformed field out of error telemetry', async () => {
      client.setArgv('api', '/v2/user', '-X', 'POST', '-F', 'vca_secret');
      takeCliError();
      const exitCode = await api(client);

      expect(exitCode).toEqual(1);
      expect(client.getFullOutput()).toContain('Invalid field format');
      expect(JSON.stringify(takeCliError() ?? {})).not.toContain('vca_secret');
    });
  });

  describe('list', () => {
    it('writes the text endpoint listing to stdout, not stderr', async () => {
      await useCachedSpec({
        '/deployment-files': { get: { summary: 'List retained files' } },
      });

      client.setArgv('api', 'list');
      expect(await api(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toContain('/deployment-files');
      expect(client.stdout.getFullOutput()).toContain('List retained files');
      expect(client.stderr.getFullOutput()).not.toContain('/deployment-files');
      expect(client.stdout.getFullOutput()).not.toContain('endpoints');
      expect(client.stderr.getFullOutput()).toContain('1 routes, 1 endpoints');
    });

    it.each([
      { label: '--format json', outputArgs: ['--format', 'json'] },
      { label: '--json', outputArgs: ['--json'] },
    ])('lists the endpoints of the spec with $label', async ({
      outputArgs,
    }) => {
      await useCachedSpec({
        '/only-endpoint': {
          get: {
            operationId: 'getOnlyEndpoint',
            summary: 'Only endpoint',
            tags: ['only'],
          },
        },
      });

      client.setArgv('api', 'ls', ...outputArgs);

      const exitCode = await api(client);
      expect(exitCode).toEqual(0);

      const endpoints = JSON.parse(client.stdout.getFullOutput());
      expect(endpoints).toEqual([
        expect.objectContaining({
          method: 'GET',
          path: '/only-endpoint',
          operationId: 'getOnlyEndpoint',
        }),
      ]);
    });

    it('fails when the public spec is not an OpenAPI document and nothing is cached', async () => {
      const fetchMock = vi.fn(
        async (_input: Parameters<typeof fetch>[0]) =>
          new Response(
            JSON.stringify({
              generatedAt: '2026-06-10T17:01:31.100Z',
              services: [],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      );
      vi.stubGlobal('fetch', fetchMock);

      client.setArgv('api', 'list', '--refresh');

      const exitCode = await api(client);
      expect(exitCode).toEqual(1);
      expect(client.getFullOutput()).toContain(
        'Could not load API specification'
      );
      expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
        'https://openapi.vercel.sh/',
      ]);
    });
  });

  describe('the removed --spec-url option', () => {
    const SPEC_URL = 'https://openapi-internal.vercel.sh/';
    const things = {
      '/v1/things': { get: { operationId: 'listThings', tags: ['things'] } },
    };

    function refuseEveryFetch() {
      const fetchMock = vi.fn(async () => {
        throw new Error('no request is expected');
      });
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    }

    function recordFetches() {
      const realFetch = globalThis.fetch;
      const requested: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
          const { pathname, search } = new URL(String(input));
          requested.push(pathname + search);
          return realFetch(input, init);
        })
      );
      return requested;
    }

    it.each([
      {
        label: 'api list --spec-url URL',
        argv: ['list', '--spec-url', SPEC_URL],
      },
      {
        label: 'api ls --spec-url=URL',
        argv: ['ls', `--spec-url=${SPEC_URL}`],
      },
      { label: 'api --spec-url URL', argv: ['--spec-url', SPEC_URL] },
      { label: 'api --spec-url=URL', argv: [`--spec-url=${SPEC_URL}`] },
      {
        label: 'api --spec-url URL --refresh',
        argv: ['--spec-url', SPEC_URL, '--refresh'],
      },
      {
        label: 'api --spec-url URL list',
        argv: ['--spec-url', SPEC_URL, 'list'],
      },
      {
        label: 'api --spec-url URL /v2/user',
        argv: ['--spec-url', SPEC_URL, '/v2/user'],
      },
    ])('is an unknown option in $label', async ({ argv }) => {
      await useCachedSpec(things);
      const fetchMock = refuseEveryFetch();

      client.setArgv('api', ...argv);
      const exitCode = await api(client);

      expect(exitCode).toEqual(2);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('unknown or unexpected option: --spec-url');
      expect(stderr).not.toContain('openapi-internal');
      expect(client.stdout.getFullOutput()).toBe('');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('changes nothing in a request when it follows the endpoint', async () => {
      let received: unknown;
      client.scenario.get('/v5/test-removed-option', (req, res) => {
        received = { url: req.originalUrl, query: req.query };
        res.json({ ok: true });
      });
      const requested = recordFetches();

      client.setArgv('api', '/v5/test-removed-option', '--spec-url', SPEC_URL);
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
      expect(received).toEqual({ url: '/v5/test-removed-option', query: {} });
      expect(requested).toEqual(['/v5/test-removed-option']);
      expect(client.getFullOutput()).not.toContain('openapi-internal');
    });

    it('changes nothing in a request with a method and a field', async () => {
      let received: unknown;
      client.scenario.post('/v5/test-removed-option', (req, res) => {
        received = { url: req.originalUrl, query: req.query, body: req.body };
        res.json({ ok: true });
      });
      const requested = recordFetches();

      client.setArgv(
        'api',
        '/v5/test-removed-option',
        `--spec-url=${SPEC_URL}`,
        '-X',
        'POST',
        '-F',
        'a=b'
      );
      const exitCode = await api(client);

      expect(exitCode).toEqual(0);
      expect(received).toEqual({
        url: '/v5/test-removed-option',
        query: {},
        body: { a: 'b' },
      });
      expect(requested).toEqual(['/v5/test-removed-option']);
    });

    it.each([
      {
        label: 'two tokens',
        fields: ['--spec-url', SPEC_URL],
        message: 'Invalid option "--spec-url"',
      },
      {
        label: 'one token',
        fields: [`--spec-url=${SPEC_URL}`],
        message: 'Unknown option "--spec-url"',
      },
    ])('is refused by an OpenAPI operation as $label', async ({
      fields,
      message,
    }) => {
      await useCachedSpec(things);
      const fetchMock = refuseEveryFetch();

      const exitCode = await runTagOperation(client, {
        tag: 'things',
        operationId: 'listThings',
        flags: {},
        positionalOperationFields: fields,
      });

      expect(exitCode).toEqual(1);
      expect(client.getFullOutput()).toContain(message);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      { label: 'api --help', argv: ['api', '--help'] },
      { label: 'api list --help', argv: ['api', 'list', '--help'] },
    ])('is not in the help of $label', async ({ argv }) => {
      client.setArgv(...argv);

      expect(await api(client)).toEqual(0);
      const help = client.getFullOutput();
      expect(help).toContain('--refresh');
      expect(help).not.toContain('spec-url');
      expect(help).not.toContain('custom OpenAPI spec');
    });

    it('records no telemetry for it', async () => {
      await useCachedSpec(things);
      refuseEveryFetch();

      client.setArgv('api', 'list', '--spec-url', SPEC_URL);
      await api(client);

      const events = client.telemetryEventStore.readonlyEvents;
      expect(events.filter(e => e.key === 'option:spec-url')).toEqual([]);
    });
  });

  describe('--generate', () => {
    const ENDPOINT = '/v9/projects/prj_generate';

    /**
     * Records each DELETE request that the mock API gets for the endpoint.
     * The confirmation is skipped, so a request the CLI sends reaches it.
     */
    function recordDeletes() {
      client.dangerouslySkipPermissions = true;
      const requests: string[] = [];
      client.scenario.delete(ENDPOINT, (req, res) => {
        requests.push(req.originalUrl);
        res.json({});
      });
      return requests;
    }

    afterEach(() => {
      client.isAgent = false;
      client.nonInteractive = false;
      client.dangerouslySkipPermissions = false;
      vi.restoreAllMocks();
    });

    it('prints a DELETE request as a curl command, and does not send it', async () => {
      const requests = recordDeletes();

      client.setArgv('api', ENDPOINT, '-X', 'DELETE', '--generate=curl');
      const exitCode = await api(client);

      expect(exitCode, client.stderr.getFullOutput()).toBe(0);
      expect(client.stdout.getFullOutput()).toBe(
        "curl \\\n  -X DELETE \\\n  -H 'Authorization: Bearer <TOKEN>' \\\n  'https://api.vercel.com/v9/projects/prj_generate'\n"
      );
      expect(requests).toEqual([]);
    });

    it.each([
      { label: '--generate=crul', argv: [ENDPOINT, '--generate=crul'] },
      { label: '--generate crul', argv: [ENDPOINT, '--generate', 'crul'] },
      { label: 'the option first', argv: ['--generate=crul', ENDPOINT] },
      {
        // The check comes before the CLI reads the file of `--input`.
        label: '--input',
        argv: [ENDPOINT, '--input', '/no/such/file', '--generate=crul'],
      },
      {
        // The check comes before the endpoint prompt.
        label: 'no endpoint, at a terminal',
        argv: ['--generate=crul'],
      },
    ])('is a usage error that sends nothing with $label', async ({ argv }) => {
      const requests = recordDeletes();

      client.setArgv('api', '-X', 'DELETE', ...argv);
      takeCliError();
      const exitCode = await api(client);

      expect(exitCode).toBe(2);
      expect(stripAnsi(client.stderr.getFullOutput())).toBe(
        `${chars.fatal} Unknown value crul for --generate. Did you mean curl?\n` +
          '\n  See all options:\n    vercel api --help\n'
      );
      expect(client.stdout.getFullOutput()).toBe('');
      expect(takeCliError()).toEqual(
        expect.objectContaining({ code: 'invalid_arguments' })
      );
      expect(requests).toEqual([]);
    });

    it.each([
      { label: 'a value in another case', value: 'CURL' },
      { label: 'a missing letter', value: 'crl' },
      { label: 'an extra letter', value: 'curls' },
    ])('suggests curl for $label', async ({ value }) => {
      const requests = recordDeletes();

      client.setArgv('api', ENDPOINT, '-X', 'DELETE', `--generate=${value}`);
      expect(await api(client)).toBe(2);
      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        `${chars.fatal} Unknown value ${value} for --generate. Did you mean curl?\n`
      );
      expect(requests).toEqual([]);
    });

    it.each([
      { label: 'another format', value: 'json' },
      { label: 'a short value', value: 'cu' },
      { label: 'a value two edits away', value: 'crull' },
    ])('suggests nothing for $label', async ({ value }) => {
      const requests = recordDeletes();

      client.setArgv('api', ENDPOINT, '-X', 'DELETE', `--generate=${value}`);
      expect(await api(client)).toBe(2);
      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toContain(
        `${chars.fatal} Unknown value ${value} for --generate.\n`
      );
      expect(stderr).not.toContain('Did you mean');
      expect(requests).toEqual([]);
    });

    it.each([
      { label: 'a value with a space', value: 'vca_secret value' },
      { label: 'a terminal escape', value: '\u001b[2Jvca_secret' },
      { label: 'a long value', value: `vca_secret${'x'.repeat(40)}` },
      { label: 'a close value with a space', value: 'crul vca_secret' },
    ])('does not show $label', async ({ value }) => {
      const requests = recordDeletes();

      client.setArgv('api', ENDPOINT, '-X', 'DELETE', `--generate=${value}`);
      expect(await api(client)).toBe(2);
      expect(stripAnsi(client.stderr.getFullOutput())).toBe(
        `${chars.fatal} Unknown value <FORMAT> for --generate.\n` +
          '\n  See all options:\n    vercel api --help\n'
      );
      expect(client.getFullOutput()).not.toContain('vca_secret');
      expect(requests).toEqual([]);
    });

    it('is a usage error with an empty value', async () => {
      const requests = recordDeletes();

      client.setArgv('api', ENDPOINT, '-X', 'DELETE', '--generate=');
      expect(await api(client)).toBe(2);
      expect(stripAnsi(client.stderr.getFullOutput())).toBe(
        `${chars.fatal} --generate can't be empty.\n` +
          '\n  See all options:\n    vercel api --help\n'
      );
      expect(requests).toEqual([]);
    });

    it('writes a JSON error in a non-interactive run', async () => {
      const requests = recordDeletes();
      client.isAgent = true;
      client.nonInteractive = true;

      client.setArgv('api', ENDPOINT, '-X', 'DELETE', '--generate=crul');
      const exitCode = await api(client);

      expect(exitCode).toBe(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message: 'Unknown value crul for --generate. Did you mean curl?',
        next: [
          {
            command: 'vercel api --help',
            argv: ['vercel', 'api', '--help'],
            when: 'See all options',
          },
        ],
        data: { suggestion: 'curl' },
      });
      expect(client.stderr.getFullOutput()).toBe('');
      expect(requests).toEqual([]);
    });

    describe.each([
      { platform: 'win32' as const, cwd: 'C:\\repo & calc' },
      { platform: 'win32' as const, cwd: 'x"&calc&"' },
      { platform: 'linux' as const, cwd: "x'; touch pwned; '" },
    ])('with --cwd $cwd on $platform', ({ platform, cwd }) => {
      it('keeps the path out of the JSON help step', async () => {
        vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
        const requests = recordDeletes();
        client.nonInteractive = true;

        client.setArgv(
          'api',
          ENDPOINT,
          '-X',
          'DELETE',
          '--cwd',
          cwd,
          '--generate=crul'
        );
        expect(await api(client)).toBe(2);
        const error = JSON.parse(client.stdout.getFullOutput());
        expect(error.next).toEqual([
          {
            command: 'vercel api --help',
            argv: ['vercel', 'api', '--help'],
            when: 'See all options',
          },
        ]);
        expect(client.stdout.getFullOutput()).not.toContain('calc');
        expect(client.stdout.getFullOutput()).not.toContain('pwned');
        expect(requests).toEqual([]);
      });

      it('keeps the path out of the human help line', async () => {
        vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
        const requests = recordDeletes();

        client.setArgv(
          'api',
          ENDPOINT,
          '-X',
          'DELETE',
          '--cwd',
          cwd,
          '--generate=crul'
        );
        expect(await api(client)).toBe(2);
        const stderr = stripAnsi(client.stderr.getFullOutput());
        expect(stderr).toContain('  See all options:\n    vercel api --help\n');
        expect(stderr).not.toContain('calc');
        expect(stderr).not.toContain('pwned');
        expect(requests).toEqual([]);
      });
    });

    it('writes no suggestion in the JSON error for a value that is not close', async () => {
      const requests = recordDeletes();
      client.nonInteractive = true;

      client.setArgv('api', ENDPOINT, '-X', 'DELETE', '--generate=json');
      expect(await api(client)).toBe(2);
      const error = JSON.parse(client.stdout.getFullOutput());
      expect(error).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message: 'Unknown value json for --generate.',
      });
      expect(error).not.toHaveProperty('data');
      expect(requests).toEqual([]);
    });

    it('is a usage error in an OpenAPI operation before the spec loads', async () => {
      const fetchMock = vi.fn(async () => {
        throw new Error('no request is expected');
      });
      vi.stubGlobal('fetch', fetchMock);

      const exitCode = await runTagOperation(client, {
        tag: 'projects',
        operationId: 'deleteProject',
        flags: { '--generate': 'crul', '--method': 'DELETE' },
        positionalOperationFields: [],
      });

      expect(exitCode).toBe(2);
      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        'Unknown value crul for --generate. Did you mean curl?'
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('telemetry', () => {
    it('tracks endpoint with normalized IDs', async () => {
      client.scenario.get('/v13/deployments/dpl_abc123', (_req, res) => {
        res.json({ uid: 'dpl_abc123' });
      });

      client.setArgv('api', '/v13/deployments/dpl_abc123');
      await api(client);

      // Check that the endpoint is tracked with normalized IDs
      const events = client.telemetryEventStore.readonlyEvents;
      const endpointEvent = events.find(e => e.key === 'argument:endpoint');
      expect(endpointEvent).toBeDefined();
      expect(endpointEvent?.value).toBe('/v13/deployments/:deploymentId');
    });

    it('tracks HTTP method', async () => {
      client.scenario.post('/v10/projects', (_req, res) => {
        res.json({ id: 'prj_123' });
      });

      client.setArgv('api', '/v10/projects', '-X', 'POST', '-F', 'name=test');
      await api(client);

      // Check that the method is tracked
      const events = client.telemetryEventStore.readonlyEvents;
      const methodEvent = events.find(e => e.key === 'option:method');
      expect(methodEvent).toBeDefined();
      expect(methodEvent?.value).toBe('POST');
    });
  });
});
