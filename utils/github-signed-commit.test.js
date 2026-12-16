const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  collectFileChangesFromIndex,
  commitStagedChanges,
  createCommitOnBranch,
} = require('./github-signed-commit');

const repo = { owner: 'vercel', repo: 'vercel-internal' };
const binary = Buffer.from([0x00, 0xff, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);

function git(cwd, ...args) {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd, encoding: 'utf8' }
  ).trim();
}

function write(cwd, relativePath, contents) {
  const filePath = path.join(cwd, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents);
}

function addExecutable(cwd, relativePath) {
  write(cwd, relativePath, '#!/bin/sh\n');
  fs.chmodSync(path.join(cwd, relativePath), 0o755);
  git(cwd, 'add', relativePath);
  // Windows checkouts don't track the executable bit from the filesystem.
  git(cwd, 'update-index', '--chmod=+x', relativePath);
}

function sortByPath(entries) {
  return [...entries].sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * In-memory stand-in for the parts of actions/github-script's octokit that the
 * helper uses. `refs` maps branch names to SHAs.
 */
function mockGitHub(initialRefs = {}, options = {}) {
  const refs = new Map(Object.entries(initialRefs));
  const calls = [];
  let commitCount = 0;

  function notFound() {
    return Object.assign(new Error('Not Found'), { status: 404 });
  }
  function branchOf(ref) {
    return ref.replace(/^refs\//, '').replace(/^heads\//, '');
  }

  const github = {
    graphql: async (query, variables) => {
      const { input } = variables;
      calls.push({ method: 'graphql', query, input });
      if (options.graphqlError) {
        throw options.graphqlError;
      }
      const { branchName } = input.branch;
      if (refs.get(branchName) !== input.expectedHeadOid) {
        throw new Error(`expectedHeadOid mismatch for ${branchName}`);
      }
      commitCount++;
      const oid = `commit${commitCount}`.padEnd(40, '0');
      refs.set(branchName, oid);
      return {
        createCommitOnBranch: {
          commit: { oid, url: `https://github.com/commit/${oid}` },
        },
      };
    },
    rest: {
      git: {
        getRef: async ({ ref }) => {
          calls.push({ method: 'getRef', ref });
          const sha = refs.get(branchOf(ref));
          if (!sha) throw notFound();
          return { data: { object: { sha } } };
        },
        createRef: async ({ ref, sha }) => {
          calls.push({ method: 'createRef', ref, sha });
          if (refs.has(branchOf(ref))) {
            throw Object.assign(new Error('Reference already exists'), {
              status: 422,
            });
          }
          refs.set(branchOf(ref), sha);
          return { data: {} };
        },
        updateRef: async ({ ref, sha, force }) => {
          calls.push({ method: 'updateRef', ref, sha, force });
          if (!refs.has(branchOf(ref))) throw notFound();
          refs.set(branchOf(ref), sha);
          return { data: {} };
        },
        deleteRef: async ({ ref }) => {
          calls.push({ method: 'deleteRef', ref });
          if (!refs.delete(branchOf(ref))) throw notFound();
          return { data: {} };
        },
      },
    },
  };

  return { github, refs, calls };
}

describe('github-signed-commit', () => {
  let cwd;
  let baseSha;

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'github-signed-commit-'));
    git(cwd, 'init', '-q', '-b', 'main');
    write(cwd, 'modified.txt', 'before\n');
    write(cwd, 'deleted.txt', 'gone soon\n');
    write(cwd, 'old/name.txt', 'renamed contents\n');
    write(cwd, 'image.png', binary);
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'initial');
    baseSha = git(cwd, 'rev-parse', 'HEAD');
  });

  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  describe('collectFileChangesFromIndex', () => {
    it('returns staged additions, modifications, deletions and renames', () => {
      write(cwd, 'modified.txt', 'after\n');
      write(cwd, 'added/new.txt', 'new file\n');
      const newBinary = Buffer.from([0x00, 0x01, 0xfe, 0xff]);
      write(cwd, 'added/new.bin', newBinary);
      write(cwd, 'image.png', Buffer.concat([binary, binary]));
      write(cwd, 'spaced name ü.txt', 'unicode\n');
      fs.rmSync(path.join(cwd, 'deleted.txt'));
      fs.mkdirSync(path.join(cwd, 'new'));
      git(cwd, 'mv', 'old/name.txt', 'new/name.txt');
      git(cwd, 'add', '-A');

      const { additions, deletions } = collectFileChangesFromIndex({ cwd });

      expect(
        sortByPath(additions).map(a => ({
          path: a.path,
          contents: a.contents.toString('base64'),
        }))
      ).toEqual(
        sortByPath([
          { path: 'added/new.bin', contents: newBinary.toString('base64') },
          {
            path: 'added/new.txt',
            contents: Buffer.from('new file\n').toString('base64'),
          },
          {
            path: 'image.png',
            contents: Buffer.concat([binary, binary]).toString('base64'),
          },
          {
            path: 'modified.txt',
            contents: Buffer.from('after\n').toString('base64'),
          },
          {
            path: 'new/name.txt',
            contents: Buffer.from('renamed contents\n').toString('base64'),
          },
          {
            path: 'spaced name ü.txt',
            contents: Buffer.from('unicode\n').toString('base64'),
          },
        ])
      );
      expect(sortByPath(deletions)).toEqual([
        { path: 'deleted.txt' },
        { path: 'old/name.txt' },
      ]);
    });

    it('reads staged contents, ignoring unstaged edits and untracked files', () => {
      write(cwd, 'modified.txt', 'staged\n');
      git(cwd, 'add', 'modified.txt');
      write(cwd, 'modified.txt', 'unstaged\n');
      write(cwd, 'untracked.txt', 'untracked\n');

      const { additions, deletions } = collectFileChangesFromIndex({ cwd });

      expect(additions).toHaveLength(1);
      expect(additions[0].path).toBe('modified.txt');
      expect(additions[0].contents.toString()).toBe('staged\n');
      expect(deletions).toEqual([]);
    });

    it('returns no changes when nothing is staged', () => {
      write(cwd, 'modified.txt', 'unstaged\n');

      expect(collectFileChangesFromIndex({ cwd })).toEqual({
        additions: [],
        deletions: [],
      });
    });

    it('collects changes relative to baseRef', () => {
      write(cwd, 'modified.txt', 'second commit\n');
      git(cwd, 'commit', '-q', '-am', 'second');

      const { additions } = collectFileChangesFromIndex({
        cwd,
        baseRef: baseSha,
      });

      expect(additions.map(a => a.path)).toEqual(['modified.txt']);
    });

    it.skipIf(process.platform === 'win32')('rejects staged symlinks', () => {
      fs.symlinkSync('modified.txt', path.join(cwd, 'link.txt'));
      git(cwd, 'add', '-A');

      expect(() => collectFileChangesFromIndex({ cwd })).toThrow(
        'link.txt is a symlink'
      );
    });

    it('rejects staged mode changes on existing files', () => {
      git(cwd, 'update-index', '--chmod=+x', 'modified.txt');

      expect(() => collectFileChangesFromIndex({ cwd })).toThrow(
        'modified.txt changes mode from 100644 to 100755'
      );
    });

    it('rejects removing the executable bit', () => {
      addExecutable(cwd, 'script.sh');
      git(cwd, 'commit', '-q', '-m', 'add script');
      git(cwd, 'update-index', '--chmod=-x', 'script.sh');

      expect(() => collectFileChangesFromIndex({ cwd })).toThrow(
        'script.sh changes mode from 100755 to 100644'
      );
    });

    it('rejects new executable files', () => {
      addExecutable(cwd, 'script.sh');

      expect(() => collectFileChangesFromIndex({ cwd })).toThrow(
        'script.sh is an executable file (mode 100755)'
      );
    });

    it('rejects renamed executable files', () => {
      addExecutable(cwd, 'script.sh');
      git(cwd, 'commit', '-q', '-m', 'add script');
      git(cwd, 'mv', 'script.sh', 'renamed.sh');

      expect(() => collectFileChangesFromIndex({ cwd })).toThrow(
        'renamed.sh is an executable file (mode 100755)'
      );
    });

    it('rejects content edits to existing executable files', () => {
      addExecutable(cwd, 'script.sh');
      git(cwd, 'commit', '-q', '-m', 'add script');
      write(cwd, 'script.sh', '#!/bin/sh\necho hi\n');
      git(cwd, 'add', 'script.sh');

      expect(() => collectFileChangesFromIndex({ cwd })).toThrow(
        'script.sh is an executable file (mode 100755)'
      );
    });

    it('allows deleting executable files', () => {
      addExecutable(cwd, 'script.sh');
      git(cwd, 'commit', '-q', '-m', 'add script');
      git(cwd, 'rm', '-q', 'script.sh');

      expect(collectFileChangesFromIndex({ cwd })).toEqual({
        additions: [],
        deletions: [{ path: 'script.sh' }],
      });
    });
  });

  describe('createCommitOnBranch', () => {
    it('sends base64 contents and expectedHeadOid', async () => {
      const { github, calls } = mockGitHub({ main: baseSha });

      const commit = await createCommitOnBranch({
        github,
        ...repo,
        branchName: 'main',
        expectedHeadOid: baseSha,
        message: { headline: 'headline', body: 'body' },
        fileChanges: {
          additions: [{ path: 'image.png', contents: binary }],
          deletions: [{ path: 'deleted.txt' }],
        },
      });

      expect(commit.oid).toMatch(/^commit1/);
      expect(calls).toHaveLength(1);
      expect(calls[0].query).toContain('createCommitOnBranch');
      expect(calls[0].input).toEqual({
        branch: {
          repositoryNameWithOwner: 'vercel/vercel-internal',
          branchName: 'main',
        },
        message: { headline: 'headline', body: 'body' },
        fileChanges: {
          additions: [
            { path: 'image.png', contents: binary.toString('base64') },
          ],
          deletions: [{ path: 'deleted.txt' }],
        },
        expectedHeadOid: baseSha,
      });
    });

    it('refuses to create an empty commit', async () => {
      const { github, calls } = mockGitHub();

      await expect(
        createCommitOnBranch({
          github,
          ...repo,
          branchName: 'main',
          expectedHeadOid: baseSha,
          message: { headline: 'empty' },
          fileChanges: { additions: [], deletions: [] },
        })
      ).rejects.toThrow('refusing to create an empty commit');
      expect(calls).toEqual([]);
    });
  });

  describe('commitStagedChanges', () => {
    function stageChange() {
      write(cwd, 'modified.txt', 'after\n');
      git(cwd, 'add', '-A');
    }

    it('creates a missing branch through a temporary branch', async () => {
      stageChange();
      const { github, refs, calls } = mockGitHub({ main: baseSha });

      const commit = await commitStagedChanges({
        github,
        repo,
        branchName: 'turbo-2-0-0',
        message: 'turbo-2-0-0',
        cwd,
        pollDelayMs: 0,
      });

      const tempRef = calls.find(c => c.method === 'createRef').ref;
      expect(tempRef).toMatch(/^refs\/heads\/turbo-2-0-0-tmp-[0-9a-f-]{36}$/);
      const tempBranch = tempRef.slice('refs/heads/'.length);
      expect(calls.map(c => c.method)).toEqual([
        'getRef',
        'getRef',
        'createRef',
        'graphql',
        'getRef',
        'createRef',
        'deleteRef',
      ]);
      expect(calls[2].sha).toBe(baseSha);
      expect(calls[3].input.branch.branchName).toBe(tempBranch);
      expect(calls[3].input.expectedHeadOid).toBe(baseSha);
      expect(calls[3].input.message).toEqual({ headline: 'turbo-2-0-0' });
      expect(calls[3].input.fileChanges.additions).toEqual([
        {
          path: 'modified.txt',
          contents: Buffer.from('after\n').toString('base64'),
        },
      ]);
      expect(refs.get('turbo-2-0-0')).toBe(commit.oid);
      expect([...refs.keys()].sort()).toEqual(['main', 'turbo-2-0-0']);
    });

    it('adds to a branch that exists at the local HEAD', async () => {
      git(cwd, 'checkout', '-q', '-b', 'update/gatsby-fixtures');
      write(cwd, 'modified.txt', 'earlier update\n');
      git(cwd, 'commit', '-q', '-am', 'earlier update');
      const branchSha = git(cwd, 'rev-parse', 'HEAD');
      stageChange();
      const { github, refs, calls } = mockGitHub({
        main: baseSha,
        'update/gatsby-fixtures': branchSha,
      });

      const commit = await commitStagedChanges({
        github,
        repo,
        branchName: 'update/gatsby-fixtures',
        message: 'update/gatsby-fixtures',
        cwd,
      });

      expect(calls.map(c => c.method)).toEqual(['getRef', 'graphql']);
      expect(calls[1].input.branch.branchName).toBe('update/gatsby-fixtures');
      expect(calls[1].input.expectedHeadOid).toBe(branchSha);
      // Only the change on top of the branch, not the earlier update.
      expect(calls[1].input.fileChanges.additions).toEqual([
        {
          path: 'modified.txt',
          contents: Buffer.from('after\n').toString('base64'),
        },
      ]);
      expect(refs.get('update/gatsby-fixtures')).toBe(commit.oid);
    });

    it('refuses to overwrite a branch that exists elsewhere', async () => {
      stageChange();
      const { github, refs, calls } = mockGitHub({
        main: baseSha,
        'next-16-5-0': 'f'.repeat(40),
      });

      await expect(
        commitStagedChanges({
          github,
          repo,
          branchName: 'next-16-5-0',
          message: 'next-16-5-0',
          cwd,
        })
      ).rejects.toThrow('Branch next-16-5-0 already exists');
      expect(calls.map(c => c.method)).toEqual(['getRef']);
      expect(refs.get('next-16-5-0')).toBe('f'.repeat(40));
    });

    it('overwrites a branch that exists elsewhere with force', async () => {
      stageChange();
      const { github, refs, calls } = mockGitHub({
        main: baseSha,
        'next-16-5-0': 'f'.repeat(40),
      });

      const commit = await commitStagedChanges({
        github,
        repo,
        branchName: 'next-16-5-0',
        message: 'next-16-5-0',
        cwd,
        force: true,
        pollDelayMs: 0,
      });

      expect(calls.find(c => c.method === 'updateRef')).toEqual({
        method: 'updateRef',
        ref: 'heads/next-16-5-0',
        sha: commit.oid,
        force: true,
      });
      expect([...refs.keys()].sort()).toEqual(['main', 'next-16-5-0']);
    });

    it('deletes the temporary branch and leaves the target alone when the commit fails', async () => {
      stageChange();
      const { github, refs, calls } = mockGitHub(
        { main: baseSha },
        { graphqlError: new Error('GraphQL failed') }
      );

      await expect(
        commitStagedChanges({
          github,
          repo,
          branchName: 'turbo-2-0-0',
          message: 'turbo-2-0-0',
          cwd,
        })
      ).rejects.toThrow('GraphQL failed');
      expect(calls.at(-1).method).toBe('deleteRef');
      expect([...refs.keys()]).toEqual(['main']);
    });

    it('does nothing when nothing is staged', async () => {
      const { github, calls } = mockGitHub({ main: baseSha });

      const commit = await commitStagedChanges({
        github,
        repo,
        branchName: 'turbo-2-0-0',
        message: 'turbo-2-0-0',
        cwd,
      });

      expect(commit).toBeNull();
      expect(calls).toEqual([]);
    });
  });
});
