import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { execCli } from '../../../helpers/exec';

const binaryPath =
  process.env.VERCEL_CLI_TEST_BINARY ??
  fileURLToPath(new URL('../../../../dist/vc.js', import.meta.url));

describe('PrivateLink CLI bootstrap', () => {
  let directory: string;
  let server: Server;
  let apiUrl: string;
  let requests: string[];
  let endpointFailure: number | undefined;
  let scopeFailure: boolean;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'vc-privatelink-entry-'));
    await writeFile(
      join(directory, 'config.json'),
      JSON.stringify({
        telemetry: { enabled: false },
        guidance: { enabled: false },
      })
    );
    server = createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`);
      res.setHeader('content-type', 'application/json');

      if (req.url?.startsWith('/v2/user')) {
        return res.end(JSON.stringify({ user: { id: 'user_example' } }));
      }

      if (req.url?.startsWith('/teams/team_example') && !scopeFailure) {
        return res.end(JSON.stringify({ id: 'team_example', slug: 'example' }));
      }

      if (req.url?.includes('/privatelink/endpoints/ple_example')) {
        if (endpointFailure) {
          res.statusCode = endpointFailure;
          res.setHeader('retry-after', '60');

          return res.end(JSON.stringify({ error: { code: 'unavailable' } }));
        }

        return res.end(
          JSON.stringify({
            endpointId: 'ple_example',
            teamId: 'team_example',
            networkId: 'opaque-id',
            name: 'payments',
            vercelRegion: 'iad1',
            awsServiceName: 'service',
            status: 'pending-acceptance',
            createdAt: 100,
            updatedAt: 100,
          })
        );
      }

      res.statusCode = 403;
      res.end(
        JSON.stringify({ error: { code: 'forbidden', message: 'denied' } })
      );
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  beforeEach(() => {
    requests = [];
    endpointFailure = undefined;
    scopeFailure = false;
  });

  function run(args: string[], token = true, timeout = 15_000) {
    return execCli(
      binaryPath,
      [
        'networking',
        ...args,
        '--global-config',
        directory,
        '--api',
        apiUrl,
        ...(token ? ['--token', 'test_token'] : []),
      ],
      {
        cwd: directory,
        timeout,
        killSignal: 'SIGKILL',
        token: false,
        scope: false,
        env: {
          VERCEL_TOKEN: '',
          VERCEL_ORG_ID: '',
          VERCEL_PROJECT_ID: '',
          VERCEL_TELEMETRY_DISABLED: '1',
          VERCEL_GUIDANCE_DISABLED: '1',
          AI_AGENT: '',
          CI: '1',
        },
      }
    );
  }

  it('rejects unknown leaf options after standard scope resolution and before mutations', async () => {
    const result = await run([
      'privatelink',
      'create',
      'payments',
      '--kind',
      'interface',
      '--scope',
      'team_example',
      '--json',
    ]);

    expect(result.exitCode, result.stderr).toBe(2);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toMatchObject({
      status: 'action_required',
      reason: 'invalid_arguments',
    });
    expect(requests.every(request => request.startsWith('GET '))).toBe(true);
    expect(
      requests.some(request => request.includes('/privatelink/endpoints'))
    ).toBe(false);
  });

  it.each([
    429, 503,
  ])('fails a wait poll without internal retries on HTTP %s', async status => {
    endpointFailure = status;

    const result = await run(
      [
        'privatelink',
        'inspect',
        'ple_example',
        '--network',
        'opaque-id',
        '--scope',
        'team_example',
        '--wait',
        '--json',
      ],
      true,
      3000
    );

    expect(result.timedOut).toBe(false);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(result.stdout).toBe('');
    const error = JSON.parse(result.stderr);

    expect(error).toMatchObject({
      status: 'error',
      reason: status === 429 ? 'rate_limited' : 'api_error',
      retryAfterMs: 60_000,
      retryable: false,
      data: { httpStatus: status },
    });
    expect(error).not.toHaveProperty('retryAfter');
    expect(error.data).not.toHaveProperty('retryAfterMs');
    expect(
      requests.filter(request =>
        request.includes('/privatelink/endpoints/ple_example')
      )
    ).toHaveLength(1);
  });

  it.skipIf(process.platform === 'win32')(
    'interrupts a pending wait using the command signal handler',
    async () => {
      const pending = run(
        [
          'privatelink',
          'inspect',
          'ple_example',
          '--network',
          'opaque-id',
          '--scope',
          'team_example',
          '--wait',
          '--json',
        ],
        true,
        3000
      );

      await expect
        .poll(() =>
          requests.some(request =>
            request.includes('/privatelink/endpoints/ple_example')
          )
        )
        .toBe(true);
      pending.kill('SIGINT');

      const result = await pending;

      expect(result.timedOut).toBe(false);
      expect(result.exitCode, result.stderr).toBe(130);
      expect(result.stdout).toBe('');
      expect(JSON.parse(result.stderr).reason).toBe('canceled');
    }
  );

  it('uses the standard missing-credentials error before command execution', async () => {
    const result = await run(
      ['privatelink', 'list', '--network', 'opaque-id', '--json'],
      false
    );

    expect(result.exitCode, result.stderr).toBe(1);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toMatchObject({
      status: 'error',
      reason: 'login_required',
      userActionRequired: true,
    });
    expect(requests).toEqual([]);
  });

  it.each([
    [],
    ['privatelink'],
    ['privatelink', 'create'],
  ])('keeps standard help offline for %j', async (...path) => {
    const result = await run([...path, '--help', '--json'], false);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain(['vercel networking', ...path].join(' '));
    expect(requests).toEqual([]);
  });

  it('uses the standard bootstrap error for an inaccessible scope', async () => {
    scopeFailure = true;

    const result = await run([
      'privatelink',
      'list',
      '--network',
      'opaque-id',
      '--scope',
      'team_example',
      '--json',
    ]);

    expect(result.exitCode, result.stderr).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('denied');
    expect(
      requests.some(request => request.includes('/privatelink/endpoints'))
    ).toBe(false);
  });
});
