import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import {
  expect,
  type ProxyRequestRecord,
  type Seeder,
  test,
} from '../../../src/test.ts';

// `vercel api <endpoint> -q KEY=VALUE` (src/commands/api/request-builder.ts):
// each value is one parameter in the query string of the request. The
// endpoint needs no `?` or `&`, which a shell can expand.

/**
 * Two projects whose names start with a fresh prefix, and one that doesn't
 * match it, in the login's team. Returns the prefix.
 */
async function seedMatches(
  seed: Seeder,
  team: { id: string }
): Promise<string> {
  const prefix = uniqueName('q');
  await seed.project({ team, name: `${prefix}-a` });
  await seed.project({ team, name: `${prefix}-b` });
  await seed.project({ team, name: uniqueName('other') });
  return prefix;
}

/** The `/v9/projects` requests of a run, in order. */
function projectRequests(r: {
  requests: readonly ProxyRequestRecord[];
}): ProxyRequestRecord[] {
  return r.requests.filter(req => req.path === '/v9/projects');
}

/** The project names in the response body that `vercel api` printed. */
function names(stdout: string): string[] {
  return (JSON.parse(stdout) as { projects: { name: string }[] }).projects
    .map(project => project.name)
    .sort();
}

describe('api --query', () => {
  test('sends each value as a query string parameter of a GET request', async ({
    login,
    cli,
    seed,
  }) => {
    const { team } = await login();
    const prefix = await seedMatches(seed, team);

    const all = await cli.run([
      'api',
      '/v9/projects',
      '-q',
      `search=${prefix}`,
    ]);
    expect(all.exitCode, all.stderr).toBe(0);
    expect(names(all.stdout)).toEqual([`${prefix}-a`, `${prefix}-b`]);

    const r = await cli.run(
      ['api', '/v9/projects', '-q', `search=${prefix}`, '--query', 'limit=1'],
      { env: TELEMETRY_DEBUG_ENV }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(projectRequests(r).map(req => [req.method, req.query])).toEqual([
      ['GET', { search: prefix, limit: '1', teamId: team.id }],
    ]);
    expect(names(r.stdout)).toHaveLength(1);
    expect(names(r.stdout)[0]).toMatch(new RegExp(`^${prefix}-[ab]$`));
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [
      { key: 'argument:endpoint', value: '/v9/projects' },
      { key: 'option:query', value: 'MANY' },
    ]);
  });

  test('adds the values after the query string of the endpoint', async ({
    login,
    cli,
    seed,
  }) => {
    const { team } = await login();
    const prefix = await seedMatches(seed, team);

    const r = await cli.run([
      'api',
      `/v9/projects?search=${prefix}`,
      '-q',
      'limit=1',
    ]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(projectRequests(r).map(req => req.query)).toEqual([
      { search: prefix, limit: '1', teamId: team.id },
    ]);
    expect(names(r.stdout)).toHaveLength(1);
  });

  test('sends & and = in a value as data, not as a second parameter', async ({
    login,
    cli,
    seed,
  }) => {
    const { team } = await login();
    const prefix = await seedMatches(seed, team);

    // As two parameters, this is a search for the prefix with a limit of 1,
    // and it finds a project. As one value, no project name has this text.
    const value = `${prefix}&limit=1`;
    const r = await cli.run(['api', '/v9/projects', '-q', `search=${value}`]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(projectRequests(r).map(req => req.query)).toEqual([
      { search: value, teamId: team.id },
    ]);
    expect(names(r.stdout)).toEqual([]);
  });

  test('refuses a value that is not KEY=VALUE, and sends no request', async ({
    login,
    cli,
  }) => {
    await login();

    const r = await cli.run(['api', '/v9/projects', '-q', 'limit']);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain(
      "Can't build the request. --query value 1 isn't KEY=VALUE."
    );
    expect(r.stdout).toBe('');
    expect(projectRequests(r)).toEqual([]);
    expectApiWrites(r, []);
  });
});
