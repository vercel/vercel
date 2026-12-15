import { describe } from 'vitest';
import { readGlobalConfig } from '#storm/testserver/vercel-cli';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { SAVED_TEAM, saveCurrentTeam } from '../../../src/saved-team.ts';
import { expect, test } from '../../../src/test.ts';
import { requestsTo } from './setup.ts';

// `vercel teams switch` (src/commands/teams/switch.ts) under
// `--non-interactive` and for an agent: it needs a slug, recovers from a
// stale saved team, and an agent can't change the saved team. Ports the
// non-interactive and agent tests of test/unit/commands/teams/switch.test.ts.

const STALE = { id: 'team_stale_not_a_member' };

interface Payload {
  status: string;
  reason: string;
  message: string;
  next: { command: string }[];
}

describe('teams switch --non-interactive', () => {
  test('asks for a slug before it reads a stale saved team', async ({
    login,
    cli,
  }) => {
    await login();
    await saveCurrentTeam(cli, STALE);

    const r = await cli.run(['teams', 'switch', '--non-interactive'], {
      ...SAVED_TEAM,
    });
    expect(r.exitCode, r.stderr).toBe(2);
    const payload = JSON.parse(r.stdout) as Payload;
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'missing_arguments',
    });
    expect(payload.message).toContain('slug');
    expect(payload.next.some(n => n.command.includes('teams switch'))).toBe(
      true
    );
    expect(requestsTo(r, 'GET', /^\/v\d+\/teams$/)).toEqual([]);
    expect((await readGlobalConfig(cli.globalConfigDir))?.currentTeam).toBe(
      STALE.id
    );
  });

  test('switches away from a stale saved team', async ({ login, cli }) => {
    const { team } = await login();
    await saveCurrentTeam(cli, STALE);

    const r = await cli.run(
      ['teams', 'switch', team.slug, '--non-interactive'],
      { ...SAVED_TEAM }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      'You are no longer a member of the previously selected team'
    );
    expect(r.stderr).toContain(
      `The team ${team.name} (${team.slug}) is now active!`
    );
    expectApiWrites(r, []);
    expect((await readGlobalConfig(cli.globalConfigDir))?.currentTeam).toBe(
      team.id
    );
  });

  test('keeps the global flags in next when the slug is missing', async ({
    login,
    cli,
    tmpDir,
  }) => {
    await login();
    const cwd = tmpDir();
    const r = await cli.run([
      'teams',
      'switch',
      '--non-interactive',
      '--cwd',
      cwd,
    ]);
    expect(r.exitCode, r.stderr).toBe(2);
    const payload = JSON.parse(r.stdout) as Payload;
    expect(payload.reason).toBe('missing_arguments');
    const switchNext = payload.next.find(n =>
      n.command.includes('teams switch')
    );
    expect(switchNext?.command).toContain(`--cwd ${cwd}`);
    const listNext = payload.next.find(n => n.command.includes('teams list'));
    expect(listNext?.command).toContain(`--cwd ${cwd}`);
    // The run passed `--api` and `--token`. Both suggestions keep `--api`, so
    // they keep `--token` too, with the placeholder in place of the token.
    expect(switchNext?.command).toContain(' --token VERCEL_TOKEN');
    expect(listNext?.command).toContain(' --token VERCEL_TOKEN');
    // No suggestion repeats the token: any `--token` holds the placeholder.
    for (const { command } of payload.next) {
      for (const [, value] of command.matchAll(/--token[= ](\S+)/g)) {
        expect(value).toBe('VERCEL_TOKEN');
      }
    }
  });

  test('refuses a slug the user can’t access', async ({ login, cli }) => {
    await login();
    const slug = uniqueName('nonexistent');
    const r = await cli.run(['teams', 'switch', slug, '--non-interactive']);
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = JSON.parse(r.stdout) as Payload;
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'scope_not_accessible',
    });
    expect(payload.message).toContain(slug);
    expectApiWrites(r, []);
  });

  test('refuses the user’s personal account', async ({ login, cli }) => {
    const { user } = await login();
    const r = await cli.run([
      'teams',
      'switch',
      user.username,
      '--non-interactive',
    ]);
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = JSON.parse(r.stdout) as Payload;
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'personal_scope_not_allowed',
    });
    expectApiWrites(r, []);
  });

  test('refuses to change the saved team for an agent', async ({
    login,
    cli,
    proxy,
  }) => {
    const {
      teams: [open],
    } = await login({ teams: [{ prefix: 'open' }] });

    const r = await cli.run(['teams', 'switch', open.slug], {
      scope: null,
      env: { CLAUDECODE: '1' },
    });
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = JSON.parse(r.stdout) as Payload;
    expect(payload.reason).toBe('agent_cannot_switch');
    // The run passed `--api` and `--token`, so the suggestion keeps `--api`
    // and names the token with the placeholder.
    expect(payload.next[0]?.command).toBe(
      `vercel teams ls --api ${proxy.url} --token VERCEL_TOKEN --global-config ${cli.globalConfigDir}`
    );
    expectApiWrites(r, []);
    expect(
      (await readGlobalConfig(cli.globalConfigDir))?.currentTeam
    ).toBeUndefined();
  });
});
