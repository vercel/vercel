import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import {
  parseActionRequired,
  projectDir,
  projectRequests,
} from '../../../src/link.ts';
import { uniqueName } from '../../../src/names.ts';
import { readLink, writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test, type VercelResult } from '../../../src/test.ts';
import { seedEnv } from '../env/setup.ts';
import {
  FREE_PORTS,
  fetchPage,
  filesBesideDevState,
  INDEX_HTML,
  PAGE,
  STATIC_PROJECT,
  waitForReady,
  writeRepoJson,
} from './setup.ts';

// How `vercel dev` finds its project (src/commands/dev/dev.ts). It reads the
// local link and, when there is none, warns and runs unlinked under
// `--local`, fails for a `--project` that isn't found, or links through
// `setupAndLink` (src/util/link/setup-and-link.ts), which needs `--yes` or a
// TTY. A linked project's `rootDirectory` is resolved from the repository
// root, and dev pulls the development env before it serves.
//
// Ports from test/unit/commands/dev/index.test.ts "--local: shows warning
// message and starts dev server for unlinked project" and, in part, "omits
// the IDs for unlinked projects in --local mode" (no project request), and
// from test/integration-2.test.ts "[vc dev] should show prompts to set up
// project". "passes the linked project and org IDs to DevServer" stays a unit
// test: it checks a mocked DevServer.
//
// Dev runs until stopped. Each test that starts it waits for the ready line,
// fetches the page, and stops it with SIGINT, as Ctrl+C would.

/** Dev's exit code after SIGINT: its cleanup exits 130. */
const SIGINT_EXIT = 130;

/** The `GET /v3/env/pull/<projectId>` record dev sends once linked. */
function envPull(r: VercelResult, projectId: string) {
  return r.requests.find(
    req => req.method === 'GET' && req.path === `/v3/env/pull/${projectId}`
  );
}

