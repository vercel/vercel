import { describe } from 'vitest';
import { readGlobalConfig } from '#storm/testserver/vercel-cli';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';
import { answerCreate, teamDisplayName } from './setup.ts';

// `vercel teams add`, the deprecated name of `teams create`
// (src/commands/teams/add.ts), at a terminal: it prompts for the slug, the
// name and teammates to invite. A fault rule answers `POST /teams`, which
// Testserver can't serve (`answerCreate`). The `--non-interactive` runs are
// in add-non-interactive.test.ts and add-errors.test.ts. Ports
// test/unit/commands/teams/add.test.ts.
//
// A successful create runs over 30s: src/commands/teams/add.ts never clears
// the fallback timer in `createTeamWithTimeout`, so the CLI waits for it
// before it exits (suspected bug). So each success test has a file of its own.

describe('teams add at a terminal', () => {
  test('creates the team and makes it current', async ({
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

    const r = await cli.interact(
      ['teams', 'add'],
      { terminal: true, env: TELEMETRY_DEBUG_ENV },
      async session => {
        await session.waitFor('Pick a team identifier for its URL');
        await session.waitFor('Team URL');
        session.type(slug);
        session.press('enter');
        await session.waitFor('Pick a display name for your team');
        await session.waitFor('Team Name');
        session.type(name);
        session.press('enter');
        await session.waitFor('Invite your teammates!');
        await session.waitFor('Invite User');
        session.press('enter');
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      '`vercel teams add` is deprecated. Use `vercel teams create`.'
    );
    expect(r.stderr).toMatch(/Team created/);
    expect(r.stderr).toMatch(/Team name saved/);
    expect(r.stderr).toContain(
      'You can invite teammates later by running `vercel teams invite`'
    );
    expectApiWrites(r, [
      { method: 'POST', path: '/teams', body: { slug } },
      {
        method: 'PATCH',
        path: '/teams/:id',
        params: { id: team.id },
        body: { name },
      },
    ]);
    // The invite step records its (missing) emails too.
    expectTelemetryEvents(r, [
      { key: 'subcommand:create', value: 'add' },
      { key: 'output:team-id', value: team.id },
      { key: 'argument:email', value: 'NONE' },
      { key: 'output:invite-emails', value: '0' },
      { key: 'output:invites-sent', value: '0' },
      { key: 'output:invites-failed', value: '0' },
    ]);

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
