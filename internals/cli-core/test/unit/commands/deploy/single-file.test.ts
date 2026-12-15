import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'crypto';
import fs from 'fs-extra';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Deployment, Project } from '@vercel-internals/types';
import deploy from '../../../../src/commands/deploy';
import {
  getSingleFileNameError,
  getSingleFileProjectName,
} from '../../../../src/util/deploy/single-file';
import { quoteArg } from '../../../../src/util/flags/quote-arg';
import { client } from '../../../mocks/client';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import {
  defaultProject,
  useProject,
  useUnknownProject,
} from '../../../mocks/project';
import { useUser } from '../../../mocks/user';
import { createTeam, useTeams } from '../../../mocks/team';
import { TEAM_NOT_CHOSEN } from '../../../../src/util/client';

const staticSettings = {
  framework: null,
  buildCommand: '',
  installCommand: '',
  outputDirectory: null,
  rootDirectory: null,
};

// What a folder deploy serves, and what a file deploy serves: the same
// deployment marked as a file deploy.
const folderDeployment: Deployment = defaultProject.targets!.production!;
const fileDeployment: Deployment = {
  ...folderDeployment,
  meta: { singleFile: '1' },
};
const fileProjectDeployments = {
  latestDeployments: [fileDeployment],
  targets: { production: fileDeployment },
};

const staticProject = {
  ...defaultProject,
  ...staticSettings,
  ...fileProjectDeployments,
  id: 'static',
  name: 'static',
  accountId: 'team_dummy',
};

/**
 * Writes `name` to a fresh directory and, unless `settings` is `null`, mocks
 * the existing project the file deploys to by default (named after the file),
 * with the settings and the file deployment a file deploy creates unless
 * `settings` overrides them.
 */
async function setupFile(
  name = 'claude-kill.txt',
  settings: Partial<Project> | null = {}
) {
  const cwd = setupTmpDir();
  const content = 'single static file\n';
  const path = join(cwd, name);
  await fs.writeFile(path, content);
  await fs.writeFile(join(cwd, 'unrelated.txt'), 'must not be uploaded');
  const projectName = getSingleFileProjectName(path)!;
  const project = {
    ...defaultProject,
    ...staticSettings,
    ...fileProjectDeployments,
    name: projectName,
    id: projectName,
    accountId: 'team_dummy',
    ...settings,
  };
  useUser();
  useTeams('team_dummy');
  client.config.currentTeam = 'team_dummy';
  if (settings) useProject(project);
  client.cwd = cwd;
  return { cwd, path, content, project };
}

function captureDeployment(deployment: Partial<Deployment> = {}) {
  const requests: any[] = [];
  client.scenario.post('/v13/deployments', (req, res) => {
    requests.push(req.body);
    res.json({
      id: 'dpl_single_file',
      readyState: 'READY',
      aliasAssigned: true,
      url: 'single-file.vercel.app',
      alias: [],
      ...deployment,
    });
  });
  return requests;
}

/**
 * The paths a file deploy uploads: a Build Output directory of its own, with
 * the file (and each other name it is served under) in `static/`.
 */
function staged(...names: string[]) {
  return [
    '.vercel/output/config.json',
    ...names.map(name => `.vercel/output/static/${name}`).sort(),
  ];
}

function uploadedPaths(request: { files: { file: string }[] }) {
  return request.files.map(file => file.file).sort();
}

/** Whether the OS temporary directory, where a file is staged, ignores case. */
async function tmpdirIgnoresCase() {
  const dir = await fs.mkdtemp(join(tmpdir(), 'case-'));
  try {
    await fs.writeFile(join(dir, 'A'), '');
    return await fs.pathExists(join(dir, 'a'));
  } finally {
    await fs.remove(dir);
  }
}

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function captureProjectCreation() {
  const creates: any[] = [];
  client.scenario.post('/v1/projects', (req, _res, next) => {
    creates.push(req.body);
    next?.();
  });
  return creates;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  (client as { nonInteractive: boolean }).nonInteractive = false;
});

