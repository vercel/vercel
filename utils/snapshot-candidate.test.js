const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = globalThis.test || require('node:test').test;
const load = import('./snapshot-candidate.mjs');

const git = (cwd, ...args) =>
  execFileSync(
    'git',
    ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.test',
        GIT_COMMITTER_NAME: 'Fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.test',
        GIT_AUTHOR_DATE: '2026-10-27T00:00:00Z',
        GIT_COMMITTER_DATE: '2026-10-27T00:00:00Z',
      },
    }
  ).trim();

// A committed candidate H with public, private and unreleased packages, and a
// private package fixed to a public one's version (like the CLI's group).
function candidate({
  fixed = [['vercel', '@vercel-internals/cli-core']],
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'snapshot-candidate-'));
  const packages = {
    vercel: { dir: 'packages/cli', version: '2.0.0' },
    '@vercel/node': { dir: 'packages/node', version: '3.1.0-beta.2' },
    '@vercel/internal': { dir: 'internals/x', version: '1.1.0', private: true },
    '@vercel-internals/cli-core': {
      dir: 'internals/cli-core',
      version: '2.0.0',
      private: true,
    },
    '@vercel/unchanged': { dir: 'packages/unchanged', version: '5.0.0' },
  };
  mkdirSync(join(root, '.changeset'));
  writeFileSync(
    join(root, '.changeset', 'config.json'),
    `${JSON.stringify({ fixed }, null, 2)}\n`
  );
  for (const [name, { dir, version, private: isPrivate }] of Object.entries(
    packages
  )) {
    mkdirSync(join(root, dir), { recursive: true });
    const pkg = {
      name,
      version,
      dependencies: { '@vercel/node': 'workspace:*' },
    };
    if (isPrivate) pkg.private = true;
    writeFileSync(
      join(root, dir, 'package.json'),
      `${JSON.stringify(pkg, null, 2)}\n`
    );
  }
  const plan = {
    releases: [
      {
        name: 'vercel',
        type: 'major',
        oldVersion: '1.0.0',
        newVersion: '2.0.0',
      },
      {
        name: '@vercel/node',
        type: 'minor',
        oldVersion: '3.0.0',
        newVersion: '3.1.0-beta.2',
      },
      {
        name: '@vercel/internal',
        type: 'minor',
        oldVersion: '1.0.0',
        newVersion: '1.1.0',
      },
      {
        name: '@vercel-internals/cli-core',
        type: 'major',
        oldVersion: '1.0.0',
        newVersion: '2.0.0',
      },
      {
        name: '@vercel/unchanged',
        type: 'none',
        oldVersion: '5.0.0',
        newVersion: '5.0.0',
      },
    ],
  };
  writeFileSync(
    join(root, '.release-plan.json'),
    `${JSON.stringify(plan, null, 2)}\n`
  );
  git(root, 'init', '--quiet', '--initial-branch=main');
  git(root, 'add', '-A');
  git(root, 'commit', '--quiet', '-m', 'Version Packages');
  const workspace = Object.entries(packages).map(([name, { dir }]) => ({
    name,
    path: join(root, dir),
  }));
  // Real git; pnpm only lists the workspace.
  const run = (file, args, options) =>
    file === 'pnpm'
      ? JSON.stringify(workspace)
      : execFileSync(file, args, { encoding: 'utf8', ...options });
  return { root, sha: git(root, 'rev-parse', 'HEAD'), run };
}

const read = (root, path) => JSON.parse(readFileSync(join(root, path), 'utf8'));

test('snapshot versions are prereleases of the planned version, labelled with H', async () => {
  const { snapshotVersion } = await load;
  const sha = 'abcdef0123456789abcdef0123456789abcdef01';
  assert.equal(snapshotVersion('65.5.0', sha), '65.5.0-snapshot-abcdef012345');
  assert.equal(
    snapshotVersion('1.0.0-beta.1', sha),
    '1.0.0-beta.1.snapshot-abcdef012345'
  );
  assert.throws(() => snapshotVersion('65.5.0', 'main'));
  assert.throws(() => snapshotVersion('latest', sha));
});