describe('dev', () => {
  test('links the folder-name match under --yes and serves the folder', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const name = uniqueName('dev-yes');
    const { team, project } = await login({
      project: {
        name,
        ...STATIC_PROJECT,
      },
    });
    await seedEnv(api, project.id, {
      key: 'REDIS_CONNECTION_STRING',
      value: 'redis://development',
      target: ['development'],
    });
    const cwd = projectDir(tmpDir(), name, INDEX_HTML);

    const r = await cli.interact(
      ['dev', '--yes', ...FREE_PORTS],
      { cwd, scope: null },
      async session => {
        expect(await fetchPage(await waitForReady(session))).toBe(PAGE);
        await session.stop();
      }
    );

    expect(r.exitCode, r.stderr).toBe(SIGINT_EXIT);
    expect(r.stderr).toContain(`Linked          ${team.slug}/${name}`);
    expectApiWrites(r, []);
    // Without a TTY, the link doesn't offer the `.env.local` pull.
    expect(filesBesideDevState(cwd)).toEqual([
      '.gitignore',
      '.vercel/README.txt',
      '.vercel/project.json',
      'index.html',
    ]);
    expect(readFileSync(join(cwd, '.gitignore'), 'utf8')).toBe('.vercel\n');
    expect(readLink(cwd)).toEqual({
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
    expect(envPull(r, project.id)).toMatchObject({
      query: { source: 'vercel-cli:dev' },
      status: 200,
      responseBody: {
        kind: 'json',
        value: { env: { REDIS_CONNECTION_STRING: 'redis://development' } },
      },
    });
  });

  test('starts a linked folder without prompting', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: {
        name: uniqueName('dev-linked'),
        ...STATIC_PROJECT,
      },
    });
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'), INDEX_HTML);
    writeLink(cwd, { orgId: team.id, projectId: project.id });

    const r = await cli.interact(
      ['dev', ...FREE_PORTS],
      { cwd, scope: null },
      async session => {
        expect(await fetchPage(await waitForReady(session))).toBe(PAGE);
        await session.stop();
      }
    );

    expect(r.exitCode, r.stderr).toBe(SIGINT_EXIT);
    expect(r.stderr).not.toContain('Linked');
    expect(r.stderr).not.toContain('requires confirmation');
    expectApiWrites(r, []);
    expect(filesBesideDevState(cwd)).toEqual([
      '.vercel/project.json',
      'index.html',
    ]);
    expect(envPull(r, project.id)).toMatchObject({ status: 200 });
  });

  test('serves from the repository root when repo.json links the project', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: {
        name: uniqueName('dev-repo'),
        rootDirectory: 'web',
        ...STATIC_PROJECT,
      },
    });
    const root = tmpDir();
    writeRepoJson(root, {
      id: project.id,
      name: project.name,
      orgId: team.id,
      directory: 'web',
    });
    const repoJson = readFileSync(join(root, '.vercel/repo.json'), 'utf8');
    const webPage = '<h1>dev link web</h1>\n';
    // Served only if dev stopped at the repository root.
    writeFileSync(join(root, 'index.html'), '<h1>dev link root</h1>\n');
    const cwd = projectDir(root, 'web', { 'index.html': webPage });

    const r = await cli.interact(
      ['dev', ...FREE_PORTS],
      { cwd, scope: null },
      async session => {
        // Dev moves to the repository root before it appends `rootDirectory`;
        // otherwise it would look in `web/web`.
        expect(await fetchPage(await waitForReady(session))).toBe(webPage);
        await session.stop();
      }
    );

    expect(r.exitCode, r.stderr).toBe(SIGINT_EXIT);
    expectApiWrites(r, []);
    expect(readFileSync(join(root, '.vercel/repo.json'), 'utf8')).toBe(
      repoJson
    );
    expect(filesBesideDevState(root)).toEqual([
      '.vercel/repo.json',
      'index.html',
      'web/index.html',
    ]);
    expect(envPull(r, project.id)).toMatchObject({ status: 200 });
  });

  test('runs --local in an unlinked folder with only the user request', async ({
    login,
    cli,
    tmpDir,
  }) => {
    await login();
    const cwd = projectDir(tmpDir(), uniqueName('dev-local'), INDEX_HTML);

    const r = await cli.interact(
      ['dev', '--local', ...FREE_PORTS],
      { cwd, scope: null },
      async session => {
        expect(await fetchPage(await waitForReady(session))).toBe(PAGE);
        await session.stop();
      }
    );

    expect(r.exitCode, r.stderr).toBe(SIGINT_EXIT);
    expect(r.stderr).toContain(
      'Running dev server in local mode without a project setup'
    );
    // Dev doesn't wait for the user request before it serves, so it can
    // still be in flight when the test stops dev. The driver waits up to 1s
    // after the process ends for the proxy to end that request's record.
    expect(r.requests.map(req => `${req.method} ${req.path}`)).toEqual([
      'GET /v2/user',
    ]);
    expect(filesBesideDevState(cwd)).toEqual(['index.html']);
  });

  test('requires a link for --tunnel', async ({ login, cli, tmpDir }) => {
    await login();
    const cwd = projectDir(tmpDir(), uniqueName('dev-tunnel'), INDEX_HTML);

    const r = await cli.run(['dev', '--local', '--tunnel', ...FREE_PORTS], {
      cwd,
      scope: null,
    });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      '`vercel dev --tunnel` requires a linked project. Run `vercel link` first.'
    );
    expect(projectRequests(r.requests)).toEqual([]);
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual(['index.html']);
  });

  test('fails cleanly when --project is not found', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team } = await login();
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'), INDEX_HTML);
    const missing = uniqueName('does-not-exist');

    const r = await cli.run(['dev', `--project=${missing}`, ...FREE_PORTS], {
      cwd,
      scope: null,
    });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      `Error: Project "${missing}" was not found in the current scope (${team.slug}).`
    );
    expect(r.stderr).not.toContain('unexpected error');
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual(['index.html']);
  });

  test('requires --yes without a TTY', async ({ login, cli, tmpDir }) => {
    const name = uniqueName('dev-headless');
    await login({ project: { name, ...STATIC_PROJECT } });
    const cwd = projectDir(tmpDir(), name, INDEX_HTML);

    const r = await cli.run(['dev', ...FREE_PORTS], { cwd, scope: null });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      'Error: Command `vercel dev` requires confirmation. Use option "--yes" to confirm.'
    );
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual(['index.html']);
  });

  test('prints confirmation_required under --non-interactive', async ({
    login,
    cli,
    tmpDir,
  }) => {
    await login();
    // No project matches the folder: with a match, --non-interactive could
    // link it.
    const cwd = projectDir(tmpDir(), uniqueName('dev-agent'), INDEX_HTML);

    const r = await cli.run(['dev', '--non-interactive', ...FREE_PORTS], {
      cwd,
      scope: null,
    });
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = parseActionRequired(r.stdout);
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
      message:
        'Command vercel dev requires confirmation. Use option --yes to confirm.',
    });
    expect(payload.next[0]?.command).toContain('--yes');
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual(['index.html']);
  });

  test('links through the picker and pulls .env.local when accepted', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const name = uniqueName('dev-picker');
    const { team, project } = await login({
      project: {
        name,
        ...STATIC_PROJECT,
      },
    });
    await seedEnv(api, project.id, {
      key: 'REDIS_CONNECTION_STRING',
      value: 'redis://development',
      target: ['development'],
    });
    const cwd = projectDir(tmpDir(), name, INDEX_HTML);

    const r = await cli.interact(
      ['dev', ...FREE_PORTS],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which project?');
        await session.waitFor(`${name} (folder name)`);
        session.press('enter');
        await session.waitFor(
          'Pull development environment variables into .env.local?'
        );
        session.press('enter');
        expect(await fetchPage(await waitForReady(session))).toBe(PAGE);
        await session.stop();
      }
    );

    expect(r.exitCode, r.stderr).toBe(SIGINT_EXIT);
    expect(r.stderr).toContain(`${team.slug}/${name}`);
    expectApiWrites(r, []);
    expect(filesBesideDevState(cwd)).toEqual([
      '.env.local',
      '.gitignore',
      '.vercel/README.txt',
      '.vercel/project.json',
      'index.html',
    ]);
    expect(readFileSync(join(cwd, '.gitignore'), 'utf8')).toBe(
      '.vercel\n.env*\n'
    );
    expect(readFileSync(join(cwd, '.env.local'), 'utf8')).toContain(
      'REDIS_CONNECTION_STRING="redis://development"'
    );
    expect(readLink(cwd)).toEqual({
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
  });

  test('stops at the link prompts on SIGINT without linking', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('dev-cancel');
    await login({ project: { name, ...STATIC_PROJECT } });
    const cwd = projectDir(tmpDir(), name, INDEX_HTML);

    // Ctrl+C is the only way out of dev's link prompts. Escape doesn't
    // cancel them as it does in `vercel link`, and dev's `not_linked` branch
    // ("User aborted", exit 0) is unreachable (#2429).
    const r = await cli.interact(
      ['dev', ...FREE_PORTS],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which project?');
        await session.waitFor(`${name} (folder name)`);
        await session.stop();
      }
    );

    // Dev registers its signal handlers after the link, so Node's default
    // SIGINT handling ends the process.
    expect(r).toMatchObject({ exitCode: null, signal: 'SIGINT' });
    expect(r.stderr).not.toContain('Linked');
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual(['index.html']);
  });

  test('creates a project from the picker and serves it', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team } = await login();
    const name = uniqueName('dev-create');
    const cwd = projectDir(tmpDir(), name, INDEX_HTML);

    const r = await cli.interact(
      ['dev', ...FREE_PORTS],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which project?');
        await session.waitFor('Create a new project');
        session.press('down');
        await session.waitFor('❯ Create a new project');
        session.press('enter');
        await session.waitFor('Name?');
        await session.waitFor(`(${name})`);
        session.press('enter');
        // A folder with only HTML is a static site, so link doesn't ask where
        // the code is.
        await session.waitFor('Detected static site');
        await session.waitFor('Customize settings?');
        session.press('enter');
        // A new project has no env to pull, so link doesn't offer `.env.local`.
        expect(await fetchPage(await waitForReady(session))).toBe(PAGE);
        await session.stop();
      }
    );

    expect(r.exitCode, r.stderr).toBe(SIGINT_EXIT);
    expect(r.stderr).toContain(`Created         ${team.slug}/${name}`);
    expect(r.stderr).not.toContain('Pull development environment');
    expect(r.stderr).not.toContain('Code directory?');
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v1/projects',
        query: { teamId: team.id },
        body: { name, framework: null },
      },
    ]);
    const project = await api<{ id: string; accountId: string }>(
      `/v9/projects/${name}`
    );
    expect(project.accountId).toBe(team.id);
    expect(filesBesideDevState(cwd)).toEqual([
      '.gitignore',
      '.vercel/README.txt',
      '.vercel/project.json',
      'index.html',
    ]);
    expect(readFileSync(join(cwd, '.gitignore'), 'utf8')).toBe('.vercel\n');
    expect(readLink(cwd)).toEqual({
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
  });
});
