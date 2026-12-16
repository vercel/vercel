import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { readFile, symlink } from 'node:fs/promises';
import { join, normalize, sep } from 'node:path';
import { mkdirp, outputFile, outputJSON, readJSON, writeJSON } from 'fs-extra';
import { defaultProject } from '../../../mocks/project';
import { client } from '../../../mocks/client';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { started } from '../../../helpers/child-process-starts';
import type { RepoProjectConfig } from '../../../../src/util/link/repo';
import {
  addRepoLink,
  ensureRepoLink,
  findProjectsFromPath,
  findRepoRoot,
  getRepoLink,
  linkRepoProject,
} from '../../../../src/util/link/repo';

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

// Root of `vercel/vercel` repo
const vercelRepoRoot = join(__dirname, '../../../../../..');

/**
 * Normalizes a path for comparison across platforms.
 * On Windows, git returns paths with forward slashes, but Node.js uses backslashes.
 */
function normalizePath(p: string | undefined): string | undefined {
  if (p === undefined) return undefined;
  return normalize(p);
}

describe('findRepoRoot()', () => {
  it('should find Git repo root from root', async () => {
    const repoRoot = await findRepoRoot(vercelRepoRoot);
    expect(normalizePath(repoRoot)).toEqual(normalizePath(vercelRepoRoot));
  });

  it('should find Git repo root sub directory', async () => {
    const repoRoot = await findRepoRoot(__dirname);
    expect(normalizePath(repoRoot)).toEqual(normalizePath(vercelRepoRoot));
  });

  it('should return `undefined` when no Git root found', async () => {
    const repoRoot = await findRepoRoot(tmpdir());
    expect(repoRoot).toEqual(undefined);
  });

  it('should ask Git for the root by default', async () => {
    const root = setupTmpDir();
    await mkdirp(join(root, '.git'));

    expect(await findRepoRoot(root)).toEqual(root);
    expect(started).toEqual(['git']);
  });

  describe('with `git: false`', () => {
    it('should find the root from a `.git` directory and start no Git process', async () => {
      const root = setupTmpDir();
      await mkdirp(join(root, '.git'));
      const start = join(root, 'apps', 'web');
      await mkdirp(start);

      expect(await findRepoRoot(start, { git: false })).toEqual(root);
      expect(started).toEqual([]);
    });

    it('should find the root of a Git worktree from its `.git` pointer file', async () => {
      const worktree = setupTmpDir();
      await outputFile(
        join(worktree, '.git'),
        'gitdir: /repo/.git/worktrees/feature\n'
      );
      const start = join(worktree, 'apps', 'web');
      await mkdirp(start);

      expect(await findRepoRoot(start, { git: false })).toEqual(worktree);
      expect(started).toEqual([]);
    });

    it('should find a Git worktree that is inside the main checkout', async () => {
      const main = setupTmpDir();
      await mkdirp(join(main, '.git', 'worktrees', 'feature'));
      const worktree = join(main, '.worktrees', 'feature');
      await outputFile(
        join(worktree, '.git'),
        `gitdir: ${join(main, '.git', 'worktrees', 'feature')}\n`
      );
      const start = join(worktree, 'src');
      await mkdirp(start);

      expect(await findRepoRoot(start, { git: false })).toEqual(worktree);
      expect(started).toEqual([]);
    });

    it('should find a linked repository above a Git worktree', async () => {
      const root = setupTmpDir();
      await outputJSON(join(root, '.vercel', 'repo.json'), {
        remoteName: 'origin',
        projects: [],
      });
      const worktree = join(root, 'worktrees', 'feature');
      await outputFile(
        join(worktree, '.git'),
        'gitdir: /repo/.git/worktrees/feature\n'
      );

      expect(await findRepoRoot(worktree, { git: false })).toEqual(root);
      expect(started).toEqual([]);
    });

    it('should return `undefined` when no `.git` is found', async () => {
      const directory = setupTmpDir();

      expect(await findRepoRoot(directory, { git: false })).toEqual(undefined);
      expect(started).toEqual([]);
    });
  });
});

describe('getRepoLink()', () => {
  it('should ask Git for the root by default', async () => {
    const directory = setupTmpDir();
    await mkdirp(join(directory, '.git'));

    const repoLink = await getRepoLink(client, directory);

    expect(repoLink?.rootPath).toEqual(directory);
    expect(started).toEqual(['git']);
  });

  it('should start no Git process when the client finds repositories from the filesystem only', async () => {
    const root = setupTmpDir();
    await outputFile(
      join(root, '.git'),
      'gitdir: /repo/.git/worktrees/feature\n'
    );
    client.filesystemOnlyRepoDiscovery = true;

    const repoLink = await getRepoLink(client, root);

    expect(repoLink?.rootPath).toEqual(root);
    expect(repoLink?.repoConfig).toEqual(undefined);
    expect(started).toEqual([]);
  });
});

