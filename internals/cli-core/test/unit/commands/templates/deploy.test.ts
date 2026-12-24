import { Separator } from '@inquirer/select';
import output from '../../../../src/output-manager';
import { createHash } from 'node:crypto';
import { deploymentConfigSchema } from '../../../../src/commands/templates/config';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Client from '../../../../src/util/client';
import { deployTemplate } from '../../../../src/commands/templates/deploy';
import { template } from './fixture';
import { PromptCanceledError } from '../../../../src/util/input/prompt-cancellation';
import { InvalidToken } from '../../../../src/util/errors-ts';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  scope: vi.fn(),
  selectOrg: vi.fn(),
  global: vi.fn(),
  resources: vi.fn(),
  microfrontends: vi.fn(),
  provision: vi.fn(),
  connect: vi.fn(),
  resource: vi.fn(),
  groups: vi.fn(),
  browser: vi.fn(),
  browserResult: vi.fn(),
  login: vi.fn(),
  created: vi.fn(),
}));
vi.mock('../../../../src/util/telemetry/created-id', () => ({
  trackCreatedId: mocks.created,
}));
vi.mock('../../../../src/commands/login', () => ({ default: mocks.login }));
vi.mock('open', () => ({ default: mocks.browser }));
vi.mock('../../../../src/util/connex/request-code', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../src/util/connex/request-code')
  >()),
  awaitConnexResult: mocks.browserResult,
}));
vi.mock('../../../../src/commands/templates/catalog', () => ({
  getTemplate: mocks.get,
}));
vi.mock('../../../../src/util/get-scope', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../src/util/get-scope')>()),
  default: mocks.scope,
}));
vi.mock('../../../../src/util/input/select-org', () => ({
  default: mocks.selectOrg,
}));
vi.mock('../../../../src/util/config/global-path', () => ({
  default: mocks.global,
}));
vi.mock('../../../../src/commands/templates/resources', () => ({
  prepareResources: mocks.resources,
}));
vi.mock('../../../../src/commands/templates/microfrontends', () => ({
  preflightMicrofrontends: mocks.microfrontends,
}));
vi.mock('../../../../src/util/integration/auto-provision-resource', () => ({
  autoProvisionResource: mocks.provision,
}));
vi.mock(
  '../../../../src/util/integration-resource/connect-resource-to-project',
  () => ({ connectResourceToProject: mocks.connect })
);
vi.mock('../../../../src/util/integration-resource/get-resource', () => ({
  getResource: mocks.resource,
}));
vi.mock(
  '../../../../src/commands/microfrontends/utils',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('../../../../src/commands/microfrontends/utils')
    >()),
    fetchMicrofrontendsGroups: mocks.groups,
  })
);
vi.mock('../../../../src/output-manager', () => ({
  default: {
    log: vi.fn(),
    warning: vi.fn(),
    print: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    debug: vi.fn(),
    spinner: vi.fn(),
    stopSpinner: vi.fn(),
  },
}));

let directory: string;
let calls: Array<{ path: string; options: Record<string, any> }>;
let client: Client;
let projects: Record<
  string,
  {
    id: string;
    name: string;
    accountId: string;
    rootDirectory: string;
    link: { type: string; repoId: number };
  }
>;
let createdRepo: boolean;
let deployments: Record<
  string,
  {
    id: string;
    url: string;
    projectId: string;
    readyState: string;
    target?: string | null;
    customEnvironmentId?: string | null;
  }
