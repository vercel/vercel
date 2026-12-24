import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'fs-extra';
import { join } from 'node:path';
import * as vercelClient from '@vercel/client';
import deploy from '../../../../src/commands/deploy';
import * as createDeployModule from '../../../../src/util/deploy/create-deploy';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import {
  setupTmpDir,
  setupUnitFixture,
} from '../../../helpers/setup-unit-fixture';

const deploymentId = 'dpl_upload_root';

// A deploy that asks an unexpected question waits for an answer. Fail such a
// test in one minute, not after the default of the repository.
const timeout = 60_000;

/** Answers the deployment requests. Returns the files of each created deployment. */
function useDeploymentRequests() {
  const user = useUser();
  const created: string[][] = [];
  const deployment = {
    creator: { uid: user.id, username: user.username },
    id: deploymentId,
    url: 'upload-root.vercel.app',
    readyState: 'READY',
    aliasAssigned: true,
    alias: [],
  };
  client.scenario.post('/v13/deployments', (req, res) => {
    created.push(
      (req.body.files as { file: string }[]).map(({ file }) => file).sort()
    );
    res.json(deployment);
  });
  client.scenario.get(`/v13/deployments/${deploymentId}`, (_req, res) => {
    res.json(deployment);
  });
  return created;
}

function useContinueDeployment() {
  return vi
    .spyOn(vercelClient, 'continueDeployment')
    .mockImplementation(async function* () {
      yield {
        type: 'created',
        payload: {
          id: deploymentId,
          url: 'upload-root.vercel.app',
          readyState: 'READY',
          aliasAssigned: true,
          alias: [],
        },
      };
    });
}

/** Writes Build Output with one static file, `page`, to `directory`. */
async function writeBuildOutput(directory: string, page: string) {
  const outputDirectory = join(directory, '.vercel/output');
  await fs.outputJSON(join(outputDirectory, 'config.json'), { version: 3 });
  await fs.outputJSON(join(outputDirectory, 'builds.json'), {
    target: 'preview',
    builds: [],
  });
  await fs.outputFile(join(outputDirectory, 'static', page), '<h1>Hi</h1>');
}

/** Returns a function that gives the directory of each `createDeploy()` call. */
function watchCreateDeploy() {
  const createDeploy = vi.spyOn(createDeployModule, 'default');
  return () => createDeploy.mock.calls.map(([, , , path]) => path);
}

afterEach(() => {
  vi.restoreAllMocks();
});

// The text of the link file, so that `__proto__` is a key of the document.
const linkIds =
  '"orgId":"team_dummy","projectId":"static","projectName":"static"';

describe.each([
  {
    name: 'a `repoRoot` in `.vercel/project.json`',
    linkFile: (outside: string) =>
      `{${linkIds},"repoRoot":${JSON.stringify(outside)}}`,
  },
  {
    name: 'a `repoRoot` in the `__proto__` of `.vercel/project.json`',
    linkFile: (outside: string) =>
      `{${linkIds},"__proto__":{"repoRoot":${JSON.stringify(outside)}}}`,
  },
])('$name', { timeout }, ({ linkFile }) => {
  let project: string;
  let outside: string;

  beforeEach(async () => {
    useTeams('team_dummy');
    useProject({ ...defaultProject, name: 'static', id: 'static' });

    project = setupTmpDir('linked-project');
    await fs.outputFile(join(project, 'index.html'), '<h1>Hello</h1>');
    await writeBuildOutput(project, 'project.html');

    // A directory that the user did not select. The link file names it.
    outside = setupTmpDir('outside');
    await fs.outputFile(join(outside, 'secret.txt'), 'secret');
    await writeBuildOutput(outside, 'outside.html');

    await fs.outputFile(
      join(project, '.vercel/project.json'),
      linkFile(outside)
    );
    client.cwd = project;
  });

  it('does not move `deploy` to that directory', async () => {
    const created = useDeploymentRequests();
    client.setArgv('deploy');

    expect(await deploy(client)).toBe(0);
    expect(created).toEqual([['index.html']]);
  });

  it('does not move `deploy --prebuilt` to that directory', async () => {
    const created = useDeploymentRequests();
    client.setArgv('deploy', '--prebuilt');

    expect(await deploy(client)).toBe(0);
    expect(created).toHaveLength(1);
    expect(created[0]).toContain('.vercel/output/static/project.html');
    expect(created[0]).not.toContain('.vercel/output/static/outside.html');
  });

  it('does not move `deploy --dry` to that directory', async () => {
    useUser();
    client.setArgv('deploy', '--dry', '--format=json');

    expect(await deploy(client)).toBe(0);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.basePath).toEqual(project);
    expect(payload.files.map((file: { path: string }) => file.path)).toEqual([
      'index.html',
    ]);
  });

  it('does not move `deploy init` to that directory', async () => {
    useDeploymentRequests();
    // `deploy init` uploads no files, so check the directory it works in.
    const createDeployDirectories = watchCreateDeploy();
    client.setArgv('deploy', 'init');

    expect(await deploy(client)).toBe(0);
    expect(createDeployDirectories()).toEqual([project]);
  });

  it('does not move `deploy continue` to that directory', async () => {
    useUser();
    const continueDeployment = useContinueDeployment();
    client.setArgv('deploy', 'continue', '--deployment', deploymentId);

    expect(await deploy(client)).toBe(0);
    expect(continueDeployment).toHaveBeenCalledWith(
      expect.objectContaining({
        path: project,
        vercelOutputDir: join(project, '.vercel/output'),
      })
    );
  });
});