describe('findProjectsFromPath()', () => {
  const projects: RepoProjectConfig[] = [
    { id: 'root', name: 'r', directory: '.' },
    { id: 'site', name: 'a', directory: 'apps/site' },
    { id: 'site2', name: 'a', directory: 'apps/site2' },
    { id: 'other', name: 'b', directory: 'apps/other' },
    { id: 'duplicate', name: 'd', directory: 'apps/other' },
    { id: 'nested', name: 'n', directory: 'apps/other/nested' },
  ];

  it.each([
    { ids: ['root'], path: '.' },
    { ids: ['root'], path: 'lib' },
    { ids: ['site'], path: `apps${sep}site` },
    { ids: ['site'], path: `apps${sep}site${sep}components` },
    { ids: ['site2'], path: `apps${sep}site2` },
    { ids: ['site2'], path: `apps${sep}site2${sep}inner` },
    { ids: ['other', 'duplicate'], path: `apps${sep}other` },
    { ids: ['other', 'duplicate'], path: `apps${sep}other${sep}lib` },
    { ids: ['nested'], path: `apps${sep}other${sep}nested` },
    { ids: ['nested'], path: `apps${sep}other${sep}nested${sep}foo` },
  ])('should find Project "$id" for path "$path"', ({ path, ids }) => {
    const actual = findProjectsFromPath(projects, path);
    expect(actual.map(a => a.id)).toEqual(ids);
  });

  it('should return empty array when there are no matching Projects', () => {
    const actual = findProjectsFromPath([projects[1]], '.');
    expect(actual).toHaveLength(0);
  });
});

describe('linkRepoProject()', () => {
  it('refuses to write repo.json through a symlinked .vercel directory', async () => {
    const directory = setupTmpDir('symlinked-repo');
    const outside = setupTmpDir('outside-repo');
    const repoConfig = { remoteName: 'origin', projects: [] };
    await writeJSON(join(outside, 'repo.json'), repoConfig);
    await symlink(outside, join(directory, '.vercel'));

    await expect(
      linkRepoProject(client, directory, {
        project: { ...defaultProject, id: 'proj_x', name: 'app' },
        orgId: 'team_x',
        orgSlug: 'team_x',
        remoteName: 'origin',
      })
    ).rejects.toThrow(/symbolic link/);

    expect(await readJSON(join(outside, 'repo.json'))).toEqual(repoConfig);
  });

  it('refuses to write repo.json through a symbolic link at the file', async () => {
    const directory = setupTmpDir('symlinked-repo-json');
    const outside = setupTmpDir('outside-repo-json');
    const repoConfig = { remoteName: 'origin', projects: [] };
    await writeJSON(join(outside, 'repo.json'), repoConfig);
    await mkdirp(join(directory, '.vercel'));
    await symlink(
      join(outside, 'repo.json'),
      join(directory, '.vercel', 'repo.json')
    );

    await expect(
      linkRepoProject(client, directory, {
        project: { ...defaultProject, id: 'proj_x', name: 'app' },
        orgId: 'team_x',
        orgSlug: 'team_x',
        remoteName: 'origin',
      })
    ).rejects.toThrow(/symbolic link/);
    // These two stop before the questions and the API requests.
    await expect(
      ensureRepoLink(client, directory, { yes: true, overwrite: true })
    ).rejects.toThrow(/symbolic link/);
    await expect(addRepoLink(client, directory, { yes: true })).rejects.toThrow(
      /symbolic link/
    );

    expect(await readJSON(join(outside, 'repo.json'))).toEqual(repoConfig);
  });

  it('writes repo.json and the README of a regular .vercel directory', async () => {
    const directory = setupTmpDir('regular-repo');
    await mkdirp(join(directory, '.vercel'));
    await writeJSON(join(directory, '.vercel', 'repo.json'), {
      remoteName: 'origin',
      projects: [],
    });

    await linkRepoProject(client, directory, {
      project: { ...defaultProject, id: 'proj_x', name: 'app' },
      orgId: 'team_x',
      orgSlug: 'team_x',
      remoteName: 'origin',
    });

    // The format is the same as before: two spaces and a final newline.
    expect(
      await readFile(join(directory, '.vercel', 'repo.json'), 'utf8')
    ).toBe(
      `${JSON.stringify(
        {
          remoteName: 'origin',
          projects: [
            { id: 'proj_x', name: 'app', directory: '.', orgId: 'team_x' },
          ],
        },
        null,
        2
      )}\n`
    );
    expect(
      await readFile(join(directory, '.vercel', 'README.txt'), 'utf8')
    ).toContain('Why do I have a folder named ".vercel" in my project?');
  });
});