>;
const sha = 'a'.repeat(40);
beforeEach(async () => {
  vi.clearAllMocks();
  mocks.browser.mockResolvedValue(undefined);
  directory = await mkdtemp(join(tmpdir(), 'template-deploy-'));
  calls = [];
  projects = {};
  deployments = {};
  createdRepo = false;
  mocks.get.mockResolvedValue(structuredClone(template));
  mocks.scope.mockResolvedValue({
    team: { id: 'team', slug: 'acme', billing: { plan: 'pro' } },
    user: { id: 'user' },
  });
  mocks.selectOrg.mockResolvedValue({ type: 'team', id: 'team', slug: 'acme' });
  mocks.global.mockReturnValue(directory);
  mocks.resources.mockResolvedValue([]);
  mocks.microfrontends.mockResolvedValue(null);
  const fetch = vi.fn(
    async (path: string, options: Record<string, any> = {}) => {
      calls.push({ path, options });
      if (path.startsWith('/v1/integrations/get-repo?')) {
        const name = new URL(`https://api.vercel.com${path}`).searchParams.get(
          'name'
        );
        if (name === 'site' && !createdRepo) throw { status: 404 };
        return {
          id: name === 'site' ? 42 : 1,
          name,
          namespace: 'acme',
          url: `https://github.com/acme/${name}`,
          defaultBranch: 'main',
          sha,
          private: name === 'site',
        };
      }
      if (path.startsWith('/v1/integrations/git-namespaces')) {
        if (options.useCurrentTeam !== false) throw { status: 400 };
        return [{ slug: 'acme', installationId: 1 }];
      }
      if (path === '/v1/integrations/github-create-repo') {
        createdRepo = true;
        return {
          id: 42,
          full_name: 'acme/site',
          private: Boolean(options.body.private),
        };
      }
      if (path === '/v1/integrations/push-to-repo') return {};
      if (path === '/v11/projects') {
        const project = {
          id: `project-${options.body.name}`,
          name: options.body.name,
          rootDirectory: options.body.rootDirectory ?? '',
          accountId: 'team',
          link: { type: 'github', repoId: 42 },
        };
        projects[project.id] = project;
        return project;
      }
      if (path.startsWith('/v9/projects/')) {
        const project = Object.values(projects).find(
          project => path.endsWith(project.id) || path.endsWith(project.name)
        );
        if (!project) throw { status: 404 };
        return project;
      }
      if (path.endsWith('/env')) return { envs: [] };
      if (path.split('?')[0] === '/v13/deployments') {
        const query = new URL(`https://api.vercel.com${path}`).searchParams;
        if (query.get('skipAutoDetectionConfirmation') !== '1')
          throw { status: 400, code: 'missing_project_settings' };
        const deployment = {
          id: `dpl-${options.body.project}`,
          url: `${options.body.name}.vercel.app`,
          projectId: options.body.project,
          readyState: 'READY',
          target: options.body.target ?? null,
        };
        deployments[deployment.id] = deployment;
        return deployment;
      }
      if (path.startsWith('/v13/deployments/'))
        return deployments[path.split('/').pop()!];
      if (path === '/v1/microfrontends/group')
        return { newMicrofrontendsGroup: { id: 'mfe-group' } };
      if (path === '/v1/storage/stores/store/connections')
        return {
          connections: [
            {
              projectId: 'project-site',
              envVarEnvironments: ['production'],
              envVarPrefix: null,
            },
          ],
        };
      throw new Error(`Unexpected API path: ${path}`);
    }
  );
  let argv = ['node', 'vercel'];
  client = {
    fetch,
    authConfig: { token: 'test-token' },
    config: { currentTeam: 'team' },
    get argv() {
      return argv;
    },
    setArgv(value: string[]) {
      argv = value;
    },
    cwd: directory,
    stdin: { isTTY: false },
    nonInteractive: true,
  } as unknown as Client;
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('template deployment orchestration', () => {
  it('keeps a relative global config and its run journal in the invocation directory when --cwd changes the workspace', async () => {
    const { default: getGlobalPathConfig } = await vi.importActual<
      typeof import('../../../../src/util/config/global-path')
    >('../../../../src/util/config/global-path');
    mocks.global.mockImplementation(getGlobalPathConfig);
    const workspace = join(directory, 'workspace');
    await mkdir(workspace);
    client.cwd = workspace;
    Object.defineProperty(client, 'invocationCwd', { value: directory });
    client.setArgv([
      'node',
      'vercel',
      'templates',
      'deploy',
      'starter',
      '--cwd',
      workspace,
      '--global-config',
      'cli-state',
    ]);
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
      '--global-config': 'cli-state',
    });
    const journalPath = join(
      directory,
      'cli-state',
      'template-runs',
      `${result.runId}.json`
    );
    expect(JSON.parse(await readFile(journalPath, 'utf8')).id).toBe(
      result.runId
    );
    await expect(
      readFile(
        join(workspace, 'cli-state', 'template-runs', `${result.runId}.json`)
      )
    ).rejects.toMatchObject({ code: 'ENOENT' });
    const before = mutations();
    expect(
      await deployTemplate(client, 'starter', {
        '--resume': result.runId,
        '--yes': true,
        '--global-config': 'cli-state',
      })
    ).toEqual(result);
    expect(mutations()).toEqual(before);
  });
  it('uses the destination repository name for a single project', async () => {
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
    });
    expect(result.projects).toEqual({ starter: 'project-site' });
    expect(
      calls.find(call => call.path === '/v11/projects')?.options.body.name
    ).toBe('site');
  });

  it('prompts for a conflicting project name and retains the choice on unattended resume', async () => {
    projects.existing = {
      id: 'existing',
      name: 'site',
      accountId: 'team',
      rootDirectory: '',
      link: { type: 'github', repoId: 999 },
    };
    client.nonInteractive = false;
    client.stdin.isTTY = true;
    client.input = {
      text: vi.fn().mockResolvedValue('site-two'),
    } as unknown as Client['input'];
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
    });
    expect(result.projects).toEqual({ starter: 'project-site-two' });
    client.nonInteractive = true;
    vi.mocked(client.input.text).mockRejectedValue(
      new Error('Must not prompt')
    );
    const before = mutations();
    expect(
      await deployTemplate(client, 'starter', {
        '--resume': result.runId,
        '--yes': true,
      })
    ).toEqual(result);
    expect(mutations()).toEqual(before);
  });

  it('reports the config override on unattended project conflicts before mutations', async () => {
    projects.existing = {
      id: 'existing',
      name: 'site',
      accountId: 'team',
      rootDirectory: '',
      link: { type: 'github', repoId: 999 },
    };
    await expect(
      deployTemplate(client, 'starter', {
        '--repo': 'acme/site',
        '--yes': true,
      })
    ).rejects.toMatchObject({
      reason: 'conflict',
      message: expect.stringContaining('--config'),
      data: { templateProject: 'starter', project: 'site' },
    });
    expect(mutations()).toEqual([]);
  });

  it('honors explicit project-name overrides', async () => {
    await writeFile(
      join(directory, 'names.json'),
      JSON.stringify({ projects: { starter: { name: 'custom-site' } } })
    );
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--config': 'names.json',
      '--yes': true,
    });
    expect(result.projects).toEqual({ starter: 'project-custom-site' });
  });

  it('selects and displays the team before asking for the repository or fetching team resources', async () => {
    client.nonInteractive = false;
    client.stdin.isTTY = true;
    client.config.currentTeam = 'previous-team';
    mocks.scope.mockImplementation(async () => ({
      team: {
        id: client.config.currentTeam,
        slug: 'acme',
        billing: { plan: 'pro' },
      },
      user: { id: 'user' },
    }));
    client.input = {
      text: vi.fn(async () => {
        expect(client.config.currentTeam).toBe('team');
        expect(output.print).toHaveBeenCalledWith(
          expect.stringContaining('acme')
        );
        expect(calls).toEqual([]);
        return 'acme/site';
      }),
    } as unknown as Client['input'];
    const result = await deployTemplate(client, 'starter', { '--yes': true });
    expect(result.repository).toBe('https://github.com/acme/site');
    expect(mocks.selectOrg).toHaveBeenCalledWith(
      client,
      'Which Vercel team?',
      undefined,
      false,
      expect.anything()
    );
    expect(mocks.resources).toHaveBeenCalledWith(
      client,
      'team',
      expect.anything(),
      expect.anything(),
      expect.anything()
    );
  });

  it('shows progress while checking GitHub access and clears it on failure', async () => {
    client.nonInteractive = false;
    client.stdin.isTTY = true;
    const fetch = client.fetch.bind(client);
    let spinnerActive = false;
    vi.mocked(output.spinner).mockImplementation(() => {
      spinnerActive = true;
    });
    vi.mocked(output.stopSpinner).mockImplementation(() => {
      spinnerActive = false;
    });
    client.fetch = vi.fn(async (path, options) => {
      if (path.startsWith('/v1/integrations/git-namespaces')) {
        expect(spinnerActive).toBe(true);
        expect(output.spinner).toHaveBeenLastCalledWith(
          'Checking GitHub access…',
          100
        );
        throw new Error('GitHub unavailable');
      }
      return fetch(path, options);
    });
    await expect(
      deployTemplate(client, 'starter', {
        '--repo': 'acme/site',
        '--yes': true,
      })
    ).rejects.toThrow('GitHub unavailable');
    expect(spinnerActive).toBe(false);
    expect(mutations()).toEqual([]);
  });

  it('keeps unattended progress and team prompts silent', async () => {
    await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
      '--format': 'JSON',
    });
    expect(mocks.selectOrg).not.toHaveBeenCalled();
    expect(output.spinner).not.toHaveBeenCalled();
  });

  it('resumes under the recorded team without asking again', async () => {
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
    });
    client.config.currentTeam = 'different-saved-team';
    client.nonInteractive = false;
    client.stdin.isTTY = true;
    mocks.scope.mockImplementation(async () => ({
      team: {
        id: client.config.currentTeam,
        slug: 'acme',
        billing: { plan: 'pro' },
      },
      user: { id: 'user' },
    }));
    await deployTemplate(client, 'starter', {
      '--resume': result.runId,
      '--yes': true,
    });
    expect(client.config.currentTeam).toBe('team');
    expect(mocks.selectOrg).not.toHaveBeenCalled();
  });

  it('does not override an explicit different team when resuming', async () => {
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
    });
    client.setArgv([
      'node',
      'vercel',
      'templates',
      'deploy',
      'starter',
      '--scope',
      'other',
    ]);
    client.config.currentTeam = 'other-team';
    mocks.scope.mockResolvedValue({
      team: { id: 'other-team', slug: 'other' },
      user: { id: 'user' },
    });
    const before = mutations().length;
    await expect(
      deployTemplate(client, 'starter', {
        '--resume': result.runId,
        '--yes': true,
      })
    ).rejects.toMatchObject({ reason: 'run_mismatch' });
    expect(client.config.currentTeam).toBe('other-team');
    expect(mutations()).toHaveLength(before);
  });

  it.each([
    1, 2,
  ])('uses the correct project label and confirmation for %i projects', async count => {
    const entry = structuredClone(template);
    if (count === 2)
      entry.manifest.projects.push({ name: 'api', rootDirectory: 'api' });
    mocks.get.mockResolvedValue(entry);
    client.nonInteractive = false;
    client.stdin.isTTY = true;
    client.input = {
      confirm: vi.fn().mockResolvedValue(false),
    } as unknown as Client['input'];
    await expect(
      deployTemplate(client, 'starter', { '--repo': 'acme/site' })
    ).rejects.toBeInstanceOf(PromptCanceledError);
    expect(mutations()).toEqual([]);
    const projectRow = vi
      .mocked(output.print)
      .mock.calls.map(([line]) => line)
      .find(line => /Projects?\s/.test(line));
    expect(projectRow).toMatch(
      count === 1 ? /Project\s+site/ : /Projects\s+starter, api/
    );
    expect(client.input.confirm).toHaveBeenCalledWith(
      `Create the repository, ${count === 1 ? 'project' : 'projects'}, and selected resources?`,
      false
    );
    expect(mutations()).toEqual([]);
  });

  it('shows pending creation without reporting success when the mutation times out', async () => {
    client.nonInteractive = false;
    client.stdin.isTTY = true;
    const fetch = client.fetch.bind(client);
    let creationStarted!: () => void;
    const started = new Promise<void>(resolve => {
      creationStarted = resolve;
    });
    let rejectCreation: ((error: Error) => void) | undefined;
    client.fetch = vi.fn(async (path, options) => {
      if (path === '/v1/integrations/github-create-repo') {
        const pending = new Promise<never>((_, reject) => {
          rejectCreation = reject;
        });
        creationStarted();
        return pending;
      }
      return fetch(path, options);
    });
    const deployment = deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
    });
    // Prevent an unhandled rejection if an assertion fails before awaiting deployment.
    deployment.catch(() => {});
    try {
      await Promise.race([started, deployment]);
      expect(rejectCreation).toBeDefined();
      expect(output.spinner).toHaveBeenCalledWith(
        'Creating GitHub repository…',
        100
      );
      expect(output.print).not.toHaveBeenCalledWith(
        expect.stringContaining('Created GitHub repository')
      );
      vi.mocked(output.stopSpinner).mockClear();
      rejectCreation!(new Error('Timed out'));
      await expect(deployment).rejects.toMatchObject({
        data: { pending: 'repository' },
      });
      expect(output.stopSpinner).toHaveBeenCalled();
      expect(output.print).not.toHaveBeenCalledWith(
        expect.stringContaining('Created GitHub repository')
      );
      expect(output.spinner).not.toHaveBeenCalledWith(
        'Copying template source…',
        100
      );
    } finally {
      rejectCreation?.(new Error('Test aborted'));
      await deployment.catch(() => {});
    }
  });

  it('keeps deployment progress pending until the build becomes ready', async () => {
    client.nonInteractive = false;
    client.stdin.isTTY = true;
    let polls = 0;
    let buildingPolled!: () => void;
    const waitedForBuild = new Promise<void>(resolve => {
      buildingPolled = resolve;
    });
    let allowReady: (() => void) | undefined;
    const fetch = client.fetch.bind(client);
    client.fetch = vi.fn(async (path, options) => {
      const result = await fetch(path, options);
      if (path.startsWith('/v13/deployments/')) {
        polls++;
        if (polls === 1) return { ...result, readyState: 'BUILDING' };
        const ready = new Promise<void>(resolve => {
          allowReady = resolve;
        });
        buildingPolled();
        await ready;
      }
      return result;
    });
    const deployment = deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
    });
    // Prevent an unhandled rejection if an assertion fails before awaiting deployment.
    deployment.catch(() => {});
    try {
      await Promise.race([waitedForBuild, deployment]);
      expect(polls).toBe(2);
      expect(output.spinner).toHaveBeenCalledWith(
        'Waiting for deployment of site…',
        100
      );
      expect(output.print).not.toHaveBeenCalledWith(
        expect.stringContaining('Deployed project site')
      );
      allowReady?.();
      await expect(deployment).resolves.toMatchObject({
        deployments: [{ state: 'READY' }],
      });
      expect(output.print).toHaveBeenCalledWith(
        expect.stringContaining('Deployed project site')
      );
    } finally {
      allowReady?.();
      await deployment.catch(() => {});
    }
  });

  it('logs in for an interactive deploy before resolving the team', async () => {
    client.authConfig = {};
    client.nonInteractive = false;
    client.stdin.isTTY = true;
    mocks.login.mockImplementation(async (loginClient: Client) => {
      loginClient.authConfig.token = 'new-token';
      return 0;
    });
    await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
    });
    expect(mocks.login).toHaveBeenCalledWith(expect.anything(), {
      shouldParseArgs: false,
    });
  });

  it.each([
    { '--format': 'JSON' },
    { '--non-interactive': true },
  ])('does not start login for unattended deploy: %j', async flags => {
    client.authConfig = {};
    await expect(
      deployTemplate(client, 'starter', {
        ...flags,
        '--repo': 'acme/site',
        '--yes': true,
      })
    ).rejects.toMatchObject({ reason: 'login_required' });
    expect(mocks.login).not.toHaveBeenCalled();
    expect(mutations()).toEqual([]);
  });

  it.each([
    'prompt',
    'file',
  ])('resumes without rereading a %s secret already stored in its project', async source => {
    const entry = structuredClone(template);
    entry.manifest.requiredEnv = ['API_KEY'];
    mocks.get.mockResolvedValue(entry);
    client.nonInteractive = false;
    client.stdin.isTTY = true;
    client.input = {
      password: vi.fn().mockResolvedValue('secret-test-value'),
    } as unknown as Client['input'];
    const fetch = client.fetch;
    client.fetch = vi.fn(async (path, options) =>
      path.endsWith('/env')
        ? { envs: [{ key: 'API_KEY', target: ['production'] }] }
        : fetch(path, options)
    ) as Client['fetch'];
    const config = source === 'file' ? { '--config': 'secrets.json' } : {};
    if (source === 'file') {
      await writeFile(join(directory, 'value.txt'), 'secret-test-value');
      await writeFile(
        join(directory, 'secrets.json'),
        JSON.stringify({ env: { API_KEY: { file: 'value.txt' } } })
      );
    }
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
      ...config,
    });
    await rm(join(directory, 'value.txt'), { force: true });
    client.nonInteractive = true;
    vi.mocked(client.input.password).mockRejectedValue(
      new Error('Must not prompt')
    );
    const before = mutations();
    expect(
      await deployTemplate(client, 'starter', {
        '--resume': result.runId,
        '--yes': true,
        ...config,
      })
    ).toEqual(result);
    expect(mutations()).toEqual(before);
    expect(
      await readFile(
        join(directory, 'template-runs', `${result.runId}.json`),
        'utf8'
      )
    ).not.toContain('secret-test-value');
  });

  it('requires secret inputs for projects that still need creation on resume', async () => {
    const entry = structuredClone(template);
    entry.manifest.requiredEnv = ['API_KEY'];
    entry.manifest.projects = [
      { name: 'web', rootDirectory: 'web' },
      { name: 'docs', rootDirectory: 'docs' },
    ];
    mocks.get.mockResolvedValue(entry);
    client.nonInteractive = false;
    client.stdin.isTTY = true;
    client.input = {
      password: vi.fn().mockResolvedValue('secret-test-value'),
    } as unknown as Client['input'];
    const fetch = client.fetch;
    client.fetch = vi.fn(async (path, options: any) => {
      if (path === '/v11/projects' && options.body.name === 'docs')
        throw { status: 422 };
      return fetch(path, options);
    }) as Client['fetch'];
    let runId = '';
    try {
      await deployTemplate(client, 'starter', {
        '--repo': 'acme/site',
        '--yes': true,
      });
    } catch (error: any) {
      runId = error.data.runId;
    }
    expect(runId).not.toBe('');
    expect(Object.keys(projects)).toEqual(['project-web']);
    client.nonInteractive = true;
    const before = mutations();
    await expect(
      deployTemplate(client, 'starter', { '--resume': runId, '--yes': true })
    ).rejects.toMatchObject({
      reason: 'missing_environment',
      data: { keys: ['API_KEY'] },
    });
    expect(mutations()).toEqual(before);
    await writeFile(join(directory, 'remaining-secret'), 'secret-test-value');
    await writeFile(
      join(directory, 'remaining.json'),
      JSON.stringify({ env: { API_KEY: { file: 'remaining-secret' } } })
    );
    client.fetch = vi.fn(async (path, options) =>
      path.endsWith('/env')
        ? { envs: [{ key: 'API_KEY', target: ['production'] }] }
        : fetch(path, options)
    ) as Client['fetch'];
    const resumed = await deployTemplate(client, 'starter', {
      '--resume': runId,
      '--config': 'remaining.json',
      '--yes': true,
    });
    expect(resumed.projects).toEqual({
      web: 'project-web',
      docs: 'project-docs',
    });
    expect(
      calls.filter(
        call =>
          call.path === '/v11/projects' && call.options.body.name === 'web'
      )
    ).toHaveLength(1);
  });

  it('checks stored variable names on resume and stops if a required variable was removed', async () => {
    const entry = structuredClone(template);
    entry.manifest.requiredEnv = ['API_KEY'];
    mocks.get.mockResolvedValue(entry);
    client.nonInteractive = false;
    client.stdin.isTTY = true;
    client.input = {
      password: vi.fn().mockResolvedValue('secret-test-value'),
    } as unknown as Client['input'];
    const fetch = client.fetch;
    let envs = [{ key: 'API_KEY', target: ['production'] }];
    client.fetch = vi.fn(async (path, options) =>
      path.endsWith('/env') ? { envs } : fetch(path, options)
    ) as Client['fetch'];
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
    });
    envs = [];
    client.nonInteractive = true;
    const before = mutations();
    await expect(
      deployTemplate(client, 'starter', {
        '--resume': result.runId,
        '--yes': true,
      })
    ).rejects.toMatchObject({
      reason: 'environment_incomplete',
      message: expect.stringContaining('vercel env add'),
      data: { projectId: 'project-site', keys: ['API_KEY'] },
    });
    expect(mutations()).toEqual(before);
  });

  it('resumes older journals with their original config hash and project naming', async () => {
    const config = { projects: { starter: { name: 'starter' } } };
    await writeFile(join(directory, 'legacy.json'), JSON.stringify(config));
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--config': 'legacy.json',
      '--yes': true,
    });
    const file = join(directory, 'template-runs', `${result.runId}.json`);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    delete saved.configHashVersion;
    delete saved.projectNames;
    saved.configHash = createHash('sha256')
      .update(
        JSON.stringify({
          ...deploymentConfigSchema.parse(config),
          reconcile: undefined,
        })
      )
      .digest('hex');
    await writeFile(file, JSON.stringify(saved));
    const before = mutations();
    expect(
      await deployTemplate(client, 'starter', {
        '--resume': result.runId,
        '--config': 'legacy.json',
        '--yes': true,
      })
    ).toEqual(result);
    expect(mutations()).toEqual(before);
  });

  it('rejects an unknown template kind before mutations even when marked eligible', async () => {
    mocks.get.mockResolvedValue({ ...template, kind: 'future-kind' });
    await expect(
      deployTemplate(client, 'starter', {
        '--repo': 'acme/site',
        '--yes': true,
      })
    ).rejects.toMatchObject({ reason: 'template_not_deployable' });
    expect(mutations()).toEqual([]);
  });

  it.each([
    { flags: { '--format': 'JSON' }, globalJson: false },
    { flags: { '--format': 'jSoN' }, globalJson: false },
    { flags: {}, globalJson: true },
  ])('does not prompt for missing inputs or confirmation in normalized JSON mode: %j', async ({
    flags,
    globalJson,
  }) => {
    client.stdin.isTTY = true;
    client.nonInteractive = false;
    if (globalJson) client.jsonMode = { errorWritten: false };
    client.input = {
      text: vi.fn().mockResolvedValue('acme/site'),
      confirm: vi.fn().mockResolvedValue(true),
    } as unknown as Client['input'];
    await expect(
      deployTemplate(client, 'starter', flags)
    ).rejects.toMatchObject({ reason: 'repository_required' });
    client.nonInteractive = false;
    await expect(
      deployTemplate(client, 'starter', { ...flags, '--repo': 'acme/site' })
    ).rejects.toMatchObject({ reason: 'confirmation_required' });
    expect(client.input.text).not.toHaveBeenCalled();
    expect(client.input.confirm).not.toHaveBeenCalled();
    expect(
      calls.every(call => !call.options.method || call.options.method === 'GET')
    ).toBe(true);
  });

  it('creates a private repository and first Production deployment, then resumes without duplicate writes', async () => {
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
    });
    const createRepo = calls.find(call =>
      call.path.endsWith('github-create-repo')
    )!;
    expect(createRepo.options.body.private).toBe(true);
    const deploy = calls.find(
      call => call.path.split('?')[0] === '/v13/deployments'
    )!;
    expect(deploy.options.body.target).toBe('production');
    expect(deploy.options.body.gitSource.sha).toBe(sha);
    for (const call of calls.filter(call => call.options.method === 'POST')) {
      expect(call.options.retry).toEqual({ retries: 0 });
      expect(call.options.bailOn429).toBe(true);
    }
    const transcript = vi
      .mocked(output.print)
      .mock.calls.map(([line]) => line)
      .join('');
    expect(transcript).toContain('Creating GitHub repository…');
    expect(transcript).toContain('Created GitHub repository');
    expect(transcript).toContain('Copied template source');
    expect(transcript).toContain('Created project site');
    expect(transcript).toContain('Waiting for deployment of site…');
    expect(transcript).toContain('Deployed project site');
    expect(transcript).not.toContain(result.runId);
    vi.mocked(output.print).mockClear();
    const mutations = calls.filter(
      call => call.options.method === 'POST'
    ).length;
    await deployTemplate(client, 'starter', {
      '--resume': result.runId,
      '--yes': true,
    });
    expect(calls.filter(call => call.options.method === 'POST')).toHaveLength(
      mutations
    );
    const resumed = vi
      .mocked(output.print)
      .mock.calls.map(([line]) => line)
      .join('');
    expect(resumed).toContain('Verified GitHub repository');
    expect(resumed).toContain('Verified project site');
    expect(resumed).not.toContain('Created GitHub repository');
    expect(resumed).not.toContain('Created project');
    const journal = await readFile(
      join(directory, 'template-runs', `${result.runId}.json`),
      'utf8'
    );
    expect(journal).not.toContain('test-token');
  });
  it.each([
    'removed',
    'ineligible',
  ])('resumes an interrupted run after the live template is %s', async catalogState => {
    const fetch = client.fetch.bind(client);
    client.fetch = vi.fn(async (path, options) => {
      const result = await fetch(path, options);
      if (path.split('?')[0] === '/v13/deployments')
        deployments['dpl-project-site'].readyState = 'ERROR';
      return result;
    }) as Client['fetch'];
    let runId: string | undefined;
    try {
      await deployTemplate(client, 'starter', {
        '--repo': 'acme/site',
        '--yes': true,
      });
      expect.fail('Expected the initial build to fail');
    } catch (error) {
      expect(error).toMatchObject({ reason: 'deployment_failed' });
      expect(output.print).toHaveBeenCalledWith(
        expect.stringContaining('Deployment error for site')
      );
      expect(output.print).not.toHaveBeenCalledWith(
        expect.stringContaining('Deployed project site')
      );
      runId = (error as { data: { runId: string } }).data.runId;
    }
    deployments['dpl-project-site'].readyState = 'READY';
    mocks.get.mockReset();
    if (catalogState === 'removed')
      mocks.get.mockRejectedValue({ status: 404 });
    else
      mocks.get.mockResolvedValue({
        ...template,
        deployment: { eligible: false, reasons: ['Removed from deployment'] },
      });
    calls = [];
    await expect(
      deployTemplate(client, template.id, {
        '--resume': runId,
        '--yes': true,
      })
    ).resolves.toMatchObject({ runId, deployments: [{ state: 'READY' }] });
    expect(mocks.get).not.toHaveBeenCalled();
    expect(
      calls.every(call => !call.options.method || call.options.method === 'GET')
    ).toBe(true);
    expect(
      mocks.created.mock.calls.map(([, entity, id]) => [entity, id])
    ).toEqual([
      ['project', 'project-site'],
      ['deployment', 'dpl-project-site'],
    ]);
  });

  it.each([
    'template',
    'team',
  ])('rejects a resume for another %s without consulting the catalog or writing', async mismatch => {
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
    });
    if (mismatch === 'team')
      mocks.scope.mockResolvedValue({
        team: { id: 'other-team' },
        user: { id: 'user' },
      });
    mocks.get.mockClear();
    calls = [];
    await expect(
      deployTemplate(
        client,
        mismatch === 'template' ? 'other-template' : template.slug,
        {
          '--resume': result.runId,
          '--yes': true,
        }
      )
    ).rejects.toMatchObject({ reason: 'run_mismatch' });
    expect(mocks.get).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it.each([
    false,
    true,
  ])('configures the password for the first deployment (explicit --prod: %s)', async explicitProduction => {
    mocks.get.mockResolvedValue({
      ...template,
      manifest: { ...template.manifest, requiredEnv: ['EVE_ACCESS_PASSWORD'] },
    });
    const config = join(directory, 'config.json');
    await writeFile(join(directory, 'password'), 'test-password');
    await writeFile(
      config,
      JSON.stringify({ env: { EVE_ACCESS_PASSWORD: { file: './password' } } })
    );
    const fallback = client.fetch.bind(client);
    client.fetch = vi.fn(async (path, options) => {
      if (path.endsWith('/env'))
        return {
          envs:
            calls.find(call => call.path === '/v11/projects')?.options.body
              .environmentVariables ?? [],
        };
      return fallback(path, options);
    }) as Client['fetch'];
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
      '--config': config,
      ...(explicitProduction ? { '--prod': true } : {}),
    });
    expect(
      calls.find(call => call.path === '/v11/projects')?.options.body
        .environmentVariables
    ).toEqual([
      {
        key: 'EVE_ACCESS_PASSWORD',
        value: 'test-password',
        type: 'encrypted',
        target: ['production'],
      },
    ]);
    expect(deployments[result.deployments[0].id].target).toBe('production');
  });

  it.each([
    null,
    'env_custom',
  ])('reports an unexpected environment (%s) and preserves the deployment receipt on resume', async actual => {
    const fallback = client.fetch.bind(client);
    client.fetch = vi.fn(async (path, options) => {
      const result = (await fallback(path, options)) as any;
      if (path.split('?')[0] === '/v13/deployments') {
        result.target = null;
        result.customEnvironmentId = actual;
      }
      return result;
    }) as Client['fetch'];
    let failure: any;
    try {
      await deployTemplate(client, 'starter', {
        '--repo': 'acme/site',
        '--yes': true,
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({
      reason: 'deployment_environment_mismatch',
      data: {
        expectedEnvironment: 'production',
        actualEnvironment: actual ?? 'preview',
        deploymentId: 'dpl-project-site',
        receipts: { 'deployment:starter': { id: 'dpl-project-site' } },
      },
    });
    const journalPath = join(
      directory,
      'template-runs',
      `${failure.data.runId}.json`
    );
    const saved = await readFile(journalPath, 'utf8');
    expect(JSON.parse(saved).pending).toBeUndefined();
    calls = [];
    await expect(
      deployTemplate(client, 'starter', {
        '--resume': failure.data.runId,
        '--yes': true,
      })
    ).rejects.toMatchObject({ reason: 'deployment_environment_mismatch' });
    expect(
      calls.every(call => !call.options.method || call.options.method === 'GET')
    ).toBe(true);
    expect(await readFile(journalPath, 'utf8')).toBe(saved);
  });

  it.each([
    null,
    'production',
  ])('verifies the actual environment of an older Preview run (%s)', async actual => {
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
    });
    expect(result.target).toBe('production');
    const journalPath = join(
      directory,
      'template-runs',
      `${result.runId}.json`
    );
    const saved = JSON.parse(await readFile(journalPath, 'utf8'));
    saved.production = false;
    await writeFile(journalPath, JSON.stringify(saved));
    deployments[result.deployments[0].id].target = actual;
    calls = [];
    const resumed = deployTemplate(client, 'starter', {
      '--resume': result.runId,
      '--yes': true,
    });
    if (actual === null)
      await expect(resumed).resolves.toMatchObject({
        runId: result.runId,
        target: 'preview',
        deployments: result.deployments,
      });
    else
      await expect(resumed).rejects.toMatchObject({
        reason: 'deployment_environment_mismatch',
        data: {
          expectedEnvironment: 'preview',
          actualEnvironment: 'production',
          deploymentId: result.deployments[0].id,
        },
      });
    expect(
      calls.every(call => !call.options.method || call.options.method === 'GET')
    ).toBe(true);
    expect(JSON.parse(await readFile(journalPath, 'utf8')).production).toBe(
      false
    );
  });

  it('refuses an older Preview run that has not deployed before, without changing its resources', async () => {
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
    });
    const journalPath = join(
      directory,
      'template-runs',
      `${result.runId}.json`
    );
    const saved = JSON.parse(await readFile(journalPath, 'utf8'));
    saved.production = false;
    delete saved.receipts['deployment:starter'];
    await writeFile(journalPath, JSON.stringify(saved));
    const fallback = client.fetch.bind(client);
    client.fetch = vi.fn(async (path, options) => {
      if (path.startsWith('/v6/deployments?')) return { deployments: [] };
      return fallback(path, options);
    }) as Client['fetch'];
    calls = [];
    await expect(
      deployTemplate(client, 'starter', {
        '--resume': result.runId,
        '--yes': true,
      })
    ).rejects.toMatchObject({
      reason: 'first_deployment_production',
      data: { runId: result.runId },
    });
    expect(
      calls.every(call => !call.options.method || call.options.method === 'GET')
    ).toBe(true);
    expect(JSON.parse(await readFile(journalPath, 'utf8'))).toEqual(saved);
  });

  it('fails before mutations when required environment input is missing', async () => {
    mocks.get.mockResolvedValue({
      ...template,
      manifest: { ...template.manifest, requiredEnv: ['TOKEN'] },
    });
    await expect(
      deployTemplate(client, 'starter', {
        '--repo': 'acme/site',
        '--yes': true,
      })
    ).rejects.toMatchObject({ reason: 'missing_environment' });
    expect(calls.some(call => call.options.method === 'POST')).toBe(false);
  });
  it('does not repeat a successful source copy after its commit lookup returns 404', async () => {
    const fetch = client.fetch.bind(client);
    let copied = false;
    client.fetch = vi.fn(async (path, options) => {
      if (copied && path.startsWith('/v1/integrations/get-repo?'))
        throw { status: 404 };
      const result = await fetch(path, options);
      if (path === '/v1/integrations/push-to-repo') copied = true;
      return result;
    }) as Client['fetch'];
    let runId: string | undefined;
    try {
      await deployTemplate(client, 'starter', {
        '--repo': 'acme/site',
        '--yes': true,
      });
      expect.fail('Expected commit lookup to fail');
    } catch (error) {
      const failure = error as { data: { runId: string; pending: string } };
      expect(failure.data.pending).toBe('source');
      runId = failure.data.runId;
    }
    await expect(
      deployTemplate(client, 'starter', { '--resume': runId, '--yes': true })
    ).rejects.toMatchObject({ reason: 'unknown_outcome' });
    expect(
      calls.filter(call => call.path === '/v1/integrations/push-to-repo')
    ).toHaveLength(1);
  });
  it('does not assume an unrelated required variable will come from Marketplace', async () => {
    mocks.get.mockResolvedValue({
      ...template,
      manifest: { ...template.manifest, requiredEnv: ['EXTERNAL_API_KEY'] },
    });
    mocks.resources.mockResolvedValue([
      {
        key: 'database',
        integration: { id: 'integration', slug: 'neon' },
        product: { id: 'product', slug: 'neon' },
        installationId: 'installation',
        projects: ['starter'],
        metadata: {},
        plan: 'free',
      },
    ]);
    await expect(
      deployTemplate(client, 'starter', {
        '--repo': 'acme/site',
        '--yes': true,
      })
    ).rejects.toMatchObject({
      reason: 'missing_environment',
      data: { keys: ['EXTERNAL_API_KEY'] },
    });
    expect(calls.some(call => call.options.method === 'POST')).toBe(false);
  });
  it('honors explicit public and Production choices', async () => {
    await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
      '--public': true,
      '--prod': true,
    });
    expect(
      calls.find(call => call.path.endsWith('github-create-repo'))?.options.body
        .private
    ).toBe(false);
    expect(
      calls.find(call => call.path.split('?')[0] === '/v13/deployments')
        ?.options.body.target
    ).toBe('production');
  });
  it('prompts for unresolved destination and confirmation in a terminal', async () => {
    client.nonInteractive = false;
    client.stdin.isTTY = true;
    client.input = {
      text: vi.fn().mockResolvedValue('acme/site'),
      confirm: vi.fn().mockResolvedValue(true),
    } as unknown as Client['input'];
    await deployTemplate(client, 'starter', {});
    expect(client.input.text).toHaveBeenCalledOnce();
    expect(client.input.confirm).toHaveBeenCalledOnce();
  });
  it('reports every project outcome when one monorepo build fails', async () => {
    mocks.get.mockResolvedValue({
      ...template,
      manifest: {
        ...template.manifest,
        projects: [
          { name: 'web', rootDirectory: 'apps/web' },
          { name: 'docs', rootDirectory: 'apps/docs' },
        ],
      },
    });
    const fetch = client.fetch.bind(client);
    client.fetch = vi.fn(async (path, options) => {
      const result = await fetch(path, options);
      if (path === '/v13/deployments/dpl-project-docs')
        return { ...result, readyState: 'ERROR' };
      return result;
    }) as Client['fetch'];
    await expect(
      deployTemplate(client, 'starter', {
        '--repo': 'acme/site',
        '--yes': true,
      })
    ).rejects.toMatchObject({
      reason: 'deployment_failed',
      data: {
        runId: expect.any(String),
        deployments: [
          { project: 'web', state: 'READY' },
          { project: 'docs', state: 'ERROR' },
        ],
      },
    });
  });
  it('rejects disabled eligibility before any platform calls', async () => {
    mocks.get.mockResolvedValue({
      ...template,
      deployment: { eligible: false, reasons: ['unsupported'] },
    });
    await expect(
      deployTemplate(client, 'starter', {
        '--repo': 'acme/site',
        '--yes': true,
      })
    ).rejects.toMatchObject({ reason: 'template_not_deployable' });
    expect(calls).toHaveLength(0);
  });
  it('creates all monorepo projects and a microfrontends group before deployments', async () => {
    mocks.get.mockResolvedValue({
      ...template,
      manifest: {
        ...template.manifest,
        microfrontends: true,
        projects: [
          { name: 'web', rootDirectory: 'apps/web' },
          { name: 'docs', rootDirectory: 'apps/docs' },
        ],
      },
    });
    mocks.microfrontends.mockResolvedValue({
      defaultProject: 'web',
      routes: { web: '/', docs: '/docs' },
      existingProjectCount: 0,
    });
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
    });
    expect(result.deployments).toHaveLength(2);
    expect(mocks.created).toHaveBeenCalledWith(
      client,
      'microfrontends-group',
      'mfe-group'
    );
    expect(
      calls
        .filter(call => call.path === '/v11/projects')
        .map(call => call.options.body.rootDirectory)
    ).toEqual(['apps/web', 'apps/docs']);
    const groupCalls = calls.filter(
      call => call.path === '/v1/microfrontends/group'
    );
    expect(groupCalls).toHaveLength(1);
    expect(groupCalls[0].options).toMatchObject({
      method: 'POST',
      body: {
        groupName: 'site',
        defaultApp: { projectId: 'project-web', defaultRoute: '/' },
        otherApplications: [
          { projectId: 'project-docs', defaultRoute: '/docs' },
        ],
      },
    });
    const deploymentCalls = calls.filter(
      call => call.path.split('?')[0] === '/v13/deployments'
    );
    expect(deploymentCalls).toHaveLength(2);
    for (const deployment of deploymentCalls)
      expect(calls.indexOf(groupCalls[0])).toBeLessThan(
        calls.indexOf(deployment)
      );
  });
  it.each([
    'success',
    'fallback',
    'rejection',
  ])('connects Marketplace resources and resumes without duplicate creation after %s', async outcome => {
    mocks.resources.mockResolvedValue([
      {
        key: 'products-0',
        integration: { id: 'integration', slug: 'neon' },
        product: { id: 'product', slug: 'neon' },
        installationId: 'installation',
        projects: ['starter'],
        metadata: {},
        plan: 'free',
        planName: 'Free',
      },
    ]);
    mocks.provision.mockResolvedValue({
      kind: 'provisioned',
      resource: { id: 'store' },
    });
    let runId: string | undefined;
    if (outcome !== 'success') {
      if (outcome === 'fallback')
        mocks.provision.mockResolvedValueOnce({
          kind: 'install',
          url: 'https://example.com/setup',
        });
      else mocks.provision.mockRejectedValueOnce({ status: 403 });
      try {
        await deployTemplate(client, 'starter', {
          '--repo': 'acme/site',
          '--yes': true,
        });
        expect.fail('Expected provisioning to require setup');
      } catch (error) {
        const failure = error as { reason: string; data: { runId: string } };
        expect(failure.reason).toBe(
          outcome === 'fallback'
            ? 'integration_setup_required'
            : 'deployment_failed'
        );
        runId = failure.data.runId;
      }
      const saved = JSON.parse(
        await readFile(
          join(directory, 'template-runs', `${runId}.json`),
          'utf8'
        )
      );
      expect(saved.pending).toBeUndefined();
      expect(saved.receipts.repository).toMatchObject({ id: '42' });
      expect(saved.receipts['project:starter']).toMatchObject({
        id: 'project-site',
      });
      expect(mocks.connect).not.toHaveBeenCalled();
    }
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
      ...(runId ? { '--resume': runId } : {}),
    });
    expect(mocks.connect).toHaveBeenCalledWith(
      expect.anything(),
      'project-site',
      'store',
      ['production'],
      expect.objectContaining({ accountId: 'team' })
    );
    expect(mocks.provision).toHaveBeenCalledWith(
      expect.anything(),
      'neon',
      'neon',
      'site-products-0',
      {},
      {},
      'free',
      'installation',
      undefined,
      expect.objectContaining({ retry: { retries: 0 }, bailOn429: true })
    );
    mocks.resource.mockResolvedValue({
      id: 'store',
      product: { slug: 'neon', integrationConfigurationId: 'installation' },
    });
    await deployTemplate(client, 'starter', {
      '--resume': result.runId,
      '--yes': true,
    });
    expect(
      mocks.created.mock.calls.filter(
        ([, entity]) => entity === 'integration-resource'
      )
    ).toEqual([[client, 'integration-resource', 'store']]);
    expect(mocks.provision).toHaveBeenCalledTimes(
      outcome === 'success' ? 1 : 2
    );
    expect(
      calls.filter(call => call.path === '/v1/integrations/github-create-repo')
    ).toHaveLength(1);
    expect(calls.filter(call => call.path === '/v11/projects')).toHaveLength(1);
    expect(mocks.connect).toHaveBeenCalledOnce();
    expect(mocks.resources).toHaveBeenLastCalledWith(
      expect.anything(),
      'team',
      expect.anything(),
      expect.objectContaining({
        resources: {
          'products-0': expect.objectContaining({
            integration: 'neon',
            plan: 'free',
          }),
        },
      }),
      { 'products-0': 'store' }
    );
  });
});