describe(
  'a Git configuration that names a root outside the selected directory',
  {
    timeout,
  },
  () => {
    let checkout: string;
    let outside: string;

    beforeEach(async () => {
      useTeams('team_dummy');
      useProject({ ...defaultProject, name: 'app', id: 'QmbKpqpiUqbcke' });

      // A repository that the user did not select. Its repository link has a
      // project for each path, so it also matches the selected directory.
      // The native call gives the paths that Git reports (no 8.3 short names).
      outside = fs.realpathSync.native(setupTmpDir('outside-repository'));
      await fs.outputJSON(join(outside, '.vercel/repo.json'), {
        remoteName: 'origin',
        projects: [
          {
            id: 'QmbKpqpiUqbcke',
            name: 'app',
            directory: '.',
            orgId: 'team_dummy',
          },
        ],
      });
      await fs.outputFile(join(outside, 'secret.txt'), 'secret');
      await writeBuildOutput(outside, 'outside.html');

      // The selected directory. Its Git configuration names the other one.
      checkout = fs.realpathSync.native(setupTmpDir('checkout'));
      await fs.outputFile(join(checkout, 'index.html'), '<h1>Hello</h1>');
      await writeBuildOutput(checkout, 'checkout.html');
      execFileSync('git', ['init', '-q'], { cwd: checkout });
      execFileSync('git', ['config', 'core.worktree', outside], {
        cwd: checkout,
      });
      client.cwd = checkout;
    });

    it.each([
      { args: ['deploy'] },
      { args: ['deploy', '--yes'] },
      { args: ['deploy', '--prebuilt'] },
      { args: ['deploy', '--dry'] },
      { args: ['deploy', 'init'] },
      { args: ['deploy', 'continue', '--deployment', deploymentId] },
    ])('refuses $args before it uploads', async ({ args }) => {
      const created = useDeploymentRequests();
      const createDeployDirectories = watchCreateDeploy();
      const continueDeployment = useContinueDeployment();
      client.setArgv(...args);

      expect(await deploy(client)).toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain("Can't deploy");
      expect(stderr).toContain('which does not contain this directory');
      expect(stderr).toContain('core.worktree');
      expect(created).toEqual([]);
      expect(createDeployDirectories()).toEqual([]);
      expect(continueDeployment).not.toHaveBeenCalled();
    });
  }
);

describe(
  'a repository link whose root is not the home directory',
  {
    timeout,
  },
  () => {
    it('uploads the repository root with no confirmation', async () => {
      useTeams('team_dummy');
      useProject({ ...defaultProject, name: 'app', id: 'QmbKpqpiUqbcke' });
      const created = useDeploymentRequests();
      const confirm = vi.spyOn(client.input, 'confirm');
      const repoRoot = setupUnitFixture('commands/deploy/monorepo-static');
      client.cwd = join(repoRoot, 'app');
      client.setArgv('deploy');

      expect(await deploy(client)).toBe(0);
      expect(created).toEqual([
        expect.arrayContaining(['app/index.html', 'app/style.css']),
      ]);
      expect(confirm).not.toHaveBeenCalled();
    });
  }
);

