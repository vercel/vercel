import { describe, beforeEach, expect, it, vi } from 'vitest';
import { join } from 'path';
import { writeFile } from 'node:fs/promises';
import { mkdirp, pathExists, writeJSON } from 'fs-extra';
import open from 'open';
import { client } from '../../../mocks/client';
import { useAppToken } from '../../../mocks/app-token';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import { defaultProject, useProject } from '../../../mocks/project';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import connect from '../../../../src/commands/connex';
import * as configFilesUtil from '../../../../src/util/config/files';
import * as introspectTokenUtil from '../../../../src/util/introspect-token';
import {
  fakeConnexClient,
  useConnexServiceNotFound,
} from '../../../mocks/connex';

// PNG magic header.
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52,
]);

async function writeTmpFile(name: string, bytes: Buffer): Promise<string> {
  const dir = setupTmpDir();
  const path = join(dir, name);
  await writeFile(path, new Uint8Array(bytes));
  return path;
}

vi.mock('open', () => ({ default: vi.fn(() => Promise.resolve()) }));
vi.mock('../../../../src/util/sleep', () => ({
  default: vi.fn(() => Promise.resolve()),
}));
vi.setConfig({ testTimeout: 15000 });

describe('connex create', () => {
  let user: ReturnType<typeof useUser>;
  let team: { id: string; slug: string };
  const writeConfigSpy = vi.spyOn(configFilesUtil, 'writeToConfigFile');

  beforeEach(() => {
    client.reset();
    client.cwd = setupTmpDir();
    writeConfigSpy.mockClear();
    (open as unknown as ReturnType<typeof vi.fn>).mockClear();
    user = useUser();
    team = useTeam('team_test');
    client.config.currentTeam = team.id;
  });

  it('should error when no service argument is provided', async () => {
    client.setArgv('connect', 'create');

    const exitCode = await connect(client);

    await expect(client.stderr).toOutput('Missing service.');
    expect(exitCode).toBe(2);
  });

  it('should error in non-interactive mode without --name', async () => {
    client.setArgv('connect', 'create', 'slack');
    (client.stdin as any).isTTY = false;

    const exitCode = await connect(client);

    await expect(client.stderr).toOutput('Missing required option --name');
    expect(exitCode).toBe(2);
  });

  it('should show friendly error when connect feature flag is off (404)', async () => {
    useConnexServiceNotFound(client);
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      res.statusCode = 404;
      res.json({ error: { code: 'not_found', message: 'Not Found' } });
    });

    client.setArgv('connect', 'create', 'slack', '--name', 'test-app');

    const exitCode = await connect(client);

    await expect(client.stderr).toOutput('Connect is not enabled');
    expect(exitCode).toBe(1);
  });

  it('should create client directly when POST succeeds (no browser)', async () => {
    useConnexServiceNotFound(client);
    let postBody: any;
    let pollHit = false;
    client.scenario.post('/v1/connect/connectors/managed', (req, res) => {
      postBody = req.body;
      res.json(fakeConnexClient({ id: 'scl_direct1', uid: 'uid_direct1' }));
    });
    client.scenario.get('/v1/connect/result/:code', (_req, res) => {
      pollHit = true;
      res.json({ status: 'pending' });
    });

    client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(postBody).toMatchObject({
      service: 'slack',
      name: 'my-bot',
      triggers: { enabled: false },
    });
    expect(typeof postBody.request_code).toBe('string');
    expect(pollHit).toBe(false);
    await expect(client.stderr).toOutput('scl_direct1 (UID uid_direct1)');
  });

  it('requires --triggers when selecting trigger events', async () => {
    let requestMade = false;
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      requestMade = true;
      res.json(fakeConnexClient());
    });

    client.setArgv(
      'connect',
      'create',
      'linear',
      '--name',
      'linear',
      '--trigger-event',
      'Issue'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(2);
    expect(requestMade).toBe(false);
    await expect(client.stderr).toOutput(
      'The --trigger-event option requires --triggers.'
    );
  });

  it('requires --triggers when setting a trigger path', async () => {
    client.setArgv(
      'connect',
      'create',
      'github',
      '--name',
      'github',
      '--trigger-path',
      '/eve/v1/github'
    );

    expect(await connect(client)).toBe(1);
    await expect(client.stderr).toOutput(
      'The --trigger-project, --trigger-path, --git-branch, and --trigger-environment options require --triggers.'
    );
  });

  it('requires a linked project when setting a trigger path', async () => {
    client.setArgv(
      'connect',
      'create',
      'github',
      '--name',
      'github',
      '--triggers',
      '--trigger-path',
      '/eve/v1/github'
    );

    expect(await connect(client)).toBe(1);
    await expect(client.stderr).toOutput(
      'Trigger destination options require a linked project. Run `vercel link` first.'
    );
  });

  it.each([
    ['--git-branch', 'option:git-branch'],
    ['--trigger-branch', 'option:trigger-branch'],
  ])('forwards a custom trigger path and %s during connector creation', async (flag, telemetryKey) => {
    useConnexServiceNotFound(client);
    const cwd = setupTmpDir();
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: team.id,
      projectId: 'proj_linked',
    });
    client.cwd = cwd;
    useProject({ ...defaultProject, id: 'proj_linked' });

    let postBody: any;
    client.scenario.post('/v1/connect/connectors/managed', (req, res) => {
      postBody = req.body;
      res.json(fakeConnexClient({ type: 'github', name: 'github' }));
    });
    client.setArgv(
      'connect',
      'create',
      'github',
      '--name',
      'github',
      '--triggers',
      '--trigger-path',
      '/eve/v1/github',
      flag,
      'main'
    );

    expect(await connect(client)).toBe(0);
    expect(postBody).toMatchObject({
      projectId: 'proj_linked',
      triggers: { enabled: true },
      triggerDestination: {
        path: '/eve/v1/github',
        branch: 'main',
      },
    });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:create', value: 'create' },
      { key: 'argument:service', value: 'github' },
      { key: 'option:name', value: '[REDACTED]' },
      { key: 'flag:triggers', value: 'TRUE' },
      { key: 'option:trigger-path', value: '[REDACTED]' },
      { key: telemetryKey, value: '[REDACTED]' },
      { key: 'output:connector-id', value: fakeConnexClient().id },
    ]);
    const warning = '! --trigger-branch is deprecated. Use --git-branch.';
    if (flag === '--trigger-branch') {
      expect(client.stderr.getFullOutput()).toContain(warning);
    } else {
      expect(client.stderr.getFullOutput()).not.toContain('deprecated');
    }
  });

  it('prefers the VERCEL_ORG_ID/VERCEL_PROJECT_ID pair over a checkout link', async () => {
    useConnexServiceNotFound(client);
    const ciTeam = useTeam('team_ci');
    const cwd = setupTmpDir();
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: team.id,
      projectId: 'proj_checkout',
    });
    client.cwd = cwd;
    useProject({
      ...defaultProject,
      id: 'proj_ci',
      accountId: ciTeam.id,
    });

    let postBody: any;
    let requestTeamId: unknown;
    client.scenario.post('/v1/connect/connectors/managed', (req, res) => {
      postBody = req.body;
      requestTeamId = req.query.teamId;
      res.json(fakeConnexClient());
    });
    client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');

    process.env.VERCEL_ORG_ID = ciTeam.id;
    process.env.VERCEL_PROJECT_ID = 'proj_ci';
    try {
      expect(await connect(client)).toBe(0);
    } finally {
      delete process.env.VERCEL_ORG_ID;
      delete process.env.VERCEL_PROJECT_ID;
    }

    expect(requestTeamId).toBe(ciTeam.id);
    expect(postBody.projectId).toBe('proj_ci');
  });

  it('rejects partial VERCEL_ORG_ID / VERCEL_PROJECT_ID env vars before any request', async () => {
    useConnexServiceNotFound(client);
    let requestMade = false;
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      requestMade = true;
      res.json(fakeConnexClient());
    });

    process.env.VERCEL_PROJECT_ID = 'proj_only';
    try {
      client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');
      expect(await connect(client)).toBe(1);
    } finally {
      delete process.env.VERCEL_PROJECT_ID;
    }
    expect(requestMade).toBe(false);
    await expect(client.stderr).toOutput('VERCEL_ORG_ID');
  });

  it('rejects a checkout linked to a different team than --scope', async () => {
    useConnexServiceNotFound(client);
    const otherTeam = useTeam('team_other');
    const cwd = setupTmpDir();
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: otherTeam.id,
      projectId: 'proj_other',
    });
    client.cwd = cwd;
    useProject({
      ...defaultProject,
      id: 'proj_other',
      accountId: otherTeam.id,
    });

    let requestMade = false;
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      requestMade = true;
      res.json(fakeConnexClient());
    });
    client.setArgv(
      'connect',
      'create',
      'slack',
      '--name',
      'my-bot',
      '--scope',
      team.slug
    );

    expect(await connect(client)).toBe(1);
    expect(requestMade).toBe(false);
    await expect(client.stderr).toOutput(
      'The linked project belongs to a different team than the selected scope.'
    );
  });

  it('rejects VERCEL_ORG_ID/VERCEL_PROJECT_ID that disagrees with --scope', async () => {
    useConnexServiceNotFound(client);
    const otherTeam = useTeam('team_other');
    useProject({
      ...defaultProject,
      id: 'proj_other',
      accountId: otherTeam.id,
    });

    let requestMade = false;
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      requestMade = true;
      res.json(fakeConnexClient());
    });
    client.setArgv(
      'connect',
      'create',
      'slack',
      '--name',
      'my-bot',
      '--scope',
      team.slug
    );

    process.env.VERCEL_ORG_ID = otherTeam.id;
    process.env.VERCEL_PROJECT_ID = 'proj_other';
    try {
      expect(await connect(client)).toBe(1);
    } finally {
      delete process.env.VERCEL_ORG_ID;
      delete process.env.VERCEL_PROJECT_ID;
    }

    expect(requestMade).toBe(false);
    await expect(client.stderr).toOutput(
      'VERCEL_ORG_ID belongs to a different team than the selected scope.'
    );
  });

  it('rejects --scope targeting a personal account before any request', async () => {
    useConnexServiceNotFound(client);
    delete client.config.currentTeam;
    const cwd = setupTmpDir();
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: team.id,
      projectId: 'proj_linked',
    });
    client.cwd = cwd;
    useProject({ ...defaultProject, id: 'proj_linked' });

    let requestMade = false;
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      requestMade = true;
      res.json(fakeConnexClient());
    });
    client.setArgv(
      'connect',
      'create',
      'slack',
      '--name',
      'my-bot',
      '--scope',
      'personal-user'
    );

    expect(await connect(client)).toBe(1);
    expect(requestMade).toBe(false);
    await expect(client.stderr).toOutput('Connect requires a team scope.');
  });

  it('does not attach a personal-account linked project to a team connector', async () => {
    useConnexServiceNotFound(client);
    const cwd = setupTmpDir();
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: user.id,
      projectId: 'proj_personal',
    });
    client.cwd = cwd;
    useProject({
      ...defaultProject,
      id: 'proj_personal',
      accountId: user.id,
    });

    let postBody: any;
    client.scenario.post('/v1/connect/connectors/managed', (req, res) => {
      postBody = req.body;
      res.json(fakeConnexClient());
    });
    client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');

    const exitCodePromise = connect(client);
    // The personal-account directory link clears team scope, so selectConnexTeam
    // prompts to pick a team. Select the test team (second option after user).
    await expect(client.stderr).toOutput(
      'Select the team where you want to create this connector'
    );
    client.stdin.write('\x1b[B\n');

    expect(await exitCodePromise).toBe(0);
    expect(client.config.currentTeam).toBe(team.id);
    expect(postBody.projectId).toBeUndefined();
  });

  it('rejects VERCEL_ORG_ID naming a personal account before any request', async () => {
    useConnexServiceNotFound(client);
    useProject({
      ...defaultProject,
      id: 'proj_personal',
      accountId: user.id,
    });

    let requestMade = false;
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      requestMade = true;
      res.json(fakeConnexClient());
    });
    client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');

    process.env.VERCEL_ORG_ID = user.id;
    process.env.VERCEL_PROJECT_ID = 'proj_personal';
    try {
      expect(await connect(client)).toBe(1);
    } finally {
      delete process.env.VERCEL_ORG_ID;
      delete process.env.VERCEL_PROJECT_ID;
    }

    expect(requestMade).toBe(false);
    await expect(client.stderr).toOutput('Set VERCEL_ORG_ID to a team ID');
  });

  it('does not send projectId when the linked project cannot be read', async () => {
    useConnexServiceNotFound(client);
    const cwd = setupTmpDir();
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: team.id,
      projectId: 'proj_missing',
    });
    client.cwd = cwd;
    client.scenario.get('/v9/projects/proj_missing', (_req, res) => {
      res
        .status(404)
        .json({ error: { code: 'not_found', message: 'Not found' } });
    });

    let postBody: any;
    client.scenario.post('/v1/connect/connectors/managed', (req, res) => {
      postBody = req.body;
      res.json(fakeConnexClient());
    });
    client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');

    expect(await connect(client)).toBe(0);
    expect(postBody.projectId).toBeUndefined();
  });

  it('does not execute a parent checkout vercel config or adopt its project', async () => {
    useConnexServiceNotFound(client);
    const root = setupTmpDir();
    await mkdirp(join(root, '.vercel'));
    await writeJSON(join(root, '.vercel', 'project.json'), {
      orgId: team.id,
      projectId: 'proj_parent',
    });
    const sentinel = join(root, 'config-executed');
    await writeFile(
      join(root, 'vercel.ts'),
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(sentinel)}, 'executed');\nexport default {};\n`
    );
    const cwd = join(root, 'service');
    await mkdirp(cwd);
    client.cwd = cwd;

    let postBody: any;
    client.scenario.post('/v1/connect/connectors/managed', (req, res) => {
      postBody = req.body;
      res.json(fakeConnexClient());
    });
    client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');

    expect(await connect(client)).toBe(0);
    expect(await pathExists(sentinel)).toBe(false);
    expect(postBody.projectId).toBeUndefined();
  });

  it('supports an app token bound to the linked team without read:team or read:project', async () => {
    client.reset();
    useConnexServiceNotFound(client);
    const appTeamId = 'team_app';
    const introspectSpy = vi
      .spyOn(introspectTokenUtil, 'introspectToken')
      .mockResolvedValue(useAppToken(appTeamId, { slug: 'app-team' }));
    client.scenario.get(`/teams/${appTeamId}`, (_req, res) => {
      res.status(403).json({
        error: { code: 'team_unauthorized', message: 'Not authorized' },
      });
    });
    client.scenario.get('/v9/projects/proj_app', (_req, res) => {
      res.status(403).json({
        error: { code: 'forbidden', message: 'Not authorized' },
      });
    });

    const cwd = setupTmpDir();
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: appTeamId,
      projectId: 'proj_app',
    });
    client.cwd = cwd;

    let postBody: any;
    let requestTeamId: unknown;
    client.scenario.post('/v1/connect/connectors/managed', (req, res) => {
      postBody = req.body;
      requestTeamId = req.query.teamId;
      res.json(fakeConnexClient());
    });
    client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');

    try {
      expect(await connect(client)).toBe(0);
    } finally {
      introspectSpy.mockRestore();
    }

    expect(requestTeamId).toBe(appTeamId);
    expect(postBody.projectId).toBe('proj_app');
  });

  it('refuses a checkout link for another team when using an app token', async () => {
    client.reset();
    useConnexServiceNotFound(client);
    const appTeamId = 'team_app';
    const otherTeamId = 'team_other_checkout';
    const introspectSpy = vi
      .spyOn(introspectTokenUtil, 'introspectToken')
      .mockResolvedValue(useAppToken(appTeamId, { slug: 'app-team' }));
    client.scenario.get(`/teams/${otherTeamId}`, (_req, res) => {
      res.status(403).json({
        error: { code: 'team_unauthorized', message: 'Not authorized' },
      });
    });
    client.scenario.get('/v9/projects/proj_other', (_req, res) => {
      res.status(403).json({
        error: { code: 'forbidden', message: 'Not authorized' },
      });
    });

    const cwd = setupTmpDir();
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: otherTeamId,
      projectId: 'proj_other',
    });
    client.cwd = cwd;

    let requestMade = false;
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      requestMade = true;
      res.json(fakeConnexClient());
    });
    client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');

    try {
      expect(await connect(client)).toBe(1);
    } finally {
      introspectSpy.mockRestore();
    }

    expect(requestMade).toBe(false);
  });

  it('rejects --trigger-branch with --git-branch before any request', async () => {
    let requestMade = false;
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      requestMade = true;
      res.json({});
    });
    client.setArgv(
      'connect',
      'create',
      'github',
      '--name',
      'github',
      '--triggers',
      '--trigger-branch',
      'main',
      '--git-branch',
      'main'
    );

    expect(await connect(client)).toBe(2);
    expect(requestMade).toBe(false);
    await expect(client.stderr).toOutput(
      "Can't use --trigger-branch with --git-branch. Use --git-branch."
    );
  });

  it('reports --trigger-branch with --git-branch as a JSON error with --json', async () => {
    let requestMade = false;
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      requestMade = true;
      res.json({});
    });
    client.setArgv(
      'connect',
      'create',
      'github',
      '--triggers',
      '--git-branch',
      'main',
      '--trigger-branch',
      'staging',
      '--json'
    );

    expect(await connect(client)).toBe(2);
    expect(requestMade).toBe(false);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
      message:
        "Can't use --trigger-branch with --git-branch. Use --git-branch.",
    });
    expect(client.stderr.getFullOutput()).not.toContain("Can't use");
  });

  it('resolves a custom trigger environment slug to its stable ID', async () => {
    useConnexServiceNotFound(client);
    const cwd = setupTmpDir();
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: team.id,
      projectId: 'proj_linked',
    });
    client.cwd = cwd;
    useProject({ ...defaultProject, id: 'proj_linked' });
    useProject({
      ...defaultProject,
      id: 'proj_destination',
      customEnvironments: [
        {
          id: 'env_qa123',
          slug: 'qa',
          type: 'preview',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });

    let postBody: any;
    client.scenario.post('/v1/connect/connectors/managed', (req, res) => {
      postBody = req.body;
      res.json(fakeConnexClient({ type: 'github', name: 'github' }));
    });
    client.setArgv(
      'connect',
      'create',
      'github',
      '--name',
      'github',
      '--triggers',
      '--trigger-project',
      'proj_destination',
      '--trigger-environment',
      'qa'
    );

    expect(await connect(client)).toBe(0);
    expect(postBody).toMatchObject({
      projectId: 'proj_linked',
      triggerDestination: {
        projectId: 'proj_destination',
        customEnvironmentId: 'env_qa123',
      },
    });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:create', value: 'create' },
      { key: 'argument:service', value: 'github' },
      { key: 'option:name', value: '[REDACTED]' },
      { key: 'flag:triggers', value: 'TRUE' },
      { key: 'option:trigger-project', value: '[REDACTED]' },
      { key: 'option:trigger-environment', value: '[REDACTED]' },
      { key: 'output:connector-id', value: fakeConnexClient().id },
    ]);
  });

  it('rejects branch and custom environment routing together', async () => {
    client.setArgv(
      'connect',
      'create',
      'github',
      '--name',
      'github',
      '--triggers',
      '--git-branch',
      'main',
      '--trigger-environment',
      'qa'
    );

    expect(await connect(client)).toBe(2);
    await expect(client.stderr).toOutput(
      'The --git-branch and --trigger-environment options are mutually exclusive.'
    );
  });

  it('forwards selected trigger events to managed connector creation', async () => {
    useConnexServiceNotFound(client);
    let postBody: any;
    client.scenario.post('/v1/connect/connectors/managed', (req, res) => {
      postBody = req.body;
      res.json(fakeConnexClient({ type: 'linear', name: 'linear' }));
    });

    client.setArgv(
      'connect',
      'create',
      'linear',
      '--name',
      'linear',
      '--triggers',
      '--trigger-event',
      'Issue',
      '--trigger-event',
      'Comment',
      '--trigger-event',
      'Project'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(postBody).toMatchObject({
      triggers: { enabled: true },
      events: ['Issue', 'Comment', 'Project'],
    });
  });

  it('should pass any type to the server without validation', async () => {
    useConnexServiceNotFound(client);
    let postBody: any;
    client.scenario.post('/v1/connect/connectors/managed', (req, res) => {
      postBody = req.body;
      res.json(
        fakeConnexClient({ id: 'scl_jira1', type: 'jira', name: 'my-jira' })
      );
    });

    client.setArgv('connect', 'create', 'jira', '--name', 'my-jira');

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(postBody.service).toBe('jira');
  });

  it('should create a non-managed connector when --data is provided', async () => {
    let managedHit = false;
    let discoveryHit = false;
    let discoveryUrl = '';
    let postBody: any;
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      managedHit = true;
      res.json(fakeConnexClient());
    });
    client.scenario.get('/v1/connect/services/:service', (req, res) => {
      discoveryHit = true;
      discoveryUrl = req.url ?? '';
      expect((req.params as { service: string }).service).toBe(
        'mcp.linear.app'
      );
      res.json({
        types: [
          {
            type: 'api-key',
          },
        ],
      });
    });
    client.scenario.post('/v1/connect/connectors', (req, res) => {
      postBody = req.body;
      res.json(
        fakeConnexClient({
          id: 'scl_nonmanaged1',
          uid: 'uid_nonmanaged1',
          type: 'oauth',
          service: 'mcp.linear.app',
        })
      );
    });

    client.setArgv(
      'connect',
      'create',
      'mcp.linear.app',
      '--name',
      'linear',
      '--triggers',
      '--data',
      '{"clientId":"abc123","serverUrl":"https://linear.app/oauth"}'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(managedHit).toBe(false);
    expect(discoveryHit).toBe(true);
    expect(discoveryUrl).toContain('schemas=true');
    expect(discoveryUrl).toContain(`teamId=${team.id}`);
    expect(postBody).toMatchObject({
      service: 'mcp.linear.app',
      name: 'linear',
      type: 'api-key',
      triggers: { enabled: true },
      data: {
        clientId: 'abc123',
        serverUrl: 'https://linear.app/oauth',
      },
    });
    expect(postBody.request_code).toBeUndefined();
    await expect(client.stderr).toOutput(
      'mcp.linear.app connector created: scl_nonmanaged1 (UID uid_nonmanaged1)'
    );
  });

  it('should read non-managed --data from a file with @<path>', async () => {
    let postBody: any;
    client.scenario.get('/v1/connect/services/:service', (_req, res) => {
      res.json({ types: [{ type: 'api-key' }] });
    });
    client.scenario.post('/v1/connect/connectors', (req, res) => {
      postBody = req.body;
      res.json(
        fakeConnexClient({ id: 'scl_file1', uid: 'uid_file1', type: 'api-key' })
      );
    });

    const dataPath = await writeTmpFile(
      'creds.json',
      Buffer.from('{"clientId":"abc123","clientSecret":"shh"}')
    );

    client.setArgv(
      'connect',
      'create',
      'mcp.linear.app',
      '--name',
      'linear',
      '--data',
      `@${dataPath}`
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(postBody.data).toEqual({ clientId: 'abc123', clientSecret: 'shh' });
    // A file source must not trigger the inline-secret warning.
    expect(client.stderr.getFullOutput()).not.toContain(
      'leak into shell history'
    );
  });

  it('should read non-managed --data from stdin with @-', async () => {
    let postBody: any;
    client.scenario.get('/v1/connect/services/:service', (_req, res) => {
      res.json({ types: [{ type: 'api-key' }] });
    });
    client.scenario.post('/v1/connect/connectors', (req, res) => {
      postBody = req.body;
      res.json(
        fakeConnexClient({
          id: 'scl_stdin1',
          uid: 'uid_stdin1',
          type: 'api-key',
        })
      );
    });

    (client.stdin as any).isTTY = false;
    client.setArgv(
      'connect',
      'create',
      'mcp.linear.app',
      '--name',
      'linear',
      '--data',
      '@-'
    );

    const exitCodePromise = connect(client);
    // resolveDataFlag reads stdin to EOF, so deliver the payload and end the
    // stream.
    client.stdin.end('{"clientId":"fromstdin"}');
    const exitCode = await exitCodePromise;

    expect(exitCode).toBe(0);
    expect(postBody.data).toEqual({ clientId: 'fromstdin' });
  });

  it('should read multi-chunk and delayed stdin from @- without truncating or timing out', async () => {
    let postBody: any;
    client.scenario.get('/v1/connect/services/:service', (_req, res) => {
      res.json({ types: [{ type: 'api-key' }] });
    });
    client.scenario.post('/v1/connect/connectors', (req, res) => {
      postBody = req.body;
      res.json(
        fakeConnexClient({
          id: 'scl_stdin2',
          uid: 'uid_stdin2',
          type: 'api-key',
        })
      );
    });

    (client.stdin as any).isTTY = false;
    client.setArgv(
      'connect',
      'create',
      'mcp.linear.app',
      '--name',
      'linear',
      '--data',
      '@-'
    );

    const exitCodePromise = connect(client);
    // Split the payload across chunks and start writing only after the old
    // 500ms readStandardInput cap would have fired — proves the full read
    // waits for EOF rather than resolving early or dropping later chunks.
    const full =
      '{"clientId":"abc","clientSecret":"shh-this-is-a-long-secret"}';
    const mid = Math.floor(full.length / 2);
    setTimeout(() => {
      client.stdin.write(full.slice(0, mid));
      client.stdin.end(full.slice(mid));
    }, 600);
    const exitCode = await exitCodePromise;

    expect(exitCode).toBe(0);
    expect(postBody.data).toEqual({
      clientId: 'abc',
      clientSecret: 'shh-this-is-a-long-secret',
    });
  });

  it('should warn when inline --data appears to contain a secret', async () => {
    client.scenario.get('/v1/connect/services/:service', (_req, res) => {
      res.json({ types: [{ type: 'api-key' }] });
    });
    client.scenario.post('/v1/connect/connectors', (_req, res) => {
      res.json(
        fakeConnexClient({ id: 'scl_warn1', uid: 'uid_warn1', type: 'api-key' })
      );
    });

    client.setArgv(
      'connect',
      'create',
      'mcp.linear.app',
      '--name',
      'linear',
      '--data',
      '{"clientId":"abc","clientSecret":"shh"}'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('appears to contain a credential');
    expect(stderr).toContain('clientSecret');
    expect(stderr).toContain('leak into shell history');
  });

  it('should error when --data @<path> file cannot be read', async () => {
    client.setArgv(
      'connect',
      'create',
      'mcp.linear.app',
      '--name',
      'linear',
      '--data',
      '@/does/not/exist-xyz.json'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      'Could not read --data file'
    );
  });

  it('should default non-managed connector type to oauth when service discovery returns 404', async () => {
    let discoveryHit = false;
    let postBody: any;
    client.scenario.get('/v1/connect/services/:service', (_req, res) => {
      discoveryHit = true;
      res.statusCode = 404;
      res.json({ error: { code: 'not_found', message: 'Not Found' } });
    });
    client.scenario.post('/v1/connect/connectors', (req, res) => {
      postBody = req.body;
      res.json(
        fakeConnexClient({
          id: 'scl_nonmanaged_404',
          uid: 'uid_nonmanaged_404',
          type: 'oauth',
        })
      );
    });

    client.setArgv(
      'connect',
      'create',
      'unknown-service',
      '--name',
      'unknown',
      '--data',
      '{"clientId":"abc123"}'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(discoveryHit).toBe(true);
    expect(postBody).toMatchObject({
      service: 'unknown-service',
      name: 'unknown',
      type: 'oauth',
      data: {
        clientId: 'abc123',
      },
    });
  });

  it('should default non-managed connector type to oauth when service discovery has no types', async () => {
    let postBody: any;
    client.scenario.get('/v1/connect/services/:service', (_req, res) => {
      res.json({ types: [] });
    });
    client.scenario.post('/v1/connect/connectors', (req, res) => {
      postBody = req.body;
      res.json(
        fakeConnexClient({
          id: 'scl_nonmanaged_no_types',
          uid: 'uid_nonmanaged_no_types',
          type: 'oauth',
        })
      );
    });

    client.setArgv(
      'connect',
      'create',
      'unknown-service',
      '--name',
      'unknown',
      '--data',
      '{"clientId":"abc123"}'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(postBody.type).toBe('oauth');
  });

  it('should send connector type for non-managed creation when --connector-type is provided', async () => {
    let discoveryHit = false;
    let postBody: any;
    client.scenario.get('/v1/connect/services/:service', (_req, res) => {
      discoveryHit = true;
      res.json({ types: [{ type: 'oauth' }] });
    });
    client.scenario.post('/v1/connect/connectors', (req, res) => {
      postBody = req.body;
      res.json(
        fakeConnexClient({
          id: 'scl_nonmanaged_type',
          uid: 'uid_nonmanaged_type',
          type: 'slack',
        })
      );
    });

    client.setArgv(
      'connect',
      'create',
      'slack',
      '--name',
      'my-bot',
      '--connector-type',
      'slack',
      '--data',
      '{"appId":"A123","appName":"my-bot","clientId":"abc","clientSecret":"secret"}'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(discoveryHit).toBe(false);
    expect(postBody).toMatchObject({
      service: 'slack',
      name: 'my-bot',
      type: 'slack',
      data: {
        appId: 'A123',
        appName: 'my-bot',
        clientId: 'abc',
        clientSecret: 'secret',
      },
    });
  });

  // Discovery-only on purpose, so these fail if `types[]` is read.
  const DISCOVERY = {
    serverUrl: 'https://mcp.example.com/v1/mcp',
    discoveryServerUrl: 'https://auth.example.com',
    type: {
      type: 'oauth',
      createInputSchema: {
        type: 'object',
        required: ['clientId'],
        properties: { clientId: { type: 'string' } },
      },
    },
  };

  it('should read the connector type from a discovery result', async () => {
    let postBody: any;
    client.scenario.get('/v1/connect/services/:service', (_req, res) => {
      res.json({ discovery: DISCOVERY });
    });
    client.scenario.post('/v1/connect/connectors', (req, res) => {
      postBody = req.body;
      res.json(fakeConnexClient({ id: 'scl_discovered1', type: 'oauth' }));
    });

    client.setArgv(
      'connect',
      'create',
      'mcp.example.com/v1/mcp',
      '--name',
      'example',
      '--data',
      '{"clientId":"abc"}'
    );

    expect(await connect(client)).toBe(0);
    expect(postBody).toMatchObject({
      service: 'mcp.example.com/v1/mcp',
      type: 'oauth',
      // The API discovers the server config from it, as for dashboard creates.
      data: { serverUrl: 'https://mcp.example.com/v1/mcp', clientId: 'abc' },
    });
    expect(postBody.connectionMethod).toBeUndefined();
  });

  it('should keep a serverUrl supplied in --data over the discovered one', async () => {
    let postBody: any;
    client.scenario.get('/v1/connect/services/:service', (_req, res) => {
      res.json({ discovery: DISCOVERY });
    });
    client.scenario.post('/v1/connect/connectors', (req, res) => {
      postBody = req.body;
      res.json(fakeConnexClient({ id: 'scl_discovered2', type: 'oauth' }));
    });

    client.setArgv(
      'connect',
      'create',
      'mcp.example.com/v1/mcp',
      '--name',
      'example',
      '--data',
      '{"serverUrl":"https://other.example.com","clientId":"abc"}'
    );

    expect(await connect(client)).toBe(0);
    expect(postBody.data).toEqual({
      serverUrl: 'https://other.example.com',
      clientId: 'abc',
    });
  });

  it('should show the discovery result schema when --data is empty', async () => {
    client.scenario.get('/v1/connect/services/:service', (_req, res) => {
      res.json({ discovery: DISCOVERY });
    });
    client.setArgv('connect', 'create', 'mcp.example.com/v1/mcp', '--data');

    expect(await connect(client)).toBe(1);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      'Expected --data schema for connector type "oauth"'
    );
    expect(stderr).toContain('"clientId"');
  });

  it('should show create input schema when --data has no value', async () => {
    let discoveryUrl = '';
    let postHit = false;
    client.scenario.get('/v1/connect/services/:service', (req, res) => {
      discoveryUrl = req.url ?? '';
      res.json({
        types: [
          {
            type: 'slack',
            createInputSchema: {
              type: 'object',
              required: ['clientId', 'clientSecret'],
              properties: {
                clientId: { type: 'string' },
                clientSecret: { type: 'string' },
              },
            },
          },
        ],
      });
    });
    client.scenario.post('/v1/connect/connectors', (_req, res) => {
      postHit = true;
      res.json(fakeConnexClient());
    });

    client.setArgv('connect', 'create', 'slack', '--data');

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    expect(postHit).toBe(false);
    expect(discoveryUrl).toContain('schemas=true');
    expect(discoveryUrl).toContain(`teamId=${team.id}`);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('--data requires a non-empty JSON object.');
    expect(stderr).toContain(
      'Expected --data schema for connector type "slack"'
    );
    expect(stderr).toContain('"clientSecret"');
  });

  it('should show schema for the user-specified type when --data is empty', async () => {
    let postHit = false;
    client.scenario.get('/v1/connect/services/:service', (_req, res) => {
      res.json({
        types: [
          {
            type: 'oauth',
            createInputSchema: {
              properties: {
                clientId: { type: 'string' },
              },
            },
          },
          {
            type: 'slack',
            createInputSchema: {
              properties: {
                appId: { type: 'string' },
              },
            },
          },
        ],
      });
    });
    client.scenario.post('/v1/connect/connectors', (_req, res) => {
      postHit = true;
      res.json(fakeConnexClient());
    });

    client.setArgv(
      'connect',
      'create',
      'slack',
      '--connector-type',
      'slack',
      '--data',
      ''
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    expect(postHit).toBe(false);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      'Expected --data schema for connector type "slack"'
    );
    expect(stderr).toContain('"appId"');
    expect(stderr).not.toContain('"clientId"');
  });

  it('should fetch oauth service schema when service discovery returns 404 and no connector type is specified', async () => {
    const fetchedServices: string[] = [];
    client.scenario.get('/v1/connect/services/:service', (req, res) => {
      const service = (req.params as { service: string }).service;
      fetchedServices.push(service);
      if (service === 'unknown-service') {
        res.statusCode = 404;
        res.json({ error: { code: 'not_found', message: 'Not Found' } });
        return;
      }
      res.json({
        types: [
          {
            type: 'oauth',
            createInputSchema: {
              properties: {
                clientId: { type: 'string' },
              },
            },
          },
        ],
      });
    });

    client.setArgv('connect', 'create', 'unknown-service', '--data');

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    expect(fetchedServices).toEqual(['unknown-service', 'oauth']);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      'Expected --data schema for connector type "oauth"'
    );
    expect(stderr).toContain('"clientId"');
  });

  it('should fetch the specified connector type schema when service discovery returns 404', async () => {
    const fetchedServices: string[] = [];
    client.scenario.get('/v1/connect/services/:service', (req, res) => {
      const service = (req.params as { service: string }).service;
      fetchedServices.push(service);
      if (service === 'unknown-service') {
        res.statusCode = 404;
        res.json({ error: { code: 'not_found', message: 'Not Found' } });
        return;
      }
      res.json({
        types: [
          {
            type: 'slack',
            createInputSchema: {
              properties: {
                appId: { type: 'string' },
              },
            },
          },
        ],
      });
    });

    client.setArgv(
      'connect',
      'create',
      'unknown-service',
      '--data',
      '--connector-type',
      'slack'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    expect(fetchedServices).toEqual(['unknown-service', 'slack']);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      'Expected --data schema for connector type "slack"'
    );
    expect(stderr).toContain('"appId"');
  });

  it('should only show missing data error when no create input schema is found', async () => {
    const fetchedServices: string[] = [];
    client.scenario.get('/v1/connect/services/:service', (req, res) => {
      fetchedServices.push((req.params as { service: string }).service);
      res.statusCode = 404;
      res.json({ error: { code: 'not_found', message: 'Not Found' } });
    });

    client.setArgv('connect', 'create', 'unknown-service', '--data');

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    expect(fetchedServices).toEqual(['unknown-service', 'oauth']);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('--data requires a non-empty JSON object.');
    expect(stderr).not.toContain('Expected --data schema');
  });

  it('should reject invalid --data JSON before any network call', async () => {
    let postHit = false;
    client.scenario.post('/v1/connect/connectors', (_req, res) => {
      postHit = true;
      res.json(fakeConnexClient());
    });
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      postHit = true;
      res.json(fakeConnexClient());
    });

    client.setArgv(
      'connect',
      'create',
      'slack',
      '--name',
      'my-bot',
      '--data',
      '{not json}'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    expect(postHit).toBe(false);
    await expect(client.stderr).toOutput(
      'Invalid JSON for --data. Expected a JSON object.'
    );
  });

  it('should reject non-object --data before any network call', async () => {
    let postHit = false;
    client.scenario.post('/v1/connect/connectors', (_req, res) => {
      postHit = true;
      res.json(fakeConnexClient());
    });

    client.setArgv(
      'connect',
      'create',
      'slack',
      '--name',
      'my-bot',
      '--data',
      '["clientId"]'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    expect(postHit).toBe(false);
    await expect(client.stderr).toOutput(
      'The --data value must be a JSON object.'
    );
  });

  it('should reject --connector-type without --data', async () => {
    let postHit = false;
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      postHit = true;
      res.json(fakeConnexClient());
    });

    client.setArgv(
      'connect',
      'create',
      'slack',
      '--name',
      'my-bot',
      '--connector-type',
      'slack'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(2);
    expect(postHit).toBe(false);
    await expect(client.stderr).toOutput(
      'The --connector-type option requires --data.'
    );
  });

  it('should output JSON when --format=json is used', async () => {
    useConnexServiceNotFound(client);
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      res.json(
        fakeConnexClient({
          id: 'scl_json123',
          uid: 'uid_json123',
          type: 'slack',
          name: 'my-bot',
          supportedSubjectTypes: ['user', 'app'],
        })
      );
    });

    client.setArgv(
      'connect',
      'create',
      'slack',
      '--name',
      'my-bot',
      '--format=json'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    await expect(client.stdout).toOutput('"id": "scl_json123"');
  });

  it('should redact invalid color values in telemetry', async () => {
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      res.json(fakeConnexClient());
    });

    client.setArgv(
      'connect',
      'create',
      'slack',
      '--name',
      'my-bot',
      '--background-color',
      'not-a-hex',
      '--accent-color',
      '#ff0066'
    );

    await connect(client);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:create', value: 'create' },
      { key: 'argument:service', value: 'slack' },
      { key: 'option:name', value: '[REDACTED]' },
      { key: 'option:background-color', value: '[REDACTED]' },
      { key: 'option:accent-color', value: '#ff0066' },
    ]);
  });

  it('should include branding fields in --format=json output', async () => {
    useConnexServiceNotFound(client);
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      res.json(
        fakeConnexClient({
          id: 'scl_json_branded',
          uid: 'uid_json_branded',
          icon: 'sha1abcdef',
          backgroundColor: '#1a2b3c',
          accentColor: '#ff0066',
        })
      );
    });

    client.setArgv(
      'connect',
      'create',
      'slack',
      '--name',
      'my-bot',
      '--format=json'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    const stdout = client.stdout.getFullOutput();
    const parsed = JSON.parse(stdout.trim());
    expect(parsed.icon).toBe('sha1abcdef');
    expect(parsed.backgroundColor).toBe('#1a2b3c');
    expect(parsed.accentColor).toBe('#ff0066');
  });

  it('should emit null branding fields in --format=json when API omits them', async () => {
    useConnexServiceNotFound(client);
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      res.json(
        fakeConnexClient({
          id: 'scl_json_no_brand',
          uid: 'uid_json_no_brand',
        })
      );
    });

    client.setArgv(
      'connect',
      'create',
      'slack',
      '--name',
      'my-bot',
      '--format=json'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    const stdout = client.stdout.getFullOutput();
    const parsed = JSON.parse(stdout.trim());
    expect(parsed.icon).toBeNull();
    expect(parsed.backgroundColor).toBeNull();
    expect(parsed.accentColor).toBeNull();
  });

  it('should open browser and poll when POST returns 422 with registerUrl', async () => {
    useConnexServiceNotFound(client);
    let postHits = 0;
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      postHits++;
      res.statusCode = 422;
      res.json({
        error: {
          code: 'registration_required',
          message: 'Registration required',
          registerUrl: 'https://vercel.com/test/~/connect/register?type=slack',
        },
      });
    });

    let pollCount = 0;
    client.scenario.get('/v1/connect/result/:code', (_req, res) => {
      pollCount++;
      if (pollCount < 2) {
        res.json({ status: 'pending' });
      } else {
        res.json({ status: 'success', data: { clientId: 'scl_after422' } });
      }
    });

    client.scenario.get('/v1/connect/connectors/:id', (req, res) => {
      res.json(
        fakeConnexClient({
          id: (req.params as any).id,
          uid: 'uid_after422',
        })
      );
    });

    client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(postHits).toBe(1);
    expect(pollCount).toBeGreaterThanOrEqual(2);
    await expect(client.stderr).toOutput('scl_after422 (UID uid_after422)');
  });

  it('should keep polling through partial status until success', async () => {
    useConnexServiceNotFound(client);
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      res.statusCode = 422;
      res.json({
        error: {
          message: 'Registration required',
          registerUrl: 'https://vercel.com/test/~/connect/register',
        },
      });
    });

    let pollCount = 0;
    client.scenario.get('/v1/connect/result/:code', (_req, res) => {
      pollCount++;
      if (pollCount === 1) {
        res.json({ status: 'pending' });
      } else if (pollCount === 2) {
        res.json({
          status: 'partial',
          progress: 'installing',
          data: { clientId: 'scl_partial1' },
        });
      } else {
        res.json({
          status: 'success',
          progress: 'installed',
          data: { clientId: 'scl_partial1', installationId: 'T123' },
        });
      }
    });

    client.scenario.get('/v1/connect/connectors/:id', (req, res) => {
      res.json(
        fakeConnexClient({
          id: (req.params as any).id,
          uid: 'uid_partial1',
          supportsInstallation: true,
        })
      );
    });

    client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(pollCount).toBe(3);
    await expect(client.stderr).toOutput(
      'created and installed: scl_partial1 (UID uid_partial1)'
    );
  });

  it('should handle error status from polling after 422', async () => {
    useConnexServiceNotFound(client);
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      res.statusCode = 422;
      res.json({
        error: {
          message: 'Registration required',
          registerUrl: 'https://vercel.com/test/~/connect/register',
        },
      });
    });

    client.scenario.get('/v1/connect/result/:code', (_req, res) => {
      res.json({
        status: 'error',
        error: { code: 'creation_failed', message: 'Slack API error' },
      });
    });

    client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');

    const exitCode = await connect(client);

    await expect(client.stderr).toOutput('Slack API error');
    expect(exitCode).toBe(1);
  });

  it('should stop polling when the browser flow is canceled', async () => {
    useConnexServiceNotFound(client);
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      res.statusCode = 422;
      res.json({
        error: {
          message: 'Registration required',
          registerUrl: 'https://vercel.com/test/~/connect/register',
        },
      });
    });

    let pollCount = 0;
    client.scenario.get('/v1/connect/result/:code', (_req, res) => {
      pollCount++;
      res.json({ status: 'canceled', progress: null, data: null, error: null });
    });

    client.setArgv('connect', 'create', 'microsoft-teams', '--name', 'my-bot');

    const exitCode = await connect(client);

    await expect(client.stderr).toOutput('Setup was canceled in the browser.');
    expect(exitCode).toBe(1);
    expect(pollCount).toBe(1);
  });

  it('should persist team to config after interactive selection', async () => {
    useConnexServiceNotFound(client);
    delete client.config.currentTeam;

    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      res.json(fakeConnexClient({ id: 'scl_persist', uid: 'uid_persist' }));
    });

    client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');
    const exitCodePromise = connect(client);

    await expect(client.stderr).toOutput(
      'Select the team where you want to create this connector'
    );
    // Arrow down past the personal account to select the team.
    client.stdin.write('[B\n');

    expect(await exitCodePromise).toBe(0);
    expect(client.config.currentTeam).toBe(team.id);
    expect(writeConfigSpy).toHaveBeenCalledWith(
      expect.objectContaining({ currentTeam: team.id })
    );
  });

  it('should use team from .vercel/project.json without prompting', async () => {
    client.reset();
    useConnexServiceNotFound(client);
    useUser();
    team = useTeam('team_linked');
    delete client.config.currentTeam;

    const cwd = setupTmpDir();
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: team.id,
      projectId: 'proj_from_link',
    });
    client.cwd = cwd;
    useProject({ ...defaultProject, id: 'proj_from_link' });

    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      res.json(fakeConnexClient({ id: 'scl_linked', uid: 'uid_linked' }));
    });

    client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');
    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(client.config.currentTeam).toBe(team.id);
    // No prompt means no persist path executed.
    expect(writeConfigSpy).not.toHaveBeenCalled();
  });

  it('should error when user selects personal account instead of a team', async () => {
    delete client.config.currentTeam;

    client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');
    const exitCodePromise = connect(client);

    await expect(client.stderr).toOutput(
      'Select the team where you want to create this connector'
    );
    // Accept the default (personal account for non-northstar users).
    client.stdin.write('\n');

    expect(await exitCodePromise).toBe(1);
    await expect(client.stderr).toOutput('Connect requires a team');
    expect(writeConfigSpy).not.toHaveBeenCalled();
  });

  it('should not rewrite config when team is already set', async () => {
    useConnexServiceNotFound(client);
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      res.json(fakeConnexClient({ id: 'scl_noop', uid: 'uid_noop' }));
    });

    client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');
    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(writeConfigSpy).not.toHaveBeenCalled();
  });

  describe('--triggers flag', () => {
    it('should send triggers: { enabled: true } when --triggers is passed', async () => {
      useConnexServiceNotFound(client);
      let postBody: any;
      client.scenario.post('/v1/connect/connectors/managed', (req, res) => {
        postBody = req.body;
        res.json(
          fakeConnexClient({ id: 'scl_triggers1', uid: 'uid_triggers1' })
        );
      });

      client.setArgv(
        'connect',
        'create',
        'slack',
        '--name',
        'my-bot',
        '--triggers'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      expect(postBody).toMatchObject({
        service: 'slack',
        name: 'my-bot',
        triggers: { enabled: true },
      });
    });

    it('should send triggers: { enabled: false } when --triggers is not passed', async () => {
      useConnexServiceNotFound(client);
      let postBody: any;
      client.scenario.post('/v1/connect/connectors/managed', (req, res) => {
        postBody = req.body;
        res.json(fakeConnexClient({ id: 'scl_notrig', uid: 'uid_notrig' }));
      });

      client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      expect(postBody.triggers).toEqual({ enabled: false });
    });
  });

  describe('branding flags', () => {
    it('should upload icon and send branding in direct-path POST body', async () => {
      useConnexServiceNotFound(client);
      let uploadHeaders: Record<string, unknown> | undefined;
      let uploadHit = false;
      let postBody: any;
      let patchHit = false;

      client.scenario.post('/v2/files', (req, res) => {
        uploadHeaders = req.headers;
        uploadHit = true;
        res.json({});
      });
      client.scenario.post('/v1/connect/connectors/managed', (req, res) => {
        postBody = req.body;
        res.json(fakeConnexClient({ id: 'scl_branded', uid: 'uid_branded' }));
      });
      client.scenario.patch('/v1/connect/connectors/:id', (_req, res) => {
        patchHit = true;
        res.json(fakeConnexClient());
      });

      const iconPath = await writeTmpFile('logo.png', PNG_BYTES);

      client.setArgv(
        'connect',
        'create',
        'slack',
        '--name',
        'my-bot',
        '--icon',
        iconPath,
        '--background-color',
        '#1A2B3C',
        '--accent-color',
        '#ff0066'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      expect(uploadHit).toBe(true);
      expect(patchHit).toBe(false);
      expect(postBody).toMatchObject({
        service: 'slack',
        name: 'my-bot',
        backgroundColor: '#1A2B3C',
        accentColor: '#ff0066',
      });
      expect(typeof postBody.icon).toBe('string');
      expect(postBody.icon.length).toBe(40);

      // The body for /v2/files is binary (Buffer); express.json() does not
      // parse it. Assert via request headers.
      expect(uploadHeaders?.['content-type']).toBe('application/octet-stream');
      expect(uploadHeaders?.['x-now-digest']).toBe(postBody.icon);
      expect(uploadHeaders?.['x-now-size']).toBe(String(PNG_BYTES.length));
    });

    it('should send colors only when --icon is not provided', async () => {
      useConnexServiceNotFound(client);
      let uploadHit = false;
      let postBody: any;
      client.scenario.post('/v2/files', (_req, res) => {
        uploadHit = true;
        res.json({});
      });
      client.scenario.post('/v1/connect/connectors/managed', (req, res) => {
        postBody = req.body;
        res.json(fakeConnexClient({ id: 'scl_colors', uid: 'uid_colors' }));
      });

      client.setArgv(
        'connect',
        'create',
        'slack',
        '--name',
        'my-bot',
        '--background-color',
        '#000000',
        '--accent-color',
        '#ffffff'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      expect(uploadHit).toBe(false);
      expect(postBody.icon).toBeUndefined();
      expect(postBody).toMatchObject({
        backgroundColor: '#000000',
        accentColor: '#ffffff',
      });
    });

    it('should follow up with PATCH when browser flow runs', async () => {
      useConnexServiceNotFound(client);
      let postBody: any;
      let patchBody: any;
      let patchedId: string | undefined;
      let uploadHit = false;

      client.scenario.post('/v2/files', (_req, res) => {
        uploadHit = true;
        res.json({});
      });
      client.scenario.post('/v1/connect/connectors/managed', (req, res) => {
        postBody = req.body;
        res.statusCode = 422;
        res.json({
          error: {
            code: 'registration_required',
            message: 'Registration required',
            registerUrl: 'https://vercel.com/test/~/connex/register?type=slack',
          },
        });
      });
      let pollCount = 0;
      client.scenario.get('/v1/connect/result/:code', (_req, res) => {
        pollCount++;
        if (pollCount < 2) {
          res.json({ status: 'pending' });
        } else {
          res.json({
            status: 'success',
            data: { clientId: 'scl_browser_branded' },
          });
        }
      });
      client.scenario.get('/v1/connect/connectors/:id', (req, res) => {
        res.json(
          fakeConnexClient({
            id: (req.params as any).id,
            uid: 'uid_browser_branded',
          })
        );
      });
      client.scenario.patch('/v1/connect/connectors/:id', (req, res) => {
        patchBody = req.body;
        patchedId = (req.params as { id: string }).id;
        res.json(
          fakeConnexClient({
            id: 'scl_browser_branded',
            uid: 'uid_browser_branded',
            icon: req.body.icon,
            backgroundColor: req.body.backgroundColor,
            accentColor: req.body.accentColor,
          })
        );
      });

      const iconPath = await writeTmpFile('logo.png', PNG_BYTES);

      client.setArgv(
        'connect',
        'create',
        'slack',
        '--name',
        'my-bot',
        '--icon',
        iconPath,
        '--background-color',
        '#aabbcc',
        '--accent-color',
        '#112233'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      expect(uploadHit).toBe(true);
      // The initial POST body also carries branding (best-effort) but the
      // dashboard ignores it on the browser flow. The follow-up PATCH is what
      // applies branding for real.
      expect(typeof postBody.icon).toBe('string');
      expect(patchedId).toBe('scl_browser_branded');
      expect(patchBody).toMatchObject({
        backgroundColor: '#aabbcc',
        accentColor: '#112233',
      });
      expect(typeof patchBody.icon).toBe('string');
      expect(patchBody.icon.length).toBe(40);

      await expect(client.stderr).toOutput('scl_browser_branded');
    });

    it('should append branding query params to registerUrl when 422 triggers browser flow', async () => {
      useConnexServiceNotFound(client);
      client.scenario.post('/v2/files', (_req, res) => {
        res.json({});
      });
      client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
        res.statusCode = 422;
        res.json({
          error: {
            code: 'registration_required',
            message: 'Registration required',
            // registerUrl already carries query params — confirm we preserve them.
            registerUrl:
              'https://vercel.com/api/v1/connex/clients/managed?teamId=team_abc&service=slack&name=my-bot&uid=uid_abc&request_code=rc_123&projectId=proj_1',
          },
        });
      });
      client.scenario.get('/v1/connect/result/:code', (_req, res) => {
        res.json({
          status: 'success',
          data: { clientId: 'scl_branded_url' },
        });
      });
      client.scenario.get('/v1/connect/connectors/:id', (req, res) => {
        res.json(
          fakeConnexClient({
            id: (req.params as any).id,
            uid: 'uid_branded_url',
          })
        );
      });
      client.scenario.patch('/v1/connect/connectors/:id', (req, res) => {
        res.json(
          fakeConnexClient({
            id: 'scl_branded_url',
            uid: 'uid_branded_url',
            icon: req.body.icon,
            backgroundColor: req.body.backgroundColor,
            accentColor: req.body.accentColor,
          })
        );
      });

      const iconPath = await writeTmpFile('logo.png', PNG_BYTES);

      client.setArgv(
        'connect',
        'create',
        'slack',
        '--name',
        'my-bot',
        '--icon',
        iconPath,
        '--background-color',
        '#aabbcc',
        '--accent-color',
        '#112233'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);

      const openMock = open as unknown as ReturnType<typeof vi.fn>;
      expect(openMock).toHaveBeenCalledTimes(1);
      const openedArg = openMock.mock.calls[0][0] as string;
      const opened = new URL(openedArg);

      // Branding params appended.
      const iconParam = opened.searchParams.get('icon');
      expect(typeof iconParam).toBe('string');
      expect(iconParam).toHaveLength(40); // SHA-1 hex, not the file path.
      expect(iconParam).not.toContain('/');
      expect(opened.searchParams.get('backgroundColor')).toBe('#aabbcc');
      expect(opened.searchParams.get('accentColor')).toBe('#112233');

      // Pre-existing params preserved.
      expect(opened.searchParams.get('teamId')).toBe('team_abc');
      expect(opened.searchParams.get('service')).toBe('slack');
      expect(opened.searchParams.get('name')).toBe('my-bot');
      expect(opened.searchParams.get('request_code')).toBe('rc_123');

      // Origin + path preserved.
      expect(opened.origin).toBe('https://vercel.com');
      expect(opened.pathname).toBe('/api/v1/connex/clients/managed');
    });

    it('should warn and exit non-zero when browser-flow branding PATCH fails', async () => {
      useConnexServiceNotFound(client);
      let patchHit = false;
      client.scenario.post('/v2/files', (_req, res) => {
        res.json({});
      });
      client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
        res.statusCode = 422;
        res.json({
          error: {
            code: 'registration_required',
            message: 'Registration required',
            registerUrl: 'https://vercel.com/test/~/connex/register?type=slack',
          },
        });
      });
      let pollCount = 0;
      client.scenario.get('/v1/connect/result/:code', (_req, res) => {
        pollCount++;
        if (pollCount < 2) {
          res.json({ status: 'pending' });
        } else {
          res.json({
            status: 'success',
            data: { clientId: 'scl_browser_patch_fail' },
          });
        }
      });
      client.scenario.get('/v1/connect/connectors/:id', (req, res) => {
        res.json(
          fakeConnexClient({
            id: (req.params as any).id,
            uid: 'uid_browser_patch_fail',
          })
        );
      });
      client.scenario.patch('/v1/connect/connectors/:id', (_req, res) => {
        patchHit = true;
        res.statusCode = 500;
        res.json({ error: { code: 'internal', message: 'patch boom' } });
      });

      const iconPath = await writeTmpFile('logo.png', PNG_BYTES);

      client.setArgv(
        'connect',
        'create',
        'slack',
        '--name',
        'my-bot',
        '--icon',
        iconPath,
        '--background-color',
        '#aabbcc',
        '--accent-color',
        '#112233'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      expect(patchHit).toBe(true);
      await expect(client.stderr).toOutput('Failed to apply branding');
      await expect(client.stderr).toOutput('scl_browser_patch_fail');
    });

    it('should reject invalid hex before any network call', async () => {
      let uploadHit = false;
      let postHit = false;
      client.scenario.post('/v2/files', (_req, res) => {
        uploadHit = true;
        res.json({});
      });
      client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
        postHit = true;
        res.json(fakeConnexClient());
      });

      client.setArgv(
        'connect',
        'create',
        'slack',
        '--name',
        'my-bot',
        '--background-color',
        '#abc'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      expect(uploadHit).toBe(false);
      expect(postHit).toBe(false);
      await expect(client.stderr).toOutput(
        'Invalid background color "#abc". Expected 6-digit hex'
      );
    });

    it('should error on non-existent icon path before any network call', async () => {
      let uploadHit = false;
      let postHit = false;
      client.scenario.post('/v2/files', (_req, res) => {
        uploadHit = true;
        res.json({});
      });
      client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
        postHit = true;
        res.json(fakeConnexClient());
      });

      client.setArgv(
        'connect',
        'create',
        'slack',
        '--name',
        'my-bot',
        '--icon',
        '/tmp/this-file-does-not-exist.png'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      expect(uploadHit).toBe(false);
      expect(postHit).toBe(false);
      await expect(client.stderr).toOutput('Could not read icon file at');
    });

    it('should reject non-image file (magic-byte check)', async () => {
      let uploadHit = false;
      let postHit = false;
      client.scenario.post('/v2/files', (_req, res) => {
        uploadHit = true;
        res.json({});
      });
      client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
        postHit = true;
        res.json(fakeConnexClient());
      });

      const notImage = await writeTmpFile(
        'notes.txt',
        Buffer.from('not an image\n')
      );

      client.setArgv(
        'connect',
        'create',
        'slack',
        '--name',
        'my-bot',
        '--icon',
        notImage
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      expect(uploadHit).toBe(false);
      expect(postHit).toBe(false);
      await expect(client.stderr).toOutput('is not a PNG or JPEG');
    });

    it('should run icon preflight before team selection (no team prompt)', async () => {
      // Unset currentTeam so a team-selection prompt would fire if the icon
      // preflight ran AFTER selectConnexTeam (the bug we are guarding
      // against — the plan requires path + magic bytes BEFORE team selection).
      delete client.config.currentTeam;

      const notImage = await writeTmpFile(
        'fake.png',
        Buffer.from('not an image\n')
      );

      client.setArgv(
        'connect',
        'create',
        'slack',
        '--name',
        'my-bot',
        '--icon',
        notImage
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      await expect(client.stderr).toOutput('is not a PNG or JPEG');
    });

    it('should surface server upload error and not create connector', async () => {
      useConnexServiceNotFound(client);
      let postHit = false;
      client.scenario.post('/v2/files', (_req, res) => {
        res.statusCode = 413;
        res.json({
          error: { code: 'payload_too_large', message: 'File is too large' },
        });
      });
      client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
        postHit = true;
        res.json(fakeConnexClient());
      });

      const iconPath = await writeTmpFile('logo.png', PNG_BYTES);

      client.setArgv(
        'connect',
        'create',
        'slack',
        '--name',
        'my-bot',
        '--icon',
        iconPath
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      expect(postHit).toBe(false);
      await expect(client.stderr).toOutput(
        'Failed to upload icon: File is too large'
      );
    });

    it('should reject a truncated PNG before any network call', async () => {
      let uploadHit = false;
      client.scenario.post('/v2/files', (_req, res) => {
        uploadHit = true;
        res.json({});
      });

      // 4-byte PNG prefix only — passes the old check, fails the >=12 check.
      const TRUNCATED = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
      const iconPath = await writeTmpFile('logo.png', TRUNCATED);

      client.setArgv(
        'connect',
        'create',
        'slack',
        '--name',
        'my-bot',
        '--icon',
        iconPath
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      expect(uploadHit).toBe(false);
      await expect(client.stderr).toOutput('is not a PNG or JPEG');
    });

    it('should reject icons larger than 5 MB before any network call', async () => {
      let uploadHit = false;
      client.scenario.post('/v2/files', (_req, res) => {
        uploadHit = true;
        res.json({});
      });

      // Real PNG signature followed by enough padding to exceed 5 MB.
      const OVERSIZED = Buffer.alloc(5 * 1024 * 1024 + 13);
      OVERSIZED.set(
        [
          0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00,
          0x0d,
        ],
        0
      );
      const iconPath = await writeTmpFile('big.png', OVERSIZED);

      client.setArgv(
        'connect',
        'create',
        'slack',
        '--name',
        'my-bot',
        '--icon',
        iconPath
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      expect(uploadHit).toBe(false);
      await expect(client.stderr).toOutput('maximum is');
    });
  });

  it('should tolerate early 404s during polling after 422', async () => {
    useConnexServiceNotFound(client);
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      res.statusCode = 422;
      res.json({
        error: {
          message: 'Registration required',
          registerUrl: 'https://vercel.com/test/~/connect/register',
        },
      });
    });

    let pollCount = 0;
    client.scenario.get('/v1/connect/result/:code', (_req, res) => {
      pollCount++;
      if (pollCount <= 2) {
        res.statusCode = 404;
        res.json({ error: { code: 'not_found', message: 'Not Found' } });
      } else {
        res.json({ status: 'success', data: { clientId: 'scl_after404' } });
      }
    });

    client.scenario.get('/v1/connect/connectors/:id', (req, res) => {
      res.json(
        fakeConnexClient({
          id: (req.params as any).id,
          uid: 'uid_after404',
        })
      );
    });

    client.setArgv('connect', 'create', 'slack', '--name', 'my-bot');

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(pollCount).toBe(3);
    await expect(client.stderr).toOutput('scl_after404');
  });
});
