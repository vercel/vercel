import { describe } from 'vitest';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import {
  expect,
  type SeededUser,
  type Seeder,
  test,
} from '../../../src/test.ts';
import { memberUids } from './setup.ts';

// `vercel teams members remove <member>` (src/commands/teams/members-remove.ts)
// for a team without an invoice recipient: it resolves the member, shows a
// preview and asks before it removes. The invoice recipient hand-off is in
// members-remove-invoice.test.ts. Ports the remove tests of
// test/unit/commands/teams/members.test.ts.

/** A team the login's user owns, with one more member. */
async function teamWithMember(seed: Seeder, owner: SeededUser) {
  const member = await seed.user();
  const team = await seed.team({ owner, members: [{ user: member }] });
  return { team, member };
}

describe('teams members remove', () => {
  test('removes the member after confirmation', async ({
    login,
    seed,
    cli,
    api,
  }) => {
    const { user } = await login();
    const { team, member } = await teamWithMember(seed, user);

    const r = await cli.interact(
      ['teams', 'members', 'remove', member.email],
      { scope: team, terminal: true, env: TELEMETRY_DEBUG_ENV },
      async session => {
        await session.waitFor('Remove this team member?');
        session.type('y');
        session.press('enter');
        await session.waitFor('Removed');
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toMatch(
      new RegExp(`Team\\s+${team.name} \\(${team.slug}\\)`)
    );
    expect(r.stderr).toMatch(
      new RegExp(`Member\\s+${member.username} \\(${member.email}\\)`)
    );
    expect(r.stderr).toMatch(
      new RegExp(`✓ Removed\\s+${member.username} \\(${member.email}\\)`)
    );
    expect(r.stderr).not.toContain(`from team ${team.id}`);
    expectApiWrites(r, [
      {
        method: 'DELETE',
        path: '/v2/teams/:teamId/members/:uid',
        params: { teamId: team.id, uid: member.id },
      },
    ]);
    expectTelemetryEvents(r, [
      { key: 'subcommand:members', value: 'members remove' },
    ]);
    await expect.poll(() => memberUids(api, team.id)).toEqual([user.id]);
  });

  test('keeps the member when confirmation is declined', async ({
    login,
    seed,
    cli,
    api,
  }) => {
    const { user } = await login();
    const { team, member } = await teamWithMember(seed, user);

    const r = await cli.interact(
      ['teams', 'members', 'remove', member.email],
      { scope: team, terminal: true },
      async session => {
        await session.waitFor('Remove this team member?');
        session.type('n');
        session.press('enter');
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain('Canceled.');
    expectApiWrites(r, []);
    expect(await memberUids(api, team.id)).toEqual([user.id, member.id].sort());
  });

  test('prints the API result as JSON on stdout, the preview on stderr', async ({
    login,
    seed,
    cli,
    api,
  }) => {
    const { user } = await login();
    const { team, member } = await teamWithMember(seed, user);

    const r = await cli.interact(
      ['teams', 'members', 'remove', member.email, '--json'],
      { scope: team, terminal: true },
      async session => {
        await session.waitFor('Remove this team member?');
        session.type('y');
        session.press('enter');
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ id: team.id });
    expect(r.stderr).toContain(`${team.name} (${team.slug})`);
    expect(r.stderr).not.toContain('Removed');
    expectApiWrites(r, [
      {
        method: 'DELETE',
        path: '/v2/teams/:teamId/members/:uid',
        params: { teamId: team.id, uid: member.id },
      },
    ]);
    await expect.poll(() => memberUids(api, team.id)).toEqual([user.id]);
  });

  test('resolves a member by uid', async ({ login, seed, cli, api }) => {
    const { user } = await login();
    const { team, member } = await teamWithMember(seed, user);

    const r = await cli.interact(
      ['teams', 'members', 'rm', member.id],
      { scope: team, terminal: true },
      async session => {
        await session.waitFor('Remove this team member?');
        session.type('y');
        session.press('enter');
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'DELETE',
        path: '/v2/teams/:teamId/members/:uid',
        params: { teamId: team.id, uid: member.id },
      },
    ]);
    await expect.poll(() => memberUids(api, team.id)).toEqual([user.id]);
  });

  test('refuses under --non-interactive, with the preview as data', async ({
    login,
    seed,
    cli,
    api,
  }) => {
    const { user } = await login();
    const { team, member } = await teamWithMember(seed, user);

    const r = await cli.run(
      ['teams', 'members', 'remove', member.email, '--non-interactive'],
      { scope: team }
    );
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = JSON.parse(r.stdout);
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
      action: 'confirmation_required',
      userActionRequired: true,
      message:
        'To remove this team member, rerun the command in an interactive terminal and confirm the prompt. No team member was removed.',
      hint: 'Run this command in an interactive terminal to review and confirm removal.',
      data: {
        team: { id: team.id, name: team.name, slug: team.slug },
        member: {
          uid: member.id,
          email: member.email,
          username: member.username,
        },
      },
    });
    expect(payload.next[0].command).toContain('teams members remove <member>');
    expect(payload.next[0].command).not.toContain('--non-interactive');
    expectApiWrites(r, []);
    expect(await memberUids(api, team.id)).toEqual([user.id, member.id].sort());
  });

  test('refuses without a terminal instead of prompting', async ({
    login,
    seed,
    cli,
    api,
  }) => {
    const { user } = await login();
    const { team, member } = await teamWithMember(seed, user);

    const r = await cli.run(['teams', 'members', 'remove', member.email], {
      scope: team,
    });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(JSON.parse(r.stdout)).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
      message:
        'To remove this team member, rerun the command in an interactive terminal and confirm the prompt. No team member was removed.',
    });
    expect(r.stderr).not.toContain('Remove this team member?');
    expectApiWrites(r, []);
    expect(await memberUids(api, team.id)).toEqual([user.id, member.id].sort());
  });

  test('names the member argument under --non-interactive', async ({
    login,
    cli,
  }) => {
    await login();
    const r = await cli.run([
      'teams',
      'members',
      'remove',
      '--non-interactive',
    ]);
    expect(r.exitCode, r.stderr).toBe(2);
    const payload = JSON.parse(r.stdout);
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
    });
    expect(payload.next[0].command).toContain('teams members remove <member>');
    expect(payload.next[0].command).not.toContain('--non-interactive');
    expectApiWrites(r, []);
  });
});