describe(
  'a prebuilt output directory that a symbolic link takes out of the selected directory',
  {
    timeout,
  },
  () => {
    let project: string;
    let outside: string;

    beforeEach(async () => {
      useTeams('team_dummy');
      useProject({ ...defaultProject, name: 'static', id: 'static' });

      project = setupTmpDir('linked-project');
      await fs.outputFile(join(project, 'index.html'), '<h1>Hello</h1>');

      // Build Output in a directory that the user did not select. Its build
      // failed: a deploy that reads this output shows the error.
      outside = setupTmpDir('outside');
      await writeBuildOutput(outside, 'outside.html');
      await fs.outputJSON(join(outside, '.vercel/output/builds.json'), {
        target: 'preview',
        error: { message: 'error text of the other directory' },
      });
      await fs.outputFile(
        join(outside, '.vercel/project.json'),
        `{${linkIds}}`
      );
      client.cwd = project;
    });

    describe.each([
      {
        name: '`.vercel/output` is the link',
        link: async () => {
          await fs.outputFile(
            join(project, '.vercel/project.json'),
            `{${linkIds}}`
          );
          fs.symlinkSync(
            join(outside, '.vercel/output'),
            join(project, '.vercel/output'),
            'junction'
          );
        },
      },
      {
        name: '`.vercel`, a parent directory, is the link',
        link: async () => {
          fs.symlinkSync(
            join(outside, '.vercel'),
            join(project, '.vercel'),
            'junction'
          );
        },
      },
    ])('$name', ({ link }) => {
      beforeEach(link);

      it('refuses `deploy --prebuilt` before it reads the output', async () => {
        const created = useDeploymentRequests();
        client.setArgv('deploy', '--prebuilt');

        expect(await deploy(client)).toBe(1);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          "Can't deploy the prebuilt output. With symbolic links resolved, it is not in the directory to upload."
        );
        expect(stderr).toMatch(/Output\s+\.vercel\/output\n/);
        expect(stderr).toContain(
          'Check the symbolic links in the path of the prebuilt output.'
        );
        expect(stderr).not.toContain('error text of the other directory');
        expect(created).toEqual([]);
      });

      it('refuses `deploy continue` before it uploads', async () => {
        useUser();
        const continueDeployment = useContinueDeployment();
        client.setArgv('deploy', 'continue', '--deployment', deploymentId);

        expect(await deploy(client)).toBe(1);
        expect(client.stderr.getFullOutput()).toContain(
          "Can't deploy the prebuilt output."
        );
        expect(continueDeployment).not.toHaveBeenCalled();
      });
    });
  }
);

describe(
  'a repository link with a Root Directory below a symbolic link that leaves the repository',
  {
    timeout,
  },
  () => {
    let repoRoot: string;
    let outside: string;

    beforeEach(async () => {
      useTeams('team_dummy');
      useProject({ ...defaultProject, name: 'app', id: 'QmbKpqpiUqbcke' });

      // `<root>/packages` is a link to a directory that is not in the
      // repository. The project of the repository link is `packages/app`.
      outside = setupTmpDir('outside');
      await fs.outputFile(join(outside, 'app/index.html'), '<h1>Hello</h1>');
      await writeBuildOutput(join(outside, 'app'), 'outside.html');

      repoRoot = setupTmpDir('repository');
      await fs.outputJSON(join(repoRoot, '.vercel/repo.json'), {
        remoteName: 'origin',
        projects: [
          {
            id: 'QmbKpqpiUqbcke',
            name: 'app',
            directory: 'packages/app',
            orgId: 'team_dummy',
          },
        ],
      });
      await fs.outputFile(join(repoRoot, 'README.md'), '# Repository');
      fs.symlinkSync(outside, join(repoRoot, 'packages'), 'junction');
      // The path is an argument. The working directory of a process has no
      // symbolic link in it, so it does not reach the repository link.
      client.cwd = repoRoot;
    });

    it('refuses `deploy --prebuilt` before it uploads', async () => {
      const created = useDeploymentRequests();
      client.setArgv('deploy', 'packages/app', '--prebuilt');

      expect(await deploy(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        "Can't deploy the prebuilt output."
      );
      expect(created).toEqual([]);
    });

    it('refuses `deploy` before it uploads', async () => {
      const created = useDeploymentRequests();
      client.setArgv('deploy', 'packages/app');

      expect(await deploy(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'is outside of the project'
      );
      expect(created).toEqual([]);
    });
  }
);
