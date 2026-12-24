import { describe } from 'vitest';
import { expectApiWrites, requestLines } from '../../../src/requests.ts';
import { SAVED_TEAM, saveCurrentTeam } from '../../../src/saved-team.ts';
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
import { requestsTo } from './setup.ts';

// `vercel teams request [userId]`, and its deprecated name
// `teams access-request` (src/commands/teams/request.ts): the status of a
// request to join the current team. Ports
// test/unit/commands/teams/request.test.ts.

const DEPRECATED =
  '`vercel teams access-request` is deprecated. Use `vercel teams request`.';

const REQUESTED_AT = 1_700_000_000_000;

/** A team the owner owns, with a user who asked to join from GitHub. */
async function teamWithRequest(seed: Seeder, owner: SeededUser) {
  const requester = await seed.user();
  const team = await seed.team({
    owner,
    members: [
      {
        user: requester,
        accessRequest: { at: REQUESTED_AT, joinedFrom: { origin: 'github' } },
      },
    ],
  });
  return { team, requester };
}

describe('teams request', () => {
  test('shows the current user’s request to join the current team', async ({
    login,
    seed,
    cli,
  }) => {
    const { user } = await login();
    const { team, requester } = await teamWithRequest(seed, user);
    const token = await seed.token({ user: requester });
    // The requester can't name the team with `--scope` before joining, so
    // the team is the saved one.
    await saveCurrentTeam(cli, team);

    const r = await cli.run(['teams', 'request'], {
      ...SAVED_TEAM,
      as: token,
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(requestsTo(r, 'GET', /\/request/).map(req => req.path)).toEqual([
      `/v1/teams/${team.id}/request`,
    ]);
    expect(r.stderr).toContain(`Team: ${team.name} (${team.slug})`);
    expect(r.stderr).toContain('Confirmed: false');
    expect(r.stderr).toContain(`Access requested at: ${REQUESTED_AT}`);
    expect(r.stderr).toContain('Joined from: {"origin":"github"}');
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [{ key: 'subcommand:request', value: 'request' }]);
  });

  test('shows another user’s request as access-request <userId>', async ({
    login,
    seed,
    cli,
  }) => {
    const { user } = await login();
    const { team, requester } = await teamWithRequest(seed, user);

    const r = await cli.run(['teams', 'access-request', requester.id], {
      scope: team,
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(DEPRECATED);
    expect(requestsTo(r, 'GET', /\/request/).map(req => req.path)).toEqual([
      `/v1/teams/${team.id}/request/${requester.id}`,
    ]);
    expect(r.stderr).toContain(`Team: ${team.name} (${team.slug})`);
    expect(r.stderr).toContain('Confirmed: false');
    expectTelemetryEvents(r, [
      { key: 'subcommand:request', value: 'access-request' },
    ]);
  });

  test('prints the request as JSON', async ({ login, seed, cli }) => {
    const { user } = await login();
    const { team, requester } = await teamWithRequest(seed, user);

    const r = await cli.run(
      ['teams', 'request', requester.id, '--format', 'json'],
      { scope: team }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({
      teamSlug: team.slug,
      confirmed: false,
    });
  });

  test('needs a team scope', async ({ login, cli }) => {
    await login();
    // `--token` drops any saved team and `scope: null` sends no `--scope`.
    const r = await cli.run(['teams', 'request'], { scope: null });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain('team scope');
    expect(requestsTo(r, 'GET', /\/request/)).toEqual([]);
  });

  test('prints team_scope_required JSON under --non-interactive', async ({
    login,
    cli,
    tmpDir,
  }) => {
    await login();
    const cwd = tmpDir();
    const r = await cli.run(
      ['teams', 'request', '--cwd', cwd, '--non-interactive'],
      { scope: null }
    );
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = JSON.parse(r.stdout);
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'team_scope_required',
    });
    expect(payload.message).toMatch(/team scope/i);
    expect(payload.next[0].command).toMatch(/teams switch <slug>/);
    expect(payload.next[0].command).toContain(`--cwd ${cwd}`);
    expect(payload.next[0].command).toContain('--non-interactive');
  });

  test('prints the API error as JSON under --non-interactive', async ({
    login,
    cli,
    tmpDir,
  }) => {
    await login();
    const cwd = tmpDir();
    // The owner is a confirmed member, so there is no request to show. The
    // global `--cwd` comes before `teams`, and the retry command keeps it.
    const r = await cli.run([
      '--cwd',
      cwd,
      'teams',
      'request',
      '--non-interactive',
    ]);
    expect(r.exitCode, r.stderr).toBe(1);
    expect(requestLines(requestsTo(r, 'GET', /\/request/))).toEqual([
      expect.stringMatching(/ 400$/),
    ]);
    const payload = JSON.parse(r.stdout);
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'member_already_confirmed',
    });
    expect(payload.message).toEqual(expect.any(String));
    expect(payload.next[0].command).toMatch(/teams request/);
    expect(payload.next[0].command).toContain(`--cwd ${cwd}`);
  });
});