test('rewrites released public packages and the plan in a deterministic local commit', async () => {
  const { makeSnapshotCandidate } = await load;
  const first = candidate();
  const second = candidate();
  try {
    const a = makeSnapshotCandidate({
      root: first.root,
      sourceSha: first.sha,
      run: first.run,
    });
    const b = makeSnapshotCandidate({
      root: second.root,
      sourceSha: second.sha,
      run: second.run,
    });
    assert.equal(first.sha, second.sha);
    // Same H, same snapshot commit in every job, without pushing anything.
    assert.equal(a.sha, b.sha);
    assert.notEqual(a.sha, first.sha);
    assert.equal(a.changed, 3);
    assert.equal(git(first.root, 'rev-parse', 'HEAD^'), first.sha);
    assert.equal(git(first.root, 'status', '--porcelain'), '');

    const id = `snapshot-${first.sha.slice(0, 12)}`;
    assert.equal(
      read(first.root, 'packages/cli/package.json').version,
      `2.0.0-${id}`
    );
    assert.equal(
      read(first.root, 'packages/node/package.json').version,
      `3.1.0-beta.2.${id}`
    );
    // A private package fixed to vercel's version gets vercel's snapshot
    // version: its builds stamp it into the binary and JS CLI vercel ships.
    assert.equal(
      read(first.root, 'internals/cli-core/package.json').version,
      `2.0.0-${id}`
    );
    // Other private and unreleased packages, and workspace ranges, are untouched.
    assert.equal(read(first.root, 'internals/x/package.json').version, '1.1.0');
    assert.equal(
      read(first.root, 'packages/unchanged/package.json').version,
      '5.0.0'
    );
    assert.equal(
      read(first.root, 'packages/cli/package.json').dependencies[
        '@vercel/node'
      ],
      'workspace:*'
    );
    const plan = JSON.parse(
      git(first.root, 'show', `${a.sha}:.release-plan.json`)
    );
    assert.deepEqual(
      plan.releases.map(release => release.newVersion),
      [`2.0.0-${id}`, `3.1.0-beta.2.${id}`, '1.1.0', `2.0.0-${id}`, '5.0.0']
    );
  } finally {
    rmSync(first.root, { recursive: true, force: true });
    rmSync(second.root, { recursive: true, force: true });
  }
});

test('a private package fixed only to unreleased or private packages keeps its version', async () => {
  const { makeSnapshotCandidate } = await load;
  const { root, sha, run } = candidate({
    fixed: [['@vercel/internal', '@vercel/unchanged']],
  });
  try {
    makeSnapshotCandidate({ root, sourceSha: sha, run });
    assert.equal(read(root, 'internals/x/package.json').version, '1.1.0');
    // Not in a fixed group with a released public package any more.
    assert.equal(
      read(root, 'internals/cli-core/package.json').version,
      '2.0.0'
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('refuses a fixed group whose released packages would differ in version', async () => {
  const { makeSnapshotCandidate } = await load;
  const { root, sha, run } = candidate({
    fixed: [['vercel', '@vercel/node']],
  });
  try {
    assert.throws(
      () => makeSnapshotCandidate({ root, sourceSha: sha, run }),
      /Fixed group vercel, @vercel\/node has different snapshot versions/
    );
    // Nothing written and no snapshot commit.
    assert.equal(git(root, 'rev-parse', 'HEAD'), sha);
    assert.equal(git(root, 'status', '--porcelain'), '');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('refuses fixed group globs, which would silently match nothing', async () => {
  const { makeSnapshotCandidate } = await load;
  const { root, sha, run } = candidate({ fixed: [['vercel', '@vercel/*']] });
  try {
    assert.throws(
      () => makeSnapshotCandidate({ root, sourceSha: sha, run }),
      /Unsupported fixed group entry: @vercel\/\*/
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the repository's fixed groups keep cli-core with vercel", async () => {
  const { readFixedGroups } = await load;
  const groups = readFixedGroups(join(__dirname, '..'));
  assert(
    groups.some(
      group =>
        group.includes('vercel') &&
        group.includes('@vercel/cli-support') &&
        group.includes('@vercel-internals/cli-core')
    )
  );
});

test('refuses anything but a clean checkout of exactly H', async () => {
  const { makeSnapshotCandidate } = await load;
  const { root, sha, run } = candidate();
  try {
    assert.throws(
      () => makeSnapshotCandidate({ root, sourceSha: 'b'.repeat(40), run }),
      /Expected values to be strictly equal|!==/
    );
    writeFileSync(join(root, 'stray.txt'), 'dirty');
    assert.throws(
      () => makeSnapshotCandidate({ root, sourceSha: sha, run }),
      /clean checkout/
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a release of only private packages skips the snapshot instead of failing', async () => {
  const { makeSnapshotCandidate } = await load;
  const { root, sha, run } = candidate();
  try {
    const plan = read(root, '.release-plan.json');
    for (const release of plan.releases)
      if (release.name !== '@vercel/internal') release.type = 'none';
    writeFileSync(
      join(root, '.release-plan.json'),
      `${JSON.stringify(plan, null, 2)}\n`
    );
    git(root, 'commit', '--quiet', '-am', 'Only a private package');
    const head = git(root, 'rev-parse', 'HEAD');
    assert.notEqual(head, sha);
    assert.deepEqual(makeSnapshotCandidate({ root, sourceSha: head, run }), {
      sha: head,
      changed: 0,
      skipped: true,
    });
    // Nothing rewritten and no snapshot commit.
    assert.equal(git(root, 'rev-parse', 'HEAD'), head);
    assert.equal(git(root, 'status', '--porcelain'), '');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
