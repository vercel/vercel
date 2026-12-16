import { describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import { join } from 'path';
import stripAnsi from 'strip-ansi';
import * as vercelClient from '@vercel/client';
import { client } from '../../../mocks/client';
import deploy from '../../../../src/commands/deploy';
import output from '../../../../src/output-manager';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

// A prebuilt deployment skips a file that it references when a source
// exclusion matches the file. Each mode of `vercel deploy` must report that.

const HEADLINE =
  'A source exclusion matches 1 path that this prebuilt deployment references. The CLI skipped it.';
const MESSAGE = [
  HEADLINE,
  '',
  '  redirects/old.csv (`.vercelignore` rule)',
  '',
  'To upload a skipped path, remove its rule from `.vercelignore`, or move or rename the file.',
].join('\n');
const PRINTED = [
  `! ${HEADLINE}`,
  '',
  '  redirects/old.csv (`.vercelignore` rule)',
  '',
  '  To upload a skipped path, remove its rule from `.vercelignore`, or move or rename the file.',
  '',
].join('\n');
const WARNING = { reason: 'prebuilt_reference_skipped', message: MESSAGE };

const deploymentUrl = 'skipped-reference-abc123.vercel.app';
const deploymentId = 'dpl_skipped_reference';

const count = (text: string, part: string) => text.split(part).length - 1;
const stderr = () => stripAnsi(client.stderr.getFullOutput());
const stdoutJson = () => JSON.parse(client.stdout.getFullOutput());

/** A prebuilt project whose bulk redirects directory has one excluded file. */
async function setupProject(
  name: string,
  { filePathMap = false, excluded = true } = {}
) {
  const cwd = setupTmpDir(name);
  await fs.outputFile(join(cwd, 'redirects/a.csv'), '/a,/b');
  await fs.outputFile(join(cwd, 'redirects/old.csv'), '/c,/d');
  await fs.outputFile(
    join(cwd, '.vercelignore'),
    [excluded ? 'old.csv' : '', filePathMap ? 'README.md' : '', ''].join('\n')
  );
  await fs.outputJson(join(cwd, 'vercel.json'), {
    bulkRedirectsPath: 'redirects',
  });
  await fs.outputJson(join(cwd, '.vercel/project.json'), {
    orgId: 'team_dummy',
    projectId: 'static',
  });
  await fs.outputJson(join(cwd, '.vercel/output/config.json'), { version: 3 });
  if (filePathMap) {
    await fs.outputFile(join(cwd, 'README.md'), 'ignored source');
    await fs.outputJson(
      join(cwd, '.vercel/output/functions/api/example.func/.vc-config.json'),
      {
        runtime: 'nodejs20.x',
        handler: 'index.js',
        filePathMap: { 'README.md': 'README.md' },
      }
    );
  }
  return cwd;
}

type ApiError = { status: number; error: Record<string, unknown> };

/**
 * The API answers: the created deployment (or an error for the create
 * request), then the later state of the deployment.
 */
function useApi(
  created: Record<string, unknown> | ApiError = {},
  later: Record<string, unknown> = {}
) {
  const user = useUser();
  useTeams('team_dummy');
  useProject({ ...defaultProject, name: 'static', id: 'static' });
  const base = {
    creator: { uid: user.id, username: user.username },
    id: deploymentId,
    url: deploymentUrl,
    inspectorUrl: `https://vercel.com/team/project/${deploymentId}`,
    readyState: 'READY',
    target: 'production',
  };
  client.scenario.post('/v13/deployments', (_req, res) => {
    if ('error' in created) {
      res.statusCode = (created as ApiError).status;
      res.json({ error: created.error });
      return;
    }
    res.json({ ...base, ...created });
  });
  for (const id of [deploymentId, deploymentUrl]) {
    client.scenario.get(`/v13/deployments/${id}`, (_req, res) => {
      res.json({ ...base, aliasAssigned: true, alias: [], ...later });
    });
  }
}

/**
 * `createDeployment` reports the skipped references, then fails.
 *
 * It waits for the deployment options first, as the real client does before
 * it creates the deployment. The options wait for the Git metadata, whose Git
 * processes run in the project directory. Windows can't remove a directory
 * that a running process uses, so `deploy` must not return before they exit.
 */
function failAfterWarning(times = 1) {
  return vi
    .spyOn(vercelClient, 'createDeployment')
    .mockImplementation(async function* (_clientOptions, deploymentOptions) {
      await deploymentOptions;
      for (let i = 0; i < times; i++) {
        yield {
          type: 'warning',
          code: 'PREBUILT_REFERENCE_SKIPPED',
          payload: MESSAGE,
        };
      }
      throw new Error('create request failed');
    });
}

describe('deploy --prebuilt: skipped references', () => {
  it('prints the warning one time, before the result', async () => {
    useApi();
    const cwd = await setupProject('skipped-reference-human');

    client.setArgv('deploy', cwd, '--prebuilt');
    expect(await deploy(client)).toBe(0);

    expect(stderr()).toContain(PRINTED);
    expect(count(stderr(), HEADLINE)).toBe(1);
    expect(stderr().indexOf(HEADLINE)).toBeLessThan(
      stderr().indexOf(deploymentUrl)
    );
    expect(client.stdout.getFullOutput()).not.toContain('source exclusion');
  });

  it('prints it when stdout is redirected', async () => {
    useApi();
    const cwd = await setupProject('skipped-reference-redirected');

    client.stdout.isTTY = false;
    client.setArgv('deploy', cwd, '--prebuilt');
    expect(await deploy(client)).toBe(0);

    expect(stderr()).toContain(PRINTED);
    expect(count(stderr(), HEADLINE)).toBe(1);
    expect(client.stdout.getFullOutput()).not.toContain('source exclusion');
  });

  it('keeps the indentation with color off', async () => {
    useApi();
    const cwd = await setupProject('skipped-reference-no-color');

    try {
      client.setArgv('deploy', cwd, '--prebuilt', '--no-color');
      expect(await deploy(client)).toBe(0);
      expect(output.colorDisabled).toBe(true);
    } finally {
      output.initialize({ noColor: false });
    }

    expect(client.stderr.getFullOutput()).toContain(PRINTED);
  });

  it('starts the spinner again after the warning on a terminal', async () => {
    useApi();
    const cwd = await setupProject('skipped-reference-spinner');

    client.stderr.isTTY = true;
    client.setArgv('deploy', cwd, '--prebuilt');
    expect(await deploy(client)).toBe(0);

    const text = stderr();
    expect(count(text, 'Deploying ')).toBe(2);
    expect(text.indexOf(HEADLINE)).toBeLessThan(text.lastIndexOf('Deploying '));
  });

  it('lists it in `warnings` with --json', async () => {
    useApi();
    const cwd = await setupProject('skipped-reference-json');

    client.stderr.isTTY = false;
    client.setArgv('deploy', cwd, '--prebuilt', '--json');
    expect(await deploy(client)).toBe(0);

    const json = stdoutJson();
    expect(json.id).toBe(deploymentId);
    expect(json.warnings).toEqual([WARNING]);
    expect(json.warning).toBeUndefined();
    expect(count(stderr(), HEADLINE)).toBe(1);
    // The warning does not start the spinner again where there is no TTY.
    expect(count(stderr(), 'Deploying ')).toBe(1);
  });

  it('lists it in the deployment of a non-interactive result', async () => {
    useApi();
    const cwd = await setupProject('skipped-reference-non-interactive');

    client.setArgv('deploy', cwd, '--prebuilt', '--non-interactive');
    client.nonInteractive = true;
    expect(await deploy(client)).toBe(0);

    const payload = stdoutJson();
    expect(payload.status).toBe('ok');
    expect(payload.deployment.warnings).toEqual([WARNING]);
    expect(count(stderr(), HEADLINE)).toBe(1);
  });

  it('lists it for a detected agent', async () => {
    useApi();
    const cwd = await setupProject('skipped-reference-agent');

    client.nonInteractive = true;
    client.isAgent = true;
    client.agentName = 'test-agent';
    client.stdout.isTTY = false;
    client.stderr.isTTY = false;
    client.setArgv('deploy', cwd, '--prebuilt');
    expect(await deploy(client)).toBe(0);

    expect(stdoutJson().deployment.warnings).toEqual([WARNING]);
    expect(count(stderr(), HEADLINE)).toBe(1);
  });

  it('lists it with --no-wait', async () => {
    useApi({ readyState: 'BUILDING' });
    const cwd = await setupProject('skipped-reference-no-wait');

    client.setArgv('deploy', cwd, '--prebuilt', '--no-wait', '--json');
    expect(await deploy(client)).toBe(0);

    expect(stdoutJson().warnings).toEqual([WARNING]);
    expect(count(stderr(), HEADLINE)).toBe(1);
  });

  it('keeps the `filePathMap` warning in `warning`', async () => {
    useApi();
    const cwd = await setupProject('skipped-reference-both', {
      filePathMap: true,
    });

    client.setArgv('deploy', cwd, '--prebuilt', '--json');
    expect(await deploy(client)).toBe(0);

    const json = stdoutJson();
    expect(json.warning).toMatchObject({
      code: 'PREBUILT_FILEPATHMAP_IGNORED',
      message: expect.stringContaining('README.md'),
    });
    expect(json.warnings).toEqual([WARNING]);
  });

  it.each([
    [true, [WARNING]],
    [false, undefined],
  ] as const)('does not list the `warnings` field of the API (a file is skipped: %s)', async (excluded, warnings) => {
    // `warnings` is a field of the API. `cliWarnings` is the key of the CLI.
    const apiWarnings = [{ reason: 'node_version_not_found', wanted: '8.x' }];
    const fromApi = { warnings: apiWarnings, cliWarnings: apiWarnings };
    useApi(fromApi, fromApi);
    const cwd = await setupProject(`skipped-reference-api-${excluded}`, {
      excluded,
    });

    client.setArgv('deploy', cwd, '--prebuilt', '--json');
    expect(await deploy(client)).toBe(0);

    expect(stdoutJson().warnings).toEqual(warnings);
  });

  it.each([
    ['--json', (json: any) => json],
    ['--non-interactive', (json: any) => json.deployment],
  ] as const)('lists it when the build fails after the upload (%s)', async (flag, deployment) => {
    useApi(
      { readyState: 'BUILDING', target: null },
      {
        readyState: 'ERROR',
        errorCode: 'BUILD_FAILED',
        errorMessage: 'The build failed',
        target: null,
        aliasAssigned: false,
      }
    );
    const cwd = await setupProject(`skipped-reference-build-error${flag}`);

    client.setArgv('deploy', cwd, '--prebuilt', flag);
    client.nonInteractive = flag === '--non-interactive';
    expect(await deploy(client)).toBe(1);

    const json = deployment(stdoutJson());
    expect(json.error).toMatchObject({ name: 'BUILD_ERROR' });
    expect(json.warnings).toEqual([WARNING]);
    expect(count(stderr(), HEADLINE)).toBe(1);
  });

  const blocked = {
    readyState: 'BLOCKED',
    alwaysRefuseToBuild: true,
    readyStateReason:
      'The Deployment was blocked because the commit author does not have access to the team.',
    errorLink: 'https://vercel.com/docs/errors/team-access-required',
    seatBlock: {
      blockCode: 'TEAM_ACCESS_REQUIRED',
      userId: 'user_author',
      isVerified: true,
    },
    target: null,
    aliasAssigned: false,
    alias: [],
  };

  it.each([
    ['a blocked deployment', blocked, blocked, 'DEPLOYMENT_BLOCKED'],
    [
      'a canceled deployment',
      { readyState: 'CANCELED', target: null },
      { readyState: 'CANCELED', target: null, aliasAssigned: false },
      'DEPLOYMENT_CANCELED',
    ],
    [
      'failed checks',
      { readyState: 'BUILDING' },
      {
        readyState: 'READY',
        aliasAssigned: false,
        checks: { 'deployment-alias': { state: 'failed' } },
      },
      'CHECKS_FAILED',
    ],
  ] as const)('lists it in the JSON result of %s', async (name, created, later, errorName) => {
    useApi(created, later);
    client.scenario.get(
      `/v2/deployments/${deploymentId}/check-runs`,
      (_req, res) => {
        res.json({ runs: [] });
      }
    );
    const cwd = await setupProject(
      `skipped-reference-${name.replace(/ /g, '-')}`
    );

    client.setArgv('deploy', cwd, '--prebuilt', '--json');
    expect(await deploy(client)).toBe(1);

    const json = stdoutJson();
    expect(json.error).toMatchObject({ name: errorName });
    expect(json.warnings).toEqual([WARNING]);
    expect(count(stderr(), HEADLINE)).toBe(1);
  });

  it.each([
    [403, { code: 'forbidden', message: 'Not allowed' }, 'deploy_failed'],
    [400, { code: 'too_many_files', message: 'Too many' }, 'missing_archive'],
    [
      400,
      { code: 'not_domain_owner', message: 'Not owner' },
      'not_domain_owner',
    ],
    [
      400,
      { code: 'size_limit_exceeded', message: 'Too big', sizeLimit: 100 },
      'size_limit_exceeded',
    ],
  ] as const)('lists it in the non-interactive error for an API %i %o', async (status, error, reason) => {
    useApi({ status, error });
    const cwd = await setupProject(`skipped-reference-error-${error.code}`);

    client.setArgv('deploy', cwd, '--prebuilt', '--non-interactive');
    client.nonInteractive = true;
    expect(await deploy(client)).toBe(1);

    const payload = stdoutJson();
    expect(payload).toMatchObject({ status: 'error', reason });
    // An archive error's retry is the same deploy with the archive option.
    if (reason === 'missing_archive') {
      expect(payload.next[0].command).toContain(' --prebuilt ');
      expect(payload.next[0].command.endsWith(' --archive=tgz')).toBe(true);
    }
    expect(payload.warnings).toEqual([WARNING]);
    expect(payload.deployment).toBeUndefined();
    expect(count(stderr(), HEADLINE)).toBe(1);
  });

  it('prints it when the deployment fails after the warning', async () => {
    useApi();
    const createDeployment = failAfterWarning();
    try {
      const cwd = await setupProject('skipped-reference-failed');
      client.setArgv('deploy', cwd, '--prebuilt');
      expect(await deploy(client)).toBe(1);

      expect(stderr()).toContain(PRINTED);
      expect(stderr()).toContain('create request failed');
    } finally {
      createDeployment.mockRestore();
    }
  });

  it('lists it in a non-interactive error with no deployment', async () => {
    useApi();
    // The CLI can start the deployment again. It reports the warning one time.
    const createDeployment = failAfterWarning(2);
    try {
      const cwd = await setupProject('skipped-reference-failed-agent');
      client.setArgv('deploy', cwd, '--prebuilt', '--non-interactive');
      client.nonInteractive = true;
      expect(await deploy(client)).toBe(1);

      expect(stdoutJson()).toMatchObject({
        status: 'error',
        reason: 'deploy_failed',
        message: 'create request failed',
        warnings: [WARNING],
      });
      expect(count(stderr(), HEADLINE)).toBe(1);
    } finally {
      createDeployment.mockRestore();
    }
  });

  it('lists it in the JSON of a dry run', async () => {
    useApi();
    const cwd = await setupProject('skipped-reference-dry-json');

    client.setArgv('deploy', cwd, '--prebuilt', '--dry', '--format=json');
    expect(await deploy(client)).toBe(0);

    const json = stdoutJson();
    expect(json.warnings).toEqual([WARNING]);
    expect(json.warning).toBeUndefined();
    expect(json.files.map((file: { path: string }) => file.path)).toEqual([
      '.vercel/output/config.json',
      'redirects/a.csv',
    ]);
    expect(count(stderr(), HEADLINE)).toBe(1);
  });

  it('prints it for a dry run on a terminal', async () => {
    useApi();
    const cwd = await setupProject('skipped-reference-dry-human');

    client.stdout.isTTY = true;
    client.setArgv('deploy', cwd, '--prebuilt', '--dry');
    expect(await deploy(client)).toBe(0);

    expect(stderr()).toContain(PRINTED);
    expect(count(stderr(), HEADLINE)).toBe(1);
    expect(stderr()).toContain('Deployment Dry Run');
  });

  it('prints it for `deploy continue`', async () => {
    useApi();
    const continueDeployment = vi
      .spyOn(vercelClient, 'continueDeployment')
      .mockImplementation(async function* () {
        yield {
          type: 'warning',
          code: 'PREBUILT_REFERENCE_SKIPPED',
          payload: MESSAGE,
        };
        yield {
          type: 'created',
          payload: {
            id: 'dpl_continue',
            url: 'continue.vercel.app',
            readyState: 'READY',
            aliasAssigned: true,
            alias: [],
          },
        };
      });
    try {
      const cwd = await setupProject('skipped-reference-continue');
      client.cwd = cwd;
      client.setArgv('deploy', 'continue', '--deployment', 'dpl_continue');
      expect(await deploy(client)).toBe(0);

      expect(stderr()).toContain(PRINTED);
      expect(count(stderr(), HEADLINE)).toBe(1);
    } finally {
      continueDeployment.mockRestore();
    }
  });
});