describe('deployment with real Marketplace and microfrontend preflight', () => {
  let store:
    | {
        id: string;
        type: string;
        product: { slug: string; integrationConfigurationId: string };
      }
    | undefined;
  let connections: Array<{
    projectId: string;
    envVarEnvironments: string[];
    envVarPrefix: string;
  }>;
  let group:
    | { group: { id: string; name: string }; projects: Array<{ id: string }> }
    | undefined;
  let route: string;
  let planDisabled: boolean;
  let configFile: string;

  const mutationCalls = () =>
    calls.filter(call =>
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(call.options.method)
    );
  const flags = () => ({
    '--repo': 'acme/site',
    '--yes': true,
    '--config': configFile,
  });

  beforeEach(async () => {
    const resources = await vi.importActual<
      typeof import('../../../../src/commands/templates/resources')
    >('../../../../src/commands/templates/resources');
    const microfrontends = await vi.importActual<
      typeof import('../../../../src/commands/templates/microfrontends')
    >('../../../../src/commands/templates/microfrontends');
    const integration = await vi.importActual<
      typeof import('../../../../src/util/integration/auto-provision-resource')
    >('../../../../src/util/integration/auto-provision-resource');
    const connection = await vi.importActual<
      typeof import('../../../../src/util/integration-resource/connect-resource-to-project')
    >('../../../../src/util/integration-resource/connect-resource-to-project');
    const resource = await vi.importActual<
      typeof import('../../../../src/util/integration-resource/get-resource')
    >('../../../../src/util/integration-resource/get-resource');
    const groups = await vi.importActual<
      typeof import('../../../../src/commands/microfrontends/utils')
    >('../../../../src/commands/microfrontends/utils');
    mocks.resources.mockImplementation(resources.prepareResources);
    mocks.microfrontends.mockImplementation(
      microfrontends.preflightMicrofrontends
    );
    mocks.provision.mockImplementation(integration.autoProvisionResource);
    mocks.connect.mockImplementation(connection.connectResourceToProject);
    mocks.resource.mockImplementation(resource.getResource);
    mocks.groups.mockImplementation(groups.fetchMicrofrontendsGroups);
    store = undefined;
    connections = [];
    group = undefined;
    route = '/docs/:path*';
    planDisabled = false;
    configFile = join(directory, 'inputs.json');
    await writeFile(
      configFile,
      JSON.stringify({
        resources: { database: { plan: 'free', metadata: { region: 'iad1' } } },
        env: { DATABASE_URL: { resource: 'database' } },
      })
    );
    mocks.get.mockResolvedValue({
      ...template,
      manifest: {
        ...template.manifest,
        microfrontends: true,
        projects: [
          { name: 'web', rootDirectory: 'apps/web' },
          { name: 'docs', rootDirectory: 'apps/docs' },
        ],
        requiredEnv: ['DATABASE_URL'],
        resources: [
          {
            key: 'database',
            integration: 'neon',
            product: 'postgres',
            optional: false,
            allowExisting: true,
            envVarPrefix: 'DATABASE',
          },
        ],
      },
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url = String(input instanceof Request ? input.url : input);
      const prefix = `https://raw.githubusercontent.com/acme/source/${sha}/apps/`;
      if (!url.startsWith(prefix))
        throw new Error(`Unexpected source request: ${url}`);
      return url === `${prefix}web/microfrontends.json`
        ? Response.json({
            applications: { web: {}, docs: { routing: [{ paths: [route] }] } },
          })
        : new Response(null, { status: 404 });
    });
    const fallback = client.fetch.bind(client);
    client.fetch = vi.fn(async (path, options: Record<string, any> = {}) => {
      const url = new URL(path, 'https://api.vercel.com');
      let response: unknown;
      if (url.pathname === '/v2/integrations/integration/neon') {
        response = {
          id: 'integration',
          slug: 'neon',
          products: [
            {
              id: 'product',
              slug: 'postgres',
              metadataSchema: {
                type: 'object',
                properties: {
                  region: { type: 'string', 'ui:control': 'vercel-region' },
                },
                required: ['region'],
              },
            },
          ],
        };
      } else if (url.pathname === '/v2/integrations/configurations') {
        response = [
          {
            id: 'installation',
            ownerId: 'team',
            installationType: 'marketplace',
          },
        ];
      } else if (
        url.pathname ===
        '/v1/integrations/integration/integration/products/product/plans'
      ) {
        response = {
          plans: [{ id: 'free', name: 'Free', disabled: planDisabled }],
        };
      } else if (
        url.pathname ===
        '/v1/integrations/integration/neon/marketplace/auto-provision/postgres'
      ) {
        store = {
          id: 'store',
          type: 'integration',
          product: {
            slug: 'postgres',
            integrationConfigurationId: 'installation',
          },
        };
        response = Response.json({
          kind: 'provisioned',
          resource: { id: store.id },
        });
      } else if (url.pathname === '/v1/storage/stores/store') {
        calls.push({ path, options });
        if (!store) throw { status: 404 };
        return { store };
      } else if (url.pathname === '/v1/storage/stores/store/connections') {
        if (options.method === 'POST') {
          connections.push({
            projectId: options.body.projectId,
            envVarEnvironments: options.body.envVarEnvironments,
            envVarPrefix: options.body.envVarPrefix,
          });
        }
        response = { connections };
      } else if (url.pathname.endsWith('/env')) {
        response = {
          envs: connections
            .filter(item => url.pathname.includes(`/${item.projectId}/`))
            .map(item => ({
              key: `${item.envVarPrefix}_URL`,
              target: item.envVarEnvironments,
            })),
        };
      } else if (url.pathname === '/v1/microfrontends/groups') {
        response = {
          groups: group ? [group] : [],
          maxMicrofrontendsGroupsPerTeam: 5,
          maxMicrofrontendsPerGroup: 10,
        };
      } else if (url.pathname === '/v1/microfrontends/group') {
        group = {
          group: { id: 'mfe-group', name: options.body.groupName },
          projects: [
            options.body.defaultApp,
            ...options.body.otherApplications,
          ].map(app => ({ id: app.projectId })),
        };
        response = { newMicrofrontendsGroup: { id: group.group.id } };
      } else {
        return fallback(path, options);
      }
      calls.push({ path, options });
      return response;
    }) as Client['fetch'];
  });

  afterEach(() => vi.restoreAllMocks());

  it.each([
    'public choice',
    'free text',
  ])('resumes prompted Marketplace %s unattended after a rejected provisioning request', async kind => {
    await writeFile(
      configFile,
      JSON.stringify({ env: { DATABASE_URL: { resource: 'database' } } })
    );
    client.nonInteractive = false;
    client.stdin.isTTY = true;
    client.isAgent = true;
    client.input = {
      text: vi.fn().mockResolvedValue('iad1'),
      select: vi.fn().mockResolvedValue('free'),
    } as unknown as Client['input'];
    const fetch = client.fetch;
    if (kind === 'free text')
      client.fetch = vi.fn(async (path, options) => {
        const result = (await fetch(path, options)) as any;
        if (path === '/v2/integrations/integration/neon')
          result.products[0].metadataSchema.properties.region['ui:control'] =
            'input';
        return result;
      }) as Client['fetch'];
    mocks.provision.mockRejectedValueOnce({ status: 422 });
    let runId = '';
    try {
      await deployTemplate(client, 'starter', flags());
    } catch (error: any) {
      runId = error.data.runId;
    }
    expect(runId).not.toBe('');
    const saved = JSON.parse(
      await readFile(join(directory, 'template-runs', `${runId}.json`), 'utf8')
    );
    expect(saved.resourceSelections.database).toMatchObject({
      plan: 'free',
      metadata: kind === 'free text' ? {} : { region: 'iad1' },
    });
    if (kind === 'free text')
      await writeFile(
        configFile,
        JSON.stringify({
          env: { DATABASE_URL: { resource: 'database' } },
          resources: { database: { metadata: { region: 'iad1' } } },
        })
      );
    client.nonInteractive = true;
    vi.mocked(client.input.text).mockRejectedValue(
      new Error('Must not prompt')
    );
    vi.mocked(client.input.select).mockRejectedValue(
      new Error('Must not prompt')
    );
    const result = await deployTemplate(client, 'starter', {
      ...flags(),
      '--resume': runId,
    });
    expect(result.deployments.every(item => item.state === 'READY')).toBe(true);
    expect(
      mutationCalls().filter(call => call.path === '/v11/projects')
    ).toHaveLength(2);
    expect(
      mutationCalls().filter(
        call => call.path === '/v1/integrations/github-create-repo'
      )
    ).toHaveLength(1);
  });

  it('explains microfrontend name conflicts without suggesting an unsafe rename', async () => {
    projects.existing = {
      id: 'existing',
      name: 'web',
      accountId: 'team',
      rootDirectory: '',
      link: { type: 'github', repoId: 999 },
    };
    await expect(
      deployTemplate(client, 'starter', flags())
    ).rejects.toMatchObject({
      reason: 'conflict',
      message: expect.stringContaining('application keys'),
      data: { project: 'web' },
    });
    expect(mutationCalls()).toEqual([]);
  });

  it.each([
    'project name',
    'billing plan',
  ])('rejects changes to the recorded %s before resume mutations', async change => {
    const result = await deployTemplate(client, 'starter', flags());
    const config = JSON.parse(await readFile(configFile, 'utf8'));
    if (change === 'project name')
      config.projects = { web: { name: 'renamed-web' } };
    else config.resources.database.plan = 'another-plan';
    await writeFile(configFile, JSON.stringify(config));
    const before = mutationCalls().length;
    await expect(
      deployTemplate(client, 'starter', {
        ...flags(),
        '--resume': result.runId,
      })
    ).rejects.toMatchObject({ reason: 'run_mismatch' });
    expect(mutationCalls()).toHaveLength(before);
  });

  it('passes prepared plans, metadata, environment connections, and source routes into deployment and resume', async () => {
    const result = await deployTemplate(client, 'starter', flags());
    expect(result.deployments).toEqual([
      expect.objectContaining({ project: 'web', state: 'READY' }),
      expect.objectContaining({ project: 'docs', state: 'READY' }),
    ]);
    const provision = calls.find(call =>
      call.path.endsWith('/marketplace/auto-provision/postgres')
    );
    expect(provision?.options.body).toEqual({
      name: 'site-database',
      metadata: { region: 'iad1' },
      acceptedPolicies: {},
      source: 'cli',
      billingPlanId: 'free',
      installationId: 'installation',
    });
    expect(connections).toEqual(
      ['project-web', 'project-docs'].map(projectId => ({
        projectId,
        envVarEnvironments: ['production'],
        envVarPrefix: 'DATABASE',
      }))
    );
    const groupCreation = calls.find(
      call => call.path === '/v1/microfrontends/group'
    );
    expect(groupCreation?.options.body).toEqual({
      groupName: 'site',
      defaultApp: { projectId: 'project-web', defaultRoute: '/' },
      otherApplications: [{ projectId: 'project-docs', defaultRoute: '/docs' }],
    });
    const deployCalls = calls.filter(call =>
      call.path.startsWith('/v13/deployments?')
    );
    expect(deployCalls).toHaveLength(2);
    for (const deployment of deployCalls) {
      expect(deployment.options.body.gitSource.sha).toBe(sha);
      expect(calls.indexOf(groupCreation!)).toBeLessThan(
        calls.indexOf(deployment)
      );
      for (const connection of calls.filter(
        call =>
          call.path.endsWith('/connections') && call.options.method === 'POST'
      ))
        expect(calls.indexOf(connection)).toBeLessThan(
          calls.indexOf(deployment)
        );
    }
    const before = mutationCalls().length;
    const resumed = await deployTemplate(client, 'starter', {
      ...flags(),
      '--resume': result.runId,
    });
    expect(resumed).toEqual(result);
    expect(mutationCalls()).toHaveLength(before);
  });

  it.each([
    'invalid routing',
    'disabled plan',
  ] as const)('rejects %s in real preflight before creating anything', async failure => {
    if (failure === 'invalid routing') route = '/invalid path';
    else planDisabled = true;
    await expect(
      deployTemplate(client, 'starter', flags())
    ).rejects.toMatchObject({
      reason:
        failure === 'invalid routing'
          ? 'invalid_microfrontends'
          : 'missing_requirements',
    });
    expect(mutationCalls()).toEqual([]);
    expect(createdRepo).toBe(false);
    expect(store).toBeUndefined();
  });

  it.each([
    'deleted',
    'different installation',
    'different product',
  ] as const)('stops resume when the recorded Marketplace resource is %s', async change => {
    const result = await deployTemplate(client, 'starter', flags());
    if (change === 'deleted') store = undefined;
    else if (change === 'different installation')
      store!.product.integrationConfigurationId = 'unrelated-installation';
    else store!.product.slug = 'other-product';
    const before = mutationCalls().length;
    const resourcesBefore = structuredClone({
      store,
      projects,
      connections,
      group,
    });
    const journalPath = join(
      directory,
      'template-runs',
      `${result.runId}.json`
    );
    const journalBefore = await readFile(journalPath, 'utf8');
    await expect(
      deployTemplate(client, 'starter', {
        ...flags(),
        '--resume': result.runId,
      })
    ).rejects.toMatchObject(
      change === 'deleted' ? { status: 404 } : { reason: 'invalid_resource' }
    );
    expect(mutationCalls()).toHaveLength(before);
    expect({ store, projects, connections, group }).toEqual(resourcesBefore);
    expect(await readFile(journalPath, 'utf8')).toBe(journalBefore);
  });

  it.each([
    'deleted',
    'different owner',
  ] as const)('stops resume when a recorded project is %s', async change => {
    const result = await deployTemplate(client, 'starter', flags());
    if (change === 'deleted') delete projects['project-web'];
    else projects['project-web'].accountId = 'unrelated-team';
    const before = mutationCalls().length;
    const resourcesBefore = structuredClone({
      store,
      projects,
      connections,
      group,
    });
    await expect(
      deployTemplate(client, 'starter', {
        ...flags(),
        '--resume': result.runId,
      })
    ).rejects.toMatchObject({
      reason: change === 'deleted' ? 'deployment_failed' : 'project_changed',
      data: { runId: result.runId, stage: 'projects' },
    });
    expect(mutationCalls()).toHaveLength(before);
    expect({ store, projects, connections, group }).toEqual(resourcesBefore);
  });
});

