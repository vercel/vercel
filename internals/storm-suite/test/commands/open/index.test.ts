import { existsSync } from 'node:fs';
import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { projectDir } from '../../../src/link.ts';
import { uniqueName } from '../../../src/names.ts';
import { openedUrls, stubOpener } from '../../../src/opener.ts';
import { readLink, writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel open` links through `ensureLink` (src/util/link/ensure-link.ts)
// with only `autoConfirm`, then opens the project's dashboard with the `open`
// package, which spawns `xdg-open` on Linux (`open` on macOS). The tests put
// a stub opener on `PATH` that records the URL it gets.
//
// Each call passes the stub's `PATH` (src/opener.ts) in its `env`, which
// replaces the host's `PATH` for that call.
//
// Ports the link tests of test/unit/commands/open/index.test.ts. The
// multi-team `missing_scope` case is in commands/link/callers.test.ts.

describe('open', () => {
  test('opens the linked project dashboard', async ({ login, cli, tmpDir }) => {
    const { team, project } = await login({
      project: { name: uniqueName('open-linked') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { orgId: team.id, projectId: project.id });
    const stub = stubOpener(tmpDir());
    const url = `https://vercel.com/${team.slug}/${project.name}`;

    const r = await cli.run(['open'], { cwd, env: { PATH: stub.path } });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`Opening ${url} in your browser...`);
    expect(await openedUrls(stub)).toEqual([url]);
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual(['.vercel/project.json']);
  });

  test('opens the linked project dashboard with --yes', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('open-yes') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { orgId: team.id, projectId: project.id });
    const stub = stubOpener(tmpDir());

    const r = await cli.run(['open', '--yes'], {
      cwd,
      env: { PATH: stub.path },
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(await openedUrls(stub)).toEqual([
      `https://vercel.com/${team.slug}/${project.name}`,
    ]);
    expectApiWrites(r, []);
  });

  test('requires --yes to link an unlinked folder without a TTY', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('open-unlinked');
    await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);
    const stub = stubOpener(tmpDir());

    const r = await cli.run(['open'], { cwd, env: { PATH: stub.path } });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain('requires confirmation');
    expect(r.stderr).toContain('--yes');
    expect(existsSync(stub.opened)).toBe(false);
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });

  test('creates a project under --yes when none matches the folder', async ({
    login,
    cli,
    tmpDir,
  }) => {
    // Pins today's behavior: `open` doesn't pass `requireExistingLink`.
    // https://github.com/vercel/vercel-internal/issues/2261
    const { team } = await login();
    const name = uniqueName('open-create');
    const cwd = projectDir(tmpDir(), name);
    const stub = stubOpener(tmpDir());

    const r = await cli.run(['open', '--yes'], {
      cwd,
      env: { PATH: stub.path },
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v1/projects',
        query: { teamId: team.id },
        body: { name },
      },
    ]);
    expect(readLink(cwd)).toMatchObject({ orgId: team.id, projectName: name });
    expect(await openedUrls(stub)).toEqual([
      `https://vercel.com/${team.slug}/${name}`,
    ]);
  });

  test('crashes when no browser opener exists', async ({
    login,
    cli,
    tmpDir,
  }) => {
    // Suspected bug: the spawn error reaches the unexpected-error handler.
    // https://github.com/vercel/vercel-internal/issues/2258
    const { team, project } = await login({
      project: { name: uniqueName('open-no-opener') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { orgId: team.id, projectId: project.id });
    // An empty `PATH`: the CLI runs from an absolute Node path.
    const r = await cli.run(['open'], { cwd, env: { PATH: tmpDir() } });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      `Opening https://vercel.com/${team.slug}/${project.name} in your browser...`
    );
    expect(r.stderr).toContain('An unexpected error occurred!');
    expect(r.stderr).toMatch(/spawn (xdg-)?open ENOENT/);
    expectApiWrites(r, []);
  });
});
