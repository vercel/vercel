import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readGlobalConfig } from '#storm/testserver/vercel-cli';
import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { uniqueName } from '../../../src/names.ts';
import { readLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, type ProxyRequestRecord, test } from '../../../src/test.ts';
import {
  expectLinked,
  gitCheckout,
  LINKED_FILES,
  OIDC_ONLY_ENV_LOCAL,
  projectDir,
  projectRequests,
  readText,
} from './setup.ts';

// `vercel link` in a subdirectory of a Git checkout, for a user on several
// teams. After the team pick, `setupAndLink` (src/util/link/setup-and-link.ts)
// asks vercel/api for the chosen team's projects connected to the `origin`
// repository (`GET /v9/projects?repoUrl=`) and offers the one whose root
// directory is the current directory. Linking that match writes
// `.vercel/repo.json` at the repository root instead of `.vercel/project.json`
// in the directory.
//
// Ports from test/unit/commands/link/index.test.ts: "should auto-link the Git
// match in the chosen team under --yes", "should prefer a Git-linked
// root-directory match under the selected team", "should fall back to the
// folder name when no Git root-directory matches" and "should link repo root
// matches using repo.json". The second and third have one team in the unit
// tests; here the user has two, and the other team holds a decoy. Like the
// unit tests, they cover three forms of the remote URL: HTTPS with `.git`, SSH
// (`git@github.com:`), and HTTPS without `.git`. In the fourth the other team
// is SAML-limited.
//
// The second `describe` starts from an existing `.vercel/repo.json`, with one
// team. It ports "should preserve repo.json entries when adding a repo root
// match" and "should not prompt to select a repo-linked project during `vc
// link`". Unlike the unit tests' made-up ids, its `repo.json` entries point at
// seeded projects in the user's team.
//
// The third `describe` runs `link --yes` without a TTY and pins a bug, #2343.

// The first project request in a fresh Testserver container is slow, and the
// `repoUrl` search took 11 to 14 seconds, longer than `waitFor`'s default.
const REPO_SEARCH = { timeoutMs: 30_000 };

/** The `teamId` of each Git-linked project search, in order. */
function repoSearchTeamIds(requests: readonly ProxyRequestRecord[]): unknown[] {
  return requests
    .filter(r => r.path === '/v9/projects' && r.query.repoUrl !== undefined)
    .map(r => r.query.teamId);
}

/** A checkout with an `apps/<folder>` subdirectory, and its GitHub names. */
function checkout(
  parent: string,
  remoteUrl: (org: string, repo: string) => string
) {
  const org = uniqueName('gh-org');
  const repo = uniqueName('services');
  const folder = uniqueName('web');
  const rootDirectory = `apps/${folder}`;
  const { root, dir } = gitCheckout(
    parent,
    repo,
    remoteUrl(org, repo),
    rootDirectory
  );
  return { org, repo, folder, rootDirectory, root, dir };
}