const eve = {
  ...template,
  id: 'eve-memory-agent',
  slug: 'eve-memory-agent',
  name: 'Eve Memory Agent',
  manifest: {
    ...template.manifest,
    source: { url: 'https://github.com/vercel-labs/eve-memory-agent-template' },
    projects: [{ name: 'eve-memory-agent', rootDirectory: '' }],
    blobs: [{ key: 'stores-0', access: 'private' as const, optional: false }],
    connectors: [
      {
        key: 'connect-0',
        type: 'slack',
        env: 'SLACK_CONNECTOR',
        triggers: true,
        triggerPath: '/eve/v1/slack',
      },
    ],
  },
};

async function prepareEve(
  options: {
    authorized?: boolean;
    access?: string;
    failTrigger?: boolean;
    legacyStoreList?: boolean;
    existing?: boolean;
  } = {}
) {
  mocks.get.mockResolvedValue(structuredClone(eve));
  const config = join(directory, 'eve.json');
  await writeFile(
    config,
    JSON.stringify({
      connectors: { 'connect-0': { id: 'scl_slack' } },
      ...(options.existing
        ? { blobs: { 'stores-0': { existingId: 'store_blob' } } }
        : {}),
    })
  );
  const connector = {
    id: 'scl_slack',
    uid: 'slack/eve',
    ownerId: 'team',
    type: 'slack',
    supportsTriggers: true,
    triggers: { enabled: true },
    triggerDestinations: [{ projectId: 'unrelated', path: '/keep' }],
  };
  const fetch = client.fetch.bind(client);
  let attached = false;
  client.fetch = vi.fn(async (path, request) => {
    const opts = request as Record<string, any> | undefined;
    if (path.startsWith('/v1/storage/') || path.startsWith('/v1/connect/')) {
      calls.push({ path, options: opts ?? {} });
      if (path.startsWith('/v1/storage/stores?'))
        return options.legacyStoreList
          ? { stores: [] }
          : { stores: [], pagination: { cursor: null, hasMore: false } };
      if (path === '/v1/storage/stores/blob')
        return { store: { id: 'store_blob' } };
      if (path === '/v1/storage/stores/store_blob')
        return {
          store: {
            id: 'store_blob',
            type: 'blob',
            access: options.access ?? 'private',
            billingState: 'active',
          },
        };
      if (path.endsWith('/connections'))
        return {
          connections: [
            {
              projectId: 'project-site',
              envVarEnvironments: ['production'],
              envVarPrefix: 'BLOB',
            },
          ],
        };
      if (path === '/v1/connect/connectors/scl_slack')
        return structuredClone(connector);
      if (path === '/v1/connect/token-info/scl_slack') {
        if (options.authorized === false) throw { status: 403 };
        return {
          token: {
            expiresAt: Date.now() + 60_000,
            obscuredToken: 'provider-secret',
          },
        };
      }
      if (path.endsWith('/projects/project-site')) {
        if (opts?.method === 'POST') {
          attached = true;
          return {};
        }
        if (!attached) throw { status: 404 };
        return { enabledEnvironments: ['production'] };
      }
      if (path.endsWith('/trigger-destinations')) {
        connector.triggerDestinations = opts?.body.destinations;
        if (options.failTrigger) throw new Error('ambiguous provider timeout');
        return {};
      }
      throw new Error(`Unexpected Eve API path: ${path}`);
    }
    if (path.endsWith('/env'))
      return {
        envs: [
          { key: 'SLACK_CONNECTOR', target: ['production'] },
          { key: 'BLOB_READ_WRITE_TOKEN', target: ['production'] },
        ],
      };
    return fetch(path, request);
  }) as Client['fetch'];
  mocks.connect.mockImplementation(async (...args) => {
    const { connectResourceToProject } = await vi.importActual<
      typeof import('../../../../src/util/integration-resource/connect-resource-to-project')
    >('../../../../src/util/integration-resource/connect-resource-to-project');
    return connectResourceToProject(
      ...(args as Parameters<typeof connectResourceToProject>)
    );
  });
  return { config, connector };
}

