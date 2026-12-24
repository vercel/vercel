import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';
import { projectListRequests } from './setup.ts';

// `vercel project` itself (src/commands/project/index.ts): help, the default
// subcommand and an unknown subcommand. Ports
// test/unit/commands/project/index.test.ts. The subcommands have their own
// files.

describe('project', () => {
  test('--help prints the help and records the flag', async ({
    login,
    cli,
  }) => {
    await login();
    const r = await cli.run(['project', '--help'], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    // The entry point prints the help on stdout (src/index.ts).
    expect(r.stdout).toContain('vercel project [command]');
    expect(r.stdout).toContain('Manage your Vercel projects');
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [{ key: 'flag:help', value: 'project' }]);
  });

  test('runs project ls with no subcommand', async ({ login, cli }) => {
    const { team } = await login({ project: { name: uniqueName('bare') } });
    const r = await cli.run(['project']);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`Projects found under ${team.slug}`);
    expect(projectListRequests(r)).toHaveLength(1);
    expectApiWrites(r, []);
  });

  test('exits 2 with the help for an unknown subcommand', async ({
    login,
    cli,
  }) => {
    await login();
    const r = await cli.run(['project', 'not-a-command']);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain('Please specify a valid subcommand');
    expect(r.stderr).toContain('vercel project [command]');
    expect(projectListRequests(r)).toEqual([]);
    expectApiWrites(r, []);
  });
});