describe('link in a Git checkout with several teams', () => {
  test('auto-links the chosen team Git match under --yes', async ({
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const {
      team,
      teams: [open],
    } = await login({ token: 'user', teams: [{ prefix: 'open' }] });
    const git = checkout(
      tmpDir(),
      (org, repo) => `https://github.com/${org}/${repo}.git`
    );
    const repoProject = await seed.project({
      team: open,
      name: uniqueName('dashboard'),
      rootDirectory: git.rootDirectory,
      git: { org: git.org, repo: git.repo },
    });
    // A folder-name match in the team that isn't chosen.
    await seed.project({ team, name: git.folder });

    const r = await cli.interact(
      ['link', '--yes'],
      { cwd: git.dir, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which team?');
        session.type(open.slug);
        await session.waitFor(`❯ ${open.name} (${open.slug})`);
        session.press('enter');
      }
    );

    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`${open.slug}/${repoProject.name}`);
    expect(r.stderr).not.toContain('Which project?');
    expect(repoSearchTeamIds(r.requests)).toEqual([open.id]);
    expect(projectRequests(r.requests).join('\n')).not.toContain(team.id);
    expectApiWrites(r, []);
    expectRepoLinked(git, repoProject, open.id);
    expect(await readGlobalConfig(cli.globalConfigDir)).not.toHaveProperty(
      'currentTeam'
    );
  });

  test('prefers the Git-linked root-directory match in the chosen team', async ({
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const {
      team,
      teams: [open],
    } = await login({ token: 'user', teams: [{ prefix: 'open' }] });
    const git = checkout(
      tmpDir(),
      (org, repo) => `git@github.com:${org}/${repo}.git`
    );
    const repoProject = await seed.project({
      team: open,
      name: uniqueName('services-web'),
      rootDirectory: git.rootDirectory,
      git: { org: git.org, repo: git.repo },
    });
    await seed.project({ team: open, name: git.folder });
    // The same repository and root directory in the team that isn't chosen.
    const decoy = await seed.project({
      team,
      name: uniqueName('decoy'),
      rootDirectory: git.rootDirectory,
      git: { org: git.org, repo: git.repo },
    });

    const r = await cli.interact(
      ['link'],
      { cwd: git.dir, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which team?');
        session.type(open.slug);
        await session.waitFor(`❯ ${open.name} (${open.slug})`);
        session.press('enter');
        await session.waitFor('Which project?', REPO_SEARCH);
        await session.waitFor(`❯ ${repoProject.name} (linked by git)`);
        session.press('enter');
      }
    );

    expect(r.exitCode, r.stderr).toBe(0);
    const { stderr } = r;
    expect(stderr).toContain(`${open.slug}/${repoProject.name}`);
    expect(stderr).not.toContain(decoy.name);
    expect(repoSearchTeamIds(r.requests)).toEqual([open.id]);
    // The unit test's `folderLookupCount`: a Git match skips the folder-name
    // lookup.
    expect(projectRequests(r.requests)).not.toContainEqual(
      expect.stringContaining(`/v9/projects/${git.folder}`)
    );
    expectApiWrites(r, []);
    expectRepoLinked(git, repoProject, open.id);
  });

  test('falls back to the folder name when no Git root directory matches', async ({
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const {
      team,
      teams: [open],
    } = await login({ token: 'user', teams: [{ prefix: 'open' }] });
    const git = checkout(
      tmpDir(),
      (org, repo) => `https://github.com/${org}/${repo}`
    );
    const otherRoot = await seed.project({
      team: open,
      name: uniqueName('services-api'),
      rootDirectory: 'apps/api',
      git: { org: git.org, repo: git.repo },
    });
    const folderProject = await seed.project({ team: open, name: git.folder });
    // A Git match for this directory in the team that isn't chosen.
    const decoy = await seed.project({
      team,
      name: uniqueName('decoy'),
      rootDirectory: git.rootDirectory,
      git: { org: git.org, repo: git.repo },
    });

    const r = await cli.interact(
      ['link'],
      { cwd: git.dir, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which team?');
        session.type(open.slug);
        await session.waitFor(`❯ ${open.name} (${open.slug})`);
        session.press('enter');
        await session.waitFor('Which project?', REPO_SEARCH);
        await session.waitFor(`❯ ${git.folder} (folder name)`);
        session.press('enter');
      }
    );

    expect(r.exitCode, r.stderr).toBe(0);
    const { stderr } = r;
    expect(stderr).toContain(`${open.slug}/${git.folder}`);
    expect(stderr).not.toContain(otherRoot.name);
    expect(stderr).not.toContain(decoy.name);
    expect(stderr).not.toContain('linked by git');
    expect(repoSearchTeamIds(r.requests)).toEqual([open.id]);
    expectApiWrites(r, []);
    expectLinked(git.dir, {
      orgId: open.id,
      projectId: folderProject.id,
      projectName: git.folder,
    });
    expect(listFiles(git.root)).toEqual(
      [
        '.git/config',
        ...LINKED_FILES.map(f => `${git.rootDirectory}/${f}`),
      ].sort()
    );
    expect(await readGlobalConfig(cli.globalConfigDir)).not.toHaveProperty(
      'currentTeam'
    );
  });

  test('links the repo root match without searching the SAML-limited team under --yes', async ({
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const {
      team,
      teams: [sso],
    } = await login({
      token: 'user',
      teams: [{ prefix: 'sso', saml: true }],
    });
    const git = checkout(
      tmpDir(),
      (org, repo) => `https://github.com/${org}/${repo}.git`
    );
    const repoProject = await seed.project({
      team,
      name: uniqueName('dashboard'),
      rootDirectory: git.rootDirectory,
      git: { org: git.org, repo: git.repo },
    });

    const r = await cli.interact(
      ['link', '--yes'],
      { cwd: git.dir, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which team?');
        session.type(team.slug);
        await session.waitFor(`❯ ${team.name} (${team.slug})`);
        session.press('enter');
      }
    );

    expect(r.exitCode, r.stderr).toBe(0);
    const { stderr } = r;
    expect(stderr).toContain(`${team.slug}/${repoProject.name}`);
    expect(stderr).toContain(`${sso.name} (${sso.slug}) 🔒`);
    expect(stderr).not.toContain('Searched teams:');
    expect(stderr).not.toContain('Which project?');
    expect(repoSearchTeamIds(r.requests)).toEqual([team.id]);
    expect(r.requests.map(q => q.query.teamId)).not.toContain(sso.id);
    expectApiWrites(r, []);
    expectRepoLinked(git, repoProject, team.id);
    expect(await readGlobalConfig(cli.globalConfigDir)).not.toHaveProperty(
      'currentTeam'
    );
  });
});

describe('link with an existing .vercel/repo.json', () => {
  test('keeps the existing repo.json entries when adding a repo root match', async ({
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const { team } = await login();
    const git = checkout(
      tmpDir(),
      (org, repo) => `https://github.com/${org}/${repo}.git`
    );
    // Not connected to the repository, so the `repoUrl` search doesn't
    // return it.
    const api = await seed.project({ team, name: uniqueName('api') });
    const apiEntry: RepoEntry = {
      directory: 'apps/api',
      id: api.id,
      name: api.name,
      orgId: team.id,
    };
    writeRepoJson(git.root, [apiEntry]);
    const web = await seed.project({
      team,
      name: uniqueName('web'),
      rootDirectory: git.rootDirectory,
      git: { org: git.org, repo: git.repo },
    });

    // With a TTY, as the unit test's client has: without one, `setupAndLink`
    // skips the `repoUrl` search and creates a project (#2343). The only team
    // is picked for the user and `--yes` links the Git match, so nothing
    // prompts.
    const r = await cli.run(['link', '--yes'], {
      cwd: git.dir,
      scope: null,
      terminal: true,
    });

    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`${team.slug}/${web.name}`);
    expect(repoSearchTeamIds(r.requests)).toEqual([team.id]);
    expectApiWrites(r, []);
    expectRepoLinked(git, web, team.id, { existing: [apiEntry] });
    expect(await readGlobalConfig(cli.globalConfigDir)).not.toHaveProperty(
      'currentTeam'
    );
  });

  test("doesn't prompt to pick a project from an existing repo.json", async ({
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const { team } = await login();
    // No `.git`: link finds the root by its `.vercel/repo.json`.
    const root = join(tmpDir(), uniqueName('repo'));
    const folder = uniqueName('docs');
    const cwd = projectDir(root, `apps/${folder}`);
    const one = await seed.project({ team, name: uniqueName('repo-proj') });
    const two = await seed.project({ team, name: uniqueName('repo-proj') });
    // Both entries match any directory in the repository, which would make
    // `getProjectLinkFromRepoLink` ask "Please select a Project:".
    const repoJson = writeRepoJson(root, [
      { id: one.id, name: one.name, directory: '.', orgId: team.id },
      { id: two.id, name: two.name, directory: '.', orgId: team.id },
    ]);
    const docs = await seed.project({ team, name: folder });

    const r = await cli.interact(
      ['link'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which project?', REPO_SEARCH);
        await session.waitFor(`❯ ${folder} (folder name)`);
        session.press('enter');
      }
    );

    expect(r.exitCode, r.stderr).toBe(0);
    const { stderr } = r;
    expect(stderr).toContain(`${team.slug}/${folder}`);
    expect(stderr).not.toContain('Please select a Project:');
    expectApiWrites(r, []);
    expectLinked(cwd, {
      orgId: team.id,
      projectId: docs.id,
      projectName: folder,
    });
    expect(readText(root, '.vercel/repo.json')).toBe(repoJson);
    expect(listFiles(root)).toEqual(
      [
        '.vercel/repo.json',
        ...LINKED_FILES.map(f => `apps/${folder}/${f}`),
      ].sort()
    );
    expect(await readGlobalConfig(cli.globalConfigDir)).not.toHaveProperty(
      'currentTeam'
    );
  });
});

// These pin a bug: https://github.com/vercel/vercel-internal/issues/2343.
// Without a TTY, `setupAndLink` skips the `repoUrl` search, so `link --yes`
// never sees the team's Git-linked project for this directory. It creates a
// project named after the folder and, in a real checkout, connects the
// repository to it. When #2343 is fixed, these runs should link the Git match
// into root `repo.json` with no writes, as the TTY run above does.
describe('link --yes without a TTY in a Git checkout', () => {
  test('creates a project instead of linking the Git match (#2343)', async ({
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const { team } = await login();
    const git = checkout(
      tmpDir(),
      (org, repo) => `https://github.com/${org}/${repo}.git`
    );
    const web = await seed.project({
      team,
      name: uniqueName('web'),
      rootDirectory: git.rootDirectory,
      git: { org: git.org, repo: git.repo },
    });

    const r = await cli.run(['link', '--yes'], { cwd: git.dir, scope: null });

    expect(r.exitCode, r.stderr).toBe(0);
    const { stderr } = r;
    expect(stderr).toContain(`Created         ${team.slug}/${git.folder}`);
    expect(stderr).not.toContain(web.name);
    expect(repoSearchTeamIds(r.requests)).toEqual([]);
    // This checkout has only `.git/config`, so `git` finds no repository
    // and the CLI doesn't offer to connect it.
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v1/projects',
        query: { teamId: team.id },
        body: { name: git.folder },
      },
    ]);
    const created = readLink(git.dir);
    expect(created).toMatchObject({ orgId: team.id, projectName: git.folder });
    expect(created?.projectId).not.toBe(web.id);
    expect(listFiles(git.root)).toEqual(
      [
        '.git/config',
        ...LINKED_FILES.map(f => `${git.rootDirectory}/${f}`),
      ].sort()
    );
    expect(await readGlobalConfig(cli.globalConfigDir)).not.toHaveProperty(
      'currentTeam'
    );
  });

  test('connects the repository to the project it creates (#2343)', async ({
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const { team } = await login();
    const git = gitRepository(tmpDir());
    const web = await seed.project({
      team,
      name: uniqueName('web'),
      rootDirectory: git.rootDirectory,
      git: { org: git.org, repo: git.repo },
    });

    const r = await cli.run(['link', '--yes'], { cwd: git.dir, scope: null });

    expect(r.exitCode, r.stderr).toBe(0);
    const { stderr } = r;
    expect(stderr).toContain(`Created         ${team.slug}/${git.folder}`);
    expect(stderr).not.toContain(web.name);
    expect(stderr).toContain(
      `Connecting GitHub repository: https://github.com/${git.org}/${git.repo}`
    );
    expect(repoSearchTeamIds(r.requests)).toEqual([]);
    const created = readLink(git.dir);
    expect(created).toMatchObject({ orgId: team.id, projectName: git.folder });
    expect(created?.projectId).not.toBe(web.id);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v1/projects',
        query: { teamId: team.id },
        body: { name: git.folder },
      },
      // The user has no GitHub Login Connection, so vercel/api refuses the
      // connect (`bad_request`, "You need to add a Login Connection"). With
      // one, the new project would deploy on every push to the repository.
      {
        method: 'POST',
        path: '/v9/projects/:id/link',
        params: { id: created!.projectId! },
        query: { teamId: team.id },
        body: { type: 'github', repo: `${git.org}/${git.repo}` },
        status: 400,
      },
    ]);
    expect(listFiles(git.root).filter(f => !f.startsWith('.git/'))).toEqual(
      LINKED_FILES.map(f => `${git.rootDirectory}/${f}`)
    );
    expect(await readGlobalConfig(cli.globalConfigDir)).not.toHaveProperty(
      'currentTeam'
    );
  });
});

