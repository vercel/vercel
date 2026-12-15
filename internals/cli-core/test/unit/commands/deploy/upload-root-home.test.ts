import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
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

// The home directory of the code under test. It is in place before the
// modules load, because repository discovery reads the home directory once,
// at load, and stops its walk up there.
const home = await vi.hoisted(async () => {
  const { mkdtempSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  // The native call gives the path that Git reports. On Windows, `tmpdir()`
  // can have 8.3 short names (`RUNNER~1`), and Git reports the long names.
  return realpathSync.native(mkdtempSync(path.join(tmpdir(), 'vc-home-')));
});

// A deploy that asks an unexpected question waits for an answer. Fail such a
// test in one minute, not after the default of the repository.
const timeout = 60_000;

vi.mock('node:os', async importOriginal => {
  const os = await importOriginal<typeof import('node:os')>();
  const homedir = () => home;
  return { ...os, default: { ...os, homedir }, homedir };
});

const deploymentId = 'dpl_upload_root_home';
const repoLink = join('.vercel', 'repo.json');

/** Answers the deployment requests. Returns the files of each created deployment. */
function useDeploymentRequests() {
  const user = useUser();
  const created: string[][] = [];
  const deployment = {
    creator: { uid: user.id, username: user.username },
    id: deploymentId,
    url: 'upload-root-home.vercel.app',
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
          url: 'upload-root-home.vercel.app',
          readyState: 'READY',
          aliasAssigned: true,
          alias: [],
        },
      };
    });
}

beforeEach(async () => {
  useTeams('team_dummy');
  useProject({ ...defaultProject, name: 'app', id: 'QmbKpqpiUqbcke' });

  // The home directory is a Git repository, such as one for dotfiles, and it
  // has a repository link. Git then reports it as the root for `~/app`.
  await fs.emptyDir(home);
  execFileSync('git', ['init', '-q'], { cwd: home });
  await fs.outputJSON(join(home, repoLink), {
    remoteName: 'origin',
    projects: [
      {
        id: 'QmbKpqpiUqbcke',
        name: 'app',
        directory: 'app',
        orgId: 'team_dummy',
      },
    ],
  });
  await fs.outputFile(join(home, 'app/index.html'), '<h1>Hello</h1>');
  await fs.outputJSON(join(home, '.vercel/output/config.json'), {
    version: 3,
  });
  client.cwd = join(home, 'app');
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await fs.remove(home);
});

describe(
  'a repository link that makes the home directory the upload root',
  {
    timeout,
  },
  () => {
    it.each([
      { args: ['deploy'] },
      { args: ['deploy', '--yes'] },
      { args: ['deploy', '--prebuilt'] },
      { args: ['deploy', '--dry'] },
      { args: ['deploy', 'init'] },
      { args: ['deploy', 'continue', '--deployment', deploymentId] },
    ])('refuses non-interactive $args before it uploads', async ({ args }) => {
      const created = useDeploymentRequests();
      const createDeploy = vi.spyOn(createDeployModule, 'default');
      const continueDeployment = useContinueDeployment();
      client.setArgv(...args);
      client.nonInteractive = true;
      client.isAgent = true;
      client.agentName = 'v0';
      client.stdin.isTTY = false;
      const confirm = vi.spyOn(client.input, 'confirm');
      vi.spyOn(process, 'exit').mockImplementation(code => {
        throw new Error(`process.exit(${code})`);
      });

      await expect(deploy(client)).rejects.toThrow('process.exit(2)');
      const document = JSON.parse(client.stdout.getFullOutput());
      expect(document).toMatchObject({
        status: 'action_required',
        reason: 'interactive_confirmation_required',
        message: expect.stringContaining("Can't deploy your home directory"),
        userActionRequired: true,
      });
      expect(document.message).toContain(repoLink);
      expect(document.message).not.toContain('Run from your project directory');
      expect(confirm).not.toHaveBeenCalled();
      expect(created).toEqual([]);
      expect(createDeploy).not.toHaveBeenCalled();
      expect(continueDeployment).not.toHaveBeenCalled();
    });

    it('refuses without a terminal and names the repository link', async () => {
      const created = useDeploymentRequests();
      client.setArgv('deploy');
      client.stdin.isTTY = false;

      expect(await deploy(client)).toBe(2);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "Can't deploy your home directory without interactive confirmation."
      );
      expect(stderr).toContain(repoLink);
      expect(stderr).not.toContain('Do you want to continue?');
      expect(client.stdout.getFullOutput()).toBe('');
      expect(created).toEqual([]);
    });

    it('asks one time in a terminal and stops on "no"', async () => {
      const created = useDeploymentRequests();
      const confirm = vi.spyOn(client.input, 'confirm');
      client.setArgv('deploy');
      const exitCode = deploy(client);

      await expect(client.stderr).toOutput(
        'You are deploying your home directory. Do you want to continue?'
      );
      client.stdin.write('n\n');

      expect(await exitCode).toBe(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        'makes your home directory the directory to deploy.'
      );
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(created).toEqual([]);
    });

    it('uploads the repository root after a "yes" in a terminal', async () => {
      const created = useDeploymentRequests();
      client.setArgv('deploy');
      const exitCode = deploy(client);

      await expect(client.stderr).toOutput(
        'You are deploying your home directory. Do you want to continue?'
      );
      client.stdin.write('y\n');

      expect(await exitCode).toBe(0);
      expect(created).toEqual([expect.arrayContaining(['app/index.html'])]);
    });

    it('lets `deploy continue --error` run, because it uploads nothing', async () => {
      useUser();
      let body: unknown;
      client.scenario.post(
        `/deployments/${deploymentId}/continue`,
        (req, res) => {
          body = req.body;
          res.json({ id: deploymentId, readyState: 'ERROR', alias: [] });
        }
      );
      client.setArgv(
        'deploy',
        'continue',
        '--deployment',
        deploymentId,
        '--error',
        'External CI failed'
      );
      client.stdin.isTTY = false;

      expect(await deploy(client)).toBe(0);
      expect(body).toEqual({ errorMessage: 'External CI failed' });
      expect(client.stderr.getFullOutput()).not.toContain(
        "Can't deploy your home directory"
      );
    });
  }
);
