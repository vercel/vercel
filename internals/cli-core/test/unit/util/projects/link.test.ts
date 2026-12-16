import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { join } from 'path';
import { readFile, symlink, writeFile } from 'fs/promises';
import { mkdirp, pathExists, writeJSON } from 'fs-extra';
import stripAnsi from 'strip-ansi';
import humanizePath from '../../../../src/util/humanize-path';
import {
  getLinkFromDir,
  getLinkedProject,
  getLinkedProjectIdSync,
  getProjectLink,
  hasLocalProjectLink,
  isOwnerLookupUnavailableLink,
  isRemoteLookupSkippedLink,
  linkFolderToProject,
} from '../../../../src/util/projects/link';
import * as findProjectRoot from '../../../../src/util/projects/find-project-root';
import { client } from '../../../mocks/client';

import {
  defaultProject,
  useProject,
  useUnknownProject,
} from '../../../mocks/project';
import { useTeam, useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { started } from '../../../helpers/child-process-starts';

vi.mock('node:child_process', async importOriginal => {
  const { recordStarts } = await import(
    '../../../helpers/child-process-starts'
  );
  return recordStarts(
    await importOriginal<typeof import('node:child_process')>()
  );
});

beforeEach(() => {
  started.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

type UnPromisify<T> = T extends Promise<infer U> ? U : T;

const fixture = (name: string) =>
  join(__dirname, '../../../fixtures/unit', name);

describe('linkFolderToProject', () => {
  // The real `env pull` runs here, so this covers the pull and its caller.
  it.skipIf(process.platform === 'win32')(
    'prints one warning when .env.local is a symbolic link',
    async () => {
      const cwd = setupTmpDir();
      useUser();
      useTeams('team_dummy');
      useProject({ ...defaultProject, id: 'link-folder', name: 'link-folder' });
      const target = join(cwd, 'target.env');
      await writeFile(target, 'ORIGINAL\n');
      await symlink(target, join(cwd, '.env.local'));
      client.cwd = cwd;

      await linkFolderToProject(
        client,
        cwd,
        { orgId: 'team_dummy', projectId: 'link-folder' },
        'link-folder',
        'team-dummy',
        'link',
        true,
        true
      );

      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toContain('✓ Linked          team-dummy/link-folder');
      expect(stderr).toContain(
        `! Can't write ${humanizePath(join(cwd, '.env.local'))}. It's a symbolic link. Replace it with a regular file, then run \`vercel env pull\`.`
      );
      expect(stderr.match(/It's a symbolic link/g)).toHaveLength(1);
      expect(stderr).not.toContain('Failed to pull environment variables');
      expect(stderr).not.toContain('✗');
      expect(await readFile(target, 'utf8')).toBe('ORIGINAL\n');
    }
  );
});

describe('getLinkFromDir', () => {
  it.each([
    { projectId: 'proj_x', orgId: 'team_x' },
    { projectId: 'proj_x', orgId: 'team_x', projectName: 'app' },
    { projectId: 'proj_x', orgId: 'team_x', settings: { framework: null } },
  ])('accepts valid link fields and additional settings: %j', async value => {
    const directory = setupTmpDir('valid-project-link');
    await writeJSON(join(directory, 'project.json'), value);
    await expect(getLinkFromDir(directory)).resolves.toEqual(value);
  });

  it('drops the repository link fields of a project.json', async () => {
    const directory = setupTmpDir('project-link-with-repo-fields');
    await writeJSON(join(directory, 'project.json'), {
      projectId: 'proj_x',
      orgId: 'team_x',
      projectName: 'app',
      repoRoot: setupTmpDir('another-directory'),
      projectRootDirectory: '../another-directory',
      settings: { framework: null },
    });
    await expect(getLinkFromDir(directory)).resolves.toEqual({
      projectId: 'proj_x',
      orgId: 'team_x',
      projectName: 'app',
      settings: { framework: null },
    });
  });

  it('keeps only the fields of a per-directory link', async () => {
    const directory = setupTmpDir('project-link-with-other-fields');
    await writeJSON(join(directory, 'project.json'), {
      projectId: 'proj_x',
      orgId: 'team_x',
      projectName: 'app',
      settings: { framework: null, rootDirectory: 'web' },
      // The CLI writes none of these fields to the file.
      project: { id: 'proj_other', rootDirectory: '../another-directory' },
      org: { id: 'team_other' },
      status: 'linked',
      remoteLookupSkipped: false,
      cwd: setupTmpDir('another-directory'),
    });

    await expect(getLinkFromDir(directory)).resolves.toEqual({
      projectId: 'proj_x',
      orgId: 'team_x',
      projectName: 'app',
      settings: { framework: null, rootDirectory: 'web' },
    });
  });

  it('drops a `__proto__` key of a project.json', async () => {
    const directory = setupTmpDir('project-link-with-proto');
    // JSON text, so that `__proto__` is a key of the document.
    await writeFile(
      join(directory, 'project.json'),
      '{"projectId":"proj_x","orgId":"team_x","__proto__":{"repoRoot":"/another-directory","projectRootDirectory":"another-root"}}'
    );

    const link = await getLinkFromDir(directory);

    expect(Object.keys(link ?? {})).toEqual(['projectId', 'orgId']);
    // A copy that assigns each key must not get the fields from the key.
    const copy = Object.assign({}, link);
    expect(copy.repoRoot).toBeUndefined();
    expect(copy.projectRootDirectory).toBeUndefined();
  });

  it.each([
    '',
    null,
    false,
    42,
    [],
    {},
  ])('rejects an invalid optional projectName: %j', async projectName => {
    const directory = setupTmpDir('invalid-project-name');
    await writeJSON(join(directory, 'project.json'), {
      projectId: 'proj_x',
      orgId: 'team_x',
      projectName,
    });
    await expect(getLinkFromDir(directory)).rejects.toThrow(
      /Project Settings are invalid/
    );
  });

  it.each([
    {},
    [],
    null,
    false,
    42,
    '',
    { projectId: '', orgId: 'team_x' },
    { projectId: 'proj_x', orgId: '' },
    { projectId: 123, orgId: 'team_x' },
    { projectId: 'proj_x' },
  ])('returns null when link identifiers are absent: %j', async value => {
    const directory = setupTmpDir('missing-project-link');
    await writeJSON(join(directory, 'project.json'), value);
    await expect(getLinkFromDir(directory)).resolves.toBeNull();
  });

  it('returns null for settings-only project.json (repo-linked pull output)', async () => {
    const repoRoot = setupTmpDir('settings-only-project-json');
    const vercelDir = join(repoRoot, '.vercel');
    await mkdirp(vercelDir);
    await writeJSON(join(vercelDir, 'project.json'), {
      settings: {
        createdAt: 1555413045188,
        framework: null,
        outputDirectory: 'dist',
        rootDirectory: 'dashboard',
      },
    });

    await expect(getLinkFromDir(vercelDir)).resolves.toBeNull();
  });

  it('throws when project.json has link ids but fails schema validation', async () => {
    const repoRoot = setupTmpDir('invalid-link-project-json');
    const vercelDir = join(repoRoot, '.vercel');
    await mkdirp(vercelDir);
    await writeJSON(join(vercelDir, 'project.json'), {
      orgId: 'team_x',
      projectId: 'proj_x',
      projectName: 123,
    });

    await expect(getLinkFromDir(vercelDir)).rejects.toThrow(
      /Project Settings are invalid/
    );
  });
});

describe('hasLocalProjectLink', () => {
  it('returns false when cwd has no .vercel directory', async () => {
    const cwd = setupTmpDir('unlinked-cwd');
    await expect(hasLocalProjectLink(client, cwd)).resolves.toBe(false);
  });

  it('starts no Git process in a directory with no link', async () => {
    const cwd = setupTmpDir('unlinked-checkout');
    await mkdirp(join(cwd, '.git'));

    await expect(hasLocalProjectLink(client, cwd)).resolves.toBe(false);
    expect(started).toEqual([]);
  });

  it('finds a repo.json link in a Git worktree and starts no Git process', async () => {
    const worktree = setupTmpDir('repo-linked-worktree');
    // A worktree has a pointer file where a checkout has its `.git` folder.
    await writeFile(
      join(worktree, '.git'),
      'gitdir: /repo/.git/worktrees/feature\n'
    );
    const cwd = join(worktree, 'apps', 'web');
    await mkdirp(cwd);
    await mkdirp(join(worktree, '.vercel'));
    await writeJSON(join(worktree, '.vercel/repo.json'), {
      remoteName: 'origin',
      projects: [
        {
          id: 'prj_repo',
          name: 'repo-project',
          orgId: 'team_x',
          directory: 'apps/web',
        },
      ],
    });

    await expect(hasLocalProjectLink(client, cwd)).resolves.toBe(true);
    expect(started).toEqual([]);
  });

  it('returns true when cwd has a valid project.json link', async () => {
    const cwd = setupTmpDir('linked-cwd');
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel/project.json'), {
      orgId: 'team_x',
      projectId: 'prj_x',
      projectName: 'linked',
    });

    await expect(hasLocalProjectLink(client, cwd)).resolves.toBe(true);
  });

  it('returns true when cwd has a repo.json link', async () => {
    const cwd = setupTmpDir('repo-linked-cwd');
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel/repo.json'), {
      remoteName: 'origin',
      projects: [
        {
          id: 'prj_repo',
          name: 'repo-project',
          orgId: 'team_x',
          directory: '.',
        },
      ],
    });

    await expect(hasLocalProjectLink(client, cwd)).resolves.toBe(true);
  });

  it('returns true when cwd matches a repo.json project directory', async () => {
    const repoRoot = setupTmpDir('repo-linked-ancestor');
    const cwd = join(repoRoot, 'apps', 'web');
    await mkdirp(cwd);
    await mkdirp(join(repoRoot, '.vercel'));
    await writeJSON(join(repoRoot, '.vercel/repo.json'), {
      remoteName: 'origin',
      projects: [
        {
          id: 'prj_repo',
          name: 'repo-project',
          orgId: 'team_x',
          directory: 'apps/web',
        },
      ],
    });

    await expect(hasLocalProjectLink(client, cwd)).resolves.toBe(true);
  });

  it('returns false when repo.json exists but cwd is not a listed project', async () => {
    const repoRoot = setupTmpDir('repo-unlisted-cwd');
    const cwd = join(repoRoot, 'apps', 'other');
    await mkdirp(cwd);
    await mkdirp(join(repoRoot, '.vercel'));
    await writeJSON(join(repoRoot, '.vercel/repo.json'), {
      remoteName: 'origin',
      projects: [
        {
          id: 'prj_web',
          name: 'web',
          orgId: 'team_x',
          directory: 'apps/web',
        },
      ],
    });

    await expect(hasLocalProjectLink(client, cwd)).resolves.toBe(false);
    await expect(hasLocalProjectLink(client, repoRoot)).resolves.toBe(false);
  });

  it('returns false for settings-only project.json', async () => {
    const cwd = setupTmpDir('settings-only-link');
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel/project.json'), {
      settings: {
        createdAt: 1555413045188,
        framework: null,
      },
    });

    await expect(hasLocalProjectLink(client, cwd)).resolves.toBe(false);
  });

  it('returns false when project.json is invalid rather than throwing', async () => {
    const cwd = setupTmpDir('invalid-local-link');
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel/project.json'), {
      orgId: 'team_x',
      projectId: 'prj_x',
      projectName: 123,
    });

    await expect(hasLocalProjectLink(client, cwd)).resolves.toBe(false);
  });
});