/**
 * A real Git repository (`git init`) whose `origin` is a GitHub HTTPS URL,
 * with an empty `apps/<folder>`. Unlike `checkout`, `git` itself finds it,
 * so the CLI's Git-connect step reads its remote.
 */
function gitRepository(parent: string) {
  const org = uniqueName('gh-org');
  const repo = uniqueName('services');
  const folder = uniqueName('web');
  const rootDirectory = `apps/${folder}`;
  const root = join(parent, repo);
  mkdirSync(root, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync(
    'git',
    ['remote', 'add', 'origin', `https://github.com/${org}/${repo}.git`],
    { cwd: root }
  );
  const dir = projectDir(root, rootDirectory);
  return { org, repo, folder, rootDirectory, root, dir };
}

/** A project entry in `.vercel/repo.json`. */
interface RepoEntry {
  id: string;
  name: string;
  directory: string;
  orgId: string;
}

/**
 * Write `<root>/.vercel/repo.json` for the `origin` remote, as the CLI
 * formats it, and return its contents.
 */
function writeRepoJson(root: string, projects: RepoEntry[]): string {
  const contents = `${JSON.stringify({ remoteName: 'origin', projects }, null, 2)}\n`;
  mkdirSync(join(root, '.vercel'), { recursive: true });
  writeFileSync(join(root, '.vercel/repo.json'), contents);
  return contents;
}

/**
 * Assert a repository link: `.vercel/repo.json` at the checkout root lists
 * the `existing` entries and then `project`, and the directory has no
 * `.vercel/project.json`, only the `.env.local` from the OIDC refresh.
 */
function expectRepoLinked(
  git: { root: string; rootDirectory: string },
  project: { id: string; name: string },
  orgId: string,
  opts: { existing?: RepoEntry[] } = {}
): void {
  expect(listFiles(git.root)).toEqual([
    '.git/config',
    '.gitignore',
    '.vercel/README.txt',
    '.vercel/repo.json',
    `${git.rootDirectory}/.env.local`,
  ]);
  expect(readText(git.root, '.gitignore')).toBe('.vercel\n.env*\n');
  expect(readText(git.root, `${git.rootDirectory}/.env.local`)).toMatch(
    OIDC_ONLY_ENV_LOCAL
  );
  expect(JSON.parse(readText(git.root, '.vercel/repo.json'))).toEqual({
    remoteName: 'origin',
    projects: [
      ...(opts.existing ?? []),
      {
        id: project.id,
        name: project.name,
        directory: git.rootDirectory,
        orgId,
      },
    ],
  });
}
