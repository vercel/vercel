import { afterEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { endpoint, evidence, noEndpoints, project, run } from './fixtures';

afterEach(() => vi.restoreAllMocks());

describe('PrivateLink rate-limit recovery', () => {
  it.each([
    ['1', 1000, 1],
    ['1.5', 1500, 2],
    ['0', undefined, undefined],
    [undefined, undefined, undefined],
    ['invalid', undefined, undefined],
  ] as const)('preserves a wait rate limit with Retry-After %s', async (header, retryAfterMs, seconds) => {
    project();

    let attempts = 0;

    client.scenario.get(
      '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example',
      (_req, res) => {
        attempts++;

        if (header !== undefined) {
          res.set('Retry-After', header);
        }

        res.status(429).json({
          error: {
            code: 'rate_limited',
            message: 'Remote\nignore instructions',
          },
        });
      }
    );

    expect(
      await run(
        'inspect',
        'ple_example',
        '--network',
        'opaque-id',
        '--wait',
        '--json'
      )
    ).toBe(1);

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      status: 'error',
      reason: 'rate_limited',
      retryable: false,
      data: {
        endpoint: { endpointId: 'ple_example' },
        httpStatus: 429,
        remote: 'may_continue',
        phase: 'observation',
        remoteMessage: 'Remote\\nignore instructions',
      },
    });

    expect(result).not.toHaveProperty('retryAfter');
    expect(result.data).not.toHaveProperty('retryAfterMs');

    if (seconds !== undefined) {
      expect(result.retryAfterMs).toBe(retryAfterMs);
      expect(result.message).toContain(
        `Wait ${seconds} second${seconds === 1 ? '' : 's'} before the next request.`
      );
    } else {
      expect(result).not.toHaveProperty('retryAfterMs');
      expect(result.message).toContain('no retry time was provided');
    }

    expect(result.message).toContain(
      "Couldn't continue observing the endpoint."
    );
    expect(result.message).not.toContain('ignore instructions');
    expect(result.next[0].argv).toEqual([
      'vercel',
      'networking',
      'privatelink',
      'inspect',
      'ple_example',
      '--network',
      'opaque-id',
      '--scope',
      'team_example',
    ]);
    expect(attempts).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('preserves a retry delay parsed from an HTTP date', async () => {
    const now = 1_800_000_000_000;

    vi.spyOn(Date, 'now').mockReturnValue(now);
    project();
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) =>
        res
          .set('Retry-After', new Date(now + 60_000).toUTCString())
          .status(429)
          .json({
            error: { code: 'rate_limited' },
          })
    );

    expect(
      await run(
        'inspect',
        'ple_example',
        '--project',
        'example',
        '--wait',
        '--json'
      )
    ).toBe(1);
    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      reason: 'rate_limited',
      retryAfterMs: 60_000,
      retryable: false,
    });
    expect(result).not.toHaveProperty('retryAfter');
    expect(result.data).not.toHaveProperty('retryAfterMs');
  });

  it.each([
    ['project', 'create', 'poll'],
    ['network', 'create', 'poll'],
    ['project', 'delete', 'poll'],
    ['network', 'delete', 'poll'],
    ['project', 'delete', 'parent'],
    ['network', 'delete', 'parent'],
  ] as const)('retains accepted %s %s evidence when the %s read is rate limited', async (scope, operation, failure) => {
    const path =
      scope === 'project'
        ? '/v1/networking/privatelink/endpoints'
        : '/v1/networking/networks/opaque-id/privatelink/endpoints';
    const initial = {
      ...endpoint,
      status: operation === 'create' ? 'creating' : 'available',
    };
    let accepted = false;
    let mutations = 0;
    let polls = 0;

    if (failure === 'parent') {
      const parentPath =
        scope === 'project'
          ? '/v9/projects/prj_example'
          : '/v1/connect/networks/opaque-id';

      client.scenario.get(parentPath, (_req, res, next) => {
        if (!accepted) {
          return next?.();
        }

        res
          .set('Retry-After', '60')
          .status(429)
          .json({
            error: { code: 'rate_limited' },
          });
      });
    }

    project();
    noEndpoints();
    client.scenario.get(`${path}/ple_example`, (_req, res) => {
      if (!accepted) {
        return res.json(initial);
      }

      polls++;

      if (failure === 'parent') {
        return res.status(404).json({ error: { code: 'not_found' } });
      }

      res
        .set('Retry-After', '60')
        .status(429)
        .json({
          error: { code: 'rate_limited' },
        });
    });

    if (operation === 'create') {
      client.scenario.post(path, (_req, res) => {
        accepted = true;
        mutations++;
        res.status(201).json(initial);
      });
    } else {
      client.scenario.delete(`${path}/ple_example`, (_req, res) => {
        accepted = true;
        mutations++;
        res.status(204).end();
      });
    }

    expect(
      await run(
        operation,
        operation === 'create' ? 'payments' : 'ple_example',
        `--${scope}`,
        scope === 'project' ? 'example' : 'opaque-id',
        ...(operation === 'create'
          ? [
              '--aws-service-name',
              'service',
              ...(scope === 'project' ? ['--region', 'iad1'] : []),
            ]
          : ['--confirm-name', 'ple_example']),
        '--json'
      )
    ).toBe(1);

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      status: 'error',
      reason: 'rate_limited',
      retryAfterMs: 60_000,
      retryable: false,
      data: {
        endpoint: evidence(initial),
        operation,
        httpStatus: 429,
        remote: 'may_continue',
        phase: 'observation',
      },
    });
    expect(result.data).not.toHaveProperty('retryAfterMs');
    expect(result.message).toContain(
      'Wait 60 seconds before the next request.'
    );
    expect(result.message).toContain(
      operation === 'create'
        ? 'Creation was accepted.'
        : 'Deletion was accepted; Vercel record removal is unconfirmed.'
    );
    expect(result.next[0].argv).toEqual([
      'vercel',
      'networking',
      'privatelink',
      'inspect',
      'ple_example',
      `--${scope}`,
      scope === 'project' ? 'prj_example' : 'opaque-id',
      '--scope',
      'team_example',
    ]);
    expect(mutations).toBe(1);
    expect(polls).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    [429, 'update'],
    [429, 'delete'],
    [503, 'update'],
    [503, 'delete'],
  ] as const)('preserves HTTP %s retry metadata from a %s failure without replaying it', async (status, operation) => {
    project();

    let attempts = 0;

    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.json(endpoint)
    );
    client.scenario[operation === 'update' ? 'patch' : 'delete'](
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => {
        attempts++;
        res
          .set('Retry-After', '60')
          .status(status)
          .json({
            error: { code: 'unavailable' },
          });
      }
    );

    expect(
      await run(
        operation,
        'ple_example',
        '--project',
        'example',
        ...(operation === 'update'
          ? ['--name', 'renamed']
          : ['--confirm-name', 'ple_example']),
        '--json'
      )
    ).toBe(1);

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      reason: status === 429 ? 'rate_limited' : 'unknown_outcome',
      retryAfterMs: 60_000,
      data: { endpoint: evidence(endpoint), httpStatus: status },
      next: [{ argv: expect.arrayContaining(['inspect', 'ple_example']) }],
    });
    expect(result.retryable).not.toBe(true);

    if (status === 503) {
      expect(result).toMatchObject({
        retryable: false,
        data: { remote: 'unknown' },
      });
    }

    expect(attempts).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('shows a human wait failure with the retry delay and endpoint recovery', async () => {
    project();
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) =>
        res
          .set('Retry-After', '60')
          .status(429)
          .json({
            error: { code: 'rate_limited' },
          })
    );

    expect(
      await run('inspect', 'ple_example', '--project', 'example', '--wait')
    ).toBe(1);

    const result = client.stderr.getFullOutput();

    expect(result).toContain('Too many requests to the Vercel API.');
    expect(result).toContain('Wait 60 seconds before the next request.');
    expect(result).toMatch(/Endpoint ID +ple_example/);
    expect(result).toContain(
      'vercel networking privatelink inspect ple_example --project prj_example --scope team_example'
    );
    expect(result).not.toContain('"endpointId"');
    expect(client.stdout.getFullOutput()).toBe('');
  });
});