describe('getLinkedProject', () => {
  it.each([
    { orgId: 'team_project', type: 'team' },
    { orgId: 'user_123', type: 'user' },
    { orgId: 'legacyOwnerId', type: 'user' },
  ])('fetches the project without looking up its $type owner ($orgId)', async ({
    orgId,
    type,
  }) => {
    const cwd = setupTmpDir('project-only-link');
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel/project.json'), {
      orgId,
      projectId: 'prj_project',
      projectName: 'stale-name',
      settings: { buildCommand: 'stale-build' },
    });
    const project = {
      ...defaultProject,
      id: 'prj_project',
      name: 'fresh-name',
      accountId: orgId,
      buildCommand: 'fresh-build',
    };
    useProject(project);
    const fetchSpy = vi.spyOn(client, 'fetch');

    const link = await getLinkedProject(client, {
      cwd,
      skipOwnerLookup: true,
    });

    expect(link).toMatchObject({
      status: 'linked',
      org: { id: orgId, type, slug: '' },
      project,
      orgId,
    });
    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      '/v9/projects/prj_project',
    ]);
  });

  it('still requires project access when skipping owner lookup', async () => {
    const cwd = fixture('vercel-pull-next');
    useUnknownProject();
    const fetchSpy = vi.spyOn(client, 'fetch');

    const link = await getLinkedProject(client, {
      cwd,
      skipOwnerLookup: true,
    });

    expect(link.status).toBe('not_linked');
    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      '/v9/projects/vercel-pull-next',
    ]);
  });

  it('uses project.json settings when the remote lookup is skipped', async () => {
    const cwd = setupTmpDir('local-project-link');
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel/project.json'), {
      orgId: 'team_local',
      projectId: 'prj_local',
      projectName: 'local-project',
      settings: {
        createdAt: 123,
        framework: 'nextjs',
        rootDirectory: 'app',
      },
    });

    const link = await getLinkedProject(client, {
      cwd,
      skipRemoteLookup: true,
    });

    expect(link).toMatchObject({
      status: 'linked',
      org: {
        id: 'team_local',
        slug: '',
        type: 'team',
      },
      project: {
        id: 'prj_local',
        accountId: 'team_local',
        name: 'local-project',
        framework: 'nextjs',
        rootDirectory: 'app',
      },
      orgId: 'team_local',
    });
    expect(link.status === 'linked' && isRemoteLookupSkippedLink(link)).toBe(
      true
    );
  });

  describe('with a repository root in project.json', () => {
    async function setupLink() {
      const cwd = setupTmpDir('project-link-with-repo-root');
      await mkdirp(join(cwd, '.vercel'));
      await writeJSON(join(cwd, '.vercel/project.json'), {
        orgId: 'team_dummy',
        projectId: 'prj_local',
        projectName: 'local-project',
        repoRoot: setupTmpDir('another-directory'),
        projectRootDirectory: 'another-root',
      });
      return cwd;
    }

    function useLinkedProject() {
      useProject({
        ...defaultProject,
        accountId: 'team_dummy',
        id: 'prj_local',
        name: 'local-project',
      });
    }

    it.each([
      {
        name: 'when the remote lookup is skipped',
        options: { skipRemoteLookup: true },
        mock: () => {},
      },
      {
        name: 'when the project is read',
        options: {},
        mock: () => {
          useUser();
          useTeams('team_dummy');
          useLinkedProject();
        },
      },
      {
        name: 'when the owner lookup is unavailable',
        options: { allowOwnerLookupFallback: true },
        mock: () => {
          useUser();
          useTeams('team_dummy', { failNoAccess: true });
          useLinkedProject();
        },
      },
      {
        name: 'when the project is named explicitly',
        options: { projectName: 'prj_local', projectNameIsExplicit: true },
        mock: () => {
          useUser();
          useTeams('team_dummy');
          useLinkedProject();
        },
      },
    ])('does not use it $name', async ({ options, mock }) => {
      const cwd = await setupLink();
      mock();

      const link = await getLinkedProject(client, { cwd, ...options });

      if (link.status !== 'linked') {
        throw new Error('Expected to be linked');
      }
      expect(link.project.id).toEqual('prj_local');
      expect(link.repoRoot).toBeUndefined();
      expect(link.projectRootDirectory).toBeUndefined();
      expect(link.project.rootDirectory).not.toEqual('another-root');
    });
  });

  it('fetches the project when a link has an ID unsafe in a URL', async () => {
    const cwd = setupTmpDir('unsafe-project-link');
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel/project.json'), {
      orgId: 'team_local',
      projectId: '../prj_local',
      projectName: 'local-project',
    });
    useUser();
    useTeams('team_local');

    const link = await getLinkedProject(client, {
      cwd,
      skipRemoteLookup: true,
    });

    expect(link.status === 'linked' && isRemoteLookupSkippedLink(link)).toBe(
      false
    );
  });

  it.each([
    { directory: '.', expectedRootDirectory: null },
    { directory: 'apps/web', expectedRootDirectory: 'apps/web' },
  ])('maps repo directory $directory to project root $expectedRootDirectory', async ({
    directory,
    expectedRootDirectory,
  }) => {
    const repoRoot = setupTmpDir(`repo-project-link-${directory}`);
    const projectCwd = directory === '.' ? repoRoot : join(repoRoot, directory);
    await mkdirp(projectCwd);
    await mkdirp(join(repoRoot, '.vercel'));
    await writeJSON(join(repoRoot, '.vercel/repo.json'), {
      remoteName: 'origin',
      projects: [
        {
          id: 'prj_repo',
          name: 'repo-project',
          orgId: 'team_local',
          directory,
        },
      ],
    });

    const link = await getLinkedProject(client, {
      cwd: projectCwd,
      skipRemoteLookup: true,
    });

    expect(link).toMatchObject({
      status: 'linked',
      project: {
        id: 'prj_repo',
        rootDirectory: expectedRootDirectory,
      },
      projectRootDirectory: directory,
    });
  });

  it('should fail to return a link when token is missing', async () => {
    const cwd = fixture('vercel-pull-next');

    useUser();
    useTeams('team_dummy', { failMissingToken: true });
    useProject({
      ...defaultProject,
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });

    let link: UnPromisify<ReturnType<typeof getLinkedProject>> | undefined;
    let error: Error | undefined;
    try {
      link = await getLinkedProject(client, { cwd });
    } catch (err) {
      error = err as Error;
    }

    expect(link).toBeUndefined();

    if (!error) {
      throw new Error(`Expected an error to be thrown.`);
    }
    expect(error.message).toBe(
      'The specified token is not valid. Use `vercel login` to generate a new token.'
    );
  });

  it('should fail to return a link when token is invalid', async () => {
    const cwd = fixture('vercel-pull-next');

    useUser();
    useTeams('team_dummy', { failInvalidToken: true });
    useProject({
      ...defaultProject,
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });

    let link: UnPromisify<ReturnType<typeof getLinkedProject>> | undefined;
    let error: Error | undefined;
    try {
      link = await getLinkedProject(client, { cwd });
    } catch (err) {
      error = err as Error;
    }

    expect(link).toBeUndefined();

    if (!error) {
      throw new Error(`Expected an error to be thrown.`);
    }
    expect(error.message).toBe(
      'The specified token is not valid. Use `vercel login` to generate a new token.'
    );
  });

  it('should fail to return a link when no access to team', async () => {
    const cwd = fixture('vercel-pull-next');

    useUser();
    useTeams('team_dummy', { failNoAccess: true });
    useProject({
      ...defaultProject,
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });

    let link: UnPromisify<ReturnType<typeof getLinkedProject>> | undefined;
    let error: Error | undefined;
    try {
      link = await getLinkedProject(client, { cwd });
    } catch (err) {
      error = err as Error;
    }

    expect(link).toBeUndefined();

    if (!error) {
      throw new Error(`Expected an error to be thrown.`);
    }
    expect(error.message).toBe(
      'Could not retrieve Project Settings. To link your Project, remove the `.vercel` directory and deploy again.'
    );
  });

  it('should fail to return a link when team request fails with a custom 403 code', async () => {
    const cwd = fixture('vercel-pull-next');

    useUser();
    useTeams('team_dummy', { failWithCustom403Code: true });
    useProject({
      ...defaultProject,
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });

    let link: UnPromisify<ReturnType<typeof getLinkedProject>> | undefined;
    let error: Error | undefined;
    try {
      link = await getLinkedProject(client, { cwd });
    } catch (err) {
      error = err as Error;
    }

    expect(link).toBeUndefined();

    if (!error) {
      throw new Error(`Expected an error to be thrown.`);
    }
    expect(error.message).toBe(
      'You are not authorized to read this team. (403)'
    );
  });

  it('should return a linked project when owner lookup fallback is allowed', async () => {
    const cwd = fixture('vercel-pull-next');

    useUser();
    useTeams('team_dummy', { failNoAccess: true });
    useProject({
      ...defaultProject,
      accountId: 'team_dummy',
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });

    const link = await getLinkedProject(client, {
      cwd,
      allowOwnerLookupFallback: true,
    });

    if (link.status !== 'linked') {
      throw new Error('Expected to be linked');
    }
    expect(link.org).toEqual({
      type: 'team',
      id: 'team_dummy',
      slug: 'team_dummy',
    });
    expect(link.project.id).toEqual('vercel-pull-next');
    expect(link.orgId).toEqual('team_dummy');
    expect(isOwnerLookupUnavailableLink(link)).toEqual(true);
  });

  it('should preserve repo link metadata when owner lookup fallback is allowed', async () => {
    const cwd = fixture('monorepo-link');

    useUser();
    useTeams('team_dummy', { failNoAccess: true });
    useProject({
      ...defaultProject,
      accountId: 'team_dummy',
      id: 'QmX6P93ChNDoZP',
      name: 'monorepo-marketing',
    });

    const link = await getLinkedProject(client, {
      cwd: join(cwd, 'marketing/subdir'),
      allowOwnerLookupFallback: true,
    });

    if (link.status !== 'linked') {
      throw new Error('Expected to be linked');
    }
    expect(link.project.id).toEqual('QmX6P93ChNDoZP');
    expect(link.repoRoot).toEqual(cwd);
    expect(link.projectRootDirectory).toEqual('marketing');
    expect(link.orgId).toEqual('team_dummy');
    expect(isOwnerLookupUnavailableLink(link)).toEqual(true);
  });

  it('should still require project lookup when owner lookup fallback is allowed', async () => {
    const cwd = fixture('vercel-pull-next');

    useUser();
    useTeams('team_dummy', { failNoAccess: true });
    useUnknownProject();

    const link = await getLinkedProject(client, {
      cwd,
      allowOwnerLookupFallback: true,
    });

    expect(link.status).toEqual('not_linked');
  });

  it('should not use owner lookup fallback for unrelated 403 errors', async () => {
    const cwd = fixture('vercel-pull-next');

    useUser();
    useTeams('team_dummy', { failWithCustom403Code: true });
    useProject({
      ...defaultProject,
      accountId: 'team_dummy',
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });

    await expect(
      getLinkedProject(client, { cwd, allowOwnerLookupFallback: true })
    ).rejects.toThrow('You are not authorized to read this team. (403)');
  });

  it('should return link with `project.json`', async () => {
    const cwd = fixture('vercel-pull-next');

    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });

    const link = await getLinkedProject(client, { cwd });
    if (link.status !== 'linked') {
      throw new Error('Expected to be linked');
    }
    expect(link.org.id).toEqual('team_dummy');
    expect(link.org.type).toEqual('team');
    expect(link.project.id).toEqual('vercel-pull-next');
    expect(link.repoRoot).toBeUndefined();
  });

  it('ignores `repoRoot` from `project.json`', async () => {
    const cwd = setupTmpDir('local-project-link-repo-root');
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel/project.json'), {
      orgId: 'team_local',
      projectId: 'prj_local',
      projectName: 'local-project',
      repoRoot: join(cwd, '..'),
    });

    const link = await getLinkedProject(client, {
      cwd,
      skipRemoteLookup: true,
    });
    if (link.status !== 'linked') {
      throw new Error('Expected to be linked');
    }
    expect(link.project.id).toEqual('prj_local');
    expect(link.repoRoot).toBeUndefined();
  });

  it('should return link with `repo.json`', async () => {
    const cwd = fixture('monorepo-link');

    useUser();
    useTeams('team_dummy');

    // dashboard
    useProject({
      ...defaultProject,
      id: 'QmbKpqpiUqbcke',
      name: 'monorepo-dashboard',
    });
    let link = await getLinkedProject(client, {
      cwd: join(cwd, 'dashboard'),
    });
    if (link.status !== 'linked') {
      throw new Error('Expected to be linked');
    }
    expect(link.org.id).toEqual('team_dummy');
    expect(link.org.type).toEqual('team');
    expect(link.project.id).toEqual('QmbKpqpiUqbcke');
    expect(link.repoRoot).toEqual(cwd);

    // marketing
    useProject({
      ...defaultProject,
      id: 'QmX6P93ChNDoZP',
      name: 'monorepo-marketing',
    });
    link = await getLinkedProject(client, {
      cwd: join(cwd, 'marketing/subdir'),
    });
    if (link.status !== 'linked') {
      throw new Error('Expected to be linked');
    }
    expect(link.org.id).toEqual('team_dummy');
    expect(link.org.type).toEqual('team');
    expect(link.project.id).toEqual('QmX6P93ChNDoZP');
    expect(link.repoRoot).toEqual(cwd);

    // blog
    useProject({
      ...defaultProject,
      id: 'QmScb7GPQt6gsS',
      name: 'monorepo-blog',
    });
    link = await getLinkedProject(client, { cwd: join(cwd, 'blog') });
    if (link.status !== 'linked') {
      throw new Error('Expected to be linked');
    }
    expect(link.org.id).toEqual('team_dummy');
    expect(link.org.type).toEqual('team');
    expect(link.project.id).toEqual('QmScb7GPQt6gsS');
    expect(link.repoRoot).toEqual(cwd);
  });

  it('should prefer `project.json` over `repo.json` when both exist', async () => {
    const repoRoot = setupTmpDir('project-link-precedence');
    const cwd = join(repoRoot, 'apps', 'docs');

    // Repo-level link that would normally require disambiguation.
    await mkdirp(join(repoRoot, '.vercel'));
    await writeJSON(join(repoRoot, '.vercel', 'repo.json'), {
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

    // Explicit directory-level link should win.
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: 'team_dummy',
      projectId: 'project-json-project',
      projectName: 'project-json-project',
    });

    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'project-json-project',
      name: 'project-json-project',
    });

    const selectSpy = vi.spyOn(client.input, 'select');
    const link = await getLinkedProject(client, { cwd });

    // If repo.json was consulted, we'd have prompted to disambiguate.
    expect(selectSpy).not.toHaveBeenCalled();
    selectSpy.mockRestore();

    if (link.status !== 'linked') {
      throw new Error('Expected to be linked');
    }
    expect(link.project.id).toEqual('project-json-project');
    expect(link.repoRoot).toBeUndefined();
  });

  it('should let explicit projectName override `project.json`', async () => {
    const cwd = setupTmpDir('project-name-over-project-json');
    const vercelDir = join(cwd, '.vercel');
    await mkdirp(vercelDir);
    await writeJSON(join(vercelDir, 'project.json'), {
      orgId: 'team_dummy',
      projectId: 'linked-project',
      projectName: 'linked-project',
    });

    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'explicit-project',
      name: 'explicit-project',
      accountId: 'team_dummy',
    });

    process.env.VERCEL_ORG_ID = 'team_dummy';
    process.env.VERCEL_PROJECT_ID = 'stale-project';
    try {
      const link = await getLinkedProject(client, {
        cwd,
        projectName: 'explicit-project',
        projectNameIsExplicit: true,
      });
      if (link.status !== 'linked') {
        throw new Error('Expected to be linked');
      }
      expect(link.project.id).toEqual('explicit-project');
      expect(link.repoRoot).toBeUndefined();
    } finally {
      delete process.env.VERCEL_ORG_ID;
      delete process.env.VERCEL_PROJECT_ID;
    }
  });

  it('should ignore malformed local metadata when environment IDs provide the scope', async () => {
    const cwd = setupTmpDir('env-scope-malformed-project-json');
    const vercelDir = join(cwd, '.vercel');
    await mkdirp(vercelDir);
    await writeFile(join(vercelDir, 'project.json'), '{ malformed');

    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'explicit-project',
      name: 'explicit-project',
      accountId: 'team_dummy',
    });

    process.env.VERCEL_ORG_ID = 'team_dummy';
    process.env.VERCEL_PROJECT_ID = 'stale-project';
    try {
      const link = await getLinkedProject(client, {
        cwd,
        projectName: 'explicit-project',
        projectNameIsExplicit: true,
      });
      expect(link.status).toEqual('linked');
    } finally {
      delete process.env.VERCEL_ORG_ID;
      delete process.env.VERCEL_PROJECT_ID;
    }
  });

  it('should let explicit projectName override repo path auto-selection', async () => {
    const cwd = fixture('monorepo-link');

    useUser();
    useTeams('team_dummy');
    client.config.currentTeam = 'team_default';
    let requestedTeamId: unknown;
    const project = {
      ...defaultProject,
      id: 'QmX6P93ChNDoZP',
      name: 'monorepo-marketing',
      accountId: 'team_dummy',
    };
    client.scenario.get('/v9/projects/monorepo-marketing', (req, res) => {
      requestedTeamId = req.query.teamId;
      res.json(project);
    });

    const link = await getLinkedProject(client, {
      cwd: join(cwd, 'dashboard'),
      projectName: 'monorepo-marketing',
      projectNameIsExplicit: true,
    });
    if (link.status !== 'linked') {
      throw new Error('Expected to be linked');
    }
    expect(link.project.id).toEqual('QmX6P93ChNDoZP');
    expect(link.repoRoot).toEqual(cwd);
    expect(link.projectRootDirectory).toEqual('marketing');
    expect(requestedTeamId).toEqual('team_dummy');
  });

  it('should constrain explicit project lookup to the selected scope', async () => {
    const cwd = setupTmpDir('explicit-project-scope');
    const project = {
      ...defaultProject,
      id: 'prj_scoped',
      name: 'scoped-project',
      accountId: 'team_scope',
    };
    let requestedTeamId: unknown;

    useUser();
    useTeams('team_scope');
    client.config.currentTeam = 'team_scope';
    client.scenario.get('/v9/projects/scoped-project', (req, res) => {
      requestedTeamId = req.query.teamId;
      res.json(project);
    });

    const link = await getLinkedProject(client, {
      cwd,
      projectName: 'scoped-project',
      projectNameIsExplicit: true,
      scopeIsExplicit: true,
    });

    expect(requestedTeamId).toEqual('team_scope');
    expect(link.status).toEqual('linked');
  });

  it('should ignore conflicting local metadata when scope is explicit', async () => {
    const cwd = setupTmpDir('explicit-scope-conflicting-metadata');
    await mkdirp(join(cwd, '.vercel'));
    await mkdirp(join(cwd, '.now'));
    const project = {
      ...defaultProject,
      id: 'prj_explicit',
      name: 'explicit-project',
      accountId: 'team_scope',
    };

    useUser();
    useTeams('team_scope');
    client.config.currentTeam = 'team_scope';
    useProject(project);

    const link = await getLinkedProject(client, {
      cwd,
      projectName: 'explicit-project',
      projectNameIsExplicit: true,
      scopeIsExplicit: true,
    });

    expect(link.status).toEqual('linked');
  });

  it('should return link with legacy `repo.json` (top-level orgId)', async () => {
    const cwd = fixture('monorepo-link-legacy');

    useUser();
    useTeams('team_dummy');

    useProject({
      ...defaultProject,
      id: 'QmbKpqpiUqbcke',
      name: 'monorepo-dashboard',
    });
    const link = await getLinkedProject(client, {
      cwd: join(cwd, 'dashboard'),
    });
    if (link.status !== 'linked') {
      throw new Error('Expected to be linked');
    }
    // Should fall back to top-level orgId when project-level orgId is not set
    expect(link.org.id).toEqual('team_dummy');
    expect(link.org.type).toEqual('team');
    expect(link.project.id).toEqual('QmbKpqpiUqbcke');
    expect(link.repoRoot).toEqual(cwd);
  });

  it('should show project selector prompt link with `repo.json`', async () => {
    const cwd = fixture('monorepo-link');

    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'QmbKpqpiUqbcke',
      name: 'monorepo-dashboard',
    });

    const linkPromise = getLinkedProject(client, { cwd });

    // wait for prompt
    await expect(client.stderr).toOutput('Please select a Project:');

    // make selection
    client.stdin.write('\r');

    const link = await linkPromise;
    if (link.status !== 'linked') {
      throw new Error('Expected to be linked');
    }
    expect(link.org.id).toEqual('team_dummy');
    expect(link.org.type).toEqual('team');
    expect(link.project.id).toEqual('QmbKpqpiUqbcke');
    expect(link.repoRoot).toEqual(cwd);
  });

  it('strips terminal controls from `repo.json` project names in the selector', async () => {
    const cwd = setupTmpDir('repo-link-spoofed-names');
    await mkdirp(join(cwd, '.vercel'));
    const projects = [
      { name: 'app\u001b[2K\rPick me', directory: 'a' },
      { name: 'web\u202Ehidden', directory: 'b' },
      { name: 'line\nbreak', directory: 'c' },
    ].map((project, index) => ({
      ...project,
      id: `prj_${index}`,
      orgId: 'team_dummy',
    }));
    await writeJSON(join(cwd, '.vercel/repo.json'), {
      remoteName: 'origin',
      projects,
    });
    const select = vi
      .spyOn(client.input, 'select')
      .mockResolvedValue(projects[0] as never);

    await getLinkedProject(client, { cwd }).catch(() => undefined);

    const names = select.mock.calls[0][0].choices.map(choice =>
      'name' in choice ? choice.name : undefined
    );
    expect(names).toEqual(['appPick me', 'webhidden', 'line\\nbreak']);
  });

  it('should auto-select project with `repo.json` when projectName is provided', async () => {
    const cwd = fixture('monorepo-link');

    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'QmX6P93ChNDoZP',
      name: 'monorepo-marketing',
    });

    // When projectName is provided, it should auto-select without prompting
    const link = await getLinkedProject(client, {
      cwd,
      projectName: 'monorepo-marketing',
    });
    if (link.status !== 'linked') {
      throw new Error('Expected to be linked');
    }
    expect(link.org.id).toEqual('team_dummy');
    expect(link.org.type).toEqual('team');
    expect(link.project.id).toEqual('QmX6P93ChNDoZP');
    expect(link.repoRoot).toEqual(cwd);
  });

  it('should auto-select first matching project when projectName matches in `repo.json`', async () => {
    const cwd = fixture('monorepo-link');

    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'QmScb7GPQt6gsS',
      name: 'monorepo-blog',
    });

    // When projectName is provided, it should auto-select without prompting
    const link = await getLinkedProject(client, {
      cwd,
      projectName: 'monorepo-blog',
    });
    if (link.status !== 'linked') {
      throw new Error('Expected to be linked');
    }
    expect(link.org.id).toEqual('team_dummy');
    expect(link.org.type).toEqual('team');
    expect(link.project.id).toEqual('QmScb7GPQt6gsS');
    expect(link.repoRoot).toEqual(cwd);
  });

  it('should auto-select project in `repo.json` when projectName matches by ID', async () => {
    const cwd = fixture('monorepo-link');

    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'QmX6P93ChNDoZP',
      name: 'monorepo-marketing',
    });

    const selectSpy = vi.spyOn(client.input, 'select');
    const link = await getLinkedProject(client, {
      cwd,
      projectName: 'QmX6P93ChNDoZP',
    });
    expect(selectSpy).not.toHaveBeenCalled();
    selectSpy.mockRestore();

    if (link.status !== 'linked') {
      throw new Error('Expected to be linked');
    }
    expect(link.project.id).toEqual('QmX6P93ChNDoZP');
    expect(link.repoRoot).toEqual(cwd);
  });

  it('should resolve an explicit projectName via API when no local link exists', async () => {
    const cwd = setupTmpDir('no-local-link');

    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'prj_api_fallback',
      name: 'api-fallback-project',
      accountId: 'team_dummy',
    });

    const link = await getLinkedProject(client, {
      cwd,
      projectName: 'api-fallback-project',
      projectNameIsExplicit: true,
    });
    if (link.status !== 'linked') {
      throw new Error('Expected to be linked');
    }
    expect(link.org.id).toEqual('team_dummy');
    expect(link.org.type).toEqual('team');
    expect(link.project.id).toEqual('prj_api_fallback');
    expect(link.repoRoot).toBeUndefined();
  });

  it('should not fall back when an explicit projectName does not exist', async () => {
    const cwd = setupTmpDir('no-local-link-not-found');

    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'env-project',
      name: 'env-project',
      accountId: 'team_dummy',
    });
    useUnknownProject();

    process.env.VERCEL_ORG_ID = 'team_dummy';
    process.env.VERCEL_PROJECT_ID = 'env-project';
    try {
      const link = await getLinkedProject(client, {
        cwd,
        projectName: 'definitely-missing',
        projectNameIsExplicit: true,
      });
      expect(link.status).toEqual('not_linked');
      expect(link.orgId).toEqual('team_dummy');
    } finally {
      delete process.env.VERCEL_ORG_ID;
      delete process.env.VERCEL_PROJECT_ID;
    }
  });

  it('should not call API fallback when no projectName is provided', async () => {
    const cwd = setupTmpDir('no-link-no-flag');

    useUser();
    useTeams('team_dummy');

    const link = await getLinkedProject(client, { cwd });
    expect(link.status).toEqual('not_linked');
  });

  it('should not call the API when projectName is implicit', async () => {
    const cwd = setupTmpDir('no-link-implicit-name');

    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'prj_should_not_match',
      name: 'no-link-implicit-name',
      accountId: 'team_dummy',
    });

    // Protects callers like `vercel deploy` that pass a directory-derived
    // `projectName` and rely on `setupAndLink` running interactively.
    const link = await getLinkedProject(client, {
      cwd,
      projectName: 'no-link-implicit-name',
    });
    expect(link.status).toEqual('not_linked');
  });
});

