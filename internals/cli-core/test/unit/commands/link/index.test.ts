import { EOL } from 'node:os';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { basename, join } from 'path';
import { readFile } from 'fs-extra';
import stripAnsi from 'strip-ansi';
import {
  readJSON,
  mkdirp,
  writeFile,
  writeJSON,
  pathExists,
  remove,
  symlink,
} from 'fs-extra';
import link from '../../../../src/commands/link';
import pull from '../../../../src/commands/env/pull';
import { client } from '../../../mocks/client';
import {
  readJsonResult,
  readJsonError,
} from '../../../helpers/read-json-output';
import { useUser } from '../../../mocks/user';
import { useTeams, createTeam, type Team } from '../../../mocks/team';
import {
  defaultProject,
  useProject,
  useUnknownProject,
} from '../../../mocks/project';
import {
  setupTmpDir,
  setupUnitFixture,
} from '../../../helpers/setup-unit-fixture';
import getProjectByNameOrId from '../../../../src/util/projects/get-project-by-id-or-name';
import {
  EnvFileSymlinkError,
  ProjectNotFound,
} from '../../../../src/util/errors-ts';
import humanizePath from '../../../../src/util/humanize-path';

// Mock the env pull command
vi.mock('../../../../src/commands/env/pull');
const mockPull = vi.mocked(pull);

function expectLinkRowsUseExpectedGlyphs(output: string, labels: string[]) {
  const plain = stripAnsi(output);
  const completedLabels = new Set(['Created', 'Linked', 'Added']);

  // Exact blank-gutter spacing is covered by printAlignedLabel() unit tests.
  // Command transcripts assert row presence plus the semantic glyph contract.
  for (const label of labels) {
    const prefix = completedLabels.has(label) ? '✓ ' : '\\s{0,2}';
    expect(plain).toMatch(new RegExp(`^${prefix}${label.padEnd(16)}`, 'm'));
  }

  expect(plain).not.toMatch(
    /^▲ (Project|Source|Created|Linked|Added|Directory|Searched|Projects|Config)\s/m
  );
  expect(plain).not.toMatch(
    /^✓ (Project|Source|Directory|Searched|Projects|Config)\s/m
  );
}

async function chooseCreateNewProject() {
  await expect(client.stderr).toOutput('Create a new project');
  client.events.keypress('down');
  client.events.keypress('enter');
}

