import { afterEach, describe, expect, it, vi } from 'vitest';
import { access, mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { endpoint, noEndpoints, project, run } from './fixtures';
import whoami from '../../../../src/commands/whoami';
import chars from '../../../../src/util/output/chars';

const directories: string[] = [];
const originalCwd = process.cwd();

afterEach(async () => {
  vi.unstubAllEnvs();
  process.chdir(originalCwd);

  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe('PrivateLink interaction and context selection', () => {
  it.each([
    'json',
    'non-interactive',
    'stdin',
    'stderr',
    'agent',
    'CI',
  ])('never prompts or supplies missing creation data in %s mode', async mode => {
    if (mode === 'stdin') {
      client.stdin.isTTY = false;
    }

    if (mode === 'stderr') {
      client.stderr.isTTY = false;
    }

    if (mode === 'non-interactive') {
      client.nonInteractive = true;
    }

    if (mode === 'agent') {
      client.isAgent = true;
      client.nonInteractive = true;
    }

    if (mode === 'CI') {
      vi.stubEnv('CI', '1');
    }

    expect(
      await run(
        'create',
        ...(mode === 'json'
          ? ['--json']
          : mode === 'non-interactive'
            ? ['--non-interactive']
            : [])
      )
    ).toBe(2);

    if (mode === 'agent' || mode === 'non-interactive') {
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'missing_arguments',
        message: expect.stringContaining('--aws-service-name'),
      });
    } else {
      expect(client.stderr.getFullOutput()).toContain('Missing inputs');
      expect(client.stderr.getFullOutput()).toContain('--aws-service-name');
    }
  });

  it('writes the error document for an agent without --json', async () => {
    project();
    client.isAgent = true;
    client.nonInteractive = true;
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_missing',
      (_req, res) =>
        res.status(404).json({ error: { code: 'not_found', message: 'gone' } })
    );

    expect(await run('inspect', 'ple_missing', '--project', 'example')).toBe(1);

    const document = JSON.parse(client.stdout.getFullOutput());

    expect(document).toMatchObject({
      status: 'error',
      reason: 'not_found',
      data: { endpointId: 'ple_missing', httpStatus: 404 },
      next: [
        expect.objectContaining({
          argv: expect.arrayContaining(['list', '--project', 'prj_example']),
        }),
      ],
    });
    expect(client.stderr.getFullOutput()).not.toContain('Error:');
  });

  it.each([
    'json',
    'CI',
    'stdin',
    'stderr',
  ])('keeps %s restrictions when an agent opts into prompts', async mode => {
    client.isAgent = true;
    client.nonInteractive = false;

    if (mode === 'stdin') {
      client.stdin.isTTY = false;
    }

    if (mode === 'stderr') {
      client.stderr.isTTY = false;
    }

    if (mode === 'CI') {
      vi.stubEnv('CI', '1');
    }

    expect(
      await run(
        'create',
        '--non-interactive=false',
        ...(mode === 'json' ? ['--json'] : [])
      )
    ).toBe(2);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toContain('Missing inputs');
    expect(client.stderr.getFullOutput()).not.toContain('Endpoint name?');
  });

  it('creates without a consent prompt and writes the endpoint ID to piped stdout', async () => {
    project();
    client.stdout.isTTY = false;
    noEndpoints();
    client.scenario.post('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.status(201).json({ ...endpoint, status: 'creating' })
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
        '--no-wait'
      )
    ).toBe(0);
    expect(client.stdout.getFullOutput()).toBe('ple_example\n');
    expect(client.stderr.getFullOutput()).toMatch(
      /^ {2}Creating +ple_example$/m
    );
    expect(client.stderr.getFullOutput()).not.toContain('?');
  });

  it('collects missing creation fields interactively and waits without a consent prompt', async () => {
    const team = project();

    team.slug = 'acme';

    let stderrAtRequest = '';

    noEndpoints();
    client.scenario.post('/v1/networking/privatelink/endpoints', (req, res) => {
      stderrAtRequest = client.stderr.getFullOutput();
      expect(req.body).toMatchObject({
        name: 'payments',
        awsServiceName: 'service',
        vercelRegion: 'iad1',
      });
      res.status(201).json({ ...endpoint, status: 'creating' });
    });
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.json(endpoint)
    );

    const pending = run('create', '--project', 'example');

    await expect(client.stderr).toOutput('Endpoint name?');
    client.events.type('payments');
    client.events.keypress('enter');
    await expect(client.stderr).toOutput('AWS endpoint service name?');
    client.events.type('service');
    client.events.keypress('enter');
    await expect(client.stderr).toOutput('Vercel region?');
    client.events.type('iad1');
    client.events.keypress('enter');
    expect(await pending).toBe(0);

    const stderr = client.stderr.getFullOutput();

    expect(stderr).toMatch(/^✓ Created +ple_example$/m);
    expect(stderr).not.toContain('Create PrivateLink endpoint?');
    expect(stderrAtRequest).toContain('Creating PrivateLink endpoint');
    expect(stderrAtRequest).toMatch(/Team +acme/);
    expect(stderrAtRequest).toMatch(/Project +example/);
    expect(stderrAtRequest).toMatch(/Name +payments/);
    expect(stderrAtRequest).toMatch(/Service Name +service/);
    expect(stderrAtRequest).toMatch(/Vercel region +iad1/);
    expect(stderrAtRequest).toMatch(/Private DNS +Disabled/);
    expect(stderr).toContain('Run this again without prompts');
    expect(stderr).toContain(
      'vercel networking privatelink create <NAME> --aws-service-name <AWS_SERVICE_NAME> --region <REGION> --project prj_example --scope team_example'
    );
  }, 15_000);

  it('does not prompt for a region or print a replay hint for a network target', async () => {
    project();
    noEndpoints();
    client.scenario.post(
      '/v1/networking/networks/opaque-id/privatelink/endpoints',
      (_req, res) => res.status(201).json({ ...endpoint, status: 'creating' })
    );

    const pending = run('create', '--network', 'opaque-id', '--no-wait');

    await expect(client.stderr).toOutput('Endpoint name?');
    client.events.type('payments');
    client.events.keypress('enter');
    await expect(client.stderr).toOutput('AWS endpoint service name?');
    client.events.type('service');
    client.events.keypress('enter');
    expect(await pending).toBe(0);

    const stderr = client.stderr.getFullOutput();

    expect(stderr).not.toContain('Vercel region?');
    expect(stderr).toMatch(/ {2}Creating +ple_example\n/);
    expect(stderr).not.toContain('Run this again without prompts');
    expect(stderr).not.toContain('Creating PrivateLink endpoint');
    expect(stderr).not.toContain('--region');
  });

  it('allows an agent to explicitly opt into TTY interaction and cancel with Escape', async () => {
    project();
    client.isAgent = true;
    client.nonInteractive = false;

    const pending = run(
      'create',
      '--project',
      'example',
      '--non-interactive=false'
    );

    await expect(client.stderr).toOutput('Endpoint name?');
    client.events.keypress('escape');
    expect(await pending).toBe(130);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toContain('Nothing was changed');
  });

  it('uses linked project context without linking or writing configuration', async () => {
    project();
    client.config.currentTeam = 'team_stale';
    client.scenario.get('/teams/team_stale', (_req, res) =>
      res.json({ id: 'team_stale', slug: 'stale' })
    );

    const directory = await mkdtemp(join(tmpdir(), 'privatelink-linked-'));

    directories.push(directory);
    await mkdir(join(directory, '.vercel'));
    await writeFile(
      join(directory, '.vercel', 'project.json'),
      JSON.stringify({ orgId: 'team_example', projectId: 'prj_example' })
    );
    client.cwd = directory;
    client.scenario.get('/v1/networking/privatelink/endpoints', (req, res) => {
      expect(req.query.projectId).toBe('prj_example');
      res.json([]);
    });
    expect(await run('list', '--json')).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).endpoints).toEqual([]);
  });

  it.each([
    'vercel.js',
    'vercel.ts',
  ])('never runs a checkout %s while finding the project', async file => {
    project();

    const directory = await mkdtemp(join(tmpdir(), 'privatelink-config-'));
    const marker = join(directory, 'config-ran');

    directories.push(directory);
    await mkdir(join(directory, '.vercel'));
    await writeFile(
      join(directory, '.vercel', 'project.json'),
      JSON.stringify({ orgId: 'team_example', projectId: 'prj_example' })
    );
    await writeFile(
      join(directory, file),
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\nexport default { services: { web: { root: 'apps/web' } } };`
    );
    await mkdir(join(directory, 'apps', 'web'), { recursive: true });
    client.cwd = join(directory, 'apps', 'web');
    noEndpoints();

    expect(await run('list', '--project', 'example', '--json')).toBe(0);
    await expect(access(marker)).rejects.toThrow();
    await expect(
      access(join(directory, '.vercel', 'vercel.json'))
    ).rejects.toThrow();
  });

  it('reports an unlinked directory with explicit selector guidance', async () => {
    project();

    const directory = await mkdtemp(join(tmpdir(), 'privatelink-unlinked-'));

    directories.push(directory);
    client.cwd = directory;
    expect(await run('list', '--json')).toBe(1);
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      reason: 'not_linked',
      next: [
        {
          command: 'vercel link',
          argv: ['vercel', 'link'],
          when: 'Link this directory to a project',
        },
      ],
    });
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('reports an unlinked directory before prompting for creation fields', async () => {
    project();

    const directory = await mkdtemp(join(tmpdir(), 'privatelink-unlinked-'));

    directories.push(directory);
    client.cwd = directory;
    expect(await run('create')).toBe(1);

    const stderr = client.stderr.getFullOutput();

    expect(stderr).toContain(
      `${chars.fatal} Your codebase isn't linked to a project`
    );
    expect(stderr).not.toContain('Endpoint name?');
  });

  it('names the project it creates in when the link selects it', async () => {
    const team = project();

    team.slug = 'acme';

    const directory = await mkdtemp(join(tmpdir(), 'privatelink-linked-'));

    directories.push(directory);
    await mkdir(join(directory, '.vercel'));
    await writeFile(
      join(directory, '.vercel', 'project.json'),
      JSON.stringify({ orgId: 'team_example', projectId: 'prj_example' })
    );
    client.cwd = directory;

    let stderrAtRequest = '';

    client.scenario.post(
      '/v1/networking/privatelink/endpoints',
      (_req, res) => {
        stderrAtRequest = client.stderr.getFullOutput();
        res.status(201).json({ ...endpoint, status: 'creating' });
      }
    );

    expect(
      await run(
        'create',
        'payments',
        '--region',
        'iad1',
        '--aws-service-name',
        'service',
        '--no-wait'
      )
    ).toBe(0);
    expect(stderrAtRequest).toMatch(/^ {2}Project +acme\/example$/m);
  });

  it('does not repeat an explicitly selected project', async () => {
    project();
    client.scenario.post('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.status(201).json({ ...endpoint, status: 'creating' })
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
        '--no-wait'
      )
    ).toBe(0);
    expect(client.stderr.getFullOutput()).not.toMatch(/^ {2}Project /m);
  });

  it.each([
    false,
    true,
  ])('uses the same linked team as whoami for a network unless an explicit scope is supplied (%s)', async explicitScope => {
    project();
    client.scenario.get('/teams/team_global', (_req, res) =>
      res.json({ id: 'team_global', slug: 'global-team' })
    );

    const directory = await mkdtemp(
      join(tmpdir(), 'privatelink-network-team-')
    );

    directories.push(directory);
    await mkdir(join(directory, '.vercel'));
    await writeFile(
      join(directory, '.vercel', 'project.json'),
      JSON.stringify({ orgId: 'team_example', projectId: 'prj_unavailable' })
    );
    client.cwd = directory;
    client.config.currentTeam = 'team_global';
    client.setArgv('whoami', '--json');

    expect(await whoami(client)).toBe(0);

    const identity = JSON.parse(client.stdout.getFullOutput());
    const before = client.stdout.getFullOutput().length;

    expect(identity.team.id).toBe('team_example');
    client.config.currentTeam = 'team_global';

    const expectedTeam = explicitScope ? 'team_global' : identity.team.id;
    let requestedTeam: unknown;

    client.scenario.get('/v1/connect/networks/opaque-id', (req, res) => {
      requestedTeam = req.query.teamId;

      if (requestedTeam !== expectedTeam) {
        return res.status(404).json({ error: { code: 'not_found' } });
      }

      return res.json({ id: 'opaque-id', name: 'network' });
    });

    expect(
      await run(
        'context',
        '--network',
        'opaque-id',
        ...(explicitScope ? ['--scope', 'team_global'] : []),
        '--json'
      ),
      client.stderr.getFullOutput()
    ).toBe(0);
    expect(requestedTeam).toBe(expectedTeam);
    expect(
      JSON.parse(client.stdout.getFullOutput().slice(before)).context.teamId
    ).toBe(expectedTeam);
    expect(client.config.currentTeam).toBe('team_global');
  });

  it('rejects an explicit project conflicting with environment context', async () => {
    project();
    vi.stubEnv('VERCEL_ORG_ID', 'team_example');
    vi.stubEnv('VERCEL_PROJECT_ID', 'prj_other');
    expect(await run('list', '--project', 'example', '--json')).toBe(2);
    expect(JSON.parse(client.stderr.getFullOutput()).message).toContain(
      'VERCEL_PROJECT_ID'
    );
  });

  it('rejects a personal-account VERCEL_ORG_ID as the team source', async () => {
    project();
    vi.stubEnv('VERCEL_ORG_ID', 'user_example');
    vi.stubEnv('VERCEL_PROJECT_ID', 'prj_example');

    let requests = 0;

    client.scenario.get('/v1/networking/privatelink/endpoints', (_req, res) => {
      requests++;
      res.json([]);
    });
    expect(await run('list', '--json')).toBe(2);
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      status: 'action_required',
      reason: 'missing_scope',
    });
    expect(requests).toBe(0);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('rejects --scope that names a different team than VERCEL_ORG_ID', async () => {
    project();
    vi.stubEnv('VERCEL_ORG_ID', 'team_other');
    vi.stubEnv('VERCEL_PROJECT_ID', 'prj_example');

    let requests = 0;

    client.scenario.get(
      '/v1/networking/networks/opaque-id/privatelink/endpoints',
      (_req, res) => {
        requests++;
        res.json([]);
      }
    );
    expect(
      await run(
        'list',
        '--network',
        'opaque-id',
        '--scope',
        'team_example',
        '--json'
      )
    ).toBe(2);

    const result = JSON.parse(client.stderr.getFullOutput());

    expect(result).toMatchObject({
      status: 'action_required',
      reason: 'conflict',
    });
    expect(result.message).toMatch(/^Can't use --scope with VERCEL_ORG_ID\./);
    expect(requests).toBe(0);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    false,
    true,
  ])('uses the linked team instead of a different saved team (--project: %s)', async explicitProject => {
    project();
    client.config.currentTeam = 'team_stale';
    client.scenario.get('/teams/team_stale', (_req, res) =>
      res.json({ id: 'team_stale', slug: 'stale' })
    );

    const directory = await mkdtemp(join(tmpdir(), 'privatelink-saved-team-'));

    directories.push(directory);
    await mkdir(join(directory, '.vercel'));
    await writeFile(
      join(directory, '.vercel', 'project.json'),
      JSON.stringify({
        orgId: 'team_example',
        projectId: 'prj_example',
        projectName: 'example',
      })
    );
    client.cwd = directory;

    let requestedTeam: unknown;

    client.scenario.get('/v1/networking/privatelink/endpoints', (req, res) => {
      requestedTeam = req.query.teamId;
      res.json([]);
    });
    expect(
      await run(
        'list',
        ...(explicitProject ? ['--project', 'example'] : []),
        '--json'
      ),
      client.stderr.getFullOutput()
    ).toBe(0);
    expect(requestedTeam).toBe('team_example');
    expect(client.config.currentTeam).toBe('team_stale');
  });

  it('reports a project outside an explicitly selected team as not found there', async () => {
    project();
    // The CLI entry point applies --scope before the command runs.
    client.config.currentTeam = 'team_other';
    client.scenario.get('/teams/team_other', (_req, res) =>
      res.json({ id: 'team_other', slug: 'other' })
    );

    let requests = 0;

    client.scenario.get('/v1/networking/privatelink/endpoints', (_req, res) => {
      requests++;
      res.json([]);
    });
    expect(
      await run(
        'list',
        '--project',
        'example',
        '--scope',
        'team_other',
        '--json'
      )
    ).toBe(1);
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      reason: 'project_not_found',
      message: "Couldn't find project example in other.",
    });
    expect(requests).toBe(0);
  });

  it('rejects a project linked to a personal account', async () => {
    project();

    const user = useUser({ id: 'user_example' });

    const directory = await mkdtemp(join(tmpdir(), 'privatelink-personal-'));

    directories.push(directory);
    await mkdir(join(directory, '.vercel'));
    await writeFile(
      join(directory, '.vercel', 'project.json'),
      JSON.stringify({ orgId: user.id, projectId: 'prj_example' })
    );
    client.cwd = directory;
    expect(await run('list', '--json')).toBe(2);
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      status: 'action_required',
      reason: 'missing_scope',
    });
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('keeps a direct network selection independent of project discovery permissions', async () => {
    project();
    client.scenario.get(
      '/v1/networking/networks/opaque-id/privatelink/endpoints',
      (_req, res) => res.json([])
    );
    expect(await run('list', '--network', 'opaque-id', '--json')).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).endpoints).toEqual([]);
  });

  it('reports wait phases and stops a waited creation at AWS service-owner acceptance', async () => {
    project();
    noEndpoints();
    client.scenario.post('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.json({ ...endpoint, status: 'creating' })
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
        'service'
      )
    ).toBe(0);

    const stderr = client.stderr.getFullOutput();

    expect(stderr).toContain('Waiting for PrivateLink endpoint availability');
    expect(stderr).toMatch(/Status +creating/);
    expect(stderr).toMatch(/Status +pending-acceptance/);
    expect(stderr).toMatch(/^✓ Created +ple_example$/m);
    expect(stderr.slice(stderr.indexOf('✓ Created'))).toContain(
      'The AWS service owner must accept the connection'
    );
    expect(stderr).not.toContain('Ready');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    'resource',
    'future',
  ])('keeps interface approval instructions out of %s waits', async kind => {
    project();
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => {
        res.json({ ...endpoint, kind, status: 'pending-acceptance' });
        setTimeout(() => process.emit('SIGINT'), 10);
      }
    );
    expect(
      await run('inspect', 'ple_example', '--project', 'example', '--wait')
    ).toBe(130);
    expect(client.stderr.getFullOutput()).toMatch(/Status +pending-acceptance/);
    expect(client.stderr.getFullOutput()).not.toContain('AWS service owner');
  });

  it('labels the recovery after an interrupted deletion wait', async () => {
    project();

    let accepted = false;

    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => {
        res.json({ ...endpoint, status: accepted ? 'deleting' : 'available' });

        if (accepted) {
          setTimeout(() => process.emit('SIGINT'), 10);
        }
      }
    );
    client.scenario.delete(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => {
        accepted = true;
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
        'ple_example'
      )
    ).toBe(130);

    const stderr = client.stderr.getFullOutput();

    expect(stderr).toContain('Stopped waiting. Remote work may continue.');
    expect(stderr).toMatch(/Status +deleting/);
    expect(stderr).toContain('Check whether the deletion finished:');
    expect(stderr).not.toContain('Next step:');
  });

  it.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
    ['SIGHUP', 129],
  ] as const)('stops local waiting on %s while preserving remote evidence', async (signal, code) => {
    project();
    noEndpoints();
    client.scenario.post('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.status(201).json({ ...endpoint, status: 'creating' })
    );
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => {
        res.json({ ...endpoint, status: 'provisioning' });
        setTimeout(() => process.emit(signal), 10);
      }
    );

    const listeners = process.listenerCount(signal);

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
    ).toBe(code);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      reason: 'canceled',
      data: { remote: 'may_continue', endpoint: { endpointId: 'ple_example' } },
    });
    expect(process.listenerCount(signal)).toBe(listeners);
  });
});
