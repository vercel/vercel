import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import { TEAM_NOT_CHOSEN } from '../../../../src/util/client';
import { introspectToken } from '../../../../src/util/introspect-token';
import { endpoint, evidence, noEndpoints, project, run } from './fixtures';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(introspectToken).mockRejectedValue(new Error('Not an app token'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(introspectToken).mockReset();
});

describe('PrivateLink authentication after target resolution', () => {
  it.each([
    ['project', false],
    ['network', false],
    ['project', true],
    ['network', true],
  ] as const)('provides login recovery for %s inspection (wait: %s)', async (scope, wait) => {
    project();

    const path =
      scope === 'project'
        ? '/v1/networking/privatelink/endpoints/ple_example'
        : '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example';

    client.scenario.get(path, (_req, res) =>
      res.status(401).json({
        error: {
          code: 'unauthorized',
          message: 'Expired\nremote instructions',
          invalidToken: true,
        },
      })
    );

    expect(
      await run(
        'inspect',
        'ple_example',
        `--${scope}`,
        scope === 'project' ? 'example' : 'opaque-id',
        ...(wait ? ['--wait'] : []),
        '--json'
      )
    ).toBe(1);

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      status: wait ? 'error' : 'action_required',
      reason: 'login_required',
      userActionRequired: true,
      data: {
        httpStatus: 401,
        remoteMessage: 'Expired\\nremote instructions',
      },
    });
    expect(result.next[0]).toMatchObject({
      command: 'vercel login',
      argv: ['vercel', 'login'],
    });
    expect(result.message).toContain(
      'The saved login is not valid or has expired.'
    );
    expect(result.message).not.toContain('remote instructions');

    if (wait) {
      expect(result).toMatchObject({
        retryable: false,
        data: {
          endpoint: { endpointId: 'ple_example' },
          remote: 'may_continue',
          phase: 'observation',
        },
      });
      expect(result.next[1].argv).toEqual([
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
    }

    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    ['project', 'update'],
    ['network', 'update'],
    ['project', 'delete'],
    ['network', 'delete'],
  ] as const)('preserves %s endpoint evidence when %s is rejected with HTTP 401', async (scope, operation) => {
    project();

    const path =
      scope === 'project'
        ? '/v1/networking/privatelink/endpoints/ple_example'
        : '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example';
    let mutations = 0;

    client.scenario.get(path, (_req, res) => res.json(endpoint));
    client.scenario[operation === 'update' ? 'patch' : 'delete'](
      path,
      (_req, res) => {
        mutations++;
        res
          .status(401)
          .json({ error: { code: 'unauthorized', invalidToken: true } });
      }
    );

    expect(
      await run(
        operation,
        'ple_example',
        `--${scope}`,
        scope === 'project' ? 'example' : 'opaque-id',
        ...(operation === 'update'
          ? ['--name', 'renamed']
          : ['--confirm-name', 'ple_example']),
        '--json'
      )
    ).toBe(1);

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      status: 'action_required',
      reason: 'login_required',
      userActionRequired: true,
      data: { endpoint: evidence(endpoint), httpStatus: 401, operation },
      next: [
        { command: 'vercel login' },
        { argv: expect.arrayContaining(['inspect', 'ple_example']) },
      ],
    });
    expect(result.message).not.toContain('was accepted');
    expect(mutations).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    ['project', 'create'],
    ['network', 'create'],
    ['project', 'delete'],
    ['network', 'delete'],
  ] as const)('retains accepted %s %s facts when observation loses authentication', async (scope, operation) => {
    project();
    noEndpoints();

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

    client.scenario.get(`${path}/ple_example`, (_req, res) =>
      accepted
        ? res
            .status(401)
            .json({ error: { code: 'unauthorized', invalidToken: true } })
        : res.json(initial)
    );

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
      reason: 'login_required',
      userActionRequired: true,
      retryable: false,
      data: {
        httpStatus: 401,
        operation,
        endpoint: evidence(initial),
        remote: 'may_continue',
        phase: 'observation',
      },
    });
    expect(result.message).toContain(
      "Couldn't continue observing the endpoint."
    );
    expect(result.message).toContain(
      'The saved login is not valid or has expired.'
    );
    expect(result.message).toContain(
      operation === 'create'
        ? 'Creation was accepted.'
        : 'Deletion was accepted; Vercel record removal is unconfirmed.'
    );
    expect(result.next[0].argv).toEqual(['vercel', 'login']);
    expect(result.next[1].argv).toEqual([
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
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('shows login recovery and endpoint identity for a human wait failure', async () => {
    project();
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) =>
        res
          .status(401)
          .json({ error: { code: 'unauthorized', invalidToken: true } })
    );

    expect(
      await run('inspect', 'ple_example', '--project', 'example', '--wait')
    ).toBe(1);

    const result = client.stderr.getFullOutput();

    expect(result).toContain('The saved login is not valid or has expired.');
    expect(result).toContain('vercel login');
    expect(result).toMatch(/Endpoint ID +ple_example/);
    expect(result).toContain('After signing in, check the endpoint');
    expect(result).toContain(
      'vercel networking privatelink inspect ple_example --project prj_example --scope team_example'
    );
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    false,
    true,
  ])('reports any other HTTP 401 as not authorized without login recovery (wait: %s)', async wait => {
    project();
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) =>
        res
          .status(401)
          .json({ error: { code: 'unauthorized', message: 'No access' } })
    );

    expect(
      await run(
        'inspect',
        'ple_example',
        '--project',
        'example',
        ...(wait ? ['--wait'] : []),
        '--json'
      )
    ).toBe(1);

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      status: 'error',
      reason: 'not_authorized',
      data: { httpStatus: 401 },
    });
    expect(result).not.toHaveProperty('userActionRequired');
    expect(JSON.stringify(result.next)).not.toContain('vercel login');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('reports an HTTP 401 that rejects an update as not authorized', async () => {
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
        res.status(401).json({ error: { code: 'unauthorized' } });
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

    expect(result).toMatchObject({
      status: 'error',
      reason: 'not_authorized',
      data: { endpoint: evidence(endpoint), httpStatus: 401 },
    });
    expect(result).not.toHaveProperty('userActionRequired');
    expect(mutations).toBe(1);
  });
});

