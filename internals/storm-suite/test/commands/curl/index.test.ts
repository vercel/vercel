import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { projectDir, projectRequests } from '../../../src/link.ts';
import { uniqueName } from '../../../src/names.ts';
import { readLink, writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel curl <path>` links through `ensureLink`
// (src/util/link/ensure-link.ts) with only `autoConfirm`, and only for a
// relative path without `--deployment` (`getDeploymentUrlAndToken` in
// src/commands/curl/shared.ts, which `httpstat` shares). It then targets the
// production alias or the latest deployment. Testserver has no seeded
// deployments yet, so these tests stop at "No deployment URL found".
//
// Ports "uses the project linked during the run" and "throws when no target
// or latest deployments exist" from test/unit/commands/curl/index.test.ts.
// The multi-team `missing_scope` case for `curl` and `httpstat` is in
// commands/link/callers.test.ts.

// Suspected bug: an expected state printed as an unexpected error, and
// reported to Sentry. https://github.com/vercel/vercel-internal/issues/2259
const NO_DEPLOYMENT =
  'An unexpected error occurred in curl: Error: No deployment URL found for the project';

describe('curl', () => {
  test('links the folder-name match under --yes before targeting', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('curl-link');
    const { team, project } = await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.run(['curl', '/api/hello', '--yes'], { cwd });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(`Linked          ${team.slug}/${name}`);
    expect(r.stderr).toContain(NO_DEPLOYMENT);
    // `ensureLink` returns the project it fetched, so curl doesn't re-read it.
    expect(
      projectRequests(r.requests).filter(p => p.startsWith('GET /v9/projects/'))
    ).toEqual([`GET /v9/projects/${name}?teamId=${team.id}`]);
    expectApiWrites(r, []);
    expect(readLink(cwd)).toEqual({
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
  });

  test('fails when the linked project has no deployments', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('curl-linked') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { orgId: team.id, projectId: project.id });

    const r = await cli.run(['curl', '/api/hello'], { cwd });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(NO_DEPLOYMENT);
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual(['.vercel/project.json']);
  });

  test('creates a project under --yes when none matches the folder', async ({
    login,
    cli,
    tmpDir,
  }) => {
    // Pins today's behavior: `curl` doesn't pass `requireExistingLink`.
    // https://github.com/vercel/vercel-internal/issues/2261
    const { team } = await login();
    const name = uniqueName('curl-create');
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.run(['curl', '/', '--yes'], { cwd });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(NO_DEPLOYMENT);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v1/projects',
        query: { teamId: team.id },
        body: { name },
      },
    ]);
    expect(readLink(cwd)).toMatchObject({ orgId: team.id, projectName: name });
  });
});
