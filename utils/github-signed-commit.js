// @ts-check
/* eslint-disable no-console */
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');

// Ported from vercel/front's tooling/github-actions/utils/ghcommit.ts.
//
// Commits created through the GraphQL `createCommitOnBranch` mutation are
// signed by GitHub, which satisfies the enterprise "Commits must have verified
// signatures" ruleset that rejects commits made with a local `git commit`.

/**
 * @typedef {{ path: string, contents: Buffer }} FileAddition
 * @typedef {{ path: string }} FileDeletion
 * @typedef {{ additions: FileAddition[], deletions: FileDeletion[] }} FileChanges
 * @typedef {{ oid: string, url: string }} CreatedCommit
 * @typedef {{ owner: string, repo: string }} Repo
 */

const SYMLINK_MODE = '120000';
const GITLINK_MODE = '160000';
const EXECUTABLE_MODE = '100755';

/**
 * @param {string[]} args
 * @param {string} cwd
 * @returns {Buffer}
 */
function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * Reads the staged changes relative to `baseRef` from the git index. Callers
 * stage their changes first (e.g. `git add -A`). File contents are read from
 * the index, not the working tree, so binary files and unstaged edits are
 * handled correctly.
 *
 * Renames come back as a deletion of the old path plus an addition of the new
 * one, which is how `createCommitOnBranch` expresses them.
 *
 * @param {{ cwd?: string, baseRef?: string }} [opts]
 * @returns {FileChanges}
 */
function collectFileChangesFromIndex(opts = {}) {
  const cwd = opts.cwd ?? process.cwd();
  const baseRef = opts.baseRef ?? 'HEAD';

  // --raw -z output is a sequence of records:
  //   :<src mode> <dst mode> <src sha> <dst sha> <status>\0<path>\0[<new path>\0]
  const tokens = git(
    ['diff-index', '--cached', '--raw', '-z', '--no-renames', baseRef],
    cwd
  )
    .toString('utf8')
    .split('\0');

  /** @type {string[]} */
  const additionPaths = [];
  /** @type {FileDeletion[]} */
  const deletions = [];

  let i = 0;
  while (i < tokens.length) {
    const header = tokens[i];
    if (!header) {
      i += 1;
      continue;
    }
    const [srcMode, dstMode, , , status = ''] = header.slice(1).split(' ');
    const code = status[0];
    const takesTwoPaths = code === 'R' || code === 'C';
    const filePath = tokens[i + 1];
    const newPath = takesTwoPaths ? tokens[i + 2] : undefined;
    if (!filePath || (takesTwoPaths && !newPath)) {
      throw new Error(`git diff-index: missing path after ${header}`);
    }
    i += takesTwoPaths ? 3 : 2;

    if (code === 'U') {
      throw new Error(
        `git diff-index returned an unmerged entry (${filePath}); resolve conflicts before committing`
      );
    }
    if (code === 'D') {
      deletions.push({ path: filePath });
      continue;
    }
    if (!['A', 'M', 'T', 'R', 'C'].includes(code)) {
      throw new Error(
        `git diff-index: unrecognized status ${JSON.stringify(status)} for ${filePath}`
      );
    }

    const addedPath = newPath ?? filePath;
    if (dstMode === SYMLINK_MODE || dstMode === GITLINK_MODE) {
      throw new Error(
        `${addedPath} is a ${dstMode === SYMLINK_MODE ? 'symlink' : 'submodule'}, which createCommitOnBranch cannot commit`
      );
    }
    // `FileAddition` has no mode field, so the mutation can only write regular
    // non-executable files. Refuse anything else rather than reporting a
    // successful commit with a different tree.
    if ((code === 'M' || code === 'T') && srcMode !== dstMode) {
      throw new Error(
        `${addedPath} changes mode from ${srcMode} to ${dstMode}, which createCommitOnBranch cannot commit`
      );
    }
    if (dstMode === EXECUTABLE_MODE) {
      throw new Error(
        `${addedPath} is an executable file (mode ${EXECUTABLE_MODE}), which createCommitOnBranch cannot commit`
      );
    }
    if (code === 'R') {
      deletions.push({ path: filePath });
    }
    additionPaths.push(addedPath);
  }

  const additions = additionPaths.map(filePath => ({
    path: filePath,
    contents: git(['cat-file', 'blob', `:${filePath}`], cwd),
  }));

  return { additions, deletions };
}

