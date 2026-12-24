import { describe } from 'vitest';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';
import { type ApiMember, lastResponse, requestsTo } from './setup.ts';

// `vercel teams members` (src/commands/teams/members.ts): the member list,
// as a table and as JSON, and its `--next` cursor. `teams members invite` is
// in invite.test.ts, `teams members remove` in members-remove.test.ts, and
// the nested help in index.test.ts. Ports the list tests of
// test/unit/commands/teams/members.test.ts.

const MEMBERS_LIST = /^\/v2\/teams\/[^/]+\/members$/;

interface MembersPage {
  members: ApiMember[];
  pagination: { count: number; next: number | null; prev: number | null };
}

describe('teams members', () => {
  test('lists the members in a table', async ({ login, seed, cli }) => {
    const { user } = await login();
    const member = await seed.user();
    const team = await seed.team({ owner: user, members: [{ user: member }] });

    const r = await cli.run(['teams', 'members', '--limit', '5'], {
      scope: team,
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/uid\s+Identity\s+Role/);
    expect(r.stderr).toMatch(
      new RegExp(`${user.id}\\s+${user.username}\\s+OWNER`)
    );
    expect(r.stderr).toMatch(
      new RegExp(`${member.id}\\s+${member.username}\\s+MEMBER`)
    );
    const [req] = requestsTo(r, 'GET', MEMBERS_LIST);
    expect(req?.path).toBe(`/v2/teams/${team.id}/members`);
    expect(req?.query.limit).toBe('5');
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [{ key: 'subcommand:members', value: 'members' }]);
  });

  test('prints the members as JSON', async ({ login, seed, cli }) => {
    const { user } = await login();
    const member = await seed.user();
    const team = await seed.team({ owner: user, members: [{ user: member }] });

    const r = await cli.run(['teams', 'members', '--format', 'json'], {
      scope: team,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const { members } = JSON.parse(r.stdout) as MembersPage;
    expect(members.map(m => m.uid).sort()).toEqual([user.id, member.id].sort());
    expect(members.find(m => m.uid === member.id)).toMatchObject({
      email: member.email,
      username: member.username,
      role: 'MEMBER',
    });
  });

  test('sends --next as the until cursor', async ({ login, cli }) => {
    const { team } = await login();
    const cursor = String(Date.now() + 3_600_000);

    const r = await cli.run(['teams', 'members', '--next', cursor]);
    expect(r.exitCode, r.stderr).toBe(0);
    const [req] = requestsTo(r, 'GET', MEMBERS_LIST);
    expect(req?.path).toBe(`/v2/teams/${team.id}/members`);
    expect(req?.query.until).toBe(cursor);
    expect(req?.query.next).toBeUndefined();
  });

  test('still reads the hidden -N as --next, and warns', async ({
    login,
    seed,
    cli,
  }) => {
    const { user } = await login();
    const team = await seed.team({
      owner: user,
      members: [{ user: await seed.user() }, { user: await seed.user() }],
    });
    const cursor = String(Date.now() + 3_600_000);

    const r = await cli.run(
      ['teams', 'members', '--limit', '1', '-N', cursor],
      { scope: team }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain('! -N is deprecated. Use --next.');
    const [req] = requestsTo(r, 'GET', MEMBERS_LIST);
    expect(req?.query.until).toBe(cursor);
    const page = lastResponse<MembersPage>(r, 'GET', MEMBERS_LIST);
    expect(page.members).toHaveLength(1);
    expect(page.pagination.next).toEqual(expect.any(Number));
    expect(r.stderr).toMatch(
      new RegExp(
        `^ *Next page:\\r?\\n {4}vercel teams members --limit 1 --next ${page.pagination.next}$`,
        'm'
      )
    );
  });

  test('refuses a --next that is not a cursor', async ({ login, cli }) => {
    await login();
    const r = await cli.run(['teams', 'members', '--next', 'oops']);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain(
      '--next must be the cursor printed with the previous page.'
    );
    expect(requestsTo(r, 'GET', MEMBERS_LIST)).toEqual([]);
  });

  test('needs a team scope', async ({ login, cli }) => {
    await login();
    // `--token` drops any saved team and `scope: null` sends no `--scope`.
    const r = await cli.run(['teams', 'members'], { scope: null });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain('Team scope is required');
    expect(requestsTo(r, 'GET', MEMBERS_LIST)).toEqual([]);
  });
});
