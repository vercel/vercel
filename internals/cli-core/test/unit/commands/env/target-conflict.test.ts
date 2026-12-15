import { beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import fs from 'node:fs/promises';
import path from 'node:path';
import env from '../../../../src/commands/env';
import pull from '../../../../src/commands/env/pull';
import { scopeDisagreesWithOwner } from '../../../../src/util/projects/target-conflict';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, envs, useProject } from '../../../mocks/project';
import { type Team, useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

vi.mock('execa');

const PROJECT = 'linked-env-project';
const TEAM = 'acme';
const USER = 'person';
const SECRET = 's3cr3t-value';

/** Each `env` command as a run that names no project, and its arguments hint. */
const COMMANDS = [
  { name: 'ls', args: [], hint: '', exitCode: 1 },
  {
    name: 'add',
    args: ['NEW_VAR', 'development', '--value', SECRET],
    hint: ' <name>',
    exitCode: 1,
  },
  {
    name: 'update',
    args: ['ENVIRONMENT_NAME', '--value', SECRET, '--yes'],
    hint: ' <name>',
    exitCode: 1,
  },
  {
    name: 'rm',
    args: ['ENVIRONMENT_NAME', '--confirm-name', 'ENVIRONMENT_NAME'],
    hint: ' <name>',
    exitCode: 1,
  },
  { name: 'pull', args: ['--yes'], hint: '', exitCode: 1 },
  // `env run` had this check before the commands shared it, with this code.
  {
    name: 'run',
    args: ['--', 'deploy-tool', SECRET],
    hint: ' -- <command>',
    exitCode: 2,
  },
];

/** The three ways a run selects a scope that does not own the project. */
const CONFLICTS = [
  {
    title: '--scope selects a team that does not own the linked project',
    scope: 'other',
    teamId: 'team_other' as string | undefined,
    pins: false,
    // `--scope` wins over the directory: its project is not used.
    scopeFirst: true,
    message: `Can't run vercel env NAME without a project. --scope selects other, and the project of this directory (${PROJECT} in ${TEAM}) is not in other. Add --project.`,
  },
  {
    title: '--scope disagrees with VERCEL_ORG_ID and VERCEL_PROJECT_ID',
    scope: 'other',
    teamId: 'team_other',
    pins: true,
    // Two sources that the run itself supplies: a conflict.
    scopeFirst: false,
    message: `Can't run vercel env NAME. VERCEL_ORG_ID and VERCEL_PROJECT_ID select project ${PROJECT} in ${TEAM}, but --scope selects other.`,
  },
  {
    title: '--scope selects the personal account',
    scope: USER,
    // For a personal account, the entry point leaves no current team.
    teamId: undefined,
    pins: false,
    scopeFirst: true,
    message: `Can't run vercel env NAME without a project. --scope selects your personal account, and the project of this directory (${PROJECT} in ${TEAM}) is not in your personal account. Add --project.`,
  },
];

/** The lookups that a command sends before it knows the project. */
const LOOKUP =
  /^GET \/(v\d+\/user|teams\/[^/?]+|v\d+\/teams|v\d+\/projects\/[^/?]+)(\?|$)/;

/** The requests that read or change the data of a project. */
function projectDataRequests(fetch: {
  mock: { calls: unknown[][] };
}): string[] {
  return fetch.mock.calls
    .map(([url, opts]) => {
      const method = (opts as { method?: string } | undefined)?.method ?? 'GET';
      return `${method} ${String(url)}`;
    })
    .filter(request => !LOOKUP.test(request));
}

/** A spy on the requests of this test only: the spy lives across tests. */
function spyOnFetch() {
  const fetch = vi.spyOn(client, 'fetch');
  fetch.mockClear();
  return fetch;
}

/** The lines of the output that are commands to run. */
function suggestedCommands(): string[] {
  return stripAnsi(client.stderr.getFullOutput())
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.startsWith('vercel '));
}

async function writeLink(orgId: string, projectId = PROJECT) {
  await fs.mkdir(path.join(client.cwd, '.vercel'), { recursive: true });
  await fs.writeFile(
    path.join(client.cwd, '.vercel', 'project.json'),
    JSON.stringify({ orgId, projectId })
  );
}

/** Registers the project. The first handler for an ID is the one the mock keeps. */
function useLinkedProject(accountId: string, id = PROJECT, name = id) {
  useProject({ ...defaultProject, id, name, accountId }, [
    {
      ...envs[0],
      id: 'env_linked',
      key: 'ENVIRONMENT_NAME',
      target: ['development'],
    },
  ]);
}

