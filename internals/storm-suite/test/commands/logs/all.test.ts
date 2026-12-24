import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { writeLink } from '../../../src/project-link.ts';
import { expectApiWrites, requestLines } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';
import {
  answerEvents,
  EVENTS,
  eventsPage,
  eventsQueries,
  eventsRequests,
  jsonLines,
  refuseEvents,
} from './setup.ts';

// `vercel logs --all` (src/commands/logs): every project in the team, for
// the three data sources. Testserver doesn't serve the events query, so a
// fault rule answers it (see setup.ts); the team and project lookups are
// Testserver's.

const NOW = new Date().toISOString();

function runtimeEvent(projectId: string, message: string) {
  return {
    timestamp: NOW,
    projectId,
    level: 'error',
    source: 'function',
    message,
  };
}

describe('logs --all', () => {
  test.override({ recordHeaders: ['x-vercel-observability-query-reason'] });

  test('queries every project in the --scope team and names each project', async ({
    login,
    cli,
    proxy,
  }) => {
    const name = uniqueName('logs-all');
    const { team, project } = await login({
      project: { name, framework: null },
    });
    answerEvents(
      proxy,
      eventsPage([
        runtimeEvent(project.id, 'boom'),
        runtimeEvent('prj_gone', 'bye'),
        runtimeEvent(project.id, 'again'),
      ])
    );

    const r = await cli.run(['logs', '--all'], { env: TELEMETRY_DEBUG_ENV });
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: EVENTS,
        query: { teamId: team.id },
        body: { event: 'vercel.log', order: 'desc', limit: 100 },
      },
    ]);
    // No `projectIds`: the whole team, tagged with the team-wide query reason.
    expect(eventsQueries(r.requests)[0]?.scope).toEqual({ ownerId: team.id });
    expect(
      eventsRequests(r.requests)[0]?.requestHeaders[
        'x-vercel-observability-query-reason'
      ]
    ).toBe('cli/team-logs-runtime');
    expect(r.stderr).toContain(
      `Runtime logs for ${team.slug} (all projects), `
    );
    const rows = r.stdout.split('\n');
    expect(rows[0]).toMatch(
      /^TIME\s+PROJECT\s+LEVEL\s+SERVICE\/SOURCE\s+MESSAGE$/
    );
    expect(rows[1]).toMatch(
      new RegExp(`\\s${name}\\s+error\\s+function\\s+boom$`)
    );
    // A project that can't be read shows as its ID.
    expect(rows[2]).toMatch(/\sprj_gone\s+error\s+function\s+bye$/);
    expect(rows[3]).toMatch(
      new RegExp(`\\s${name}\\s+error\\s+function\\s+again$`)
    );
    // One lookup for each project, not for each record.
    expect(
      requestLines(r.requests).filter(line => line.includes('/v9/projects/'))
    ).toHaveLength(2);
    expectTelemetryEvents(r, [
      { key: 'subcommand:runtime', value: 'default' },
      { key: 'flag:all', value: 'TRUE' },
    ]);
  });

  test.for([
    ['requests', 'vercel.proxy_response', 'cli/team-logs-requests'],
    [
      'function-invocations',
      'vercel.function_invocation',
      'cli/team-logs-function-invocations',
    ],
  ] as const)('queries %s across the team as JSON Lines, and --next continues team-wide', async ([
    source,
    event,
    reason,
  ], { login, cli, proxy }) => {
    const { team, project } = await login({
      project: { name: uniqueName('logs-all'), framework: null },
    });
    const record = { timestamp: NOW, projectId: project.id, httpStatus: 500 };
    answerEvents(proxy, eventsPage([record], 'cursor_1'));

    const first = await cli.run([
      'logs',
      source,
      '--all',
      '--limit',
      '1',
      '--json',
    ]);
    expect(first.exitCode, first.stderr).toBe(0);
    expect(eventsQueries(first.requests)).toMatchObject([
      { event, scope: { ownerId: team.id }, limit: 1 },
    ]);
    expect(eventsQueries(first.requests)[0]?.scope).not.toHaveProperty(
      'projectIds'
    );
    expect(
      eventsRequests(first.requests)[0]?.requestHeaders[
        'x-vercel-observability-query-reason'
      ]
    ).toBe(reason);
    const lines = jsonLines(first.stdout);
    expect(lines[0]?.data).toEqual(record);
    // JSON output looks no project up.
    expect(
      requestLines(first.requests).filter(line => line.includes('/projects'))
    ).toEqual([]);
    const next = lines.at(-1)?.pagination.next;
    expect(next).toEqual(expect.any(String));

    answerEvents(proxy, eventsPage([]));
    // The cursor carries the team: no --all and no --scope.
    const second = await cli.run(['logs', '--next', next, '--json'], {
      scope: null,
    });
    expect(second.exitCode, second.stderr).toBe(0);
    expect(eventsQueries(second.requests)).toMatchObject([
      { event, scope: { ownerId: team.id }, cursor: 'cursor_1' },
    ]);
    expect(eventsQueries(second.requests)[0]?.scope).toEqual({
      ownerId: team.id,
    });
    expect(
      eventsRequests(second.requests)[0]?.requestHeaders[
        'x-vercel-observability-query-reason'
      ]
    ).toBe(reason);
  });

  test("uses the linked project's team without --scope", async ({
    login,
    cli,
    proxy,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('logs-all'), framework: null },
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });
    answerEvents(proxy, eventsPage([]));

    const r = await cli.run(['logs', '--all', '--json'], { cwd, scope: null });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(eventsQueries(r.requests)[0]?.scope).toEqual({ ownerId: team.id });
  });

  test('uses the default team when unlinked without --scope', async ({
    login,
    cli,
    proxy,
  }) => {
    const { team } = await login();
    answerEvents(proxy, eventsPage([]));

    const r = await cli.run(['logs', '--all', '--json'], { scope: null });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(eventsQueries(r.requests)[0]?.scope).toEqual({ ownerId: team.id });
  });

  test('rejects a personal account link without --scope', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { user, project } = await login({
      project: { name: uniqueName('logs-all'), framework: null },
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: user.id });

    const r = await cli.run(['logs', '--all'], { cwd, scope: null });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      'Team-wide logs require a team. Select a team with --scope <team>.'
    );
    expectApiWrites(r, []);
  });

  test('exits 2 for --all with --project, before the query', async ({
    login,
    cli,
  }) => {
    const { project } = await login({
      project: { name: uniqueName('logs-all'), framework: null },
    });
    const r = await cli.run(['logs', '--all', '--project', project.id]);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain("--all can't be combined with --project.");
    expectApiWrites(r, []);
  });

  test('explains a team-wide query the API refuses', async ({
    login,
    cli,
    proxy,
  }) => {
    await login();
    refuseEvents(proxy);

    const r = await cli.run(['logs', '--all']);
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain(
      "Team-wide runtime logs aren't available for this team, or you don't have access to them."
    );
    expect(r.stderr).toContain(
      'Query one project with --scope <team> --project <name>.'
    );
  });
});
