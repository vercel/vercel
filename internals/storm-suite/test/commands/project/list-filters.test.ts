import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
  withoutTelemetry,
} from '../../../src/telemetry.ts';
import { expect, type Seeder, test } from '../../../src/test.ts';
import { projectListPages, projectListRequests } from './setup.ts';

// `vercel project ls` with the options that narrow the list
// (src/commands/project/list.ts): `--query`, and the deprecated `--filter`
// and `-f` it replaced (src/util/renamed-option.ts), `--update-required` and
// `--paused`. Ports those tests of test/unit/commands/project/list.test.ts.
// Not ported: every `--paused` test with a paused project. The API pauses
// only a project with an active production deployment, which the factories
// can't seed.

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

/** The project names a JSON run printed. */
function names(stdout: string): string[] {
  return (JSON.parse(stdout) as { projects: { name: string }[] }).projects
    .map(p => p.name)
    .sort();
}

describe('project ls filters', () => {
  test('searches project names and keeps --query in the next page command', async ({
    login,
    cli,
    seed,
  }) => {
    const { team } = await login();
    const prefix = await seedMatches(seed, team);

    const r = await cli.run(
      ['project', 'ls', '--query', prefix, '--limit', '1'],
      { env: TELEMETRY_DEBUG_ENV }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(projectListRequests(r).map(req => req.query)).toEqual([
      expect.objectContaining({ search: prefix, limit: '1' }),
    ]);
    const [page] = projectListPages(r);
    const stderr = withoutTelemetry(r.stderr);
    expect(stderr).toMatch(
      new RegExp(
        `vercel project ls --query ${prefix} --limit 1 .*--next=${page?.pagination.next}\\n`
      )
    );
    expect(stderr).not.toContain('deprecated');
    expectTelemetryEvents(r, [
      { key: 'subcommand:list', value: 'ls' },
      { key: 'option:limit', value: '[REDACTED]' },
      { key: 'option:query', value: '[REDACTED]' },
    ]);
  });

  test.for([
    ['--filter'],
    ['-f'],
  ])('still accepts %s, with one warning that names --query', async ([typed], {
    login,
    cli,
    seed,
  }) => {
    const { team } = await login();
    const prefix = await seedMatches(seed, team);

    const r = await cli.run(
      ['project', 'ls', typed ?? '', prefix, '--limit', '1'],
      { env: TELEMETRY_DEBUG_ENV }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(projectListRequests(r).map(req => req.query)).toEqual([
      expect.objectContaining({ search: prefix, limit: '1' }),
    ]);
    const stderr = withoutTelemetry(r.stderr);
    expect(stderr.match(/deprecated/g)).toHaveLength(1);
    expect(stderr).toContain(`! ${typed} is deprecated. Use --query.\n`);
    // The next page command teaches --query.
    const [page] = projectListPages(r);
    expect(stderr).toMatch(
      new RegExp(
        `vercel project ls --query ${prefix} --limit 1 .*--next=${page?.pagination.next}\\n`
      )
    );
    expectTelemetryEvents(r, [
      { key: 'subcommand:list', value: 'ls' },
      { key: 'option:limit', value: '[REDACTED]' },
      { key: 'option:filter', value: '[REDACTED]' },
    ]);
  });

  test('takes the last value when -f and --filter are mixed', async ({
    login,
    cli,
  }) => {
    await login();
    const r = await cli.run(['project', 'ls', '-f', 'one', '--filter', 'two']);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(projectListRequests(r).map(req => req.query)).toEqual([
      expect.objectContaining({ search: 'two' }),
    ]);
    expect(r.stderr.match(/deprecated/g)).toHaveLength(1);
  });

  test('puts the --filter warning in the JSON warnings, not on stderr', async ({
    login,
    cli,
    seed,
  }) => {
    const { team } = await login();
    const prefix = await seedMatches(seed, team);

    const now = await cli.run(['project', 'ls', '--query', prefix, '--json']);
    const before = await cli.run([
      'project',
      'ls',
      '--filter',
      prefix,
      '--json',
    ]);
    expect(now.exitCode, now.stderr).toBe(0);
    expect(before.exitCode, before.stderr).toBe(0);
    expect(names(before.stdout)).toEqual([`${prefix}-a`, `${prefix}-b`]);
    expect(names(now.stdout)).toEqual(names(before.stdout));
    expect(JSON.parse(now.stdout)).not.toHaveProperty('warnings');
    expect(JSON.parse(before.stdout)).toMatchObject({
      warnings: [
        {
          reason: 'deprecated',
          message: '--filter is deprecated. Use --query.',
        },
      ],
    });
    expect(before.stderr).not.toContain('deprecated');
  });

  test.for([
    [['--query', 'a', '--filter', 'b'], "Can't use --query with --filter."],
    [['--query', 'a', '-f', 'b'], "Can't use --query with -f."],
  ] as const)('exits 2 for %j before any request', async ([args, message], {
    login,
    cli,
  }) => {
    await login();
    const r = await cli.run(['project', 'ls', ...args]);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain(message);
    expect(projectListRequests(r)).toEqual([]);
    expectApiWrites(r, []);
  });

  test('records --update-required and sends it to the API', async ({
    login,
    cli,
  }) => {
    await login();
    const r = await cli.run(['project', 'ls', '--update-required'], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(withoutTelemetry(r.stderr)).toContain(
      'that are using a deprecated Node.js version'
    );
    expect(projectListRequests(r).map(req => req.query)).toEqual([
      expect.objectContaining({ deprecated: 'true' }),
    ]);
    expectTelemetryEvents(r, [
      { key: 'subcommand:list', value: 'ls' },
      { key: 'flag:update-required', value: 'TRUE' },
    ]);
  });

  test('records --paused, and says when no projects are paused', async ({
    login,
    cli,
  }) => {
    const { team } = await login({ project: { name: uniqueName('running') } });
    const r = await cli.run(['project', 'ls', '--paused'], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const stderr = withoutTelemetry(r.stderr);
    expect(stderr).toContain(
      `No projects found under ${team.slug} that are paused`
    );
    expect(stderr).not.toContain('Resume them all');
    // A stdout that is not a terminal gets the header row of the empty table.
    expect(r.stdout).toBe(
      'Project Name\tLatest Production URL\tUpdated\tNode Version\tStatus\n'
    );
    expect(projectListRequests(r).map(req => req.query)).toEqual([
      expect.objectContaining({ limit: '100' }),
    ]);
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [
      { key: 'subcommand:list', value: 'ls' },
      { key: 'flag:paused', value: 'TRUE' },
    ]);
  });
});
