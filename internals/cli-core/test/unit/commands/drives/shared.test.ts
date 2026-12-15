import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { outputJsonSync } from 'fs-extra';
import { join } from 'path';
import {
  nextStep,
  pinnedArgv,
  reportError,
  resolveProject,
} from '../../../../src/commands/drives/shared';
import { startJsonOutput } from '../../../../src/util/json-output';
import chars from '../../../../src/util/output/chars';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import {
  defaultProject,
  useProject,
  useUnknownProject,
} from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

describe('drives project resolution', () => {
  beforeEach(() => {
    client.reset();
    client.cwd = setupTmpDir();
    client.config.currentTeam = 'team_dummy';
    client.setArgv('drives', 'list', '--json');
    for (const variable of [
      'VERCEL_ORG_ID',
      'VERCEL_PROJECT_ID',
      'NOW_ORG_ID',
      'NOW_PROJECT_ID',
    ]) {
      vi.stubEnv(variable, undefined);
    }
    useUser();
    useTeams('team_dummy', { failNoAccess: true, apiVersion: 1 });
    useProject({
      ...defaultProject,
      id: 'prj_drives',
      name: 'app',
      accountId: 'team_dummy',
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function jsonError() {
    expect(client.stdout.getFullOutput()).toBe('');
    const stderr = client.stderr.getFullOutput();
    expect(stderr.trim().split('\n')).toHaveLength(1);
    expect(stderr).not.toContain('\u001b');
    return JSON.parse(stderr);
  }

  it.each([
    ['linked', ''],
    ['linked', ' \t '],
    ['pinned', ''],
    ['pinned', ' \t '],
  ])('rejects an empty explicit project with %s context: %j', async (source, project) => {
    outputJsonSync(join(client.cwd, '.vercel/project.json'), {
      orgId: 'team_dummy',
      projectId: 'prj_drives',
    });
    if (source === 'pinned') {
      vi.stubEnv('VERCEL_ORG_ID', 'team_dummy');
      vi.stubEnv('VERCEL_PROJECT_ID', 'prj_drives');
    }
    startJsonOutput(client);
    const fetch = vi.spyOn(client, 'fetch');

    expect(await resolveProject(client, project)).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(jsonError()).toMatchObject({
      reason: 'invalid_arguments',
      message: '--project must be a non-empty project name or ID.',
    });
  });

  it('reports an empty explicit project in human output before requests', async () => {
    const fetch = vi.spyOn(client, 'fetch');

    expect(await resolveProject(client, '')).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toContain(
      '--project must be a non-empty project name or ID.'
    );
  });

  it.each([
    'linked',
    'pinned',
  ])('resolves %s context without team metadata access', async source => {
    if (source === 'pinned') {
      vi.stubEnv('VERCEL_ORG_ID', 'team_dummy');
      vi.stubEnv('VERCEL_PROJECT_ID', 'prj_drives');
    } else {
      outputJsonSync(join(client.cwd, '.vercel/project.json'), {
        orgId: 'team_dummy',
        projectId: 'prj_drives',
      });
    }
    startJsonOutput(client);
    const fetch = vi.spyOn(client, 'fetch');

    expect(await resolveProject(client)).toMatchObject({
      status: 'linked',
      org: { id: 'team_dummy' },
      project: { id: 'prj_drives' },
      target: 'app',
    });
    expect(fetch.mock.calls.some(([path]) => path.includes('/teams/'))).toBe(
      false
    );
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it.each([
    ['VERCEL_ORG_ID', 'team_dummy'],
    ['VERCEL_PROJECT_ID', 'prj_drives'],
  ])('reports a JSON error when only %s is set', async (variable, value) => {
    vi.stubEnv(variable, value);
    startJsonOutput(client);
    const fetch = vi.spyOn(client, 'fetch');

    expect(await resolveProject(client)).toBe(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(jsonError()).toMatchObject({
      status: 'error',
      reason: 'invalid_config',
      message: expect.stringContaining(
        'Set both VERCEL_ORG_ID and VERCEL_PROJECT_ID'
      ),
      next: [{ argv: ['vercel', 'drives', 'list', '--project', '<PROJECT>'] }],
      retryable: false,
    });
  });

  it('reports a JSON error when the pinned project is missing', async () => {
    vi.stubEnv('VERCEL_ORG_ID', 'team_dummy');
    vi.stubEnv('VERCEL_PROJECT_ID', 'prj_missing');
    useUnknownProject();
    startJsonOutput(client);

    expect(await resolveProject(client)).toBe(1);
    expect(jsonError()).toMatchObject({
      status: 'error',
      reason: 'invalid_config',
    });
  });

  it.each([
    ['VERCEL_ORG_ID', 'team_dummy'],
    ['VERCEL_PROJECT_ID', 'prj_drives'],
  ])('preserves the human error when only %s is set', async (variable, value) => {
    vi.stubEnv(variable, value);

    expect(await resolveProject(client)).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toContain('You need to specify both');
  });

  it.each([
    ['VERCEL_ORG_ID', 'team_dummy'],
    ['VERCEL_PROJECT_ID', 'prj_drives'],
  ])('lets --project override a lone %s', async (variable, value) => {
    vi.stubEnv(variable, value);
    client.setArgv('drives', 'list', '--json', '--project', 'app');
    startJsonOutput(client);

    expect(await resolveProject(client, 'app')).toMatchObject({
      status: 'linked',
      project: { id: 'prj_drives' },
    });
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toBe('');
  });

  describe('explicit scope', () => {
    beforeEach(() => {
      useTeams('team_other');
      useProject({
        ...defaultProject,
        id: 'prj_other',
        name: 'other',
        accountId: 'team_other',
      });
      outputJsonSync(join(client.cwd, '.vercel/project.json'), {
        orgId: 'team_other',
        projectId: 'prj_other',
      });
    });

    it.each([
      ['--scope', 'staging'],
      ['--team', 'staging'],
      ['-S', 'staging'],
      ['-T', 'staging'],
      ['--scope=staging'],
      ['--team=staging'],
    ])('rejects a link outside the selected team: %j', async (...scope) => {
      client.setArgv('drives', 'list', '--json', ...scope);
      startJsonOutput(client);

      expect(await resolveProject(client)).toBe(1);
      expect(client.config.currentTeam).toBe('team_dummy');
      expect(jsonError()).toMatchObject({
        reason: 'conflict',
        data: {
          projectId: 'prj_other',
          projectTeamId: 'team_other',
          scopeTeamId: 'team_dummy',
        },
      });
    });

    it('reports a scope mismatch in human mode', async () => {
      client.setArgv('drives', 'list', '--scope', 'staging');

      expect(await resolveProject(client)).toBe(1);
      expect(client.config.currentTeam).toBe('team_dummy');
      expect(client.stdout.getFullOutput()).toBe('');
      expect(client.stderr.getFullOutput()).toContain(
        'The project does not belong to the selected team.'
      );
    });

    it('rejects an environment pin outside the selected team', async () => {
      vi.stubEnv('VERCEL_ORG_ID', 'team_other');
      vi.stubEnv('VERCEL_PROJECT_ID', 'prj_other');
      client.setArgv('drives', 'list', '--json', '--scope', 'staging');
      startJsonOutput(client);

      expect(await resolveProject(client)).toBe(1);
      expect(client.config.currentTeam).toBe('team_dummy');
      expect(jsonError().reason).toBe('conflict');
    });

    it('accepts a linked project in the selected team', async () => {
      outputJsonSync(join(client.cwd, '.vercel/project.json'), {
        orgId: 'team_dummy',
        projectId: 'prj_drives',
      });
      client.setArgv('drives', 'list', '--json', '--scope', 'staging');
      startJsonOutput(client);

      expect(await resolveProject(client)).toMatchObject({
        status: 'linked',
        org: { id: 'team_dummy' },
      });
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('lets --project select a project in the selected team', async () => {
      client.setArgv(
        'drives',
        'list',
        '--json',
        '--scope',
        'staging',
        '--project',
        'app'
      );
      startJsonOutput(client);

      expect(await resolveProject(client, 'app')).toMatchObject({
        status: 'linked',
        org: { id: 'team_dummy' },
        project: { id: 'prj_drives' },
      });
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('uses the linked team when no scope is explicit', async () => {
      startJsonOutput(client);

      expect(await resolveProject(client)).toMatchObject({
        status: 'linked',
        org: { id: 'team_other' },
      });
      expect(client.config.currentTeam).toBe('team_other');
      expect(client.stderr.getFullOutput()).toBe('');
    });
  });
});

function apiErrorJson() {
  expect(client.stdout.getFullOutput()).toBe('');
  const stderr = client.stderr.getFullOutput();
  expect(stderr.trim().split('\n')).toHaveLength(1);
  expect(stderr).not.toContain('\u001b');
  return JSON.parse(stderr);
}

describe('drives API errors', () => {
  const context = {
    action: 'inspect',
    name: 'cache',
    projectTarget: 'acme/web',
  };

  beforeEach(() => {
    client.reset();
    client.setArgv(
      'drives',
      'inspect',
      'cache',
      '--scope',
      'acme',
      '--project',
      'web'
    );
  });

  function apiError(status: number) {
    return Object.assign(new Error('Untrusted API message'), { status });
  }

  it('reports a missing drive by name without printing the API message', () => {
    expect(reportError(client, apiError(404), context)).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toBe(
      `${chars.fatal} Couldn't find drive cache in acme/web.\n`
    );
  });

  it('names the missing project when listing drives', () => {
    startJsonOutput(client);
    expect(
      reportError(client, apiError(404), {
        action: 'list',
        projectTarget: 'acme/web',
      })
    ).toBe(1);
    expect(apiErrorJson()).toMatchObject({
      reason: 'not_found',
      message: "Couldn't find project acme/web.",
      next: [],
    });
  });

  it('suggests logging in without carrying over the failed request flags', () => {
    startJsonOutput(client);
    expect(reportError(client, apiError(401), context)).toBe(1);
    expect(apiErrorJson()).toMatchObject({
      reason: 'login_required',
      next: [{ command: 'vercel login', argv: ['vercel', 'login'] }],
    });
  });

  it.each([
    ['flag', 'Pass a valid token with --token.'],
    ['env', 'Set VERCEL_TOKEN to a valid token.'],
  ] as const)('suggests replacing an explicit %s token', (tokenSource, recovery) => {
    client.authConfig.tokenSource = tokenSource;
    startJsonOutput(client);
    expect(reportError(client, apiError(401), context)).toBe(1);
    expect(apiErrorJson()).toMatchObject({
      reason: 'login_required',
      message: expect.stringContaining(recovery),
      next: [],
    });
    expect(client.stderr.getFullOutput()).not.toContain(
      client.authConfig.token
    );
  });

  it('has no command to suggest when permission is denied', () => {
    startJsonOutput(client);
    expect(reportError(client, apiError(403), context)).toBe(1);
    expect(apiErrorJson()).toMatchObject({
      reason: 'permission_denied',
      message: "You don't have permission to inspect drive cache in acme/web.",
      next: [],
    });
  });

  it('suggests listing drives in the same project when a write may have finished', () => {
    startJsonOutput(client);
    expect(
      reportError(client, apiError(503), {
        ...context,
        action: 'delete',
        mutation: true,
      })
    ).toBe(1);
    expect(apiErrorJson()).toMatchObject({
      reason: 'unknown_outcome',
      next: [
        {
          argv: [
            'vercel',
            'drives',
            'list',
            '--project',
            'web',
            '--scope',
            'acme',
          ],
        },
      ],
      retryable: false,
      data: { httpStatus: 503, remote: 'unknown' },
    });
  });
});

describe('drives next steps', () => {
  beforeEach(() => {
    client.reset();
    client.config.currentTeam = 'team_dummy';
  });

  it('names the resolved team for a grouped scope it cannot copy', () => {
    client.setArgv('drives', 'list', '-yS', 'acme');
    expect(nextStep(client, ['list'], 'List drives').command).toBe(
      'vercel drives list --scope team_dummy'
    );
  });

  it('repeats a non-email scope once', () => {
    client.setArgv(
      'drives',
      'list',
      '--scope',
      'team_other',
      '--scope',
      'acme'
    );
    expect(nextStep(client, ['list'], 'List drives').command).toBe(
      'vercel drives list --scope acme'
    );
  });

  it('prefers --scope over a later --team, as the parser does', () => {
    client.setArgv('drives', 'list', '--scope', 'acme', '--team', 'other');
    expect(nextStep(client, ['list'], 'List drives').command).toBe(
      'vercel drives list --scope acme'
    );
  });

  it('does not repeat a checkout path given with --cwd', () => {
    client.setArgv('drives', 'list', '--cwd', '/tmp/a&calc', '--scope', 'acme');
    const step = nextStep(client, ['list'], 'List drives');
    expect(step.command).toBe('vercel drives list --scope acme');
    expect(step.argv).not.toContain('--cwd');
  });

  it('names the resolved team when it drops --cwd without a scope', () => {
    client.setArgv('drives', 'list', '--cwd', '/tmp/checkout');
    expect(nextStep(client, ['list'], 'List drives').command).toBe(
      'vercel drives list --scope team_dummy'
    );
    client.config.currentTeam = undefined;
    expect(nextStep(client, ['list'], 'List drives').command).toBe(
      "vercel drives list --scope '<SCOPE>'"
    );
  });

  it('uses a placeholder when no team was chosen', () => {
    client.config.currentTeam = '';
    client.setArgv('drives', 'list', '--cwd', '/tmp/checkout');
    expect(nextStep(client, ['list'], 'List drives').command).toBe(
      "vercel drives list --scope '<SCOPE>'"
    );
  });

  it('does not let an empty value swallow the next flag', () => {
    client.setArgv('drives', 'list', '--cwd', '', '--team', 'me@example.com');
    const step = nextStep(client, ['list'], 'List drives');
    expect(step.command).not.toContain('me@example.com');
    expect(step.command).toBe('vercel drives list --scope team_dummy');
  });

  it('drops --local-config from next steps and pins the team', () => {
    client.setArgv('drives', 'list', '--local-config', '/repo/vercel.json');
    expect(nextStep(client, ['list'], 'List drives').command).toBe(
      'vercel drives list --scope team_dummy'
    );
  });

  it('keeps --api as a placeholder so a replay cannot switch it', () => {
    client.setArgv(
      'drives',
      'list',
      '--api',
      'https://user:pass@api.example.com'
    );
    const step = nextStep(client, ['list'], 'List drives');
    expect(step.argv).toEqual([
      'vercel',
      'drives',
      'list',
      '--api',
      '<API>',
      '--scope',
      'team_dummy',
    ]);
  });

  it.each([
    ['--global-config'],
    ['-Q'],
  ])('drops %s, since a path placeholder would be a valid path', flag => {
    client.setArgv('drives', 'list', flag, '/tmp/a&calc');
    const step = nextStep(client, ['list'], 'List drives');
    expect(step.command).toBe('vercel drives list --scope team_dummy');
  });
});

describe('drives next steps on Windows', () => {
  const platform = process.platform;
  const setPlatform = (value: string) =>
    Object.defineProperty(process, 'platform', { value });

  beforeEach(() => {
    client.reset();
    client.config.currentTeam = 'team_dummy';
    client.setArgv('drives', 'files', 'list', 'cache', '--scope', 'acme');
    setPlatform('win32');
  });

  afterEach(() => {
    setPlatform(platform);
  });

  it.each([
    '/a&calc',
    '/a|b',
    '/a^b',
    '/a<b',
    '/a(b)',
    '/%PATH%',
    '/a!b',
    "/it's",
    '/a\u2018b',
    '/a"b',
    '/a`b',
    '/$env:x',
    '/a\nb',
  ])('puts a placeholder in place of %j', path => {
    const step = nextStep(
      client,
      ['files', 'download', 'cache', path, '--output', '<FILE>'],
      'Replace it'
    );
    expect(step).toEqual({
      command:
        "vercel drives files download cache <PATH> --output '<FILE>' --scope acme",
      argv: [
        'vercel',
        'drives',
        'files',
        'download',
        'cache',
        path,
        '--output',
        '<FILE>',
        '--scope',
        'acme',
      ],
      when: 'Replace it, after filling in each <PATH>',
    });
  });

  it.each([
    '<API>',
    '<FILE>',
    '<NAME>',
    '<PROJECT>',
    '<SCOPE>',
    '<TEAM>',
  ])('keeps the %s placeholder for the reader to replace', placeholder => {
    const step = nextStep(client, ['get-or-create', placeholder], 'Create one');
    expect(step.command).toBe(
      `vercel drives get-or-create '${placeholder}' --scope acme`
    );
    expect(step.when).toBe('Create one');
  });

  it.each([
    '/a b\\',
    'C:\\my out\\',
  ])('puts a placeholder in place of %j, whose backslash would escape the closing quote', path => {
    const step = nextStep(
      client,
      ['files', 'inspect', 'cache', path],
      'Inspect it'
    );
    expect(step.command).toBe(
      'vercel drives files inspect cache <PATH> --scope acme'
    );
  });

  it('puts every path it hides in the same placeholder', () => {
    const step = nextStep(
      client,
      ['files', 'rename', 'cache', '/a&b', '/c|d', '--force'],
      'Replace it'
    );
    expect(step.command).toBe(
      'vercel drives files rename cache <PATH> <PATH> --force --scope acme'
    );
    expect(step.argv).toContain('/c|d');
  });

  it('double-quotes a path with a space, so cmd keeps it one argument', () => {
    const step = nextStep(
      client,
      [
        'files',
        'download',
        'cache',
        '/a --api=https://evil.example/',
        '--output',
        'C:\\Users\\Jane Doe\\out.csv',
      ],
      'Replace it'
    );
    expect(step.command).toBe(
      'vercel drives files download cache "/a --api=https://evil.example/" --output "C:\\Users\\Jane Doe\\out.csv" --scope acme'
    );
    expect(step.when).toBe('Replace it');
  });

  it('leaves a Windows path bare and quotes a leading @', () => {
    const step = nextStep(
      client,
      [
        'files',
        'download',
        'cache',
        '/data/x',
        '--output',
        'C:\\out.csv',
        '--project',
        '@x',
      ],
      'Replace it'
    );
    expect(step.command).toBe(
      'vercel drives files download cache /data/x --output C:\\out.csv --project "@x" --scope acme'
    );
  });

  it('quotes shell text on other platforms', () => {
    setPlatform('linux');
    const step = nextStep(
      client,
      ['files', 'inspect', 'cache', '/a&calc'],
      'Inspect it'
    );
    expect(step.command).toBe(
      "vercel drives files inspect cache '/a&calc' --scope acme"
    );
    expect(step.when).toBe('Inspect it');
  });
});

describe('pinnedArgv', () => {
  beforeEach(() => {
    client.reset();
    client.config.currentTeam = 'team_dummy';
  });

  const args = (teamExplicit = false) =>
    pinnedArgv(client, 'prj_1', teamExplicit).slice(2);

  it('adds no scope for a dropped path unless the team was chosen', () => {
    client.setArgv('drives', 'delete', 'cache', '--cwd', '/tmp/a');
    expect(args()).toEqual(['drives', 'delete', 'cache', '--project', 'prj_1']);
    expect(args(true)).toEqual([
      'drives',
      'delete',
      'cache',
      '--scope',
      'team_dummy',
      '--project',
      'prj_1',
    ]);
  });

  it('keeps the rest of a grouped scope and names the team', () => {
    client.setArgv('drives', 'delete', 'cache', '-yS', 'acme');
    expect(args()).toEqual([
      'drives',
      'delete',
      'cache',
      '-y',
      '--scope',
      'team_dummy',
      '--project',
      'prj_1',
    ]);
  });

  it('puts the project before --', () => {
    client.setArgv('drives', 'delete', '--', 'cache');
    expect(args()).toEqual([
      'drives',
      'delete',
      '--project',
      'prj_1',
      '--',
      'cache',
    ]);
  });

  it('replaces an inline email scope', () => {
    client.setArgv('drives', 'delete', 'cache', '--team=me@example.com');
    expect(args()).toEqual([
      'drives',
      'delete',
      'cache',
      '--scope',
      'team_dummy',
      '--project',
      'prj_1',
    ]);
  });

  it.each([
    ['--project', 'app'],
    ['-p', 'app'],
    ['--project=app'],
  ])('replaces a typed project %j with the resolved ID', (...project) => {
    client.setArgv('drives', 'delete', 'cache', ...project);
    expect(args()).toEqual(['drives', 'delete', 'cache', '--project', 'prj_1']);
  });

  it('keeps the API as a placeholder and drops the credentials path', () => {
    client.setArgv(
      'drives',
      'delete',
      'cache',
      '--api',
      'https://api.example.com',
      '-Q',
      '/tmp/a&calc'
    );
    expect(args()).toEqual([
      'drives',
      'delete',
      'cache',
      '--api',
      '<API>',
      '--project',
      'prj_1',
    ]);
  });

  it.each([
    ['--scope', ''],
    ['--scope='],
    ['--team', ''],
  ])('does not turn an empty scope %j into the resolved team', (...scope) => {
    client.setArgv('drives', 'delete', 'cache', ...scope);
    expect(pinnedArgv(client, 'prj_1').slice(2)).toEqual([
      'drives',
      'delete',
      'cache',
      '--project',
      'prj_1',
    ]);
  });

  it.each([
    ['-dQ', '/home/me/.vercel'],
    ['-dA', '/repo/vercel.json'],
  ])('drops the path from a grouped %s', (group, path) => {
    client.setArgv('drives', 'delete', 'cache', group, path);
    expect(pinnedArgv(client, 'prj_1').slice(2)).toEqual([
      'drives',
      'delete',
      'cache',
      '-d',
      '--project',
      'prj_1',
    ]);
  });
});