const mutations = () =>
  calls.filter(
    call =>
      ['POST', 'PATCH'].includes(String(call.options.method)) &&
      !call.path.startsWith('/v1/connect/token-info/')
  );

describe('Eve Blob and Slack acceptance flow (provider APIs mocked)', () => {
  it.each([
    false,
    true,
  ])('creates and resumes Eve without duplicate mutations (legacy store list: %s)', async legacyStoreList => {
    const { config, connector } = await prepareEve({ legacyStoreList });
    const flags = {
      '--repo': 'acme/site',
      '--yes': true,
      '--prod': true,
      '--config': config,
    };
    const result = await deployTemplate(client, 'eve-memory-agent', flags);
    expect(
      JSON.parse(
        calls.find(call => call.path === '/v1/storage/stores/blob')?.options
          .body
      )
    ).toMatchObject({ access: 'private', region: 'iad1' });
    expect(
      calls.find(call => call.path === '/v11/projects')?.options.body
        .environmentVariables
    ).toEqual([
      {
        key: 'SLACK_CONNECTOR',
        value: 'slack/eve',
        type: 'encrypted',
        target: ['production'],
      },
    ]);
    expect(connector.triggerDestinations).toEqual([
      { projectId: 'unrelated', path: '/keep' },
      { projectId: 'project-site', path: '/eve/v1/slack' },
    ]);
    expect(
      calls.findIndex(call => call.path.endsWith('/trigger-destinations'))
    ).toBeLessThan(
      calls.findIndex(call => call.path.split('?')[0] === '/v13/deployments')
    );
    const count = mutations().length;
    await deployTemplate(client, 'eve-memory-agent', {
      ...flags,
      '--resume': result.runId,
    });
    expect(mutations()).toHaveLength(count);
    const saved = await readFile(
      join(directory, 'template-runs', `${result.runId}.json`),
      'utf8'
    );
    expect(saved).not.toContain('provider-secret');
    expect(
      mocks.created.mock.calls.map(([, entity, id]) => [entity, id])
    ).toEqual([
      ['project', 'project-site'],
      ['blob-store', 'store_blob'],
      ['deployment', 'dpl-project-site'],
    ]);
    expect(result.connectors).toEqual({
      'connect-0': { id: 'scl_slack', uid: 'slack/eve' },
    });
  });
  it('configures main-branch triggers for the first Production deployment without --prod', async () => {
    const { config } = await prepareEve();
    await expect(
      deployTemplate(client, 'eve-memory-agent', {
        '--repo': 'acme/site',
        '--yes': true,
        '--config': config,
      })
    ).resolves.toMatchObject({
      deployments: [expect.objectContaining({ state: 'READY' })],
    });
    expect(
      calls.find(call => call.path.split('?')[0] === '/v13/deployments')
        ?.options.body.target
    ).toBe('production');
  });
  it('does not treat --yes as Slack authorization', async () => {
    const { config } = await prepareEve({ authorized: false });
    await expect(
      deployTemplate(client, 'eve-memory-agent', {
        '--repo': 'acme/site',
        '--yes': true,
        '--prod': true,
        '--config': config,
      })
    ).rejects.toMatchObject({
      reason: 'connect_setup_required',
      actionRequired: true,
      data: { connectorId: 'scl_slack', action: 'authorize_connector' },
    });
    expect(mutations()).toHaveLength(0);
  });
  it('rejects an existing public store for a private template before creating anything', async () => {
    const { config } = await prepareEve({ existing: true, access: 'public' });
    await expect(
      deployTemplate(client, 'eve-memory-agent', {
        '--repo': 'acme/site',
        '--yes': true,
        '--prod': true,
        '--config': config,
      })
    ).rejects.toMatchObject({ reason: 'blob_setup_required' });
    expect(mutations()).toHaveLength(0);
  });
  it.each([
    'disabled',
    'capacity',
    'team',
    'method',
  ])('rejects %s connector prerequisites before mutations', async issue => {
    const { config, connector } = await prepareEve();
    if (issue === 'disabled') connector.triggers.enabled = false;
    if (issue === 'capacity')
      connector.triggerDestinations = ['one', 'two', 'three'].map(
        projectId => ({ projectId, path: '/keep' })
      );
    if (issue === 'team') connector.ownerId = 'other-team';
    if (issue === 'method')
      mocks.get.mockResolvedValue({
        ...eve,
        manifest: {
          ...eve.manifest,
          connectors: [{ ...eve.manifest.connectors[0], method: 'oauth' }],
        },
      });
    await expect(
      deployTemplate(client, 'eve-memory-agent', {
        '--repo': 'acme/site',
        '--yes': true,
        '--prod': true,
        '--config': config,
      })
    ).rejects.toMatchObject({ actionRequired: true });
    expect(mutations()).toHaveLength(0);
  });
  it('reuses a selected private Blob store', async () => {
    const { config } = await prepareEve({ existing: true });
    await deployTemplate(client, 'eve-memory-agent', {
      '--repo': 'acme/site',
      '--yes': true,
      '--prod': true,
      '--config': config,
    });
    expect(calls.some(call => call.path === '/v1/storage/stores/blob')).toBe(
      false
    );
    expect(
      calls.some(
        call => call.path === '/v1/storage/stores/store_blob/connections'
      )
    ).toBe(true);
  });
  it('rejects conflicting Blob names before creating resources', async () => {
    const { config } = await prepareEve();
    const fetch = client.fetch.bind(client);
    client.fetch = vi.fn(async (path, options) =>
      path.startsWith('/v1/storage/stores?')
        ? {
            stores: [{ name: 'SITE-STORES-0' }],
            pagination: { cursor: null, hasMore: false },
          }
        : fetch(path, options)
    ) as Client['fetch'];
    await expect(
      deployTemplate(client, 'eve-memory-agent', {
        '--repo': 'acme/site',
        '--yes': true,
        '--prod': true,
        '--config': config,
      })
    ).rejects.toMatchObject({ reason: 'conflict' });
    expect(mutations()).toHaveLength(0);
  });
  it('requires reconciliation after a trigger timeout and does not repeat the mutation', async () => {
    const { config } = await prepareEve({ failTrigger: true });
    const flags = {
      '--repo': 'acme/site',
      '--yes': true,
      '--prod': true,
      '--config': config,
    };
    let failure: any;
    try {
      await deployTemplate(client, 'eve-memory-agent', flags);
    } catch (error) {
      failure = error;
    }
    expect(failure.data.pending).toBe('trigger:connect-0:eve-memory-agent');
    expect(
      calls.some(call => call.path.split('?')[0] === '/v13/deployments')
    ).toBe(false);
    const count = mutations().length;
    await expect(
      deployTemplate(client, 'eve-memory-agent', {
        ...flags,
        '--resume': failure.data.runId,
      })
    ).rejects.toMatchObject({ reason: 'unknown_outcome' });
    expect(mutations()).toHaveLength(count);
    const contents = JSON.parse(await readFile(config, 'utf8'));
    await writeFile(
      config,
      JSON.stringify({
        ...contents,
        reconcile: {
          operation: failure.data.pending,
          receipt: { id: 'scl_slack' },
        },
      })
    );
    await deployTemplate(client, 'eve-memory-agent', {
      ...flags,
      '--resume': failure.data.runId,
    });
    expect(
      calls.filter(call => call.path.endsWith('/trigger-destinations'))
    ).toHaveLength(1);
    expect(
      calls.filter(call => call.path === '/v1/storage/stores/blob')
    ).toHaveLength(1);
  });
});

