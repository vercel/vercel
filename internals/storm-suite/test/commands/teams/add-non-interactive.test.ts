import { describe } from 'vitest';
import { readGlobalConfig } from '#storm/testserver/vercel-cli';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import { answerCreate, teamDisplayName } from './setup.ts';

// `vercel teams create --slug <slug> --name <name> --non-interactive`
// (src/commands/teams/add.ts). A fault rule answers `POST /teams`, which
// Testserver can't serve (`answerCreate`). Ports the non-interactive success
// test of test/unit/commands/teams/add.test.ts; the refusals are in
// add-errors.test.ts.

describe('teams create --non-interactive', () => {
  test('creates the team with --slug and --name', async ({
    login,
    seed,
    proxy,
    cli,
    api,
  }) => {
    const { user } = await login();
    const slug = uniqueName('acme');
    const name = teamDisplayName();
    const team = await answerCreate(seed, proxy, user, slug);

    const r = await cli.run([
      'teams',
      'create',
      '--slug',
      slug,
      '--name',
      name,
      '--non-interactive',
    ]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`Team ${name} (vercel.com/${slug}) created.`);
    expect(r.stderr).not.toContain('is deprecated');
    expectApiWrites(r, [
      { method: 'POST', path: '/teams', body: { slug } },
      {
        method: 'PATCH',
        path: '/teams/:id',
        params: { id: team.id },
        body: { name },
      },
    ]);
    // Suspected bug, pinned: the CLI exits only once the fallback timer of
    // `createTeamWithTimeout` (30.5s) fires, since nothing clears it.
    expect(r.durationMs).toBeGreaterThan(30_000);
    expect(
      await api<{ slug: string; name: string }>(
        `/teams/${team.id}?teamId=${team.id}`
      )
    ).toMatchObject({ slug, name });
    expect((await readGlobalConfig(cli.globalConfigDir))?.currentTeam).toBe(
      team.id
    );
  });
});
