import { describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import networking from '../../../../src/commands/networking';
import chars from '../../../../src/util/output/chars';
import { endpoint, noEndpoints, project, run } from './fixtures';

describe('networking privatelink', () => {
  it.each([
    ['create', 'payments', '--kind', 'interface'],
    ['list', '--project', 'example', '--network', 'opaque-id'],
    ['list', '--limit', '0'],
    ['list', '--limit', '1.5'],
    ['list', '--next', 'invalid'],
    ['inspect'],
    ['inspect', 'ple_example', 'extra'],
    ['inspect', 'ple_example', '--timeout', '1m'],
    ['inspect', 'ple_example', '--wait', '--timeout', '0s'],
    ['inspect', 'ple_example', '--wait', '--no-wait'],
    ['inspect', 'ple_example', '--no-wait', '--timeout', '1m'],
    ['inspect', 'ple_example', '--wait', '--timeout', '60'],
    ['inspect', 'ple_example', '--wait', '--timeout', '1.5'],
    ['inspect', 'ple_example', '--wait', '--timeout', '.5'],
    ['create', 'payments', '--wait'],
    [
      'create',
      'payments',
      '--region',
      'iad1',
      '--aws-service-name',
      'service',
      '--no-wait',
      '--timeout',
      '1m',
    ],
    [
      'create',
      'payments',
      '--region',
      'iad1',
      '--aws-service-name',
      'service',
      '--timeout',
      '60',
    ],
    ['delete', 'ple_example', '--wait'],
    ['delete', 'ple_example', '--no-wait', '--timeout', '1m'],
    ['create', '', '--region', 'iad1', '--aws-service-name', 'service'],
    [
      'create',
      'payments',
      '--network',
      'opaque-id',
      '--region',
      'iad1',
      '--aws-service-name',
      'service',
    ],
    ['create', 'payments', '--aws-service-name', ''],
    ['update', 'ple_example'],
    ['update', 'ple_example', '--region', 'iad1'],
    ['update', 'ple_example', '--private-dns', '--no-private-dns'],
    ['update', 'ple_example', '--name', 'x'.repeat(256)],
    ['update', 'ple_example', '--name', '😀'.repeat(256)],
    ['create', '😀'.repeat(256)],
    ['list', '--project', ''],
    ['list', '--network', ''],
  ])('rejects invalid local input without a request: %j', async (...args) => {
    let requests = 0;

    client.scenario.get('*', (_req, res) => {
      requests++;
      res.status(500).json({ error: { code: 'unexpected_request' } });
    });
    expect(await run(...args, '--json')).toBe(2);
    expect(requests).toBe(0);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      status: 'action_required',
      reason: 'invalid_arguments',
    });
  });

  it.each([
    'create',
    'update',
  ])('accepts API-valid Unicode names for %s', async action => {
    project();
    noEndpoints();

    const name = '😀'.repeat(128);
    const path = '/v1/networking/privatelink/endpoints';

    client.scenario.get(`${path}/ple_example`, (_req, res) =>
      res.json(endpoint)
    );

    const respond = (
      req: { body: { name: string } },
      res: { json: (body: unknown) => void }
    ) => {
      expect(req.body.name).toBe(name);
      res.json({ ...endpoint, name });
    };

    client.scenario.post(path, respond);
    client.scenario.patch(`${path}/ple_example`, respond);
    expect(
      await run(
        action,
        ...(action === 'create'
          ? [name, '--region', 'iad1', '--aws-service-name', 'service']
          : ['ple_example', '--name', name]),
        '--project',
        'example',
        '--json'
      )
    ).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).endpoint.name).toBe(name);
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it.each([
    'project',
    'network',
  ])('creates an interface endpoint in %s scope without sending kind', async scope => {
    project();
    noEndpoints();

    const path =
      scope === 'project'
        ? '/v1/networking/privatelink/endpoints'
        : '/v1/networking/networks/opaque-id/privatelink/endpoints';

    client.scenario.post(path, (req, res) => {
      expect(req.body).toEqual({
        name: 'payments',
        awsServiceName: 'com.amazonaws.us-east-1.s3',
        enablePrivateDns: false,
        ...(scope === 'project'
          ? { projectId: 'prj_example', vercelRegion: 'iad1' }
          : {}),
      });
      res.status(201).json({ ...endpoint, status: 'creating' });
    });
    expect(
      await run(
        'create',
        'payments',
        '--aws-service-name',
        'com.amazonaws.us-east-1.s3',
        ...(scope === 'project'
          ? ['--project', 'example', '--region', 'iad1']
          : ['--network', 'opaque-id']),
        '--no-wait',
        '--json'
      )
    ).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());

    expect(result).toMatchObject({
      endpoint: {
        endpointId: 'ple_example',
        status: 'creating',
      },
      outcome: 'accepted',
    });
    expect(result.endpoint).not.toHaveProperty('kind');
    expect(result.next[0].argv).toEqual([
      'vercel',
      'networking',
      'privatelink',
      'inspect',
      'ple_example',
      '--wait',
      scope === 'project' ? '--project' : '--network',
      scope === 'project' ? 'prj_example' : 'opaque-id',
      '--scope',
      'team_example',
    ]);
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('uses omitted private DNS and --no-wait for accepted creation', async () => {
    project();
    noEndpoints();
    client.scenario.post('/v1/networking/privatelink/endpoints', (req, res) => {
      expect(req.body.enablePrivateDns).toBe(false);
      res.status(201).json(endpoint);
    });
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
        '--no-wait',
        '--json'
      )
    ).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).outcome).toBe('accepted');
  });

  it('renames without consent and leaves omitted DNS unchanged', async () => {
    project();
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.json(endpoint)
    );
    client.scenario.patch(
      '/v1/networking/privatelink/endpoints/ple_example',
      (req, res) => {
        expect(req.body).toEqual({ name: 'renamed' });
        res.json({ ...endpoint, name: 'renamed' });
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
    ).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());

    expect(result).toMatchObject({
      outcome: 'updated',
      endpoint: { name: 'renamed' },
    });
    expect(result.endpoint).not.toHaveProperty('kind');
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('reports a verified rename no-op without mutation', async () => {
    project();
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.json(endpoint)
    );
    expect(
      await run(
        'update',
        'ple_example',
        '--project',
        'example',
        '--name',
        'payments',
        '--json'
      )
    ).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).outcome).toBe('unchanged');
  });

  it.each([
    'update',
    'delete',
  ])('rejects a resource endpoint before %s', async action => {
    project();
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) =>
        res.json({ ...endpoint, kind: 'resource', awsServiceName: undefined })
    );
    expect(
      await run(
        action,
        'ple_example',
        '--project',
        'example',
        ...(action === 'update'
          ? ['--name', 'renamed']
          : ['--confirm-name', 'ple_example']),
        '--json'
      )
    ).toBe(2);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.parse(client.stderr.getFullOutput()).reason).toBe(
      'invalid_arguments'
    );
  });

  it('stops a DNS change for approval with the shared confirmation shape', async () => {
    project();

    let mutations = 0;

    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.json(endpoint)
    );
    client.scenario.patch(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => {
        mutations++;
        res.json(endpoint);
      }
    );
    expect(
      await run(
        'update',
        'ple_example',
        '--project',
        'example',
        '--private-dns',
        '--json'
      )
    ).toBe(2);

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
      action: 'confirmation_required',
      message:
        "Can't turn private DNS on for PrivateLink endpoint ple_example without approval.",
      userActionRequired: true,
      data: {
        consequence: 'destructive',
        kind: 'change',
        noun: 'PrivateLink endpoint',
        target: 'ple_example',
        effects: [
          'Turns private DNS on for the AWS service com.amazonaws.us-east-1.s3 for this project.',
          'Existing deployments keep the old DNS configuration until redeployed.',
        ],
      },
    });
    expect(result.next).toHaveLength(1);
    expect(result.next[0].argv.slice(-2)).toEqual([
      '--confirm-name',
      'ple_example',
    ]);
    expect(result.next[0].when).toContain('Only after a human approves');
    expect(mutations).toBe(0);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    'update',
    'delete',
  ] as const)('applies a %s approved with --confirm-name', async action => {
    project();

    const path = '/v1/networking/privatelink/endpoints/ple_example';
    let mutations = 0;

    client.scenario.get(path, (_req, res) => res.json(endpoint));
    client.scenario.patch(path, (req, res) => {
      mutations++;
      expect(req.body).toEqual({ enablePrivateDns: true });
      res.json({ ...endpoint, privateDnsNames: ['payments.internal'] });
    });
    client.scenario.delete(path, (_req, res) => {
      mutations++;
      res.status(204).end();
    });
    expect(
      await run(
        action,
        'ple_example',
        '--project',
        'example',
        ...(action === 'update' ? ['--private-dns'] : ['--no-wait']),
        '--confirm-name',
        'ple_example',
        '--json'
      )
    ).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());

    expect(result.outcome).toBe(action === 'update' ? 'updated' : 'accepted');
    expect(result).not.toHaveProperty('warnings');
    expect(mutations).toBe(1);
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('rejects a --confirm-name that names another endpoint without sending the change', async () => {
    project();

    let mutations = 0;

    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.json(endpoint)
    );
    client.scenario.delete(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => {
        mutations++;
        res.status(204).end();
      }
    );
    expect(
      await run(
        'delete',
        'ple_example',
        '--project',
        'example',
        '--confirm-name',
        'ple_other',
        '--json'
      )
    ).toBe(2);
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      status: 'action_required',
      reason: 'invalid_arguments',
      userActionRequired: true,
    });
    expect(mutations).toBe(0);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    'update',
    'delete',
  ] as const)('still approves a %s with deprecated --yes for a non-agent', async action => {
    project();

    const path = '/v1/networking/privatelink/endpoints/ple_example';

    client.scenario.get(path, (_req, res) => res.json(endpoint));
    client.scenario.patch(path, (_req, res) =>
      res.json({ ...endpoint, privateDnsNames: ['payments.internal'] })
    );
    client.scenario.delete(path, (_req, res) => res.status(204).end());
    expect(
      await run(
        action,
        'ple_example',
        '--project',
        'example',
        ...(action === 'update' ? ['--private-dns'] : ['--no-wait']),
        '--yes',
        '--json'
      )
    ).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).warnings).toEqual([
      {
        reason: 'deprecated',
        message:
          '--yes is deprecated for this command. Use --confirm-name ple_example.',
      },
    ]);
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('warns about deprecated --yes on stderr in human output', async () => {
    project();
    client.stdout.isTTY = false;
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.json(endpoint)
    );
    client.scenario.delete(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.status(204).end()
    );
    expect(
      await run(
        'delete',
        'ple_example',
        '--project',
        'example',
        '--no-wait',
        '--yes'
      )
    ).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      '--yes is deprecated for this command. Use --confirm-name ple_example.'
    );
    expect(client.stdout.getFullOutput()).toBe('ple_example\n');
  });

  it.each([
    ['update', '--private-dns'],
    ['delete', '--no-wait'],
  ] as const)('does not let an agent approve %s with --yes', async (action, option) => {
    project();
    client.isAgent = true;
    client.nonInteractive = true;

    let mutations = 0;
    const path = '/v1/networking/privatelink/endpoints/ple_example';

    client.scenario.get(path, (_req, res) => res.json(endpoint));
    client.scenario.patch(path, (_req, res) => {
      mutations++;
      res.json(endpoint);
    });
    client.scenario.delete(path, (_req, res) => {
      mutations++;
      res.status(204).end();
    });
    expect(
      await run(
        action,
        'ple_example',
        '--project',
        'example',
        option,
        '--yes',
        '--json'
      )
    ).toBe(2);

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
      userActionRequired: true,
      data: {
        consequence: 'destructive',
        kind: action === 'update' ? 'change' : 'delete',
        target: 'ple_example',
      },
    });
    expect(result.hint).toContain("--yes doesn't approve this command.");
    expect(result.next[0].argv).not.toContain('--yes');
    expect(result.next[0].argv.slice(-2)).toEqual([
      '--confirm-name',
      'ple_example',
    ]);
    expect(mutations).toBe(0);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    ['project', 'this project'],
    ['network', 'all projects using this network'],
  ] as const)('previews the loss of %s connectivity before deletion without sending it', async (scope, parent) => {
    const team = project();

    team.slug = 'acme';
    client.stdin.isTTY = false;

    const path =
      scope === 'project'
        ? '/v1/networking/privatelink/endpoints/ple_example'
        : '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example';
    let mutations = 0;

    client.scenario.get(path, (_req, res) => res.json(endpoint));
    client.scenario.delete(path, (_req, res) => {
      mutations++;
      res.status(204).end();
    });
    expect(
      await run(
        'delete',
        'ple_example',
        `--${scope}`,
        scope === 'project' ? 'example' : 'opaque-id'
      )
    ).toBe(2);

    const stderr = client.stderr.getFullOutput();

    expect(stderr).toContain(
      `Deletes the private connection to the AWS service com.amazonaws.us-east-1.s3 for ${parent}.`
    );
    expect(stderr).toContain("AWS service data isn't deleted.");
    expect(stderr).toContain('--confirm-name ple_example');
    expect(stderr).toMatch(/PrivateLink Endpoint +acme\/ple_example/);
    expect(stderr).not.toContain('team_example/ple_example');
    expect(mutations).toBe(0);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    'project',
    'network',
  ] as const)('accepts deletion of an exact %s endpoint with --no-wait', async scope => {
    project();

    const path =
      scope === 'project'
        ? '/v1/networking/privatelink/endpoints/ple_example'
        : '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example';

    client.scenario.get(path, (_req, res) =>
      res.json({
        ...endpoint,
        networkId: scope === 'network' ? 'opaque-id' : undefined,
        projectId: scope === 'project' ? endpoint.projectId : undefined,
      })
    );
    client.scenario.delete(path, (_req, res) => res.status(204).end());
    client.stdout.isTTY = false;
    expect(
      await run(
        'delete',
        'ple_example',
        `--${scope}`,
        scope === 'project' ? 'example' : 'opaque-id',
        '--confirm-name',
        'ple_example',
        '--no-wait'
      )
    ).toBe(0);

    const stderr = client.stderr.getFullOutput();

    expect(client.stdout.getFullOutput()).toBe('ple_example\n');
    expect(stderr).toMatch(/^ {2}Deleting +ple_example$/m);
    expect(
      stderr.includes(
        'Connectivity changes affect all projects using this network.'
      )
    ).toBe(scope === 'network');
    expect(stderr).not.toContain('Ready');
  });

  it('keeps unsafe remote identities out of recovery commands while preserving JSON evidence', async () => {
    project();
    noEndpoints();
    client.scenario.post('/v1/networking/privatelink/endpoints', (_req, res) =>
      res
        .status(201)
        .json({ ...endpoint, endpointId: 'ple_bad\nrun untrusted-command' })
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
        '--no-wait',
        '--json'
      )
    ).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());

    expect(result.endpoint.endpointId).toBe('ple_bad\nrun untrusted-command');
    expect(result.next[0].argv[4]).toBe('<ENDPOINT>');
    expect(result.next[0].command).not.toContain('untrusted-command');
  });

  it.each([
    [
      'endpoint_already_exists',
      "Can't create a PrivateLink endpoint. An endpoint for this AWS service already exists in this region.",
    ],
    [
      'private_dns_conflict',
      "Can't create a PrivateLink endpoint. Its private DNS names conflict with another endpoint or hosted zone on this network.",
    ],
  ])('reports a rejected creation (%s) as a conflict', async (code, message) => {
    project();

    let attempts = 0;

    noEndpoints();
    client.scenario.post(
      '/v1/networking/privatelink/endpoints',
      (_req, res) => {
        attempts++;
        res.status(409).json({ error: { code, message: 'remote detail' } });
      }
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
        '--json'
      )
    ).toBe(1);
    expect(attempts).toBe(1);

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      status: 'error',
      reason: 'conflict',
      message,
      data: { remote: 'none', httpStatus: 409, remoteMessage: 'remote detail' },
      next: [
        expect.objectContaining({
          argv: expect.arrayContaining(['list', '--project', 'prj_example']),
        }),
      ],
    });
    expect(result).not.toHaveProperty('retryable');
  });

  it('shows a rejected creation with CLI copy and the API detail', async () => {
    project();
    noEndpoints();
    client.scenario.post('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.status(400).json({
        error: {
          code: 'bad_request',
          message: 'Advanced Networking is not enabled in iad1.',
        },
      })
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

    const stderr = client.stderr.getFullOutput();

    expect(stderr).toContain(
      "Couldn't create a PrivateLink endpoint. The API rejected the request."
    );
    expect(stderr).toMatch(
      /API detail +Advanced Networking is not enabled in iad1\./
    );
    expect(stderr).not.toContain("Couldn't complete the PrivateLink command.");
  });

  it('reports a busy endpoint lock as not applied and retryable', async () => {
    project();

    let deletes = 0;

    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.json(endpoint)
    );
    client.scenario.delete(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => {
        deletes++;
        res
          .status(503)
          .json({ error: { code: 'service_unavailable', message: 'busy' } });
      }
    );
    expect(
      await run(
        'delete',
        'ple_example',
        '--project',
        'example',
        '--confirm-name',
        'ple_example',
        '--json'
      )
    ).toBe(1);
    expect(deletes).toBe(1);
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      reason: 'api_error',
      message:
        "Couldn't delete PrivateLink endpoint ple_example. Other PrivateLink endpoint changes for this project are in progress. Nothing was changed; try again in a few moments.",
      retryable: true,
      data: { remote: 'none', httpStatus: 503 },
    });
  });

  it.each([
    [
      'invalid_endpoint_state',
      "Can't update PrivateLink endpoint ple_example. The endpoint's current status doesn't allow this change.",
    ],
    [
      'invalid_network_state',
      "Can't update PrivateLink endpoint ple_example. The Secure Compute network isn't ready for endpoint changes.",
    ],
  ])('reports a rejected update (%s) as a conflict with inspection', async (code, message) => {
    project();
    client.scenario.get(
      '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example',
      (_req, res) => res.json(endpoint)
    );
    client.scenario.patch(
      '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example',
      (_req, res) =>
        res.status(409).json({ error: { code, message: 'remote detail' } })
    );
    expect(
      await run(
        'update',
        'ple_example',
        '--network',
        'opaque-id',
        '--name',
        'renamed',
        '--json'
      )
    ).toBe(1);
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      reason: 'conflict',
      message,
      data: { remote: 'none' },
      next: [
        expect.objectContaining({
          argv: expect.arrayContaining(['inspect', 'ple_example']),
        }),
      ],
    });
  });

  it('does not retry an uncertain creation and recovers with a pinned list', async () => {
    project();

    let attempts = 0;

    noEndpoints();
    client.scenario.post(
      '/v1/networking/privatelink/endpoints',
      (_req, res) => {
        attempts++;
        res.status(500).json({
          error: {
            code: 'internal_server_error',
            message: 'untrusted remote suggestion',
          },
        });
      }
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
        '--json'
      )
    ).toBe(1);
    expect(attempts).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      status: 'error',
      reason: 'unknown_outcome',
      retryable: false,
      data: { remote: 'unknown' },
    });
    expect(result.next[0].argv).toEqual([
      'vercel',
      'networking',
      'privatelink',
      'list',
      '--project',
      'prj_example',
      '--scope',
      'team_example',
    ]);
  });

  it.each([
    'failed',
    'rejected',
  ])('fails a waited interface creation in %s state without rollback', async status => {
    project();
    noEndpoints();
    client.scenario.post('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.status(201).json({ ...endpoint, status })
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
        '--json'
      )
    ).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'provisioning_failed',
      data: {
        endpoint: { endpointId: 'ple_example', status },
        remote: 'finished',
      },
    });
  });

  it('completes waited creation only when requested private DNS exists and gives safe manual deployment guidance', async () => {
    project();
    noEndpoints();
    client.scenario.post('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.status(201).json({ ...endpoint, status: 'creating' })
    );
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) =>
        res.json({ ...endpoint, privateDnsNames: ['payments.internal'] })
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
        '--private-dns',
        '--json'
      )
    ).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());

    expect(result.outcome).toBe('created');
    expect(result.next[1].argv).toEqual([
      'vercel',
      'deploy',
      '<PROJECT_DIRECTORY>',
      '--project',
      'prj_example',
      '--scope',
      'team_example',
      '--environment',
      '<ENVIRONMENT>',
    ]);
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('includes material deployment guidance when an accepted create already confirms private DNS readiness', async () => {
    project();
    noEndpoints();
    client.scenario.post('/v1/networking/privatelink/endpoints', (_req, res) =>
      res
        .status(201)
        .json({ ...endpoint, privateDnsNames: ['payments.internal'] })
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
        '--private-dns',
        '--no-wait',
        '--json'
      )
    ).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());

    expect(result.outcome).toBe('accepted');
    expect(result.next[1].argv[1]).toBe('deploy');
  });

  it('preserves an available endpoint when requested private DNS is incomplete', async () => {
    project();
    noEndpoints();
    client.scenario.post('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.status(201).json(endpoint)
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
        '--private-dns',
        '--json'
      )
    ).toBe(1);

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      reason: 'incomplete_operation',
      data: { endpoint: { status: 'available' }, remote: 'finished' },
    });
    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.stringify(result.next)).not.toContain('deploy');
  });

  it('polls provisioning every five seconds before reporting availability', async () => {
    project();

    const polls: number[] = [];

    noEndpoints();
    client.scenario.post('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.status(201).json({ ...endpoint, status: 'creating' })
    );
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => {
        polls.push(Date.now());
        res.json({
          ...endpoint,
          status: polls.length === 1 ? 'provisioning' : 'available',
        });
      }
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
        '15s',
        '--json'
      )
    ).toBe(0);
    expect(polls).toHaveLength(2);
    expect(polls[1] - polls[0]).toBeGreaterThanOrEqual(4900);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      outcome: 'created',
      endpoint: { status: 'available' },
    });
  }, 20_000);

  it('stops a waited creation at pending acceptance as created', async () => {
    project();
    noEndpoints();
    client.scenario.post('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.status(201).json({ ...endpoint, status: 'creating' })
    );
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.json({ ...endpoint, status: 'pending-acceptance' })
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
        '--json'
      )
    ).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());

    expect(result).toMatchObject({
      outcome: 'created',
      endpoint: { status: 'pending-acceptance' },
    });
    expect(result.next).toHaveLength(1);
    expect(result.next[0].argv).toEqual([
      'vercel',
      'networking',
      'privatelink',
      'inspect',
      'ple_example',
      '--wait',
      '--project',
      'prj_example',
      '--scope',
      'team_example',
    ]);
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it.each([
    [
      ['privatelnk'],
      'unknown_command',
      'Unknown command privatelnk for vercel networking. Did you mean privatelink?',
      'vercel networking --help',
    ],
    [
      ['privatelink', 'lst'],
      'unknown_command',
      'Unknown command lst for vercel networking privatelink. Did you mean list?',
      'vercel networking privatelink --help',
    ],
    [
      ['privatelink', 'zzz'],
      'unknown_command',
      'Unknown command zzz for vercel networking privatelink.',
      'vercel networking privatelink --help',
    ],
    [
      ['privatelink'],
      'missing_command',
      'Missing command for vercel networking privatelink.',
      'vercel networking privatelink --help',
    ],
  ])('reports networking command %j as %s', async (args, reason, message, help) => {
    client.setArgv('networking', ...args, '--json');

    expect(await networking(client)).toBe(2);
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      status: 'action_required',
      reason,
      message,
      next: [expect.objectContaining({ command: help })],
    });
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('prints the unknown command with the fatal headline', async () => {
    client.setArgv('networking', 'privatelink', 'lst');

    expect(await networking(client)).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      `${chars.fatal} Unknown command lst for vercel networking privatelink. Did you mean list?`
    );
  });

  it('times out pending acceptance with the last state and pinned inspection', async () => {
    project();
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.json({ ...endpoint, status: 'pending-acceptance' })
    );
    expect(
      await run(
        'inspect',
        'ple_example',
        '--project',
        'example',
        '--wait',
        '--timeout',
        '40ms',
        '--json'
      )
    ).toBe(1);

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      reason: 'timeout',
      retryable: false,
      data: { endpoint: { status: 'pending-acceptance' } },
    });
    expect(result.next[0].command).toBe(
      'vercel networking privatelink inspect ple_example --project prj_example --scope team_example'
    );
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('bounds the initial inspect request by the wait timeout', async () => {
    project();
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      () => {}
    );

    const started = Date.now();

    expect(
      await run(
        'inspect',
        'ple_example',
        '--project',
        'example',
        '--wait',
        '--timeout',
        '40ms',
        '--json'
      )
    ).toBe(1);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      reason: 'timeout',
      data: { endpoint: { endpointId: 'ple_example' } },
    });
    expect(client.stdout.getFullOutput()).toBe('');
  }, 3000);

  it('inspection observes current DNS without claiming it checked the original request', async () => {
    project();
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.json(endpoint)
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
    ).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      endpoint,
    });
  });

  it.each([
    true,
    false,
  ])('verifies parent access after a deletion 404 (parent accessible: %s)', async accessible => {
    project();

    let accepted = false;

    client.scenario.get(
      '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example',
      (_req, res) =>
        accepted
          ? res
              .status(404)
              .json({ error: { code: 'not_found', message: 'missing' } })
          : res.json({ ...endpoint, networkId: 'opaque-id' })
    );
    client.scenario.delete(
      '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example',
      (_req, res) => {
        accepted = true;
        res.status(204).end();
      }
    );
    client.scenario.get('/v1/connect/networks/opaque-id', (_req, res) =>
      accessible
        ? res.json({ id: 'opaque-id' })
        : res
            .status(403)
            .json({ error: { code: 'forbidden', message: 'access lost' } })
    );
    expect(
      await run(
        'delete',
        'ple_example',
        '--network',
        'opaque-id',
        '--confirm-name',
        'ple_example',
        '--json'
      )
    ).toBe(accessible ? 0 : 1);

    if (accessible) {
      const result = JSON.parse(client.stdout.getFullOutput());

      expect(result).toMatchObject({
        outcome: 'deleted',
        endpoint: { endpointId: 'ple_example' },
        next: [
          expect.objectContaining({
            argv: expect.arrayContaining(['list']),
            when: 'List the remaining endpoints',
          }),
        ],
      });
      expect(result.endpoint).not.toHaveProperty('kind');
      expect(result.endpoint).not.toHaveProperty('status');
    } else {
      expect(client.stdout.getFullOutput()).toBe('');
      expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
        status: 'error',
        data: {
          endpoint: { endpointId: 'ple_example' },
          remote: 'may_continue',
        },
      });
    }
  });

  it('fails a deletion wait when the endpoint reaches failed', async () => {
    project();

    let accepted = false;
    let parentReads = 0;

    client.scenario.get(
      '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example',
      (_req, res) =>
        res.json({
          ...endpoint,
          networkId: 'opaque-id',
          status: accepted ? 'failed' : 'available',
        })
    );
    client.scenario.delete(
      '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example',
      (_req, res) => {
        accepted = true;
        res.status(204).end();
      }
    );
    client.scenario.get('/v1/connect/networks/opaque-id', (_req, res) => {
      parentReads++;
      res.json({ id: 'opaque-id' });
    });
    expect(
      await run(
        'delete',
        'ple_example',
        '--network',
        'opaque-id',
        '--confirm-name',
        'ple_example',
        '--json'
      )
    ).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'api_error',
      message: expect.stringContaining('Failed to delete PrivateLink endpoint'),
      data: {
        endpoint: { endpointId: 'ple_example', status: 'failed' },
        remote: 'finished',
      },
    });
    expect(parentReads).toBe(0);
  });

  it('preserves API fields without adding endpoint kind when listing as JSON', async () => {
    project();
    client.scenario.get('/v1/networking/privatelink/endpoints', (req, res) => {
      expect(req.query.projectId).toBe('prj_example');
      expect(req.query.teamId).toBe('team_example');
      res.json([
        endpoint,
        {
          endpointId: 'ple_resource',
          kind: 'resource',
          name: 'resource',
          status: 'available',
          createdAt: 200,
        },
      ]);
    });
    expect(await run('list', '--project', 'example', '--json')).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      endpoints: [
        {
          endpointId: 'ple_resource',
          kind: 'resource',
          name: 'resource',
          status: 'available',
          createdAt: 200,
        },
        endpoint,
      ],
      pagination: { next: null },
    });
    expect(client.stderr.getFullOutput()).toBe('');
  });
});