/**
 * Creates a commit on `branchName` with the GraphQL `createCommitOnBranch`
 * mutation. GitHub signs the commit. The branch must already exist at
 * `expectedHeadOid`; the mutation fails if the branch has moved.
 *
 * @param {{
 *   github: any,
 *   owner: string,
 *   repo: string,
 *   branchName: string,
 *   expectedHeadOid: string,
 *   message: { headline: string, body?: string },
 *   fileChanges: FileChanges,
 * }} opts
 * @returns {Promise<CreatedCommit>}
 */
async function createCommitOnBranch(opts) {
  const { additions, deletions } = opts.fileChanges;
  if (additions.length === 0 && deletions.length === 0) {
    throw new Error('createCommitOnBranch: refusing to create an empty commit');
  }

  const response = await opts.github.graphql(
    `
    mutation CreateCommitOnBranch($input: CreateCommitOnBranchInput!) {
      createCommitOnBranch(input: $input) {
        commit {
          oid
          url
        }
      }
    }
    `,
    {
      input: {
        branch: {
          repositoryNameWithOwner: `${opts.owner}/${opts.repo}`,
          branchName: opts.branchName,
        },
        message: {
          headline: opts.message.headline,
          body: opts.message.body,
        },
        fileChanges: {
          additions: additions.map(addition => ({
            path: addition.path,
            contents: addition.contents.toString('base64'),
          })),
          deletions: deletions.map(deletion => ({ path: deletion.path })),
        },
        expectedHeadOid: opts.expectedHeadOid,
      },
    }
  );

  return response.createCommitOnBranch.commit;
}

/**
 * @param {unknown} error
 * @param {number} status
 */
function isHttpStatusError(error, status) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    error.status === status
  );
}

/**
 * Returns the SHA `branchName` points at, or `null` if it doesn't exist.
 *
 * @param {{ github: any, owner: string, repo: string, branchName: string }} opts
 * @returns {Promise<string | null>}
 */
async function getBranchSha({ github, owner, repo, branchName }) {
  try {
    const { data } = await github.rest.git.getRef({
      owner,
      repo,
      ref: `heads/${branchName}`,
    });
    return data.object.sha;
  } catch (error) {
    if (isHttpStatusError(error, 404)) {
      return null;
    }
    throw error;
  }
}

/**
 * Polls `ref` until it moves past `staleSha`. REST reads can briefly hit a
 * replica that hasn't caught up with a just-completed GraphQL write.
 *
 * @param {{ github: any, owner: string, repo: string, ref: string, staleSha: string, delayMs?: number }} opts
 * @returns {Promise<string>}
 */
async function pollForAdvancedSha({
  github,
  owner,
  repo,
  ref,
  staleSha,
  delayMs = 300,
}) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data } = await github.rest.git.getRef({ owner, repo, ref });
    if (data.object.sha !== staleSha) {
      return data.object.sha;
    }
    if (attempt < 4) {
      await new Promise(resolve =>
        setTimeout(resolve, delayMs * (attempt + 1))
      );
    }
  }
  throw new Error(
    `withAtomicBranch: ${ref} still points at ${staleSha} after the callback resolved; the commit write hasn't propagated`
  );
}

/**
 * Runs `callback` against a unique temporary branch created at `sha`, then
 * moves `branchName` to wherever the callback left the temporary branch. The
 * temporary branch is deleted on every exit path, so a failure never leaves
 * `branchName` created or reset without a commit on top.
 *
 * An existing `branchName` is an error unless `force` is true, in which case
 * it is overwritten.
 *
 * @template T
 * @param {{ github: any, owner: string, repo: string, branchName: string, sha: string, force?: boolean, pollDelayMs?: number }} opts
 * @param {(tempBranchName: string) => Promise<T>} callback
 * @returns {Promise<T>}
 */
