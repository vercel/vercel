import { afterEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { endpoint, project, run } from './fixtures';

afterEach(() => vi.unstubAllEnvs());

describe('PrivateLink DNS and mutation effects', () => {
  it.each([
    ['project', undefined, true, true],
    ['project', undefined, false, false],
    ['network', undefined, true, false],
    ['project', 'interface', true, true],
    ['project', 'interface', false, false],
    ['network', 'interface', true, false],
    ['project', 'resource', true, false],
    ['project', 'future', true, false],
  ] as const)('guides manual deployment after inspecting readiness (%s, %s, DNS %s)', async (scope, kind, dns, deployment) => {
    project();

    const path =
      scope === 'project'
        ? '/v1/networking/privatelink/endpoints/ple_example'
        : '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example';

    client.scenario.get(path, (_req, res) =>
      res.json({
        ...endpoint,
        kind,
        privateDnsNames: dns ? ['payments.internal'] : [],
      })
    );
    expect(
      await run(
        'inspect',
        'ple_example',
        '--wait',
        scope === 'project' ? '--project' : '--network',
        scope === 'project' ? 'example' : 'opaque-id',
        '--json'
      )
    ).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());

    expect(result.endpoint.status).toBe('available');
    expect(
      (result.next ?? []).some(
        (step: { argv: string[] }) => step.argv[1] === 'deploy'
      )
    ).toBe(deployment);
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('prints material deployment guidance after a human readiness inspection', async () => {
    project();
    vi.stubEnv('VERCEL_GUIDANCE_DISABLED', '1');
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) =>
        res.json({ ...endpoint, privateDnsNames: ['payments.internal'] })
    );
    expect(
      await run('inspect', 'ple_example', '--project', 'example', '--wait')
    ).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      'Redeploy so existing deployments use the new private DNS'
    );
    expect(client.stderr.getFullOutput()).not.toContain('.:');
    expect(client.stderr.getFullOutput()).toContain(
      'vercel deploy <PROJECT_DIRECTORY> --project prj_example --scope team_example --environment <ENVIRONMENT>'
    );
    expect(client.stdout.getFullOutput()).toContain('ple_example');
  });

  it.each([
    ['project', true, 'available', true],
    ['project', false, 'available', true],
    ['project', true, 'provisioning', true],
    ['network', true, 'available', false],
    ['network', false, 'available', false],
  ] as const)('keeps deployment guidance conditional (%s, DNS %s, %s)', async (scope, dns, status, deployment) => {
    project();

    const path =
      scope === 'project'
        ? '/v1/networking/privatelink/endpoints/ple_example'
        : '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example';

    client.scenario.get(path, (_req, res) =>
      res.json({
        ...endpoint,
        privateDnsNames: dns ? [] : ['payments.internal'],
      })
    );
    client.scenario.patch(path, (req, res) => {
      expect(req.body).toEqual({ enablePrivateDns: dns });
      res.json({
        ...endpoint,
        status,
        privateDnsNames: dns ? ['payments.internal'] : [],
      });
    });
    expect(
      await run(
        'update',
        'ple_example',
        scope === 'project' ? '--project' : '--network',
        scope === 'project' ? 'example' : 'opaque-id',
        dns ? '--private-dns' : '--no-private-dns',
        '--confirm-name',
        'ple_example',
        '--json'
      )
    ).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());

    expect(result.outcome).toBe('updated');
    const deploy = result.next.find(
      (next: { argv: string[] }) => next.argv[1] === 'deploy'
    );

    expect(Boolean(deploy)).toBe(deployment);

    if (deploy) {
      expect(
        deploy.when.startsWith('Once the endpoint is available, redeploy')
      ).toBe(status !== 'available');
    }

    expect(client.stderr.getFullOutput()).toBe('');
  });

  it.each([
    'pending-acceptance',
    'rejected',
  ])('keeps inspection before conditional deployment guidance after disabling DNS while %s', async status => {
    project();
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) =>
        res.json({
          ...endpoint,
          status,
          privateDnsNames: ['payments.internal'],
        })
    );
    client.scenario.patch(
      '/v1/networking/privatelink/endpoints/ple_example',
      (req, res) => {
        expect(req.body).toEqual({ enablePrivateDns: false });
        res.json({ ...endpoint, status, privateDnsNames: [] });
      }
    );

    expect(
      await run(
        'update',
        'ple_example',
        '--project',
        'example',
        '--no-private-dns',
        '--confirm-name',
        'ple_example',
        '--json'
      )
    ).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());

    expect(result.next[0].argv[3]).toBe('inspect');
    expect(result.next[1]).toMatchObject({
      argv: [
        'vercel',
        'deploy',
        '<PROJECT_DIRECTORY>',
        '--project',
        'prj_example',
        '--scope',
        'team_example',
        '--environment',
        '<ENVIRONMENT>',
      ],
      when: expect.stringContaining('Once the endpoint is available, redeploy'),
    });
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('keeps material DNS guidance visible when convenience guidance is disabled', async () => {
    project();
    vi.stubEnv('VERCEL_GUIDANCE_DISABLED', '1');
    client.nonInteractive = true;
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.json(endpoint)
    );
    client.scenario.patch(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) =>
        res.json({ ...endpoint, privateDnsNames: ['payments.internal'] })
    );
    expect(
      await run(
        'update',
        'ple_example',
        '--project',
        'example',
        '--private-dns',
        '--confirm-name',
        'ple_example',
        '--non-interactive'
      )
    ).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      'Redeploy so existing deployments use the new private DNS'
    );
    expect(client.stderr.getFullOutput()).not.toContain('privatelink inspect');
    expect(client.stdout.getFullOutput()).toBe('ple_example\n');
  });

  it('does not imply deployment or API work for an unchanged DNS setting', async () => {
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
        '--no-private-dns',
        '--json'
      )
    ).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());

    expect(result.outcome).toBe('unchanged');
    expect(result.next).toHaveLength(1);
    expect(result.next[0].argv[3]).toBe('inspect');
  });

  it.each([
    'update',
    'delete',
  ] as const)('does not retry an uncertain %s and retains the endpoint', async action => {
    project();

    let attempts = 0;

    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.json(endpoint)
    );

    const fail = (
      _req: unknown,
      res: { status: (status: number) => { json: (body: unknown) => void } }
    ) => {
      attempts++;
      res.status(409).json({
        error: {
          code: 'uncertain_outcome',
          message: 'untrusted retry instruction',
        },
      });
    };

    if (action === 'update') {
      client.scenario.patch(
        '/v1/networking/privatelink/endpoints/ple_example',
        fail
      );
    } else {
      client.scenario.delete(
        '/v1/networking/privatelink/endpoints/ple_example',
        fail
      );
    }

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
    ).toBe(1);
    expect(attempts).toBe(1);

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      status: 'error',
      reason: 'unknown_outcome',
      data: { endpoint: { endpointId: 'ple_example' } },
    });
    expect(result.next[0].argv[3]).toBe('inspect');
    expect(JSON.stringify(result.next)).not.toContain('untrusted');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('preserves the observed state when deletion is only accepted', async () => {
    project();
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
        '--confirm-name',
        'ple_example',
        '--no-wait',
        '--json'
      )
    ).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      outcome: 'accepted',
      endpoint: { status: 'available' },
    });
  });

  it('replays a changed name quoted in the approval command without sending the change', async () => {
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
        '--name',
        'arbitrary name',
        '--private-dns',
        '--json'
      )
    ).toBe(2);

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result.next[0].argv).toEqual([
      'vercel',
      'networking',
      'privatelink',
      'update',
      'ple_example',
      '--project',
      'example',
      '--name',
      'arbitrary name',
      '--private-dns',
      '--json',
      '--confirm-name',
      'ple_example',
    ]);
    expect(result.next[0].command).toContain(
      process.platform === 'win32'
        ? '--name "arbitrary name"'
        : "--name 'arbitrary name'"
    );
    expect(mutations).toBe(0);
    expect(client.stdout.getFullOutput()).toBe('');
  });
});
