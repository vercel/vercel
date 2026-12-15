import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import vcr from '../../../../src/commands/vcr';
import * as linkModule from '../../../../src/util/projects/link';
import * as getScopeModule from '../../../../src/util/get-scope';

vi.mock('../../../../src/util/projects/link');
vi.mock('../../../../src/util/get-scope');

const mockedGetLinkedProject = vi.mocked(linkModule.getLinkedProject);
const mockedGetScope = vi.mocked(getScopeModule.default);

let tmpDir: string;

function mockLinkedProject() {
  mockedGetLinkedProject.mockResolvedValue({
    status: 'linked',
    project: {
      id: 'prj_vcr',
      name: 'vcr-project',
      accountId: 'team_dummy',
      updatedAt: Date.now(),
      createdAt: Date.now(),
    },
    org: {
      id: 'team_dummy',
      slug: 'my-team',
      type: 'team',
    },
  } as any);
}

function mockTeamScope() {
  mockedGetScope.mockResolvedValue({
    contextName: 'my-team',
    team: { id: 'team_dummy', slug: 'my-team' } as any,
    user: { id: 'user_dummy' } as any,
  } as any);
}

describe('vcr create', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();
    mockLinkedProject();
    mockTeamScope();
    tmpDir = setupTmpDir('vercel-vcr-add');
    client.cwd = tmpDir;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      client.setArgv('vcr', 'add', '--help');
      const exitCode = await vcr(client);
      expect(exitCode).toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: 'vcr:add',
        },
      ]);
    });
  });

  it('creates a repository with a POST', async () => {
    client.scenario.post('/v1/vcr/repository', (req, res) => {
      expect(req.body).toMatchObject({
        projectId: 'prj_vcr',
        name: 'my-app',
      });
      res.json({ repository: { id: 'repo_new', name: 'my-app' } });
    });

    client.setArgv('vcr', 'add', 'my-app');
    const exitCode = await vcr(client);
    expect(exitCode).toBe(0);
    expect(client.stderr.getFullOutput()).toContain('Created repository');
  });

  it('tracks subcommand invocation', async () => {
    client.scenario.post('/v1/vcr/repository', (_req, res) => {
      res.json({ repository: { id: 'repo_new', name: 'my-app' } });
    });

    client.setArgv('vcr', 'add', 'my-app');
    const exitCode = await vcr(client);
    expect(exitCode).toBe(0);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:create',
        value: 'add',
      },
      { key: 'output:vcr-repository-id', value: 'repo_new' },
    ]);
  });

  it('surfaces a name conflict', async () => {
    client.scenario.post('/v1/vcr/repository', (_req, res) => {
      res.status(409).json({
        error: { code: 'conflict', message: 'Repository already exists.' },
      });
    });

    client.setArgv('vcr', 'add', 'my-app');
    const exitCode = await vcr(client);
    expect(exitCode).toBe(1);
    expect(client.stderr.getFullOutput()).toContain('already exists');
  });

  it('errors when the name argument is missing', async () => {
    client.setArgv('vcr', 'add');
    const exitCode = await vcr(client);
    expect(exitCode).toBe(2);
    expect(client.stderr.getFullOutput()).toContain('vcr create');
  });

  describe('subcommand name', () => {
    function useCreation() {
      client.scenario.post('/v1/vcr/repository', (_req, res) => {
        res.json({ repository: { id: 'repo_new', name: 'my-app' } });
      });
    }

    it('warns when invoked as the deprecated add name', async () => {
      useCreation();
      client.setArgv('vcr', 'add', 'my-app');

      expect(await vcr(client)).toBe(0);
      await expect(client.stderr).toOutput(
        '`vercel vcr add` is deprecated. Use `vercel vcr create`.'
      );
    });

    it('does not warn when invoked as create', async () => {
      useCreation();
      client.setArgv('vcr', 'create', 'my-app');

      expect(await vcr(client)).toBe(0);
      expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
    });
  });
});