async function genericConnectorFlow(
  managed: boolean,
  options: { service?: string; existing?: boolean } = {}
) {
  const service = options.service ?? 'future-service';
  const type = managed ? 'oauth' : 'api-key';
  const connector = {
    id: 'scl_generic',
    uid: `${service}/template`,
    service,
    type,
    connectionMethod: type,
    supportedSubjectTypes: ['app'],
  };
  mocks.get.mockResolvedValue({
    ...template,
    manifest: {
      ...template.manifest,
      requiredEnv: ['SERVICE_CONNECTOR'],
      connectors: [
        {
          key: 'connect-0',
          type,
          service,
          method: type,
          env: 'SERVICE_CONNECTOR',
        },
      ],
    },
  });
  client.nonInteractive = false;
  client.stdin.isTTY = true;
  client.stdout = { columns: 100 } as Client['stdout'];
  client.input = {
    text: vi.fn().mockResolvedValue('acme/site'),
    password: vi.fn().mockResolvedValue('credential-secret'),
    confirm: vi.fn().mockResolvedValue(true),
    select: vi.fn().mockResolvedValue(connector.id),
  } as unknown as Client['input'];
  mocks.browserResult.mockResolvedValue({ clientId: connector.id });
  const fetch = client.fetch.bind(client);
  client.fetch = vi.fn(async (path, request) => {
    if (path.startsWith('/v1/connect/')) {
      const opts = request as Record<string, any> | undefined;
      calls.push({ path, options: opts ?? {} });
      if (path.startsWith('/v1/connect/connectors?'))
        return { clients: options.existing ? [connector] : [], cursor: null };
      if (path.startsWith('/v1/connect/services/'))
        return {
          name: 'Registry service',
          connectionMethods: [
            {
              connectionMethod: type,
              label: managed ? 'OAuth' : 'API Key',
              type: { type },
              create: { managed, manual: !managed },
            },
          ],
        };
      if (path.startsWith('/v1/connect/connectors/managed'))
        throw { status: 422, registerUrl: 'https://vercel.com/connect/setup' };
      if (
        path === '/v1/connect/connectors' ||
        path === '/v1/connect/connectors/scl_generic'
      )
        return connector;
      if (path === '/v1/connect/token-info/scl_generic')
        return { token: { expiresAt: Date.now() + 60_000 } };
      if (path.endsWith('/projects/project-site'))
        return { enabledEnvironments: ['production'] };
      throw new Error(`Unexpected connector path: ${path}`);
    }
    if (path.endsWith('/env'))
      return { envs: [{ key: 'SERVICE_CONNECTOR', target: ['production'] }] };
    return fetch(path, request);
  }) as Client['fetch'];
  return connector;
}

