import { join } from 'path';
import { outputFile } from 'fs-extra';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Project, User } from '@vercel-internals/types';
import project from '../../../../src/commands/project';
import {
  isValidGitBranchName,
  parseProductionBranch,
} from '../../../../src/commands/project/update-setting-definitions';
import Client from '../../../../src/util/client';
import chars from '../../../../src/util/output/chars';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { client, MockClient } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeam } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

function useSettingsProject(
  settings: Partial<Project>,
  onPatch?: (body: unknown) => void,
  normalizePatchedProject?: (project: Project) => void,
  beforeProjectGet?: (project: Project, requestCount: number) => void
) {
  const currentProject: Project = {
    ...defaultProject,
    id: 'prj_123',
    name: 'my-project',
    accountId: client.config.currentTeam ?? defaultProject.accountId,
    ...settings,
  };

  let getRequestCount = 0;
  client.scenario.get('/v9/projects/:idOrName', (req, res) => {
    if (
      req.params.idOrName !== currentProject.id &&
      req.params.idOrName !== currentProject.name
    ) {
      return res.status(404).send();
    }
    beforeProjectGet?.(currentProject, ++getRequestCount);
    res.json(currentProject);
  });
  client.scenario.patch('/v9/projects/prj_123', (req, res) => {
    onPatch?.(req.body);
    Object.assign(currentProject, req.body);
    normalizePatchedProject?.(currentProject);
    res.json(currentProject);
  });

  return currentProject;
}

interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
  /** Present only when the request has a query string. */
  query?: Record<string, string>;
}

interface MockApiError {
  status: number;
  /** Leave out for a response with an empty body. */
  error?: Record<string, unknown>;
}

/** `network` closes the connection with no response. */
type MockFailure = MockApiError | 'network';

const gitLink: NonNullable<Project['link']> = {
  type: 'github',
  org: 'acme',
  repo: 'web',
  repoId: 1010,
  gitCredentialId: 'cred_123',
  productionBranch: 'main',
  sourceless: false,
  createdAt: 1656109539791,
  updatedAt: 1656109539791,
};

/** Records the PATCH requests in the order that the mock API gets them. */
function recordPatchRequests(paths: string[]): RecordedRequest[] {
  const requests: RecordedRequest[] = [];
  for (const path of paths) {
    client.scenario.patch(path, (req, _res, next) => {
      requests.push({
        method: req.method,
        path: req.path,
        body: req.body,
        ...(Object.keys(req.query).length > 0 && { query: req.query }),
      });
      next?.();
    });
  }
  return requests;
}

/**
 * A project with a Git repository, and the Production Branch endpoint.
 * Pass `link: undefined` for a project without a Git repository.
 */
function useGitProject(
  settings: Partial<Project> = {},
  {
    branchError,
    branchResponse,
    patchError,
    readErrorAfterBranch,
    beforeBranchResponse,
  }: {
    branchError?: MockFailure;
    /** The body of the Production Branch response, in place of the project. */
    branchResponse?: unknown;
    patchError?: MockFailure;
    /** Fails each project read that comes after the Production Branch request. */
    readErrorAfterBranch?: MockApiError;
    beforeBranchResponse?: (project: Project) => void;
  } = {}
) {
  const requests = recordPatchRequests([
    '/v9/projects/prj_123',
    '/v9/projects/prj_123/branch',
  ]);
  // The query string of each project read, in order.
  const readQueries: Array<Record<string, string>> = [];
  client.scenario.get('/v9/projects/:idOrName', (req, _res, next) => {
    readQueries.push(req.query);
    next?.();
  });
  const fail = (
    failure: MockFailure,
    req: { socket: { destroy(): void } },
    res: {
      status(code: number): { json(body: unknown): void; end(): void };
    }
  ) => {
    if (failure === 'network') {
      req.socket.destroy();
    } else if (failure.error) {
      res.status(failure.status).json({ error: failure.error });
    } else {
      res.status(failure.status).end();
    }
  };
  if (patchError) {
    client.scenario.patch('/v9/projects/prj_123', (req, res) => {
      fail(patchError, req, res);
    });
  }
  let branchChanged = false;
  if (readErrorAfterBranch) {
    client.scenario.get('/v9/projects/:idOrName', (req, res, next) => {
      if (branchChanged) {
        fail(readErrorAfterBranch, req, res);
      } else {
        next?.();
      }
    });
  }
  let projectReads = 0;
  const currentProject = useSettingsProject(
    { link: { ...gitLink }, ...settings },
    undefined,
    undefined,
    (_project, requestCount) => {
      projectReads = requestCount;
    }
  );
  client.scenario.patch('/v9/projects/prj_123/branch', (req, res) => {
    if (branchError) {
      fail(branchError, req, res);
      return;
    }
    currentProject.link = {
      ...gitLink,
      ...currentProject.link,
      productionBranch: req.body.branch,
    };
    branchChanged = true;
    beforeBranchResponse?.(currentProject);
    res.json(branchResponse === undefined ? currentProject : branchResponse);
  });
  return {
    currentProject,
    requests,
    readQueries,
    getProjectReads: () => projectReads,
  };
}

/** An error of `fetch` for a connection that did not open. */
function connectionRefused(): TypeError {
  return new TypeError('fetch failed', {
    cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), {
      code: 'ECONNREFUSED',
      syscall: 'connect',
    }),
  });
}

/** Rejects each request that `matches` selects. The other requests go to the mock API. */
function rejectRequests(
  matches: (url: string, method: string | undefined) => boolean,
  error: () => Error
) {
  vi.spyOn(client, 'fetch').mockImplementation((url, options) =>
    matches(String(url), options?.method)
      ? Promise.reject(error())
      : MockClient.prototype.fetch.call(client, url, options)
  );
}

function mockProcessExit() {
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`exit:${code ?? 0}`);
  }) as () => never);
}

function billing(plan: string): User['billing'] {
  return { plan } as User['billing'];
}

function useScope(plan?: string) {
  client.config.currentTeam = 'team_scope';
  useUser();
  client.scenario.get('/teams/team_scope', (_req, res) => {
    res.json({
      id: 'team_scope',
      slug: 'scope-team',
      name: 'Scope Team',
      ...(plan ? { billing: { plan } } : {}),
    });
  });
}

