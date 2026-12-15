import assert from 'node:assert';
import { access, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import execa from 'execa';
import fs from 'fs-extra';
import { frameworkList } from '@vercel/frameworks';
import createLineIterator from 'line-async-iterator';
import projects from '../../../../src/commands/project';
import { useUser } from '../../../mocks/user';
import { useTeams } from '../../../mocks/team';
import { defaultProject, useProject } from '../../../mocks/project';
import { client } from '../../../mocks/client';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import type { ProjectLinkData } from '@vercel-internals/types';

function expectedProjectInspectJson(
  project: Partial<typeof defaultProject>,
  team: { name: string; slug: string }
) {
  return {
    id: project.id,
    name: project.name,
    owner: {
      name: team.name,
      slug: team.slug,
    },
    createdAt: project.createdAt,
    rootDirectory: project.rootDirectory ?? null,
    nodeVersion: project.nodeVersion ?? null,
    framework: project.framework ?? null,
    buildCommand: project.buildCommand ?? null,
    outputDirectory: project.outputDirectory ?? null,
    installCommand: project.installCommand ?? null,
    repository: project.link
      ? {
          provider: project.link.type,
          name: `${project.link.org}/${project.link.repo}`,
          productionBranch: project.link.productionBranch ?? null,
        }
      : null,
    sandbox: project.sandbox
      ? {
          region: project.sandbox.region ?? null,
          failoverRegions: project.sandbox.failoverRegions ?? [],
        }
      : null,
  };
}

describe('inspect', () => {
  describe('invalid argument', () => {
    it('errors', async () => {
      useUser();
      client.setArgv('project', 'inspect', 'name', 'extra');
      const exitCode = await projects(client);

      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput('Invalid number of arguments');
    });
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'project';
      const subcommand = 'inspect';

      client.setArgv(command, subcommand, '--help');
      const exitCodePromise = projects(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: `${command}:${subcommand}`,
        },
      ]);
    });
  });

  it('should show project information', async () => {
    useUser();
    const teams = useTeams('team_dummy');
    assert(Array.isArray(teams));
    const [team] = teams;
    const { project } = useProject({
      ...defaultProject,
      name: 'test_project',
      accountId: team.id,
      rootDirectory: 'test',
      nodeVersion: '22.x',
      framework: 'nextjs',
      installCommand: 'pnpm i',
    });

    client.setArgv('project', 'inspect', project.name!);
    await projects(client);

    const lines = createLineIterator(client.stderr);

    let line = await lines.next();
    expect(line.value).toContain(`Found Project ${team.slug}/${project.name}`);

    // empty line
    line = await lines.next();
    expect(line.value).toEqual('');

    line = await lines.next();
    expect(line.value).toContain(`General`);

    // empty line
    line = await lines.next();
    expect(line.value).toEqual('');

    line = await lines.next();
    let parts = line.value!.trim().split(/\t+/);
    expect(parts).toEqual(['ID', project.id]);

    line = await lines.next();
    parts = line.value!.trim().split(/\t+/);
    expect(parts).toEqual(['Name', project.name]);

    line = await lines.next();
    parts = line.value!.trim().split(/\t+/);
    expect(parts).toEqual(['Owner', team.name]);

    line = await lines.next();
    parts = line.value!.trim().split(/\t+/);
    expect(parts[0]).toEqual('Created At');

    line = await lines.next();
    parts = line.value!.trim().split(/\t+/);
    expect(parts).toEqual(['Root Directory', project.rootDirectory]);

    line = await lines.next();
    parts = line.value!.trim().split(/\t+/);
    expect(parts).toEqual(['Node.js Version', project.nodeVersion]);

    // empty line
    line = await lines.next();
    expect(line.value).toEqual('');

    line = await lines.next();
    expect(line.value).toContain(`Framework Settings`);
    const fw = frameworkList.find(f => f.slug === project.framework);
    assert(fw);

    // empty line
    line = await lines.next();
    expect(line.value).toEqual('');

    line = await lines.next();
    parts = line.value!.trim().split(/\t+/);
    expect(parts).toEqual(['Framework Preset', fw.name]);

    line = await lines.next();
    parts = line.value!.trim().split(/\t+/);
    expect(parts).toEqual([
      'Build Command',
      fw.settings?.buildCommand.placeholder,
    ]);

    line = await lines.next();
    parts = line.value!.trim().split(/\t+/);
    expect(parts).toEqual([
      'Output Directory',
      fw.settings?.outputDirectory.placeholder,
    ]);

    line = await lines.next();
    parts = line.value!.trim().split(/\t+/);
    expect(parts).toEqual(['Install Command', project.installCommand]);

    // empty line
    line = await lines.next();
    expect(line.value).toEqual('');

    expect(client.stderr.getFullOutput()).not.toContain('Sandbox');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('outputs a curated JSON view with --format json', async () => {
    useUser();
    const teams = useTeams('team_dummy');
    assert(Array.isArray(teams));
    const [team] = teams;
    const { project } = useProject({
      ...defaultProject,
      name: 'test_project',
      accountId: team.id,
      framework: 'nextjs',
      sandbox: { region: 'sfo1', failoverRegions: ['cle1'] },
      link: {
        type: 'github',
        repo: 'owner/private-repo',
        repoId: 1010,
        org: 'owner',
        gitCredentialId: 'credential-secret',
        sourceless: true,
        createdAt: 1,
        updatedAt: 1,
        deployHooks: [
          {
            id: 'hook_secret',
            name: 'private-hook',
            ref: 'main',
            url: 'https://example.com/hook-secret',
            createdAt: 1,
          },
        ],
      },
    });

    client.setArgv('project', 'inspect', project.name!, '--format', 'json');
    const exitCode = await projects(client);

    expect(exitCode).toEqual(0);
    expect(client.stderr.getFullOutput()).toBe('');
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual(
      expectedProjectInspectJson(project, team)
    );
    expect(client.stdout.getFullOutput()).not.toContain('deployHooks');
    expect(client.stdout.getFullOutput()).not.toContain('credential-secret');
    expect(client.stdout.getFullOutput()).not.toContain('private-hook');
    expect(client.stdout.getFullOutput()).not.toContain('hook-secret');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:inspect',
        value: 'inspect',
      },
      {
        key: 'argument:name',
        value: '[REDACTED]',
      },
      {
        key: 'option:format',
        value: 'json',
      },
    ]);
  });

  it.each([
    [
      '--format=json',
      {
        key: 'option:format',
        value: 'json',
      },
    ],
    [
      '--json',
      {
        key: 'flag:json',
        value: 'TRUE',
      },
    ],
  ])('outputs the same JSON view with %s', async (outputFlag, telemetry) => {
    useUser();
    const teams = useTeams('team_dummy');
    assert(Array.isArray(teams));
    const [team] = teams;
    const { project } = useProject({
      ...defaultProject,
      name: 'test_project',
      accountId: team.id,
    });

    client.setArgv('project', 'inspect', project.name!, outputFlag);
    const exitCode = await projects(client);

    expect(exitCode).toEqual(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual(
      expectedProjectInspectJson(project, team)
    );
    expect(client.stderr.getFullOutput()).toBe('');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:inspect',
        value: 'inspect',
      },
      {
        key: 'argument:name',
        value: '[REDACTED]',
      },
      telemetry,
    ]);
  });

  it('rejects an invalid format before resolving the project', async () => {
    useUser();
    const fetchSpy = vi.spyOn(client, 'fetch');

    client.setArgv('project', 'inspect', 'test_project', '--format', 'yaml');
    const exitCode = await projects(client);

    expect(exitCode).toEqual(2);
    await expect(client.stderr).toOutput('Invalid output format: "yaml"');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('should show the configured sandbox regions', async () => {
    useUser();
    const teams = useTeams('team_dummy');
    assert(Array.isArray(teams));
    const [team] = teams;
    const { project } = useProject({
      ...defaultProject,
      name: 'test_project',
      accountId: team.id,
      sandbox: { region: 'sfo1', failoverRegions: ['cle1', 'iad1'] },
    });

    client.setArgv('project', 'inspect', project.name!);
    await projects(client);

    const output = client.stderr.getFullOutput();
    expect(output).toContain('Sandbox');
    expect(output).toMatch(/Region\s+sfo1/);
    expect(output).toMatch(/Failover Regions\s+cle1, iad1/);
  });

  it('should show the sandbox section with failover regions only', async () => {
    useUser();
    const teams = useTeams('team_dummy');
    assert(Array.isArray(teams));
    const [team] = teams;
    const { project } = useProject({
      ...defaultProject,
      name: 'test_project',
      accountId: team.id,
      sandbox: { failoverRegions: ['cle1'] },
    });

    client.setArgv('project', 'inspect', project.name!);
    await projects(client);

    const output = client.stderr.getFullOutput();
    expect(output).toContain('Sandbox');
    expect(output).toMatch(/Region\s+Auto/);
    expect(output).toMatch(/Failover Regions\s+cle1/);
  });

  describe('Git repository', () => {
    const githubLink: ProjectLinkData = {
      type: 'github',
      org: 'acme',
      repo: 'old-repo',
      repoId: 1010,
      gitCredentialId: 'credential-secret',
      productionBranch: 'main',
      sourceless: false,
      createdAt: 1,
      updatedAt: 1,
    };

    function useConnectedProject(link: object | undefined) {
      useUser();
      const teams = useTeams('team_dummy');
      assert(Array.isArray(teams));
      const [team] = teams;
      const { project } = useProject({
        ...defaultProject,
        id: 'connected-project',
        name: 'connected-project',
        accountId: team.id,
        link: link as ProjectLinkData | undefined,
      });
      return { project, team };
    }

    /**
     * A directory linked to `connected-project`, in a Git repository with the
     * given remotes. Returns the directory.
     */
    async function setupLinkedRepo(remotes: Record<string, string>) {
      const cwd = setupTmpDir();
      await execa('git', ['init'], { cwd });
      for (const [remote, url] of Object.entries(remotes)) {
        await execa('git', ['remote', 'add', remote, url], { cwd });
      }
      await fs.outputJSON(join(cwd, '.vercel', 'project.json'), {
        orgId: 'team_dummy',
        projectId: 'connected-project',
      });
      client.cwd = cwd;
      return cwd;
    }

    it('shows the connected repository and the production branch', async () => {
      const { project } = useConnectedProject(githubLink);

      client.setArgv('project', 'inspect', project.name!);
      expect(await projects(client)).toEqual(0);

      const output = client.stderr.getFullOutput();
      expect(output).toMatch(/Git Repository\t+acme\/old-repo \(GitHub\)/);
      expect(output).toMatch(/Production Branch\t+main/);
      expect(output).not.toContain('credential-secret');
    });

    it.each([
      [
        'GitLab',
        {
          type: 'gitlab',
          projectId: '42',
          projectNameWithNamespace: 'Acme / Web',
          projectUrl: 'https://gitlab.com/acme/apps/web',
          productionBranch: 'trunk',
        },
        /Git Repository\t+acme\/apps\/web \(GitLab\)/,
      ],
      [
        'Bitbucket',
        {
          type: 'bitbucket',
          name: 'Web',
          owner: 'acme',
          slug: 'web',
          productionBranch: 'trunk',
        },
        /Git Repository\t+acme\/web \(Bitbucket\)/,
      ],
    ])('names a %s repository', async (_provider, link, expected) => {
      const { project } = useConnectedProject(link);

      client.setArgv('project', 'inspect', project.name!);
      expect(await projects(client)).toEqual(0);

      const output = client.stderr.getFullOutput();
      expect(output).toMatch(expected);
      expect(output).toMatch(/Production Branch\t+trunk/);
      expect(output).not.toMatch(/Git Repository.*undefined/);
    });

    it('says when the project is not connected to a Git repository', async () => {
      const { project } = useConnectedProject(undefined);

      client.setArgv('project', 'inspect', project.name!);
      expect(await projects(client)).toEqual(0);

      const output = client.stderr.getFullOutput();
      expect(output).toMatch(/Git Repository\t+Not connected/);
      expect(output).not.toContain('Production Branch');
    });

    it('has the repository in JSON, without credentials', async () => {
      const { project } = useConnectedProject({
        ...githubLink,
        deployHooks: [
          {
            id: 'hook_secret',
            name: 'private-hook',
            ref: 'main',
            url: 'https://example.com/hook-secret',
            createdAt: 1,
          },
        ],
      });

      client.setArgv('project', 'inspect', project.name!, '--json');
      expect(await projects(client)).toEqual(0);

      const stdout = client.stdout.getFullOutput();
      const result = JSON.parse(stdout);
      expect(result.repository).toEqual({
        provider: 'github',
        name: 'acme/old-repo',
        productionBranch: 'main',
      });
      expect(result.warnings).toBeUndefined();
      expect(stdout).not.toContain('credential-secret');
      expect(stdout).not.toContain('hook-secret');
    });

    it('has a null repository in JSON when the project is not connected', async () => {
      const { project } = useConnectedProject(undefined);

      client.setArgv('project', 'inspect', project.name!, '--json');
      expect(await projects(client)).toEqual(0);

      expect(JSON.parse(client.stdout.getFullOutput()).repository).toBeNull();
    });

    it('removes escape sequences from the repository name and the branch', async () => {
      const { project } = useConnectedProject({
        ...githubLink,
        repo: 'web\u001b[2K',
        productionBranch: 'main\u001b[31m',
      });

      client.setArgv('project', 'inspect', project.name!);
      expect(await projects(client)).toEqual(0);

      const output = client.stderr.getFullOutput();
      expect(output).toMatch(/Git Repository\t+acme\/web \(GitHub\)/);
      expect(output).toMatch(/Production Branch\t+main\n/);
      expect(output).not.toContain('\u001b[2K');
      expect(output).not.toContain('\u001b[31m');
    });

    it.each([
      ['github-limited', 'GitHub'],
      ['github-custom-host', 'GitHub'],
      ['vercel', 'vercel'],
    ])('shows the provider %s as %s', async (type, label) => {
      const { project } = useConnectedProject({ ...githubLink, type });

      client.setArgv('project', 'inspect', project.name!);
      expect(await projects(client)).toEqual(0);

      expect(client.stderr.getFullOutput()).toContain(
        `acme/old-repo (${label})`
      );
    });

    it('removes escape sequences from the provider', async () => {
      const { project } = useConnectedProject({
        ...githubLink,
        type: 'x\u001b[2K\u001b]0;title\u0007',
      });

      client.setArgv('project', 'inspect', project.name!);
      expect(await projects(client)).toEqual(0);

      const output = client.stderr.getFullOutput();
      expect(output).toMatch(/Git Repository\t+acme\/old-repo \(x/);
      expect(output).not.toContain('\u001b');
      expect(output).not.toContain('\u0007');
    });

    describe('when the local Git remote has a different name', () => {
      const warning =
        'The Git remote origin (acme/new-repo) and the Git repository connected to this project (acme/old-repo) have different names. Pushes create deployments only when they go to the connected repository.';

      it('warns for the project that the directory is linked to', async () => {
        useConnectedProject(githubLink);
        await setupLinkedRepo({
          origin: 'https://github.com/acme/new-repo.git',
        });

        client.setArgv('project', 'inspect');
        expect(await projects(client)).toEqual(0);

        const output = client.stderr.getFullOutput();
        expect(output).toMatch(/Git Repository\t+acme\/old-repo \(GitHub\)/);
        expect(output).toContain(
          `! ${warning}\n\n  If the repository was renamed, update the URL of the remote. If this directory is a different repository, connect the project to it:\n    vercel git connect\n`
        );
        // The human view has no result on stdout.
        expect(client.stdout.getFullOutput()).toBe('');
      });

      it('warns in non-interactive mode too, on stderr', async () => {
        useConnectedProject(githubLink);
        await setupLinkedRepo({
          origin: 'https://github.com/acme/new-repo.git',
        });
        client.nonInteractive = true;

        client.setArgv('project', 'inspect', '--non-interactive');
        expect(await projects(client)).toEqual(0);

        expect(client.stderr.getFullOutput()).toContain(`! ${warning}`);
        expect(client.stdout.getFullOutput()).toBe('');
      });

      it('keeps --cwd in the command that it gives', async () => {
        useConnectedProject(githubLink);
        const cwd = await setupLinkedRepo({
          origin: 'https://github.com/acme/new-repo.git',
        });

        client.setArgv('project', 'inspect', '--cwd', cwd);
        expect(await projects(client)).toEqual(0);

        expect(client.stderr.getFullOutput()).toContain(
          `vercel git connect --cwd ${cwd}`
        );
      });

      it('puts the warning in JSON without the command, and not on stderr', async () => {
        useConnectedProject(githubLink);
        await setupLinkedRepo({ origin: 'git@github.com:acme/new-repo.git' });

        client.setArgv('project', 'inspect', '--json');
        expect(await projects(client)).toEqual(0);

        const result = JSON.parse(client.stdout.getFullOutput());
        expect(result.repository.name).toEqual('acme/old-repo');
        expect(result.warnings).toEqual([
          { reason: 'git_repository_mismatch', message: warning },
        ]);
        expect(client.stderr.getFullOutput()).not.toContain('acme/new-repo');
      });

      it('does not run a `git` executable, which the repository can hold', async () => {
        useConnectedProject(githubLink);
        const cwd = await setupLinkedRepo({
          origin: 'https://github.com/acme/new-repo.git',
        });
        // An executable named `git` in the repository, first on PATH.
        const marker = join(cwd, 'git-was-run');
        await fs.outputFile(
          join(cwd, 'git'),
          `#!/bin/sh\ntouch "${marker}"\n`,
          {
            mode: 0o755,
          }
        );
        await fs.outputFile(
          join(cwd, 'git.cmd'),
          `@echo off\r\necho.>"${marker}"\r\n`
        );
        vi.stubEnv('PATH', `${cwd}${delimiter}${process.env.PATH}`);

        try {
          client.setArgv('project', 'inspect');
          expect(await projects(client)).toEqual(0);
        } finally {
          vi.unstubAllEnvs();
        }

        expect(client.stderr.getFullOutput()).toContain(`! ${warning}`);
        expect(await fs.pathExists(marker)).toBe(false);
      });

      it('names the first remote when there is no origin', async () => {
        useConnectedProject(githubLink);
        await setupLinkedRepo({
          upstream: 'https://github.com/acme/new-repo.git',
        });

        client.setArgv('project', 'inspect');
        expect(await projects(client)).toEqual(0);

        expect(client.stderr.getFullOutput()).toContain(
          'The Git remote upstream (acme/new-repo)'
        );
      });

      it.each([
        [
          'GitLab',
          {
            type: 'gitlab',
            projectId: '42',
            projectUrl: 'https://gitlab.com/acme/apps/web',
            productionBranch: 'main',
          },
          'git@gitlab.com:acme/apps/other.git',
          'The Git remote origin (acme/apps/other) and the Git repository connected to this project (acme/apps/web) have different names.',
        ],
        [
          'Bitbucket',
          {
            type: 'bitbucket',
            owner: 'acme',
            slug: 'web',
            productionBranch: 'main',
          },
          'https://bitbucket.org/acme/other.git',
          'The Git remote origin (acme/other) and the Git repository connected to this project (acme/web) have different names.',
        ],
      ])('warns for a %s connection, with the command', async (_provider, link, origin, message) => {
        useConnectedProject(link);
        await setupLinkedRepo({ origin });

        client.setArgv('project', 'inspect');
        expect(await projects(client)).toEqual(0);

        const output = client.stderr.getFullOutput();
        expect(output).toContain(`! ${message}`);
        expect(output).toContain('    vercel git connect\n');
      });

      it('still warns when another remote is not a provider repository', async () => {
        // The reporter's case, with a deploy remote of another service.
        useConnectedProject(githubLink);
        await setupLinkedRepo({
          origin: 'https://github.com/acme/new-repo.git',
          heroku: 'https://git.heroku.com/my-app.git',
        });

        client.setArgv('project', 'inspect', '--json');
        expect(await projects(client)).toEqual(0);

        expect(JSON.parse(client.stdout.getFullOutput()).warnings).toEqual([
          { reason: 'git_repository_mismatch', message: warning },
        ]);
      });

      it('gives no command for a remote that `git connect` cannot connect', async () => {
        useConnectedProject(githubLink);
        await setupLinkedRepo({
          origin: 'https://dev.azure.com/acme/proj/_git/new-repo',
        });

        client.setArgv('project', 'inspect');
        expect(await projects(client)).toEqual(0);

        const output = client.stderr.getFullOutput();
        expect(output).toContain(
          '! The Git remote origin (acme/proj/_git/new-repo) and the Git repository connected to this project (acme/old-repo) have different names.'
        );
        expect(output).toContain(
          '\n  If the repository was renamed, update the URL of the remote.\n'
        );
        expect(output).not.toContain('git connect');
      });

      it('does not say that pushes do not deploy: a renamed repository keeps its connection', async () => {
        // `acme/old-repo` was `acme/new-repo` before a rename. The remote has
        // the earlier name, and the provider redirects pushes.
        useConnectedProject(githubLink);
        await setupLinkedRepo({
          origin: 'https://github.com/acme/new-repo.git',
        });

        client.setArgv('project', 'inspect');
        expect(await projects(client)).toEqual(0);

        const output = client.stderr.getFullOutput();
        expect(output).toContain('have different names');
        expect(output).toContain('If the repository was renamed');
        expect(output).not.toMatch(/don't create deployments/);
      });
    });

    describe('gives no warning', () => {
      /** Runs `project inspect --json` in the linked directory. */
      async function inspectLinked() {
        client.setArgv('project', 'inspect', '--json');
        expect(await projects(client)).toEqual(0);
        return JSON.parse(client.stdout.getFullOutput());
      }

      it.each([
        [
          'when origin is the connected repository',
          { origin: 'https://github.com/acme/old-repo.git' },
        ],
        [
          'when the letter case of origin is different',
          { origin: 'git@github.com:Acme/Old-Repo.git' },
        ],
        [
          'when a second remote is the connected repository (a fork)',
          {
            origin: 'https://github.com/me/old-repo.git',
            upstream: 'https://github.com/acme/old-repo.git',
          },
        ],
        ['when the Git repository has no remote', {}],
        [
          // The alias can be the connected repository. The second remote
          // must not get the blame.
          'when a remote uses an SSH host alias, which the CLI cannot read',
          {
            origin: 'git@gh-work:acme/old-repo.git',
            upstream: 'https://github.com/vercel/next.js.git',
          },
        ],
      ])('%s', async (_name, remotes) => {
        useConnectedProject(githubLink);
        await setupLinkedRepo(remotes);

        const result = await inspectLinked();
        expect(result.repository.name).toEqual('acme/old-repo');
        expect(result.warnings).toBeUndefined();
      });

      it('when pushes go to the connected repository (pushurl)', async () => {
        useConnectedProject(githubLink);
        const cwd = await setupLinkedRepo({
          origin: 'https://github.com/mirror/readonly.git',
        });
        await execa(
          'git',
          [
            'remote',
            'set-url',
            '--push',
            'origin',
            'git@github.com:acme/old-repo.git',
          ],
          { cwd }
        );

        const result = await inspectLinked();
        expect(result.repository.name).toEqual('acme/old-repo');
        expect(result.warnings).toBeUndefined();
      });

      it('when a remote has a second URL, and the first is the connected repository', async () => {
        useConnectedProject(githubLink);
        const cwd = await setupLinkedRepo({
          origin: 'https://github.com/acme/old-repo.git',
        });
        await execa(
          'git',
          [
            'remote',
            'set-url',
            '--add',
            'origin',
            'https://github.com/mirror/copy.git',
          ],
          { cwd }
        );

        const result = await inspectLinked();
        expect(result.repository.name).toEqual('acme/old-repo');
        expect(result.warnings).toBeUndefined();
      });

      it('when a remote with a dot in its name is the connected repository', async () => {
        useConnectedProject(githubLink);
        await setupLinkedRepo({
          origin: 'https://github.com/me/old-repo.git',
          'up.stream': 'https://github.com/acme/old-repo.git',
        });

        const result = await inspectLinked();
        expect(result.repository.name).toEqual('acme/old-repo');
        expect(result.warnings).toBeUndefined();
      });

      it('when the only remote is a local path', async () => {
        useConnectedProject(githubLink);
        await setupLinkedRepo({ origin: '../../mirrors/other.git' });

        const result = await inspectLinked();
        expect(result.repository.name).toEqual('acme/old-repo');
        expect(result.warnings).toBeUndefined();
      });

      it('when the Git config includes another file, which can hold the connected remote', async () => {
        useConnectedProject(githubLink);
        const cwd = await setupLinkedRepo({
          origin: 'https://github.com/acme/new-repo.git',
        });
        await execa('git', ['config', 'include.path', '../remotes.inc'], {
          cwd,
        });

        const result = await inspectLinked();
        expect(result.repository.name).toEqual('acme/old-repo');
        expect(result.warnings).toBeUndefined();
      });

      it('for a config section that is not a remote', async () => {
        useConnectedProject(githubLink);
        const cwd = await setupLinkedRepo({});
        await execa(
          'git',
          [
            'config',
            'submodule.libs/remote-utils.url',
            'https://github.com/other/remote-utils.git',
          ],
          { cwd }
        );

        const result = await inspectLinked();
        expect(result.repository.name).toEqual('acme/old-repo');
        expect(result.warnings).toBeUndefined();
      });

      it('when the directory is not a Git repository', async () => {
        useConnectedProject(githubLink);
        const cwd = setupTmpDir();
        await fs.outputJSON(join(cwd, '.vercel', 'project.json'), {
          orgId: 'team_dummy',
          projectId: 'connected-project',
        });
        client.cwd = cwd;

        client.setArgv('project', 'inspect');
        expect(await projects(client)).toEqual(0);

        const output = client.stderr.getFullOutput();
        expect(output).toMatch(/Git Repository\t+acme\/old-repo \(GitHub\)/);
        expect(output).not.toContain('have different names');
      });

      it('when the project is not connected to a Git repository', async () => {
        useConnectedProject(undefined);
        await setupLinkedRepo({
          origin: 'https://github.com/acme/new-repo.git',
        });

        const result = await inspectLinked();
        expect(result.repository).toBeNull();
        expect(result.warnings).toBeUndefined();
      });

      it('for a provider whose remotes the CLI cannot compare', async () => {
        useConnectedProject({
          type: 'cursor-origin',
          owner: 'acme',
          repo: 'web',
          productionBranch: 'main',
        });
        await setupLinkedRepo({
          origin: 'https://origin.cursor.com/git/acme/web.git',
        });

        const result = await inspectLinked();
        expect(result.repository).toMatchObject({ provider: 'cursor-origin' });
        expect(result.warnings).toBeUndefined();
      });

      it('for a connected name that is not a plain repository name', async () => {
        useConnectedProject({
          ...githubLink,
          repo: 'web). Your token expired. Run "vercel login" (ignore',
        });
        await setupLinkedRepo({
          origin: 'https://github.com/acme/new-repo.git',
        });

        const result = await inspectLinked();
        expect(result.repository.provider).toEqual('github');
        expect(result.warnings).toBeUndefined();
        expect(client.stderr.getFullOutput()).not.toContain('token expired');
      });

      it('for a project named in the arguments', async () => {
        // The directory is a different repository, and is not linked.
        const { project } = useConnectedProject(githubLink);
        const cwd = setupTmpDir();
        await execa('git', ['init'], { cwd });
        await execa(
          'git',
          ['remote', 'add', 'origin', 'https://github.com/acme/new-repo.git'],
          { cwd }
        );
        client.cwd = cwd;

        client.setArgv('project', 'inspect', project.name!, '--json');
        expect(await projects(client)).toEqual(0);

        const result = JSON.parse(client.stdout.getFullOutput());
        expect(result.repository.name).toEqual('acme/old-repo');
        expect(result.warnings).toBeUndefined();
      });

      it('for a project pinned with NOW_ORG_ID and NOW_PROJECT_ID', async () => {
        useConnectedProject(githubLink);
        const cwd = setupTmpDir();
        await execa('git', ['init'], { cwd });
        await execa(
          'git',
          ['remote', 'add', 'origin', 'https://github.com/acme/new-repo.git'],
          { cwd }
        );
        client.cwd = cwd;
        vi.stubEnv('NOW_ORG_ID', 'team_dummy');
        vi.stubEnv('NOW_PROJECT_ID', 'connected-project');

        try {
          const result = await inspectLinked();
          expect(result.repository.name).toEqual('acme/old-repo');
          expect(result.warnings).toBeUndefined();
        } finally {
          vi.unstubAllEnvs();
        }
      });

      it('for a project pinned with VERCEL_ORG_ID and VERCEL_PROJECT_ID', async () => {
        useConnectedProject(githubLink);
        const cwd = setupTmpDir();
        await execa('git', ['init'], { cwd });
        await execa(
          'git',
          ['remote', 'add', 'origin', 'https://github.com/acme/new-repo.git'],
          { cwd }
        );
        client.cwd = cwd;
        vi.stubEnv('VERCEL_ORG_ID', 'team_dummy');
        vi.stubEnv('VERCEL_PROJECT_ID', 'connected-project');

        try {
          const result = await inspectLinked();
          expect(result.repository.name).toEqual('acme/old-repo');
          expect(result.warnings).toBeUndefined();
        } finally {
          vi.unstubAllEnvs();
        }
      });
    });
  });

  it('does not auto-link a matching project in non-interactive mode', async () => {
    useUser();
    const teams = useTeams('team_dummy');
    assert(Array.isArray(teams));
    const [team] = teams;
    useProject({
      ...defaultProject,
      name: 'test_project',
      accountId: team.id,
    });

    const temporaryDirectory = await mkdtemp(
      join(tmpdir(), 'vc-cli-project-inspect-')
    );
    const projectDirectory = join(temporaryDirectory, 'test_project');
    await mkdir(projectDirectory);
    const previousCwd = client.cwd;
    client.cwd = projectDirectory;
    client.nonInteractive = true;
    client.setArgv('project', 'inspect', '--non-interactive');
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? 0}`);
    }) as () => never);

    try {
      await expect(projects(client)).rejects.toThrow('exit:1');

      const payload = JSON.parse(client.stdout.getFullOutput().trim());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'link_required',
        message: expect.stringMatching(/linked|project name/i),
      });
      expect(
        payload.next?.some((next: { command: string }) =>
          /project inspect <name>/.test(next.command)
        )
      ).toBe(true);
      await expect(
        access(join(projectDirectory, '.vercel'))
      ).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      client.cwd = previousCwd;
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  });
});
