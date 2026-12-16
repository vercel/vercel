import { afterEach, describe, expect, it, vi } from 'vitest';
import { join } from 'path';
import fs from 'fs-extra';
import { useUser } from '../../../mocks/user';
import { useTeams, createTeam } from '../../../mocks/team';
import { defaultProject, useProject } from '../../../mocks/project';
import { client } from '../../../mocks/client';
import git from '../../../../src/commands/git';
import type { Project, ProjectLinkData } from '@vercel-internals/types';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';

describe('git disconnect', () => {
  const fixture = (name: string) =>
    join(__dirname, '../../../fixtures/unit/commands/git/connect', name);

  describe('--non-interactive', () => {
    it('outputs action_required JSON and exits when not linked and multiple teams (no --scope)', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      createTeam();
      client.cwd = cwd;
      client.setArgv('git', 'disconnect', '--non-interactive');
      (client as { nonInteractive: boolean }).nonInteractive = true;

      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => {
        throw new Error(`process.exit(${code})`);
      });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await expect(git(client)).rejects.toThrow('process.exit(1)');

      expect(logSpy).toHaveBeenCalledTimes(1);
      const payload = JSON.parse(logSpy.mock.calls[0][0]);
      expect(payload.status).toBe('action_required');
      expect(payload.reason).toBe('missing_scope');
      expect(payload.message).toContain('--scope');
      expect(payload.message).toContain('non-interactive');
      expect(Array.isArray(payload.choices)).toBe(true);
      expect(payload.choices.length).toBeGreaterThanOrEqual(2);
      expect(exitSpy).toHaveBeenCalledWith(1);

      exitSpy.mockRestore();
      logSpy.mockRestore();
      (client as { nonInteractive: boolean }).nonInteractive = false;
    });
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'git';
      const subcommand = 'disconnect';

      client.setArgv(command, subcommand, '--help');
      const exitCodePromise = git(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: `${command}:${subcommand}`,
        },
      ]);
    });
  });

  it('tracks subcommand invocation', async () => {
    const cwd = fixture('new-connection');
    client.cwd = cwd;
    try {
      await fs.rename(join(cwd, 'git'), join(cwd, '.git'));
      useUser();
      useTeams('team_dummy');
      const project = useProject({
        ...defaultProject,
        id: 'new-connection',
        name: 'new-connection',
      });
      project.project.link = {
        type: 'github',
        repo: 'repo',
        org: 'user',
        repoId: 1010,
        gitCredentialId: '',
        sourceless: true,
        createdAt: 1656109539791,
        updatedAt: 1656109539791,
      };
      client.setArgv('git', 'disconnect');
      const gitPromise = git(client);

      await expect(client.stderr).toOutput(
        'Remove Git repository from project new-connection?'
      );
      expect(client.stderr.getFullOutput()).toContain(
        'Disconnects user/repo from project new-connection.'
      );
      client.stdin.write('y\n');
      await expect(client.stderr).toOutput('Disconnected user/repo.');

      const exitCode = await gitPromise;
      expect(exitCode).toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:disconnect',
          value: 'disconnect',
        },
        { key: 'approval', value: 'destructive:prompt' },
      ]);
    } finally {
      await fs.rename(join(cwd, '.git'), join(cwd, 'git'));
    }
  });

  it('disconnects the project selected by --project', async () => {
    useUser();
    useTeams('team_dummy');
    const project = useProject({
      ...defaultProject,
      id: 'explicit-project',
      name: 'explicit-project',
      accountId: 'team_dummy',
    });
    project.project.link = {
      type: 'github',
      repo: 'repo',
      org: 'user',
      repoId: 1010,
      gitCredentialId: '',
      sourceless: true,
      createdAt: 1656109539791,
      updatedAt: 1656109539791,
    };
    client.cwd = setupTmpDir();
    client.config.currentTeam = 'team_dummy';
    client.setArgv(
      'git',
      'disconnect',
      '--project',
      'explicit-project',
      '--yes'
    );

    await expect(git(client)).resolves.toEqual(0);
    await expect(client.stderr).toOutput('Disconnected user/repo.');
  });

  describe('the notice names the connected repository', () => {
    const githubLink = {
      type: 'github',
      repo: 'old-repo',
      org: 'acme',
      repoId: 2020,
      gitCredentialId: '',
      sourceless: true,
      createdAt: 1656109539791,
      updatedAt: 1656109539791,
    };

    /** A project in `team_dummy` with the given Git link, as the API returns it. */
    function useConnectedProject(link: object) {
      useUser();
      useTeams('team_dummy');
      const project = useProject({
        ...defaultProject,
        id: 'stale-connection',
        name: 'stale-connection',
        accountId: 'team_dummy',
      });
      project.project.link = link as ProjectLinkData;
      client.cwd = setupTmpDir();
      client.config.currentTeam = 'team_dummy';
      return project;
    }

    it('with --project, from a directory that is not the connected repository', async () => {
      // The project stays connected to `acme/old-repo` after its code moves.
      // The current directory has no Git repository at all.
      useConnectedProject(githubLink);
      client.setArgv(
        'git',
        'disconnect',
        '--project',
        'stale-connection',
        '--yes'
      );

      await expect(git(client)).resolves.toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        'Your Vercel project will no longer create deployments when you push to acme/old-repo.'
      );
      expect(stderr).toContain('Disconnected acme/old-repo.');
      expect(stderr).not.toContain('this repository');
    });

    it('in the notice and in the preview, then keeps the connection on "no"', async () => {
      const project = useConnectedProject(githubLink);
      client.setArgv('git', 'disconnect', '--project', 'stale-connection');
      const gitPromise = git(client);

      await expect(client.stderr).toOutput(
        'Your Vercel project will no longer create deployments when you push to acme/old-repo.'
      );
      await expect(client.stderr).toOutput(
        'Remove Git repository from project stale-connection?'
      );
      expect(client.stderr.getFullOutput()).toContain(
        'Disconnects acme/old-repo from project stale-connection.'
      );
      client.stdin.write('n\n');
      await expect(client.stderr).toOutput('Canceled');

      await expect(gitPromise).resolves.toEqual(0);
      expect(project.project.link).toEqual(githubLink);
      expect(client.stderr.getFullOutput()).not.toContain('Disconnected');
    });

    it.each([
      [
        'GitLab',
        {
          type: 'gitlab',
          projectId: '42',
          projectName: 'Web',
          projectNamespace: 'acme',
          projectNameWithNamespace: 'Acme / Web',
          projectUrl: 'https://gitlab.com/acme/web',
        },
        'acme/web',
      ],
      [
        'Bitbucket',
        {
          type: 'bitbucket',
          name: 'Web',
          owner: 'acme',
          slug: 'web',
          uuid: '{1}',
          workspaceUuid: '{2}',
        },
        'acme/web',
      ],
    ])('for a %s connection, which has no org and repo fields', async (_provider, link, name) => {
      useConnectedProject(link);
      client.setArgv(
        'git',
        'disconnect',
        '--project',
        'stale-connection',
        '--yes'
      );

      await expect(git(client)).resolves.toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(`when you push to ${name}.`);
      expect(stderr).toContain(`Disconnected ${name}.`);
      expect(stderr).not.toContain('undefined');
    });

    it('uses general words when the connection has no repository name', async () => {
      useConnectedProject({ type: 'github', org: 'acme' });
      client.setArgv(
        'git',
        'disconnect',
        '--project',
        'stale-connection',
        '--yes'
      );

      await expect(git(client)).resolves.toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        'Your Vercel project will no longer create deployments when you push to the connected Git repository.'
      );
      expect(stderr).toContain('Disconnected the Git repository.');
      expect(stderr).not.toContain('undefined');
    });

    it('uses general words when nothing is left of the name after cleaning', async () => {
      // A name of one zero-width space. Without the fallback the notice
      // reads "when you push to ."
      useConnectedProject({ type: 'github', repo: '\u200b' });
      client.setArgv(
        'git',
        'disconnect',
        '--project',
        'stale-connection',
        '--yes'
      );

      await expect(git(client)).resolves.toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        'when you push to the connected Git repository.'
      );
      expect(stderr).toContain('Disconnected the Git repository.');
      expect(stderr).not.toContain('push to .');
    });

    it('removes escape sequences and control characters from the name', async () => {
      useConnectedProject({
        ...githubLink,
        repo: 'web\u001b[2K\rsafe\u202e',
      });
      client.setArgv(
        'git',
        'disconnect',
        '--project',
        'stale-connection',
        '--yes'
      );

      await expect(git(client)).resolves.toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('when you push to acme/websafe.');
      expect(stderr).toContain('Disconnected acme/websafe.');
      expect(stderr).not.toContain('\u001b[2K');
      expect(stderr).not.toContain('\u202e');
    });
  });

  describe('--yes', () => {
    it('tracks telemetry', async () => {
      const cwd = fixture('new-connection');
      client.cwd = cwd;
      try {
        await fs.rename(join(cwd, 'git'), join(cwd, '.git'));
        useUser();
        useTeams('team_dummy');
        const project = useProject({
          ...defaultProject,
          id: 'new-connection',
          name: 'new-connection',
        });
        project.project.link = {
          type: 'github',
          repo: 'repo',
          org: 'user',
          repoId: 1010,
          gitCredentialId: '',
          sourceless: true,
          createdAt: 1656109539791,
          updatedAt: 1656109539791,
        };
        client.setArgv('git', 'disconnect', '--yes');
        const gitPromise = git(client);

        await expect(client.stderr).toOutput('Disconnected user/repo.');

        const newProjectData: Project = await client.fetch(
          `/v8/projects/new-connection`
        );
        expect(newProjectData.link).toBeUndefined();

        const exitCode = await gitPromise;
        expect(exitCode).toEqual(0);
      } finally {
        await fs.rename(join(cwd, '.git'), join(cwd, 'git'));
      }

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:disconnect',
          value: 'disconnect',
        },
        {
          key: 'flag:yes',
          value: 'TRUE',
        },
        { key: 'approval', value: 'destructive:yes' },
      ]);
    });
  });

  describe('approval', () => {
    const link = {
      type: 'github',
      repo: 'web',
      org: 'acme',
      repoId: 3030,
      gitCredentialId: '',
      sourceless: true,
      createdAt: 1656109539791,
      updatedAt: 1656109539791,
    };

    /** A project in `team_dummy` connected to `acme/web`. */
    function useConnected(repoLink: object = link) {
      useUser();
      useTeams('team_dummy');
      const project = useProject({
        ...defaultProject,
        id: 'prj_app',
        name: 'my-app',
        accountId: 'team_dummy',
      });
      project.project.link = repoLink as ProjectLinkData;
      client.cwd = setupTmpDir();
      client.config.currentTeam = 'team_dummy';
      return project;
    }

    const base = ['git', 'disconnect', '--project', 'my-app'];

    function asAgent() {
      client.isAgent = true;
      client.nonInteractive = true;
    }

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('disconnects when a person answers yes', async () => {
      const project = useConnected();
      client.setArgv(...base);
      const gitPromise = git(client);

      await expect(client.stderr).toOutput(
        'Remove Git repository from project my-app?'
      );
      client.stdin.write('y\n');

      await expect(gitPromise).resolves.toEqual(0);
      expect(project.project.link).toBeUndefined();
      expect(client.stderr.getFullOutput()).toContain('Disconnected acme/web.');
    });

    it.each([
      ['y', true],
      ['n', false],
    ])('keeps reading a piped %s, as before', async (answer, disconnected) => {
      const project = useConnected();
      client.stdin.isTTY = false;
      client.setArgv(...base);
      const gitPromise = git(client);

      await expect(client.stderr).toOutput(
        'Remove Git repository from project my-app? (y/N)'
      );
      client.stdin.write(`${answer}\n`);

      await expect(gitPromise).resolves.toEqual(0);
      expect(project.project.link === undefined).toBe(disconnected);
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      const project = useConnected();
      client.stdin.isTTY = false;
      client.setArgv(...base, '--yes');

      await expect(git(client)).resolves.toEqual(0);
      expect(project.project.link).toBeUndefined();
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name my-app.'
      );
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      const project = useConnected();
      asAgent();
      client.setArgv(...base, ...flags);

      await expect(git(client)).resolves.toEqual(2);
      expect(project.project.link).toEqual(link);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'remove',
          target: 'my-app',
          effects: ['Disconnects acme/web from project my-app.'],
        },
      });
      expect(payload.next[0].command).toContain('--confirm-name my-app');
      expect(payload.next[0].command).not.toMatch(/(^|\s)(--yes|-y)(\s|$)/);
    });

    it('disconnects for an agent with --confirm-name', async () => {
      const project = useConnected();
      asAgent();
      client.setArgv(...base, '--confirm-name', 'my-app');

      await expect(git(client)).resolves.toEqual(0);
      expect(project.project.link).toBeUndefined();
    });

    it('disconnects nothing when --confirm-name names another project', async () => {
      const project = useConnected();
      client.setArgv(...base, '--confirm-name', 'other-app');

      await expect(git(client)).resolves.toEqual(2);
      expect(project.project.link).toEqual(link);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "other-app", not the Git repository from project name "my-app". Nothing was changed.'
      );
    });

    it('keeps a hostile repository name out of the next command', async () => {
      useConnected({ ...link, repo: 'x & calc.exe\u001b[2J' });
      asAgent();
      client.setArgv(...base);

      await expect(git(client)).resolves.toEqual(2);
      const out = client.stdout.getFullOutput();
      const payload = JSON.parse(out);
      expect(payload.next[0].command).not.toContain('calc');
      expect(out).not.toContain('\u001b[2J');
    });

    it('finds the linked project without running git', async () => {
      useConnected();
      client.setArgv(...base, '--confirm-name', 'my-app');

      await expect(git(client)).resolves.toEqual(0);
      expect(client.filesystemOnlyRepoDiscovery).toBe(true);
    });

    it('tracks the approval and redacts --confirm-name', async () => {
      useConnected();
      client.setArgv(...base, '--confirm-name', 'my-app');

      await expect(git(client)).resolves.toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:disconnect', value: 'disconnect' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'option:project', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });

  it('should fail if there is no repository to disconnect', async () => {
    const cwd = fixture('new-connection');
    client.cwd = cwd;
    try {
      await fs.rename(join(cwd, 'git'), join(cwd, '.git'));
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'new-connection',
        name: 'new-connection',
      });

      client.setArgv('git', 'disconnect');
      const gitPromise = git(client);

      await expect(client.stderr).toOutput(
        'No Git repository connected. Run `vercel project connect` to connect one.'
      );

      const exitCode = await gitPromise;
      expect(exitCode).toEqual(1);
    } finally {
      await fs.rename(join(cwd, '.git'), join(cwd, 'git'));
    }
  });
});
