import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import {
  type ExpectedApiWrite,
  expectApiWrites,
} from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel project buy speed-insights-plus <name>` and
// `vercel project cancel speed-insights-plus <name>`
// (src/commands/project/speed-insights.ts). Neither asks for a confirmation,
// so a script run buys and cancels without --yes. Both name their project.

describe('project buy speed-insights-plus', () => {
  test('--help names the command that cancels it', async ({ login, cli }) => {
    await login();
    const r = await cli.run([
      'project',
      'buy',
      'speed-insights-plus',
      '--help',
    ]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toContain('vercel project buy speed-insights-plus <name>');
    expect(r.stdout).toContain(
      'vercel project cancel speed-insights-plus my-project'
    );
    expectApiWrites(r, []);
  });

  test('buys it for a named project, then cancel stops it', async ({
    login,
    cli,
  }) => {
    const name = uniqueName('speed');
    const { team, project } = await login({ project: { name } });
    const toggle = (value: boolean): ExpectedApiWrite => ({
      method: 'POST',
      path: '/speed-insights/toggle',
      query: { projectId: project.id, teamId: team.id },
      body: { value },
    });

    const bought = await cli.run(
      ['project', 'buy', 'speed-insights-plus', name],
      { env: TELEMETRY_DEBUG_ENV }
    );
    expect(bought.exitCode, bought.stderr).toBe(0);
    expect(bought.stderr).toMatch(/Bought\s+Speed Insights Plus/);
    expect(bought.stderr).toContain(
      `vercel project cancel speed-insights-plus ${name} --scope ${team.slug}`
    );
    expectApiWrites(bought, [toggle(true)]);
    expectTelemetryEvents(bought, [
      { key: 'subcommand:buy', value: 'buy speed-insights-plus' },
      { key: 'argument:addon', value: 'speed-insights-plus' },
      { key: 'argument:project', value: '[REDACTED]' },
      { key: 'output:addon-result', value: 'bought' },
      { key: 'output:addon-project-id', value: project.id },
    ]);

    // A second purchase finds the project already on Speed Insights Plus.
    const again = await cli.run([
      'project',
      'buy',
      'speed-insights-plus',
      name,
      '--json',
    ]);
    expect(again.exitCode, again.stderr).toBe(0);
    expect(JSON.parse(again.stdout)).toMatchObject({
      project: { id: project.id, name },
      addon: 'speed-insights-plus',
      outcome: 'unchanged',
    });

    const canceled = await cli.run(
      ['project', 'cancel', 'speed-insights-plus', name],
      { env: TELEMETRY_DEBUG_ENV }
    );
    expect(canceled.exitCode, canceled.stderr).toBe(0);
    expect(canceled.stderr).toMatch(/Canceled\s+Speed Insights Plus/);
    expect(canceled.stderr).toContain(
      `vercel project buy speed-insights-plus ${name} --scope ${team.slug}`
    );
    expectApiWrites(canceled, [toggle(false)]);
    expectTelemetryEvents(canceled, [
      { key: 'subcommand:cancel', value: 'cancel speed-insights-plus' },
      { key: 'argument:addon', value: 'speed-insights-plus' },
      { key: 'argument:project', value: '[REDACTED]' },
      { key: 'output:addon-result', value: 'canceled' },
      { key: 'output:addon-project-id', value: project.id },
    ]);

    // A second cancel finds nothing to cancel.
    const canceledAgain = await cli.run([
      'project',
      'cancel',
      'speed-insights-plus',
      name,
      '--json',
    ]);
    expect(canceledAgain.exitCode, canceledAgain.stderr).toBe(0);
    expect(JSON.parse(canceledAgain.stdout)).toMatchObject({
      project: { id: project.id, name },
      addon: 'speed-insights-plus',
      outcome: 'unchanged',
    });
  });

  test('buys nothing when no project is named', async ({ login, cli }) => {
    await login({ project: { name: uniqueName('speed-unnamed') } });

    const r = await cli.run(['project', 'buy', 'speed-insights-plus']);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain(
      'Missing project name. Usage: `vercel project buy speed-insights-plus <name>`.'
    );
    expectApiWrites(r, []);
  });

  test('the deprecated group prints its help when run bare, and buys nothing', async ({
    login,
    cli,
  }) => {
    await login({ project: { name: uniqueName('speed-bare') } });

    const r = await cli.run(['project', 'speed-insights']);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toContain(
      'vercel project buy speed-insights-plus my-project'
    );
    expect(r.stdout).toContain(
      'vercel project cancel speed-insights-plus my-project'
    );
    expectApiWrites(r, []);
  });

  test('the deprecated group with a project name buys nothing and names buy and cancel for it', async ({
    login,
    cli,
  }) => {
    const name = uniqueName('speed-bare-named');
    await login({ project: { name } });

    const r = await cli.run(['project', 'speed-insights', name]);
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      `is deprecated and bought nothing. Buy Speed Insights Plus with \`vercel project buy speed-insights-plus ${name}`
    );
    expect(r.stderr).toContain(
      `cancel it with \`vercel project cancel speed-insights-plus ${name}`
    );
    expectApiWrites(r, []);
  });

  test('the deprecated enable buys nothing and names the buy command', async ({
    login,
    cli,
  }) => {
    const name = uniqueName('speed-old');
    await login({ project: { name } });

    const r = await cli.run(['project', 'speed-insights', 'enable', name]);
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      '`vercel project speed-insights enable` is deprecated. Use `vercel project buy speed-insights-plus`.'
    );
    expect(r.stderr).toContain(
      `Nothing was bought. Run \`vercel project buy speed-insights-plus ${name}`
    );
    expectApiWrites(r, []);
  });

  test('the deprecated disable changes nothing without a terminal and names the cancel command', async ({
    login,
    cli,
  }) => {
    const name = uniqueName('speed-old-off');
    await login({ project: { name } });

    const r = await cli.run(['project', 'speed-insights', 'disable', name]);
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      `is deprecated and changed nothing. Run \`vercel project cancel speed-insights-plus ${name}`
    );
    expectApiWrites(r, []);
  });
});