describe('project update', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    client.nonInteractive = false;
  });

  describe('--help', () => {
    it('documents the framework option and tracks telemetry', async () => {
      client.setArgv('project', 'update', '--help');

      await expect(project(client)).resolves.toBe(0);

      const helpOutput = client.stderr.getFullOutput();
      expect(helpOutput).toContain('--framework');
      expect(helpOutput).toContain('--build-command');
      expect(helpOutput).toContain('--dev-command');
      expect(helpOutput).toContain('--install-command');
      expect(helpOutput).toContain('--output-directory');
      expect(helpOutput).toContain('--auto-detect');
      expect(helpOutput).toContain('--fluid-compute');
      expect(helpOutput).toContain('--function-cpu');
      expect(helpOutput).toContain('--sandbox-region');
      expect(helpOutput).toContain('--build-machine');
      expect(helpOutput).toContain('--elastic-concurrency');
      expect(helpOutput).toContain('--node-version');
      expect(helpOutput).toContain('--git-commit-status');
      expect(helpOutput).toContain('--git-pr-comments');
      expect(helpOutput).toContain('--github-deployment-events');
      expect(helpOutput).not.toContain('--git-deployments');
      expect(helpOutput).not.toContain('automatic deployments for Git pushes');
      expect(helpOutput).toContain('--require-verified-commits');
      expect(helpOutput).toContain('--inherit-verified-commits');
      expect(helpOutput).toContain('--repository-dispatch-events');
      expect(helpOutput).toContain('--ignore-command');
      expect(helpOutput).toContain('--source-files-outside-root-directory');
      expect(helpOutput).toContain('--no-source-files-outside-root-directory');
      expect(helpOutput).toContain('--git-branch');
      expect(helpOutput).toContain(
        '--root-directory apps/web --ignore-command "git diff --quiet HEAD^ HEAD ./" --git-branch main'
      );
      expect(helpOutput).toContain('--json');
      expect(helpOutput).toContain('--yes');
      expect(helpOutput).toContain('Deprecated: has no effect');
      expect(helpOutput).not.toContain('Accepted for scripts');
      expect(helpOutput).not.toContain('charges without prompting');
      expect(helpOutput).not.toContain('without an interactive prompt');
      expect(helpOutput).toContain('omitted settings remain unchanged');
      expect(helpOutput).toContain('Update multiple settings in one command');
      expect(helpOutput).toContain(
        'Reset individual settings to automatic detection'
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: 'project:update',
        },
      ]);
    });

    it('is discoverable from project help', async () => {
      client.setArgv('project', '--help');

      await expect(project(client)).resolves.toBe(0);

      expect(client.stderr.getFullOutput()).toContain('update');
      expect(client.stderr.getFullOutput()).toContain(
        'Update one or more project settings'
      );
    });
  });

  it('updates a named project framework preset', async () => {
    const currentProject = useSettingsProject(
      { framework: 'nextjs', buildCommand: 'pnpm build' },
      body => {
        expect(body).toEqual({ framework: 'vite' });
      }
    );

    client.setArgv('project', 'update', 'my-project', '--framework', 'vite');
    const exitCodePromise = project(client);
    const exitCode = await exitCodePromise;

    expect(exitCode).toBe(0);
    expect(currentProject.framework).toBe('vite');
    expect(currentProject.buildCommand).toBe('pnpm build');
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toContain(
      'Updated         Project Settings'
    );
    expect(client.stderr.getFullOutput()).toContain(
      'Project         my-project'
    );
    expect(client.stderr.getFullOutput()).toContain(
      'Next.js (nextjs) → Vite (vite)'
    );
    expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:update',
        value: 'update',
      },
      {
        key: 'argument:name',
        value: '[REDACTED]',
      },
      {
        key: 'option:framework',
        value: '[REDACTED]',
      },
    ]);
  });

  it('accepts the "set" alias', async () => {
    useSettingsProject({ framework: 'nextjs' }, body => {
      expect(body).toEqual({ framework: 'vite' });
    });

    client.setArgv('project', 'set', 'my-project', '--framework', 'vite');
    const exitCodePromise = project(client);
    const exitCode = await exitCodePromise;

    expect(exitCode).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      'Next.js (nextjs) → Vite (vite)'
    );
    expect(client.stderr.getFullOutput()).toContain(
      '`vercel project set` is deprecated. Use `vercel project update`.'
    );
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:update',
        value: 'set',
      },
      {
        key: 'argument:name',
        value: '[REDACTED]',
      },
      {
        key: 'option:framework',
        value: '[REDACTED]',
      },
    ]);
  });

  it('returns a stable JSON result on stdout', async () => {
    useSettingsProject({ framework: 'nextjs' });

    client.setArgv(
      'project',
      'update',
      'my-project',
      '--framework',
      'vite',
      '--json'
    );
    const exitCodePromise = project(client);
    const exitCode = await exitCodePromise;

    expect(exitCode).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput().trim())).toEqual({
      changed: true,
      changedSettings: ['framework'],
      projectId: 'prj_123',
      projectName: 'my-project',
      settings: {
        framework: 'vite',
      },
    });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:update',
        value: 'update',
      },
      {
        key: 'argument:name',
        value: '[REDACTED]',
      },
      {
        key: 'option:framework',
        value: '[REDACTED]',
      },
      {
        key: 'flag:json',
        value: 'TRUE',
      },
    ]);
  });

  it('updates all framework settings in one PATCH', async () => {
    const currentProject = useSettingsProject(
      {
        framework: 'vite',
        buildCommand: null,
        devCommand: 'vite dev',
        installCommand: null,
        outputDirectory: 'dist',
      },
      body => {
        expect(body).toEqual({
          framework: 'nextjs',
          buildCommand: 'next build',
          devCommand: 'next dev',
          installCommand: 'pnpm install',
          outputDirectory: '.next',
        });
      }
    );

    client.setArgv(
      'project',
      'update',
      'my-project',
      '--framework',
      'nextjs',
      '--build-command',
      'next build',
      '--dev-command',
      'next dev',
      '--install-command',
      'pnpm install',
      '--output-directory',
      '.next'
    );
    const exitCodePromise = project(client);
    const exitCode = await exitCodePromise;

    expect(exitCode).toBe(0);
    expect(currentProject).toMatchObject({
      framework: 'nextjs',
      buildCommand: 'next build',
      devCommand: 'next dev',
      installCommand: 'pnpm install',
      outputDirectory: '.next',
    });
    const humanOutput = client.stderr.getFullOutput();
    expect(humanOutput).toContain('Vite (vite) → Next.js (nextjs)');
    expect(humanOutput).toContain('Auto → next build');
    expect(humanOutput).toContain('vite dev → next dev');
    expect(humanOutput).toContain('Auto → pnpm install');
    expect(humanOutput).toContain('dist → .next');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:update', value: 'update' },
      { key: 'argument:name', value: '[REDACTED]' },
      { key: 'option:framework', value: '[REDACTED]' },
      { key: 'option:build-command', value: '[REDACTED]' },
      { key: 'option:dev-command', value: '[REDACTED]' },
      { key: 'option:install-command', value: '[REDACTED]' },
      { key: 'option:output-directory', value: '[REDACTED]' },
    ]);
  });

  it('resets selected settings to automatic detection', async () => {
    const currentProject = useSettingsProject(
      {
        framework: 'nextjs',
        buildCommand: 'pnpm build',
        outputDirectory: 'dist',
      },
      body => {
        expect(body).toEqual({
          buildCommand: null,
          outputDirectory: null,
        });
      }
    );

    client.setArgv(
      'project',
      'update',
      'my-project',
      '--auto-detect',
      'build-command',
      '--auto-detect',
      'output-directory'
    );
    const exitCodePromise = project(client);
    const exitCode = await exitCodePromise;

    expect(exitCode).toBe(0);
    expect(currentProject.buildCommand).toBeNull();
    expect(currentProject.outputDirectory).toBeNull();
    expect(client.stderr.getFullOutput()).toContain('pnpm build → Auto');
    expect(client.stderr.getFullOutput()).toContain('dist → Auto');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:update', value: 'update' },
      { key: 'argument:name', value: '[REDACTED]' },
      { key: 'option:auto-detect', value: '[REDACTED]' },
    ]);
  });

  it('maps the Other preset to null', async () => {
    const currentProject = useSettingsProject({ framework: 'nextjs' }, body => {
      expect(body).toEqual({ framework: null });
    });

    client.setArgv('project', 'update', 'my-project', '--framework', 'other');
    const exitCodePromise = project(client);
    const exitCode = await exitCodePromise;

    expect(exitCode).toBe(0);
    expect(currentProject.framework).toBeNull();
    expect(client.stderr.getFullOutput()).toContain('Other (other)');
  });

  it('accepts framework slugs case-insensitively', async () => {
    const currentProject = useSettingsProject({ framework: 'vite' }, body => {
      expect(body).toEqual({ framework: 'nextjs' });
    });

    client.setArgv('project', 'update', 'my-project', '--framework', 'NextJS');
    const exitCodePromise = project(client);
    const exitCode = await exitCodePromise;

    expect(exitCode).toBe(0);
    expect(currentProject.framework).toBe('nextjs');
  });

  it('reports an unchanged preset without sending a PATCH', async () => {
    const currentProject: Project = {
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
      framework: null,
    };
    client.scenario.get('/v9/projects/my-project', (_req, res) => {
      res.json(currentProject);
    });

    client.setArgv(
      'project',
      'update',
      'my-project',
      '--framework',
      'other',
      '--json'
    );
    const exitCode = await project(client);

    expect(exitCode).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput().trim())).toEqual({
      changed: false,
      changedSettings: [],
      projectId: 'prj_123',
      projectName: 'my-project',
      settings: {
        framework: null,
      },
    });
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('updates the linked project when no name is provided', async () => {
    const team = useTeam('team_linked');
    useUser();
    useProject({
      ...defaultProject,
      id: 'prj_linked',
      name: 'linked-project',
      accountId: team.id,
      framework: 'nextjs',
    });

    const cwd = setupTmpDir();
    await outputFile(
      join(cwd, '.vercel', 'project.json'),
      JSON.stringify({ orgId: team.id, projectId: 'prj_linked' })
    );
    client.cwd = cwd;
    const fetchSpy = vi.spyOn(client, 'fetch');

    client.setArgv('project', 'update', '--framework', 'vite');
    const exitCodePromise = project(client);
    const exitCode = await exitCodePromise;

    expect(exitCode).toBe(0);
    const patchCall = fetchSpy.mock.calls.find(
      ([path, options]) =>
        path === '/v9/projects/prj_linked' && options?.method === 'PATCH'
    );
    expect(patchCall?.[1]).toMatchObject({
      body: { framework: 'vite' },
    });
    expect(client.stderr.getFullOutput()).toContain('linked-project');
  });

  it('rejects an unsupported framework before resolving a project', async () => {
    client.setArgv('project', 'update', 'my-project', '--framework', 'next-js');
    const exitCode = await project(client);

    expect(exitCode).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Unsupported framework preset "next-js"'
    );
    expect(client.stderr.getFullOutput()).toContain('Did you mean "nextjs"?');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('rejects conflicting explicit and auto-detected settings', async () => {
    client.setArgv(
      'project',
      'update',
      'my-project',
      '--build-command',
      'pnpm build',
      '--auto-detect',
      'build-command'
    );
    const exitCode = await project(client);

    expect(exitCode).toBe(2);
    expect(client.stderr.getFullOutput()).toContain('Choose one');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('rejects an unknown auto-detect setting before resolving a project', async () => {
    client.setArgv(
      'project',
      'update',
      'my-project',
      '--auto-detect',
      'build-commandz'
    );
    const exitCode = await project(client);

    expect(exitCode).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Unknown auto-detect setting "build-commandz"'
    );
    expect(client.stderr.getFullOutput()).toContain(
      'Did you mean "build-command"?'
    );
  });

  it('validates setting values before resolving a project', async () => {
    client.setArgv(
      'project',
      'update',
      'my-project',
      '--build-command',
      'x'.repeat(257)
    );
    const exitCode = await project(client);

    expect(exitCode).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Build Command must be 256 characters or fewer'
    );
  });

  it('requires at least one setting option', async () => {
    client.setArgv('project', 'update', 'my-project');

    await expect(project(client)).resolves.toBe(2);

    expect(client.stderr.getFullOutput()).toContain(
      'Provide at least one setting option'
    );
  });

  it('rejects more than one project argument', async () => {
    client.setArgv('project', 'update', 'one', 'two', '--framework', 'nextjs');

    await expect(project(client)).resolves.toBe(2);

    expect(client.stderr.getFullOutput()).toContain(
      'Invalid number of arguments'
    );
  });

  describe('sandbox regions', () => {
    it('preserves failover regions when only the primary region changes', async () => {
      let patchBody: unknown;
      const currentProject = useSettingsProject(
        { sandbox: { region: 'iad1', failoverRegions: ['sfo1'] } },
        body => {
          patchBody = body;
        }
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--sandbox-region',
        'cle1'
      );

      const exitCodePromise = project(client);
      await expect(exitCodePromise).resolves.toBe(0);

      expect(patchBody).toEqual({
        sandbox: { region: 'cle1', failoverRegions: ['sfo1'] },
      });
      expect(currentProject.sandbox).toEqual({
        region: 'cle1',
        failoverRegions: ['sfo1'],
      });
      expect(client.stderr.getFullOutput()).toContain('iad1 → cle1');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:update',
          value: 'update',
        },
        {
          key: 'argument:name',
          value: '[REDACTED]',
        },
        {
          key: 'option:sandbox-region',
          value: '[REDACTED]',
        },
      ]);
    });

    it('clears the primary region with an empty string', async () => {
      let patchBody: unknown;
      useSettingsProject({ sandbox: { region: 'sfo1' } }, body => {
        patchBody = body;
      });

      client.setArgv('project', 'update', 'my-project', '--sandbox-region', '');

      const exitCodePromise = project(client);
      await expect(exitCodePromise).resolves.toBe(0);

      expect(patchBody).toEqual({ sandbox: {} });
      expect(client.stderr.getFullOutput()).toContain('sfo1 → Auto');
    });

    it('clears the failover regions with an empty string', async () => {
      let patchBody: unknown;
      useSettingsProject(
        { sandbox: { region: 'iad1', failoverRegions: ['sfo1', 'cle1'] } },
        body => {
          patchBody = body;
        }
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--sandbox-failover-regions',
        ''
      );

      const exitCodePromise = project(client);
      await expect(exitCodePromise).resolves.toBe(0);

      expect(patchBody).toEqual({
        sandbox: { region: 'iad1', failoverRegions: [] },
      });
      expect(client.stderr.getFullOutput()).toContain('sfo1, cle1 → None');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:update',
          value: 'update',
        },
        {
          key: 'argument:name',
          value: '[REDACTED]',
        },
        {
          key: 'option:sandbox-failover-regions',
          value: '[REDACTED]',
        },
      ]);
    });

    it('does not send a request when the values are unchanged', async () => {
      client.scenario.get('/v9/projects/:idOrName', (_req, res) => {
        res.json({
          ...defaultProject,
          id: 'prj_123',
          name: 'my-project',
          sandbox: { region: 'sfo1', failoverRegions: ['cle1'] },
        });
      });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--sandbox-region',
        'sfo1',
        '--sandbox-failover-regions',
        'cle1'
      );

      await expect(project(client)).resolves.toBe(0);

      expect(client.stderr.getFullOutput()).toContain(
        'Unchanged       Project Settings'
      );
    });

    it('treats a reordered failover list as a change', async () => {
      let patchBody: unknown;
      useSettingsProject(
        { sandbox: { region: 'iad1', failoverRegions: ['sfo1', 'cle1'] } },
        body => {
          patchBody = body;
        }
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--sandbox-failover-regions',
        'cle1,sfo1'
      );

      const exitCodePromise = project(client);
      await expect(exitCodePromise).resolves.toBe(0);

      expect(patchBody).toEqual({
        sandbox: { region: 'iad1', failoverRegions: ['cle1', 'sfo1'] },
      });
    });

    it('normalizes casing, whitespace and duplicates', async () => {
      let patchBody: unknown;
      useSettingsProject({ sandbox: { region: 'iad1' } }, body => {
        patchBody = body;
      });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--sandbox-failover-regions',
        ' SFO1 , cle1 ,sfo1'
      );

      const exitCodePromise = project(client);
      await expect(exitCodePromise).resolves.toBe(0);

      expect(patchBody).toEqual({
        sandbox: { region: 'iad1', failoverRegions: ['sfo1', 'cle1'] },
      });
    });

    it('rejects failover regions when no primary region is set', async () => {
      let patchBody: unknown;
      useSettingsProject({}, body => {
        patchBody = body;
      });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--sandbox-failover-regions',
        'cle1,iad1'
      );

      await expect(project(client)).resolves.toBe(1);

      expect(patchBody).toBeUndefined();
      expect(client.stderr.getFullOutput()).toContain(
        'Sandbox region is required when failover regions are specified.'
      );
    });

    it('accepts failover regions alongside a new primary region', async () => {
      let patchBody: unknown;
      useSettingsProject({}, body => {
        patchBody = body;
      });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--sandbox-region',
        'sfo1',
        '--sandbox-failover-regions',
        'cle1,iad1'
      );

      const exitCodePromise = project(client);
      await expect(exitCodePromise).resolves.toBe(0);

      expect(patchBody).toEqual({
        sandbox: { region: 'sfo1', failoverRegions: ['cle1', 'iad1'] },
      });
      expect(client.stderr.getFullOutput()).toContain('None → cle1, iad1');
    });

    it('rejects failover regions that include the primary region', async () => {
      useSettingsProject({ sandbox: { region: 'iad1' } });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--sandbox-failover-regions',
        'iad1,sfo1'
      );

      await expect(project(client)).resolves.toBe(1);

      expect(client.stderr.getFullOutput()).toContain(
        'Sandbox failover regions must not include the primary region.'
      );
    });
  });

  describe('--non-interactive', () => {
    it('returns structured JSON when no setting option is provided', async () => {
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code ?? 0}`);
      }) as () => never);
      client.nonInteractive = true;
      client.setArgv('project', 'update', 'my-project', '--non-interactive');

      await expect(project(client)).rejects.toThrow('exit:2');

      expect(JSON.parse(client.stdout.getFullOutput().trim())).toMatchObject({
        status: 'error',
        reason: 'missing_arguments',
      });
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it.each([
      ['--yes'],
      ['-y'],
    ])('leaves %s out of the next step after a usage error', async flag => {
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code ?? 0}`);
      }) as () => never);
      client.nonInteractive = true;
      client.setArgv(
        'project',
        'update',
        'my-project',
        '--non-interactive',
        flag
      );

      await expect(project(client)).rejects.toThrow('exit:2');

      const payload = JSON.parse(client.stdout.getFullOutput().trim());
      expect(payload.reason).toBe('missing_arguments');
      const tokens = payload.next[0].command.split(' ');
      expect(tokens).not.toContain('--yes');
      expect(tokens).not.toContain('-y');
      expect(tokens).toContain('--non-interactive');
    });
  });

  it('surfaces an API error from the update', async () => {
    client.scenario.get('/v9/projects/my-project', (_req, res) => {
      res.json({
        ...defaultProject,
        id: 'prj_123',
        name: 'my-project',
        framework: 'nextjs',
      });
    });
    client.scenario.patch('/v9/projects/prj_123', (_req, res) => {
      res.status(403).json({
        error: {
          code: 'forbidden',
          message: 'You do not have permission to update this project.',
        },
      });
    });
    client.setArgv('project', 'update', 'my-project', '--framework', 'vite');
    const exitCodePromise = project(client);

    await expect(exitCodePromise).resolves.toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      'You do not have permission to update this project.'
    );
  });

  describe('compute and functions flags', () => {
    it.each<[string, string, Record<string, unknown>]>([
      ['--fluid-compute', 'on', { resourceConfig: { fluid: true } }],
      [
        '--elastic-concurrency',
        'off',
        { resourceConfig: { elasticConcurrencyEnabled: false } },
      ],
      [
        '--function-cpu',
        'performance',
        { resourceConfig: { functionDefaultMemoryType: 'performance' } },
      ],
      [
        '--build-machine',
        'enhanced',
        { resourceConfig: { buildMachineType: 'enhanced' } },
      ],
      ['--sandbox-region', 'cle1', { sandbox: { region: 'cle1' } }],
      ['--node-version', '20.x', { nodeVersion: '20.x' }],
      ['--node-version', '26.x', { nodeVersion: '26.x' }],
      ['--node-version', '27.x', { nodeVersion: '27.x' }],
    ])('sends a sparse PATCH for %s %s', async (flag, value, expectedBody) => {
      let patched = false;
      useScope('pro');
      useSettingsProject({}, body => {
        patched = true;
        expect(body).toEqual(expectedBody);
      });

      client.setArgv('project', 'update', 'my-project', flag, value);
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(0);
      expect(patched).toBe(true);
    });

    it.each<[string, Record<string, unknown>]>([
      ['--fluid-compute', { resourceConfig: { fluid: true } }],
      ['--no-fluid-compute', { resourceConfig: { fluid: false } }],
      ['--fluid-compute=false', { resourceConfig: { fluid: false } }],
      [
        '--elastic-concurrency',
        { resourceConfig: { elasticConcurrencyEnabled: true } },
      ],
      [
        '--no-elastic-concurrency',
        { resourceConfig: { elasticConcurrencyEnabled: false } },
      ],
    ])('sends a sparse PATCH for %s', async (flag, expectedBody) => {
      let patched = false;
      useScope('pro');
      useSettingsProject({}, body => {
        patched = true;
        expect(body).toEqual(expectedBody);
      });

      client.setArgv('project', 'update', 'my-project', flag);
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(0);
      expect(patched).toBe(true);
      expect(client.stderr.getFullOutput()).not.toContain('deprecated');
    });

    it.each<[string[], string, Record<string, unknown>]>([
      [
        ['--fluid-compute', 'on'],
        '--fluid-compute on is deprecated. Use --fluid-compute.',
        { resourceConfig: { fluid: true } },
      ],
      [
        ['--fluid-compute=off'],
        '--fluid-compute=off is deprecated. Use --no-fluid-compute.',
        { resourceConfig: { fluid: false } },
      ],
      [
        ['--elastic-concurrency', 'off'],
        '--elastic-concurrency off is deprecated. Use --no-elastic-concurrency.',
        { resourceConfig: { elasticConcurrencyEnabled: false } },
      ],
    ])('still accepts the old %s, with a warning', async (flags, warning, expectedBody) => {
      let patched = false;
      useScope('pro');
      useSettingsProject({}, body => {
        patched = true;
        expect(body).toEqual(expectedBody);
      });

      client.setArgv('project', 'update', 'my-project', ...flags);
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(0);
      expect(patched).toBe(true);
      expect(client.stderr.getFullOutput()).toContain(warning);
    });

    it('reads the project name after --fluid-compute', async () => {
      let patched = false;
      useScope('pro');
      useSettingsProject({}, body => {
        patched = true;
        expect(body).toEqual({ resourceConfig: { fluid: true } });
      });

      client.setArgv('project', 'update', '--fluid-compute', 'my-project');
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(0);
      expect(patched).toBe(true);
    });

    it('rejects --fluid-compute with --no-fluid-compute before resolving a project', async () => {
      client.setArgv(
        'project',
        'update',
        'my-project',
        '--fluid-compute',
        '--no-fluid-compute'
      );

      await expect(project(client)).resolves.toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        "Can't use --fluid-compute with --no-fluid-compute."
      );
    });

    it.each<[string[], Record<string, unknown>, Record<string, unknown>]>([
      [
        ['--no-git-commit-status'],
        {},
        { gitProviderOptions: { gitCommitStatus: false } },
      ],
      [
        ['--git-commit-status'],
        { gitProviderOptions: { gitCommitStatus: false } },
        { gitProviderOptions: { gitCommitStatus: true } },
      ],
      [
        ['--no-github-deployment-events'],
        {},
        { gitProviderOptions: { createDeployments: 'disabled' } },
      ],
      [
        ['--github-deployment-events'],
        { gitProviderOptions: { createDeployments: 'disabled' } },
        { gitProviderOptions: { createDeployments: 'enabled' } },
      ],
      [
        ['--require-verified-commits'],
        {},
        { gitProviderOptions: { requireVerifiedCommits: true } },
      ],
      [
        ['--no-require-verified-commits'],
        {},
        { gitProviderOptions: { requireVerifiedCommits: false } },
      ],
      [
        ['--inherit-verified-commits'],
        { gitProviderOptions: { requireVerifiedCommits: true } },
        { gitProviderOptions: { requireVerifiedCommits: null } },
      ],
      [
        ['--repository-dispatch-events'],
        {},
        { gitProviderOptions: { disableRepositoryDispatchEvents: false } },
      ],
      [
        ['--no-repository-dispatch-events'],
        {},
        { gitProviderOptions: { disableRepositoryDispatchEvents: true } },
      ],
      [
        ['--no-git-pr-comments'],
        {},
        { gitComments: { onPullRequest: false, onCommit: false } },
      ],
      [
        ['--no-git-pr-comments'],
        { gitComments: { onPullRequest: true, onCommit: true } },
        { gitComments: { onPullRequest: false, onCommit: true } },
      ],
      [
        ['--no-git-commit-status', '--no-github-deployment-events'],
        {},
        {
          gitProviderOptions: {
            gitCommitStatus: false,
            createDeployments: 'disabled',
          },
        },
      ],
    ])('sends a sparse PATCH for %s', async (flags, settings, expectedBody) => {
      let patched = false;
      useScope('pro');
      useSettingsProject(settings as Partial<Project>, body => {
        patched = true;
        expect(body).toEqual(expectedBody);
      });

      client.setArgv('project', 'update', 'my-project', ...flags);
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(0);
      expect(patched).toBe(true);
    });

    it('does not patch when a Git setting already has the requested value', async () => {
      let patched = false;
      useScope('pro');
      useSettingsProject({}, () => {
        patched = true;
      });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-commit-status',
        '--github-deployment-events',
        '--git-pr-comments'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(patched).toBe(false);
    });

    it('rejects --require-verified-commits with --inherit-verified-commits before resolving a project', async () => {
      client.setArgv(
        'project',
        'update',
        'my-project',
        '--require-verified-commits',
        '--inherit-verified-commits'
      );

      await expect(project(client)).resolves.toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        "Can't use --require-verified-commits with --inherit-verified-commits."
      );
    });

    it('shows the team setting as the previous value for verified commits', async () => {
      useScope('pro');
      useSettingsProject({});

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--require-verified-commits'
      );
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(0);
      expect(client.stderr.getFullOutput()).toContain('Team default → on');
    });

    it('omits existing resourceConfig siblings when changing one field', async () => {
      let patched = false;
      useScope('pro');
      useSettingsProject(
        {
          resourceConfig: {
            fluid: true,
            functionDefaultMemoryType: 'performance',
            buildMachineType: 'standard',
            buildMachineSelection: 'fixed',
            buildQueue: { configuration: 'WAIT_FOR_NAMESPACE_QUEUE' },
            functionDefaultRegions: ['iad1'],
            functionDefaultTimeout: 60,
            functionZeroConfigFailover: true,
          },
        } as Partial<Project>,
        body => {
          patched = true;
          expect(body).toEqual({
            resourceConfig: { buildMachineType: 'turbo' },
          });
        }
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--build-machine',
        'turbo'
      );
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(0);
      expect(patched).toBe(true);
    });

    it('does not resend an incompatible CPU when enabling Fluid compute', async () => {
      useSettingsProject(
        {
          resourceConfig: {
            fluid: false,
            functionDefaultMemoryType: 'standard_legacy',
          },
        } as Partial<Project>,
        body => {
          expect(body).toEqual({ resourceConfig: { fluid: true } });
        }
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--fluid-compute',
        'on'
      );
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(0);
    });

    it('rebases nested settings changed after the project was first read', async () => {
      let patchBody: unknown;
      useSettingsProject(
        {
          resourceConfig: {
            fluid: false,
            functionDefaultTimeout: 30,
          },
        } as Partial<Project>,
        body => {
          patchBody = body;
        },
        undefined,
        (currentProject, requestCount) => {
          if (requestCount === 2) {
            (
              currentProject as Project & {
                resourceConfig: Record<string, unknown>;
              }
            ).resourceConfig.functionDefaultTimeout = 60;
          }
        }
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--fluid-compute',
        'on'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(patchBody).toEqual({ resourceConfig: { fluid: true } });
    });

    it('switches an elastic build machine to a fixed type', async () => {
      useScope('pro');
      useSettingsProject(
        {
          resourceConfig: {
            buildMachineType: 'standard',
            buildMachineSelection: 'elastic',
          },
        } as Partial<Project>,
        body => {
          expect(body).toEqual({
            resourceConfig: { buildMachineType: 'standard' },
          });
        },
        currentProject => {
          (
            currentProject as Project & {
              resourceConfig: Record<string, unknown>;
            }
          ).resourceConfig.buildMachineSelection = 'fixed';
        }
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--build-machine',
        'standard',
        '--json'
      );
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput().trim())).toMatchObject({
        changed: true,
        settings: { buildMachineType: 'standard' },
      });
    });

    it('reports an elastic build machine from the update API', async () => {
      useScope('pro');
      useSettingsProject(
        {
          resourceConfig: {
            buildMachineType: 'standard',
            buildMachineSelection: 'fixed',
          },
        } as Partial<Project>,
        undefined,
        currentProject => {
          (
            currentProject as Project & {
              resourceConfig: Record<string, unknown>;
            }
          ).resourceConfig.buildMachineSelection = 'elastic';
        }
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--build-machine',
        'elastic',
        '--json'
      );
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput().trim()).settings).toEqual(
        {
          buildMachineType: 'elastic',
        }
      );
    });

    it('reports the settings returned by the update API', async () => {
      useSettingsProject({ nodeVersion: '18.x' }, undefined, currentProject => {
        currentProject.nodeVersion = '22.x';
      });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--node-version',
        '20.x',
        '--json'
      );
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput().trim()).settings).toEqual(
        {
          nodeVersion: '22.x',
        }
      );
    });

    it.each([
      [
        '--fluid-compute',
        'yes',
        "--fluid-compute doesn't take a value. Use --fluid-compute or --no-fluid-compute.",
      ],
      [
        '--elastic-concurrency',
        'true',
        "--elastic-concurrency doesn't take a value. Use --elastic-concurrency or --no-elastic-concurrency.",
      ],
      ['--function-cpu', 'mega', 'Function CPU must be one of'],
      ['--build-machine', 'huge', 'Build Machine must be one of'],
      ['--node-version', 'abc', 'Node.js Version must look like'],
      ['--node-version', '26', 'Node.js Version must look like'],
      ['--node-version', '26.x.x', 'Node.js Version must look like'],
    ])('rejects an invalid %s value before resolving a project', async (flag, value, message) => {
      client.setArgv('project', 'update', 'my-project', flag, value);

      await expect(project(client)).resolves.toBe(2);
      expect(client.stderr.getFullOutput()).toContain(message);
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it('combines multiple flags into one sparse PATCH and reports JSON', async () => {
      useScope('pro');
      useSettingsProject({ framework: 'vite' }, body => {
        expect(body).toEqual({
          framework: 'nextjs',
          resourceConfig: {
            fluid: true,
            functionDefaultMemoryType: 'performance_xl',
          },
          nodeVersion: '22.x',
        });
      });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--framework',
        'nextjs',
        '--fluid-compute',
        '--function-cpu',
        'performance_xl',
        '--node-version',
        '22.x',
        '--json'
      );
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(0);
      const payload = JSON.parse(client.stdout.getFullOutput().trim());
      expect(payload.changed).toBe(true);
      expect(payload.changedSettings).toEqual(
        expect.arrayContaining(['framework', 'fluid', 'nodeVersion'])
      );
      expect(payload.settings).toMatchObject({
        framework: 'nextjs',
        fluid: true,
        functionDefaultMemoryType: 'performance_xl',
        nodeVersion: '22.x',
      });
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:update', value: 'update' },
        { key: 'argument:name', value: '[REDACTED]' },
        { key: 'option:framework', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
        { key: 'flag:fluid-compute', value: 'TRUE' },
        { key: 'option:function-cpu', value: 'performance_xl' },
        { key: 'option:node-version', value: '22.x' },
      ]);
    });

    it('shows the API error when a node version is unsupported', async () => {
      useScope('pro');
      client.scenario.get('/v9/projects/my-project', (_req, res) => {
        res.json({
          ...defaultProject,
          id: 'prj_123',
          name: 'my-project',
          nodeVersion: '22.x',
        });
      });
      client.scenario.patch('/v9/projects/prj_123', (_req, res) => {
        res.status(400).json({
          error: {
            code: 'invalid_node_version',
            message: 'Node.js Version "99.x" is not supported.',
          },
        });
      });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--node-version',
        '99.x'
      );
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Node.js Version "99.x" is not supported.'
      );
    });

    it('redacts an invalid node version in telemetry', async () => {
      client.setArgv(
        'project',
        'update',
        'my-project',
        '--node-version',
        'abc'
      );
      await expect(project(client)).resolves.toBe(2);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:update', value: 'update' },
        { key: 'argument:name', value: '[REDACTED]' },
        { key: 'option:node-version', value: '[REDACTED]' },
      ]);
    });

    it('records the old --fluid-compute value and keeps stderr clean with --json', async () => {
      useScope('pro');
      useSettingsProject({}, body => {
        expect(body).toEqual({ resourceConfig: { fluid: true } });
      });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--fluid-compute',
        'on',
        '--json'
      );
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(0);
      expect(client.stderr.getFullOutput()).not.toContain('deprecated');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:update', value: 'update' },
        { key: 'argument:name', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
        { key: 'option:fluid-compute', value: 'on' },
      ]);
    });

    it('does not send a PATCH when the value is unchanged', async () => {
      useSettingsProject({ nodeVersion: '20.x' });
      const fetchSpy = vi.spyOn(client, 'fetch');

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--node-version',
        '20.x',
        '--json'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(
        fetchSpy.mock.calls.find(([, options]) => options?.method === 'PATCH')
      ).toBeUndefined();
      expect(JSON.parse(client.stdout.getFullOutput().trim())).toEqual({
        changed: false,
        changedSettings: [],
        projectId: 'prj_123',
        projectName: 'my-project',
        settings: { nodeVersion: '20.x' },
      });
    });
  });

  describe('plan gating', () => {
    it.each<[string, string, string]>([
      ['--build-machine', 'basic', 'Build Machine "basic"'],
      ['--build-machine', 'standard', 'Build Machine "standard"'],
      ['--build-machine', 'turbo', 'Build Machine "turbo"'],
      ['--function-cpu', 'performance', 'Function CPU "performance"'],
      ['--elastic-concurrency', 'on', 'Elastic Concurrency "on"'],
    ])('refuses %s %s on a Hobby team without sending a PATCH', async (flag, value, phrase) => {
      useScope('hobby');
      useSettingsProject({});
      const fetchSpy = vi.spyOn(client, 'fetch');

      client.setArgv('project', 'update', 'my-project', flag, value);

      await expect(project(client)).resolves.toBe(1);
      expect(
        fetchSpy.mock.calls.find(([, options]) => options?.method === 'PATCH')
      ).toBeUndefined();
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(phrase);
      expect(stderr).toContain('Pro or Enterprise plan');
      expect(stderr).toContain('buy pro');
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it('refuses a gated setting when there is no team', async () => {
      useUser();
      useSettingsProject({});
      const fetchSpy = vi.spyOn(client, 'fetch');

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--build-machine',
        'elastic'
      );

      await expect(project(client)).resolves.toBe(1);
      expect(
        fetchSpy.mock.calls.find(([, options]) => options?.method === 'PATCH')
      ).toBeUndefined();
      expect(client.stderr.getFullOutput()).toContain('Pro or Enterprise plan');
    });

    it('lists every gated setting in one message', async () => {
      useScope('hobby');
      useSettingsProject({});

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--build-machine',
        'turbo',
        '--function-cpu',
        'performance'
      );

      await expect(project(client)).resolves.toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Build Machine "turbo"');
      expect(stderr).toContain('Function CPU "performance"');
      expect(stderr).toContain('require a Pro or Enterprise plan');
    });

    it('emits a structured plan upgrade error in non-interactive mode', async () => {
      useScope('hobby');
      useSettingsProject({});
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code ?? 0}`);
      }) as () => never);
      client.nonInteractive = true;

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--build-machine',
        'turbo',
        '--non-interactive'
      );

      await expect(project(client)).rejects.toThrow('exit:1');
      const payload = JSON.parse(client.stdout.getFullOutput().trim());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'plan_upgrade_required',
        userActionRequired: true,
      });
      expect(
        payload.next.some((next: { command: string }) =>
          /buy pro/.test(next.command)
        )
      ).toBe(true);
      expect(payload.next[0].command).not.toContain('--non-interactive');
    });

    it('does not require a plan lookup when a paid setting is unchanged', async () => {
      useScope('hobby');
      useSettingsProject({
        resourceConfig: { buildMachineType: 'turbo' },
      } as Partial<Project>);
      const fetchSpy = vi.spyOn(client, 'fetch');

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--build-machine',
        'turbo',
        '--json'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput().trim()).changed).toBe(
        false
      );
      expect(
        fetchSpy.mock.calls.find(([, options]) => options?.method === 'PATCH')
      ).toBeUndefined();
    });

    it('treats unknown plans conservatively', async () => {
      useScope('oss');
      useSettingsProject({});

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--build-machine',
        'turbo'
      );

      await expect(project(client)).resolves.toBe(1);
      expect(client.stderr.getFullOutput()).toContain('Pro or Enterprise plan');
    });

    it('allows paid settings on Enterprise teams', async () => {
      useScope('enterprise');
      useSettingsProject({});

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--build-machine',
        'turbo'
      );
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(0);
    });

    it('allows paid settings on paid personal accounts', async () => {
      client.config.currentTeam = undefined;
      useUser({ billing: billing('pro') });
      useSettingsProject({});

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--function-cpu',
        'performance'
      );
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(0);
    });

    it('checks the resolved project owner instead of a different selected team', async () => {
      useScope('hobby');
      useSettingsProject({ accountId: 'team_project' });
      client.scenario.get('/teams/team_project', (_req, res) => {
        res.json({
          id: 'team_project',
          slug: 'project-team',
          name: 'Project Team',
          billing: { plan: 'pro' },
        });
      });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--build-machine',
        'turbo'
      );
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(0);
    });

    it.each<[string, string, Record<string, unknown>]>([
      [
        '--elastic-concurrency',
        'off',
        { resourceConfig: { elasticConcurrencyEnabled: false } },
      ],
      ['--fluid-compute', 'on', { resourceConfig: { fluid: true } }],
      ['--node-version', '20.x', { nodeVersion: '20.x' }],
    ])('allows ungated %s %s on a Hobby team', async (flag, value, expectedBody) => {
      let patched = false;
      useScope('hobby');
      useSettingsProject({}, body => {
        patched = true;
        expect(body).toEqual(expectedBody);
      });

      client.setArgv('project', 'update', 'my-project', flag, value);
      const exitCodePromise = project(client);

      await expect(exitCodePromise).resolves.toBe(0);
      expect(patched).toBe(true);
    });
  });

  describe('no confirmation', () => {
    function findPatch(fetchSpy: { mock: { calls: unknown[][] } }) {
      return fetchSpy.mock.calls.find(
        ([, options]) => (options as { method?: string })?.method === 'PATCH'
      );
    }

    it('applies a change in a terminal without asking', async () => {
      const currentProject = useSettingsProject({ framework: 'nextjs' });

      client.setArgv('project', 'update', 'my-project', '--framework', 'vite');

      await expect(project(client)).resolves.toBe(0);
      expect(currentProject.framework).toBe('vite');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Updated         Project Settings');
      expect(stderr).toContain('Project         my-project');
      expect(stderr).toContain('Next.js (nextjs) → Vite (vite)');
      expect(stderr).not.toContain('Update 1 setting for my-project?');
    });

    it('applies multiple changes without asking', async () => {
      useScope('pro');
      useSettingsProject({ framework: 'nextjs' });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--framework',
        'vite',
        '--node-version',
        '22.x'
      );

      await expect(project(client)).resolves.toBe(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Next.js (nextjs) → Vite (vite)');
      expect(stderr).toContain('Auto → 22.x');
      expect(stderr).not.toContain('Update 2 settings for my-project?');
    });

    it('applies a change in non-interactive mode without --yes', async () => {
      const currentProject = useSettingsProject({ buildCommand: 'pnpm build' });
      client.nonInteractive = true;

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--build-command',
        'pnpm build && echo done',
        '--non-interactive'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(currentProject.buildCommand).toBe('pnpm build && echo done');
      const result = JSON.parse(client.stdout.getFullOutput().trim());
      expect(result).toMatchObject({
        changed: true,
        changedSettings: ['buildCommand'],
      });
      expect(result).not.toHaveProperty('warnings');
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('applies a change without --yes when stdin is not a TTY', async () => {
      const currentProject = useSettingsProject({ framework: 'nextjs' });
      client.stdin.isTTY = false;

      client.setArgv('project', 'update', 'my-project', '--framework', 'vite');

      await expect(project(client)).resolves.toBe(0);
      expect(currentProject.framework).toBe('vite');
      expect(client.stderr.getFullOutput()).not.toContain(
        'Confirmation required'
      );
    });

    const yesDeprecation =
      '--yes is deprecated for this command and has no effect. Remove it.';

    it.each([
      ['--yes'],
      ['-y'],
    ])('still accepts %s in a TTY, and warns that it has no effect', async flag => {
      const currentProject = useSettingsProject({ framework: 'nextjs' });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--framework',
        'vite',
        flag
      );

      await expect(project(client)).resolves.toBe(0);
      expect(currentProject.framework).toBe('vite');
      const stderr = client.stderr.getFullOutput();
      const warning = `${flag} is deprecated for this command and has no effect. Remove it.`;
      expect(stderr).toContain(warning);
      expect(stderr.split(warning)).toHaveLength(2);
    });

    it('still accepts --yes when stdin is not a TTY, with the warning', async () => {
      const currentProject = useSettingsProject({ framework: 'nextjs' });
      client.stdin.isTTY = false;

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--framework',
        'vite',
        '--yes'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(currentProject.framework).toBe('vite');
      expect(client.stderr.getFullOutput()).toContain(yesDeprecation);
    });

    it('puts the --yes deprecation in the JSON warnings, not on stderr', async () => {
      useSettingsProject({ framework: 'nextjs' });
      client.nonInteractive = true;

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--framework',
        'vite',
        '--non-interactive',
        '--yes'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput().trim())).toEqual(
        expect.objectContaining({
          changed: true,
          changedSettings: ['framework'],
          settings: { framework: 'vite' },
          warnings: [{ reason: 'deprecated', message: yesDeprecation }],
        })
      );
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('still records --yes in telemetry', async () => {
      useSettingsProject({ framework: 'nextjs' });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--framework',
        'vite',
        '--yes'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(
        client.telemetryEventStore.readonlyEvents.map(({ key, value }) => ({
          key,
          value,
        }))
      ).toContainEqual({ key: 'flag:yes', value: 'TRUE' });
    });

    it('changes the build machine in a terminal without a charge warning', async () => {
      let patchBody: unknown;
      useScope('pro');
      useSettingsProject({}, body => {
        patchBody = body;
      });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--build-machine',
        'turbo'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(patchBody).toEqual({
        resourceConfig: { buildMachineType: 'turbo' },
      });
      const stderr = client.stderr.getFullOutput();
      expect(stderr).not.toContain('Update 1 setting for my-project?');
      expect(stderr).not.toContain('affect your Vercel charges');
    });

    it.each<[string[], string, Record<string, unknown>]>([
      [
        ['--function-cpu', 'performance'],
        'functionDefaultMemoryType',
        { resourceConfig: { functionDefaultMemoryType: 'performance' } },
      ],
      [
        ['--build-machine', 'turbo'],
        'buildMachineType',
        { resourceConfig: { buildMachineType: 'turbo' } },
      ],
      [
        ['--elastic-concurrency'],
        'elasticConcurrencyEnabled',
        { resourceConfig: { elasticConcurrencyEnabled: true } },
      ],
    ])('lets an agent set %s without --yes or a terminal', async (args, key, expectedBody) => {
      let patchBody: unknown;
      useScope('pro');
      useSettingsProject({}, body => {
        patchBody = body;
      });
      client.nonInteractive = true;
      client.stdin.isTTY = false;

      client.setArgv(
        'project',
        'update',
        'my-project',
        ...args,
        '--non-interactive'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(patchBody).toEqual(expectedBody);
      const payload = JSON.parse(client.stdout.getFullOutput().trim());
      expect(payload).toMatchObject({
        changed: true,
        changedSettings: [key],
      });
      expect(payload.reason).toBeUndefined();
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('lowers the function CPU tier without a TTY', async () => {
      let patchBody: unknown;
      useScope('pro');
      useSettingsProject(
        {
          resourceConfig: { functionDefaultMemoryType: 'performance' },
        } as Partial<Project>,
        body => {
          patchBody = body;
        }
      );
      client.stdin.isTTY = false;

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--function-cpu',
        'standard'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(patchBody).toEqual({
        resourceConfig: { functionDefaultMemoryType: 'standard' },
      });
      expect(client.stderr.getFullOutput()).not.toContain(
        'interactive terminal'
      );
    });

    it('sends no PATCH when nothing changed', async () => {
      useSettingsProject({ framework: 'vite' });
      const fetchSpy = vi.spyOn(client, 'fetch');

      client.setArgv('project', 'update', 'my-project', '--framework', 'vite');

      await expect(project(client)).resolves.toBe(0);
      expect(findPatch(fetchSpy)).toBeUndefined();
      expect(client.stderr.getFullOutput()).toContain('Unchanged');
    });
  });

  describe('--ignore-command', () => {
    it('sets the Ignore Command in one PATCH', async () => {
      const { currentProject, requests } = useGitProject();

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--ignore-command',
        'git diff --quiet HEAD^ HEAD ./'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toEqual([
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123',
          body: {
            commandForIgnoringBuildStep: 'git diff --quiet HEAD^ HEAD ./',
          },
        },
      ]);
      expect(currentProject.commandForIgnoringBuildStep).toBe(
        'git diff --quiet HEAD^ HEAD ./'
      );
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Updated         Project Settings');
      expect(stderr).toContain(
        'Ignore Command  Auto → git diff --quiet HEAD^ HEAD ./'
      );
      expect(client.stdout.getFullOutput()).toBe('');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:update', value: 'update' },
        { key: 'argument:name', value: '[REDACTED]' },
        { key: 'option:ignore-command', value: '[REDACTED]' },
      ]);
    });

    it('returns the command in the JSON result', async () => {
      useGitProject({ commandForIgnoringBuildStep: 'exit 1' });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--ignore-command',
        'npx turbo-ignore',
        '--json'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput().trim())).toEqual({
        changed: true,
        changedSettings: ['commandForIgnoringBuildStep'],
        projectId: 'prj_123',
        projectName: 'my-project',
        settings: { commandForIgnoringBuildStep: 'npx turbo-ignore' },
      });
    });

    it('resets the command with --auto-detect ignore-command', async () => {
      const { requests } = useGitProject({
        commandForIgnoringBuildStep: 'npx turbo-ignore',
      });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--auto-detect',
        'ignore-command'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toEqual([
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123',
          body: { commandForIgnoringBuildStep: null },
        },
      ]);
      expect(client.stderr.getFullOutput()).toContain(
        'Ignore Command  npx turbo-ignore → Auto'
      );
    });

    it('rejects --ignore-command with --auto-detect ignore-command before any request', async () => {
      const fetchSpy = vi.spyOn(client, 'fetch');

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--ignore-command',
        'npx turbo-ignore',
        '--auto-detect',
        'ignore-command'
      );

      await expect(project(client)).resolves.toBe(2);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(client.stderr.getFullOutput()).toContain(
        'Can\'t use "--ignore-command" and "--auto-detect ignore-command" together. Choose one.'
      );
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it('rejects a command that is too long before any request', async () => {
      const fetchSpy = vi.spyOn(client, 'fetch');

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--ignore-command',
        'x'.repeat(257)
      );

      await expect(project(client)).resolves.toBe(2);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(client.stderr.getFullOutput()).toContain(
        'Ignore Command must be 256 characters or fewer'
      );
    });

    it('lists ignore-command as an auto-detect setting', async () => {
      client.setArgv('project', 'update', 'my-project', '--auto-detect', 'x');

      await expect(project(client)).resolves.toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        'Accepted settings: build-command, dev-command, install-command, output-directory, root-directory, ignore-command.'
      );
    });

    it('sends no request when the command is unchanged', async () => {
      const { requests } = useGitProject({
        commandForIgnoringBuildStep: 'npx turbo-ignore',
      });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--ignore-command',
        'npx turbo-ignore',
        '--json'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput().trim())).toEqual({
        changed: false,
        changedSettings: [],
        projectId: 'prj_123',
        projectName: 'my-project',
        settings: { commandForIgnoringBuildStep: 'npx turbo-ignore' },
      });
    });

    it('removes control characters from the previous command', async () => {
      useGitProject({ commandForIgnoringBuildStep: 'exit\u0007 1' });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--auto-detect',
        'ignore-command'
      );

      await expect(project(client)).resolves.toBe(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Ignore Command  exit 1 → Auto');
      expect(stderr).not.toContain('\u0007');
    });

    it.each<[string, string]>([
      ['an empty value', ''],
      ['only spaces', '   '],
    ])('rejects %s before any request', async (_name, value) => {
      const fetchSpy = vi.spyOn(client, 'fetch');

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--ignore-command',
        value
      );

      await expect(project(client)).resolves.toBe(2);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(client.stderr.getFullOutput()).toContain(
        "Ignore Command can't be empty. Use --auto-detect ignore-command to reset it."
      );
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it('reads a stored empty command as unset', async () => {
      const { requests } = useGitProject({ commandForIgnoringBuildStep: '' });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--auto-detect',
        'ignore-command'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toEqual([]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Unchanged       Project Settings');
      expect(stderr).toContain('Ignore Command  Auto');
      expect(stderr).not.toContain('""');
    });

    it('returns a stored empty command as null in the JSON result', async () => {
      const { requests } = useGitProject({ commandForIgnoringBuildStep: '' });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--auto-detect',
        'ignore-command',
        '--json'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput().trim())).toEqual({
        changed: false,
        changedSettings: [],
        projectId: 'prj_123',
        projectName: 'my-project',
        settings: { commandForIgnoringBuildStep: null },
      });
    });
  });

  describe('--source-files-outside-root-directory', () => {
    it('turns the setting off with the --no- form', async () => {
      const { currentProject, requests } = useGitProject();

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--no-source-files-outside-root-directory'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toEqual([
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123',
          body: { sourceFilesOutsideRootDirectory: false },
        },
      ]);
      expect(currentProject.sourceFilesOutsideRootDirectory).toBe(false);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Updated         Project Settings');
      expect(stderr).toContain('Source Files Outside Root Directory on → off');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:update', value: 'update' },
        { key: 'argument:name', value: '[REDACTED]' },
        { key: 'flag:no-source-files-outside-root-directory', value: 'TRUE' },
      ]);
    });

    it('turns the setting on', async () => {
      const { requests } = useGitProject({
        sourceFilesOutsideRootDirectory: false,
      });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--source-files-outside-root-directory'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toEqual([
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123',
          body: { sourceFilesOutsideRootDirectory: true },
        },
      ]);
      expect(client.stderr.getFullOutput()).toContain(
        'Source Files Outside Root Directory off → on'
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:update', value: 'update' },
        { key: 'argument:name', value: '[REDACTED]' },
        { key: 'flag:source-files-outside-root-directory', value: 'TRUE' },
      ]);
    });

    it('returns the setting in the JSON result', async () => {
      useGitProject();

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--no-source-files-outside-root-directory',
        '--json'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput().trim())).toEqual({
        changed: true,
        changedSettings: ['sourceFilesOutsideRootDirectory'],
        projectId: 'prj_123',
        projectName: 'my-project',
        settings: { sourceFilesOutsideRootDirectory: false },
      });
    });

    it('rejects both forms together before any request', async () => {
      const fetchSpy = vi.spyOn(client, 'fetch');

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--source-files-outside-root-directory',
        '--no-source-files-outside-root-directory'
      );

      await expect(project(client)).resolves.toBe(2);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(client.stderr.getFullOutput()).toContain(
        "Can't use --source-files-outside-root-directory with --no-source-files-outside-root-directory."
      );
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it.each<[string, Partial<Project>, boolean]>([
      // An unset value means on.
      ['--source-files-outside-root-directory', {}, true],
      [
        '--source-files-outside-root-directory',
        { sourceFilesOutsideRootDirectory: true },
        true,
      ],
      [
        '--no-source-files-outside-root-directory',
        { sourceFilesOutsideRootDirectory: false },
        false,
      ],
    ])('sends no request when %s is unchanged', async (flag, settings, value) => {
      const { requests } = useGitProject(settings);

      client.setArgv('project', 'update', 'my-project', flag, '--json');

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput().trim())).toEqual({
        changed: false,
        changedSettings: [],
        projectId: 'prj_123',
        projectName: 'my-project',
        settings: { sourceFilesOutsideRootDirectory: value },
      });
    });
  });

  describe('--git-branch', () => {
    const forbidden: MockApiError = {
      status: 403,
      error: {
        code: 'forbidden',
        message: 'You do not have permission to update this project.',
      },
    };
    const transferInProgress: MockApiError = {
      status: 409,
      error: {
        code: 'project_transfer_in_progress',
        message:
          'Cannot modify project production branch while transfer is in progress.',
      },
    };
    const serverError: MockApiError = {
      status: 500,
      error: { code: 'internal_server_error', message: 'Unexpected failure.' },
    };

    it('sets the Production Branch with its own request', async () => {
      const { currentProject, requests } = useGitProject();

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toEqual([
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123/branch',
          body: { branch: 'develop' },
        },
      ]);
      expect(currentProject.link?.productionBranch).toBe('develop');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Updated         Project Settings');
      expect(stderr).toContain('Project         my-project');
      expect(stderr).toContain('Production Branch main → develop');
      expect(client.stdout.getFullOutput()).toBe('');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:update', value: 'update' },
        { key: 'argument:name', value: '[REDACTED]' },
        { key: 'option:git-branch', value: '[REDACTED]' },
      ]);
    });

    it('returns the Production Branch in the JSON result', async () => {
      useGitProject();

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop',
        '--json'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput().trim())).toEqual({
        changed: true,
        changedSettings: ['productionBranch'],
        projectId: 'prj_123',
        projectName: 'my-project',
        settings: { productionBranch: 'develop' },
      });
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('trims the branch name', async () => {
      const { requests } = useGitProject();

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        '  release/2026  '
      );

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toEqual([
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123/branch',
          body: { branch: 'release/2026' },
        },
      ]);
    });

    it('accepts a branch name of 250 characters', async () => {
      const { requests } = useGitProject();
      const branch = 'b'.repeat(250);

      client.setArgv('project', 'update', 'my-project', '--git-branch', branch);

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toEqual([
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123/branch',
          body: { branch },
        },
      ]);
    });

    it.each<[string, string, string]>([
      ['an empty value', '', "Production Branch can't be empty."],
      ['only spaces', '   ', "Production Branch can't be empty."],
      [
        'more than 250 characters',
        'b'.repeat(251),
        'Production Branch must be 250 characters or fewer.',
      ],
    ])('rejects %s before any request', async (_name, value, message) => {
      const fetchSpy = vi.spyOn(client, 'fetch');

      client.setArgv('project', 'update', 'my-project', '--git-branch', value);

      await expect(project(client)).resolves.toBe(2);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(client.stderr.getFullOutput()).toContain(message);
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it.each<[string, string]>([
      ['a space', 'my branch'],
      ['a tab', 'my\tbranch'],
      ['a line break', 'main\nother'],
      ['a no-break space', 'my\u00a0branch'],
      ['a C0 control character', 'feat\u0007ure'],
      ['an escape sequence', 'feat\u001b[31mure'],
      ['DEL', 'feat\u007fure'],
      ['a C1 control character', 'feat\u009bure'],
      ['a zero-width space', 'feat\u200bure'],
      ['a bidirectional override', 'feat\u202eure'],
      ['a byte order mark', 'feat\ufeffure'],
      ['a tilde', 'main~1'],
      ['a caret', 'main^'],
      ['a colon', 'origin:main'],
      ['a question mark', 'main?'],
      ['an asterisk', 'release/*'],
      ['an opening bracket', 'release[1]'],
      ['a backslash', 'release\\1'],
      ['two dots', 'main..develop'],
      ['the sequence @{', 'main@{1}'],
      ['a leading dash', '-main'],
      ['a leading slash', '/main'],
      ['a trailing slash', 'main/'],
      ['a trailing dot', 'main.'],
      ['a trailing .lock', 'main.lock'],
    ])('rejects a branch name with %s before any request', async (_name, value) => {
      const fetchSpy = vi.spyOn(client, 'fetch');

      // Only the `=` form passes a value that starts with a dash.
      client.setArgv(
        'project',
        'update',
        'my-project',
        ...(value.startsWith('-')
          ? [`--git-branch=${value}`]
          : ['--git-branch', value])
      );

      await expect(project(client)).resolves.toBe(2);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(client.stderr.getFullOutput()).toContain(
        'Production Branch must be a valid Git branch name, with no spaces or invisible characters.'
      );
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it.each([
      'main',
      'feature/login',
      'release-1.2',
      'user@fix',
      'v1.lock.2',
      'a.b/c_d',
      'ünïcödé',
    ])('accepts the branch name %s', name => {
      expect(isValidGitBranchName(name)).toBe(true);
      expect(parseProductionBranch(name)).toEqual({ ok: true, value: name });
    });

    // Each value but the first one passes the checks that come before the
    // one that rejects it, so each check reads a value of full length.
    it.each<[string, string, boolean]>([
      ['a space at the end', `${'a'.repeat(1_000_000)} b`, false],
      ['two dots at the end', `${'a.b'.repeat(333_333)}..`, false],
      ['@{ at the end', `${'@a{'.repeat(333_333)}@{`, false],
      ['a trailing slash', `${'a/b'.repeat(333_333)}/`, false],
      ['a trailing dot', `${'a.b'.repeat(333_333)}.`, false],
      ['a trailing .lock', `${'.locka'.repeat(166_666)}.lock`, false],
      ['no invalid part', 'a.lock/b@c-'.repeat(90_909), true],
    ])('checks a name of 1,000,000 characters with %s in linear time', (_name, value, expected) => {
      const start = performance.now();
      const valid = isValidGitBranchName(value);
      const elapsed = performance.now() - start;

      expect(valid).toBe(expected);
      expect(elapsed).toBeLessThan(250);
    });

    it('rejects a value of 1,000,000 characters before any request', async () => {
      const fetchSpy = vi.spyOn(client, 'fetch');
      const value = `${'a b'.repeat(333_333)}~`;

      client.setArgv('project', 'update', 'my-project', '--git-branch', value);

      await expect(project(client)).resolves.toBe(2);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(client.stderr.getFullOutput()).toContain(
        'Production Branch must be 250 characters or fewer.'
      );
    });

    it('fails without a request when the project has no Git repository', async () => {
      const { requests } = useGitProject({ link: undefined });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop',
        '--root-directory',
        'apps/web'
      );

      await expect(project(client)).resolves.toBe(1);
      expect(requests).toEqual([]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "Can't set the Production Branch. The project has no connected Git repository."
      );
      expect(stderr).toContain('Project         my-project');
      // The recovery names the project from the command line.
      expect(stderr).toContain(
        'Connect a Git repository:\n    vercel git connect --project my-project\n'
      );
      expect(stderr).not.toContain('Updated');
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it('quotes a project argument that the shell reads in the recovery', async () => {
      const { requests } = useGitProject({
        name: 'my project',
        link: undefined,
      });

      client.setArgv(
        'project',
        'update',
        'my project',
        '--git-branch',
        'develop'
      );

      await expect(project(client)).resolves.toBe(1);
      expect(requests).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        "    vercel git connect --project 'my project'\n"
      );
    });

    it('keeps `git connect` without --project for the linked project', async () => {
      const team = useTeam('team_linked');
      useUser();
      useProject({
        ...defaultProject,
        id: 'prj_linked',
        name: 'linked-project',
        accountId: team.id,
        link: undefined,
      });
      const cwd = setupTmpDir();
      await outputFile(
        join(cwd, '.vercel', 'project.json'),
        JSON.stringify({ orgId: team.id, projectId: 'prj_linked' })
      );
      client.cwd = cwd;
      const fetchSpy = vi.spyOn(client, 'fetch');

      client.setArgv('project', 'update', '--git-branch', 'develop');

      await expect(project(client)).resolves.toBe(1);
      expect(
        fetchSpy.mock.calls.filter(([, options]) => options?.method === 'PATCH')
      ).toEqual([]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Project         linked-project');
      expect(stderr).toContain(
        'Connect a Git repository:\n    vercel git connect\n'
      );
      expect(stderr).not.toContain('--project');
    });

    it('sends no request when the Production Branch is unchanged', async () => {
      const { requests } = useGitProject();

      client.setArgv('project', 'update', 'my-project', '--git-branch', 'main');

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toEqual([]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Unchanged       Project Settings');
      expect(stderr).toContain('Production Branch main');
      expect(stderr).not.toContain('→');
    });

    it('reports an unchanged Production Branch as JSON', async () => {
      const { requests } = useGitProject();

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'main',
        '--json'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput().trim())).toEqual({
        changed: false,
        changedSettings: [],
        projectId: 'prj_123',
        projectName: 'my-project',
        settings: { productionBranch: 'main' },
      });
    });

    it('removes control characters from the previous branch name', async () => {
      useGitProject({ link: { ...gitLink, productionBranch: 'ma\u0007in' } });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop'
      );

      await expect(project(client)).resolves.toBe(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Production Branch main → develop');
      expect(stderr).not.toContain('\u0007');
    });

    it.each<[string, string, string, boolean]>([
      [
        'git_branch_not_found',
        'Branch "develop" not found in the connected Git repository.',
        "Couldn't find Git branch develop in the connected Git repository.",
        false,
      ],
      [
        'branch_used_for_env_variable',
        'Cannot set Git branch "develop" as Production Branch, because it\'s used for Preview Environment Variable "API_URL".',
        "Can't set the Production Branch to develop. A Preview environment variable uses this Git branch.",
        true,
      ],
      [
        'branch_used_for_domain',
        'Cannot set Git branch "develop" as Production Branch, because it\'s used for Preview Domain "staging.example.com".',
        "Can't set the Production Branch to develop. A Preview domain uses this Git branch.",
        true,
      ],
    ])('writes CLI copy for the %s error and sends no settings PATCH', async (code, apiMessage, headline, showsApiMessage) => {
      const { requests } = useGitProject(
        {},
        { branchError: { status: 400, error: { code, message: apiMessage } } }
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop',
        '--root-directory',
        'apps/web'
      );

      await expect(project(client)).resolves.toBe(1);
      expect(requests).toEqual([
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123/branch',
          body: { branch: 'develop' },
        },
      ]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(`${chars.fatal} ${headline}`);
      expect(stderr).toContain('Project         my-project');
      expect(stderr).toContain('Nothing was changed.');
      if (showsApiMessage) {
        expect(stderr).toContain(`Vercel API      ${apiMessage}`);
      } else {
        expect(stderr).not.toContain('Vercel API');
        // The API returns this code also when Vercel can't read the repository.
        expect(stderr).toContain(
          'If the branch exists, make sure that Vercel can read the Git repository.'
        );
      }
      expect(stderr).not.toContain('Updated');
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it.each<[string, MockFailure, string, string[]]>([
      [
        'a 403',
        forbidden,
        "Couldn't set the Production Branch.\n",
        [
          'Vercel API      You do not have permission to update this project.',
          'Nothing was changed. The other settings were not sent.',
        ],
      ],
      [
        'a 409',
        transferInProgress,
        "Couldn't set the Production Branch.\n",
        [
          'Vercel API      Cannot modify project production branch while transfer is in progress.',
          'Nothing was changed. The other settings were not sent.',
        ],
      ],
      [
        'a 500',
        serverError,
        "Can't confirm whether the Production Branch changed. The Vercel API returned a server error.\n",
        [
          'HTTP Status     500',
          'Run the same command again. It is safe, because an unchanged Production Branch sends no request. The other settings were not sent.',
        ],
      ],
      [
        'a network error',
        'network',
        "Can't confirm whether the Production Branch changed. The connection was reset.\n",
        [
          'Run the same command again. It is safe, because an unchanged Production Branch sends no request. The other settings were not sent.',
        ],
      ],
    ])('writes CLI copy for %s on the Production Branch request and sends no settings PATCH', async (_name, branchError, headline, lines) => {
      const { requests } = useGitProject({}, { branchError });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop',
        '--root-directory',
        'apps/web'
      );

      await expect(project(client)).resolves.toBe(1);
      expect(requests).toEqual([
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123/branch',
          body: { branch: 'develop' },
        },
      ]);
      const stderr = client.stderr.getFullOutput();
      // The headline is the whole line: it has no API text.
      expect(stderr).toContain(`${chars.fatal} ${headline}`);
      expect(stderr).toContain('Project         my-project');
      for (const line of lines) {
        expect(stderr).toContain(line);
      }
      expect(stderr).not.toContain('Updated');
      expect(stderr).not.toContain('Error:');
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it('does not say that other settings were not sent when the Production Branch is the only setting', async () => {
      useGitProject({}, { branchError: forbidden });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop'
      );

      await expect(project(client)).resolves.toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Nothing was changed.');
      expect(stderr).not.toContain('The other settings were not sent.');
    });

    it('does not say that other settings were not sent when they already have the given value', async () => {
      // The Root Directory is already `apps/web`, so it has no request.
      useGitProject({ rootDirectory: 'apps/web' }, { branchError: forbidden });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop',
        '--root-directory',
        'apps/web'
      );

      await expect(project(client)).resolves.toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Nothing was changed.');
      expect(stderr).not.toContain('The other settings were not sent.');
    });

    it('sends the Production Branch request one time when the API returns a 500', async () => {
      const { requests } = useGitProject({}, { branchError: serverError });
      // The mock client turns retries off. Use the retry rules of the real client.
      vi.spyOn(client, 'fetch').mockImplementation((url, options) =>
        Client.prototype.fetch.call(client, url, options)
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop'
      );

      await expect(project(client)).resolves.toBe(1);
      expect(requests).toHaveLength(1);
    });

    it('sends the Production Branch request before the settings PATCH', async () => {
      const { currentProject, requests } = useGitProject({
        rootDirectory: null,
      });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--root-directory',
        'apps/web',
        '--ignore-command',
        'npx turbo-ignore',
        '--no-source-files-outside-root-directory',
        '--git-branch',
        'develop'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toEqual([
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123/branch',
          body: { branch: 'develop' },
        },
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123',
          body: {
            rootDirectory: 'apps/web',
            commandForIgnoringBuildStep: 'npx turbo-ignore',
            sourceFilesOutsideRootDirectory: false,
          },
        },
      ]);
      expect(currentProject).toMatchObject({
        rootDirectory: 'apps/web',
        commandForIgnoringBuildStep: 'npx turbo-ignore',
        sourceFilesOutsideRootDirectory: false,
        link: { productionBranch: 'develop' },
      });
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Updated         Project Settings');
      expect(stderr).toContain('Root Directory  Auto → apps/web');
      expect(stderr).toContain('Ignore Command  Auto → npx turbo-ignore');
      expect(stderr).toContain('Source Files Outside Root Directory on → off');
      expect(stderr).toContain('Production Branch main → develop');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:update', value: 'update' },
        { key: 'argument:name', value: '[REDACTED]' },
        { key: 'option:root-directory', value: '[REDACTED]' },
        { key: 'option:ignore-command', value: '[REDACTED]' },
        { key: 'flag:no-source-files-outside-root-directory', value: 'TRUE' },
        { key: 'option:git-branch', value: '[REDACTED]' },
      ]);
    });

    it('reports the combined update as JSON', async () => {
      useGitProject({ rootDirectory: null });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--root-directory',
        'apps/web',
        '--git-branch',
        'develop',
        '--json'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput().trim())).toEqual({
        changed: true,
        changedSettings: ['rootDirectory', 'productionBranch'],
        projectId: 'prj_123',
        projectName: 'my-project',
        settings: { rootDirectory: 'apps/web', productionBranch: 'develop' },
      });
    });

    it('uses the project from the Production Branch request as the base for the settings PATCH', async () => {
      const { requests, getProjectReads } = useGitProject(
        {
          gitComments: { onPullRequest: true, onCommit: false },
        } as Partial<Project>,
        {
          // Another client changes the commit comments after the first read.
          beforeBranchResponse: currentProject => {
            (
              currentProject as Project & {
                gitComments: Record<string, boolean>;
              }
            ).gitComments.onCommit = true;
          },
        }
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop',
        '--no-git-pr-comments'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toEqual([
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123/branch',
          body: { branch: 'develop' },
        },
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123',
          body: { gitComments: { onPullRequest: false, onCommit: true } },
        },
      ]);
      // The Production Branch response replaces the second project read.
      expect(getProjectReads()).toBe(1);
    });

    it('says that the Production Branch was changed when the settings PATCH fails', async () => {
      const { currentProject, requests } = useGitProject(
        { rootDirectory: null },
        { patchError: forbidden }
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop',
        '--root-directory',
        'apps/web',
        '--ignore-command',
        'npx turbo-ignore'
      );

      await expect(project(client)).resolves.toBe(1);
      expect(requests.map(request => request.path)).toEqual([
        '/v9/projects/prj_123/branch',
        '/v9/projects/prj_123',
      ]);
      expect(currentProject.link?.productionBranch).toBe('develop');
      expect(currentProject.rootDirectory).toBeNull();
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        `${chars.fatal} Updated 1 of 3 project settings. 2 failed. The Production Branch was already changed to develop.`
      );
      expect(stderr).toContain('Project         my-project');
      expect(stderr).toContain('Production Branch main → develop');
      expect(stderr).toContain(
        'Not Updated     Root Directory, Ignore Command'
      );
      expect(stderr).toContain(
        'Vercel API      You do not have permission to update this project.'
      );
      expect(stderr).toContain('The Production Branch stays develop.');
      expect(stderr).not.toContain('✓');
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it('says that the Production Branch was changed when a setting is no longer valid', async () => {
      const { requests } = useGitProject(
        { sandbox: { region: 'iad1' } },
        {
          // Another client removes the primary region after the first read.
          beforeBranchResponse: currentProject => {
            currentProject.sandbox = {};
          },
        }
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop',
        '--sandbox-failover-regions',
        'sfo1'
      );

      await expect(project(client)).resolves.toBe(1);
      expect(requests.map(request => request.path)).toEqual([
        '/v9/projects/prj_123/branch',
      ]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        `${chars.fatal} Updated 1 of 2 project settings. 1 failed. The Production Branch was already changed to develop.`
      );
      expect(stderr).toContain('Not Updated     Failover');
      expect(stderr).toContain(
        'Cause           Sandbox region is required when failover regions are specified.'
      );
    });

    it('applies no paid plan check to the three settings', async () => {
      useScope('hobby');
      const { requests } = useGitProject({ rootDirectory: null });
      const fetchSpy = vi.spyOn(client, 'fetch');

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--ignore-command',
        'npx turbo-ignore',
        '--no-source-files-outside-root-directory',
        '--git-branch',
        'develop'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toHaveLength(2);
      expect(
        fetchSpy.mock.calls.filter(([url]) => String(url).includes('/teams'))
      ).toEqual([]);
    });

    it.each<[string, MockFailure, string]>([
      ['a 500', serverError, 'HTTP Status     500'],
      [
        'a network error',
        'network',
        'Cause           The connection was reset.',
      ],
    ])('does not count the settings as failed when the settings PATCH gets %s', async (_name, patchError, causeRow) => {
      const { currentProject, requests } = useGitProject(
        { rootDirectory: null },
        { patchError }
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop',
        '--root-directory',
        'apps/web',
        '--ignore-command',
        'npx turbo-ignore'
      );

      await expect(project(client)).resolves.toBe(1);
      expect(requests.map(request => request.path)).toEqual([
        '/v9/projects/prj_123/branch',
        '/v9/projects/prj_123',
      ]);
      expect(currentProject.link?.productionBranch).toBe('develop');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        `${chars.fatal} Updated 1 of 3 project settings. 2 unknown. The Production Branch was already changed to develop.\n`
      );
      expect(stderr).toContain('Production Branch main → develop');
      expect(stderr).toContain(
        'Not Confirmed   Root Directory, Ignore Command'
      );
      expect(stderr).toContain(causeRow);
      expect(stderr).toContain(
        'Run the same command again. It is safe, because the command sends only the settings that still differ.'
      );
      expect(stderr).not.toContain('failed');
      expect(stderr).not.toContain('Not Updated');
      expect(stderr).not.toContain('✓');
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it('sends the team of the project with the Production Branch request', async () => {
      useScope('pro');
      const { requests } = useGitProject({ accountId: 'team_project' });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop',
        '--root-directory',
        'apps/web'
      );

      await expect(project(client)).resolves.toBe(0);
      // The team in the client config is `team_scope`.
      expect(requests).toEqual([
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123/branch',
          body: { branch: 'develop' },
          query: { teamId: 'team_project' },
        },
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123',
          body: { rootDirectory: 'apps/web' },
          query: { teamId: 'team_project' },
        },
      ]);
    });

    it('sends only the settings PATCH when the Production Branch is unchanged', async () => {
      const { requests } = useGitProject({ rootDirectory: null });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'main',
        '--root-directory',
        'apps/web',
        '--json'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toEqual([
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123',
          body: { rootDirectory: 'apps/web' },
        },
      ]);
      expect(JSON.parse(client.stdout.getFullOutput().trim())).toEqual({
        changed: true,
        changedSettings: ['rootDirectory'],
        projectId: 'prj_123',
        projectName: 'my-project',
        settings: { rootDirectory: 'apps/web', productionBranch: 'main' },
      });
    });

    it('shows None for a Git repository that has no Production Branch', async () => {
      const { productionBranch: _productionBranch, ...linkWithoutBranch } =
        gitLink;
      const { requests } = useGitProject({ link: linkWithoutBranch });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toEqual([
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123/branch',
          body: { branch: 'develop' },
        },
      ]);
      expect(client.stderr.getFullOutput()).toContain(
        'Production Branch None → develop'
      );
    });

    it('reads the project again when the Production Branch response has no project', async () => {
      const { requests, getProjectReads } = useGitProject(
        {
          gitComments: { onPullRequest: true, onCommit: false },
        } as Partial<Project>,
        {
          branchResponse: {},
          // Another client changes the commit comments after the first read.
          beforeBranchResponse: currentProject => {
            (
              currentProject as Project & {
                gitComments: Record<string, boolean>;
              }
            ).gitComments.onCommit = true;
          },
        }
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop',
        '--no-git-pr-comments'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(getProjectReads()).toBe(2);
      expect(requests).toEqual([
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123/branch',
          body: { branch: 'develop' },
        },
        {
          method: 'PATCH',
          path: '/v9/projects/prj_123',
          body: { gitComments: { onPullRequest: false, onCommit: true } },
        },
      ]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Updated         Project Settings');
      expect(stderr).toContain('Project         my-project');
      expect(stderr).toContain('Production Branch main → develop');
    });

    it('prints the result when only the Production Branch changed and the second read fails', async () => {
      const { requests } = useGitProject(
        {},
        { branchResponse: {}, readErrorAfterBranch: serverError }
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop'
      );

      await expect(project(client)).resolves.toBe(0);
      expect(requests).toHaveLength(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Updated         Project Settings');
      expect(stderr).toContain('Production Branch main → develop');
    });

    it('sends no settings PATCH when the second read fails, and says that the Production Branch was changed', async () => {
      const { requests } = useGitProject(
        { rootDirectory: null },
        { branchResponse: {}, readErrorAfterBranch: serverError }
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop',
        '--root-directory',
        'apps/web'
      );

      await expect(project(client)).resolves.toBe(1);
      expect(requests.map(request => request.path)).toEqual([
        '/v9/projects/prj_123/branch',
      ]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        `${chars.fatal} Updated 1 of 2 project settings. 1 failed. The Production Branch was already changed to develop.\n`
      );
      expect(stderr).toContain('Production Branch main → develop');
      expect(stderr).toContain('Not Updated     Root Directory');
      expect(stderr).toContain('HTTP Status     500');
    });

    it('reports a network error when the Production Branch request is not sent', async () => {
      const { requests } = useGitProject();
      rejectRequests(url => url.endsWith('/branch'), connectionRefused);

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop',
        '--root-directory',
        'apps/web'
      );

      await expect(project(client)).resolves.toBe(1);
      expect(requests).toEqual([]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        `${chars.fatal} Couldn't reach ${new URL(client.apiUrl).host}. The connection was refused.\n`
      );
      expect(stderr).toContain('Project         my-project');
      expect(stderr).toContain(
        'Nothing was changed. The other settings were not sent. Check your network connection and proxy settings, then run the same command again.'
      );
      expect(stderr).not.toContain("Can't confirm");
      expect(stderr).not.toContain('Updated');
    });

    it('counts the settings as failed when the settings PATCH is not sent', async () => {
      const { currentProject, requests } = useGitProject({
        rootDirectory: null,
      });
      rejectRequests(
        (url, method) => method === 'PATCH' && !url.endsWith('/branch'),
        connectionRefused
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop',
        '--root-directory',
        'apps/web'
      );

      await expect(project(client)).resolves.toBe(1);
      expect(requests.map(request => request.path)).toEqual([
        '/v9/projects/prj_123/branch',
      ]);
      expect(currentProject.link?.productionBranch).toBe('develop');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        `${chars.fatal} Updated 1 of 2 project settings. 1 failed. The Production Branch was already changed to develop.\n`
      );
      expect(stderr).toContain('Not Updated     Root Directory');
      expect(stderr).toContain('Cause           The connection was refused.');
      expect(stderr).toContain(
        'Correct the cause, then run the same command again. The Production Branch stays develop.'
      );
      expect(stderr).not.toContain('unknown');
      expect(stderr).not.toContain('Not Confirmed');
    });

    it('sends the settings PATCH one time after the Production Branch request when the API returns a 500', async () => {
      // A retry hides what the first attempt did: a 500 and then a 4xx reads
      // as "failed", although the first attempt can have applied the settings.
      const { requests } = useGitProject(
        { rootDirectory: null },
        { patchError: serverError }
      );
      // The mock client turns retries off. Use the retry rules of the real client.
      vi.spyOn(client, 'fetch').mockImplementation((url, options) =>
        Client.prototype.fetch.call(client, url, options)
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop',
        '--root-directory',
        'apps/web'
      );

      await expect(project(client)).resolves.toBe(1);
      expect(requests.map(request => request.path)).toEqual([
        '/v9/projects/prj_123/branch',
        '/v9/projects/prj_123',
      ]);
      expect(client.stderr.getFullOutput()).toContain('1 unknown.');
    });

    it('shows the HTTP status for a 4xx response with no body on the Production Branch request', async () => {
      useGitProject({}, { branchError: { status: 422 } });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop'
      );

      await expect(project(client)).resolves.toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        `${chars.fatal} Couldn't set the Production Branch.\n`
      );
      expect(stderr).toContain('HTTP Status     422');
      expect(stderr).toContain('Nothing was changed.');
      // The fixed text of the client is not from the API.
      expect(stderr).not.toContain('Vercel API');
      expect(stderr).not.toContain('Response Error');
    });

    it('shows the HTTP status for a 4xx response with no body on the settings PATCH', async () => {
      useGitProject({ rootDirectory: null }, { patchError: { status: 422 } });

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop',
        '--root-directory',
        'apps/web'
      );

      await expect(project(client)).resolves.toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('1 failed.');
      expect(stderr).toContain('Not Updated     Root Directory');
      expect(stderr).toContain('HTTP Status     422');
      expect(stderr).not.toContain('Vercel API');
      expect(stderr).not.toContain('Response Error');
    });

    it('uses the --project= form in the recovery for a project argument that starts with a dash', async () => {
      const { requests } = useGitProject({
        name: '-my-app',
        link: undefined,
      });

      // The project command reads the first `--`, and this command reads the
      // second one.
      client.setArgv(
        'project',
        'update',
        '--git-branch',
        'develop',
        '--',
        '--',
        '-my-app'
      );

      await expect(project(client)).resolves.toBe(1);
      expect(requests).toEqual([]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Project         -my-app');
      expect(stderr).toContain('    vercel git connect --project=-my-app\n');
    });

    it('sends the team of the project with the second project read', async () => {
      useScope('pro');
      const { readQueries } = useGitProject(
        { accountId: 'team_project' },
        { branchResponse: {} }
      );

      client.setArgv(
        'project',
        'update',
        'my-project',
        '--git-branch',
        'develop'
      );

      await expect(project(client)).resolves.toBe(0);
      // The first read uses the team in the client config.
      expect(readQueries).toEqual([
        { teamId: 'team_scope' },
        { teamId: 'team_project' },
      ]);
    });

    it('sends the team of the project with the read before a nested setting', async () => {
      useScope('pro');
      const { requests, readQueries } = useGitProject({
        accountId: 'team_project',
      });

      client.setArgv('project', 'update', 'my-project', '--no-git-pr-comments');

      await expect(project(client)).resolves.toBe(0);
      expect(readQueries).toEqual([
        { teamId: 'team_scope' },
        { teamId: 'team_project' },
      ]);
      expect(requests.map(request => request.query)).toEqual([
        { teamId: 'team_project' },
      ]);
    });

    describe('remote text', () => {
      const escapeSequence = '\u001b[31m';

      it('removes escape sequences from the project name in the result', async () => {
        useGitProject({ name: `my-${escapeSequence}project` });

        client.setArgv(
          'project',
          'update',
          'prj_123',
          '--git-branch',
          'develop'
        );

        await expect(project(client)).resolves.toBe(0);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain('Project         my-project');
        expect(stderr).not.toContain(escapeSequence);
      });

      it('removes escape sequences from the project name when the project has no Git repository', async () => {
        useGitProject({ name: `my-${escapeSequence}project`, link: undefined });

        client.setArgv(
          'project',
          'update',
          'prj_123',
          '--git-branch',
          'develop'
        );

        await expect(project(client)).resolves.toBe(1);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain('Project         my-project');
        expect(stderr).toContain('vercel git connect --project prj_123\n');
        expect(stderr).not.toContain(escapeSequence);
      });

      it.each<[string, MockApiError]>([
        [
          'a mapped error',
          {
            status: 400,
            error: {
              code: 'branch_used_for_domain',
              message: `Used for Preview Domain "${escapeSequence}evil.example.com".`,
            },
          },
        ],
        [
          'an error with no CLI copy',
          {
            status: 403,
            error: {
              code: 'forbidden',
              message: `Not ${escapeSequence}allowed.`,
            },
          },
        ],
      ])('removes escape sequences from the project name and the API message of %s on the Production Branch request', async (_name, branchError) => {
        useGitProject({ name: `my-${escapeSequence}project` }, { branchError });

        client.setArgv(
          'project',
          'update',
          'prj_123',
          '--git-branch',
          'develop'
        );

        await expect(project(client)).resolves.toBe(1);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain('Project         my-project');
        expect(stderr).toContain('Vercel API      ');
        expect(stderr).not.toContain(escapeSequence);
      });

      it('removes escape sequences from the project name and the API message when the settings PATCH fails', async () => {
        useGitProject(
          { name: `my-${escapeSequence}project`, rootDirectory: null },
          {
            patchError: {
              status: 403,
              error: {
                code: 'forbidden',
                message: `Not ${escapeSequence}allowed.`,
              },
            },
          }
        );

        client.setArgv(
          'project',
          'update',
          'prj_123',
          '--git-branch',
          'develop',
          '--root-directory',
          'apps/web'
        );

        await expect(project(client)).resolves.toBe(1);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain('Project         my-project');
        expect(stderr).toContain('Vercel API      Not allowed.');
        expect(stderr).not.toContain(escapeSequence);
      });

      it('removes escape sequences from the Cause row', async () => {
        useGitProject({ rootDirectory: null });
        // An error that is not from the API and not a known network failure.
        rejectRequests(
          (url, method) => method === 'PATCH' && !url.endsWith('/branch'),
          () => new Error(`socket ${escapeSequence}closed`)
        );

        client.setArgv(
          'project',
          'update',
          'my-project',
          '--git-branch',
          'develop',
          '--root-directory',
          'apps/web'
        );

        await expect(project(client)).resolves.toBe(1);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain('1 unknown.');
        expect(stderr).toContain('Cause           socket closed');
        expect(stderr).not.toContain(escapeSequence);
      });
    });

    describe('--non-interactive', () => {
      it('returns the result as JSON', async () => {
        const { requests } = useGitProject();
        client.nonInteractive = true;

        client.setArgv(
          'project',
          'update',
          'my-project',
          '--git-branch',
          'develop',
          '--no-source-files-outside-root-directory',
          '--non-interactive'
        );

        await expect(project(client)).resolves.toBe(0);
        expect(requests.map(request => request.path)).toEqual([
          '/v9/projects/prj_123/branch',
          '/v9/projects/prj_123',
        ]);
        expect(JSON.parse(client.stdout.getFullOutput().trim())).toEqual({
          changed: true,
          changedSettings: [
            'sourceFilesOutsideRootDirectory',
            'productionBranch',
          ],
          projectId: 'prj_123',
          projectName: 'my-project',
          settings: {
            sourceFilesOutsideRootDirectory: false,
            productionBranch: 'develop',
          },
        });
        expect(client.stderr.getFullOutput()).toBe('');
      });

      it('returns a JSON error for an invalid branch name', async () => {
        mockProcessExit();
        const fetchSpy = vi.spyOn(client, 'fetch');
        client.nonInteractive = true;

        client.setArgv(
          'project',
          'update',
          'my-project',
          '--git-branch',
          ' ',
          '--non-interactive'
        );

        await expect(project(client)).rejects.toThrow('exit:2');
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(JSON.parse(client.stdout.getFullOutput().trim())).toMatchObject({
          status: 'error',
          reason: 'invalid_arguments',
          message: "Production Branch can't be empty.",
        });
        expect(client.stderr.getFullOutput()).toBe('');
      });

      it('returns a JSON error when the project has no Git repository', async () => {
        mockProcessExit();
        const { requests } = useGitProject({ link: undefined });
        client.nonInteractive = true;

        client.setArgv(
          'project',
          'update',
          'my-project',
          '--git-branch',
          'develop',
          '--non-interactive'
        );

        await expect(project(client)).rejects.toThrow('exit:1');
        expect(requests).toEqual([]);
        const payload = JSON.parse(client.stdout.getFullOutput().trim());
        expect(payload).toMatchObject({
          status: 'error',
          reason: 'git_not_connected',
          message:
            "Can't set the Production Branch. The project has no connected Git repository.",
          data: { projectId: 'prj_123', projectName: 'my-project' },
        });
        // The command names the project from the command line.
        expect(payload.next).toEqual([
          {
            command:
              'vercel git connect --project my-project --non-interactive',
            when: 'Connect a Git repository',
          },
        ]);
        expect(client.stderr.getFullOutput()).toBe('');
      });

      it('returns `git connect` without --project for the linked project', async () => {
        mockProcessExit();
        const team = useTeam('team_linked');
        useUser();
        useProject({
          ...defaultProject,
          id: 'prj_linked',
          name: 'linked-project',
          accountId: team.id,
          link: undefined,
        });
        const cwd = setupTmpDir();
        await outputFile(
          join(cwd, '.vercel', 'project.json'),
          JSON.stringify({ orgId: team.id, projectId: 'prj_linked' })
        );
        client.cwd = cwd;
        client.nonInteractive = true;

        client.setArgv(
          'project',
          'update',
          '--git-branch',
          'develop',
          '--non-interactive'
        );

        await expect(project(client)).rejects.toThrow('exit:1');
        const payload = JSON.parse(client.stdout.getFullOutput().trim());
        expect(payload.reason).toBe('git_not_connected');
        expect(payload.next).toEqual([
          {
            command: 'vercel git connect --non-interactive',
            when: 'Connect a Git repository',
          },
        ]);
      });

      it('returns the reason branch_not_found when the Git branch is not found', async () => {
        mockProcessExit();
        const apiMessage =
          'Branch "develop" not found in the connected Git repository.';
        useGitProject(
          {},
          {
            branchError: {
              status: 400,
              error: { code: 'git_branch_not_found', message: apiMessage },
            },
          }
        );
        client.nonInteractive = true;

        client.setArgv(
          'project',
          'update',
          'my-project',
          '--git-branch',
          'develop',
          '--non-interactive'
        );

        await expect(project(client)).rejects.toThrow('exit:1');
        const payload = JSON.parse(client.stdout.getFullOutput().trim());
        expect(payload).toMatchObject({
          status: 'error',
          reason: 'branch_not_found',
          message:
            "Couldn't find Git branch develop in the connected Git repository.",
          data: {
            httpStatus: 400,
            code: 'git_branch_not_found',
            remoteMessage: apiMessage,
          },
        });
        expect(payload.hint).toContain(
          'make sure that Vercel can read the Git repository'
        );
      });

      const notChanged =
        'Nothing was changed. The other settings were not sent.';
      const runAgain =
        'Run the same command again. It is safe, because an unchanged Production Branch sends no request. The other settings were not sent.';

      it.each<{
        name: string;
        branchError: MockFailure;
        reason: string;
        message: string;
        data: Record<string, unknown>;
        hint: string;
        retryable: boolean | undefined;
        userActionRequired: boolean | undefined;
      }>([
        {
          name: 'a 401',
          branchError: {
            status: 401,
            error: { code: 'unauthorized', message: 'Not authorized.' },
          },
          reason: 'not_authorized',
          message: "Couldn't set the Production Branch.",
          data: {
            httpStatus: 401,
            code: 'unauthorized',
            remoteMessage: 'Not authorized.',
          },
          hint: `${notChanged} Provide valid credentials for the intended account and team, then retry.`,
          retryable: false,
          userActionRequired: true,
        },
        {
          name: 'a 403',
          branchError: forbidden,
          reason: 'forbidden',
          message: "Couldn't set the Production Branch.",
          data: {
            httpStatus: 403,
            code: 'forbidden',
            remoteMessage: 'You do not have permission to update this project.',
          },
          hint: `${notChanged} Check that the selected team is correct. If it is, ask a team owner to grant the required access. Retry only after the team or access changes.`,
          retryable: false,
          userActionRequired: true,
        },
        {
          name: 'an invalid token',
          branchError: {
            status: 403,
            error: {
              code: 'forbidden',
              message: 'Not authorized.',
              invalidToken: true,
            },
          },
          reason: 'login_required',
          message: "Couldn't set the Production Branch.",
          data: {
            httpStatus: 403,
            code: 'forbidden',
            remoteMessage: 'Not authorized.',
          },
          hint: `${notChanged} Run \`vercel login\`. It prints a URL and a code. A person opens the URL to approve the login. Or set VERCEL_TOKEN or pass --token with a valid token, then retry. Create a token at https://vercel.com/account/tokens.`,
          retryable: false,
          userActionRequired: true,
        },
        {
          name: 'a 404',
          branchError: {
            status: 404,
            error: {
              code: 'not_found',
              message: 'The project is not connected to any git repository.',
            },
          },
          reason: 'not_found',
          message: "Couldn't set the Production Branch.",
          data: {
            httpStatus: 404,
            code: 'not_found',
            remoteMessage:
              'The project is not connected to any git repository.',
          },
          hint: notChanged,
          retryable: undefined,
          userActionRequired: undefined,
        },
        {
          name: 'a 409',
          branchError: transferInProgress,
          reason: 'conflict',
          message: "Couldn't set the Production Branch.",
          data: {
            httpStatus: 409,
            code: 'project_transfer_in_progress',
            remoteMessage:
              'Cannot modify project production branch while transfer is in progress.',
          },
          hint: notChanged,
          retryable: undefined,
          userActionRequired: undefined,
        },
        {
          name: 'a 429',
          branchError: {
            status: 429,
            error: { code: 'rate_limited', message: 'Too many requests.' },
          },
          reason: 'rate_limited',
          message: "Couldn't set the Production Branch.",
          data: {
            httpStatus: 429,
            code: 'rate_limited',
            remoteMessage: 'Too many requests.',
          },
          hint: `${notChanged} The request limit was reached. Wait before trying again; no retry time was provided.`,
          retryable: true,
          userActionRequired: undefined,
        },
        {
          name: 'a 500',
          branchError: serverError,
          reason: 'unknown_outcome',
          message:
            "Can't confirm whether the Production Branch changed. The Vercel API returned a server error.",
          data: {
            httpStatus: 500,
            code: 'internal_server_error',
            remote: 'unknown',
          },
          hint: runAgain,
          retryable: false,
          userActionRequired: undefined,
        },
        {
          name: 'a connection that closed',
          branchError: 'network',
          reason: 'unknown_outcome',
          message:
            "Can't confirm whether the Production Branch changed. The connection was reset.",
          data: { cause: 'The connection was reset.', remote: 'unknown' },
          hint: runAgain,
          retryable: false,
          userActionRequired: undefined,
        },
      ])('returns a JSON error with CLI copy for $name on the Production Branch request', async ({
        branchError,
        reason,
        message,
        data,
        hint,
        retryable,
        userActionRequired,
      }) => {
        mockProcessExit();
        const { requests } = useGitProject({}, { branchError });
        client.nonInteractive = true;

        client.setArgv(
          'project',
          'update',
          'my-project',
          '--git-branch',
          'develop',
          '--root-directory',
          'apps/web',
          '--non-interactive'
        );

        await expect(project(client)).rejects.toThrow('exit:1');
        expect(requests.map(request => request.path)).toEqual([
          '/v9/projects/prj_123/branch',
        ]);
        const payload = JSON.parse(client.stdout.getFullOutput().trim());
        // `message` is equal to the CLI copy, so it has no API text.
        expect(payload).toMatchObject({ status: 'error', reason, message });
        expect(payload.data).toEqual({
          projectId: 'prj_123',
          projectName: 'my-project',
          ...data,
        });
        expect(payload.hint).toBe(hint);
        expect(payload.retryable).toBe(retryable);
        expect(payload.userActionRequired).toBe(userActionRequired);
        expect(payload.changed).toBeUndefined();
        expect(client.stderr.getFullOutput()).toBe('');
      });

      it.each<[string, MockFailure, Record<string, unknown>]>([
        [
          'a 500',
          serverError,
          { httpStatus: 500, code: 'internal_server_error' },
        ],
        [
          'a connection that closed',
          'network',
          { cause: 'The connection was reset.' },
        ],
      ])('returns unknownSettings when the settings PATCH gets %s', async (_name, patchError, data) => {
        mockProcessExit();
        const { requests } = useGitProject(
          { rootDirectory: null },
          { patchError }
        );
        client.nonInteractive = true;

        client.setArgv(
          'project',
          'update',
          'my-project',
          '--git-branch',
          'develop',
          '--root-directory',
          'apps/web',
          '--non-interactive'
        );

        await expect(project(client)).rejects.toThrow('exit:1');
        expect(requests.map(request => request.path)).toEqual([
          '/v9/projects/prj_123/branch',
          '/v9/projects/prj_123',
        ]);
        const payload = JSON.parse(client.stdout.getFullOutput().trim());
        expect(payload).toMatchObject({
          status: 'error',
          reason: 'partial_failure',
          message:
            'Updated 1 of 2 project settings. 1 unknown. The Production Branch was already changed to develop.',
          hint: 'Run the same command again. It is safe, because the command sends only the settings that still differ.',
          retryable: false,
        });
        // Both lists are always present. One of them is empty.
        expect(payload.data).toEqual({
          projectId: 'prj_123',
          projectName: 'my-project',
          changedSettings: ['productionBranch'],
          failedSettings: [],
          unknownSettings: ['rootDirectory'],
          settings: { productionBranch: 'develop' },
          previousSettings: { productionBranch: 'main' },
          ...data,
          remote: 'unknown',
        });
        expect(client.stderr.getFullOutput()).toBe('');
      });

      it('counts the settings as failed when the settings PATCH is not sent', async () => {
        mockProcessExit();
        const { requests } = useGitProject({ rootDirectory: null });
        rejectRequests(
          (url, method) => method === 'PATCH' && !url.endsWith('/branch'),
          connectionRefused
        );
        client.nonInteractive = true;

        client.setArgv(
          'project',
          'update',
          'my-project',
          '--git-branch',
          'develop',
          '--root-directory',
          'apps/web',
          '--non-interactive'
        );

        await expect(project(client)).rejects.toThrow('exit:1');
        expect(requests.map(request => request.path)).toEqual([
          '/v9/projects/prj_123/branch',
        ]);
        const payload = JSON.parse(client.stdout.getFullOutput().trim());
        expect(payload).toMatchObject({
          status: 'error',
          reason: 'partial_failure',
          message:
            'Updated 1 of 2 project settings. 1 failed. The Production Branch was already changed to develop.',
          hint: 'Correct the cause, then run the same command again. The Production Branch stays develop.',
        });
        expect(payload.data).toEqual({
          projectId: 'prj_123',
          projectName: 'my-project',
          changedSettings: ['productionBranch'],
          failedSettings: ['rootDirectory'],
          unknownSettings: [],
          settings: { productionBranch: 'develop' },
          previousSettings: { productionBranch: 'main' },
          cause: 'The connection was refused.',
        });
      });

      it('returns a network error when the Production Branch request is not sent', async () => {
        mockProcessExit();
        const { requests } = useGitProject();
        rejectRequests(url => url.endsWith('/branch'), connectionRefused);
        client.nonInteractive = true;

        client.setArgv(
          'project',
          'update',
          'my-project',
          '--git-branch',
          'develop',
          '--root-directory',
          'apps/web',
          '--non-interactive'
        );

        await expect(project(client)).rejects.toThrow('exit:1');
        expect(requests).toEqual([]);
        const payload = JSON.parse(client.stdout.getFullOutput().trim());
        expect(payload).toMatchObject({
          status: 'error',
          reason: 'network_error',
          message: `Couldn't reach ${new URL(client.apiUrl).host}. The connection was refused.`,
          hint: 'Nothing was changed. The other settings were not sent. Check your network connection and proxy settings, then run the same command again.',
          retryable: true,
        });
        expect(payload.data).toEqual({
          projectId: 'prj_123',
          projectName: 'my-project',
          cause: 'The connection was refused.',
        });
      });

      it('returns the HTTP status and no remoteMessage for a 4xx response with no body', async () => {
        mockProcessExit();
        useGitProject({}, { branchError: { status: 422 } });
        client.nonInteractive = true;

        client.setArgv(
          'project',
          'update',
          'my-project',
          '--git-branch',
          'develop',
          '--non-interactive'
        );

        await expect(project(client)).rejects.toThrow('exit:1');
        const payload = JSON.parse(client.stdout.getFullOutput().trim());
        expect(payload).toMatchObject({
          status: 'error',
          reason: 'api_error',
          message: "Couldn't set the Production Branch.",
          hint: 'Nothing was changed.',
        });
        expect(payload.data).toEqual({
          projectId: 'prj_123',
          projectName: 'my-project',
          httpStatus: 422,
        });
      });

      it('removes escape sequences from the API error code', async () => {
        mockProcessExit();
        useGitProject(
          {},
          {
            branchError: {
              status: 400,
              error: { code: 'bad\u001b[31m_request', message: 'Not valid.' },
            },
          }
        );
        client.nonInteractive = true;

        client.setArgv(
          'project',
          'update',
          'my-project',
          '--git-branch',
          'develop',
          '--non-interactive'
        );

        await expect(project(client)).rejects.toThrow('exit:1');
        const payload = JSON.parse(client.stdout.getFullOutput().trim());
        expect(payload.data).toEqual({
          projectId: 'prj_123',
          projectName: 'my-project',
          httpStatus: 400,
          code: 'bad_request',
          remoteMessage: 'Not valid.',
        });
      });

      it('returns a JSON error with the API message in data for a mapped API error', async () => {
        mockProcessExit();
        const apiMessage =
          'Cannot set Git branch "develop" as Production Branch, because it\'s used for Preview Domain "staging.example.com".';
        const { requests } = useGitProject(
          {},
          {
            branchError: {
              status: 400,
              error: { code: 'branch_used_for_domain', message: apiMessage },
            },
          }
        );
        client.nonInteractive = true;

        client.setArgv(
          'project',
          'update',
          'my-project',
          '--git-branch',
          'develop',
          '--root-directory',
          'apps/web',
          '--non-interactive'
        );

        await expect(project(client)).rejects.toThrow('exit:1');
        expect(requests.map(request => request.path)).toEqual([
          '/v9/projects/prj_123/branch',
        ]);
        const payload = JSON.parse(client.stdout.getFullOutput().trim());
        expect(payload).toMatchObject({
          status: 'error',
          reason: 'branch_used_for_domain',
          message:
            "Can't set the Production Branch to develop. A Preview domain uses this Git branch.",
          hint: 'Nothing was changed. Remove the Git branch from each domain that uses it, or pass a different branch.',
          data: {
            projectId: 'prj_123',
            projectName: 'my-project',
            httpStatus: 400,
            code: 'branch_used_for_domain',
            remoteMessage: apiMessage,
          },
        });
        expect(payload.message).not.toContain('staging.example.com');
        expect(client.stderr.getFullOutput()).toBe('');
      });

      it('returns a JSON error that says the Production Branch was changed when the settings PATCH fails', async () => {
        mockProcessExit();
        const { requests } = useGitProject(
          { rootDirectory: null },
          { patchError: forbidden }
        );
        client.nonInteractive = true;

        client.setArgv(
          'project',
          'update',
          'my-project',
          '--git-branch',
          'develop',
          '--root-directory',
          'apps/web',
          '--ignore-command',
          'npx turbo-ignore',
          '--non-interactive'
        );

        await expect(project(client)).rejects.toThrow('exit:1');
        expect(requests.map(request => request.path)).toEqual([
          '/v9/projects/prj_123/branch',
          '/v9/projects/prj_123',
        ]);
        const payload = JSON.parse(client.stdout.getFullOutput().trim());
        expect(payload).toMatchObject({
          status: 'error',
          reason: 'partial_failure',
          message:
            'Updated 1 of 3 project settings. 2 failed. The Production Branch was already changed to develop.',
          data: {
            projectId: 'prj_123',
            projectName: 'my-project',
            changedSettings: ['productionBranch'],
            failedSettings: ['rootDirectory', 'commandForIgnoringBuildStep'],
            unknownSettings: [],
            settings: { productionBranch: 'develop' },
            previousSettings: { productionBranch: 'main' },
            httpStatus: 403,
            code: 'forbidden',
            remoteMessage: 'You do not have permission to update this project.',
          },
        });
        expect(payload.hint).toContain('The Production Branch stays develop.');
        expect(payload.data.remote).toBeUndefined();
        expect(payload.changed).toBeUndefined();
        expect(client.stderr.getFullOutput()).toBe('');
      });
    });
  });
});
