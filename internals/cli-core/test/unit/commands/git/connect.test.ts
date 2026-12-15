import { describe, beforeEach, afterEach, expect, it, vi } from 'vitest';
import { join } from 'path';
import fs from 'fs-extra';
import stripAnsi from 'strip-ansi';
import { useUser } from '../../../mocks/user';
import { useTeams, createTeam } from '../../../mocks/team';
import { defaultProject, useProject } from '../../../mocks/project';
import { client } from '../../../mocks/client';
import git from '../../../../src/commands/git';
import type { Project } from '@vercel-internals/types';
import {
  setupTmpDir,
  setupUnitFixture,
} from '../../../helpers/setup-unit-fixture';
import humanizePath from '../../../../src/util/humanize-path';

describe('git connect', () => {
  const fixture = (name: string) =>
    setupUnitFixture(join('commands', 'git', 'connect', name));

  describe('--non-interactive', () => {
    it('outputs action_required JSON and exits when not linked and multiple teams (no --scope)', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      createTeam();
      client.cwd = cwd;
      client.setArgv('git', 'connect', '--non-interactive');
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
      const subcommand = 'connect';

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

  describe('connecting an unlinked project', () => {
    // Use a temp copy, not the in-repo fixture. These tests run the real link
    // flow, and the repo-level link is written to the enclosing git root. From
    // a fixture inside the checkout that root is the repository itself, so the
    // write lands in `<repo>/.vercel/repo.json` and leaks into every other
    // test file in the run: `getScope` picks the stray link up, drops the team
    // scope (its `orgId` is a user, not a team), and commands that should never
    // prompt fall through to an interactive team picker that no test answers.
    const cwd = setupUnitFixture('commands/git/connect/unlinked');
    let user: ReturnType<typeof useUser>;
    beforeEach(async () => {
      user = useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'unlinked',
        name: 'unlinked',
      });

      client.cwd = cwd;
      (client as { nonInteractive: boolean }).nonInteractive = false;
      await fs.rename(join(cwd, 'git'), join(cwd, '.git'));
    });

    afterEach(async () => {
      delete process.env.VERCEL_ORG_ID;
      delete process.env.VERCEL_PROJECT_ID;
      await fs.rename(join(cwd, '.git'), join(cwd, 'git'));
    });

    describe('passing [git url]', () => {
      it('tracks telemetry', async () => {
        const remoteUrl = 'https://github.com/user2/repo2';
        client.setArgv('git', 'connect', remoteUrl);
        const gitPromise = git(client);

        await expect(client.stderr).toOutput('Directory');

        await expect(client.stderr).toOutput('Which team?');
        client.stdin.write('\r');

        // Unified flow: pick the detected folder-name match in the picker.
        await expect(client.stderr).toOutput('Which project?');
        client.events.keypress('enter');

        await expect(client.stderr).toOutput(
          'Pull development environment variables into .env.local?'
        );
        client.stdin.write('n\n');

        await expect(client.stderr).toOutput(
          `Do you still want to connect https://github.com/user2/repo2?`
        );
        client.stdin.write('y\n');

        await expect(client.stderr).toOutput(
          `Connecting GitHub repository: https://github.com/user2/repo2`
        );

        const exitCode = await gitPromise;
        await expect(client.stderr).toOutput('Connected');

        expect(exitCode).toEqual(0);
        expect(client.stderr.getFullOutput()).not.toContain(
          'Would you like to pull environment variables now?'
        );
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: 'subcommand:connect',
            value: 'connect',
          },
          {
            key: 'argument:gitUrl',
            value: '[REDACTED]',
          },
        ]);
      });
    });

    describe('--yes', () => {
      it('tracks telemetry', async () => {
        // `--yes` no longer guesses a team; the env pair is the explicit
        // signal and resolves the link without prompting.
        process.env.VERCEL_ORG_ID = user.id;
        process.env.VERCEL_PROJECT_ID = 'unlinked';
        client.setArgv('git', 'connect', '--yes');
        const gitPromise = git(client);

        await expect(client.stderr).toOutput(
          `Connecting GitHub repository: https://github.com/user/repo`
        );
        await expect(client.stderr).toOutput(`> Connected\n`);

        const exitCode = await gitPromise;
        expect(exitCode).toEqual(0);
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: 'subcommand:connect',
            value: 'connect',
          },
          {
            key: 'flag:yes',
            value: 'TRUE',
          },
        ]);
      });
    });

    describe('--confirm', () => {
      it('tracks telemetry', async () => {
        // `--yes` no longer guesses a team; the env pair is the explicit
        // signal and resolves the link without prompting.
        process.env.VERCEL_ORG_ID = user.id;
        process.env.VERCEL_PROJECT_ID = 'unlinked';
        client.setArgv('git', 'connect', '--confirm');
        const gitPromise = git(client);

        await expect(client.stderr).toOutput(
          `Connecting GitHub repository: https://github.com/user/repo`
        );
        await expect(client.stderr).toOutput(`> Connected\n`);

        const exitCode = await gitPromise;
        expect(exitCode).toEqual(0);

        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: 'subcommand:connect',
            value: 'connect',
          },
          {
            key: 'flag:confirm',
            value: 'TRUE',
          },
        ]);
      });
    });

    it('connects an unlinked project', async () => {
      client.cwd = cwd;
      client.setArgv('git', 'connect');
      const gitPromise = git(client);

      await expect(client.stderr).toOutput('Directory');

      await expect(client.stderr).toOutput('Which team?');
      client.stdin.write('\r');

      // Unified flow: pick the detected folder-name match in the picker.
      await expect(client.stderr).toOutput('Which project?');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput(
        'Pull development environment variables into .env.local?'
      );
      client.stdin.write('n\n');

      await expect(client.stderr).toOutput(
        `Connecting GitHub repository: https://github.com/user/repo`
      );

      const exitCode = await gitPromise;
      await expect(client.stderr).toOutput('Connected');

      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).not.toContain(
        'Would you like to pull environment variables now?'
      );

      const project: Project = await client.fetch(`/v8/projects/unlinked`);
      expect(project.link).toMatchObject({
        type: 'github',
        repo: 'user/repo',
        repoId: 1010,
        gitCredentialId: '',
        sourceless: true,
        createdAt: 1656109539791,
        updatedAt: 1656109539791,
      });
    });
  });

  // The real `env pull` runs here, so this covers the pull and its caller
  // (`maybePullEnvAfterLink`) together.
  it.skipIf(process.platform === 'win32')(
    'prints one warning when .env.local is a symbolic link, and continues',
    async () => {
      // A new copy for each attempt, so a retry does not find old files.
      const cwd = setupUnitFixture('commands/git/connect/unlinked');
      await fs.rename(join(cwd, 'git'), join(cwd, '.git'));
      useUser();
      useTeams('team_dummy');
      useProject({ ...defaultProject, id: 'unlinked', name: 'unlinked' });
      client.cwd = cwd;
      (client as { nonInteractive: boolean }).nonInteractive = false;
      const target = join(cwd, 'target.env');
      await fs.writeFile(target, 'ORIGINAL\n');
      await fs.symlink(target, join(cwd, '.env.local'));
      client.setArgv('git', 'connect', 'https://github.com/user2/repo2');
      const gitPromise = git(client);

      await expect(client.stderr).toOutput('Which team?');
      client.stdin.write('\r');
      await expect(client.stderr).toOutput('Which project?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput(
        'Pull development environment variables into .env.local?'
      );
      client.stdin.write('y\n');

      // The command goes on to its own work after the refused pull.
      await expect(client.stderr).toOutput(
        'Do you still want to connect https://github.com/user2/repo2?'
      );
      client.stdin.write('n\n');
      await gitPromise;

      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toContain(
        `! Can't write ${humanizePath(join(cwd, '.env.local'))}. It's a symbolic link. Replace it with a regular file, then run \`vercel env pull\`.`
      );
      expect(stderr.match(/It's a symbolic link/g)).toHaveLength(1);
      expect(stderr).not.toContain('Failed to pull environment variables');
      expect(stderr).not.toContain('✗');
      expect(await fs.readFile(target, 'utf8')).toBe('ORIGINAL\n');
    }
  );

  it('connects the project selected by --project', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'explicit-project',
      name: 'explicit-project',
      accountId: 'team_dummy',
    });
    client.cwd = setupTmpDir();
    client.config.currentTeam = 'team_dummy';
    client.setArgv(
      'git',
      'connect',
      'https://github.com/user2/repo2',
      '--project',
      'explicit-project',
      '--yes'
    );

    await expect(git(client)).resolves.toEqual(0);
    await expect(client.stderr).toOutput('Connected');
  });

  it('should fail when there is no git config', async () => {
    client.cwd = fixture('no-git-config');
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'no-git-config',
      name: 'no-git-config',
    });
    client.setArgv('git', 'connect', '--yes');
    const exitCode = await git(client);
    expect(exitCode).toEqual(1);
    await expect(client.stderr).toOutput(
      `Error: No local Git repository found. Run \`git clone <url>\` to clone a remote Git repository first.\n`
    );
  });

  it('should fail when there is no remote url', async () => {
    const cwd = fixture('no-remote-url');
    client.cwd = cwd;
    try {
      await fs.rename(join(cwd, 'git'), join(cwd, '.git'));
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'no-remote-url',
        name: 'no-remote-url',
      });
      client.setArgv('git', 'connect', '--yes');
      const exitCode = await git(client);
      expect(exitCode).toEqual(1);
      await expect(client.stderr).toOutput(
        `Error: No remote URLs found in your Git config. Make sure you've configured a remote repo in your local Git config. Run \`git remote --help\` for more details.`
      );
    } finally {
      await fs.rename(join(cwd, '.git'), join(cwd, 'git'));
    }
  });

  it('should fail when the remote url is bad', async () => {
    const cwd = fixture('bad-remote-url');
    client.cwd = cwd;
    try {
      await fs.rename(join(cwd, 'git'), join(cwd, '.git'));
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'bad-remote-url',
        name: 'bad-remote-url',
      });
      client.setArgv('git', 'connect', '--yes');
      const exitCode = await git(client);
      expect(exitCode).toEqual(1);

      await expect(client.stderr).toOutput(
        `Connecting Git repository: bababooey`
      );
      await expect(client.stderr).toOutput(
        `Error: Failed to parse Git repo data from the following remote URL: bababooey\n`
      );
    } finally {
      await fs.rename(join(cwd, '.git'), join(cwd, 'git'));
    }
  });

  it('should connect a repo to a project that is not already connected', async () => {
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
      client.setArgv('git', 'connect', '--yes');
      const gitPromise = git(client);

      await expect(client.stderr).toOutput(
        `Connecting GitHub repository: https://github.com/user/repo`
      );
      await expect(client.stderr).toOutput(`> Connected\n`);

      const exitCode = await gitPromise;
      expect(exitCode).toEqual(0);

      const project: Project = await client.fetch(
        `/v8/projects/new-connection`
      );
      expect(project.link).toMatchObject({
        type: 'github',
        repo: 'user/repo',
        repoId: 1010,
        gitCredentialId: '',
        sourceless: true,
        createdAt: 1656109539791,
        updatedAt: 1656109539791,
      });
    } finally {
      await fs.rename(join(cwd, '.git'), join(cwd, 'git'));
    }
  });

  it('should replace an old connection with a new one', async () => {
    const cwd = fixture('existing-connection');
    client.cwd = cwd;
    try {
      await fs.rename(join(cwd, 'git'), join(cwd, '.git'));
      useUser();
      useTeams('team_dummy');
      const project = useProject({
        ...defaultProject,
        id: 'existing-connection',
        name: 'existing-connection',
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

      client.setArgv('git', 'connect', '--yes');
      const gitPromise = git(client);

      await expect(client.stderr).toOutput(
        `Connecting GitHub repository: https://github.com/user2/repo2`
      );
      await expect(client.stderr).toOutput(`> Connected\n`);

      const exitCode = await gitPromise;
      expect(exitCode).toEqual(0);

      const newProjectData: Project = await client.fetch(
        `/v8/projects/existing-connection`
      );
      expect(newProjectData.link).toMatchObject({
        type: 'github',
        repo: 'user2/repo2',
        repoId: 1010,
        gitCredentialId: '',
        sourceless: true,
        createdAt: 1656109539791,
        updatedAt: 1656109539791,
      });
    } finally {
      await fs.rename(join(cwd, '.git'), join(cwd, 'git'));
    }
  });

  it('should exit when an already-connected repo is connected', async () => {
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
      client.setArgv('git', 'connect', '--yes');
      const gitPromise = git(client);

      await expect(client.stderr).toOutput(
        `Connecting GitHub repository: https://github.com/user/repo`
      );
      await expect(client.stderr).toOutput(
        `> user/repo is already connected to your project.\n`
      );

      const exitCode = await gitPromise;
      expect(exitCode).toEqual(1);
    } finally {
      await fs.rename(join(cwd, '.git'), join(cwd, 'git'));
    }
  });

  it('should fail when it cannot find the repository', async () => {
    const cwd = fixture('invalid-repo');
    client.cwd = cwd;
    try {
      await fs.rename(join(cwd, 'git'), join(cwd, '.git'));
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'invalid-repo',
        name: 'invalid-repo',
      });

      client.setArgv('git', 'connect', '--yes');
      const gitPromise = git(client);

      await expect(client.stderr).toOutput(
        `Connecting GitHub repository: https://github.com/laksfj/asdgklsadkl`
      );
      await expect(client.stderr).toOutput(
        `Failed to connect laksfj/asdgklsadkl to project. Make sure there aren't any typos and that you have access to the repository if it's private.`
      );

      const exitCode = await gitPromise;
      expect(exitCode).toEqual(1);
    } finally {
      await fs.rename(join(cwd, '.git'), join(cwd, 'git'));
    }
  });

  describe('repo_links_exceeded_limit errors', () => {
    const limitErrorBase = {
      code: 'repo_links_exceeded_limit',
      message: 'A Git Repository cannot be connected to more than 10 Projects.',
      action: 'Learn More',
      link: 'https://vercel.link/repository-connection-limit',
      repo: 'user/repo',
    };

    // Registered BEFORE useProject so this route wins over the default
    // link-route stub that useProject installs.
    const useRepoLinkLimitError = (body: Record<string, unknown>) => {
      client.scenario.post(`/v9/projects/new-connection/link`, (_req, res) => {
        res.status(400).json({ error: body });
      });
    };

    const connectAndExpect = async (
      body: Record<string, unknown>,
      expectedOutput: string
    ) => {
      const cwd = fixture('new-connection');
      client.cwd = cwd;
      try {
        await fs.rename(join(cwd, 'git'), join(cwd, '.git'));
        useRepoLinkLimitError(body);
        useUser();
        useTeams('team_dummy');
        useProject({
          ...defaultProject,
          id: 'new-connection',
          name: 'new-connection',
        });
        client.setArgv('git', 'connect', '--yes');
        const gitPromise = git(client);

        await expect(client.stderr).toOutput(
          `Connecting GitHub repository: https://github.com/user/repo`
        );
        await expect(client.stderr).toOutput(expectedOutput);

        const exitCode = await gitPromise;
        expect(exitCode).toEqual(1);
      } finally {
        await fs.rename(join(cwd, '.git'), join(cwd, 'git'));
      }
    };

    it('prints the upgrade call to action when provided', async () => {
      await connectAndExpect(
        {
          ...limitErrorBase,
          currentPlan: 'hobby',
          limit: 10,
          linked: 10,
          nextTierLimit: 150,
          ctaLabel: 'Upgrade to Pro',
          ctaUrl:
            'https://vercel.com/dashboard?upgradeToPro=repo-link-limit&upgradeToProTeamScope=my-team',
          docsUrl:
            'https://vercel.com/docs/errors/error-list#repository-connection-limitation',
        },
        `Error: A Git Repository cannot be connected to more than 10 Projects. (400)\nUpgrade to Pro: https://vercel.com/dashboard?upgradeToPro=repo-link-limit&upgradeToProTeamScope=my-team`
      );
    });

    it('prints the limit-increase call to action when provided', async () => {
      await connectAndExpect(
        {
          ...limitErrorBase,
          message:
            'A Git Repository cannot be connected to more than 150 Projects.',
          currentPlan: 'pro',
          limit: 150,
          linked: 150,
          nextTierLimit: null,
          ctaLabel: 'Request a Limit Increase',
          ctaUrl: 'https://vercel.com/help?teamSlug=my-team',
        },
        `Error: A Git Repository cannot be connected to more than 150 Projects. (400)\nRequest a Limit Increase: https://vercel.com/help?teamSlug=my-team`
      );
    });

    it('uses the same call-to-action line for a custom-limit (raised) enterprise payload', async () => {
      // 300 is a custom/raised override (the default enterprise limit is 150);
      // the CLI just echoes whatever limit/message the API sends.
      await connectAndExpect(
        {
          ...limitErrorBase,
          message:
            'A Git Repository cannot be connected to more than 300 Projects.',
          currentPlan: 'enterprise',
          limit: 300,
          linked: 300,
          nextTierLimit: null,
          ctaLabel: 'Request a Limit Increase',
          ctaUrl: 'https://vercel.com/help?teamSlug=enterprise-team',
        },
        `Error: A Git Repository cannot be connected to more than 300 Projects. (400)\nRequest a Limit Increase: https://vercel.com/help?teamSlug=enterprise-team`
      );
    });

    it('falls back to the action/link fields when no call to action is provided', async () => {
      await connectAndExpect(
        { ...limitErrorBase },
        `Error: A Git Repository cannot be connected to more than 10 Projects. (400)\nLearn More: https://vercel.link/repository-connection-limit`
      );
    });
  });

  it('should connect the default option of multiple remotes', async () => {
    const cwd = fixture('multiple-remotes');
    client.cwd = cwd;
    try {
      await fs.rename(join(cwd, 'git'), join(cwd, '.git'));
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'multiple-remotes',
        name: 'multiple-remotes',
      });

      client.setArgv('git', 'connect');
      const gitPromise = git(client);

      await expect(client.stderr).toOutput('Found multiple remote URLs.');
      await expect(client.stderr).toOutput(
        'Which remote do you want to connect?'
      );

      client.stdin.write('\r');

      await expect(client.stderr).toOutput(
        'Connecting GitHub repository: https://github.com/user/repo'
      );
      await expect(client.stderr).toOutput('Connected');

      const exitCode = await gitPromise;
      expect(exitCode).toEqual(0);

      const project: Project = await client.fetch(
        `/v8/projects/multiple-remotes`
      );
      expect(project.link).toMatchObject({
        type: 'github',
        repo: 'user/repo',
        repoId: 1010,
        gitCredentialId: '',
        sourceless: true,
        createdAt: 1656109539791,
        updatedAt: 1656109539791,
      });
    } finally {
      await fs.rename(join(cwd, '.git'), join(cwd, 'git'));
    }
  });

  it('should connect a given repository', async () => {
    const cwd = fixture('no-remote-url');
    client.cwd = cwd;
    try {
      await fs.rename(join(cwd, 'git'), join(cwd, '.git'));
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'no-remote-url',
        name: 'no-remote-url',
      });

      client.setArgv('git', 'connect', 'https://github.com/user2/repo2');
      const gitPromise = git(client);

      await expect(client.stderr).toOutput(
        `Connecting GitHub repository: https://github.com/user2/repo2`
      );
      await expect(client.stderr).toOutput(`Connected`);

      const newProjectData: Project = await client.fetch(
        `/v8/projects/no-remote-url`
      );
      expect(newProjectData.link).toMatchObject({
        type: 'github',
        repo: 'user2/repo2',
        repoId: 1010,
        gitCredentialId: '',
        sourceless: true,
        createdAt: 1656109539791,
        updatedAt: 1656109539791,
      });

      await expect(gitPromise).resolves.toEqual(0);
    } finally {
      await fs.rename(join(cwd, '.git'), join(cwd, 'git'));
    }
  });

  it('should prompt when it finds a repository', async () => {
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

      client.setArgv('git', 'connect', 'https://github.com/user2/repo2');
      const gitPromise = git(client);

      await expect(client.stderr).toOutput(
        `Found a repository in your local Git Config: https://github.com/user/repo`
      );
      await expect(client.stderr).toOutput(
        `Do you still want to connect https://github.com/user2/repo2? (y/N)`
      );
      client.stdin.write('y\n');
      await expect(client.stderr).toOutput(
        `Connecting GitHub repository: https://github.com/user2/repo2`
      );
      await expect(client.stderr).toOutput(`Connected`);

      const newProjectData: Project = await client.fetch(
        `/v8/projects/new-connection`
      );
      expect(newProjectData.link).toMatchObject({
        type: 'github',
        repo: 'user2/repo2',
        repoId: 1010,
        gitCredentialId: '',
        sourceless: true,
        createdAt: 1656109539791,
        updatedAt: 1656109539791,
      });

      await expect(gitPromise).resolves.toEqual(0);
    } finally {
      await fs.rename(join(cwd, '.git'), join(cwd, 'git'));
    }
  });

  it('should prompt when it finds multiple remotes', async () => {
    const cwd = fixture('multiple-remotes');
    client.cwd = cwd;
    try {
      await fs.rename(join(cwd, 'git'), join(cwd, '.git'));
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'multiple-remotes',
        name: 'multiple-remotes',
      });

      client.setArgv('git', 'connect', 'https://github.com/user3/repo3');
      const gitPromise = git(client);

      await expect(client.stderr).toOutput(
        `Found multiple Git repositories in your local Git config:`
      );
      await expect(client.stderr).toOutput(
        `Do you still want to connect https://github.com/user3/repo3? (y/N)`
      );
      expect(stripAnsi(client.stderr.getFullOutput())).toMatch(
        /Found multiple Git repositories in your local Git config:\n\s{0,2}• origin: https:\/\/github\.com\/user\/repo\.git\n\s{0,2}• secondary: https:\/\/github\.com\/user\/repo2\.git/
      );
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput(
        `Connecting GitHub repository: https://github.com/user3/repo3`
      );
      await expect(client.stderr).toOutput(`Connected`);

      const newProjectData: Project = await client.fetch(
        `/v8/projects/multiple-remotes`
      );
      expect(newProjectData.link).toMatchObject({
        type: 'github',
        repo: 'user3/repo3',
        repoId: 1010,
        gitCredentialId: '',
        sourceless: true,
        createdAt: 1656109539791,
        updatedAt: 1656109539791,
      });

      await expect(gitPromise).resolves.toEqual(0);
    } finally {
      await fs.rename(join(cwd, '.git'), join(cwd, 'git'));
    }
  });

  it('should continue as normal when input matches single git remote', async () => {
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

      client.setArgv('git', 'connect', 'https://github.com/user/repo');
      const gitPromise = git(client);

      await expect(client.stderr).toOutput(
        `Connecting GitHub repository: https://github.com/user/repo`
      );
      await expect(client.stderr).toOutput(`Connected`);

      const newProjectData: Project = await client.fetch(
        `/v8/projects/new-connection`
      );
      expect(newProjectData.link).toMatchObject({
        type: 'github',
        repo: 'user/repo',
        repoId: 1010,
        gitCredentialId: '',
        sourceless: true,
        createdAt: 1656109539791,
        updatedAt: 1656109539791,
      });

      await expect(gitPromise).resolves.toEqual(0);
    } finally {
      await fs.rename(join(cwd, '.git'), join(cwd, 'git'));
    }
  });
});