async function withAtomicBranch(opts, callback) {
  const { github, owner, repo, branchName, sha, force = false } = opts;

  const branchExists =
    (await getBranchSha({ github, owner, repo, branchName })) !== null;
  if (branchExists && !force) {
    throw new Error(
      `withAtomicBranch: branch ${branchName} already exists; pass force: true to overwrite`
    );
  }

  const tempBranchName = `${branchName}-tmp-${randomUUID()}`;
  await github.rest.git.createRef({
    owner,
    repo,
    ref: `refs/heads/${tempBranchName}`,
    sha,
  });

  try {
    const result = await callback(tempBranchName);

    const newSha = await pollForAdvancedSha({
      github,
      owner,
      repo,
      ref: `heads/${tempBranchName}`,
      staleSha: sha,
      delayMs: opts.pollDelayMs,
    });
    if (branchExists) {
      await github.rest.git.updateRef({
        owner,
        repo,
        ref: `heads/${branchName}`,
        sha: newSha,
        // The new tip usually isn't a fast-forward of the old one.
        force: true,
      });
    } else {
      await github.rest.git.createRef({
        owner,
        repo,
        ref: `refs/heads/${branchName}`,
        sha: newSha,
      });
    }

    return result;
  } finally {
    try {
      await github.rest.git.deleteRef({
        owner,
        repo,
        ref: `heads/${tempBranchName}`,
      });
    } catch (error) {
      if (!isHttpStatusError(error, 404)) {
        console.warn(
          `withAtomicBranch: failed to delete temporary branch ${tempBranchName}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
  }
}

/**
 * Commits the changes staged in the local index to `branchName` on GitHub as
 * a signed commit whose parent is the local `HEAD`.
 *
 * - If `branchName` doesn't exist, it is created at the new commit.
 * - If it exists at `HEAD` (the local checkout is that branch), the commit is
 *   added on top of it.
 * - If it exists anywhere else, this throws unless `force` is true, in which
 *   case the branch is overwritten.
 *
 * Returns `null` without touching GitHub when nothing is staged.
 *
 * @param {{
 *   github: any,
 *   repo: Repo,
 *   branchName: string,
 *   message: string | { headline: string, body?: string },
 *   cwd?: string,
 *   force?: boolean,
 *   pollDelayMs?: number,
 * }} opts
 * @returns {Promise<CreatedCommit | null>}
 */
async function commitStagedChanges(opts) {
  const { github, branchName, force = false } = opts;
  const { owner, repo } = opts.repo;
  const cwd = opts.cwd ?? process.cwd();
  const message =
    typeof opts.message === 'string'
      ? { headline: opts.message }
      : opts.message;

  const baseSha = git(['rev-parse', 'HEAD'], cwd).toString('utf8').trim();
  const fileChanges = collectFileChangesFromIndex({ cwd, baseRef: baseSha });
  if (
    fileChanges.additions.length === 0 &&
    fileChanges.deletions.length === 0
  ) {
    console.log('No staged changes, skipping commit.');
    return null;
  }
  console.log(
    `Committing ${fileChanges.additions.length} addition(s) and ${fileChanges.deletions.length} deletion(s) to ${branchName} on top of ${baseSha}`
  );

  const remoteSha = await getBranchSha({ github, owner, repo, branchName });
  if (remoteSha === baseSha) {
    const commit = await createCommitOnBranch({
      github,
      owner,
      repo,
      branchName,
      expectedHeadOid: baseSha,
      message,
      fileChanges,
    });
    console.log(`Created commit ${commit.url}`);
    return commit;
  }

  if (remoteSha !== null && !force) {
    throw new Error(
      `Branch ${branchName} already exists at ${remoteSha}, not at the local HEAD ${baseSha}; pass force: true to overwrite it`
    );
  }

  const commit = await withAtomicBranch(
    {
      github,
      owner,
      repo,
      branchName,
      sha: baseSha,
      force,
      pollDelayMs: opts.pollDelayMs,
    },
    tempBranchName =>
      createCommitOnBranch({
        github,
        owner,
        repo,
        branchName: tempBranchName,
        expectedHeadOid: baseSha,
        message,
        fileChanges,
      })
  );
  console.log(`Created commit ${commit.url}`);
  return commit;
}

module.exports = {
  collectFileChangesFromIndex,
  commitStagedChanges,
  createCommitOnBranch,
  withAtomicBranch,
};
