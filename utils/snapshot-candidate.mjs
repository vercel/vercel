#!/usr/bin/env node
// Turn the checked-out version candidate H into a local snapshot commit: every
// released public npm package (and the committed plan) gets the version
// `<newVersion>-snapshot-<first 12 of H>`. The commit is deterministic (fixed
// author, committer and dates taken from H), so every build job that runs this
// on H produces the same SHA without pushing anything. The existing candidate
// packers read committed files at that SHA, so they build the snapshot as-is.
// Workspace dependencies use `workspace:` ranges, so pnpm pack pins the
// snapshot versions and the lockfile is unchanged. Private packages, including
// Python packages, keep their versions; snapshots never publish Python. The
// exception is a private package in a `fixed` group (.changeset/config.json)
// with a released public package: it shares that package's version, and its
// builds stamp it into what ships. @vercel-internals/cli-core builds the
// native binary and the JS CLI that report `vercel`'s version.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// pnpm is a .cmd shim on Windows, which execFileSync can only start through a
// shell (as in wait-for-npm-packages.mjs). Its arguments here are fixed words.
const runCommand = (file, args, options) =>
  execFileSync(file, args, {
    encoding: 'utf8',
    shell: file === 'pnpm' && process.platform === 'win32',
    ...options,
  });

// 65.5.0 -> 65.5.0-snapshot-<sha12>; 1.0.0-beta.1 -> 1.0.0-beta.1.snapshot-<sha12>.
// Always a prerelease, so it never sorts above or replaces the real version.
export function snapshotVersion(version, sha) {
  assert.match(
    version,
    /^\d+\.\d+\.\d+(?:-[\da-zA-Z.-]+)?$/,
    `Unexpected version: ${version}`
  );
  assert.match(sha, /^[a-f0-9]{40}$/, 'Expected the exact candidate SHA');
  const id = `snapshot-${sha.slice(0, 12)}`;
  return version.includes('-') ? `${version}.${id}` : `${version}-${id}`;
}

// Package names in the `fixed` groups of .changeset/config.json. Only exact
// names are supported; a glob would silently match nothing here.
export function readFixedGroups(root) {
  const config = JSON.parse(
    readFileSync(join(root, '.changeset', 'config.json'), 'utf8')
  );
  const groups = config.fixed ?? [];
  assert(Array.isArray(groups), 'Expected fixed to be an array');
  for (const group of groups) {
    assert(Array.isArray(group), 'Expected each fixed group to be an array');
    for (const name of group) {
      assert(
        typeof name === 'string' && !/[*?{}[\]!]/.test(name),
        `Unsupported fixed group entry: ${name}`
      );
    }
  }
  return groups;
}

export function makeSnapshotCandidate({
  root = process.cwd(),
  sourceSha = process.env.SOURCE_SHA,
  run = runCommand,
} = {}) {
  const options = { cwd: root, maxBuffer: 20 * 1024 * 1024 };
  assert.match(
    sourceSha || '',
    /^[a-f0-9]{40}$/,
    'Expected exact candidate SHA'
  );
  assert.equal(run('git', ['rev-parse', 'HEAD'], options).trim(), sourceSha);
  assert.equal(
    run('git', ['status', '--porcelain'], options).trim(),
    '',
    'Expected a clean checkout of H'
  );

  const planPath = join(root, '.release-plan.json');
  const plan = JSON.parse(readFileSync(planPath, 'utf8'));
  assert(Array.isArray(plan.releases), 'Expected releases array');
  const fixedGroups = readFixedGroups(root);
  const workspace = JSON.parse(
    run('pnpm', ['ls', '-r', '--depth', '-1', '--json'], options)
  );
  const released = [];
  for (const release of plan.releases) {
    if (release.type === 'none') continue;
    const matches = workspace.filter(pkg => pkg.name === release.name);
    assert.equal(matches.length, 1, `Unknown package: ${release.name}`);
    const path = join(matches[0].path, 'package.json');
    const pkg = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(
      pkg.version,
      release.newVersion,
      `Version mismatch: ${pkg.name}`
    );
    released.push({ release, path, pkg });
  }
  const publicNames = new Set(
    released
      .filter(({ pkg }) => pkg.private !== true)
      .map(({ pkg }) => pkg.name)
  );
  // A release of only private packages (for example only Python) has nothing
  // to snapshot on npm. Skip without failing the preparation run, which the
  // real release requires to succeed.
  if (publicNames.size === 0)
    return { sha: sourceSha, changed: 0, skipped: true };

  const updates = released.filter(
    ({ pkg }) =>
      pkg.private !== true ||
      fixedGroups.some(
        group =>
          group.includes(pkg.name) && group.some(name => publicNames.has(name))
      )
  );
  for (const { release, pkg } of updates) {
    const version = snapshotVersion(release.newVersion, sourceSha);
    pkg.version = version;
    release.newVersion = version;
  }
  // Packages released together at one version must stay together, or a build
  // can stamp a version that differs from the one it ships under.
  for (const group of fixedGroups) {
    const versions = new Set(
      released
        .filter(({ pkg }) => group.includes(pkg.name))
        .map(({ release }) => release.newVersion)
    );
    assert(
      versions.size <= 1,
      `Fixed group ${group.join(', ')} has different snapshot versions: ${[...versions].join(', ')}`
    );
  }
  for (const { path, pkg } of updates) {
    writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`);
  }
  writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`);

  const date = run(
    'git',
    ['show', '-s', '--format=%cI', sourceSha],
    options
  ).trim();
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'vercel-release-snapshot',
    GIT_AUTHOR_EMAIL: 'release-snapshot@vercel.invalid',
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_NAME: 'vercel-release-snapshot',
    GIT_COMMITTER_EMAIL: 'release-snapshot@vercel.invalid',
    GIT_COMMITTER_DATE: date,
  };
  run('git', ['add', '-A'], options);
  run(
    'git',
    [
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '--quiet',
      '-m',
      `Snapshot of ${sourceSha}`,
    ],
    { ...options, env }
  );
  return {
    sha: run('git', ['rev-parse', 'HEAD'], options).trim(),
    changed: updates.length,
    skipped: false,
  };
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  try {
    const { sha, changed, skipped } = makeSnapshotCandidate();
    console.log(
      skipped
        ? 'No public npm packages in this release; skipping the snapshot.'
        : `Snapshot commit ${sha} (${changed} package versions)`
    );
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `sha=${sha}\nskip=${skipped}\n`
      );
    }
  } catch (error) {
    console.error(`snapshot-candidate: ${error.message}`);
    process.exitCode = 1;
  }
}