describe('getLinkedProjectIdSync', () => {
  it('reads the project ID from a valid link', async () => {
    const directory = setupTmpDir('sync-valid-link');
    await mkdirp(directory);
    await writeJSON(join(directory, 'project.json'), {
      projectId: 'prj_1',
      orgId: 'team_1',
    });

    expect(getLinkedProjectIdSync(directory)).toBe('prj_1');
  });

  it('returns nothing for a missing, invalid, or settings-only link', async () => {
    const missing = setupTmpDir('sync-missing-link');
    const invalid = setupTmpDir('sync-invalid-link');
    const settingsOnly = setupTmpDir('sync-settings-only-link');
    await mkdirp(invalid);
    await mkdirp(settingsOnly);
    await writeFile(join(invalid, 'project.json'), '{not json');
    await writeJSON(join(settingsOnly, 'project.json'), {
      settings: { framework: 'nextjs' },
    });

    expect(getLinkedProjectIdSync(missing)).toBeUndefined();
    expect(getLinkedProjectIdSync(invalid)).toBeUndefined();
    expect(getLinkedProjectIdSync(settingsOnly)).toBeUndefined();
  });
});

describe('getProjectLink', () => {
  it.each([
    [undefined, undefined],
    ['app', true],
  ])('ignores repoRoot and projectRootDirectory in project.json (name %s)', async (projectName, explicit) => {
    const cwd = setupTmpDir('planted-repo-root');
    await mkdirp(join(cwd, '.vercel'));
    await writeJSON(join(cwd, '.vercel', 'project.json'), {
      projectId: 'proj_x',
      orgId: 'team_x',
      projectName: 'app',
      repoRoot: '/',
      projectRootDirectory: '..',
    });

    const link = await getProjectLink(client, cwd, projectName, explicit);

    expect(link).toMatchObject({ projectId: 'proj_x', orgId: 'team_x' });
    expect(link).not.toHaveProperty('repoRoot');
    expect(link).not.toHaveProperty('projectRootDirectory');
  });
});