describe('provider-independent one-command setup', () => {
  it('returns missing connector setup without prompting or opening authorization for --format JSON', async () => {
    await genericConnectorFlow(true);
    await expect(
      deployTemplate(client, 'starter', {
        '--repo': 'acme/site',
        '--yes': true,
        '--format': 'JSON',
      })
    ).rejects.toMatchObject({ reason: 'connect_setup_required' });
    expect(client.input.text).not.toHaveBeenCalled();
    expect(client.input.select).not.toHaveBeenCalled();
    expect(client.input.password).not.toHaveBeenCalled();
    expect(mocks.browser).not.toHaveBeenCalled();
    expect(
      calls.every(call => !call.options.method || call.options.method === 'GET')
    ).toBe(true);
  });

  it.each([
    'notion',
    'github',
    'future-service',
  ])('sets up %s through Connect and continues deployment without a config file', async service => {
    const connector = await genericConnectorFlow(true, { service });
    client.isAgent = true;
    const result = await deployTemplate(client, 'starter', {});
    expect(client.input.text).toHaveBeenCalledOnce();
    expect(mocks.browser).toHaveBeenCalledWith(
      'https://vercel.com/connect/setup'
    );
    expect(
      calls.find(call => call.path.startsWith('/v1/connect/connectors/managed'))
        ?.options.body
    ).toMatchObject({
      service,
      connectionMethod: 'oauth',
      triggers: { enabled: false },
    });
    expect(
      calls.find(call => call.path === '/v11/projects')?.options.body
        .environmentVariables
    ).toContainEqual({
      key: 'SERVICE_CONNECTOR',
      value: connector.uid,
      type: 'encrypted',
      target: ['production'],
    });
    expect(result.deployments).toHaveLength(1);
    expect(
      calls.findIndex(call =>
        call.path.startsWith('/v1/connect/connectors/managed')
      )
    ).toBeLessThan(
      calls.findIndex(
        call => call.path === '/v1/integrations/github-create-repo'
      )
    );
    const before = mutations().length;
    await deployTemplate(client, 'starter', {
      '--resume': result.runId,
      '--yes': true,
    });
    expect(mutations()).toHaveLength(before);
    expect(mocks.browser).toHaveBeenCalledOnce();
    const journal = await readFile(
      join(directory, 'template-runs', `${result.runId}.json`),
      'utf8'
    );
    expect(journal).not.toContain('request_code');
    expect(journal).not.toContain('verifier');
  });
  it('prompts for API Key credentials through Connect and keeps them out of the journal', async () => {
    await genericConnectorFlow(false, { service: 'resend' });
    const result = await deployTemplate(client, 'starter', {});
    expect(client.input.password).toHaveBeenCalledWith(
      expect.objectContaining({ mask: true })
    );
    expect(client.input.text).toHaveBeenCalledOnce();
    expect(
      calls.find(call => call.path === '/v1/connect/connectors')?.options.body
    ).toMatchObject({
      service: 'resend',
      connectionMethod: 'api-key',
      data: { values: [{ value: 'credential-secret' }] },
    });
    expect(mocks.browser).not.toHaveBeenCalled();
    const journal = await readFile(
      join(directory, 'template-runs', `${result.runId}.json`),
      'utf8'
    );
    expect(journal).not.toContain('credential-secret');
    expect(journal).not.toContain('values');
  });
  it('offers a matching existing connector instead of requiring its ID', async () => {
    await genericConnectorFlow(true, { service: 'notion', existing: true });
    let spinnerActive = false;
    vi.mocked(output.spinner).mockImplementation(() => {
      spinnerActive = true;
    });
    vi.mocked(output.stopSpinner).mockImplementation(() => {
      spinnerActive = false;
    });
    vi.mocked(client.input.select).mockImplementation(async () => {
      expect(output.spinner).toHaveBeenCalledWith(
        'Loading available connections…',
        100
      );
      expect(spinnerActive).toBe(false);
      return 'scl_generic';
    });
    await deployTemplate(client, 'starter', {});
    expect(client.input.select).toHaveBeenCalledWith(
      expect.objectContaining({
        choices: [
          { name: 'Set up a new connection', value: '' },
          expect.any(Separator),
          { name: 'notion/template', value: 'scl_generic' },
        ],
      })
    );
    expect(
      calls.some(call => call.path.startsWith('/v1/connect/connectors/managed'))
    ).toBe(false);
    expect(mocks.browser).not.toHaveBeenCalled();
  });
  it('does not create connectors or open a browser unattended, even with --yes', async () => {
    await genericConnectorFlow(true);
    client.nonInteractive = true;
    await expect(
      deployTemplate(client, 'starter', {
        '--repo': 'acme/site',
        '--yes': true,
      })
    ).rejects.toMatchObject({
      reason: 'connect_setup_required',
      data: { service: 'future-service' },
    });
    expect(mutations()).toHaveLength(0);
    expect(mocks.browser).not.toHaveBeenCalled();
  });
  it('keeps an unfinished browser connector setup pending after a timeout', async () => {
    await genericConnectorFlow(true);
    mocks.browserResult.mockImplementationOnce(
      async (_client: unknown, _verifier: unknown, options: any) => {
        options?.onEnd?.('timeout');
        return null;
      }
    );
    let failure: any;
    try {
      await deployTemplate(client, 'starter', {});
    } catch (error) {
      failure = error;
    }
    expect(failure.data.pending).toBe('connect-create:connect-0');
    const count = mutations().length;
    await expect(
      deployTemplate(client, 'starter', {
        '--resume': failure.data.runId,
        '--yes': true,
      })
    ).rejects.toMatchObject({ reason: 'unknown_outcome' });
    expect(mutations()).toHaveLength(count);
  });

  async function canceledConnectorRun() {
    const connector = await genericConnectorFlow(true);
    let result: unknown = { status: 'canceled', data: null };
    const flowFetch = client.fetch;
    client.fetch = vi.fn(async (path: string, request?: any) => {
      if (path.startsWith('/v1/connect/result/')) {
        calls.push({ path, options: request ?? {} });
        return result;
      }
      return flowFetch(path, request);
    }) as Client['fetch'];
    mocks.browserResult.mockImplementationOnce(
      async (_client: unknown, _verifier: unknown, options: any) => {
        options?.onEnd?.('canceled');
        return null;
      }
    );
    let failure: any;
    try {
      await deployTemplate(client, 'starter', {});
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({
      reason: 'connect_setup_incomplete',
      data: { pending: 'connect-create:connect-0' },
    });
    expect(
      calls.some(call => call.path === '/v1/integrations/github-create-repo')
    ).toBe(false);
    return {
      connector,
      runId: failure.data.runId as string,
      setResult: (value: unknown) => {
        result = value;
      },
    };
  }
  const managedCreations = () =>
    calls.filter(call => call.path.startsWith('/v1/connect/connectors/managed'))
      .length;

  it('keeps a canceled browser connector setup pending until its outcome is known', async () => {
    const { runId } = await canceledConnectorRun();
    const count = mutations().length;
    await expect(
      deployTemplate(client, 'starter', { '--resume': runId, '--yes': true })
    ).rejects.toMatchObject({
      reason: 'unknown_outcome',
      data: { operation: 'connect-create:connect-0', candidates: [] },
    });
    expect(mutations()).toHaveLength(count);
    expect(managedCreations()).toBe(1);
  });

  it('adopts a connector that Connect created before the browser cancel', async () => {
    const { connector, runId, setResult } = await canceledConnectorRun();
    setResult({ status: 'canceled', data: { clientId: connector.id } });
    await deployTemplate(client, 'starter', {
      '--resume': runId,
      '--yes': true,
    });
    const saved = JSON.parse(
      await readFile(join(directory, 'template-runs', `${runId}.json`), 'utf8')
    );
    expect(saved.pending).toBeUndefined();
    expect(saved.receipts['connect-create:connect-0']).toEqual({
      id: connector.id,
    });
    expect(saved.connectorSetups?.['connect-0']).toBeUndefined();
    expect(managedCreations()).toBe(1);
    expect(
      calls.filter(call => call.path.split('?')[0] === '/v13/deployments')
    ).toHaveLength(1);
  });

  const savedRun = async (runId: string) =>
    JSON.parse(
      await readFile(join(directory, 'template-runs', `${runId}.json`), 'utf8')
    );
  async function nothingCreatedConfig(runId: string) {
    const { startedAt } = (await savedRun(runId)).connectorSetups['connect-0'];
    const config = join(directory, 'nothing-created.json');
    await writeFile(
      config,
      JSON.stringify({
        reconcile: {
          operation: 'connect-create:connect-0',
          nothingCreated: true,
          startedAt,
        },
      })
    );
    return config;
  }

  it('retries a canceled connector setup after the user confirms nothing was created for that attempt', async () => {
    const { runId } = await canceledConnectorRun();
    const config = await nothingCreatedConfig(runId);
    await deployTemplate(client, 'starter', {
      '--resume': runId,
      '--config': config,
      '--yes': true,
    });
    expect(managedCreations()).toBe(2);
    // The recorded setup's result is checked before preflight and again
    // under the run lock, right before retrying.
    expect(
      calls.filter(call => call.path.startsWith('/v1/connect/result/'))
    ).toHaveLength(2);
    expect(
      calls.filter(call => call.path.split('?')[0] === '/v13/deployments')
    ).toHaveLength(1);
  });

  it('does not reuse nothingCreated for a later attempt', async () => {
    const { runId } = await canceledConnectorRun();
    const config = await nothingCreatedConfig(runId);
    mocks.browserResult.mockImplementationOnce(
      async (_client: unknown, _verifier: unknown, options: any) => {
        options?.onEnd?.('timeout');
        return null;
      }
    );
    await expect(
      deployTemplate(client, 'starter', {
        '--resume': runId,
        '--config': config,
        '--yes': true,
      })
    ).rejects.toMatchObject({ reason: 'connect_setup_incomplete' });
    expect(managedCreations()).toBe(2);
    // The printed resume command keeps the same config.
    await expect(
      deployTemplate(client, 'starter', {
        '--resume': runId,
        '--config': config,
        '--yes': true,
      })
    ).rejects.toMatchObject({
      reason: 'unknown_outcome',
      message: expect.stringContaining('must name the setup attempt'),
    });
    expect(managedCreations()).toBe(2);
    expect((await savedRun(runId)).pending).toBe('connect-create:connect-0');
  });

  it('does not retry when another resume finds the connector during preflight', async () => {
    const { connector, runId } = await canceledConnectorRun();
    const config = await nothingCreatedConfig(runId);
    const runFile = join(directory, 'template-runs', `${runId}.json`);
    const flowFetch = client.fetch;
    client.fetch = vi.fn(async (path: string, request?: any) => {
      // After this resume's early check, before it takes the main lock,
      // another resume records the connector Connect created late.
      if (path.startsWith('/v1/integrations/git-namespaces')) {
        const saved = JSON.parse(await readFile(runFile, 'utf8'));
        saved.connectorSetups['connect-0'].clientId = connector.id;
        await writeFile(runFile, JSON.stringify(saved));
      }
      return flowFetch(path, request);
    }) as Client['fetch'];
    await expect(
      deployTemplate(client, 'starter', {
        '--resume': runId,
        '--config': config,
        '--yes': true,
      })
    ).rejects.toMatchObject({
      reason: 'unknown_outcome',
      data: { connectorId: connector.id },
    });
    expect(managedCreations()).toBe(1);
    const saved = await savedRun(runId);
    expect(saved.pending).toBe('connect-create:connect-0');
    expect(saved.connectorSetups['connect-0'].clientId).toBe(connector.id);
  });

  it('points an unattended retry at reconciliation instead of a connector ID', async () => {
    const { runId } = await canceledConnectorRun();
    const config = await nothingCreatedConfig(runId);
    client.nonInteractive = true;
    client.stdin.isTTY = false;
    await expect(
      deployTemplate(client, 'starter', {
        '--resume': runId,
        '--config': config,
        '--yes': true,
      })
    ).rejects.toMatchObject({
      reason: 'connect_setup_required',
      message: expect.stringContaining('reconcile.receipt.id'),
      data: { runId, operation: 'connect-create:connect-0' },
    });
    expect(managedCreations()).toBe(1);
    expect((await savedRun(runId)).pending).toBe('connect-create:connect-0');
  });
  it('uses the same creation confirmation for templates with triggers', async () => {
    const { config } = await prepareEve();
    client.nonInteractive = false;
    client.stdin.isTTY = true;
    client.input = {
      text: vi.fn().mockResolvedValue('acme/site'),
      confirm: vi.fn().mockResolvedValue(true),
    } as unknown as Client['input'];
    await deployTemplate(client, 'eve-memory-agent', { '--config': config });
    expect(client.input.confirm).toHaveBeenCalledExactlyOnceWith(
      'Create the repository, project, and selected resources?',
      false
    );
    expect(
      calls.find(call => call.path.split('?')[0] === '/v13/deployments')
        ?.options.body.target
    ).toBe('production');
  });
});

describe('template deployment review fixes', () => {
  const journalFile = (runId: string) =>
    join(directory, 'template-runs', `${runId}.json`);

  it('renames a project the API rejected and resumes the same run', async () => {
    const fetch = client.fetch;
    client.fetch = vi.fn(async (path: string, options: any = {}) => {
      if (path === '/v11/projects' && options.body?.name === 'taken-name') {
        calls.push({ path, options });
        throw { status: 400, code: 'invalid_name' };
      }
      return fetch(path, options);
    }) as unknown as Client['fetch'];
    await writeFile(
      join(directory, 'first.json'),
      JSON.stringify({ projects: { starter: { name: 'taken-name' } } })
    );
    let runId = '';
    await expect(
      deployTemplate(client, 'starter', {
        '--repo': 'acme/site',
        '--config': 'first.json',
        '--yes': true,
      }).catch(error => {
        runId = error.data.runId;
        throw error;
      })
    ).rejects.toBeTruthy();
    const failed = JSON.parse(await readFile(journalFile(runId), 'utf8'));
    expect(failed.pending).toBeUndefined();
    expect(failed.receipts.repository).toBeDefined();
    await writeFile(
      join(directory, 'second.json'),
      JSON.stringify({ projects: { starter: { name: 'good-name' } } })
    );
    const result = await deployTemplate(client, 'starter', {
      '--resume': runId,
      '--config': 'second.json',
      '--yes': true,
    });
    expect(result.projects).toEqual({ starter: 'project-good-name' });
    const saved = JSON.parse(await readFile(journalFile(runId), 'utf8'));
    expect(saved.projectNames).toEqual({ starter: 'good-name' });
    expect(
      calls.filter(call => call.path === '/v1/integrations/github-create-repo')
    ).toHaveLength(1);
  });

  it('keeps the recorded name of a project this run already created', async () => {
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
    });
    await writeFile(
      join(directory, 'renamed.json'),
      JSON.stringify({ projects: { starter: { name: 'other-name' } } })
    );
    const before = mutations();
    await expect(
      deployTemplate(client, 'starter', {
        '--resume': result.runId,
        '--config': 'renamed.json',
        '--yes': true,
      })
    ).rejects.toMatchObject({
      reason: 'run_mismatch',
      data: { project: 'site', templateProject: 'starter' },
    });
    expect(mutations()).toEqual(before);
  });

  it('resumes when the config lists the same choices in a different key order', async () => {
    const entry = structuredClone(template);
    entry.manifest.blobs = [
      { key: 'media', access: 'public', optional: true },
    ] as any;
    mocks.get.mockResolvedValue(entry);
    const fetch = client.fetch;
    client.fetch = vi.fn(async (path: string, options: any = {}) => {
      if (path.startsWith('/v1/storage/stores/store_1')) {
        calls.push({ path, options });
        if (path.endsWith('/connections'))
          return {
            connections: [
              {
                projectId: 'project-site',
                envVarEnvironments: ['production'],
                envVarPrefix: 'BLOB',
              },
            ],
          };
        return {
          store: {
            id: 'store_1',
            name: 'media-store',
            type: 'blob',
            access: 'public',
          },
        };
      }
      if (path.endsWith('/env'))
        return {
          envs: [{ key: 'BLOB_READ_WRITE_TOKEN', target: ['production'] }],
        };
      return fetch(path, options);
    }) as unknown as Client['fetch'];
    await writeFile(
      join(directory, 'ordered.json'),
      JSON.stringify({
        projects: { starter: { name: 'site' } },
        blobs: { media: { existingId: 'store_1', region: 'iad1' } },
      })
    );
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--config': 'ordered.json',
      '--yes': true,
    });
    await writeFile(
      join(directory, 'reordered.json'),
      JSON.stringify({
        blobs: { media: { region: 'iad1', existingId: 'store_1' } },
        projects: { starter: { name: 'site' } },
      })
    );
    const before = mutations();
    expect(
      await deployTemplate(client, 'starter', {
        '--resume': result.runId,
        '--config': 'reordered.json',
        '--yes': true,
      })
    ).toEqual(result);
    expect(mutations()).toEqual(before);
  });

  it('rechecks the run after taking its lock', async () => {
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
    });
    const fetch = client.fetch;
    client.fetch = vi.fn(async (path: string, options: any = {}) => {
      // Another process records a pending mutation after this one's
      // pre-lock checks passed.
      if (path.startsWith('/v1/integrations/git-namespaces')) {
        const saved = JSON.parse(
          await readFile(journalFile(result.runId), 'utf8')
        );
        saved.pending = 'deployment:starter';
        await writeFile(journalFile(result.runId), JSON.stringify(saved));
      }
      return fetch(path, options);
    }) as unknown as Client['fetch'];
    const before = mutations();
    await expect(
      deployTemplate(client, 'starter', {
        '--resume': result.runId,
        '--yes': true,
      })
    ).rejects.toMatchObject({
      reason: 'unknown_outcome',
      data: { operation: 'deployment:starter' },
    });
    expect(mutations()).toEqual(before);
  });

  it('checks a new deployment environment without fetching it again', async () => {
    await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
    });
    expect(
      calls.filter(call => call.path === '/v13/deployments/dpl-project-site')
    ).toHaveLength(1);
  });

  it('resolves an explicit scope after logging in to resume a run', async () => {
    const result = await deployTemplate(client, 'starter', {
      '--repo': 'acme/site',
      '--yes': true,
    });
    client.authConfig = {};
    client.nonInteractive = false;
    client.stdin.isTTY = true;
    client.config.currentTeam = 'team-from-login';
    client.setArgv([
      'node',
      'vercel',
      'templates',
      'deploy',
      '--scope',
      'team',
    ]);
    mocks.login.mockImplementation(async (loginClient: Client) => {
      loginClient.authConfig.token = 'new-token';
      return 0;
    });
    mocks.scope.mockImplementation(async () => ({
      team: {
        id: client.config.currentTeam,
        slug: 'acme',
        billing: { plan: 'pro' },
      },
      user: { id: 'user' },
    }));
    const before = mutations();
    expect(
      await deployTemplate(client, 'starter', {
        '--resume': result.runId,
        '--yes': true,
      })
    ).toEqual(result);
    expect(mocks.selectOrg).toHaveBeenCalledWith(
      client,
      'Which Vercel team?',
      undefined,
      false,
      expect.anything()
    );
    expect(client.config.currentTeam).toBe('team');
    expect(mutations()).toEqual(before);
  });

  it('reports a rejected token as login_required before mutations', async () => {
    mocks.scope.mockRejectedValue(new InvalidToken());
    await expect(
      deployTemplate(client, 'starter', {
        '--repo': 'acme/site',
        '--yes': true,
      })
    ).rejects.toMatchObject({ reason: 'login_required' });
    expect(mutations()).toEqual([]);
  });

  it('prints the team once in an interactive deploy', async () => {
    client.nonInteractive = false;
    client.stdin.isTTY = true;
    client.input = {
      confirm: vi.fn().mockResolvedValue(true),
    } as unknown as Client['input'];
    await deployTemplate(client, 'starter', { '--repo': 'acme/site' });
    const teamRows = vi
      .mocked(output.print)
      .mock.calls.map(([line]) => String(line))
      .filter(line => /^\s*Team\s/.test(line));
    expect(teamRows).toHaveLength(1);
  });
});