describe('link', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default mock implementation for env pull command
    mockPull.mockResolvedValue(0);
  });
  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'link';

      client.setArgv(command, '--help');
      const exitCodePromise = link(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: command,
        },
      ]);
    });
  });

  describe('--repo', () => {
    it('should support linking using `--repo` flag', async () => {
      const user = useUser();
      const cwd = setupTmpDir();

      // Set up a `.git/config` file to simulate a repo
      await mkdirp(join(cwd, '.git'));
      const repoUrl = 'https://github.com/test/test.git';
      await writeFile(
        join(cwd, '.git/config'),
        `[remote "upstream"]\n\turl = ${repoUrl}\n\tfetch = +refs/heads/*:refs/remotes/upstream/*\n`
      );

      useTeams('team_dummy');
      const { project } = useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('--repo');
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput(
        'The `--repo` option is in alpha, please report issues'
      );

      await expect(client.stderr).toOutput('Link Git repository at ');
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput('Which team?');
      client.stdin.write('\n');

      await expect(client.stderr).toOutput(`Fetching Projects for ${repoUrl}`);
      await expect(client.stderr).toOutput(
        `Found 1 Project linked to ${repoUrl}`
      );
      await expect(client.stderr).toOutput(
        `Which Projects should be linked to?`
      );
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput(
        `✓ Linked          1 Project under ${user.username}`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(0);

      const repoJson = await readJSON(join(cwd, '.vercel/repo.json'));
      expect(repoJson).toMatchObject({
        projects: [
          {
            directory: '.',
            id: project.id,
            name: project.name,
            orgId: user.id,
          },
        ],
        remoteName: 'upstream',
      });
      expect(repoJson.orgId).toBeUndefined();
    });

    it('should create new Project at repo root using repo folder name', async () => {
      const user = useUser();
      const cwd = setupTmpDir();

      // Set up a `.git/config` file to simulate a repo
      await mkdirp(join(cwd, '.git'));
      const repoUrl = 'https://github.com/user/repo.git';
      await writeFile(
        join(cwd, '.git/config'),
        `[remote "upstream"]\n\turl = ${repoUrl}\n\tfetch = +refs/heads/*:refs/remotes/upstream/*\n`
      );

      // Set up the root-level `package.json` to simulate a Next.js project
      await writeJSON(join(cwd, 'package.json'), {
        dependencies: {
          next: 'latest',
        },
      });

      useTeams('team_dummy');
      useUnknownProject();
      client.scenario.get(`/v9/projects`, (_req, res) => {
        res.json({
          projects: [],
          pagination: { count: 0, next: null, prev: null },
        });
      });

      client.cwd = cwd;
      client.setArgv('--repo');
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput(
        'The `--repo` option is in alpha, please report issues'
      );

      await expect(client.stderr).toOutput('Link Git repository at ');
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput('Which team?');
      client.stdin.write('\n');

      await expect(client.stderr).toOutput(`Fetching Projects for ${repoUrl}`);
      await expect(client.stderr).toOutput(`No Projects are linked`);
      await expect(client.stderr).toOutput(
        `Detected 1 new Project that may be created.`
      );
      await expect(client.stderr).toOutput(`Which Projects should be created?`);
      client.stdin.write('\n');

      await expect(client.stderr).toOutput(
        `✓ Linked          1 Project under ${user.username}`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(0);

      const repoJson = await readJSON(join(cwd, '.vercel/repo.json'));
      expect(repoJson.orgId).toBeUndefined();
      expect(repoJson.remoteName).toEqual('upstream');
      expect(repoJson.projects).toHaveLength(1);
      expect(repoJson.projects[0].directory).toEqual('.');
      expect(repoJson.projects[0].orgId).toEqual(user.id);
      const project = await getProjectByNameOrId(
        client,
        repoJson.projects[0].id
      );
      if (project instanceof ProjectNotFound) {
        throw project;
      }
      expect(project.name).toEqual(repoJson.projects[0].name);
      expect(project.name).toEqual(basename(cwd));
      expect(project.framework).toEqual('nextjs');
      expect(project.link?.repo).toEqual('user/repo');
      expect(project.link?.type).toEqual('github');
    });

    it('should create projects using subdirectory names for monorepo workspaces', async () => {
      const user = useUser();
      const cwd = setupTmpDir();

      await mkdirp(join(cwd, '.git'));
      const repoUrl = 'https://github.com/user/repo.git';
      await writeFile(
        join(cwd, '.git/config'),
        `[remote "origin"]\n\turl = ${repoUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`
      );

      await writeJSON(join(cwd, 'package.json'), {
        name: 'my-monorepo',
        private: true,
        workspaces: ['packages/frontend', 'packages/api'],
      });

      await mkdirp(join(cwd, 'packages/frontend'));
      await writeJSON(join(cwd, 'packages/frontend/package.json'), {
        name: 'frontend',
        dependencies: {
          next: 'latest',
        },
      });

      await mkdirp(join(cwd, 'packages/api'));
      await writeJSON(join(cwd, 'packages/api/package.json'), {
        name: 'api',
        dependencies: {
          '@remix-run/dev': 'latest',
        },
      });

      useTeams('team_dummy');
      useUnknownProject();
      client.scenario.get(`/v9/projects`, (_req, res) => {
        res.json({
          projects: [],
          pagination: { count: 0, next: null, prev: null },
        });
      });

      client.cwd = cwd;
      client.setArgv('--repo');
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput(
        'The `--repo` option is in alpha, please report issues'
      );

      await expect(client.stderr).toOutput('Link Git repository at ');
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput('Which team?');
      client.stdin.write('\n');

      await expect(client.stderr).toOutput(`Fetching Projects for ${repoUrl}`);
      await expect(client.stderr).toOutput(`No Projects are linked`);
      await expect(client.stderr).toOutput(
        `Detected 2 new Projects that may be created.`
      );
      await expect(client.stderr).toOutput(`Which Projects should be created?`);
      client.stdin.write('\n');

      await expect(client.stderr).toOutput(
        `✓ Linked          2 Projects under ${user.username}`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(0);

      const repoJson = await readJSON(join(cwd, '.vercel/repo.json'));
      expect(repoJson.orgId).toBeUndefined();
      expect(repoJson.remoteName).toEqual('origin');
      expect(repoJson.projects).toHaveLength(2);
      expect(repoJson.projects[0].orgId).toEqual(user.id);
      expect(repoJson.projects[1].orgId).toEqual(user.id);

      const frontendProject = repoJson.projects.find(
        (p: any) => p.name === 'frontend'
      );
      const apiProject = repoJson.projects.find((p: any) => p.name === 'api');

      expect(frontendProject).toBeDefined();
      expect(apiProject).toBeDefined();

      const frontendProjectDetails = await getProjectByNameOrId(
        client,
        frontendProject.id
      );
      const apiProjectDetails = await getProjectByNameOrId(
        client,
        apiProject.id
      );

      if (
        frontendProjectDetails instanceof ProjectNotFound ||
        apiProjectDetails instanceof ProjectNotFound
      ) {
        throw new Error('Projects not found');
      }

      expect(frontendProjectDetails.framework).toEqual('nextjs');
      expect(apiProjectDetails.framework).toEqual('remix');
    });

    it('should gracefully report error when creating new Project fails', async () => {
      useUser();
      const cwd = setupTmpDir();

      // Set up a `.git/config` file to simulate a repo
      await mkdirp(join(cwd, '.git'));
      const repoUrl = 'https://github.com/user/repo.git';
      await writeFile(
        join(cwd, '.git/config'),
        `[remote "upstream"]\n\turl = ${repoUrl}\n\tfetch = +refs/heads/*:refs/remotes/upstream/*\n`
      );

      // Set up the root-level `package.json` to simulate a Next.js project
      await writeJSON(join(cwd, 'package.json'), {
        dependencies: {
          next: 'latest',
        },
      });

      useTeams('team_dummy');
      client.scenario.get(`/v9/projects`, (_req, res) => {
        res.json({
          projects: [],
          pagination: { count: 0, next: null, prev: null },
        });
      });
      client.scenario.post(`/v1/projects`, (_req, res) => {
        res.status(400).send();
      });

      client.cwd = cwd;
      client.setArgv('link', '--repo');
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput(
        'The `--repo` option is in alpha, please report issues'
      );

      await expect(client.stderr).toOutput('Link Git repository at ');
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput('Which team?');
      client.stdin.write('\n');

      await expect(client.stderr).toOutput(`Fetching Projects for ${repoUrl}`);
      await expect(client.stderr).toOutput(`No Projects are linked`);
      await expect(client.stderr).toOutput(
        `Detected 1 new Project that may be created.`
      );
      await expect(client.stderr).toOutput(`Which Projects should be created?`);
      client.stdin.write('\n');

      // This next step should fail because `POST /v1/projects` returns a 400
      await expect(client.stderr).toOutput('Error: Response Error (400)');

      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(1);
    });

    it('should track use of `--repo` flag', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();

      // Set up a `.git/config` file to simulate a repo
      await mkdirp(join(cwd, '.git'));
      const repoUrl = 'https://github.com/test/test.git';
      await writeFile(
        join(cwd, '.git/config'),
        `[remote "upstream"]\n\turl = ${repoUrl}\n\tfetch = +refs/heads/*:refs/remotes/upstream/*\n`
      );

      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('--repo', '--yes');
      const exitCode = await link(client);
      expect(exitCode, 'exit code for "link"').toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:repo',
          value: 'TRUE',
        },
        {
          key: 'flag:yes',
          value: 'TRUE',
        },
      ]);
    });
  });

  describe('add', () => {
    it('should fail if repo.json does not exist', async () => {
      useUser();
      const cwd = setupTmpDir();

      // Set up a `.git/config` file to simulate a repo (but no .vercel/repo.json)
      await mkdirp(join(cwd, '.git'));
      const repoUrl = 'https://github.com/test/test.git';
      await writeFile(
        join(cwd, '.git/config'),
        `[remote "origin"]\n\turl = ${repoUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`
      );

      useTeams('team_dummy');
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('link', 'add', '--yes');
      const exitCode = await link(client);

      await expect(client.stderr).toOutput('No existing repository link found');
      expect(exitCode).toEqual(1);
    });

    it('should add projects to existing repo.json', async () => {
      const user = useUser({ version: 'northstar' });
      const cwd = setupTmpDir();

      // Set up a `.git/config` file to simulate a repo
      await mkdirp(join(cwd, '.git'));
      const repoUrl = 'https://github.com/user/repo.git';
      await writeFile(
        join(cwd, '.git/config'),
        `[remote "origin"]\n\turl = ${repoUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`
      );

      // Create an existing repo.json with one project
      await mkdirp(join(cwd, '.vercel'));
      await writeJSON(join(cwd, '.vercel/repo.json'), {
        remoteName: 'origin',
        projects: [
          {
            id: 'existing-project-id',
            name: 'existing-project',
            directory: 'packages/existing',
            orgId: user.id,
          },
        ],
      });

      const [team] = useTeams('team_dummy') as Team[];
      const { project: newProject } = useProject({
        ...defaultProject,
        id: 'new-project-id',
        name: 'new-project',
      });
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('link', 'add');
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput(
        'Add Project(s) for Git repository at '
      );
      client.stdin.write('y\n');

      // Single team auto-selects; no team prompt.
      await expect(client.stderr).toOutput(`Fetching Projects for ${repoUrl}`);
      await expect(client.stderr).toOutput(
        `Found 1 Project linked to ${repoUrl}`
      );
      await expect(client.stderr).toOutput(
        `Which Projects should be linked to?`
      );
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput('✓ Added           1 Project under');

      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(0);

      const repoJson = await readJSON(join(cwd, '.vercel/repo.json'));
      // Original project should still be there
      expect(repoJson.projects).toHaveLength(2);
      expect(repoJson.projects[0]).toMatchObject({
        id: 'existing-project-id',
        name: 'existing-project',
        directory: 'packages/existing',
        orgId: user.id,
      });
      // New project should be added under the auto-selected team
      expect(repoJson.projects[1]).toMatchObject({
        id: newProject.id,
        name: newProject.name,
        orgId: team.id,
      });
    });

    it('should not duplicate already-linked projects', async () => {
      const user = useUser({ version: 'northstar' });
      const cwd = setupTmpDir();

      // Set up a `.git/config` file to simulate a repo
      await mkdirp(join(cwd, '.git'));
      const repoUrl = 'https://github.com/user/repo.git';
      await writeFile(
        join(cwd, '.git/config'),
        `[remote "origin"]\n\turl = ${repoUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`
      );

      // Create repo.json with a project that already matches what the API returns
      const existingProjectId = basename(cwd);
      await mkdirp(join(cwd, '.vercel'));
      await writeJSON(join(cwd, '.vercel/repo.json'), {
        remoteName: 'origin',
        projects: [
          {
            id: existingProjectId,
            name: basename(cwd),
            directory: '.',
            orgId: user.id,
          },
        ],
      });

      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: existingProjectId,
        name: basename(cwd),
      });
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('link', 'add', '--yes');
      const exitCode = await link(client);

      expect(exitCode).toEqual(0);

      // Should still have only the original project (the API project was filtered)
      const repoJson = await readJSON(join(cwd, '.vercel/repo.json'));
      expect(repoJson.projects).toHaveLength(1);
      expect(repoJson.projects[0].id).toEqual(existingProjectId);
    });

    it('should not show detected projects for directories already linked to another org', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();

      // Set up a `.git/config` file to simulate a repo
      await mkdirp(join(cwd, '.git'));
      const repoUrl = 'https://github.com/user/repo.git';
      await writeFile(
        join(cwd, '.git/config'),
        `[remote "origin"]\n\turl = ${repoUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`
      );

      // Create a Next.js project at repo root that would normally be detected
      await writeJSON(join(cwd, 'package.json'), {
        dependencies: { next: 'latest' },
      });

      // Create repo.json where the root directory is already linked to a different org
      await mkdirp(join(cwd, '.vercel'));
      await writeJSON(join(cwd, '.vercel/repo.json'), {
        remoteName: 'origin',
        projects: [
          {
            id: 'other-org-project',
            name: 'other-org-project',
            directory: '.',
            orgId: 'team_other',
          },
        ],
      });

      useTeams('team_dummy');
      // API returns no projects for this org
      client.scenario.get(`/v9/projects`, (_req, res) => {
        res.json({
          projects: [],
          pagination: { count: 0, next: null, prev: null },
        });
      });
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('link', 'add', '--yes');
      const exitCode = await link(client);
      expect(exitCode).toEqual(0);

      // The root directory project should NOT have been re-created because
      // it's already linked (to a different org). repo.json should be unchanged.
      const repoJson = await readJSON(join(cwd, '.vercel/repo.json'));
      expect(repoJson.projects).toHaveLength(1);
      expect(repoJson.projects[0].id).toEqual('other-org-project');
      expect(repoJson.projects[0].orgId).toEqual('team_other');
    });

    it('should track `add` subcommand telemetry', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();

      // Set up a `.git/config` file to simulate a repo
      await mkdirp(join(cwd, '.git'));
      const repoUrl = 'https://github.com/user/repo.git';
      await writeFile(
        join(cwd, '.git/config'),
        `[remote "origin"]\n\turl = ${repoUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`
      );

      // Create an existing repo.json
      await mkdirp(join(cwd, '.vercel'));
      await writeJSON(join(cwd, '.vercel/repo.json'), {
        remoteName: 'origin',
        projects: [],
      });

      useTeams('team_dummy');
      // Return no projects from API, so the flow will see 0 projects
      client.scenario.get(`/v9/projects`, (_req, res) => {
        res.json({
          projects: [],
          pagination: { count: 0, next: null, prev: null },
        });
      });
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('link', 'add', '--yes');
      const exitCode = await link(client);
      expect(exitCode).toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:add',
          value: 'add',
        },
      ]);
    });
  });

  describe('--project', () => {
    it('should link with `--project` without executing repository config', async () => {
      const cwd = setupTmpDir();
      const marker = join(cwd, 'config-executed');
      await writeFile(
        join(cwd, 'vercel.mjs'),
        `import { writeFileSync } from 'node:fs';
         writeFileSync(${JSON.stringify(marker)}, 'executed');
         export default {};`
      );
      useUser({ version: 'northstar' });
      const [team] = useTeams('team_dummy') as Team[];
      const { project } = useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('--project', project.name!, '--yes');
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput(
        `✓ Linked          ${team.slug}/${project.name}`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "link"').toEqual(0);

      const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
      expect(projectJson.orgId).toEqual(team.id);
      expect(projectJson.projectId).toEqual(project.id);
      expect(projectJson.projectName).toEqual(project.name);

      expect(await pathExists(marker)).toBe(false);

      // Verify env pull was called with --yes flag and correct source
      expect(mockPull).toHaveBeenCalledWith(
        expect.objectContaining({ cwd }),
        ['--yes'],
        'vercel-cli:link',
        { oidcTokenOnly: true }
      );
    });

    it('should track use of redacted `--project` option', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      const { project } = useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('--project', project.name!, '--yes');
      const exitCode = await link(client);
      expect(exitCode, 'exit code for "link"').toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:yes',
          value: 'TRUE',
        },
        {
          key: 'option:project',
          value: '[REDACTED]',
        },
      ]);
    });
  });

  describe('config execution', () => {
    it('does not execute config when creating a project', async () => {
      const cwd = setupTmpDir();
      const marker = join(cwd, 'config-executed');
      await writeFile(
        join(cwd, 'vercel.mjs'),
        `import { writeFileSync } from 'node:fs';
         writeFileSync(${JSON.stringify(marker)}, 'executed');
         export default {};`
      );
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('--yes');
      const exitCode = await link(client);

      expect(exitCode, 'exit code for "link"').toEqual(0);
      expect(await pathExists(join(cwd, '.vercel/project.json'))).toBe(true);
      expect(await pathExists(marker)).toBe(false);
    });

    it('does not execute config when creating a project for a static site', async () => {
      const cwd = setupTmpDir();
      const marker = join(cwd, 'config-executed');
      await writeFile(join(cwd, 'index.html'), '<h1>Hello</h1>');
      await writeFile(
        join(cwd, 'vercel.mjs'),
        `import { writeFileSync } from 'node:fs';
         writeFileSync(${JSON.stringify(marker)}, 'executed');
         export default {};`
      );
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('--yes');
      const exitCode = await link(client);

      expect(exitCode, 'exit code for "link"').toEqual(0);
      expect(await pathExists(join(cwd, '.vercel/project.json'))).toBe(true);
      expect(await pathExists(marker)).toBe(false);
    });

    it('does not execute config when services are inferred', async () => {
      const cwd = setupTmpDir();
      const marker = join(cwd, 'config-executed');
      await writeJSON(join(cwd, 'package.json'), {
        dependencies: { next: 'latest' },
      });
      await mkdirp(join(cwd, 'services/api'));
      await writeFile(join(cwd, 'services/api/requirements.txt'), 'fastapi\n');
      await writeFile(
        join(cwd, 'services/api/index.py'),
        'from fastapi import FastAPI\napp = FastAPI()\n'
      );
      await writeFile(
        join(cwd, 'vercel.mjs'),
        `import { writeFileSync } from 'node:fs';
         writeFileSync(${JSON.stringify(marker)}, 'executed');
         export default {};`
      );
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('--yes');
      const exitCode = await link(client);

      // The services cannot be added to a JS config. That is known from the
      // file name, so the config is not imported to find it out.
      expect(exitCode, 'exit code for "link"').toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Cannot automatically update vercel.mjs.'
      );
      expect(await pathExists(marker)).toBe(false);
    });
  });

  describe('--yes', () => {
    it('should skip prompts for link with `--yes`', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();
      const [team] = useTeams('team_dummy') as Team[];
      const { project } = useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('--yes');
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput('Searching for existing projects');
      await expect(client.stderr).toOutput(
        `✓ Linked          ${team.slug}/${project.name}`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "link"').toEqual(0);

      const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
      expect(projectJson.orgId).toEqual(team.id);
      expect(projectJson.projectId).toEqual(project.id);
      expect(projectJson.projectName).toEqual(project.name);

      const gitignore = await readFile(join(cwd, '.gitignore'), 'utf8');
      expect(gitignore).toBe(`.vercel${EOL}`);
      expect(await pathExists(join(cwd, '.vercel/README.txt'))).toBe(true);
    });

    it('should track use of `--yes` flag', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('--yes');
      const exitCode = await link(client);
      expect(exitCode, 'exit code for "link"').toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:yes',
          value: 'TRUE',
        },
      ]);
    });
  });

  describe('--non-interactive', () => {
    it('outputs action_required JSON and exits when not linked and multiple teams (no --team)', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      createTeam(); // second team so choices.length > 1, no currentTeam
      client.cwd = cwd;
      client.setArgv('link', '--non-interactive');
      (client as { nonInteractive: boolean }).nonInteractive = true;

      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => {
        throw new Error(`process.exit(${code})`);
      });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await expect(link(client)).rejects.toThrow('process.exit(1)');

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

    it('errors with missing_scope even with --yes and a globally selected team, preserving the existing link', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      const [team] = useTeams('team_dummy') as Team[];
      createTeam(); // second team so choices.length > 1
      let projectLookups = 0;
      client.scenario.get(
        '/:version/projects/:projectNameOrId',
        (_req, res) => {
          projectLookups++;
          res.status(404).send();
        }
      );
      client.scenario.get('/v9/projects', (_req, res) => {
        projectLookups++;
        res.json({ projects: [], pagination: { next: null } });
      });

      // The globally selected team (`vc switch`) is a guess, not a signal.
      client.config.currentTeam = team.id;
      const existingLink = { orgId: 'org_before', projectId: 'proj_before' };
      await mkdirp(join(cwd, '.vercel'));
      await writeJSON(join(cwd, '.vercel/project.json'), existingLink);

      client.cwd = cwd;
      client.setArgv('link', '--non-interactive', '--yes');
      (client as { nonInteractive: boolean }).nonInteractive = true;

      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => {
        throw new Error(`process.exit(${code})`);
      });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await expect(link(client)).rejects.toThrow('process.exit(1)');

      const payload = JSON.parse(logSpy.mock.calls[0][0]);
      expect(payload.status).toBe('action_required');
      expect(payload.reason).toBe('missing_scope');
      expect(exitSpy).toHaveBeenCalledWith(1);
      // Scope resolution must fail before any project discovery or mutation.
      expect(projectLookups).toBe(0);
      expect(await readJSON(join(cwd, '.vercel/project.json'))).toEqual(
        existingLink
      );

      exitSpy.mockRestore();
      logSpy.mockRestore();
      (client as { nonInteractive: boolean }).nonInteractive = false;
    });

    it('treats a single team as unambiguous and links the folder-name match', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      const [team] = useTeams('team_dummy') as Team[];
      const { project } = useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();
      mockPull.mockResolvedValue(0);

      client.cwd = cwd;
      client.setArgv('link', '--non-interactive', '--yes');
      (client as { nonInteractive: boolean }).nonInteractive = true;

      const exitCode = await link(client);
      expect(exitCode).toEqual(0);

      expect(await readJSON(join(cwd, '.vercel/project.json'))).toMatchObject({
        orgId: team.id,
        projectId: project.id,
      });

      (client as { nonInteractive: boolean }).nonInteractive = false;
    });

    it('links without prompting when --team is provided explicitly', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      const [team] = useTeams('team_dummy') as Team[];
      createTeam(); // second team; explicit --team disambiguates
      const { project } = useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();
      mockPull.mockResolvedValue(0);

      client.config.currentTeam = team.id;
      client.cwd = cwd;
      client.setArgv('link', '--team', team.slug, '--non-interactive', '--yes');
      (client as { nonInteractive: boolean }).nonInteractive = true;

      const exitCode = await link(client);
      expect(exitCode).toEqual(0);

      expect(client.stderr.getFullOutput()).not.toContain('Which team?');
      expect(await readJSON(join(cwd, '.vercel/project.json'))).toMatchObject({
        orgId: team.id,
        projectId: project.id,
      });

      (client as { nonInteractive: boolean }).nonInteractive = false;
    });
  });

  describe('--json', () => {
    function useTwoProjects() {
      useUser({ version: 'northstar' });
      const [team] = useTeams('team_dummy') as Team[];
      useProject({ ...defaultProject, id: 'one', name: 'one' });
      useProject({ ...defaultProject, id: 'two', name: 'two' });
      useUnknownProject();
      return team;
    }

    it('returns the link without printing human output', async () => {
      const cwd = setupTmpDir();
      const team = useTwoProjects();

      client.cwd = cwd;
      client.setArgv('link', '--project', 'one', '--yes', '--json');
      const exitCode = await link(client);

      expect(exitCode).toEqual(0);
      expect(readJsonResult(client)).toEqual({
        link: {
          teamId: team.id,
          projectId: 'one',
          projectName: 'one',
          directory: cwd,
        },
        outcome: 'linked',
        projectCreated: false,
        previousProjectId: null,
        next: [
          {
            command: 'vercel project inspect one',
            argv: ['vercel', 'project', 'inspect', 'one'],
            when: 'Inspect the project',
          },
        ],
      });
      expect(await readJSON(join(cwd, '.vercel/project.json'))).toMatchObject({
        orgId: team.id,
        projectId: 'one',
      });
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'flag:yes', value: 'TRUE' },
        { key: 'option:project', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
      ]);
    });

    it('writes the missing-team error to stderr when the team is ambiguous', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      createTeam();
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('link', '--yes', '--json');
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => {
        throw new Error(`process.exit(${code})`);
      });
      try {
        await expect(link(client)).rejects.toThrow('process.exit(');
      } finally {
        exitSpy.mockRestore();
      }

      expect(readJsonError(client)).toMatchObject({
        status: 'action_required',
        reason: 'missing_scope',
      });
      expect(await pathExists(join(cwd, '.vercel/project.json'))).toBe(false);
    });

    it('writes an error document when linking fails', async () => {
      useUser({ version: 'northstar' });
      client.scenario.get('/v1/teams', (_req, res) => {
        res.status(400).json({
          error: { code: 'TEAM_DELETED', message: 'The team was deleted.' },
        });
      });

      client.cwd = setupTmpDir();
      client.setArgv('link', '--yes', '--json');
      const exitCode = await link(client);

      expect(exitCode).toEqual(1);
      expect(readJsonError(client)).toMatchObject({
        status: 'error',
        reason: 'command_failed',
        message: expect.stringContaining('The team was deleted.'),
      });
    });
  });

  describe('VERCEL_ORG_ID and VERCEL_PROJECT_ID', () => {
    it('links to the env pair without prompting, --yes, or --scope', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      const [team] = useTeams('team_dummy') as Team[];
      createTeam(); // multiple teams; the env pair disambiguates
      const { project } = useProject({
        ...defaultProject,
        id: 'prj_env123',
        name: 'env-project',
      });
      useUnknownProject();
      mockPull.mockResolvedValue(0);

      // A pre-existing link stays untouched; the env pair governs.
      const existingLink = { orgId: 'org_before', projectId: 'proj_before' };
      await mkdirp(join(cwd, '.vercel'));
      await writeJSON(join(cwd, '.vercel/project.json'), existingLink);

      process.env.VERCEL_ORG_ID = team.id;
      process.env.VERCEL_PROJECT_ID = 'prj_env123';
      client.cwd = cwd;
      client.setArgv('link', '--non-interactive');
      (client as { nonInteractive: boolean }).nonInteractive = true;
      try {
        const exitCode = await link(client);
        expect(exitCode).toEqual(0);
      } finally {
        delete process.env.VERCEL_ORG_ID;
        delete process.env.VERCEL_PROJECT_ID;
        (client as { nonInteractive: boolean }).nonInteractive = false;
      }

      const plainOutput = stripAnsi(client.stderr.getFullOutput());
      expect(plainOutput).not.toContain('Which team?');
      expect(plainOutput).toContain('VERCEL_ORG_ID and VERCEL_PROJECT_ID');
      expect(plainOutput).toContain(`${team.slug}/${project.name}`);
      expectLinkRowsUseExpectedGlyphs(client.stderr.getFullOutput(), [
        'Directory',
        'Source',
        'Linked',
      ]);
      expect(await readJSON(join(cwd, '.vercel/project.json'))).toEqual(
        existingLink
      );
    });

    it('errors when the env pair points to an unknown project', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      const [team] = useTeams('team_dummy') as Team[];
      useUnknownProject();

      process.env.VERCEL_ORG_ID = team.id;
      process.env.VERCEL_PROJECT_ID = 'prj_missing';
      client.cwd = cwd;
      client.setArgv('link', '--non-interactive');
      (client as { nonInteractive: boolean }).nonInteractive = true;

      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => {
        throw new Error(`process.exit(${code})`);
      });
      try {
        await expect(link(client)).rejects.toThrow('process.exit(1)');
      } finally {
        delete process.env.VERCEL_ORG_ID;
        delete process.env.VERCEL_PROJECT_ID;
        (client as { nonInteractive: boolean }).nonInteractive = false;
        exitSpy.mockRestore();
      }

      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        'Project not found'
      );
      expect(await pathExists(join(cwd, '.vercel/project.json'))).toBe(false);
    });
  });

  describe('non-TTY without --non-interactive', () => {
    it('errors instead of guessing the team under --yes with multiple teams', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      const [team] = useTeams('team_dummy') as Team[];
      createTeam(); // second team so choices.length > 1

      client.config.currentTeam = team.id;
      client.cwd = cwd;
      client.stdin.isTTY = false;
      client.setArgv('link', '--yes');

      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => {
        throw new Error(`process.exit(${code})`);
      });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await expect(link(client)).rejects.toThrow('process.exit(1)');

      // Human error on stderr; no JSON payload without --non-interactive.
      expect(logSpy).not.toHaveBeenCalled();
      const plainOutput = stripAnsi(client.stderr.getFullOutput());
      expect(plainOutput).toContain('Multiple teams found');
      expect(plainOutput).toContain('--scope <slug>');
      expect(plainOutput).toContain('teams ls');
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(await pathExists(join(cwd, '.vercel/project.json'))).toBe(false);

      exitSpy.mockRestore();
      logSpy.mockRestore();
    });
  });

  describe('search and prompt cancellation', () => {
    async function setupExistingLink() {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      const [team] = useTeams('team_dummy') as Team[];
      const dir = join(cwd, '.vercel');
      const project = JSON.stringify({ orgId: team.id, projectId: 'prj_old' });
      await mkdirp(dir);
      await writeFile(join(dir, 'project.json'), project);
      await writeFile(join(dir, 'README.txt'), 'original readme');
      client.cwd = cwd;

      return async function expectLinkUnchanged() {
        expect(await readFile(join(dir, 'project.json'), 'utf8')).toBe(project);
        expect(await readFile(join(dir, 'README.txt'), 'utf8')).toBe(
          'original readme'
        );
        expect(mockPull).not.toHaveBeenCalled();
      };
    }

    it.each(['Which team?', 'Which project?', 'Name?', 'Code directory?'])(
      'keeps the existing link when relinking is canceled at "%s"',
      async prompt => {
        const expectLinkUnchanged = await setupExistingLink();
        if (prompt === 'Which team?') {
          createTeam('team_other', 'other', 'Other');
        }
        useUnknownProject();

        const result = link(client);
        if (prompt === 'Name?' || prompt === 'Code directory?') {
          await chooseCreateNewProject();
        }
        if (prompt === 'Code directory?') {
          await expect(client.stderr).toOutput('Name?');
          client.stdin.write('new-project\n');
        }
        await expect(client.stderr).toOutput(prompt);
        client.events.keypress('escape');

        await expect(result).resolves.toEqual(0);
        await expect(client.stderr).toOutput('Canceled.');
        await expectLinkUnchanged();
      }
    );

    it('keeps the existing link when project creation fails', async () => {
      const expectLinkUnchanged = await setupExistingLink();
      client.scenario.post('/:version/projects', (_req, res) => {
        res.status(400).json({
          error: {
            code: 'too_many_projects',
            message: 'Project limit reached',
          },
        });
      });
      useUnknownProject();
      client.setArgv('--yes', '--project', 'new-project');

      await expect(link(client)).resolves.toEqual(1);
      await expect(client.stderr).toOutput('Project limit reached');
      await expectLinkUnchanged();
    });

    it('filters teams by name or slug and cancels with Escape', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      const playground = createTeam(
        'team_playground',
        'internal-playground',
        'Internal Playground'
      );
      let lookupTeamId: string | undefined;
      client.scenario.get('/:version/projects/:projectNameOrId', (req, res) => {
        lookupTeamId = req.query.teamId as string | undefined;
        res.status(404).send();
      });

      client.cwd = cwd;
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput('Which team?');
      client.events.type('playground');
      await expect(client.stderr).toOutput(playground.name);
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('Which project?');
      expect(lookupTeamId).toEqual(playground.id);
      client.events.keypress('escape');

      await expect(exitCodePromise).resolves.toEqual(0);
      await expect(client.stderr).toOutput('Canceled.');
      expect(await pathExists(join(cwd, '.vercel/project.json'))).toBe(false);
    });

    it('cancels from the searchable project picker with Escape', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();

      client.cwd = cwd;
      const exitCodePromise = link(client);

      // Single team auto-selects; no team prompt.
      await expect(client.stderr).toOutput('Search all projects');
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Which project?');
      client.events.keypress('escape');

      await expect(exitCodePromise).resolves.toEqual(0);
      await expect(client.stderr).toOutput('Canceled.');
      expect(await pathExists(join(cwd, '.vercel/project.json'))).toBe(false);
    });

    it('returns to team selection from the project picker', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      createTeam(); // second team so team selection stays interactive
      useUnknownProject();

      client.cwd = cwd;
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput('Which team?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Choose a different team');
      client.events.keypress('down');
      client.events.keypress('down');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('Which team?');
      client.events.keypress('escape');

      await expect(exitCodePromise).resolves.toEqual(0);
      await expect(client.stderr).toOutput('Canceled.');
      expect(await pathExists(join(cwd, '.vercel/project.json'))).toBe(false);
    });

    it('returns to project options from project search', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();

      client.cwd = cwd;
      const exitCodePromise = link(client);

      // Single team auto-selects; no team prompt.
      await expect(client.stderr).toOutput('Search all projects');
      client.events.keypress('down');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('Back to project options');
      client.events.keypress('down');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('Which project?');
      client.events.keypress('escape');

      await expect(exitCodePromise).resolves.toEqual(0);
      await expect(client.stderr).toOutput('Canceled.');
      expect(await pathExists(join(cwd, '.vercel/project.json'))).toBe(false);
    });

    it('shows only the back option when a project search has no matches', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();

      client.cwd = cwd;
      const exitCodePromise = link(client);

      // Single team auto-selects; no team prompt.
      await expect(client.stderr).toOutput('Search all projects');
      client.events.keypress('down');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('Back to project options');
      client.events.type('zzz-no-such-project');
      await expect(client.stderr).toOutput('❯ Back to project options');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('Which project?');
      client.events.keypress('escape');

      await expect(exitCodePromise).resolves.toEqual(0);
      await expect(client.stderr).toOutput('Canceled.');
    });

    it('returns to the project picker from the name prompt with Up', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      useUnknownProject();

      client.cwd = cwd;
      const exitCodePromise = link(client);

      // Single team auto-selects; no team prompt.
      await chooseCreateNewProject();

      await expect(client.stderr).toOutput('Name?');
      expect(client.stderr.getFullOutput()).toContain(
        'Press ↑ to return to project options'
      );
      client.events.keypress('up');

      await expect(client.stderr).toOutput('Which project?');
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Name?');
      client.events.keypress('escape');

      await expect(exitCodePromise).resolves.toEqual(0);
      await expect(client.stderr).toOutput('Canceled.');
      expect(await pathExists(join(cwd, '.vercel/project.json'))).toBe(false);
    });
  });

  describe('new-project name suggestion', () => {
    it('suggests a suffixed name when the folder name is already a project', async () => {
      const cwd = setupTmpDir('name-suffix-taken');
      const folderName = basename(cwd);
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: folderName,
        name: folderName,
      });
      useUnknownProject();

      client.cwd = cwd;
      const exitCodePromise = link(client);

      // Single team auto-selects; no team prompt.
      await expect(client.stderr).toOutput('Which project?');
      // Choices: folder-name match, separator, Search all, Create a new project
      client.events.keypress('down');
      client.events.keypress('down');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('Name?');
      const plainOutput = stripAnsi(client.stderr.getFullOutput());
      // Default must be creatable: `<folder>-<suffix>`, not the taken name.
      expect(plainOutput).toContain(`(${folderName}-`);
      expect(plainOutput).not.toContain(`(${folderName})`);

      client.events.keypress('escape');
      await expect(exitCodePromise).resolves.toEqual(0);
      await expect(client.stderr).toOutput('Canceled.');
      expect(await pathExists(join(cwd, '.vercel/project.json'))).toBe(false);
    });

    it('keeps the plain folder name when it is available', async () => {
      const cwd = setupTmpDir('name-suffix-free');
      const folderName = basename(cwd);
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      useUnknownProject();

      client.cwd = cwd;
      const exitCodePromise = link(client);

      // Single team auto-selects; no team prompt.
      await chooseCreateNewProject();

      await expect(client.stderr).toOutput('Name?');
      const plainOutput = stripAnsi(client.stderr.getFullOutput());
      expect(plainOutput).toContain(`(${folderName})`);

      client.events.keypress('escape');
      await expect(exitCodePromise).resolves.toEqual(0);
      await expect(client.stderr).toOutput('Canceled.');
    });
  });

  describe('--confirm', () => {
    it('should track use of `--confirm` flag', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('--confirm');
      (client as { nonInteractive: boolean }).nonInteractive = false;
      const exitCode = await link(client);
      expect(exitCode, 'exit code for "link"').toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:confirm',
          value: 'TRUE',
        },
      ]);
    });
  });

  it('skips the Directory row when this run already showed it', async () => {
    useUser({ version: 'northstar' });
    const cwd = setupTmpDir();
    const [team] = useTeams('team_dummy') as Team[];
    const { project } = useProject({
      ...defaultProject,
      id: basename(cwd),
      name: basename(cwd),
    });
    useUnknownProject();

    client.cwd = cwd;
    // Set by bare `vercel`'s question, which printed the row first.
    client.shownDirectory = cwd;
    const exitCodePromise = link(client);

    await expect(client.stderr).toOutput('Which project?');
    client.stdin.write('\n');
    await expect(client.stderr).toOutput(
      `✓ Linked          ${team.slug}/${project.name}`
    );
    expect(await exitCodePromise).toEqual(0);
    expect(stripAnsi(client.stderr.getFullOutput())).not.toMatch(
      /^\s*Directory\s/m
    );
  });

  it('should prompt for link', async () => {
    useUser({ version: 'northstar' });
    const cwd = setupTmpDir();
    const [team] = useTeams('team_dummy') as Team[];
    const { project } = useProject({
      ...defaultProject,
      id: basename(cwd),
      name: basename(cwd),
    });
    useUnknownProject();

    client.cwd = cwd;
    const exitCodePromise = link(client);

    await expect(client.stderr).toOutput('Directory');
    // Single team auto-selects: aligned `Team` row instead of a prompt.
    await expect(client.stderr).toOutput('Which project?');
    expect(client.stderr.getFullOutput()).toContain('Search all projects');
    expect(client.stderr.getFullOutput()).toContain('Create a new project');
    expect(client.stderr.getFullOutput()).toContain(
      `${project.name} (folder name)`
    );
    client.stdin.write('\n');

    await expect(client.stderr).toOutput(
      `✓ Linked          ${team.slug}/${project.name}`
    );
    expect(stripAnsi(client.stderr.getFullOutput())).not.toMatch(
      /^\s{0,2}Config\s+\.vercel\/project\.json/m
    );

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "link"').toEqual(0);
    const plainOutput = stripAnsi(client.stderr.getFullOutput());
    expect(plainOutput).not.toContain('Which team?');
    expect(plainOutput.indexOf('Directory')).toBeLessThan(
      plainOutput.indexOf(`Team            ${team.slug}`)
    );
    expect(plainOutput.indexOf(`Team            ${team.slug}`)).toBeLessThan(
      plainOutput.indexOf('Searching for existing projects')
    );
    expect(plainOutput.indexOf('Searching for existing projects')).toBeLessThan(
      plainOutput.indexOf('Which project?')
    );
    expect(plainOutput).not.toContain(
      'Pull development environment variables into .env.local?'
    );
    expectLinkRowsUseExpectedGlyphs(client.stderr.getFullOutput(), [
      'Directory',
      'Linked',
    ]);

    const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
    expect(projectJson.orgId).toEqual(team.id);
    expect(projectJson.projectId).toEqual(project.id);
    expect(projectJson.projectName).toEqual(project.name);
    expect(client.stderr.getFullOutput()).not.toContain(
      'Would you like to pull environment variables now?'
    );
  });

  it('uses an explicit scope without prompting for a team', async () => {
    useUser({ version: 'northstar' });
    const cwd = setupTmpDir();
    const [team] = useTeams('team_dummy') as Team[];
    const { project } = useProject({
      ...defaultProject,
      id: basename(cwd),
      name: basename(cwd),
    });
    useUnknownProject();

    client.config.currentTeam = team.id;
    client.cwd = cwd;
    client.setArgv('--scope', team.slug, '--project', project.name!);
    const exitCodePromise = link(client);

    await expect(client.stderr).toOutput('Directory');
    await expect(client.stderr).toOutput('Found existing project');
    expect(client.stderr.getFullOutput()).not.toContain('Which team?');
    await expect(client.stderr).toOutput('Link directory to project?');
    client.stdin.write('y\n');

    await expect(exitCodePromise).resolves.toEqual(0);
    expect(await readJSON(join(cwd, '.vercel/project.json'))).toMatchObject({
      orgId: team.id,
      projectId: project.id,
    });
  });

  it('should create new Project', async () => {
    const user = useUser();
    const cwd = setupUnitFixture('commands/build/monorepo');
    await remove(join(cwd, '.vercel'));
    useTeams('team_dummy');
    useUnknownProject();

    client.cwd = cwd;
    const exitCodePromise = link(client);

    await expect(client.stderr).toOutput('Directory');
    await expect(client.stderr).toOutput('Which team?');
    client.stdin.write('\n');

    await chooseCreateNewProject();

    await expect(client.stderr).toOutput('Name?');
    client.stdin.write('awesome-app\n');

    await expect(client.stderr).toOutput('Code directory? ./');
    client.stdin.write('apps/nextjs\n');

    await expect(client.stderr).toOutput('Detected Next.js');
    await expect(client.stderr).toOutput('Customize settings?');
    client.stdin.write('\n');

    await expect(client.stderr).toOutput(
      `✓ Created         ${user.username}/awesome-app`
    );

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "link"').toEqual(0);

    // Anti-regression: old "Set up and deploy <path>?" confirm prompt is gone.
    // Setup state is an aligned Directory row, not a prompt/status sentence.
    const fullOutput = client.stderr.getFullOutput();
    const plainOutput = stripAnsi(fullOutput);
    expect(plainOutput.indexOf('Directory')).toBeLessThan(
      plainOutput.indexOf('Which team?')
    );
    expect(plainOutput.indexOf('Which team?')).toBeLessThan(
      plainOutput.indexOf('Searching for existing projects')
    );
    expect(plainOutput).toMatch(
      /Code directory\?.*\n\n\s{0,2}Detected Next\.js/
    );
    expect(plainOutput).toMatch(/Customize settings\?.*\n\n✓ Created\s+/);
    expect(plainOutput).not.toContain('Customize advanced settings?');
    // Old: `Set up and deploy "${path}"?`
    expect(fullOutput).not.toMatch(/Set up and deploy "[^"]+"\?/);
    // Old inquirer prefix: `? Set up and deploy ...`
    expect(fullOutput).not.toMatch(/\? Set up and deploy/);
    expect(stripAnsi(fullOutput)).not.toMatch(/^\s*Set up ["“]/m);
    // Anti-regression: "Which scope" was renamed to "Which team".
    expect(fullOutput).not.toContain(
      'Which scope should contain your project?'
    );
    // Anti-regression: "What's your project's name?" was renamed to "Name?".
    // Use regex to match both straight ' and curly ’ apostrophes (source on main uses curly).
    expect(fullOutput).not.toMatch(/What.s your project.s name\?/);
    expect(fullOutput).not.toContain(
      'In which directory is your code located?'
    );
    expect(fullOutput).not.toContain(
      'Do you want to change additional project settings?'
    );
    expect(fullOutput).not.toContain(
      'Would you like to pull environment variables now?'
    );
    expect(fullOutput).not.toContain('Link to existing project?');
    expect(fullOutput).not.toContain('Link to different existing project?');
    expect(fullOutput).not.toContain(
      `✓ Linked          ${user.username}/awesome-app`
    );
    expectLinkRowsUseExpectedGlyphs(fullOutput, ['Directory', 'Created']);
  });

  it('should write vercel.json for inferred multi-service layouts', async () => {
    useUser();
    const cwd = setupTmpDir();
    useTeams('team_dummy');
    useUnknownProject();

    await writeJSON(join(cwd, 'package.json'), {
      dependencies: {
        next: 'latest',
      },
    });
    await mkdirp(join(cwd, 'services/api'));
    await writeFile(join(cwd, 'services/api/requirements.txt'), 'fastapi\n');
    await writeFile(
      join(cwd, 'services/api/index.py'),
      'from fastapi import FastAPI\napp = FastAPI()\n'
    );

    client.cwd = cwd;
    const exitCodePromise = link(client);

    await expect(client.stderr).toOutput('Directory');
    await expect(client.stderr).toOutput('Which team?');
    client.stdin.write('\n');

    await chooseCreateNewProject();

    await expect(client.stderr).toOutput('Name?');
    client.stdin.write('multi-service-app\n');

    await expect(client.stderr).toOutput(
      'Multiple services were detected. How would you like to set up this project?'
    );
    expect(client.stderr.getFullOutput()).toContain(
      'Set up project with all detected services: "frontend" + "api"'
    );
    expect(client.stderr.getFullOutput()).toContain(
      'Set up project with "frontend"'
    );
    expect(client.stderr.getFullOutput()).toContain(
      'Set up project with "api"'
    );
    client.stdin.write('\n');

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "link"').toEqual(0);

    expect(await readJSON(join(cwd, 'vercel.json'))).toMatchObject({
      services: {
        frontend: {
          root: '.',
          framework: 'nextjs',
        },
        api: {
          root: 'services/api',
          entrypoint: 'index:app',
        },
      },
    });

    const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
    const project = await getProjectByNameOrId(client, projectJson.projectId);
    if (project instanceof ProjectNotFound) {
      throw project;
    }
    expect(project.framework).toEqual('services');
  });

  it('should list configured daemons alongside configured services', async () => {
    useUser();
    const cwd = setupTmpDir();
    useTeams('team_dummy');
    useUnknownProject();

    await mkdirp(join(cwd, 'frontend'));
    await writeJSON(join(cwd, 'frontend/package.json'), {
      dependencies: { next: 'latest' },
    });
    await mkdirp(join(cwd, 'api'));
    await writeFile(join(cwd, 'api/requirements.txt'), 'fastapi\n');
    await writeFile(
      join(cwd, 'api/index.py'),
      'from fastapi import FastAPI\napp = FastAPI()\n'
    );
    await mkdirp(join(cwd, 'worker'));
    await writeFile(join(cwd, 'worker/Dockerfile'), 'FROM alpine\n');
    await writeJSON(join(cwd, 'vercel.json'), {
      services: {
        frontend: { root: 'frontend/', framework: 'nextjs' },
        api: { root: 'api/', entrypoint: 'index:app' },
      },
      rewrites: [{ source: '/(.*)', destination: { service: 'frontend' } }],
      daemons: {
        worker: {
          root: 'worker/',
          entrypoint: 'Dockerfile',
          replicas: { iad1: 1 },
          resources: { requests: { memory: '1Gi' } },
        },
      },
    });

    client.cwd = cwd;
    const exitCodePromise = link(client);

    await expect(client.stderr).toOutput('Directory');
    await expect(client.stderr).toOutput('Which team?');
    client.stdin.write('\n');

    await chooseCreateNewProject();

    await expect(client.stderr).toOutput('Name?');
    client.stdin.write('services-with-daemons\n');

    await expect(client.stderr).toOutput(
      'Services and daemons are configured via vercel.json.'
    );

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "link"').toEqual(0);

    const stderr = client.stderr.getFullOutput();
    const servicesAt = stderr.indexOf('Detected services:');
    const daemonsAt = stderr.indexOf('\nDetected daemons:');
    expect(servicesAt).toBeGreaterThan(-1);
    expect(daemonsAt).toBeGreaterThan(servicesAt);
    expect(stderr.slice(servicesAt, daemonsAt)).not.toContain('worker');
    expect(stderr.slice(daemonsAt)).toMatch(/• worker\s+\[Dockerfile\]/);
    expect(stderr).not.toContain('Detected services and daemons:');
    expect(stderr).not.toContain('Services are configured via vercel.json.');

    // The two sections share a name-column width, so brackets line up.
    const lines = stripAnsi(stderr).split('\n');
    const bracketColumn = (name: string) =>
      lines.find(line => line.includes(`• ${name} `))?.indexOf('[');
    expect(bracketColumn('frontend')).toBeGreaterThan(0);
    expect(bracketColumn('worker')).toBe(bracketColumn('frontend'));
  });

  it('should continue with framework detection when root inferred services are declined', async () => {
    useUser();
    const cwd = setupTmpDir();
    useTeams('team_dummy');
    useUnknownProject();

    await writeJSON(join(cwd, 'package.json'), {
      dependencies: {
        next: 'latest',
      },
    });
    await mkdirp(join(cwd, 'services/api'));
    await writeFile(join(cwd, 'services/api/requirements.txt'), 'fastapi\n');
    await writeFile(
      join(cwd, 'services/api/index.py'),
      'from fastapi import FastAPI\napp = FastAPI()\n'
    );

    client.cwd = cwd;
    const exitCodePromise = link(client);

    await expect(client.stderr).toOutput('Directory');
    await expect(client.stderr).toOutput('Which team?');
    client.stdin.write('\n');

    await chooseCreateNewProject();

    await expect(client.stderr).toOutput('Name?');
    client.stdin.write('declined-multi-service-app\n');

    await expect(client.stderr).toOutput(
      'Multiple services were detected. How would you like to set up this project?'
    );
    expect(client.stderr.getFullOutput()).toContain(
      'Set up project with "frontend"'
    );
    client.stdin.write('\x1B[B\n');

    await expect(client.stderr).toOutput('Detected Next.js');
    await expect(client.stderr).toOutput('Customize settings?');
    client.stdin.write('\n');

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "link"').toEqual(0);

    expect(await pathExists(join(cwd, 'vercel.json'))).toBe(false);
    expect(client.stderr.getFullOutput()).not.toContain('Code directory?');

    const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
    const project = await getProjectByNameOrId(client, projectJson.projectId);
    if (project instanceof ProjectNotFound) {
      throw project;
    }
    expect(project.framework).toEqual('nextjs');
  });

  it('should continue with the selected nested web service when single-app is chosen', async () => {
    useUser();
    const cwd = setupTmpDir();
    useTeams('team_dummy');
    useUnknownProject();

    await writeJSON(join(cwd, 'package.json'), {
      dependencies: {
        next: 'latest',
      },
    });
    await mkdirp(join(cwd, 'services/api'));
    await writeFile(join(cwd, 'services/api/requirements.txt'), 'fastapi\n');
    await writeFile(
      join(cwd, 'services/api/index.py'),
      'from fastapi import FastAPI\napp = FastAPI()\n'
    );

    client.cwd = cwd;
    const exitCodePromise = link(client);

    await expect(client.stderr).toOutput('Directory');
    await expect(client.stderr).toOutput('Which team?');
    client.stdin.write('\n');

    await chooseCreateNewProject();

    await expect(client.stderr).toOutput('Name?');
    client.stdin.write('single-fastapi-app\n');

    await expect(client.stderr).toOutput(
      'Multiple services were detected. How would you like to set up this project?'
    );
    expect(client.stderr.getFullOutput()).toContain(
      'Set up project with "api"'
    );
    client.stdin.write('\x1B[B\x1B[B\n');

    await expect(client.stderr).toOutput('Detected FastAPI');
    await expect(client.stderr).toOutput('Customize settings?');
    client.stdin.write('\n');

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "link"').toEqual(0);

    expect(await pathExists(join(cwd, 'vercel.json'))).toBe(false);
    expect(client.stderr.getFullOutput()).not.toContain('Code directory?');

    const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
    const project = await getProjectByNameOrId(client, projectJson.projectId);
    if (project instanceof ProjectNotFound) {
      throw project;
    }
    expect(project.framework).toEqual('fastapi');
    expect(project.rootDirectory).toEqual('services/api');
  });

  it('should allow choosing a different project directory before deploying detected services', async () => {
    useUser();
    const cwd = setupTmpDir();
    useTeams('team_dummy');
    useUnknownProject();

    await writeJSON(join(cwd, 'package.json'), {
      dependencies: {
        next: 'latest',
      },
    });
    await mkdirp(join(cwd, 'services/root-api'));
    await writeFile(
      join(cwd, 'services/root-api/requirements.txt'),
      'fastapi\n'
    );
    await writeFile(
      join(cwd, 'services/root-api/index.py'),
      'from fastapi import FastAPI\napp = FastAPI()\n'
    );

    await mkdirp(join(cwd, 'apps/web/services/api'));
    await writeJSON(join(cwd, 'apps/web/package.json'), {
      dependencies: {
        next: 'latest',
      },
    });
    await writeFile(
      join(cwd, 'apps/web/services/api/requirements.txt'),
      'fastapi\n'
    );
    await writeFile(
      join(cwd, 'apps/web/services/api/index.py'),
      'from fastapi import FastAPI\napp = FastAPI()\n'
    );

    client.cwd = cwd;
    const exitCodePromise = link(client);

    await expect(client.stderr).toOutput('Directory');
    await expect(client.stderr).toOutput('Which team?');
    client.stdin.write('\n');

    await chooseCreateNewProject();

    await expect(client.stderr).toOutput('Name?');
    client.stdin.write('selected-directory-multi-service-app\n');

    await expect(client.stderr).toOutput(
      'Multiple services were detected. How would you like to set up this project?'
    );
    expect(client.stderr.getFullOutput()).toContain(
      'Choose a different root directory'
    );
    client.stdin.write('\x1B[B\x1B[B\x1B[B\n');

    await expect(client.stderr).toOutput('Code directory? ./');
    client.stdin.write('apps/web\n');

    await expect(client.stderr).toOutput(
      'Multiple services were detected. How would you like to set up this project?'
    );
    client.stdin.write('\n');

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "link"').toEqual(0);

    expect(await readJSON(join(cwd, 'apps/web/vercel.json'))).toMatchObject({
      services: {
        frontend: {
          root: '.',
          framework: 'nextjs',
        },
        api: {
          root: 'services/api',
          entrypoint: 'index:app',
        },
      },
    });
    expect(await pathExists(join(cwd, 'vercel.json'))).toBe(false);

    const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
    const project = await getProjectByNameOrId(client, projectJson.projectId);
    if (project instanceof ProjectNotFound) {
      throw project;
    }
    expect(project.framework).toEqual('services');
    expect(project.rootDirectory).toEqual('apps/web');
  });

  it('should write vercel.json for inferred multi-service layouts in the selected root directory', async () => {
    useUser();
    const cwd = setupTmpDir();
    useTeams('team_dummy');
    useUnknownProject();

    await mkdirp(join(cwd, 'apps/web/services/api'));
    // `pnpm-workspace.yaml` marks the repo root as a workspace, which is what
    // triggers the "Code directory?" prompt under
    // the standard (no-inferred-services) flow.
    await writeFile(
      join(cwd, 'pnpm-workspace.yaml'),
      "packages:\n  - 'apps/*'\n"
    );
    await writeJSON(join(cwd, 'apps/web/package.json'), {
      dependencies: {
        next: 'latest',
      },
    });
    await writeFile(
      join(cwd, 'apps/web/services/api/requirements.txt'),
      'fastapi\n'
    );
    await writeFile(
      join(cwd, 'apps/web/services/api/index.py'),
      'from fastapi import FastAPI\napp = FastAPI()\n'
    );

    client.cwd = cwd;
    const exitCodePromise = link(client);

    await expect(client.stderr).toOutput('Directory');
    await expect(client.stderr).toOutput('Which team?');
    client.stdin.write('\n');

    await chooseCreateNewProject();

    await expect(client.stderr).toOutput('Name?');
    client.stdin.write('nested-multi-service-app\n');

    await expect(client.stderr).toOutput('Code directory? ./');
    client.stdin.write('apps/web\n');

    await expect(client.stderr).toOutput(
      'Multiple services were detected. How would you like to set up this project?'
    );
    client.stdin.write('\n');

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "link"').toEqual(0);

    expect(await readJSON(join(cwd, 'apps/web/vercel.json'))).toMatchObject({
      services: {
        frontend: {
          root: '.',
          framework: 'nextjs',
        },
        api: {
          root: 'services/api',
          entrypoint: 'index:app',
        },
      },
    });
    expect(await pathExists(join(cwd, 'vercel.json'))).toBe(false);

    const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
    const project = await getProjectByNameOrId(client, projectJson.projectId);
    if (project instanceof ProjectNotFound) {
      throw project;
    }
    expect(project.framework).toEqual('services');
    expect(project.rootDirectory).toEqual('apps/web');
  });

  it('should continue link when selected root vercel.json is invalid', async () => {
    useUser();
    const cwd = setupTmpDir();
    useTeams('team_dummy');
    useUnknownProject();

    await mkdirp(join(cwd, 'apps/web'));
    // `pnpm-workspace.yaml` marks the repo root as a workspace, which is what
    // triggers the "Code directory?" prompt under
    // the standard (no-inferred-services) flow.
    await writeFile(
      join(cwd, 'pnpm-workspace.yaml'),
      "packages:\n  - 'apps/*'\n"
    );
    await writeFile(join(cwd, 'apps/web/vercel.json'), '{\n');

    client.cwd = cwd;
    const exitCodePromise = link(client);

    await expect(client.stderr).toOutput('Directory');
    await expect(client.stderr).toOutput('Which team?');
    client.stdin.write('\n');

    await chooseCreateNewProject();

    await expect(client.stderr).toOutput('Name?');
    client.stdin.write('invalid-selected-root-config-app\n');

    await expect(client.stderr).toOutput('Code directory? ./');
    client.stdin.write('apps/web\n');

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "link"').toEqual(0);

    const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
    const project = await getProjectByNameOrId(client, projectJson.projectId);
    if (project instanceof ProjectNotFound) {
      throw project;
    }
    expect(project.framework).toEqual('services');
    expect(project.rootDirectory).toEqual('apps/web');
  });

  it('creates a missing --project name and detects the framework in the code directory', async () => {
    const user = useUser();
    const cwd = setupUnitFixture('commands/build/monorepo');
    await remove(join(cwd, '.vercel'));
    useTeams('team_dummy');
    useUnknownProject();

    client.cwd = cwd;
    client.setArgv('--project', 'awesome-app');
    const exitCodePromise = link(client);

    await expect(client.stderr).toOutput('Which team?');
    client.stdin.write('\n');

    // An explicit name skips the project picker. The older create-or-link
    // decision shows instead.
    await expect(client.stderr).toOutput('Project?');
    client.stdin.write('\n');

    await expect(client.stderr).toOutput('Name?');
    client.stdin.write('\n');

    await expect(client.stderr).toOutput('Code directory? ./');
    client.stdin.write('apps/nextjs\n');

    await expect(client.stderr).toOutput('Detected Next.js');
    await expect(client.stderr).toOutput('Customize settings?');
    client.stdin.write('\n');

    await expect(client.stderr).toOutput(
      `✓ Created         ${user.username}/awesome-app`
    );
    expect(await exitCodePromise).toEqual(0);
    expect(stripAnsi(client.stderr.getFullOutput())).not.toContain(
      'Which project?'
    );
  });

  it('creates a project without framework detection when vercel.json has `builds`', async () => {
    const user = useUser();
    const cwd = setupTmpDir();
    useTeams('team_dummy');
    useUnknownProject();

    await writeFile(join(cwd, 'index.html'), 'Hello');
    await writeJSON(join(cwd, 'vercel.json'), {
      builds: [{ src: '*.html', use: '@vercel/static' }],
    });

    client.cwd = cwd;
    const exitCodePromise = link(client);

    await expect(client.stderr).toOutput('Which team?');
    client.stdin.write('\n');

    await chooseCreateNewProject();

    await expect(client.stderr).toOutput('Name?');
    client.stdin.write('legacy-builds-app\n');

    await expect(client.stderr).toOutput('Code directory? ./');
    client.stdin.write('\n');

    await expect(client.stderr).toOutput(
      `✓ Created         ${user.username}/legacy-builds-app`
    );
    expect(await exitCodePromise).toEqual(0);

    // `builds` owns the build, so link does not detect a framework or offer
    // the project settings.
    const output = stripAnsi(client.stderr.getFullOutput());
    expect(output).not.toContain('Detected');
    expect(output).not.toContain('Customize settings?');

    expect(await readFile(join(cwd, '.gitignore'), 'utf8')).toBe(
      `.vercel${EOL}`
    );
    expect(await readJSON(join(cwd, '.vercel/project.json'))).toMatchObject({
      projectName: 'legacy-builds-app',
    });
    expect(await pathExists(join(cwd, '.vercel/README.txt'))).toBe(true);
  });

  it('should warn when inferred services are blocked by builds config', async () => {
    useUser();
    const cwd = setupTmpDir();
    useTeams('team_dummy');
    useUnknownProject();

    await writeJSON(join(cwd, 'package.json'), {
      dependencies: {
        next: 'latest',
      },
    });
    await writeJSON(join(cwd, 'vercel.json'), {
      builds: [{ src: 'package.json', use: '@vercel/next' }],
    });
    await mkdirp(join(cwd, 'services/api'));
    await writeFile(join(cwd, 'services/api/requirements.txt'), 'fastapi\n');
    await writeFile(
      join(cwd, 'services/api/index.py'),
      'from fastapi import FastAPI\napp = FastAPI()\n'
    );

    client.cwd = cwd;
    const exitCodePromise = link(client);

    await expect(client.stderr).toOutput('Directory');
    await expect(client.stderr).toOutput('Which team?');
    client.stdin.write('\n');

    await chooseCreateNewProject();

    await expect(client.stderr).toOutput('Name?');
    client.stdin.write('services-with-builds\n');

    await expect(client.stderr).toOutput(
      'Multiple services were detected, but your existing project config uses `builds`. To deploy multiple services in one project, see Services (https://vercel.com/docs/services).'
    );

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "link"').toEqual(0);
    expect(client.stderr.getFullOutput()).not.toContain('Detected services:');
    expect(client.stderr.getFullOutput()).not.toContain(
      'Services are configured via vercel.json.'
    );
    expect(client.stderr.getFullOutput()).not.toContain(
      'Multiple services were detected. How would you like to set up this project?'
    );
  });

  it('should allow overwriting existing link', async () => {
    const cwd = setupTmpDir();
    useUser({ version: 'northstar' });
    const [team] = useTeams('team_dummy') as Team[];
    const { project: proj1 } = useProject({
      ...defaultProject,
      id: 'one',
      name: 'one',
    });
    const { project: proj2 } = useProject({
      ...defaultProject,
      id: 'two',
      name: 'two',
    });
    useUnknownProject();

    client.cwd = cwd;
    client.setArgv('--project', proj1.name!, '--yes');
    const exitCodeLink1 = await link(client);
    expect(exitCodeLink1, 'exit code for "link"').toEqual(0);

    let projectJson = await readJSON(join(cwd, '.vercel/project.json'));
    expect(projectJson.orgId).toEqual(team.id);
    expect(projectJson.projectId).toEqual(proj1.id);
    expect(projectJson.projectName).toEqual(proj1.name);

    client.setArgv('--project', proj2.name!, '--yes');
    const exitCodeLink2 = await link(client);
    expect(exitCodeLink2, 'exit code for "link"').toEqual(0);

    projectJson = await readJSON(join(cwd, '.vercel/project.json'));
    expect(projectJson.orgId).toEqual(team.id);
    expect(projectJson.projectId).toEqual(proj2.id);
    expect(projectJson.projectName).toEqual(proj2.name);
  });

  it('rewrites the link when relinking the same project', async () => {
    const cwd = setupTmpDir();
    useUser({ version: 'northstar' });
    const [team] = useTeams('team_dummy') as Team[];
    const { project } = useProject({
      ...defaultProject,
      id: 'one',
      name: 'one',
    });
    useUnknownProject();

    client.cwd = cwd;
    client.setArgv('--project', project.name!, '--yes');
    expect(await link(client), 'exit code for first "link"').toEqual(0);

    client.setArgv('--project', project.name!, '--yes');
    expect(await link(client), 'exit code for relink').toEqual(0);

    // Both runs print a Linked row.
    const plain = stripAnsi(client.stderr.getFullOutput());
    expect(plain.match(/^✓ Linked {10}/gm)).toHaveLength(2);
    const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
    expect(projectJson).toMatchObject({
      orgId: team.id,
      projectId: project.id,
    });
    expect(await pathExists(join(cwd, '.vercel/README.txt'))).toBe(true);
  });

  it('should track use of deprecated `cwd` positional argument', async () => {
    useUser({ version: 'northstar' });
    const cwd = setupTmpDir();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: basename(cwd),
      name: basename(cwd),
    });
    useUnknownProject();

    client.setArgv('link', cwd, '--yes');
    const exitCodePromise = link(client);
    await expect(client.stderr).toOutput(
      `The \`vc link <directory>\` syntax is deprecated, please use \`vc link --cwd ${cwd}\` instead`
    );

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "link"').toEqual(0);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'flag:yes',
        value: 'TRUE',
      },
      {
        key: 'argument:cwd',
        value: '[REDACTED]',
      },
    ]);
  });

  describe('repo.json interaction', () => {
    it('should not prompt to select a repo-linked project during `vc link`', async () => {
      useUser({ version: 'northstar' });
      const repoRoot = setupTmpDir();
      const cwd = join(repoRoot, 'apps', 'docs');

      // Create a repo.json that would normally cause the repo-link resolver
      // to prompt ("Please select a Project:") due to ambiguous matches.
      await mkdirp(join(repoRoot, '.vercel'));
      await writeJSON(join(repoRoot, '.vercel/repo.json'), {
        remoteName: 'origin',
        projects: [
          {
            id: 'repo-proj-1',
            name: 'repo-proj-1',
            directory: '.',
            orgId: 'team_dummy',
          },
          {
            id: 'repo-proj-2',
            name: 'repo-proj-2',
            directory: '.',
            orgId: 'team_dummy',
          },
        ],
      });

      await mkdirp(cwd);

      const [team] = useTeams('team_dummy') as Team[];
      const { project } = useProject({
        ...defaultProject,
        id: 'docs-project-id',
        name: 'docs',
      });
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv();

      const originalSelect = client.input.select.bind(client.input);
      const toCancelablePromise = <T>(value: T) => {
        // Inquirer prompts return a `CancelablePromise`. For this test we sometimes
        // need to short-circuit a prompt while still matching the return type.
        const p = Promise.resolve(value) as any;
        p.cancel = () => {};
        return p as ReturnType<typeof originalSelect>;
      };
      let sawRepoProjectSelector = false;
      const selectSpy = vi.spyOn(client.input, 'select').mockImplementation(((
        opts: any
      ) => {
        if (opts?.message === 'Please select a Project:') {
          sawRepoProjectSelector = true;
          return toCancelablePromise(opts.choices[0].value);
        }
        return originalSelect(opts);
      }) as typeof client.input.select);

      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput('Directory');
      // Single team auto-selects; no team prompt.
      await expect(client.stderr).toOutput('Search all projects');
      client.stdin.write('\n');

      await expect(client.stderr).toOutput(
        `✓ Linked          ${team.slug}/${project.name}`
      );

      const exitCode = await exitCodePromise;
      selectSpy.mockRestore();

      expect(exitCode).toEqual(0);
      expectLinkRowsUseExpectedGlyphs(client.stderr.getFullOutput(), [
        'Directory',
        'Linked',
      ]);
      expect(sawRepoProjectSelector).toBe(false);
      expect(client.stderr.getFullOutput()).not.toContain(
        'Please select a Project:'
      );
    });
  });

  // `vercel link` deletes the old link files before it links again.
  it('should not delete or write link files through a symlinked .vercel directory', async () => {
    useUser({ version: 'northstar' });
    const cwd = setupTmpDir();
    const outside = setupTmpDir('outside-vercel');
    useTeams('team_dummy');
    const { project } = useProject({
      ...defaultProject,
      id: basename(cwd),
      name: basename(cwd),
    });
    useUnknownProject();
    await writeFile(join(outside, 'project.json'), '{"keep":true}');
    await writeFile(join(outside, 'README.txt'), 'keep');
    await symlink(outside, join(cwd, '.vercel'));

    client.cwd = cwd;
    client.setArgv('--project', project.name!, '--yes');

    await expect(link(client)).rejects.toThrow(/symbolic link/);

    expect(await readFile(join(outside, 'project.json'), 'utf8')).toBe(
      '{"keep":true}'
    );
    expect(await readFile(join(outside, 'README.txt'), 'utf8')).toBe('keep');
    expect(mockPull).not.toHaveBeenCalled();
  });

  describe('OIDC token refresh', () => {
    it('does not prompt before refreshing OIDC', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();
      const [team] = useTeams('team_dummy') as Team[];
      const { project } = useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('--project', project.name!);
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput('Directory');
      // Single team auto-selects; no team prompt.
      await expect(client.stderr).toOutput('Link directory to project?');
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput(
        `✓ Linked          ${team.slug}/${project.name}`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(0);

      expect(client.stderr.getFullOutput()).not.toContain(
        'Pull development environment variables into .env.local?'
      );
      expect(mockPull).toHaveBeenCalledWith(
        expect.objectContaining({ cwd }),
        ['--yes'],
        'vercel-cli:link',
        { oidcTokenOnly: true }
      );
    });

    it('should handle env pull failure gracefully', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();
      const [team] = useTeams('team_dummy') as Team[];
      const { project } = useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();

      // Mock env pull to fail
      mockPull.mockResolvedValue(1);

      client.cwd = cwd;
      client.setArgv('--project', project.name!);
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput('Directory');
      // Single team auto-selects; no team prompt.
      await expect(client.stderr).toOutput('Link directory to project?');
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput(
        `✓ Linked          ${team.slug}/${project.name}`
      );

      await expect(client.stderr).toOutput(
        'Linked project, but failed to refresh VERCEL_OIDC_TOKEN in .env.local.'
      );

      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(0); // Link should still succeed even if env pull fails

      expect(mockPull).toHaveBeenCalledWith(
        expect.objectContaining({ cwd }),
        ['--yes'],
        'vercel-cli:link',
        { oidcTokenOnly: true }
      );
    });

    it('should print one warning when .env.local is a symbolic link', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();
      const [team] = useTeams('team_dummy') as Team[];
      const { project } = useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();
      const envFile = join(cwd, '.env.local');
      mockPull.mockRejectedValue(
        new EnvFileSymlinkError('.env.local', envFile)
      );

      client.cwd = cwd;
      client.setArgv('--project', project.name!);
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput('Link directory to project?');
      client.stdin.write('y\n');

      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(0);
      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toContain(
        `✓ Linked          ${team.slug}/${project.name}`
      );
      expect(stderr).toContain(
        `! Can't write ${humanizePath(envFile)}. It's a symbolic link. Replace it with a regular file, then run \`vercel env pull\`.`
      );
      expect(stderr.match(/It's a symbolic link/g)).toHaveLength(1);
      // One warning for one condition, and no rerun advice that fails again.
      expect(stderr).not.toContain('failed to refresh VERCEL_OIDC_TOKEN');
      expect(stderr).not.toContain('✗');
    });

    it('should restore client.cwd after env pull completes', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();
      const [team] = useTeams('team_dummy') as Team[];
      const { project } = useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();

      client.cwd = cwd;
      const originalCwd = client.cwd;
      client.setArgv('--project', project.name!);
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput('Directory');
      // Single team auto-selects; no team prompt.
      await expect(client.stderr).toOutput('Link directory to project?');
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput(
        `✓ Linked          ${team.slug}/${project.name}`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(0);

      // Verify client.cwd is restored to original value after env pull
      expect(client.cwd).toEqual(originalCwd);
    });

    it('should restore client.cwd even when env pull throws exception', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();
      const [team] = useTeams('team_dummy') as Team[];
      const { project } = useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();

      mockPull.mockImplementation(() => {
        throw new Error('Env pull failed');
      });

      client.cwd = cwd;
      const originalCwd = client.cwd;
      client.setArgv('--project', project.name!);
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput('Directory');
      // Single team auto-selects; no team prompt.
      await expect(client.stderr).toOutput('Link directory to project?');
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput(
        `✓ Linked          ${team.slug}/${project.name}`
      );

      await expect(client.stderr).toOutput(
        'Linked project, but failed to refresh VERCEL_OIDC_TOKEN in .env.local.'
      );

      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(0);

      // Verify client.cwd is restored even when env pull throws
      expect(client.cwd).toEqual(originalCwd);
    });
  });

  describe('cross-team search', () => {
    it('should auto-link with --yes when project found across teams', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();
      const [team] = useTeams('team_dummy') as Team[];
      const { project } = useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('--yes');
      const exitCode = await link(client);

      expect(exitCode, 'exit code for "link"').toEqual(0);

      const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
      expect(projectJson.orgId).toEqual(team.id);
      expect(projectJson.projectId).toEqual(project.id);
      expect(projectJson.projectName).toEqual(project.name);
    });

    it('should select the team before choosing a folder-name match', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();
      const [team] = useTeams('team_dummy') as Team[];
      const { project } = useProject({
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      });
      useUnknownProject();

      client.cwd = cwd;
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput('Directory');
      // Single team auto-selects; no team prompt.
      await expect(client.stderr).toOutput('Search all projects');
      client.stdin.write('\n');

      await expect(client.stderr).toOutput(
        `✓ Linked          ${team.slug}/${project.name}`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "link"').toEqual(0);

      const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
      expect(projectJson.orgId).toEqual(team.id);
      expect(projectJson.projectId).toEqual(project.id);
      expect(projectJson.projectName).toEqual(project.name);
    });

    it('should prefer a Git-linked root-directory match under the selected team', async () => {
      useUser({ version: 'northstar' });
      const repoRoot = setupTmpDir();
      const projectDir = join(repoRoot, 'apps/web');
      const repoUrl = 'git@github.com:vercel-internal-playground/services.git';
      await mkdirp(join(repoRoot, '.git'));
      await mkdirp(projectDir);
      await writeFile(
        join(repoRoot, '.git/config'),
        `[remote "origin"]\n\turl = ${repoUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`
      );

      const [team] = useTeams('team_dummy') as Team[];
      const repoProject = {
        ...defaultProject,
        id: 'proj-repo-web',
        name: 'services-web',
        rootDirectory: 'apps/web',
      };
      const folderProject = {
        ...defaultProject,
        id: 'proj-folder-web',
        name: 'web',
      };
      const queriedTeamIds: (string | undefined)[] = [];
      let folderLookupCount = 0;

      client.scenario.get('/v9/projects', (req, res) => {
        queriedTeamIds.push(req.query.teamId as string | undefined);
        if (req.query.repoUrl === repoUrl && req.query.teamId === team.id) {
          return res.json({
            projects: [repoProject],
            pagination: { next: null },
          });
        }
        return res.json({ projects: [], pagination: { next: null } });
      });
      client.scenario.get('/v9/projects/web', (_req, res) => {
        folderLookupCount++;
        return res.json(folderProject);
      });
      useUnknownProject();

      client.cwd = projectDir;
      const exitCodePromise = link(client);

      // Single team auto-selects; no team prompt.
      await expect(client.stderr).toOutput(
        `${repoProject.name} (linked by git)`
      );
      client.stdin.write('\n');

      await expect(client.stderr).toOutput(
        `✓ Linked          ${team.slug}/${repoProject.name}`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(0);
      expect(queriedTeamIds).toEqual([team.id]);
      expect(folderLookupCount).toEqual(0);

      expect(await readJSON(join(repoRoot, '.vercel/repo.json'))).toEqual({
        remoteName: 'origin',
        projects: [
          {
            directory: 'apps/web',
            id: repoProject.id,
            name: repoProject.name,
            orgId: team.id,
          },
        ],
      });
      expect(await pathExists(join(projectDir, '.vercel/project.json'))).toBe(
        false
      );
    });

    it('should fall back to the folder name when no Git root-directory matches', async () => {
      useUser({ version: 'northstar' });
      const repoRoot = setupTmpDir();
      const projectDir = join(repoRoot, 'apps/web');
      const repoUrl = 'https://github.com/vercel-internal-playground/services';
      await mkdirp(join(repoRoot, '.git'));
      await mkdirp(projectDir);
      await writeFile(
        join(repoRoot, '.git/config'),
        `[remote "origin"]\n\turl = ${repoUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`
      );

      const [team] = useTeams('team_dummy') as Team[];
      const otherRootProject = {
        ...defaultProject,
        id: 'proj-repo-api',
        name: 'services-api',
        rootDirectory: 'apps/api',
      };
      const folderProject = {
        ...defaultProject,
        id: 'proj-folder-web',
        name: 'web',
      };

      client.scenario.get('/v9/projects', (req, res) => {
        if (req.query.repoUrl === repoUrl && req.query.teamId === team.id) {
          return res.json({
            projects: [otherRootProject],
            pagination: { next: null },
          });
        }
        return res.json({ projects: [], pagination: { next: null } });
      });
      client.scenario.get('/v9/projects/web', (_req, res) => {
        return res.json(folderProject);
      });
      useUnknownProject();

      client.cwd = projectDir;
      const exitCodePromise = link(client);

      // Single team auto-selects; no team prompt.
      await expect(client.stderr).toOutput('web (folder name)');
      expect(client.stderr.getFullOutput()).not.toContain(
        otherRootProject.name
      );
      client.stdin.write('\n');

      await expect(client.stderr).toOutput(
        `✓ Linked          ${team.slug}/${folderProject.name}`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(0);

      expect(
        await readJSON(join(projectDir, '.vercel/project.json'))
      ).toMatchObject({
        orgId: team.id,
        projectId: folderProject.id,
        projectName: folderProject.name,
      });
      expect(await pathExists(join(repoRoot, '.vercel/repo.json'))).toBe(false);
    });

    it('should search all projects under the selected team', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir('searchable-project');
      const [team] = useTeams('team_dummy') as Team[];
      const project = {
        ...defaultProject,
        id: basename(cwd),
        name: basename(cwd),
      };
      let searchedProjectName: string | undefined;
      let searchedTeamId: string | undefined;
      const otherProject = {
        ...defaultProject,
        id: 'other-project',
        name: 'other-project',
      };
      client.scenario.get('/v9/projects', (req, res) => {
        if (typeof req.query.search === 'string') {
          searchedProjectName = req.query.search;
          searchedTeamId = req.query.teamId as string | undefined;
          return res.json({ projects: [project], pagination: {} });
        }

        return res.json({
          projects: [otherProject],
          pagination: { count: 101, next: 1 },
        });
      });
      useProject(project);
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv();
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput('Directory');
      // Single team auto-selects; no team prompt.
      await expect(client.stderr).toOutput('Search all projects');
      client.events.keypress('down');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('❯ other-project');
      client.stdin.write(project.name);
      await expect(client.stderr).toOutput(`❯ ${project.name}`);
      client.stdin.write('\n');

      await expect(client.stderr).toOutput(
        `✓ Linked          ${team.slug}/${project.name}`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(0);
      expect(searchedProjectName).toEqual(project.name);
      expect(searchedTeamId).toEqual(team.id);
      expect(client.stderr.getFullOutput()).not.toContain(
        'Existing project name?'
      );
    });

    it('should select the team before creating when no project is found', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();
      useTeams('team_dummy');
      useUnknownProject();

      client.cwd = cwd;
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput('Directory');
      // Single team auto-selects; no team prompt.
      await chooseCreateNewProject();

      await expect(client.stderr).toOutput('Name?');
      client.stdin.write(`${basename(cwd)}\n`);
      // Tmp dir has no detectable framework at the root, so the
      // root-directory prompt now fires (nested-monolith guard).
      await expect(client.stderr).toOutput('Code directory?');
      client.stdin.write('\n');
      await expect(client.stderr).toOutput('Customize settings?');
      client.stdin.write('\n');

      await expect(client.stderr).toOutput('✓ Created         ');

      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(0);
    });

    it('detects a plain HTML folder as a static site without npm defaults or a root prompt', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();
      await writeFile(join(cwd, 'report.html'), '<h1>report</h1>');
      useTeams('team_dummy');
      useUnknownProject();

      client.cwd = cwd;
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput('Directory');
      await chooseCreateNewProject();
      await expect(client.stderr).toOutput('Name?');
      client.stdin.write(`${basename(cwd)}\n`);
      await expect(client.stderr).toOutput('Detected static site');
      await expect(client.stderr).toOutput('Customize settings?');
      client.stdin.write('\n');
      await expect(client.stderr).toOutput('✓ Created         ');

      expect(await exitCodePromise).toEqual(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).not.toContain('Code directory?');
      expect(stderr).not.toContain('No framework detected');
      expect(stderr).not.toContain('npm');
    });

    it('should only search the explicit scope when --scope is provided', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();
      const projectName = 'project-x';

      const [teamA] = useTeams('team_a') as Team[];
      const teamB = createTeam('team_b', 'team-b', 'Team B');
      const teamC = createTeam('team_c', 'team-c', 'Team C');
      const queriedTeamIds: (string | undefined)[] = [];
      const projectA = {
        ...defaultProject,
        id: 'proj-on-a',
        name: projectName,
      };

      client.scenario.get(`/v9/projects/${projectName}`, (req, res) => {
        const teamId = req.query.teamId as string | undefined;
        queriedTeamIds.push(teamId);

        if (teamId === teamA.id) {
          return res.json(projectA);
        }

        res.status(403).json({
          error: {
            message: 'Re-authentication required',
            saml: true,
            teamId,
            scope: teamId,
            enforced: true,
          },
        });
      });
      useUnknownProject();

      client.config.currentTeam = teamA.id;
      client.cwd = cwd;
      client.setArgv('--scope', teamA.slug, '--project', projectName, '--yes');
      const reauthSpy = vi.spyOn(client, 'reauthenticate');

      const exitCode = await link(client);

      expect(exitCode).toEqual(0);
      expect(queriedTeamIds).toEqual([teamA.id]);
      expect(queriedTeamIds).not.toContain(teamB.id);
      expect(queriedTeamIds).not.toContain(teamC.id);
      expect(reauthSpy).not.toHaveBeenCalled();

      const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
      expect(projectJson.orgId).toEqual(teamA.id);
      expect(projectJson.projectId).toEqual(projectA.id);

      reauthSpy.mockRestore();
    });

    it('should not resolve the default team before unscoped cross-team search', async () => {
      const defaultTeamId = 'team_default';
      useUser({ version: 'northstar', defaultTeamId });
      const cwd = setupTmpDir();
      const projectName = 'project-x';

      const [teamA] = useTeams('team_a') as Team[];
      const projectA = {
        ...defaultProject,
        id: 'proj-on-a',
        name: projectName,
      };

      client.scenario.get(`/teams/${defaultTeamId}`, (_req, res) => {
        res.status(403).json({
          error: {
            code: 'team_unauthorized',
            message:
              'Not authorized: Trying to access resource under scope "default-team".',
          },
        });
      });
      client.scenario.get(`/v9/projects/${projectName}`, (req, res) => {
        if (req.query.teamId === teamA.id) {
          return res.json(projectA);
        }

        res.status(404).json({ error: { code: 'not_found' } });
      });
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('--project', projectName, '--yes');

      const exitCode = await link(client);

      expect(exitCode).toEqual(0);
      const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
      expect(projectJson.orgId).toEqual(teamA.id);
      expect(projectJson.projectId).toEqual(projectA.id);
    });

    it('should never query other teams (including SAML-limited) under --yes', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();
      const projectName = basename(cwd);

      const [teamA] = useTeams('team_a') as Team[];
      const teamB = createTeam('team_b', 'team-b', 'Team B');
      const teamC = createTeam('team_c', 'team-c', 'Team C');
      // Mark teamC as limited (SAML-protected scope the current token can't
      // access). Querying it would return a SAML 403 and force re-auth, so
      // searchProjectAcrossTeams should skip it entirely.
      (teamC as Team & { limited?: boolean }).limited = true;

      const queriedTeamIds: (string | undefined)[] = [];
      const projectA = {
        ...defaultProject,
        id: 'proj-on-a',
        name: projectName,
      };

      client.scenario.get(`/v9/projects/${projectName}`, (req, res) => {
        const teamId = req.query.teamId as string | undefined;
        queriedTeamIds.push(teamId);

        if (teamId === teamA.id) {
          return res.json(projectA);
        }

        // teamB has no project; teamC should never be queried, but if it
        // ever is, return a SAML 403 so the test fails loudly (the request
        // would trigger reauthenticate before our spy can intercept).
        if (teamId === teamC.id) {
          return res.status(403).json({
            error: {
              message: 'Re-authentication required',
              saml: true,
              teamId,
              scope: teamId,
              enforced: true,
            },
          });
        }

        res.status(404).json({ error: { code: 'not_found' } });
      });
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('--yes');
      const reauthSpy = vi.spyOn(client, 'reauthenticate');

      const exitCodePromise = link(client);

      // `--yes` no longer guesses among multiple teams: pick teamA (first).
      await expect(client.stderr).toOutput('Which team?');
      client.events.keypress('enter');

      const exitCode = await exitCodePromise;

      expect(exitCode).toEqual(0);
      expect(queriedTeamIds).toContain(teamA.id);
      expect(queriedTeamIds).not.toContain(teamB.id);
      expect(queriedTeamIds).not.toContain(teamC.id);
      expect(reauthSpy).not.toHaveBeenCalled();

      const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
      expect(projectJson.orgId).toEqual(teamA.id);
      expect(projectJson.projectId).toEqual(projectA.id);

      reauthSpy.mockRestore();
    });

    it('should link repo root matches using repo.json', async () => {
      useUser({ version: 'northstar' });
      const repoRoot = setupTmpDir();
      const projectDir = join(repoRoot, 'apps/web');
      const repoUrl = 'https://github.com/user/repo.git';
      await mkdirp(join(repoRoot, '.git'));
      await mkdirp(projectDir);
      await writeFile(
        join(repoRoot, '.git/config'),
        `[remote "origin"]\n\turl = ${repoUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`
      );

      const [teamA] = useTeams('team_a') as Team[];
      const limitedTeam = createTeam(
        'team_limited',
        'team-limited',
        'Team Limited'
      );
      (limitedTeam as Team & { limited?: boolean }).limited = true;
      const projectA = {
        ...defaultProject,
        id: 'proj-on-a',
        name: 'dashboard',
        rootDirectory: 'apps/web',
      };

      client.scenario.get('/v9/projects', (req, res) => {
        if (req.query.teamId === teamA.id && req.query.repoUrl === repoUrl) {
          return res.json({ projects: [projectA], pagination: {} });
        }
        return res.json({ projects: [], pagination: {} });
      });
      useUnknownProject();

      client.cwd = projectDir;
      client.setArgv('--yes');
      const exitCodePromise = link(client);

      // `--yes` no longer guesses among multiple teams: pick teamA (first).
      await expect(client.stderr).toOutput('Which team?');
      client.events.keypress('enter');

      const exitCode = await exitCodePromise;

      expect(exitCode).toEqual(0);
      const plainOutput = stripAnsi(client.stderr.getFullOutput());
      expect(plainOutput).toMatch(/^\s{0,2}Directory\s+.+/m);
      expect(plainOutput).not.toContain('Searched teams:');
      expectLinkRowsUseExpectedGlyphs(client.stderr.getFullOutput(), [
        'Directory',
        'Linked',
      ]);

      const repoJson = await readJSON(join(repoRoot, '.vercel/repo.json'));
      expect(repoJson).toEqual({
        remoteName: 'origin',
        projects: [
          {
            directory: 'apps/web',
            id: projectA.id,
            name: projectA.name,
            orgId: teamA.id,
          },
        ],
      });
      expect(await pathExists(join(projectDir, '.vercel/project.json'))).toBe(
        false
      );
    });

    it('should preserve repo.json entries when adding a repo root match', async () => {
      useUser({ version: 'northstar' });
      const repoRoot = setupTmpDir();
      const projectDir = join(repoRoot, 'apps/web');
      const repoUrl = 'https://github.com/user/repo.git';
      await mkdirp(join(repoRoot, '.git'));
      await mkdirp(join(repoRoot, '.vercel'));
      await mkdirp(projectDir);
      await writeFile(
        join(repoRoot, '.git/config'),
        `[remote "origin"]\n\turl = ${repoUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`
      );
      await writeJSON(join(repoRoot, '.vercel/repo.json'), {
        remoteName: 'origin',
        projects: [
          {
            directory: 'apps/api',
            id: 'proj-api',
            name: 'api',
            orgId: 'team_a',
          },
        ],
      });

      const [teamA] = useTeams('team_a') as Team[];
      const projectA = {
        ...defaultProject,
        id: 'proj-web',
        name: 'web',
        rootDirectory: 'apps/web',
      };

      client.scenario.get('/v9/projects', (req, res) => {
        if (req.query.teamId === teamA.id && req.query.repoUrl === repoUrl) {
          return res.json({ projects: [projectA], pagination: {} });
        }
        return res.json({ projects: [], pagination: {} });
      });
      useUnknownProject();

      client.cwd = projectDir;
      client.setArgv('--yes');
      const exitCode = await link(client);

      expect(exitCode).toEqual(0);

      const repoJson = await readJSON(join(repoRoot, '.vercel/repo.json'));
      expect(repoJson.projects).toEqual([
        {
          directory: 'apps/api',
          id: 'proj-api',
          name: 'api',
          orgId: 'team_a',
        },
        {
          directory: 'apps/web',
          id: projectA.id,
          name: projectA.name,
          orgId: teamA.id,
        },
      ]);
    });

    it('should resolve an explicit --project within the selected team', async () => {
      useUser({ version: 'northstar' });
      const repoRoot = setupTmpDir();
      const projectDir = join(repoRoot, 'apps/web');
      const repoUrl = 'https://github.com/user/repo.git';
      await mkdirp(join(repoRoot, '.git'));
      await mkdirp(projectDir);
      await writeFile(
        join(repoRoot, '.git/config'),
        `[remote "origin"]\n\turl = ${repoUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`
      );

      const [teamA] = useTeams('team_a') as Team[];
      const wrongProject = {
        ...defaultProject,
        id: 'proj-wrong',
        name: 'wrong-app',
        rootDirectory: 'apps/web',
      };
      const expectedProject = {
        ...defaultProject,
        id: 'proj-expected',
        name: 'expected-app',
        rootDirectory: 'apps/web',
      };

      client.scenario.get('/v9/projects', (req, res) => {
        if (req.query.teamId === teamA.id && req.query.repoUrl === repoUrl) {
          return res.json({
            projects: [wrongProject, expectedProject],
            pagination: {},
          });
        }
        return res.json({ projects: [], pagination: {} });
      });
      client.scenario.get(
        `/v9/projects/${expectedProject.name}`,
        (req, res) => {
          if (req.query.teamId === teamA.id) {
            return res.json(expectedProject);
          }
          return res.status(404).json({ error: { code: 'not_found' } });
        }
      );
      useUnknownProject();

      client.cwd = projectDir;
      client.setArgv('--project', expectedProject.name, '--yes');
      const exitCode = await link(client);

      expect(exitCode).toEqual(0);
      expectLinkRowsUseExpectedGlyphs(client.stderr.getFullOutput(), [
        'Directory',
        'Linked',
      ]);

      // An explicit --project resolves directly and links this directory;
      // no repo-style link is created for it.
      expect(
        await readJSON(join(projectDir, '.vercel/project.json'))
      ).toMatchObject({
        orgId: teamA.id,
        projectId: expectedProject.id,
      });
      expect(await pathExists(join(repoRoot, '.vercel/repo.json'))).toBe(false);
    });

    it('should auto-link the Git match in the chosen team under --yes', async () => {
      useUser({ version: 'northstar' });
      const repoRoot = setupTmpDir();
      const projectDir = join(repoRoot, 'apps/web');
      const repoUrl = 'https://github.com/user/repo.git';
      const folderName = basename(projectDir);
      await mkdirp(join(repoRoot, '.git'));
      await mkdirp(projectDir);
      await writeFile(
        join(repoRoot, '.git/config'),
        `[remote "origin"]\n\turl = ${repoUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`
      );

      const [teamA] = useTeams('team_a') as Team[];
      const teamB = createTeam('team_b', 'team-b', 'Team B');
      const repoProject = {
        ...defaultProject,
        id: 'proj-repo',
        name: 'dashboard',
        rootDirectory: 'apps/web',
      };
      const folderProject = {
        ...defaultProject,
        id: 'proj-folder',
        name: folderName,
      };

      client.scenario.get('/v9/projects', (req, res) => {
        if (req.query.teamId === teamA.id && req.query.repoUrl === repoUrl) {
          return res.json({ projects: [repoProject], pagination: {} });
        }
        return res.json({ projects: [], pagination: {} });
      });
      client.scenario.get(`/v9/projects/${folderName}`, (req, res) => {
        if (req.query.teamId === teamB.id) {
          return res.json(folderProject);
        }
        return res.status(404).json({ error: { code: 'not_found' } });
      });
      useUnknownProject();

      client.cwd = projectDir;
      client.setArgv('--yes');
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput('Directory');
      // `--yes` no longer guesses among multiple teams: pick teamA (first).
      await expect(client.stderr).toOutput('Which team?');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput(
        `✓ Linked          ${teamA.slug}/${repoProject.name}`
      );
      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(0);
    });

    it('should select a team that requires SSO before project discovery', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();
      const projectName = basename(cwd);

      useTeams('team_a');
      const limitedTeam = createTeam(
        'team_limited',
        'team-limited',
        'Team Limited'
      );
      (limitedTeam as Team & { limited?: boolean }).limited = true;
      const limitedProject = {
        ...defaultProject,
        id: 'proj-limited',
        name: projectName,
      };

      client.scenario.get(`/v9/projects/${projectName}`, (req, res) => {
        if (req.query.teamId === limitedTeam.id) {
          return res.json(limitedProject);
        }
        return res.status(404).json({ error: { code: 'not_found' } });
      });
      useUnknownProject();

      client.config.currentTeam = limitedTeam.id;
      client.cwd = cwd;
      const exitCodePromise = link(client);

      await expect(client.stderr).toOutput('Directory');
      await expect(client.stderr).toOutput('Which team?');
      await expect(client.stderr).toOutput(limitedTeam.name);
      client.stdin.write('\n');
      await expect(client.stderr).toOutput('Search all projects');
      client.stdin.write('\n');

      await expect(client.stderr).toOutput(
        `✓ Linked          ${limitedTeam.slug}/${limitedProject.name}`
      );
      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(0);
      const plainOutput = stripAnsi(client.stderr.getFullOutput());
      expect(plainOutput).toMatch(/^\s{0,2}Directory\s+.+/m);
      expect(plainOutput.indexOf('Which team?')).toBeLessThan(
        plainOutput.indexOf('Searching for existing projects')
      );

      const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
      expect(projectJson.projectId).toEqual(limitedProject.id);
      expect(projectJson.orgId).toEqual(limitedTeam.id);
      expectLinkRowsUseExpectedGlyphs(client.stderr.getFullOutput(), [
        'Directory',
        'Linked',
      ]);
    });

    describe('multiple matches', () => {
      it('should default the picker to the current team under --yes', async () => {
        useUser();
        const cwd = setupTmpDir();
        const projectName = basename(cwd);

        useTeams('team_a');
        createTeam('team_b', 'team-b', 'Team B');

        const projectA = {
          ...defaultProject,
          id: 'proj-on-a',
          name: projectName,
        };
        const projectB = {
          ...defaultProject,
          id: 'proj-on-b',
          name: projectName,
        };

        // Return different projects per team
        client.scenario.get(`/v9/projects/${projectName}`, (req, res) => {
          if (req.query.teamId === 'team_a') {
            return res.json(projectA);
          }
          if (req.query.teamId === 'team_b') {
            return res.json(projectB);
          }
          res.status(404).json({ error: { code: 'not_found' } });
        });
        useUnknownProject();

        // The globally selected team is only the picker default, not a
        // silent choice: Enter confirms it, then --yes links the match.
        client.config.currentTeam = 'team_a';
        client.cwd = cwd;
        client.setArgv('--yes');
        const exitCodePromise = link(client);

        await expect(client.stderr).toOutput('Which team?');
        client.events.keypress('enter');

        const exitCode = await exitCodePromise;

        expect(exitCode).toEqual(0);
        const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
        expect(projectJson.projectId).toEqual('proj-on-a');
        expect(projectJson.orgId).toEqual('team_a');
      });

      it('should ask for the team under --yes when none is current', async () => {
        useUser();
        const cwd = setupTmpDir();
        const projectName = basename(cwd);

        useTeams('team_a');
        createTeam('team_b', 'team-b', 'Team B');

        const projectA = {
          ...defaultProject,
          id: 'proj-on-a',
          name: projectName,
        };
        const projectB = {
          ...defaultProject,
          id: 'proj-on-b',
          name: projectName,
        };

        client.scenario.get(`/v9/projects/${projectName}`, (req, res) => {
          if (req.query.teamId === 'team_a') {
            return res.json(projectA);
          }
          if (req.query.teamId === 'team_b') {
            return res.json(projectB);
          }
          res.status(404).json({ error: { code: 'not_found' } });
        });
        useUnknownProject();

        // No currentTeam set — the team question must be asked.
        client.cwd = cwd;
        client.setArgv('--yes');
        const exitCodePromise = link(client);

        await expect(client.stderr).toOutput('Which team?');
        // Choices: personal account first, then team_a.
        client.events.keypress('down');
        client.events.keypress('enter');

        const exitCode = await exitCodePromise;
        expect(exitCode).toEqual(0);

        const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
        expect(projectJson.projectId).toEqual('proj-on-a');
      });

      it('should select a team before resolving matching projects', async () => {
        useUser({ version: 'northstar' });
        const cwd = setupTmpDir();
        const projectName = basename(cwd);

        useTeams('team_a');
        createTeam('team_b', 'team-b', 'Team B');

        const projectA = {
          ...defaultProject,
          id: 'proj-on-a',
          name: projectName,
        };
        const projectB = {
          ...defaultProject,
          id: 'proj-on-b',
          name: projectName,
        };

        client.scenario.get(`/v9/projects/${projectName}`, (req, res) => {
          if (req.query.teamId === 'team_a') {
            return res.json(projectA);
          }
          if (req.query.teamId === 'team_b') {
            return res.json(projectB);
          }
          res.status(404).json({ error: { code: 'not_found' } });
        });
        useUnknownProject();

        client.cwd = cwd;
        const exitCodePromise = link(client);

        await expect(client.stderr).toOutput('Directory');
        await expect(client.stderr).toOutput('Which team?');
        client.stdin.write('\n');

        await expect(client.stderr).toOutput('Search all projects');
        client.stdin.write('\n');

        await expect(client.stderr).toOutput('✓ Linked          ');

        const exitCode = await exitCodePromise;
        expect(exitCode).toEqual(0);

        const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
        expect(projectJson.projectId).toEqual('proj-on-a');
      });

      it('should default to the current team match when prompting interactively', async () => {
        useUser();
        const cwd = setupTmpDir();
        const projectName = basename(cwd);

        useTeams('team_a');
        createTeam('team_b', 'team-b', 'Team B');

        const projectA = {
          ...defaultProject,
          id: 'proj-on-a',
          name: projectName,
        };
        const projectB = {
          ...defaultProject,
          id: 'proj-on-b',
          name: projectName,
        };

        client.scenario.get(`/v9/projects/${projectName}`, (req, res) => {
          if (req.query.teamId === 'team_a') {
            return res.json(projectA);
          }
          if (req.query.teamId === 'team_b') {
            return res.json(projectB);
          }
          res.status(404).json({ error: { code: 'not_found' } });
        });
        useUnknownProject();

        client.config.currentTeam = 'team_b';
        client.cwd = cwd;
        const exitCodePromise = link(client);

        await expect(client.stderr).toOutput('Directory');
        await expect(client.stderr).toOutput('Which team?');
        client.stdin.write('\n');

        await expect(client.stderr).toOutput('Search all projects');
        client.stdin.write('\n');

        await expect(client.stderr).toOutput('✓ Linked          ');

        const exitCode = await exitCodePromise;
        expect(exitCode).toEqual(0);

        const projectJson = await readJSON(join(cwd, '.vercel/project.json'));
        expect(projectJson.projectId).toEqual('proj-on-b');
        expect(projectJson.orgId).toEqual('team_b');
      });

      it('should error with missing_scope before searching teams when non-interactive', async () => {
        useUser({ version: 'northstar' });
        const cwd = setupTmpDir();
        const projectName = basename(cwd);

        useTeams('team_a');
        createTeam('team_b', 'team-b', 'Team B');

        const projectA = {
          ...defaultProject,
          id: 'proj-on-a',
          name: projectName,
        };
        const projectB = {
          ...defaultProject,
          id: 'proj-on-b',
          name: projectName,
        };

        let projectLookups = 0;
        client.scenario.get(`/v9/projects/${projectName}`, (req, res) => {
          projectLookups++;
          if (req.query.teamId === 'team_a') {
            return res.json(projectA);
          }
          if (req.query.teamId === 'team_b') {
            return res.json(projectB);
          }
          res.status(404).json({ error: { code: 'not_found' } });
        });
        useUnknownProject();

        client.cwd = cwd;
        client.setArgv('link', '--non-interactive');
        (client as { nonInteractive: boolean }).nonInteractive = true;

        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => {
          throw new Error(`process.exit(${code})`);
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        await expect(link(client)).rejects.toThrow('process.exit(1)');

        expect(logSpy).toHaveBeenCalledTimes(1);
        const payload = JSON.parse(logSpy.mock.calls[0][0]);
        expect(payload.status).toBe('action_required');
        expect(payload.reason).toBe('missing_scope');
        // The scope error fires before any cross-team project search.
        expect(projectLookups).toBe(0);

        exitSpy.mockRestore();
        logSpy.mockRestore();
        (client as { nonInteractive: boolean }).nonInteractive = false;
      });
    });
  });
});