describe('linkFolderToProject', () => {
  it('refuses to link through a symlinked .vercel directory', async () => {
    const directory = setupTmpDir('symlinked-vercel');
    const outside = setupTmpDir('outside-vercel');
    await symlink(outside, join(directory, '.vercel'));

    await expect(
      linkFolderToProject(
        client,
        directory,
        { projectId: 'proj_x', orgId: 'team_x' },
        'app',
        'team_x',
        'link',
        true,
        false
      )
    ).rejects.toThrow(/symbolic link/);
  });

  const linkApp = (directory: string) =>
    linkFolderToProject(
      client,
      directory,
      { projectId: 'proj_x', orgId: 'team_x' },
      'app',
      'team_x',
      'link',
      true,
      false
    );

  it('does not write project.json through a symbolic link', async () => {
    const directory = setupTmpDir('symlinked-project-json');
    const outside = setupTmpDir('outside-project-json');
    // The link has no target. A write through it creates the file outside.
    const target = join(outside, 'created.json');
    await mkdirp(join(directory, '.vercel'));
    await symlink(target, join(directory, '.vercel', 'project.json'));

    await expect(linkApp(directory)).rejects.toThrow(/symbolic link/);

    expect(await pathExists(target)).toBe(false);
    expect(await pathExists(join(directory, '.vercel', 'README.txt'))).toBe(
      false
    );
  });

  it('does not write README.txt through a symbolic link', async () => {
    const directory = setupTmpDir('symlinked-readme');
    const outside = setupTmpDir('outside-readme');
    const target = join(outside, 'target.txt');
    await writeFile(target, 'untouched');
    await mkdirp(join(directory, '.vercel'));
    await symlink(target, join(directory, '.vercel', 'README.txt'));

    await expect(linkApp(directory)).rejects.toThrow(/symbolic link/);

    expect(await readFile(target, 'utf8')).toBe('untouched');
    // The check runs before the first write.
    expect(await pathExists(join(directory, '.vercel', 'project.json'))).toBe(
      false
    );
  });

  it('does not write the link files below a symlinked directory of the path', async () => {
    const checkout = setupTmpDir('checkout');
    const outside = setupTmpDir('outside-directory');
    await mkdirp(join(outside, 'app'));
    await symlink(outside, join(checkout, 'packages'));
    client.cwd = checkout;

    // The directory argument goes through `packages`, a symbolic link.
    await expect(linkApp(join(client.cwd, 'packages', 'app'))).rejects.toThrow(
      /symbolic link/
    );

    expect(await pathExists(join(outside, 'app', '.vercel'))).toBe(false);
    expect(await pathExists(join(outside, 'app', '.gitignore'))).toBe(false);
  });

  it('writes the link files of a regular .vercel directory', async () => {
    const directory = setupTmpDir('regular-vercel');

    await linkApp(directory);

    expect(
      await readFile(join(directory, '.vercel', 'project.json'), 'utf8')
    ).toBe('{"projectId":"proj_x","orgId":"team_x","projectName":"app"}');
    expect(
      await readFile(join(directory, '.vercel', 'README.txt'), 'utf8')
    ).toContain('Why do I have a folder named ".vercel" in my project?');
  });
});

