import { describe } from 'vitest';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel teams` itself (src/commands/teams/index.ts): the help of the group
// and of each subcommand, a bare run and an unknown subcommand. The entry
// point answers `--help` (src/index.ts), on stdout. Ports
// test/unit/commands/teams/index.test.ts and the `--help` tests of add,
// invite, ls, request and members.

describe('teams', () => {
  test('--help prints the help and records the flag', async ({
    login,
    cli,
  }) => {
    await login();
    const r = await cli.run(['teams', '--help'], { env: TELEMETRY_DEBUG_ENV });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toContain('vercel teams <command>');
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [{ key: 'flag:help', value: 'teams' }]);
  });

  test('records --help under the subcommand name typed', async ({
    login,
    cli,
  }) => {
    await login();
    for (const [sub, usage] of [
      ['add', 'vercel teams create'],
      ['invite', 'vercel teams invite'],
      ['ls', 'vercel teams list'],
      ['request', 'vercel teams request'],
    ] as const) {
      const r = await cli.run(['teams', sub, '--help'], {
        env: TELEMETRY_DEBUG_ENV,
      });
      expect(r.exitCode, `${sub}: ${r.stderr}`).toBe(0);
      expect(r.stdout, sub).toContain(usage);
      expectApiWrites(r, []);
      expectTelemetryEvents(r, [{ key: 'flag:help', value: `teams:${sub}` }]);
    }
  });

  test('prints the members help for members invite and remove', async ({
    login,
    cli,
  }) => {
    await login();
    for (const [sub, usage] of [
      ['invite', 'vercel teams members invite [email]...'],
      ['remove', 'vercel teams members remove <member>'],
    ] as const) {
      const r = await cli.run(['teams', 'members', sub, '--help']);
      expect(r.exitCode, `${sub}: ${r.stderr}`).toBe(0);
      // Suspected bug, pinned as printed today: the entry point answers
      // `--help` from the first subcommand (src/index.ts), so the nested
      // help that src/commands/teams/index.ts would print, and the unit
      // tests cover, never shows.
      expect(r.stdout, sub).toContain('vercel teams members [options]');
      expect(r.stdout, sub).not.toContain(usage);
      expect(r.stdout, sub).not.toContain('invoice-recipient');
    }

    const members = await cli.run(['teams', 'members', '--help']);
    expect(members.exitCode, members.stderr).toBe(0);
    expect(members.stdout).toContain(
      'List, invite, or remove members from the current team'
    );
    expect(members.stdout).not.toContain('invoice-recipient');
  });

  test('shows the help when run without a subcommand', async ({
    login,
    cli,
  }) => {
    await login();
    const r = await cli.run(['teams']);
    // The unit test expects 2 from the command itself. The entry point
    // shows a group's help before the command runs (src/index.ts).
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toContain('vercel teams <command>');
    expectApiWrites(r, []);
  });

  test('exits 2 with the help for an unknown subcommand', async ({
    login,
    cli,
  }) => {
    await login();
    const r = await cli.run(['teams', 'not-a-command']);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain(
      'Please specify a valid subcommand: add | ls | switch | invite | request | sso | members'
    );
    expectApiWrites(r, []);
  });
});