describe('single-file deployments', () => {
  it.each([
    'html',
    'htm',
    'md',
    'txt',
    'png',
  ])('deploys only the selected .%s file as prebuilt static output', async ext => {
    const { path, content } = await setupFile(`example.${ext}`);
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--no-wait', '--json');

    expect(await deploy(client)).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0].project).toBe('example');
    expect(requests[0].projectSettings).toMatchObject(staticSettings);
    const stagedCopy = (name: string) => ({
      file: `.vercel/output/static/${name}`,
      sha: createHash('sha1').update(content).digest('hex'),
      size: Buffer.byteLength(content),
      mode: expect.any(Number),
    });
    const byName = (a: { file: string }, b: { file: string }) =>
      a.file.localeCompare(b.file);
    expect([...requests[0].files].sort(byName)).toEqual([
      {
        file: '.vercel/output/config.json',
        sha: expect.any(String),
        size: expect.any(Number),
        mode: expect.any(Number),
      },
      stagedCopy(`example.${ext}`),
      // An HTML page is also served at `/`.
      ...(ext === 'html' || ext === 'htm' ? [stagedCopy('index.html')] : []),
    ]);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      id: 'dpl_single_file',
    });
    expect(client.stderr.getFullOutput()).not.toContain(
      'Support for single file deployments has been removed'
    );
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'flag:no-wait', value: 'TRUE' },
      { key: 'flag:json', value: 'TRUE' },
      { key: 'argument:project-path', value: '[REDACTED]' },
      { key: 'target_environment', value: 'preview' },
      { key: 'output:deployment-id', value: 'dpl_single_file' },
    ]);
  });

  it('also uploads INDEX.HTML as index.html, since paths are case-sensitive', async () => {
    const { path } = await setupFile('INDEX.HTML');
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--no-wait', '--json');

    expect(await deploy(client)).toBe(0);
    // A disk that ignores case can't hold both names, so the staged copy is
    // renamed. The deployment then serves `/` and `/index.html` only.
    expect(uploadedPaths(requests[0])).toEqual(
      (await tmpdirIgnoresCase())
        ? staged('index.html')
        : staged('INDEX.HTML', 'index.html')
    );
  });

  it.each([
    'index.html',
    'index.htm',
  ])('uploads %s once, since it is already served at /', async name => {
    const { path } = await setupFile(name);
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--no-wait', '--json');

    expect(await deploy(client)).toBe(0);
    expect(uploadedPaths(requests[0])).toEqual(staged(name));
  });

  // At the root of a source upload, the build reads each of these names as
  // Routing Middleware, a package build, or a Vercel config.
  it.each([
    'middleware.ts',
    'middleware.js',
    'package.json',
    'vercel.json',
    'vercel.ts',
    'vercel.toml',
    'now.json',
  ])('uploads %s as a static asset, never as source', async name => {
    const { path, content } = await setupFile(name);
    const creations: unknown[] = [];
    client.scenario.post('/v13/deployments', (req, res) => {
      creations.push({
        prebuilt: req.query.prebuilt,
        files: req.body.files.map(
          ({ file, sha }: { file: string; sha?: string }) =>
            file.startsWith('.vercel/output/static/') ? { file, sha } : file
        ),
        builds: req.body.builds,
        projectSettings: req.body.projectSettings,
      });
      res.json({
        id: 'dpl_single_file',
        readyState: 'READY',
        aliasAssigned: true,
        url: 'single-file.vercel.app',
        alias: [],
      });
    });
    client.setArgv('deploy', path, '--no-wait', '--json');

    expect(await deploy(client)).toBe(0);
    expect(creations).toEqual([
      {
        prebuilt: '1',
        files: expect.arrayContaining([
          '.vercel/output/config.json',
          {
            file: `.vercel/output/static/${name}`,
            sha: createHash('sha1').update(content).digest('hex'),
          },
        ]),
        builds: undefined,
        projectSettings: expect.objectContaining(staticSettings),
      },
    ]);
    expect((creations[0] as { files: unknown[] }).files).toHaveLength(2);
  });

  // The upload client changes `\\` to `/` on macOS and Windows. The name
  // would then be a path that leaves the static directory.
  it.each([
    'x\\..\\..\\..\\source.tgz',
    '..\\config.json',
    'api\\hello.js',
    'a\\b.html',
  ])('refuses the file name %s', name => {
    expect(getSingleFileNameError(name)).toMatch(/backslash/);
  });

  it.each([
    'middleware.ts',
    'index.html',
    'Report Copy.html',
    '.well-known',
    'a..b.txt',
    'vc-config.json',
  ])('accepts the file name %s', name => {
    expect(getSingleFileNameError(name)).toBeUndefined();
  });

  // In prebuilt output the upload client parses each `.vc-config.json` and
  // follows its `filePathMap`, so the file would not be only an asset.
  it('rejects a file named .vc-config.json before any request', async () => {
    const { cwd, path } = await setupFile('.vc-config.json');
    await fs.writeFile(
      path,
      JSON.stringify({ filePathMap: { secret: 'unrelated.txt' } })
    );
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--project', 'static', '--yes', '--json');
    expect(await deploy(client)).toBe(1);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'invalid_file_deployment_option',
      message: expect.stringContaining('.vc-config.json'),
    });
    expect(requests).toHaveLength(0);
    expect(await fs.pathExists(join(cwd, '.vercel'))).toBe(false);
  });

  // Windows can't create this file: `\\` separates its path segments.
  it.skipIf(process.platform === 'win32')(
    'rejects a file with a backslash in its name before any request',
    async () => {
      const { path } = await setupFile('x\\..\\..\\..\\source.tgz');
      const requests = captureDeployment();
      const creates = captureProjectCreation();
      client.setArgv('deploy', path, '--project', 'static', '--yes', '--json');
      expect(await deploy(client)).toBe(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'invalid_file_deployment_option',
        message: expect.stringContaining('backslash'),
      });
      expect(requests).toHaveLength(0);
      expect(creates).toHaveLength(0);
    }
  );

  it('uploads a Build Output config with no routes, overrides, or functions', async () => {
    const { path } = await setupFile('middleware.ts');
    const uploads: string[] = [];
    client.scenario.post('/v13/deployments', (req, res) => {
      if (uploads.length > 0) {
        res.json({
          id: 'dpl_single_file',
          readyState: 'READY',
          url: 'single-file.vercel.app',
        });
        return;
      }
      const config = req.body.files.find(
        (file: { file: string }) => file.file === '.vercel/output/config.json'
      );
      res
        .status(400)
        .json({ error: { code: 'missing_files', missing: [config.sha] } });
    });
    client.scenario.post('/v2/files', (req, res) => {
      const chunks: string[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')));
      req.on('end', () => {
        uploads.push(chunks.join(''));
        res.end();
      });
    });
    client.setArgv('deploy', path, '--no-wait');
    expect(await deploy(client)).toBe(0);
    expect(uploads.map(upload => JSON.parse(upload))).toEqual([{ version: 3 }]);
  });

  it('uploads missing text content and retries deployment creation', async () => {
    const { path, content } = await setupFile();
    const sha = createHash('sha1').update(content).digest('hex');
    let uploaded: string | undefined;
    let attempts = 0;
    client.scenario.post('/v13/deployments', (req, res) => {
      attempts++;
      expect(uploadedPaths(req.body)).toEqual(staged('claude-kill.txt'));
      if (!uploaded) {
        res
          .status(400)
          .json({ error: { code: 'missing_files', missing: [sha] } });
      } else {
        res.json({
          id: 'dpl_single_file',
          readyState: 'READY',
          url: 'single-file.vercel.app',
        });
      }
    });
    client.scenario.post('/v2/files', (req, res) => {
      const chunks: string[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')));
      req.on('end', () => {
        uploaded = chunks.join('');
        res.end();
      });
    });
    client.setArgv('deploy', path, '--no-wait');
    expect(await deploy(client)).toBe(0);
    expect(uploaded).toBe(content);
    expect(attempts).toBe(2);
  });

  it('overrides inherited app settings without reading parent config or changing the project', async () => {
    const { cwd, path, project } = await setupFile('note.txt', {
      framework: 'nextjs',
      rootDirectory: 'apps/web',
      buildCommand: 'next build',
      installCommand: 'pnpm install',
      outputDirectory: '.next',
    });
    await fs.writeFile(join(cwd, 'vercel.json'), 'not valid JSON');
    await fs.writeFile(
      join(cwd, 'vercel.ts'),
      'throw new Error("must not run")'
    );
    await fs.writeFile(join(cwd, 'package.json'), 'not valid JSON');
    client.localConfig = {
      builds: [{ src: '*.txt', use: '@vercel/node' }],
      env: { PARENT_CONFIG: 'must not inherit' },
    };
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--project', 'note', '--no-wait');
    expect(await deploy(client)).toBe(0);
    expect(requests[0].projectSettings).toMatchObject(staticSettings);
    expect(requests[0].outputDirectory).toBeNull();
    expect(requests[0].builds).toBeUndefined();
    expect(requests[0].env).toEqual({});
    expect(requests[0].gitMetadata).toBeUndefined();
    expect(project.framework).toBe('nextjs');
    expect(project.rootDirectory).toBe('apps/web');
  });

  it.each([
    ['claude-kill.txt', 'claude-kill', true],
    ['Report Copy.txt', 'report-copy', false],
  ] as const)('creates a static project for %s without prompting or linking (non-interactive: %s)', async (filename, name, nonInteractive) => {
    const cwd = setupTmpDir();
    const path = join(cwd, filename);
    await fs.writeFile(path, 'hello');
    await fs.writeFile(join(cwd, 'package.json'), 'not valid JSON');
    await fs.writeFile(join(cwd, 'vercel.json'), 'not valid JSON');
    useUser({ version: 'northstar' });
    useTeams('team_dummy');
    client.config.currentTeam = 'team_dummy';
    const creates = captureProjectCreation();
    useUnknownProject();
    const requests = captureDeployment();
    client.cwd = cwd;
    client.stdin.isTTY = !nonInteractive;
    (client as { nonInteractive: boolean }).nonInteractive = nonInteractive;
    client.setArgv('deploy', path, '--no-wait');
    expect(await deploy(client)).toBe(0);
    expect(creates).toEqual([
      expect.objectContaining({ ...staticSettings, name }),
    ]);
    expect(requests[0].name).toBe(name);
    expect(requests[0].project).toBe(name);
    expect(requests[0].projectSettings).toMatchObject(staticSettings);
    expect(await fs.pathExists(join(cwd, '.vercel'))).toBe(false);
    expect(client.stderr.getFullOutput()).toContain(`/${name}`);
    expect(client.stderr.getFullOutput()).not.toMatch(
      /root directory|Customize settings|Git repository|Which team/
    );
  });

  it('creates the project named by --project when it does not exist', async () => {
    const { cwd, path } = await setupFile('report.md', null);
    const creates = captureProjectCreation();
    useUnknownProject();
    const requests = captureDeployment();
    client.setArgv(
      'deploy',
      path,
      '--project',
      'throwaway-project-123',
      '--no-wait'
    );
    expect(await deploy(client)).toBe(0);
    expect(creates).toEqual([
      expect.objectContaining({
        ...staticSettings,
        name: 'throwaway-project-123',
      }),
    ]);
    expect(requests[0].project).toBe('throwaway-project-123');
    expect(uploadedPaths(requests[0])).toEqual(staged('report.md'));
    expect(await fs.pathExists(join(cwd, '.vercel'))).toBe(false);
    expect(client.stderr.getFullOutput()).not.toContain('was not found');
  });

  it('creates nothing when a first deploy to Preview would create the project', async () => {
    const { path } = await setupFile('report.md', null);
    const creates = captureProjectCreation();
    useUnknownProject();
    const requests = captureDeployment();
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv('deploy', path, '--environment', 'preview');
    expect(await deploy(client)).toBe(1);
    expect(creates).toHaveLength(0);
    expect(requests).toHaveLength(0);
    const payload = JSON.parse(client.stdout.getFullOutput().trim());
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'first_deployment_production',
      userActionRequired: true,
    });
    expect(payload.message).toContain('This deploy would create a new project');
  });

  it('reuses the project named by --project when it exists', async () => {
    const { cwd, path } = await setupFile('note.txt');
    useProject(staticProject);
    const creates = captureProjectCreation();
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--project', 'static', '--no-wait');
    expect(await deploy(client)).toBe(0);
    expect(creates).toHaveLength(0);
    expect(requests[0].project).toBe('static');
    expect(uploadedPaths(requests[0])).toEqual(staged('note.txt'));
    expect(await fs.pathExists(join(cwd, '.vercel'))).toBe(false);
  });

  it('suggests promoting the same file, not deploying the folder', async () => {
    const { path } = await setupFile('note.txt');
    useProject(staticProject);
    captureDeployment();
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv('deploy', path, '--project', 'static');
    expect(await deploy(client)).toBe(0);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(
      payload.next.find(
        (step: { when: string }) => step.when === 'Promote to production'
      ).command
    ).toMatch(
      new RegExp(
        `^vercel deploy ${escapeRegExp(quoteArg(path))} --prod --project static --scope \\S+$`
      )
    );
  });

  it('does not suggest promoting a file already deployed to Production', async () => {
    const { path } = await setupFile('note.txt');
    useProject(staticProject);
    const requests = captureDeployment({ target: 'production' });
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv('deploy', path, '--project', 'static', '--prod');
    expect(await deploy(client)).toBe(0);
    expect(requests[0].target).toBe('production');
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.status).toBe('ok');
    expect(payload.next.map((step: { when: string }) => step.when)).toEqual([
      'Verify deployment, including when Deployment Protection is enabled',
      'Inspect deployment',
    ]);
    expect(JSON.stringify(payload.next)).not.toContain('--prod');
  });

  it('suggests the undo step, with no approval, when a file deploy comes back as Production', async () => {
    const { path } = await setupFile('note.txt');
    useProject(staticProject);
    captureDeployment({ target: 'production' });
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv('deploy', path, '--project', 'static');
    expect(await deploy(client)).toBe(0);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.hint).toContain('assigned to production');
    expect(payload.next.at(-1)).toEqual({
      command: 'vercel remove dpl_single_file',
      when: "Delete this deployment and its production alias. The command stops and asks for a person's approval first.",
    });
    expect(JSON.stringify(payload.next)).not.toContain('Promote to production');
  });

  describe('follow-up commands after --name picks the project', () => {
    // The file's name would pick `report`, another static project.
    async function setupNamedDeploy() {
      const { path } = await setupFile('report.md');
      useProject({ ...staticProject, id: 'prj_foo', name: 'foo' });
      (client as { nonInteractive: boolean }).nonInteractive = true;
      return path;
    }

    it('promotes the project --name chose, not the one named after the file', async () => {
      const path = await setupNamedDeploy();
      const requests = captureDeployment();
      client.setArgv('deploy', path, '--name', 'foo');
      expect(await deploy(client)).toBe(0);
      expect(requests[0].project).toBe('prj_foo');
      const promote = JSON.parse(client.stdout.getFullOutput()).next.find(
        (step: { when: string }) => step.when === 'Promote to production'
      ).command;
      expect(promote).toContain(
        `deploy ${quoteArg(path)} --prod --project prj_foo --scope `
      );
      expect(promote).not.toContain('--name');
    });

    it('retries a failed deploy in the project --name chose', async () => {
      const path = await setupNamedDeploy();
      client.scenario.post('/v13/deployments', (_req, res) => {
        res.status(400).json({
          error: { code: 'bad_request', message: 'Test deployment failure' },
        });
      });
      client.setArgv('deploy', path, '--name', 'foo', '--no-wait');
      expect(await deploy(client)).toBe(1);
      const retry = JSON.parse(client.stdout.getFullOutput()).next[0].command;
      expect(retry).toContain(`deploy ${quoteArg(path)} --project prj_foo`);
      expect(retry).not.toContain('--name');
    });
  });

  it('reuses the existing project named after the file', async () => {
    const { path } = await setupFile('note.txt');
    const creates = captureProjectCreation();
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--no-wait');
    expect(await deploy(client)).toBe(0);
    expect(creates).toHaveLength(0);
    expect(requests[0].project).toBe('note');
    expect(requests[0].meta).toMatchObject({ singleFile: '1' });
  });

  it('reuses a project named after the file that has no deployment yet', async () => {
    const { path } = await setupFile('note.txt', {
      latestDeployments: [],
      targets: {},
    });
    const creates = captureProjectCreation();
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--no-wait');
    expect(await deploy(client)).toBe(0);
    expect(creates).toHaveLength(0);
    expect(requests[0].project).toBe('note');
  });

  it('reuses a file project an older CLI created with output directory .', async () => {
    const { path } = await setupFile('note.txt', {
      outputDirectory: '.',
      latestDeployments: [folderDeployment],
      targets: { production: folderDeployment },
    });
    const creates = captureProjectCreation();
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--no-wait');
    expect(await deploy(client)).toBe(0);
    expect(creates).toHaveLength(0);
    expect(requests[0].project).toBe('note');
    expect(requests[0].projectSettings.outputDirectory).toBeNull();
  });

  it("ignores the folder's link and leaves it unchanged", async () => {
    const { cwd, path } = await setupFile('note.txt');
    const link = {
      projectId: 'linked-app',
      orgId: 'team_dummy',
      projectName: 'linked-app',
    };
    await fs.outputJson(join(cwd, '.vercel/project.json'), link);
    useProject({ ...defaultProject, id: 'linked-app', name: 'linked-app' });
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--no-wait');
    expect(await deploy(client)).toBe(0);
    expect(requests[0].project).toBe('note');
    expect(await fs.readJson(join(cwd, '.vercel/project.json'))).toEqual(link);
  });

  it('deploys to the project from VERCEL_ORG_ID and VERCEL_PROJECT_ID', async () => {
    const { path } = await setupFile('note.txt');
    useProject(staticProject);
    vi.stubEnv('VERCEL_ORG_ID', 'team_dummy');
    vi.stubEnv('VERCEL_PROJECT_ID', 'static');
    const creates = captureProjectCreation();
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--no-wait');
    expect(await deploy(client)).toBe(0);
    expect(creates).toHaveLength(0);
    expect(requests[0].project).toBe('static');
  });

  it('deploys by file name in the VERCEL_ORG_ID team when VERCEL_PROJECT_ID is unset', async () => {
    const { path } = await setupFile('note.txt', null);
    useTeams('team_env');
    vi.stubEnv('VERCEL_ORG_ID', 'team_env');
    client.config.currentTeam = 'team_saved';
    const lookups: unknown[] = [];
    client.scenario.get('/v9/projects/note', (req, res) => {
      lookups.push(req.query.teamId);
      res.status(404).send();
    });
    const creates = captureProjectCreation();
    useUnknownProject();
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--no-wait');
    expect(await deploy(client)).toBe(0);
    expect(lookups[0]).toBe('team_env');
    expect(creates).toEqual([expect.objectContaining({ name: 'note' })]);
    expect(requests[0].name).toBe('note');
    expect(client.stderr.getFullOutput()).not.toContain('VERCEL_PROJECT_ID');
  });

  it('keeps VERCEL_PROJECT_ID ahead of the deprecated --name', async () => {
    const { path } = await setupFile('note.txt');
    useProject(staticProject);
    vi.stubEnv('VERCEL_ORG_ID', 'team_dummy');
    vi.stubEnv('VERCEL_PROJECT_ID', 'static');
    const creates = captureProjectCreation();
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--name', 'site', '--no-wait');
    expect(await deploy(client)).toBe(0);
    expect(creates).toHaveLength(0);
    expect(requests[0].project).toBe('static');
  });

  it.each([
    {
      source: 'VERCEL_ORG_ID',
      args: [] as string[],
      projectId: 'prj_env' as string | undefined,
      currentTeam: 'team_saved',
      expected: 'team_env',
    },
    {
      source: 'VERCEL_ORG_ID (without VERCEL_PROJECT_ID)',
      args: [] as string[],
      projectId: undefined,
      currentTeam: 'team_saved',
      expected: 'team_env',
    },
    {
      source: '--scope',
      // CLI startup resolves `--scope` into the current team.
      args: ['--scope', 'team_dummy'],
      projectId: 'prj_env',
      currentTeam: 'team_dummy',
      expected: 'team_dummy',
    },
  ])('looks up and creates --project in the $source team', async ({
    args,
    projectId,
    currentTeam,
    expected,
  }) => {
    const { path } = await setupFile('note.txt', null);
    useTeams('team_env');
    vi.stubEnv('VERCEL_ORG_ID', 'team_env');
    if (projectId) vi.stubEnv('VERCEL_PROJECT_ID', projectId);
    client.config.currentTeam = currentTeam;
    const lookups: unknown[] = [];
    client.scenario.get('/v9/projects/new-site', (req, res) => {
      lookups.push(req.query.teamId);
      res.status(404).send();
    });
    const creates: unknown[] = [];
    client.scenario.post('/v1/projects', (req, res) => {
      creates.push(req.query.teamId);
      res.json({
        ...defaultProject,
        ...req.body,
        id: req.body.name,
        accountId: expected,
      });
    });
    const requests = captureDeployment();
    client.setArgv(
      'deploy',
      path,
      '--project',
      'new-site',
      ...args,
      '--no-wait'
    );
    expect(await deploy(client)).toBe(0);
    expect(lookups[0]).toBe(expected);
    expect(creates).toEqual([expected]);
    expect(requests[0].project).toBe('new-site');
  });

  it.each([
    { source: '--project', args: ['--project', 'scoped-project'] },
    { source: 'the environment', args: [] as string[] },
  ])('deploys with a project token that cannot read its team ($source)', async ({
    args,
  }) => {
    const cwd = setupTmpDir();
    const path = join(cwd, 'note.txt');
    await fs.writeFile(path, 'hello');
    client.cwd = cwd;
    client.authConfig.token = 'vcp_test_token';
    vi.stubEnv('VERCEL_ORG_ID', 'team_scoped');
    vi.stubEnv('VERCEL_PROJECT_ID', 'prj_scoped');
    client.scenario.get('*', (req, res, next) => {
      if (req.path === '/v2/user' || req.path.includes('/teams')) {
        return res.status(403).json({
          error: {
            code: 'team_unauthorized',
            message: 'Owner access denied',
          },
        });
      }
      next?.();
    });
    useProject({
      ...defaultProject,
      id: 'prj_scoped',
      name: 'scoped-project',
      accountId: 'team_scoped',
      framework: 'nextjs',
    });
    const creates = captureProjectCreation();
    const requests = captureDeployment();
    client.setArgv('deploy', path, ...args, '--no-wait');
    expect(await deploy(client)).toBe(0);
    expect(creates).toHaveLength(0);
    expect(requests[0].project).toBe('prj_scoped');
  });

  it.each([
    { source: 'the file name', args: [] as string[] },
    { source: '--project', args: ['--project', 'note'] },
  ])('finds $source in the default team when no team is saved', async ({
    args,
  }) => {
    const cwd = setupTmpDir();
    const path = join(cwd, 'note.txt');
    await fs.writeFile(path, 'hello');
    client.cwd = cwd;
    // A token clears the saved team at startup, so none is set here.
    useUser({ version: 'northstar', defaultTeamId: 'team_dummy' });
    useTeams('team_dummy');
    client.scenario.get('/v9/projects/note', (req, res) => {
      if (req.query.teamId !== 'team_dummy') return res.status(404).send();
      res.json({ ...staticProject, id: 'note', name: 'note' });
    });
    const creates = captureProjectCreation();
    const requests = captureDeployment();
    client.setArgv('deploy', path, ...args, '--no-wait');
    expect(await deploy(client)).toBe(0);
    expect(creates).toHaveLength(0);
    expect(requests[0].project).toBe('note');
  });

  describe('agent runs that cannot prompt', () => {
    // What startup does for an agent with no terminal and no `--scope`.
    function startAgentRun() {
      client.isAgent = true;
      (client as { nonInteractive: boolean }).nonInteractive = true;
      client.ignoresSavedTeam = true;
      client.config.currentTeam = TEAM_NOT_CHOSEN;
    }

    function captureLookups(name: string, teamId?: string) {
      const lookups: unknown[] = [];
      client.scenario.get(`/v9/projects/${name}`, (req, res) => {
        lookups.push(req.query.teamId);
        res.status(404).send();
      });
      const creates: unknown[] = [];
      client.scenario.post('/v1/projects', (req, res) => {
        creates.push(req.query.teamId);
        res.json({
          ...defaultProject,
          ...req.body,
          id: req.body.name,
          accountId: teamId,
        });
      });
      return { lookups, creates };
    }

    it('stops with missing_scope instead of using the saved team', async () => {
      // The saved team is team_dummy, and the account can use other teams.
      const { path } = await setupFile('note.txt', null);
      createTeam('team_other');
      startAgentRun();
      const { lookups, creates } = captureLookups('new-site');
      const requests = captureDeployment();
      vi.spyOn(process, 'exit').mockImplementation(code => {
        throw new Error(`process.exit(${code})`);
      });
      client.setArgv('deploy', path, '--project', 'new-site');
      await expect(deploy(client)).rejects.toThrow('process.exit(1)');
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'missing_scope',
      });
      expect(lookups).toHaveLength(0);
      expect(creates).toHaveLength(0);
      expect(requests).toHaveLength(0);
    });

    it('uses the VERCEL_ORG_ID team, even without VERCEL_PROJECT_ID', async () => {
      const { path } = await setupFile('note.txt', null);
      createTeam('team_other');
      useTeams('team_env');
      vi.stubEnv('VERCEL_ORG_ID', 'team_env');
      startAgentRun();
      const { lookups, creates } = captureLookups('new-site', 'team_env');
      const requests = captureDeployment();
      client.setArgv('deploy', path, '--project', 'new-site', '--no-wait');
      expect(await deploy(client)).toBe(0);
      expect(lookups[0]).toBe('team_env');
      expect(creates).toEqual(['team_env']);
      expect(requests[0].project).toBe('new-site');
    });

    it('deploys by file name in the VERCEL_ORG_ID team without VERCEL_PROJECT_ID', async () => {
      const { path } = await setupFile('note.txt', null);
      createTeam('team_other');
      useTeams('team_env');
      vi.stubEnv('VERCEL_ORG_ID', 'team_env');
      startAgentRun();
      const { lookups, creates } = captureLookups('note', 'team_env');
      const requests = captureDeployment();
      client.setArgv('deploy', path, '--no-wait');
      expect(await deploy(client)).toBe(0);
      expect(lookups[0]).toBe('team_env');
      expect(creates).toEqual(['team_env']);
      expect(requests[0].project).toBe('note');
    });

    it('records a takeover block in telemetry with the CLI version', async () => {
      const { path } = await setupFile('index.html', { framework: 'nextjs' });
      startAgentRun();
      // CLI startup resolves `--scope` into the current team.
      client.config.currentTeam = 'team_dummy';
      const add = vi.spyOn(client.telemetryEventStore, 'add');
      client.setArgv('deploy', path, '--scope', 'team_dummy');
      expect(await deploy(client)).toBe(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        reason: 'missing_project',
        userActionRequired: true,
        cliVersion: expect.any(String),
        invocationId: client.telemetryEventStore.currentInvocationId,
      });
      const event = add.mock.calls.find(
        ([added]) => added.key === 'agent_error'
      )?.[0];
      expect(JSON.parse(event!.value as string)).toMatchObject({
        userActionRequired: true,
      });
    });

    it('uses the only team the account has', async () => {
      const cwd = setupTmpDir();
      const path = join(cwd, 'note.txt');
      await fs.writeFile(path, 'hello');
      client.cwd = cwd;
      // No personal account and one team, so there is nothing to choose.
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      startAgentRun();
      const { lookups, creates } = captureLookups('note', 'team_dummy');
      const requests = captureDeployment();
      client.setArgv('deploy', path, '--no-wait');
      expect(await deploy(client)).toBe(0);
      expect(lookups[0]).toBe('team_dummy');
      expect(creates).toEqual(['team_dummy']);
      expect(requests[0].project).toBe('note');
    });
  });

  describe('when a project named after the file is not static', () => {
    it.each([
      { flags: [] as string[] },
      { flags: ['--yes'] },
    ])('requires --project without a terminal (flags: $flags)', async ({
      flags,
    }) => {
      const { path } = await setupFile('index.html', { framework: 'nextjs' });
      const requests = captureDeployment();
      (client as { nonInteractive: boolean }).nonInteractive = true;
      client.setArgv('deploy', path, '--prod', ...flags);
      expect(await deploy(client)).toBe(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'missing_project',
        message:
          "Can't deploy index.html without --project in non-interactive mode. Project index already exists and isn't a static project.",
        // Only a person may choose to replace an app, so an agent stops here.
        userActionRequired: true,
      });
      // The retry keeps `--prod` (and `--yes`), so it deploys the same way.
      // The safe choice comes first; the takeover needs a person's approval.
      const retry = `vercel deploy ${quoteArg(path)} --prod${flags
        .map(flag => ` ${flag}`)
        .join('')}`;
      expect(payload.next).toEqual([
        {
          command: `${retry} --project <name>`,
          when: 'Deploy to another project (replace <name>)',
        },
        {
          command: `${retry} --project index`,
          when: 'Only after a human approves: replaces the production deployment of index with index.html',
        },
      ]);
      expect(requests).toHaveLength(0);
    });

    it('describes a preview takeover without --prod', async () => {
      const { path } = await setupFile('index.html', { framework: 'nextjs' });
      captureDeployment();
      (client as { nonInteractive: boolean }).nonInteractive = true;
      client.setArgv('deploy', path);
      expect(await deploy(client)).toBe(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.next[1].when).toBe(
        'Only after a human approves: deploys index.html to index, an existing app'
      );
    });

    it('shows people the recovery commands when there is no terminal', async () => {
      const { path } = await setupFile('index.html', { framework: 'nextjs' });
      const requests = captureDeployment();
      // CI without a detected agent: no terminal, but not non-interactive mode.
      client.stdin.isTTY = false;
      client.setArgv('deploy', path, '--prod');
      expect(await deploy(client)).toBe(2);
      expect(client.stdout.getFullOutput()).toBe('');
      const stderr = client.stderr.getFullOutput();
      const retry = `vercel deploy ${quoteArg(path)} --prod`;
      expect(stderr).toContain(
        [
          "Can't deploy index.html without --project when there's no terminal to ask in.",
          "  Project index already exists and isn't a static project.",
          '',
          '  To deploy to another project:',
          `    ${retry} --project <name>`,
          '',
          '  To replace the production deployment of index with index.html:',
          `    ${retry} --project index`,
        ].join('\n')
      );
      expect(requests).toHaveLength(0);
    });

    it('keeps tokens and environment variable values out of suggestions', async () => {
      const { path } = await setupFile('index.html', { framework: 'nextjs' });
      captureDeployment();
      (client as { nonInteractive: boolean }).nonInteractive = true;
      client.setArgv(
        'deploy',
        path,
        '--prod',
        '-e',
        'STRIPE_KEY=sk_live_secret1',
        '--env=DB_URL=postgres://secret2',
        '--build-env',
        'NPM_TOKEN=npm_secret3',
        '-b',
        'SENTRY_TOKEN=secret4',
        '--token',
        'vca_secret5'
      );
      expect(await deploy(client)).toBe(2);
      const stdout = client.stdout.getFullOutput();
      expect(stdout).not.toMatch(/secret\d/);
      const payload = JSON.parse(stdout);
      // Deploy rejects the placeholder until it's replaced, so the retry can't
      // read a different value from the shell.
      expect(payload.next[1].command).toBe(
        `vercel deploy ${quoteArg(path)} --prod -e 'STRIPE_KEY=<VALUE>' '--env=DB_URL=<VALUE>' --build-env 'NPM_TOKEN=<VALUE>' -b 'SENTRY_TOKEN=<VALUE>' --project index`
      );
    });

    it('keeps secrets in combined short flags out of suggestions', async () => {
      const { path } = await setupFile('index.html', { framework: 'nextjs' });
      captureDeployment();
      (client as { nonInteractive: boolean }).nonInteractive = true;
      client.setArgv(
        'deploy',
        path,
        '-ye',
        'STRIPE_KEY=sk_live_secret1',
        '-dt',
        'vca_secret2'
      );
      expect(await deploy(client)).toBe(2);
      const stdout = client.stdout.getFullOutput();
      expect(stdout).not.toMatch(/secret\d/);
      const payload = JSON.parse(stdout);
      expect(payload.next[1].command).toBe(
        `vercel deploy ${quoteArg(path)} -ye 'STRIPE_KEY=<VALUE>' -d --project index`
      );
    });

    it.each([
      {
        kind: 'a Git repository',
        settings: {
          link: { type: 'github', repo: 'user/repo' } as Project['link'],
        },
      },
      { kind: 'a build command', settings: { buildCommand: 'npm run build' } },
      { kind: 'an install command', settings: { installCommand: 'npm ci' } },
      { kind: 'a root directory', settings: { rootDirectory: 'apps/api' } },
      {
        kind: 'a folder deployment in production',
        settings: {
          latestDeployments: [folderDeployment],
          targets: { production: folderDeployment },
        },
      },
    ])('treats a project with $kind as an app', async ({ settings }) => {
      const { path } = await setupFile('index.html', settings);
      const requests = captureDeployment();
      (client as { nonInteractive: boolean }).nonInteractive = true;
      client.setArgv('deploy', path);
      expect(await deploy(client)).toBe(2);
      expect(requests).toHaveLength(0);
    });

    it('fails --dry at a terminal without asking', async () => {
      const { path } = await setupFile('index.html', { framework: 'nextjs' });
      client.setArgv('deploy', path, '--dry');
      expect(await deploy(client)).toBe(2);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "Can't deploy index.html without --project.\n  Project index already exists and isn't a static project."
      );
      expect(stderr).toContain('  To deploy to another project:');
      expect(stderr).toContain('  To deploy index.html to index anyway:');
      expect(stderr).not.toContain('(y/N)');
    });

    it('asks at a terminal even with --yes, and deploys when confirmed', async () => {
      const { path } = await setupFile('index.html', { framework: 'nextjs' });
      const requests = captureDeployment();
      client.setArgv('deploy', path, '--yes', '--no-wait');
      const exitCode = deploy(client);
      await expect(client.stderr).toOutput(
        "Project index already exists and isn't a static project."
      );
      client.stdin.write('y\n');
      await expect(exitCode).resolves.toBe(0);
      expect(requests[0].project).toBe('index');
    });

    it('cancels when the terminal prompt is declined', async () => {
      const { path } = await setupFile('index.html', { framework: 'nextjs' });
      const requests = captureDeployment();
      client.setArgv('deploy', path);
      const exitCode = deploy(client);
      await expect(client.stderr).toOutput(
        "Project index already exists and isn't a static project."
      );
      client.stdin.write('n\n');
      await expect(client.stderr).toOutput('Canceled.');
      await expect(exitCode).resolves.toBe(130);
      expect(requests).toHaveLength(0);
    });

    it('names the production deployment it replaces in the terminal prompt', async () => {
      const { path } = await setupFile('index.html', { framework: 'nextjs' });
      const requests = captureDeployment();
      client.setArgv('deploy', path, '--prod');
      const exitCode = deploy(client);
      await expect(client.stderr).toOutput(
        'This replaces the production deployment of index with index.html.'
      );
      client.stdin.write('n\n');
      await expect(exitCode).resolves.toBe(130);
      expect(requests).toHaveLength(0);
    });
  });

  it('requires --project for a file name without letters or digits', async () => {
    const { path } = await setupFile('日本語.html', null);
    const creates = captureProjectCreation();
    useUnknownProject();
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--no-wait');
    expect(await deploy(client)).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      "Can't deploy 日本語.html without --project."
    );
    expect(creates).toHaveLength(0);
    expect(requests).toHaveLength(0);
  });

  it.each([
    '--project',
    '--name',
  ])('fails for an empty %s instead of using the file name', async flag => {
    const { path } = await setupFile('note.txt');
    const creates = captureProjectCreation();
    const requests = captureDeployment();
    client.setArgv('deploy', path, flag, '', '--no-wait');
    expect(await deploy(client)).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      `Can't deploy note.txt. ${flag} is empty`
    );
    expect(creates).toHaveLength(0);
    expect(requests).toHaveLength(0);
  });

  it('rejects an invalid --project name before creating it', async () => {
    const { path } = await setupFile('note.txt', null);
    const creates = captureProjectCreation();
    useUnknownProject();
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--project', 'My Site');
    expect(await deploy(client)).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      "Can't create project My Site.\n  Project names can be up to 100 characters long and must be lowercase."
    );
    expect(client.stderr.getFullOutput()).toContain(
      '  To deploy to another project:'
    );
    expect(creates).toHaveLength(0);
    expect(requests).toHaveLength(0);
  });

  it('deploys to the project another deployment created first', async () => {
    const { path } = await setupFile('note.txt', null);
    let created = false;
    client.scenario.get('/v9/projects/note', (_req, res) => {
      if (!created) return res.status(404).send();
      res.json({ ...staticProject, id: 'note', name: 'note' });
    });
    client.scenario.post('/v1/projects', (_req, res) => {
      created = true;
      res.status(409).json({
        error: { code: 'conflict', message: 'Project already exists' },
      });
    });
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--no-wait');
    expect(await deploy(client)).toBe(0);
    expect(requests[0].project).toBe('note');
  });

  it('explains a project that exists but this account cannot see', async () => {
    const { path } = await setupFile('note.txt', null);
    client.scenario.get('/v9/projects/note', (_req, res) => {
      res.status(404).send();
    });
    client.scenario.post('/v1/projects', (_req, res) => {
      res.status(409).json({
        error: { code: 'conflict', message: 'Project already exists' },
      });
    });
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--no-wait');
    expect(await deploy(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      "Can't create project note. It already exists in"
    );
    expect(requests).toHaveLength(0);
  });

  it('does not create a project for a missing project ID', async () => {
    const { path } = await setupFile('note.txt', null);
    const creates = captureProjectCreation();
    useUnknownProject();
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--project', 'prj_missing');
    expect(await deploy(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      'Project "prj_missing" was not found'
    );
    expect(creates).toHaveLength(0);
    expect(requests).toHaveLength(0);
  });

  it('keeps the file in the retry hint for a missing project ID', async () => {
    const { path } = await setupFile('note.txt', null);
    useUnknownProject();
    (client as { nonInteractive: boolean }).nonInteractive = true;
    vi.spyOn(process, 'exit').mockImplementation(code => {
      throw new Error(`process.exit(${code})`);
    });
    client.setArgv('deploy', path, '--project', 'prj_missing');
    await expect(deploy(client)).rejects.toThrow('process.exit(1)');
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.reason).toBe('project_not_found');
    expect(
      payload.next.find(
        (step: { when: string }) => step.when === 'retry with a specific team'
      ).command
    ).toContain(`deploy ${quoteArg(path)} --project prj_missing`);
  });

  it('quotes a file name with a space once in the retry hint for a missing project ID', async () => {
    const { path } = await setupFile('my note.txt', null);
    useUnknownProject();
    (client as { nonInteractive: boolean }).nonInteractive = true;
    vi.spyOn(process, 'exit').mockImplementation(code => {
      throw new Error(`process.exit(${code})`);
    });
    client.setArgv('deploy', path, '--project', 'prj_missing');
    await expect(deploy(client)).rejects.toThrow('process.exit(1)');
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.reason).toBe('project_not_found');
    const retry = payload.next.find(
      (step: { when: string }) => step.when === 'retry with a specific team'
    );
    expect(retry.command).toContain(
      `deploy ${quoteArg(path)} --project prj_missing`
    );
    // The file name is one argument, without shell quotes.
    expect(retry.argv).toEqual([
      'vercel',
      'deploy',
      path,
      '--project',
      'prj_missing',
      '--scope',
      '<team-slug>',
    ]);
  });

  it('previews only the staged file and the static preset with --dry', async () => {
    const { path } = await setupFile('note.txt', { framework: 'nextjs' });
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--project', 'note', '--dry', '--json');
    expect(await deploy(client)).toBe(0);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload).toMatchObject({
      // The selected file, not the temporary directory of its staged copy.
      basePath: path,
      fileCount: 2,
      framework: { slug: null },
      files: staged('note.txt').map(path => ({ path })),
    });
    expect(requests).toHaveLength(0);
  });

  it('previews a file for a missing project without creating it', async () => {
    const { cwd, path } = await setupFile('note.txt', null);
    const creates = captureProjectCreation();
    useUnknownProject();
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--dry', '--json');
    expect(await deploy(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      fileCount: 2,
      files: staged('note.txt').map(path => ({ path })),
    });
    expect(creates).toHaveLength(0);
    expect(requests).toHaveLength(0);
    expect(await fs.pathExists(join(cwd, '.vercel'))).toBe(false);
  });

  it.each([
    '--prebuilt',
    '--archive=tgz',
    '--local-config=config.json',
  ])('rejects %s before creating a deployment', async flag => {
    const { path } = await setupFile();
    const requests = captureDeployment();
    client.setArgv('deploy', path, flag, '--json');
    expect(await deploy(client)).toBe(1);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'invalid_file_deployment_option',
    });
    expect(requests).toHaveLength(0);
  });

  // A file deploy rejects `--archive`, so the option can't be the recovery.
  it('does not suggest --archive when the file exceeds the upload limit', async () => {
    const { path, content } = await setupFile();
    const sha = createHash('sha1').update(content).digest('hex');
    client.scenario.post('/v13/deployments', (_req, res) => {
      res
        .status(400)
        .json({ error: { code: 'missing_files', missing: [sha] } });
    });
    client.scenario.post('/v2/files', (req, res) => {
      req.resume();
      res.status(400).json({
        error: {
          code: 'size_limit_exceeded',
          message: 'File size limit exceeded (100 MB)',
        },
      });
    });
    client.setArgv('deploy', path);
    expect(await deploy(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      'File size limit exceeded (100 MB)'
    );
    expect(client.stderr.getFullOutput()).not.toContain('--archive');
  });

  it("keeps the parent directory's temporary state when logged in", async () => {
    const { cwd, path } = await setupFile();
    const anonymousState = join(cwd, '.vercel/anonymous.json');
    await fs.outputJson(anonymousState, {
      projectId: 'prj_anon',
      token: 'vcn_dummy',
      claimUrl: 'https://vercel.com/claim-deployment?code=claim_dummy',
      expiresAt: Date.now() + 3600_000,
    });
    captureDeployment();
    client.setArgv('deploy', path);
    expect(await deploy(client)).toBe(0);
    expect(await fs.pathExists(anonymousState)).toBe(true);
  });

  it('rejects symbolic links as deployment paths', async () => {
    const { cwd, path } = await setupFile();
    const link = join(cwd, 'linked.txt');
    await fs.symlink(path, link);
    const requests = captureDeployment();
    client.setArgv('deploy', link);
    expect(await deploy(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      'Deploy a regular file or directory'
    );
    expect(requests).toHaveLength(0);
  });

  it('preserves the selected file in non-interactive retry guidance', async () => {
    const { path } = await setupFile('Report Copy.txt');
    useProject(staticProject);
    client.scenario.post('/v13/deployments', (_req, res) => {
      res.status(400).json({
        error: { code: 'bad_request', message: 'Test deployment failure' },
      });
    });
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv('deploy', path, '--project', 'static', '--no-wait');
    expect(await deploy(client)).toBe(1);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.status).toBe('error');
    expect(payload.next[0].command).toContain(`deploy '${path}'`);
    expect(payload.next[0].command).toContain('--project static');
  });

  it.each([
    ['.env.local', {}],
    ['secret.html', { '.vercelignore': 'secret.html\n' }],
  ])('rejects %s because the ignore rules exclude it', async (name, files) => {
    const { cwd, path } = await setupFile(name);
    for (const [file, content] of Object.entries(files)) {
      await fs.writeFile(join(cwd, file), content);
    }
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--yes', '--json');
    expect(await deploy(client)).toBe(1);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'invalid_file_deployment_option',
      message: expect.stringContaining('default ignore list'),
    });
    expect(requests).toHaveLength(0);
  });

  it('rejects a file inside an ignored directory of the current directory', async () => {
    const { cwd } = await setupFile();
    const path = join(cwd, 'node_modules/pkg/index.html');
    await fs.outputFile(path, '<h1>dependency</h1>\n');
    const requests = captureDeployment();
    client.setArgv('deploy', path);
    expect(await deploy(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      'index.html matches `.vercelignore` or the default ignore list'
    );
    expect(requests).toHaveLength(0);
  });

  it('requires --yes for a hidden file in non-interactive mode', async () => {
    const { path } = await setupFile('.env');
    const requests = captureDeployment();
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv('deploy', path, '-e', 'API_KEY=sk_live_secret');
    expect(await deploy(client)).toBe(1);
    const stdout = client.stdout.getFullOutput();
    expect(stdout).not.toContain('sk_live_secret');
    const payload = JSON.parse(stdout);
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
    });
    expect(payload.next[0].command).toBe(
      `vercel deploy ${path} -e 'API_KEY=<VALUE>' --yes`
    );
    expect(requests).toHaveLength(0);
  });

  it('cancels a hidden file deployment when the prompt is declined', async () => {
    const { path } = await setupFile('.env');
    const requests = captureDeployment();
    client.setArgv('deploy', path);
    const exitCode = deploy(client);
    await expect(client.stderr).toOutput(
      '.env is a hidden file and will be publicly accessible once deployed. Continue?'
    );
    client.stdin.write('n\n');
    await expect(client.stderr).toOutput('Canceled');
    await expect(exitCode).resolves.toBe(0);
    expect(requests).toHaveLength(0);
  });

  it('deploys a hidden file with --yes', async () => {
    const { path } = await setupFile('.well-known');
    const requests = captureDeployment();
    client.setArgv('deploy', path, '--yes', '--no-wait', '--json');
    expect(await deploy(client)).toBe(0);
    expect(uploadedPaths(requests[0])).toEqual(staged('.well-known'));
  });

  it('keeps manual deployment init directory-only', async () => {
    const { path } = await setupFile();
    client.setArgv('deploy', 'init', path);
    expect(await deploy(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      'This command requires a directory'
    );
  });
});