describe('getLinkedProject project-root resolution', () => {
  beforeEach(() => {
    client.reset();
    useUser();
  });

  afterEach(() => {
    delete process.env.VERCEL_ORG_ID;
    delete process.env.VERCEL_PROJECT_ID;
    vi.restoreAllMocks();
  });

  it('skips resolveProjectCwd when skipProjectRootResolution is true', async () => {
    const spy = vi.spyOn(findProjectRoot, 'resolveProjectCwd');
    const root = setupTmpDir('skip-root-resolution');
    await mkdirp(join(root, '.vercel'));
    await writeJSON(join(root, '.vercel', 'project.json'), {
      orgId: 'team_parent',
      projectId: 'proj_parent',
    });
    const sub = join(root, 'service');
    await mkdirp(sub);
    client.cwd = sub;

    const result = await getLinkedProject(client, {
      skipProjectRootResolution: true,
    });

    expect(spy).not.toHaveBeenCalled();
    expect(result.status).toBe('not_linked');
  });

  it('skips resolveProjectCwd when VERCEL_ORG_ID and VERCEL_PROJECT_ID are set', async () => {
    const spy = vi.spyOn(findProjectRoot, 'resolveProjectCwd');
    const team = useTeam('team_env');
    useProject({
      ...defaultProject,
      id: 'proj_env',
      accountId: team.id,
    });
    process.env.VERCEL_ORG_ID = team.id;
    process.env.VERCEL_PROJECT_ID = 'proj_env';

    const result = await getLinkedProject(client);

    expect(spy).not.toHaveBeenCalled();
    expect(result.status).toBe('linked');
    if (result.status === 'linked') {
      expect(result.project.id).toBe('proj_env');
      expect(result.org.id).toBe(team.id);
    }
  });
});
