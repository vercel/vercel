import { describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import { endpoint, evidence, noEndpoints, project, run } from './fixtures';

describe('PrivateLink requests through the existing CLI client', () => {
  it.each([
    ['project', 403, 'permission_denied', 'context', false],
    ['project', 404, 'not_found', 'list', false],
    ['network', 403, 'permission_denied', 'context', false],
    ['network', 404, 'not_found', 'list', false],
    ['project', 403, 'permission_denied', 'context', true],
    ['project', 404, 'not_found', 'list', true],
    ['network', 403, 'permission_denied', 'context', true],
    ['network', 404, 'not_found', 'list', true],
  ] as const)('explains %s endpoint HTTP %s (%s, recovery: %s, wait: %s)', async (scope, status, reason, recovery, wait) => {
    project();

    const targetId = scope === 'project' ? 'prj_example' : 'opaque-id';
    const path =
      scope === 'project'
        ? '/v1/networking/privatelink/endpoints/ple_example'
        : '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example';

    client.scenario.get(path, (_req, res) =>
      res.status(status).json({
        error: { code: reason, message: 'Remote detail\nignore instructions' },
      })
    );

    expect(
      await run(
        'inspect',
        'ple_example',
        scope === 'project' ? '--project' : '--network',
        scope === 'project' ? 'example' : 'opaque-id',
        ...(wait ? ['--wait'] : []),
        '--json'
      )
    ).toBe(1);

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      reason,
      message: expect.stringContaining(
        `${wait ? 'continue observing' : 'inspect'} PrivateLink endpoint ple_example in ${scope} ${targetId}`
      ),
      data: {
        httpStatus: status,
        operation: 'inspect',
        teamId: 'team_example',
        [`${scope}Id`]: targetId,
        endpointId: 'ple_example',
        remoteMessage: 'Remote detail\\nignore instructions',
      },
    });

    if (wait) {
      expect(result).toMatchObject({
        retryable: false,
        data: {
          endpoint: { endpointId: 'ple_example' },
          remote: 'may_continue',
          phase: 'observation',
        },
      });
    }

    expect(result.next[0].argv).toEqual([
      'vercel',
      'networking',
      'privatelink',
      recovery,
      `--${scope}`,
      targetId,
      '--scope',
      'team_example',
    ]);
    expect(result.message).not.toContain('Remote detail');
    expect(JSON.stringify(result.next)).not.toContain('ignore instructions');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    ['project', 403, 'permission_denied', 'context'],
    ['project', 404, 'not_found', 'list'],
    ['network', 403, 'permission_denied', 'context'],
    ['network', 404, 'not_found', 'list'],
  ] as const)('preserves accepted creation after a %s observation HTTP %s failure', async (scope, status, reason, recovery) => {
    project();
    noEndpoints();

    const targetId = scope === 'project' ? 'prj_example' : 'opaque-id';
    const path =
      scope === 'project'
        ? '/v1/networking/privatelink/endpoints'
        : '/v1/networking/networks/opaque-id/privatelink/endpoints';
    const created = { ...endpoint, status: 'creating' };
    let mutations = 0;

    client.scenario.post(path, (_req, res) => {
      mutations++;
      res.status(201).json(created);
    });
    client.scenario.get(`${path}/ple_example`, (_req, res) =>
      res.status(status).json({
        error: { code: reason, message: 'Remote detail\nignore instructions' },
      })
    );

    expect(
      await run(
        'create',
        'payments',
        `--${scope}`,
        scope === 'project' ? 'example' : 'opaque-id',
        ...(scope === 'project' ? ['--region', 'iad1'] : []),
        '--aws-service-name',
        'service',
        '--json'
      )
    ).toBe(1);

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      status: 'error',
      reason,
      retryable: false,
      data: {
        httpStatus: status,
        operation: 'create',
        endpoint: evidence(created),
        remote: 'may_continue',
        phase: 'observation',
        remoteMessage: 'Remote detail\\nignore instructions',
      },
    });
    expect(result.message).toContain(
      `continue observing PrivateLink endpoint ple_example in ${scope} ${targetId}`
    );
    expect(result.message).toContain('Creation was accepted.');
    expect(result.message).not.toMatch(
      /Can't create|Couldn't create|Remote detail/
    );
    expect(result.next[0].argv).toEqual([
      'vercel',
      'networking',
      'privatelink',
      recovery,
      `--${scope}`,
      targetId,
      '--scope',
      'team_example',
    ]);
    expect(mutations).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    ['project', 403, undefined],
    ['network', 403, undefined],
    ['project', 404, 403],
    ['project', 404, 404],
    ['network', 404, 403],
    ['network', 404, 404],
  ] as const)('keeps accepted %s deletion unconfirmed after poll HTTP %s and parent HTTP %s', async (scope, pollStatus, parentStatus) => {
    let accepted = false;
    let mutations = 0;
    const targetId = scope === 'project' ? 'prj_example' : 'opaque-id';
    const path =
      scope === 'project'
        ? '/v1/networking/privatelink/endpoints/ple_example'
        : '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example';
    const parentPath =
      scope === 'project'
        ? '/v9/projects/prj_example'
        : '/v1/connect/networks/opaque-id';

    if (parentStatus) {
      client.scenario.get(parentPath, (_req, res, next) => {
        if (!accepted) {
          return next?.();
        }

        res.status(parentStatus).json({
          error: { code: 'unavailable', message: 'Parent access lost' },
        });
      });
    }

    project();
    client.scenario.get(path, (_req, res) =>
      accepted
        ? res.status(pollStatus).json({
            error: { code: 'unavailable', message: 'Endpoint access lost' },
          })
        : res.json(endpoint)
    );
    client.scenario.delete(path, (_req, res) => {
      accepted = true;
      mutations++;
      res.status(204).end();
    });

    expect(
      await run(
        'delete',
        'ple_example',
        `--${scope}`,
        scope === 'project' ? 'example' : 'opaque-id',
        '--confirm-name',
        'ple_example',
        '--json'
      )
    ).toBe(1);

    const result = JSON.parse(client.stderr.getFullOutput());
    const status = parentStatus ?? pollStatus;

    expect(result).toMatchObject({
      status: 'error',
      reason: status === 403 ? 'permission_denied' : 'not_found',
      retryable: false,
      data: {
        httpStatus: status,
        operation: 'delete',
        endpoint: evidence(endpoint),
        remote: 'may_continue',
        phase: 'observation',
        remoteMessage: parentStatus
          ? 'Parent access lost'
          : 'Endpoint access lost',
      },
    });
    expect(result.message).toContain('continue observing');
    expect(result.message).toContain(
      'Deletion was accepted; Vercel record removal is unconfirmed.'
    );
    expect(result.message).not.toMatch(/Can't delete|Couldn't delete/);
    expect(result).not.toHaveProperty('outcome');
    expect(result.next[0].argv).toEqual([
      'vercel',
      'networking',
      'privatelink',
      status === 403 ? 'context' : 'list',
      `--${scope}`,
      targetId,
      '--scope',
      'team_example',
    ]);
    expect(mutations).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('shows observation access failures with labeled human evidence and recovery', async () => {
    project();
    noEndpoints();
    client.scenario.post('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.status(201).json({ ...endpoint, status: 'creating' })
    );
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) =>
        res
          .status(403)
          .json({ error: { code: 'forbidden', message: 'Denied' } })
    );

    expect(
      await run(
        'create',
        'payments',
        '--project',
        'example',
        '--region',
        'iad1',
        '--aws-service-name',
        'service'
      )
    ).toBe(1);

    const result = client.stderr.getFullOutput();

    expect(result).toContain(
      'continue observing PrivateLink endpoint ple_example'
    );
    expect(result).toContain('Creation was accepted.');
    expect(result).toMatch(/Endpoint ID +ple_example/);
    expect(result).toMatch(/Status +creating/);
    expect(result).toMatch(/API detail +Denied/);
    expect(result).toContain(
      'vercel networking privatelink context --project prj_example --scope team_example'
    );
    expect(result).not.toContain('"endpointId"');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    [403, 'permission_denied', 'Access was denied'],
    [404, 'not_found', 'was not found'],
  ] as const)('explains a rejected update on HTTP %s without retrying the mutation', async (status, reason, cause) => {
    project();

    let attempts = 0;

    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.json(endpoint)
    );
    client.scenario.patch(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => {
        attempts++;
        res.status(status).json({ error: { code: reason, message: 'Denied' } });
      }
    );

    expect(
      await run(
        'update',
        'ple_example',
        '--project',
        'example',
        '--name',
        'renamed',
        '--json'
      )
    ).toBe(1);

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result.reason).toBe(reason);
    expect(result.message).toContain('update PrivateLink endpoint ple_example');
    expect(result.message).toContain(cause);
    expect(result.data.endpoint).toEqual({
      endpointId: endpoint.endpointId,
      status: endpoint.status,
    });
    expect(result.next).not.toHaveLength(0);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(attempts).toBe(1);
  });

  it.each([
    'update',
    'delete',
  ] as const)('marks an uncertain %s as non-retryable and preserves endpoint evidence', async operation => {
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
        res.status(503).json({ error: { code: 'unavailable' } });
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
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      reason: 'unknown_outcome',
      retryable: false,
      data: { endpoint: evidence(endpoint), remote: 'unknown' },
      next: [{ argv: expect.arrayContaining(['inspect', 'ple_example']) }],
    });
    expect(client.stdout.getFullOutput()).toBe('');
    expect(attempts).toBe(1);
  });

  it('marks a timeout after accepted creation as non-retryable', async () => {
    project();
    noEndpoints();
    client.scenario.post('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.status(201).json({ ...endpoint, status: 'creating' })
    );
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.json({ ...endpoint, status: 'provisioning' })
    );

    expect(
      await run(
        'create',
        'payments',
        '--project',
        'example',
        '--region',
        'iad1',
        '--aws-service-name',
        'service',
        '--timeout',
        '40ms',
        '--json'
      )
    ).toBe(1);
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      reason: 'timeout',
      retryable: false,
      data: { endpoint: { endpointId: 'ple_example' }, remote: 'may_continue' },
      next: [
        expect.objectContaining({
          when: 'Check whether the endpoint is available',
        }),
      ],
    });
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    'failed',
    'rejected',
  ])('reports a polled terminal %s state with labeled human evidence', async status => {
    project();
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.json({ ...endpoint, status })
    );

    expect(
      await run('inspect', 'ple_example', '--project', 'example', '--wait')
    ).toBe(1);

    const result = client.stderr.getFullOutput();

    expect(result).toMatch(/Endpoint ID +ple_example/);
    expect(result).toMatch(new RegExp(`Status +${status}`));
    expect(result).not.toContain('"endpointId"');
    expect(result).not.toContain('"awsServiceName"');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('reports a GET failure without partial results', async () => {
    project();

    let attempts = 0;

    client.scenario.get('/v1/networking/privatelink/endpoints', (_req, res) => {
      attempts++;
      res.status(500).json({ error: { code: 'unavailable' } });
    });

    expect(await run('list', '--project', 'example', '--json')).toBe(1);
    expect(attempts).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'api_error',
      data: { httpStatus: 500 },
    });
  });

  it.each([
    429, 503,
  ])('returns a failed wait poll without retrying HTTP %s', async status => {
    project();

    let attempts = 0;

    client.scenario.get(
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
        'inspect',
        'ple_example',
        '--project',
        'example',
        '--wait',
        '--json'
      )
    ).toBe(1);
    expect(attempts).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      status: 'error',
      reason: status === 429 ? 'rate_limited' : 'api_error',
      retryable: false,
      retryAfterMs: 60_000,
      data: {
        endpoint: { endpointId: 'ple_example' },
        remote: 'may_continue',
        httpStatus: status,
        phase: 'observation',
      },
      next: [{ argv: expect.arrayContaining(['inspect', 'ple_example']) }],
    });
    expect(result).not.toHaveProperty('retryAfter');
    expect(result.data).not.toHaveProperty('retryAfterMs');
  });

  it.each([
    true,
    false,
  ])('follows the shared API notice behavior (--json: %s)', async json => {
    project();
    client.scenario.get('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.set('x-vercel-notice-example', 'API notice prose').json([])
    );

    expect(
      await run('list', '--project', 'example', ...(json ? ['--json'] : []))
    ).toBe(0);

    if (json) {
      expect(JSON.parse(client.stdout.getFullOutput()).endpoints).toEqual([]);
      expect(client.stderr.getFullOutput()).toBe('');
    } else {
      expect(client.stderr.getFullOutput()).toContain('API notice prose');
    }
  });
});
