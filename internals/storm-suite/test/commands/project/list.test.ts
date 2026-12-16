import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
  withoutTelemetry,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';
import { projectListPages, projectListRequests } from './setup.ts';

// `vercel project ls` (src/commands/project/list.ts): the table, JSON output,
// telemetry and the `--next` cursor. `--query`, `--paused` and
// `--update-required` are in list-filters.test.ts. Ports
// test/unit/commands/project/list.test.ts.
// Not ported: the "https://foobar.com" production URL in "should list
// projects". The factories can't seed a production alias, so the table test
// checks the `--` a project without one shows.

/** A cursor after any project the test seeds, so the page holds them all. */
const LATER = '4102444800000';

describe('project ls', () => {
  test('--help records the flag', async ({ login, cli }) => {
    await login();
    const r = await cli.run(['project', 'list', '--help'], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toContain('vercel project list [options]');
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [{ key: 'flag:help', value: 'project:list' }]);
  });

  test('exits 2 for an argument', async ({ login, cli }) => {
    await login();
    const r = await cli.run(['project', 'list', 'balderdash']);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain('Invalid number of arguments');
    expect(projectListRequests(r)).toEqual([]);
  });

  test('lists the projects in a table', async ({ login, cli }) => {
    const name = uniqueName('listed');
    const { team } = await login({ project: { name } });

    const r = await cli.run(['project', 'ls']);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`Fetching projects in ${team.slug}\n`);
    // Suspected bug, pinned: without qualifiers the heading prints a
    // backspace (`'\b'` in outputTable) to eat a space, which reaches piped
    // stderr as a raw \x08.
    expect(r.stderr).toMatch(
      new RegExp(`Projects found under ${team.slug} \x08 \\[\\d+m?s\\]`)
    );
    // The table is the answer, so it is on stdout and not on stderr. This
    // stdout is not a terminal, so the rows are tab-separated.
    expect(r.stderr).not.toContain('Project Name');
    expect(r.stdout).not.toContain('Projects found under');
    const [header, row, ...rest] = r.stdout.split('\n');
    expect(header).toBe(
      'Project Name\tLatest Production URL\tUpdated\tNode Version\tStatus'
    );
    // Name, URL, and the update time as an ISO timestamp. A cell with no
    // value is `-`: the project has no production URL and is not paused.
    const cells = (row ?? '').split('\t');
    expect(cells).toHaveLength(5);
    expect(cells.every(cell => cell !== '')).toBe(true);
    expect(cells.slice(0, 2)).toEqual([name, '-']);
    expect(cells[2]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(cells[4]).toBe('-');
    expect(rest).toEqual(['']);
    // The list doesn't ask for the latest deployments.
    expect(projectListRequests(r).map(req => req.query)).toEqual([
      expect.objectContaining({ limit: '20', latestDeployments: '0' }),
    ]);
    expectApiWrites(r, []);
  });

  test('prints the projects as JSON with --json', async ({ login, cli }) => {
    const name = uniqueName('listed-json');
    const { team, project } = await login({ project: { name } });

    const r = await cli.run(['project', 'ls', '--json'], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const body = JSON.parse(r.stdout) as Record<string, unknown>;
    expect(body).toEqual({
      projects: [
        {
          name,
          id: project.id,
          latestProductionUrl: '--',
          updatedAt: expect.any(Number),
          nodeVersion: null,
          deprecated: false,
          paused: false,
        },
      ],
      pagination: expect.any(Object),
      contextName: team.slug,
      elapsed: expect.any(String),
    });
    expectTelemetryEvents(r, [
      { key: 'subcommand:list', value: 'ls' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  test('prints the same JSON with --format json', async ({ login, cli }) => {
    const name = uniqueName('listed-format');
    await login({ project: { name } });

    const r = await cli.run(['project', 'ls', '--format', 'json'], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const body = JSON.parse(r.stdout) as {
      projects: { name: string }[];
      pagination: unknown;
    };
    expect(body.projects.map(p => p.name)).toEqual([name]);
    expect(body.pagination).toEqual(expect.any(Object));
    expectTelemetryEvents(r, [
      { key: 'subcommand:list', value: 'ls' },
      { key: 'option:format', value: 'json' },
    ]);
  });

  test.for([
    ['--next', LATER],
    [`--next=${LATER}`],
    ['-N', LATER],
  ])('sends %j to the API as the until cursor, and prints the next page', async (args, {
    login,
    cli,
    seed,
  }) => {
    const { team } = await login({ project: { name: uniqueName('page') } });
    await seed.project({ team, name: uniqueName('page') });

    const r = await cli.run(['project', 'ls', ...args, '--limit', '1'], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(projectListRequests(r).map(req => req.query)).toEqual([
      expect.objectContaining({ until: LATER, limit: '1' }),
    ]);
    const [page] = projectListPages(r);
    expect(page?.pagination.next).toEqual(expect.any(Number));
    // The command repeats the run's arguments, which include the driver's
    // global options, and replaces the cursor.
    expect(withoutTelemetry(r.stderr)).toMatch(
      new RegExp(
        `  Next page:\\n    vercel project ls --limit 1 .*--next=${page?.pagination.next}\\n`
      )
    );
    if (args[0] === '-N') {
      expect(r.stderr).toContain('! -N is deprecated. Use --next.');
    } else {
      expect(r.stderr).not.toContain('deprecated');
    }
    expectTelemetryEvents(r, [
      { key: 'subcommand:list', value: 'ls' },
      { key: 'option:next', value: '[REDACTED]' },
      { key: 'option:limit', value: '[REDACTED]' },
    ]);
  });

  test('puts no -N warning on stderr with --json', async ({
    login,
    cli,
    seed,
  }) => {
    const { team } = await login({ project: { name: uniqueName('page') } });
    await seed.project({ team, name: uniqueName('page') });

    const r = await cli.run([
      'project',
      'ls',
      '-N',
      LATER,
      '--limit',
      '1',
      '--json',
    ]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).not.toContain('deprecated');
    const [page] = projectListPages(r);
    expect(
      (JSON.parse(r.stdout) as { pagination: { next: number } }).pagination.next
    ).toBe(page?.pagination.next);
  });

  test('exits 2 for a --next that is not a cursor, before any request', async ({
    login,
    cli,
  }) => {
    await login();
    const r = await cli.run(['project', 'ls', '--next', 'oops']);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain(
      '--next must be the cursor printed with the previous page.'
    );
    expect(projectListRequests(r)).toEqual([]);
  });
});
