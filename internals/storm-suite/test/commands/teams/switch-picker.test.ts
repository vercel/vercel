import { describe } from 'vitest';
import { readGlobalConfig } from '#storm/testserver/vercel-cli';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { SAVED_TEAM, saveCurrentTeam } from '../../../src/saved-team.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';

// The `Switch to:` picker of `vercel teams switch` (src/commands/teams/switch.ts)
// at a terminal. It lists the teams sorted by name, with the current one
// selected. Teams are named for their slugs, so `open-…` sorts before the
// main `team-…`. Most tests read the saved team (`SAVED_TEAM`), since the
// fixture's `--token` drops it. Ports the picker tests of
// test/unit/commands/teams/switch.test.ts.

async function currentTeam(cli: { globalConfigDir: string }) {
  return (await readGlobalConfig(cli.globalConfigDir))?.currentTeam;
}

describe('teams switch picker', () => {
  test('switches to another team and back', async ({ login, cli }) => {
    const {
      team,
      teams: [open],
    } = await login({ teams: [{ prefix: 'open' }] });
    await saveCurrentTeam(cli, team);

    const there = await cli.interact(
      ['teams', 'switch'],
      { ...SAVED_TEAM, terminal: true },
      async session => {
        await session.waitFor('Switch to:');
        await session.waitFor(`❯ ${team.name} (${team.slug}) (current)`);
        session.press('up');
        await session.waitFor(`❯ ${open.name} (${open.slug})`);
        session.press('enter');
      }
    );
    expect(there.exitCode, there.stderr).toBe(0);
    expect(there.stderr).toContain(
      `Success! The team ${open.name} (${open.slug}) is now active!`
    );
    expect(await currentTeam(cli)).toBe(open.id);

    const back = await cli.interact(
      ['teams', 'switch'],
      { ...SAVED_TEAM, terminal: true },
      async session => {
        await session.waitFor(`❯ ${open.name} (${open.slug}) (current)`);
        session.press('down');
        await session.waitFor(`❯ ${team.name} (${team.slug})`);
        session.press('enter');
      }
    );
    expect(back.exitCode, back.stderr).toBe(0);
    expect(back.stderr).toContain(
      `Success! The team ${team.name} (${team.slug}) is now active!`
    );
    expectApiWrites(back, []);
    expect(await currentTeam(cli)).toBe(team.id);
  });

  test('lists no personal account, and keeps the current team on Enter', async ({
    login,
    cli,
  }) => {
    const { user, team } = await login({ teams: [{ prefix: 'open' }] });
    await saveCurrentTeam(cli, team);

    const r = await cli.interact(
      ['teams', 'switch'],
      { ...SAVED_TEAM, terminal: true, env: TELEMETRY_DEBUG_ENV },
      async session => {
        await session.waitFor(`❯ ${team.name} (${team.slug}) (current)`);
        session.press('enter');
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).not.toContain('Personal Account');
    expect(r.stderr).not.toContain(user.username);
    expect(r.stderr).toContain('No changes made');
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [{ key: 'subcommand:switch', value: 'switch' }]);
    expect(await currentTeam(cli)).toBe(team.id);
  });

  test('selects the default team when no team is saved', async ({
    login,
    cli,
  }) => {
    const { team } = await login({ teams: [{ prefix: 'alpha' }] });

    // `--token` with no `--scope`: no current team, so the user's default
    // team is the current one.
    const r = await cli.interact(
      ['teams', 'switch'],
      { scope: null, terminal: true },
      async session => {
        await session.waitFor(`❯ ${team.name} (${team.slug}) (current)`);
        session.press('enter');
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain('No changes made');
    expectApiWrites(r, []);
  });

  test('warns about a stale saved team and still switches', async ({
    login,
    cli,
  }) => {
    const {
      teams: [open],
    } = await login({ teams: [{ prefix: 'open' }] });
    await saveCurrentTeam(cli, { id: 'team_stale_not_a_member' });

    const r = await cli.interact(
      ['teams', 'switch'],
      { ...SAVED_TEAM, terminal: true },
      async session => {
        await session.waitFor(
          'You are no longer a member of the previously selected team'
        );
        await session.waitFor('Switch to:');
        await session.waitFor(`❯ ${open.name} (${open.slug})`);
        session.press('enter');
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).not.toContain('(current)');
    expect(r.stderr).toContain(
      `The team ${open.name} (${open.slug}) is now active!`
    );
    expect(await currentTeam(cli)).toBe(open.id);
  });

  test('switches to the picked team whose slug is the username', async ({
    login,
    seed,
    cli,
  }) => {
    await login();
    const username = uniqueName('zulu');
    const user = await seed.user({ username, team: { slug: username } });
    const alpha = await seed.team({ owner: user, slug: uniqueName('alpha') });
    const token = await seed.token({ user });
    await saveCurrentTeam(cli, alpha);

    const r = await cli.interact(
      ['teams', 'switch'],
      { ...SAVED_TEAM, as: token, terminal: true },
      async session => {
        await session.waitFor(`❯ ${alpha.name} (${alpha.slug}) (current)`);
        session.press('down');
        await session.waitFor(`❯ ${username} (${username})`);
        session.press('enter');
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      `Success! The team ${username} (${username}) is now active!`
    );
    expect(await currentTeam(cli)).toBe(user.defaultTeam.id);
  });
});