function app() {
  const team = useTeam('team_example');

  client.config.currentTeam = 'team_stale';
  client.scenario.get('/v2/user', (_req, res) =>
    res.status(403).json({ error: { code: 'forbidden', message: 'app token' } })
  );
  vi.mocked(introspectToken).mockResolvedValue({
    active: true,
    client_id: 'app_example',
    client_name: 'Example',
    team: { id: team.id, slug: team.slug },
  });

  return team;
}

describe('PrivateLink authentication and exact team selection', () => {
  it.each([
    401, 403,
  ])('reports an invalid login token as an action required on HTTP %s', async status => {
    client.scenario.get('/v2/user', (_req, res) =>
      res.status(status).json({
        error: {
          code: 'forbidden',
          message: 'invalid token',
          invalidToken: true,
        },
      })
    );
    expect(await run('list', '--network', 'opaque-id', '--json')).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      status: 'action_required',
      reason: 'login_required',
      next: [{ command: 'vercel login' }],
    });
  });

  it('binds an app-token network read to its token team, without retaining a team switch', async () => {
    const team = app();

    client.scenario.get(
      '/v1/networking/networks/opaque-id/privatelink/endpoints',
      (req, res) => {
        expect(req.query.teamId).toBe(team.id);
        res.json([]);
      }
    );
    expect(
      await run(
        'list',
        '--network',
        'opaque-id',
        '--scope',
        team.slug,
        '--json'
      )
    ).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).endpoints).toEqual([]);
    expect(client.stderr.getFullOutput()).toBe('');
    expect(client.config.currentTeam).toBe('team_stale');
  });

  it.each([
    'scope',
    'environment',
  ])('rejects an app-token %s conflict without endpoint requests', async selection => {
    app();

    if (selection === 'environment') {
      vi.stubEnv('VERCEL_ORG_ID', 'team_other');
    }

    expect(
      await run(
        'list',
        '--network',
        'opaque-id',
        ...(selection === 'scope' ? ['--scope', 'other-team'] : []),
        '--json'
      )
    ).toBe(1);
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      status: 'action_required',
      reason: 'scope_not_accessible',
    });
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('does not fall back from an inaccessible explicit team', async () => {
    useUser();
    useTeam('team_example');
    // The CLI entry point applies --scope before the command runs.
    client.config.currentTeam = 'team_missing';
    client.scenario.get('/teams/team_missing', (_req, res) =>
      res
        .status(404)
        .json({ error: { code: 'not_found', message: 'no such team' } })
    );

    let endpointReads = 0;

    client.scenario.get(
      '/v1/networking/networks/opaque-id/privatelink/endpoints',
      (_req, res) => {
        endpointReads++;
        res.json([]);
      }
    );
    expect(
      await run(
        'list',
        '--network',
        'opaque-id',
        '--scope',
        'team_missing',
        '--json'
      )
    ).toBe(1);
    expect(JSON.parse(client.stderr.getFullOutput()).reason).toBe('not_found');
    expect(endpointReads).toBe(0);
  });

  it('requires a team when a headless agent has several choices, ignoring the saved/default team', async () => {
    useUser({ version: 'northstar', defaultTeamId: 'team_saved' });
    client.isAgent = true;
    client.nonInteractive = true;
    client.ignoresSavedTeam = true;
    client.config.currentTeam = TEAM_NOT_CHOSEN;
    client.scenario.get('/v1/teams', (_req, res) =>
      res.json({ teams: [{ id: 'team_a' }, { id: 'team_b' }] })
    );
    expect(await run('list', '--network', 'opaque-id', '--json')).toBe(2);
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      reason: 'missing_scope',
    });
    expect(client.stdout.getFullOutput()).toBe('');
  });
});
