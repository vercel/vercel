import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel project token [name]` (src/commands/project/token.ts): mints a
// project OIDC token and prints it. Ports
// test/unit/commands/project/token.test.ts.

describe('project token', () => {
  test('prints the token to stdout', async ({ login, cli }) => {
    const name = uniqueName('oidc');
    const { team, project } = await login({ project: { name } });

    const r = await cli.run(['project', 'token', name]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^\S+\n$/);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/projects/:id/token',
        params: { id: project.id },
        query: { teamId: team.id },
        body: { source: 'vercel-cli' },
        status: 200,
      },
    ]);
  });

  test('prints the token as JSON with --format=json', async ({
    login,
    cli,
  }) => {
    const name = uniqueName('oidc-json');
    await login({ project: { name } });

    const r = await cli.run(['project', 'token', name, '--format=json']);
    expect(r.exitCode, r.stderr).toBe(0);
    const body = JSON.parse(r.stdout) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(['token']);
    expect(body.token).toEqual(expect.any(String));
  });

  test('mints the token in the linked project team, not the current one', async ({
    login,
    cli,
    seed,
    tmpDir,
  }) => {
    const {
      team,
      teams: [other],
    } = await login({ teams: [{ prefix: 'linked' }] });
    const project = await seed.project({
      team: other,
      name: uniqueName('linked'),
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: other.id });

    // The default `--scope` names the main team.
    const r = await cli.run(['project', 'token'], { cwd });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^\S+\n$/);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/projects/:id/token',
        params: { id: project.id },
        query: { teamId: other.id },
        body: { source: 'vercel-cli' },
      },
    ]);
    expect(team.id).not.toBe(other.id);
  });
});
