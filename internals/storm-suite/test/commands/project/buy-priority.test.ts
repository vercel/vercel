import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel project buy priority <name>` and
// `vercel project cancel priority <name>`
// (src/commands/project/priority.ts). Priority is in public beta, so buying it
// needs a person to confirm in a terminal. Canceling it is approved with
// `--confirm-name`. Both name their project.
//
// Buying Priority for real is not tested here: it needs a person at a
// terminal, and a team factory that grants Priority. The unit tests in
// internals/cli-core/test/unit/commands/project/priority.test.ts cover it.

describe('project buy priority', () => {
  test('--help says a person confirms it and names the command that cancels it', async ({
    login,
    cli,
  }) => {
    await login();
    const r = await cli.run(['project', 'buy', 'priority', '--help']);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toContain('vercel project buy priority <name>');
    expect(r.stdout).toContain('Public Beta Agreement');
    expect(r.stdout).toContain('vercel project cancel priority my-project');
    expectApiWrites(r, []);
  });

  test('buys nothing without a terminal', async ({ login, cli }) => {
    const name = uniqueName('priority');
    await login({ project: { name } });

    const r = await cli.run(['project', 'buy', 'priority', name]);
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      'This command must be run interactively because upgrading to Priority incurs charges.'
    );
    expectApiWrites(r, []);
  });

  test('buys nothing when no project is named', async ({ login, cli }) => {
    await login({ project: { name: uniqueName('priority-unnamed') } });

    const r = await cli.run(['project', 'buy', 'priority']);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain(
      'Missing project name. Usage: `vercel project buy priority <name>`.'
    );
    expectApiWrites(r, []);
  });

  test('the deprecated enable buys nothing and names the buy command', async ({
    login,
    cli,
  }) => {
    const name = uniqueName('priority-old');
    await login({ project: { name } });

    const r = await cli.run(['project', 'priority', 'enable', name]);
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      '`vercel project priority enable` is deprecated. Use `vercel project buy priority`.'
    );
    expect(r.stderr).toContain(
      `Nothing was bought. Run \`vercel project buy priority ${name}`
    );
    expectApiWrites(r, []);
  });

  test('cancel stops without --confirm-name and names it', async ({
    login,
    cli,
  }) => {
    const name = uniqueName('priority-off');
    await login({ project: { name } });

    const r = await cli.run(['project', 'cancel', 'priority', name]);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain(
      `Can't cancel Priority for project ${name} without approval.`
    );
    expect(r.stderr).toContain(`--confirm-name ${name}`);
    expectApiWrites(r, []);
  });

  test('cancel --confirm-name sends the change', async ({ login, cli }) => {
    const name = uniqueName('priority-stop');
    const { team, project } = await login({ project: { name } });

    const r = await cli.run([
      'project',
      'cancel',
      'priority',
      name,
      '--confirm-name',
      name,
    ]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/Canceled\s+Priority/);
    expect(r.stderr).toContain(
      `vercel project buy priority ${name} --scope ${team.slug}`
    );
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v1/security/priority',
        query: { projectId: project.id, teamId: team.id },
        body: { enabled: false },
      },
    ]);
  });

  test('the deprecated disable changes nothing without a terminal and names the cancel command', async ({
    login,
    cli,
  }) => {
    const name = uniqueName('priority-old-off');
    await login({ project: { name } });

    const r = await cli.run(['project', 'priority', 'disable', name]);
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      `is deprecated and changed nothing. Run \`vercel project cancel priority ${name}`
    );
    expectApiWrites(r, []);
  });
});
