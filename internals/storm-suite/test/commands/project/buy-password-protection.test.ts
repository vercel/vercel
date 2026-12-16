import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';
import type { ApiProject } from './setup.ts';

// `vercel project buy password-protection <name>` and
// `vercel project cancel password-protection <name>`
// (src/commands/project/protection.ts). Neither asks for a confirmation, so a
// script run buys and cancels without --yes. Both name their project.
//
// The purchase itself is not tested here. Password Protection is billed for
// each project through the team's subscription, and the team that `login()`
// seeds has none, so the API refuses it. It needs a team factory that seeds a
// billing subscription. The unit tests in
// internals/cli-core/test/unit/commands/project/buy.test.ts cover it.

type ProtectedProject = ApiProject & {
  passwordProtection?: { deploymentType?: string } | null;
};

describe('project buy password-protection', () => {
  test('--help names the command that cancels it', async ({ login, cli }) => {
    await login();
    const r = await cli.run([
      'project',
      'buy',
      'password-protection',
      '--help',
    ]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toContain('vercel project buy password-protection <name>');
    expect(r.stdout).toContain(
      'vercel project cancel password-protection my-app'
    );
    expectApiWrites(r, []);
  });

  test('sends the purchase with no confirmation and reports the refusal of a team with no subscription', async ({
    login,
    cli,
    api,
  }) => {
    const name = uniqueName('password');
    const { team, project } = await login({ project: { name } });

    const r = await cli.run(
      [
        'project',
        'buy',
        'password-protection',
        name,
        '--protection-password',
        's3cret-pass',
      ],
      { env: TELEMETRY_DEBUG_ENV }
    );
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain('Your plan does not support this product.');
    expect(r.stderr).not.toContain('Bought');
    expect(r.stderr).not.toContain('s3cret-pass');
    expectApiWrites(r, [
      {
        method: 'PATCH',
        path: '/v9/projects/:id',
        params: { id: project.id },
        query: { teamId: team.id },
        body: {
          passwordProtection: {
            deploymentType: 'prod_deployment_urls_and_all_previews',
            password: 's3cret-pass',
          },
        },
      },
    ]);
    // The API refuses with a 400, which records `failed`. The password is
    // never recorded.
    expectTelemetryEvents(r, [
      { key: 'subcommand:buy', value: 'buy password-protection' },
      { key: 'argument:addon', value: 'password-protection' },
      { key: 'argument:project', value: '[REDACTED]' },
      { key: 'output:addon-result', value: 'failed' },
      { key: 'output:addon-project-id', value: project.id },
    ]);
    const stored = await api<ProtectedProject>(`/v9/projects/${project.id}`);
    expect(stored.passwordProtection ?? null).toBeNull();
  });

  test('buys nothing when no project is named', async ({ login, cli }) => {
    await login({ project: { name: uniqueName('password-unnamed') } });

    const r = await cli.run(['project', 'buy', 'password-protection']);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain(
      'Missing project name. Usage: `vercel project buy password-protection <name>`.'
    );
    expectApiWrites(r, []);
  });

  test('cancel sends nothing for a project that does not have it', async ({
    login,
    cli,
  }) => {
    const name = uniqueName('password-none');
    const { project } = await login({ project: { name } });

    const r = await cli.run([
      'project',
      'cancel',
      'password-protection',
      name,
      '--json',
    ]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({
      project: { id: project.id, name },
      addon: 'password-protection',
      outcome: 'unchanged',
    });
    expectApiWrites(r, []);
  });

  test('the deprecated protection disable --password still runs, with a warning', async ({
    login,
    cli,
    api,
  }) => {
    const name = uniqueName('password-off');
    const { team, project } = await login({ project: { name } });

    const r = await cli.run([
      'project',
      'protection',
      'disable',
      name,
      '--password',
    ]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      '`vercel project protection disable --password` is deprecated. Use `vercel project cancel password-protection`.'
    );
    expectApiWrites(r, [
      {
        method: 'PATCH',
        path: '/v9/projects/:id',
        params: { id: project.id },
        query: { teamId: team.id },
        body: { passwordProtection: null },
      },
    ]);
    const stored = await api<ProtectedProject>(`/v9/projects/${project.id}`);
    expect(stored.passwordProtection ?? null).toBeNull();
  });

  test('the deprecated enable --password buys nothing and names the buy command', async ({
    login,
    cli,
  }) => {
    const name = uniqueName('password-old');
    await login({ project: { name } });

    const r = await cli.run([
      'project',
      'protection',
      'enable',
      name,
      '--password',
    ]);
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      '`vercel project protection enable --password` is deprecated. Use `vercel project buy password-protection`.'
    );
    expect(r.stderr).toContain(
      `Nothing was changed. Run \`vercel project buy password-protection ${name}`
    );
    expectApiWrites(r, []);
  });
});