describe('env commands and the selected scope', () => {
  let user: ReturnType<typeof useUser>;

  beforeEach(async () => {
    user = useUser({ username: USER });
    const [team] = useTeams('team_dummy') as Team[];
    // The mock gives a random slug, which is not always a plain selector.
    team.slug = TEAM;
    client.cwd = setupTmpDir();
    await writeLink('team_dummy');
    vi.stubEnv('VERCEL_ORG_ID', undefined);
    vi.stubEnv('VERCEL_PROJECT_ID', undefined);
  });

  describe('with a project that a team owns', () => {
    beforeEach(() => {
      useLinkedProject('team_dummy');
    });

    describe.each(COMMANDS)('env $name', ({ name, args, hint, exitCode }) => {
      it.each(CONFLICTS)('stops when $title', async conflict => {
        if (conflict.pins) {
          await fs.rm(path.join(client.cwd, '.vercel'), { recursive: true });
          vi.stubEnv('VERCEL_ORG_ID', 'team_dummy');
          vi.stubEnv('VERCEL_PROJECT_ID', PROJECT);
        }
        const fetch = spyOnFetch();
        // The entry point resolves `--scope` to the team before the command.
        client.config.currentTeam = conflict.teamId;
        client.setArgv('env', name, '--scope', conflict.scope, ...args);

        await expect(env(client)).resolves.toEqual(exitCode);

        const output = stripAnsi(client.stderr.getFullOutput());
        expect(output).toContain(conflict.message.replace('NAME', name));
        // Two commands name the team and the project together, and one
        // lists the projects to choose from. They repeat no argument of the
        // run: no value and no approval. The team that `--scope` names comes
        // first when it wins over the directory.
        const ofDirectory = `vercel env ${name} --scope ${TEAM} --project ${PROJECT}${hint}`;
        const ofScope = [
          `vercel env ${name} --scope ${conflict.scope} --project <PROJECT>${hint}`,
          `vercel project ls --scope ${conflict.scope}`,
        ];
        expect(suggestedCommands()).toEqual(
          conflict.scopeFirst
            ? [...ofScope, ofDirectory]
            : [ofDirectory, ...ofScope]
        );
        expect(output).toContain('Nothing was changed.');
        expect(output).not.toContain(SECRET);
        expect(output).not.toContain('deploy-tool');
        // Nothing reads or changes the data of the linked project.
        expect(projectDataRequests(fetch)).toEqual([]);
      });
    });

    it('tells an agent to name the project, with the commands to run', async () => {
      const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });
      const fetch = spyOnFetch();
      client.nonInteractive = true;
      client.config.currentTeam = 'team_other';
      client.setArgv('env', 'rm', 'ENVIRONMENT_NAME', '--scope', 'other');

      await expect(env(client)).rejects.toThrow('exit');

      const first = `vercel env rm --scope ${TEAM} --project ${PROJECT} <name>`;
      const second = 'vercel env rm --scope other --project <PROJECT> <name>';
      const third = 'vercel project ls --scope other';
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        status: 'error',
        reason: 'missing_project',
        message: `Can't run vercel env rm without a project. --scope selects other, and the project of this directory (${PROJECT} in ${TEAM}) is not in other. Add --project. Nothing was changed.`,
        next: [
          {
            command: second,
            argv: second.split(' '),
            when: 'Name a project of other, replace <PROJECT>',
          },
          {
            command: third,
            argv: third.split(' '),
            when: 'List the projects in other',
          },
          {
            command: first,
            argv: first.split(' '),
            when: `Use the project of this directory, ${PROJECT} in ${TEAM}`,
          },
        ],
        data: {
          linked: { team: TEAM, project: PROJECT },
          selected: { team: 'other' },
        },
      });
      expect(exit).toHaveBeenCalledWith(1);
      expect(projectDataRequests(fetch)).toEqual([]);
    });

    it.each([
      {
        title: '--scope disagrees with VERCEL_ORG_ID and VERCEL_PROJECT_ID',
        pins: true,
        argv: ['env', 'ls', '--scope', 'other'],
      },
      {
        title: 'scope in vercel.json disagrees with the link',
        pins: false,
        argv: ['env', 'ls'],
      },
    ])('tells an agent of a conflict when $title', async ({ pins, argv }) => {
      const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });
      if (pins) {
        await fs.rm(path.join(client.cwd, '.vercel'), { recursive: true });
        vi.stubEnv('VERCEL_ORG_ID', 'team_dummy');
        vi.stubEnv('VERCEL_PROJECT_ID', PROJECT);
      } else {
        client.localConfig = { scope: 'other' };
      }
      client.nonInteractive = true;
      client.config.currentTeam = 'team_other';
      client.setArgv(...argv);

      await expect(env(client)).rejects.toThrow('exit');

      // These two pairs are a conflict, not a missing project.
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'target_conflict',
      });
      expect(exit).toHaveBeenCalledWith(1);
    });

    it('names the team by its slug when the command skips the owner lookup', async () => {
      // `env pull` reads the project without its team.
      client.config.currentTeam = 'team_other';
      client.setArgv('env', 'pull', '--scope', 'other');

      await expect(env(client)).resolves.toEqual(1);

      expect(client.stderr.getFullOutput()).not.toContain('team_dummy');
    });

    it('names the scope of vercel.json when no option selects it', async () => {
      client.config.currentTeam = 'team_other';
      client.localConfig = { scope: 'other' };
      client.setArgv('env', 'ls');

      await expect(env(client)).resolves.toEqual(1);

      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        'but scope in vercel.json selects other.'
      );
    });

    it('lets VERCEL_ORG_ID and VERCEL_PROJECT_ID win over the scope of vercel.json', async () => {
      // An environment variable outranks `vercel.json`.
      await fs.rm(path.join(client.cwd, '.vercel'), { recursive: true });
      vi.stubEnv('VERCEL_ORG_ID', 'team_dummy');
      vi.stubEnv('VERCEL_PROJECT_ID', PROJECT);
      client.config.currentTeam = 'team_other';
      client.localConfig = { scope: 'other' };
      client.setArgv('env', 'ls');

      await expect(env(client)).resolves.toEqual(0);
    });

    it.each([
      { title: '--scope selects the team of the linked project', scope: TEAM },
      { title: 'the run selects no scope', scope: undefined },
    ])('runs when $title', async ({ scope }) => {
      client.config.currentTeam = scope ? 'team_dummy' : undefined;
      client.setArgv('env', 'ls', ...(scope ? ['--scope', scope] : []));

      await expect(env(client)).resolves.toEqual(0);

      expect(client.stderr.getFullOutput()).not.toContain("Can't run");
    });

    it('asks the API when the entry point left the scope as a slug', async () => {
      // A token that can't read its teams: only the API can tell if the
      // slug names the owner of the linked project.
      const fetch = spyOnFetch();
      client.config.currentTeam = 'acme-slug';
      client.setArgv('env', 'ls', '--scope', 'acme-slug');

      await expect(env(client)).resolves.toEqual(0);

      expect(fetch).toHaveBeenCalledWith(
        `/v9/projects/${PROJECT}`,
        expect.objectContaining({ accountId: 'acme-slug' })
      );
    });

    it('does not check the scope for a pull that vercel link starts', async () => {
      client.config.currentTeam = 'team_other';
      client.setArgv('link', '--scope', 'other');

      await expect(pull(client, ['--yes'], 'vercel-cli:link')).resolves.toEqual(
        0
      );

      expect(client.stderr.getFullOutput()).not.toContain("Can't run");
    });
  });

  it('names the project by its ID in the approval command of env rm', async () => {
    // A token that can't read the project resolves a project ID from the
    // command line, but not a name.
    useLinkedProject('team_dummy', 'prj_named', 'named-project');
    await writeLink('team_dummy', 'prj_named');
    client.nonInteractive = true;
    client.setArgv('env', 'rm', 'ENVIRONMENT_NAME');

    await expect(env(client)).resolves.not.toEqual(0);

    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.reason).toBe('confirmation_required');
    expect(payload.next[0].command).toBe(
      `vercel env rm ENVIRONMENT_NAME --project prj_named --scope ${TEAM} --confirm-name ENVIRONMENT_NAME`
    );
  });

  describe('with a project that a personal account owns', () => {
    beforeEach(async () => {
      useLinkedProject(user.id);
      await writeLink(user.id);
    });

    it('stops when --scope selects a team, and names the user as the scope to use', async () => {
      const fetch = spyOnFetch();
      client.config.currentTeam = 'team_other';
      client.setArgv('env', 'ls', '--scope', 'other');

      await expect(env(client)).resolves.toEqual(1);

      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        `--scope selects other, and the project of this directory (${PROJECT} in ${USER}) is not in other.`
      );
      expect(suggestedCommands()).toEqual([
        'vercel env ls --scope other --project <PROJECT>',
        'vercel project ls --scope other',
        `vercel env ls --scope ${USER} --project ${PROJECT}`,
      ]);
      expect(projectDataRequests(fetch)).toEqual([]);
    });

    it.each([
      'ls',
      'pull',
    ])('env %s runs when --scope selects the personal account', async name => {
      client.config.currentTeam = undefined;
      client.setArgv('env', name, '--scope', USER);

      await expect(env(client)).resolves.toEqual(0);
    });
  });
});

describe('scopeDisagreesWithOwner()', () => {
  it.each([
    { scope: undefined, owner: 'team_a', expected: false },
    { scope: { teamId: 'team_a' }, owner: 'team_a', expected: false },
    { scope: { teamId: 'team_b' }, owner: 'team_a', expected: true },
    { scope: { teamId: undefined }, owner: 'team_a', expected: true },
    { scope: { teamId: undefined }, owner: 'user_a', expected: false },
    { scope: { teamId: 'team_b' }, owner: 'user_a', expected: true },
  ])('is $expected for scope $scope and owner $owner', ({
    scope,
    owner,
    expected,
  }) => {
    expect(scopeDisagreesWithOwner(scope, owner)).toBe(expected);
  });
});
