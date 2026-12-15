import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import fs from 'fs-extra';
import { client } from './mocks/client';
import { setupTmpDir } from './helpers/setup-unit-fixture';
import { getCliPath } from './helpers/get-cli-path';
import { useUser } from './mocks/user';
import { useTeams } from './mocks/team';
import { defaultProject, useProject, useUnknownProject } from './mocks/project';

const staticSettings = {
  framework: null,
  rootDirectory: null,
  buildCommand: '',
  installCommand: '',
  outputDirectory: null,
};

// A project a file deploy created serves a deployment marked as one.
const fileDeployment = {
  ...defaultProject.targets!.production!,
  meta: { singleFile: '1' },
};
const fileProjectDeployments = {
  latestDeployments: [fileDeployment],
  targets: { production: fileDeployment },
};

function captureDeployments() {
  const bodies: any[] = [];
  client.scenario.post('/v13/deployments', (req, res) => {
    bodies.push(req.body);
    res.json({
      id: 'dpl_single_file',
      url: 'single-file.vercel.app',
      readyState: 'READY',
      aliasAssigned: true,
      alias: [],
    });
  });
  return bodies;
}

/** Runs the built CLI against the mock API with an isolated global config. */
async function runCli(cwd: string, args: string[]) {
  const cliPath = getCliPath();
  const child = spawn(
    process.env.VERCEL_CLI_TEST_BINARY ? cliPath : process.execPath,
    [
      ...(process.env.VERCEL_CLI_TEST_BINARY ? [] : [cliPath]),
      ...args,
      '--api',
      client.apiUrl,
      '--token',
      'testtoken',
      '--global-config',
      join(cwd, 'cli-config'),
      '--no-wait',
      '--json',
    ],
    {
      cwd,
      env: {
        PATH: process.env.PATH,
        NO_UPDATE_NOTIFIER: '1',
        VERCEL_TELEMETRY_DISABLED: '1',
        NO_COLOR: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', data => {
    stdout += data;
  });
  child.stderr.on('data', data => {
    stderr += data;
  });
  const timeout = setTimeout(() => child.kill('SIGKILL'), 20_000);
  try {
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    return { exitCode, stdout, stderr };
  } finally {
    clearTimeout(timeout);
    child.kill();
  }
}

// Exercise startup and command routing against the local mock API. No Vercel
// credentials or real deployments are required.
describe('single-file CLI routing', () => {
  it.each([
    'absolute',
    'relative',
    'deploy',
    'cwd',
    'flags before path',
    'deploy flags before path',
    'option value before path',
  ] as const)('deploys an HTML file using %s syntax', async syntax => {
    const cwd = setupTmpDir();
    const source = join(cwd, 'source');
    await fs.ensureDir(source);
    const filename = 'Report Copy.html';
    const path = join(source, filename);
    await fs.writeFile(path, 'single file');
    await fs.writeFile(join(source, 'neighbor.txt'), 'do not upload');
    // The file deploys to the project named after it, not the folder's link.
    const folderLink = {
      projectId: 'linked-app',
      orgId: 'team_dummy',
      projectName: 'linked-app',
    };
    await fs.outputJson(join(source, '.vercel/project.json'), folderLink);
    useUser({ version: 'northstar', defaultTeamId: 'team_dummy' });
    useTeams('team_dummy');
    // A project a file deploy created, which the file name may reuse.
    useProject({
      ...defaultProject,
      ...staticSettings,
      ...fileProjectDeployments,
      id: 'report-copy',
      name: 'report-copy',
      accountId: 'team_dummy',
    });
    const bodies = captureDeployments();
    const args = {
      absolute: [path],
      relative: [join('source', filename)],
      deploy: ['deploy', path],
      cwd: ['--cwd', source, filename],
      'flags before path': ['--prod', path],
      'deploy flags before path': ['deploy', '--no-wait', path],
      'option value before path': ['deploy', '--env', 'NAME=VALUE', path],
    }[syntax];
    const { exitCode, stdout, stderr } = await runCli(cwd, args);
    expect(exitCode, stderr).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({
      id: 'dpl_single_file',
      readyState: 'READY',
    });
    expect(bodies).toHaveLength(1);
    expect(bodies[0].project).toBe('report-copy');
    // The file is uploaded as prebuilt static output, also as `index.html`.
    expect(
      bodies[0].files.map((file: { file: string }) => file.file).sort()
    ).toEqual([
      '.vercel/output/config.json',
      `.vercel/output/static/${filename}`,
      '.vercel/output/static/index.html',
    ]);
    expect(bodies[0].projectSettings).toMatchObject(staticSettings);
    expect(await fs.readJson(join(source, '.vercel/project.json'))).toEqual(
      folderLink
    );
  });

  it('creates a missing --project and deploys the file in one command', async () => {
    const cwd = setupTmpDir();
    await fs.writeFile(join(cwd, 'report.md'), '# Report\n');
    useUser({ version: 'northstar', defaultTeamId: 'team_dummy' });
    useTeams('team_dummy');
    const creates: any[] = [];
    client.scenario.post('/v1/projects', (req, _res, next) => {
      creates.push(req.body);
      next?.();
    });
    useUnknownProject();
    const bodies = captureDeployments();
    const { exitCode, stderr } = await runCli(cwd, [
      'report.md',
      '--project',
      'throwaway-project-123',
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).not.toContain('was not found');
    expect(creates).toEqual([
      expect.objectContaining({
        ...staticSettings,
        name: 'throwaway-project-123',
      }),
    ]);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].project).toBe('throwaway-project-123');
    expect(
      bodies[0].files.map((file: { file: string }) => file.file).sort()
    ).toEqual([
      '.vercel/output/config.json',
      '.vercel/output/static/report.md',
    ]);
    expect(await fs.pathExists(join(cwd, '.vercel'))).toBe(false);
  });

  it('creates a missing --project in the --scope team', async () => {
    const cwd = setupTmpDir();
    await fs.writeFile(join(cwd, 'report.md'), '# Report\n');
    useUser();
    useTeams('team_dummy');
    const createdIn: unknown[] = [];
    client.scenario.post('/v1/projects', (req, _res, next) => {
      createdIn.push(req.query.teamId);
      next?.();
    });
    useUnknownProject();
    const bodies = captureDeployments();
    const { exitCode, stderr } = await runCli(cwd, [
      'report.md',
      '--project',
      'scoped-report',
      '--scope',
      'team_dummy',
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(createdIn).toEqual(['team_dummy']);
    expect(bodies[0].project).toBe('scoped-report');
  });

  it('finds an existing project in the default team after --token clears the saved team', async () => {
    const cwd = setupTmpDir();
    await fs.writeFile(join(cwd, 'report.md'), '# Report\n');
    useUser({ version: 'northstar', defaultTeamId: 'team_dummy' });
    useTeams('team_dummy');
    client.scenario.get('/v9/projects/report', (req, res) => {
      if (req.query.teamId !== 'team_dummy') return res.status(404).send();
      res.json({
        ...defaultProject,
        ...staticSettings,
        ...fileProjectDeployments,
        id: 'report',
        name: 'report',
        accountId: 'team_dummy',
      });
    });
    const creates: unknown[] = [];
    client.scenario.post('/v1/projects', (req, res) => {
      creates.push(req.body);
      res.status(500).json({ error: { message: 'must not create' } });
    });
    const bodies = captureDeployments();
    const { exitCode, stderr } = await runCli(cwd, ['report.md']);
    expect(exitCode, stderr).toBe(0);
    expect(creates).toHaveLength(0);
    expect(bodies[0].project).toBe('report');
  });

  it('refuses to replace an app named like the file without a terminal', async () => {
    const cwd = setupTmpDir();
    await fs.writeFile(join(cwd, 'index.html'), '<h1>hello</h1>\n');
    useUser({ version: 'northstar', defaultTeamId: 'team_dummy' });
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'index',
      name: 'index',
      accountId: 'team_dummy',
      framework: 'nextjs',
    });
    const bodies = captureDeployments();
    const { exitCode, stdout } = await runCli(cwd, [
      'index.html',
      '--prod',
      '--yes',
    ]);
    expect(exitCode).toBe(2);
    const payload = JSON.parse(stdout);
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'missing_project',
      userActionRequired: true,
    });
    // An agent following the first suggestion picks a new project, never the app.
    expect(payload.next[0].command).toMatch(/--project <name>$/);
    expect(payload.next[1].when).toMatch(/^Only after a human approves: /);
    expect(bodies).toHaveLength(0);
  });
});
