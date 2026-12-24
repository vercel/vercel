import { describe } from 'vitest';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';
import { lastResponse, requestsTo, seedTeamWithBilling } from './setup.ts';

// `vercel teams ls` (src/commands/teams/list.ts): the table, JSON, the
// `--next` cursor and a credential that sees no teams. Seeded users are
// northstar users, so the list never shows a personal account. Ports
// test/unit/commands/teams/ls.test.ts. Not ported: the non-northstar
// personal account row and the legacy agent variant, since the factories seed
// only northstar users.

interface ListedTeam {
  id: string;
  slug: string;
  name: string;
  plan: string | null;
  current: boolean;
}

interface TeamsPage {
  teams: { id: string }[];
  pagination: { count: number; next: number | null };
}

const TEAMS_LIST = /^\/v2\/teams$/;

describe('teams ls', () => {
  test('lists the teams with their plans, the current one first', async ({
    login,
    cli,
  }) => {
    const {
      user,
      team,
      teams: [other],
    } = await login({ teams: [{ prefix: 'other' }] });

    const r = await cli.run(['teams', 'ls'], { env: TELEMETRY_DEBUG_ENV });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/id\s+Team name\s+Plan/);
    // The fixture's `--scope` makes the main team current.
    expect(r.stderr).toMatch(
      new RegExp(`✔\\s+${team.slug}\\s+${team.name}\\s+pro *\\n`)
    );
    expect(r.stderr).toMatch(
      new RegExp(`\\n\\s+${other.slug}\\s+${other.name}\\s+pro`)
    );
    expect(r.stderr.indexOf(team.slug)).toBeLessThan(
      r.stderr.indexOf(other.slug)
    );
    expect(r.stderr).not.toContain(user.username);
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [{ key: 'subcommand:list', value: 'ls' }]);
  });

  test('records --next, --limit and the deprecated options', async ({
    login,
    cli,
  }) => {
    await login();
    // A cursor later than every team, so the page holds them all.
    const cursor = String(Date.now() + 3_600_000);
    const cases = [
      {
        args: ['--next', cursor, '--limit', '5'],
        events: [
          { key: 'option:next', value: '[REDACTED]' },
          { key: 'option:limit', value: '[REDACTED]' },
        ],
      },
      {
        args: ['--until', '1584722256178'],
        events: [{ key: 'option:until', value: '[REDACTED]' }],
      },
      {
        args: ['--count', '3'],
        events: [{ key: 'option:count', value: '[REDACTED]' }],
      },
      {
        args: ['--since', '31584722256178'],
        events: [{ key: 'option:since', value: '[REDACTED]' }],
      },
    ];
    for (const { args, events } of cases) {
      const r = await cli.run(['teams', 'list', ...args], {
        env: TELEMETRY_DEBUG_ENV,
      });
      expect(r.exitCode, `${args.join(' ')}: ${r.stderr}`).toBe(0);
      expectTelemetryEvents(r, [
        { key: 'subcommand:list', value: 'list' },
        ...events,
      ]);
    }
  });

  test('prints the teams as JSON, with each plan', async ({
    login,
    factories,
    cli,
  }) => {
    const { user, team } = await login();
    const noPlan = await seedTeamWithBilling(factories, {
      owner: user,
      billing: { plan: null, period: null },
    });

    const r = await cli.run(['teams', 'ls', '--format', 'json'], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const { teams, pagination } = JSON.parse(r.stdout) as {
      teams: ListedTeam[];
      pagination: unknown;
    };
    expect(pagination).toBeDefined();
    expect(teams).toEqual(
      expect.arrayContaining([
        {
          id: team.id,
          slug: team.slug,
          name: team.name,
          plan: 'pro',
          current: true,
        },
        {
          id: noPlan.id,
          slug: noPlan.slug,
          name: noPlan.name,
          plan: null,
          current: false,
        },
      ])
    );
    expect(teams).toHaveLength(2);
    expectTelemetryEvents(r, [
      { key: 'subcommand:list', value: 'ls' },
      { key: 'option:format', value: 'json' },
    ]);
  });

  test('marks no team current for an agent that chose none', async ({
    login,
    cli,
  }) => {
    await login({ teams: [{ prefix: 'other' }] });
    // An agent without a terminal ignores the saved team, and with two teams
    // and no `--scope` it can't choose one.
    const r = await cli.run(['teams', 'ls', '--format', 'json'], {
      scope: null,
      env: { CLAUDECODE: '1' },
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const { teams } = JSON.parse(r.stdout) as { teams: ListedTeam[] };
    expect(teams).toHaveLength(2);
    for (const team of teams) {
      expect(team.current).toBe(false);
    }
  });

  test('fails clearly for a credential that sees no teams', async ({
    login,
    seed,
    cli,
  }) => {
    await login();
    const teamless = await seed.teamlessUser();
    const token = await seed.token({ user: teamless });

    const r = await cli.run(['teams', 'ls'], { as: token, scope: null });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toMatch(/no teams are visible to the current credential/i);
    expect(r.stderr).toMatch(/whoami/);
    expect(r.stderr).not.toMatch(/TypeError/);
    expect(lastResponse<TeamsPage>(r, 'GET', TEAMS_LIST).teams).toEqual([]);
  });

  test('fails clearly when the API omits teams', async ({
    login,
    cli,
    proxy,
  }) => {
    await login();
    proxy.fault({
      method: 'GET',
      path: '/v2/teams',
      action: 'replace',
      response: { status: 200, body: {} },
    });

    const r = await cli.run(['teams', 'ls'], { scope: null });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toMatch(/no teams are visible to the current credential/i);
    expect(r.stderr).not.toMatch(/TypeError/);
  });

  test('sends --next as the API cursor and prints the next page', async ({
    login,
    cli,
  }) => {
    await login({ teams: [{ prefix: 'one' }, { prefix: 'two' }] });
    const first = await cli.run(['teams', 'ls', '--limit', '1']);
    expect(first.exitCode, first.stderr).toBe(0);
    const cursor = lastResponse<TeamsPage>(first, 'GET', TEAMS_LIST).pagination
      .next;
    expect(cursor).toEqual(expect.any(Number));
    expect(first.stderr).toContain(
      `  Next page:\n    vercel teams ls --limit 1 --next ${cursor}\n`
    );

    for (const args of [
      ['--next', String(cursor)],
      [`--next=${cursor}`],
      ['-N', String(cursor)],
    ]) {
      const r = await cli.run(['teams', 'ls', '--limit', '1', ...args]);
      expect(r.exitCode, `${args.join(' ')}: ${r.stderr}`).toBe(0);
      const [req] = requestsTo(r, 'GET', TEAMS_LIST);
      expect(req?.query.next, args.join(' ')).toBe(String(cursor));
      const page = lastResponse<TeamsPage>(r, 'GET', TEAMS_LIST);
      expect(page.teams).toHaveLength(1);
      expect(page.pagination.next).toEqual(expect.any(Number));
      expect(r.stderr).toContain(
        `  Next page:\n    vercel teams ls --limit 1 --next ${page.pagination.next}\n`
      );
    }
  });

  test('refuses a --next that is not a cursor', async ({ login, cli }) => {
    await login();
    const r = await cli.run(['teams', 'ls', '--next', 'oops']);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain(
      '--next must be the cursor printed with the previous page.'
    );
    expect(requestsTo(r, 'GET', TEAMS_LIST)).toEqual([]);
  });
});
