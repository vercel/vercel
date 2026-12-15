import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tmpdir } from 'os';
import { join } from 'path';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'fs/promises';
import execa from 'execa';
import {
  findWorkspaceRootCandidates,
  resolvePerDirectoryLinkRoot,
} from '../../../../src/util/build/repo-root';

const mkdirp = (p: string) => mkdir(p, { recursive: true });

describe('repo-root', () => {
  let root: string;

  beforeEach(async () => {
    // realpath so macOS /var -> /private/var symlinks don't break equality.
    root = await realpath(await mkdtemp(join(tmpdir(), 'repo-root-')));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  describe('findWorkspaceRootCandidates', () => {
    it('detects a pnpm-workspace.yaml root from a nested app dir', async () => {
      const appDir = join(root, 'apps', 'api');
      await mkdirp(appDir);
      await writeFile(
        join(root, 'pnpm-workspace.yaml'),
        'packages:\n  - apps/*\n'
      );

      expect(findWorkspaceRootCandidates(appDir)).toEqual([
        { dir: root, type: 'pnpm' },
      ]);
    });

    it('detects an npm/yarn `workspaces` array in package.json', async () => {
      const appDir = join(root, 'packages', 'web');
      await mkdirp(appDir);
      await writeFile(
        join(root, 'package.json'),
        JSON.stringify({ name: 'monorepo', workspaces: ['packages/*'] })
      );

      expect(findWorkspaceRootCandidates(appDir)).toEqual([
        { dir: root, type: 'npm' },
      ]);
    });

    it('detects the `workspaces.packages` object form', async () => {
      const appDir = join(root, 'a', 'b');
      await mkdirp(appDir);
      await writeFile(
        join(root, 'package.json'),
        JSON.stringify({ workspaces: { packages: ['a/*'] } })
      );

      expect(findWorkspaceRootCandidates(appDir)).toEqual([
        { dir: root, type: 'npm' },
      ]);
    });

    it('returns nested workspace roots ordered outermost first', async () => {
      // Outer monorepo containing an inner package that is itself a workspace.
      const inner = join(root, 'packages', 'inner');
      const innerApp = join(inner, 'apps', 'svc');
      await mkdirp(innerApp);
      await writeFile(
        join(root, 'package.json'),
        JSON.stringify({ workspaces: ['packages/*'] })
      );
      await writeFile(
        join(inner, 'pnpm-workspace.yaml'),
        'packages:\n  - apps/*\n'
      );

      expect(findWorkspaceRootCandidates(innerApp)).toEqual([
        { dir: root, type: 'npm' },
        { dir: inner, type: 'pnpm' },
      ]);
    });

    it('ignores a package.json with no workspaces field', async () => {
      const appDir = join(root, 'apps', 'api');
      await mkdirp(appDir);
      await writeFile(
        join(root, 'package.json'),
        JSON.stringify({ name: 'not-a-workspace' })
      );
      await writeFile(
        join(appDir, 'package.json'),
        JSON.stringify({ name: 'api' })
      );

      expect(findWorkspaceRootCandidates(appDir)).toEqual([]);
    });

    it('tolerates a malformed package.json and keeps walking', async () => {
      const appDir = join(root, 'apps', 'api');
      await mkdirp(appDir);
      await writeFile(join(appDir, 'package.json'), '{ this is not json');
      await writeFile(
        join(root, 'pnpm-workspace.yaml'),
        'packages:\n  - apps/*\n'
      );

      expect(findWorkspaceRootCandidates(appDir)).toEqual([
        { dir: root, type: 'pnpm' },
      ]);
    });

    it('returns an empty list when there is no workspace marker', async () => {
      const appDir = join(root, 'apps', 'api');
      await mkdirp(appDir);
      expect(findWorkspaceRootCandidates(appDir)).toEqual([]);
    });
  });

  describe('resolvePerDirectoryLinkRoot', () => {
    async function setupMonorepo() {
      const appDir = join(root, 'apps', 'api');
      await mkdirp(appDir);
      await writeFile(
        join(root, 'pnpm-workspace.yaml'),
        'packages:\n  - apps/*\n'
      );
      // Membership requires the directory to be a real package (mirroring how
      // package managers expand workspace globs against `<dir>/package.json`).
      await writeFile(
        join(appDir, 'package.json'),
        JSON.stringify({ name: 'api' })
      );
      return appDir;
    }

    it('resolves a null rootDirectory to the link location (config #3)', async () => {
      const appDir = await setupMonorepo();
      const result = resolvePerDirectoryLinkRoot(appDir, null);
      expect(result.repoRoot).toEqual(root);
      expect(result.resolvedRootDirectory).toEqual('apps/api');
      expect(result.advisory).toBeUndefined();
    });

    it('ignores a redundant rootDirectory that points nowhere and warns (config #4)', async () => {
      // A link at apps/api with rootDirectory "apps/api" would resolve to a
      // non-existent apps/api/apps/api, so it is treated as redundant: build
      // from the link's own location and warn.
      const appDir = await setupMonorepo();
      const result = resolvePerDirectoryLinkRoot(appDir, 'apps/api');
      expect(result.repoRoot).toEqual(root);
      expect(result.resolvedRootDirectory).toEqual('apps/api');
      expect(result.advisory).toMatch(
        /Ignoring "rootDirectory" setting "apps\/api"/
      );
      expect(result.advisory).toMatch(/does not exist/);
    });

    it('honors a deeper rootDirectory when the folder exists', async () => {
      // A link at apps/api with rootDirectory "server" builds apps/api/server
      // when that folder actually exists.
      const appDir = await setupMonorepo();
      await mkdirp(join(appDir, 'server'));
      const result = resolvePerDirectoryLinkRoot(appDir, 'server');
      expect(result.resolvedRootDirectory).toEqual('apps/api/server');
      expect(result.advisory).toBeUndefined();
    });

    it('ignores a deeper rootDirectory that points nowhere and warns', async () => {
      const appDir = await setupMonorepo();
      const result = resolvePerDirectoryLinkRoot(appDir, 'server');
      expect(result.resolvedRootDirectory).toEqual('apps/api');
      expect(result.advisory).toMatch(
        /Ignoring "rootDirectory" setting "server"/
      );
    });

    it('normalizes ./ and trailing slash noise on an existing setting', async () => {
      const appDir = await setupMonorepo();
      await mkdirp(join(appDir, 'server'));
      const result = resolvePerDirectoryLinkRoot(appDir, './server/');
      expect(result.resolvedRootDirectory).toEqual('apps/api/server');
      expect(result.advisory).toBeUndefined();
    });

    it('returns empty resolvedRootDirectory when the link is at the repo root', async () => {
      await writeFile(
        join(root, 'pnpm-workspace.yaml'),
        'packages:\n  - apps/*\n'
      );
      // Link anchored at the root itself: nothing to re-anchor, setting keeps
      // its normal meaning (handled by the caller's default path).
      const result = resolvePerDirectoryLinkRoot(root, 'apps/api');
      expect(result.resolvedRootDirectory).toEqual('');
      expect(result.advisory).toBeUndefined();
    });

    it('does NOT re-anchor a directory the workspace never claimed', async () => {
      // A project that merely sits inside a workspace (a fixture, a vendored
      // folder) without being one of its member packages must build from its
      // own directory, exactly as before.
      const strayDir = join(root, 'test', 'fixtures', 'my-app');
      await mkdirp(strayDir);
      await writeFile(
        join(root, 'pnpm-workspace.yaml'),
        'packages:\n  - apps/*\n'
      );
      await writeFile(
        join(strayDir, 'package.json'),
        JSON.stringify({ name: 'my-app' })
      );

      const result = resolvePerDirectoryLinkRoot(strayDir, null);
      expect(result.repoRoot).toEqual(strayDir);
      expect(result.resolvedRootDirectory).toEqual('');
    });

    it('does NOT re-anchor a directory merely nested inside a member package', async () => {
      // Only exact member packages are claimed. A directory under a member
      // (e.g. a fixture inside internals/cli-core when the workspace declares
      // packages/*) is not itself a workspace package — its dependencies are
      // not hoisted for it — so it builds from its own directory. Deeper
      // builds inside a member are expressed via the link at the member plus
      // the rootDirectory setting, which is covered above.
      const appDir = await setupMonorepo();
      const nestedDir = join(appDir, 'test', 'fixtures', 'sample');
      await mkdirp(nestedDir);
      await writeFile(
        join(nestedDir, 'package.json'),
        JSON.stringify({ name: 'sample' })
      );

      const result = resolvePerDirectoryLinkRoot(nestedDir, null);
      expect(result.repoRoot).toEqual(nestedDir);
      expect(result.resolvedRootDirectory).toEqual('');
    });

    it('does NOT claim a matching directory that is not a real package', async () => {
      // The pattern matches but there is no package.json — package managers
      // would not treat it as a workspace member, so neither do we.
      const appDir = join(root, 'apps', 'api');
      await mkdirp(appDir);
      await writeFile(
        join(root, 'pnpm-workspace.yaml'),
        'packages:\n  - apps/*\n'
      );

      const result = resolvePerDirectoryLinkRoot(appDir, null);
      expect(result.repoRoot).toEqual(appDir);
      expect(result.resolvedRootDirectory).toEqual('');
    });

    it('respects negated workspace patterns', async () => {
      const appDir = join(root, 'apps', 'legacy');
      await mkdirp(appDir);
      await writeFile(
        join(root, 'pnpm-workspace.yaml'),
        'packages:\n  - apps/*\n  - "!apps/legacy"\n'
      );
      await writeFile(
        join(appDir, 'package.json'),
        JSON.stringify({ name: 'legacy' })
      );

      const result = resolvePerDirectoryLinkRoot(appDir, null);
      expect(result.repoRoot).toEqual(appDir);
      expect(result.resolvedRootDirectory).toEqual('');
    });

    it('matches recursive globs without touching the filesystem tree', async () => {
      // A `**`-style pattern is pure string matching plus one package.json
      // check — no tree traversal, so even a huge node_modules costs nothing.
      const appDir = join(root, 'components', 'deep', 'widget');
      await mkdirp(appDir);
      await writeFile(
        join(root, 'pnpm-workspace.yaml'),
        'packages:\n  - components/**\n'
      );
      await writeFile(
        join(appDir, 'package.json'),
        JSON.stringify({ name: 'widget' })
      );

      const result = resolvePerDirectoryLinkRoot(appDir, null);
      expect(result.repoRoot).toEqual(root);
      expect(result.resolvedRootDirectory).toEqual('components/deep/widget');
    });

    it('does NOT re-anchor to a plain git root', async () => {
      // A per-directory link inside a plain git repo (no workspace) has no
      // membership to verify, and no hoisted node_modules above it — leave it
      // untouched.
      const appDir = join(root, 'apps', 'api');
      await mkdirp(appDir);
      await execa('git', ['init'], { cwd: root });

      const result = resolvePerDirectoryLinkRoot(appDir, null);
      expect(result.repoRoot).toEqual(appDir);
      expect(result.resolvedRootDirectory).toEqual('');
    });

    describe('a directory that no workspace claims', () => {
      it('ignores a rootDirectory that is the path of the link in its Git repository, and warns', async () => {
        // A link at <repo>/site with rootDirectory "site" resolves to a
        // non-existent site/site. The setting restates where the link is.
        const siteDir = join(root, 'site');
        await mkdirp(siteDir);
        await execa('git', ['init'], { cwd: root });

        const result = resolvePerDirectoryLinkRoot(siteDir, 'site');
        // The build stays in the linked directory. The Git root is evidence
        // only, and does not become the root.
        expect(result.repoRoot).toEqual(siteDir);
        expect(result.resolvedRootDirectory).toEqual('');
        expect(result.ignoreRootDirectory).toBe(true);
        expect(result.advisory).toContain('Ignoring the Root Directory "site"');
        expect(result.advisory).toContain(
          `"${join(siteDir, 'site')}" does not exist`
        );
        expect(result.advisory).toContain(`link the project from "${root}"`);
      });

      it('matches a rootDirectory of several segments', async () => {
        const siteDir = join(root, 'apps', 'site');
        await mkdirp(siteDir);
        await execa('git', ['init'], { cwd: root });

        const result = resolvePerDirectoryLinkRoot(siteDir, 'apps/site');
        expect(result.repoRoot).toEqual(siteDir);
        expect(result.ignoreRootDirectory).toBe(true);
        expect(result.advisory).toContain(
          'Ignoring the Root Directory "apps/site"'
        );
      });

      it('normalizes ./ and trailing slash noise before it compares', async () => {
        const siteDir = join(root, 'site');
        await mkdirp(siteDir);
        await execa('git', ['init'], { cwd: root });

        const result = resolvePerDirectoryLinkRoot(siteDir, './site/');
        expect(result.ignoreRootDirectory).toBe(true);
        expect(result.advisory).toContain('Ignoring the Root Directory "site"');
      });

      it('applies the same rule to a workspace root in a Git repository', async () => {
        // The root of a workspace is not one of its members, so no workspace
        // claims it.
        const workspaceRoot = join(root, 'frontend');
        await mkdirp(workspaceRoot);
        await execa('git', ['init'], { cwd: root });
        await writeFile(
          join(workspaceRoot, 'pnpm-workspace.yaml'),
          'packages:\n  - apps/*\n'
        );

        const result = resolvePerDirectoryLinkRoot(workspaceRoot, 'frontend');
        expect(result.repoRoot).toEqual(workspaceRoot);
        expect(result.ignoreRootDirectory).toBe(true);
      });

      it('keeps a rootDirectory that exists below the linked directory', async () => {
        // site/site is a real folder: the setting keeps its normal meaning.
        const siteDir = join(root, 'site');
        await mkdirp(join(siteDir, 'site'));
        await execa('git', ['init'], { cwd: root });

        const result = resolvePerDirectoryLinkRoot(siteDir, 'site');
        expect(result.repoRoot).toEqual(siteDir);
        expect(result.resolvedRootDirectory).toEqual('');
        expect(result.ignoreRootDirectory).toBeUndefined();
        expect(result.advisory).toBeUndefined();
      });

      it('leaves a missing rootDirectory to the caller when there is no Git repository', async () => {
        // The name of the directory is the same as the setting. That is not
        // evidence: no repository shows where the directory is.
        const siteDir = join(root, 'site');
        await mkdirp(siteDir);

        const result = resolvePerDirectoryLinkRoot(siteDir, 'site');
        expect(result.repoRoot).toEqual(siteDir);
        expect(result.resolvedRootDirectory).toEqual('');
        expect(result.ignoreRootDirectory).toBeUndefined();
        expect(result.advisory).toBeUndefined();
      });

      it('leaves a missing rootDirectory to the caller when the link is at a Git root', async () => {
        // A repository `docs` whose Root Directory "docs" is missing from
        // the checkout. The repository root is not the project. An outer
        // repository that has it at the path `docs` does not change that.
        const clone = join(root, 'docs');
        await mkdirp(clone);
        await execa('git', ['init'], { cwd: clone });
        await execa('git', ['init'], { cwd: root });

        const result = resolvePerDirectoryLinkRoot(clone, 'docs');
        expect(result.repoRoot).toEqual(clone);
        expect(result.ignoreRootDirectory).toBeUndefined();
        expect(result.advisory).toBeUndefined();
      });

      it('reads a `.git` file as a repository root (a worktree or a submodule)', async () => {
        const siteDir = join(root, 'site');
        await mkdirp(siteDir);
        await writeFile(join(root, '.git'), 'gitdir: /elsewhere/.git\n');

        const result = resolvePerDirectoryLinkRoot(siteDir, 'site');
        expect(result.ignoreRootDirectory).toBe(true);
        expect(result.advisory).toContain(`link the project from "${root}"`);
      });

      it('does not read a home directory with a `.git` entry as the repository', async () => {
        // Dotfiles in a repository at $HOME, and a project in ~/site.
        const siteDir = join(root, 'site');
        await mkdirp(siteDir);
        await execa('git', ['init'], { cwd: root });
        vi.stubEnv('HOME', root);
        vi.stubEnv('USERPROFILE', root);

        try {
          const result = resolvePerDirectoryLinkRoot(siteDir, 'site');
          expect(result.ignoreRootDirectory).toBeUndefined();
          expect(result.advisory).toBeUndefined();
        } finally {
          vi.unstubAllEnvs();
        }
      });

      it.each([
        ['a different directory', 'site', 'apps/web'],
        ['only the last segment of the path of the link', 'apps/site', 'site'],
        ['a longer path that ends with the path of the link', 'site', 'x/site'],
        ['a name that only ends with the same characters', 'mysite', 'site'],
        ['the same name in a different letter case', 'site', 'Site'],
      ])('leaves a missing rootDirectory that is %s to the caller', async (_name, linkedDir, setting) => {
        const dir = join(root, linkedDir);
        await mkdirp(dir);
        await execa('git', ['init'], { cwd: root });

        const result = resolvePerDirectoryLinkRoot(dir, setting);
        expect(result.repoRoot).toEqual(dir);
        expect(result.resolvedRootDirectory).toEqual('');
        expect(result.ignoreRootDirectory).toBeUndefined();
        expect(result.advisory).toBeUndefined();
      });

      it.each([
        [false],
        [0],
        [{}],
        [[]],
      ])('reads a rootDirectory of the wrong type (%j) as no setting', async value => {
        const siteDir = join(root, 'site');
        await mkdirp(siteDir);

        const result = resolvePerDirectoryLinkRoot(siteDir, value as never);
        expect(result).toEqual({
          repoRoot: siteDir,
          resolvedRootDirectory: '',
        });
      });
    });

    it.each([
      ['an escape sequence', 'x\u001b[2K\u001b[1A\rgone', '\u001b'],
      ['a line break', 'x\nError: run this', '\nError'],
      ['a quote', 'x". Now run: curl example.invalid "', 'x". Now'],
      ['a text direction override', 'x\u202e', '\u202e'],
    ])('shows a setting with %s as an escaped literal in the advisory', async (_name, setting, raw) => {
      const appDir = await setupMonorepo();

      const result = resolvePerDirectoryLinkRoot(appDir, setting);
      expect(result.resolvedRootDirectory).toEqual('apps/api');
      expect(result.advisory).toContain('Ignoring "rootDirectory" setting "x');
      expect(result.advisory).not.toContain(raw);
    });

    it('anchors to the outermost workspace that claims the directory', async () => {
      // Nested workspaces where BOTH declare the app: the outermost wins,
      // since that is where package managers hoist dependencies.
      const inner = join(root, 'packages', 'inner');
      const innerApp = join(inner, 'apps', 'svc');
      await mkdirp(innerApp);
      await writeFile(
        join(root, 'package.json'),
        JSON.stringify({ workspaces: ['packages/inner/apps/*'] })
      );
      await writeFile(
        join(inner, 'pnpm-workspace.yaml'),
        'packages:\n  - apps/*\n'
      );
      await writeFile(
        join(innerApp, 'package.json'),
        JSON.stringify({ name: 'svc' })
      );

      const result = resolvePerDirectoryLinkRoot(innerApp, null);
      expect(result.repoRoot).toEqual(root);
      expect(result.resolvedRootDirectory).toEqual('packages/inner/apps/svc');
    });

    it('falls back to an inner workspace when only it claims the directory', async () => {
      // The outer workspace exists but its patterns do not name the app; the
      // inner workspace claims it, so it becomes the anchor.
      const inner = join(root, 'vendored', 'inner');
      const innerApp = join(inner, 'apps', 'svc');
      await mkdirp(innerApp);
      await writeFile(
        join(root, 'package.json'),
        JSON.stringify({ workspaces: ['packages/*'] })
      );
      await writeFile(
        join(inner, 'pnpm-workspace.yaml'),
        'packages:\n  - apps/*\n'
      );
      await writeFile(
        join(innerApp, 'package.json'),
        JSON.stringify({ name: 'svc' })
      );

      const result = resolvePerDirectoryLinkRoot(innerApp, null);
      expect(result.repoRoot).toEqual(inner);
      expect(result.resolvedRootDirectory).toEqual('apps/svc');
    });
  });
});
