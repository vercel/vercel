import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';
import { memberUids } from './setup.ts';

// `vercel teams invite [email]...` (src/commands/teams/invite.ts), and the
// same through `vercel teams members invite`. With emails it invites each
// one and never prompts. Ports test/unit/commands/teams/invite.test.ts and
// the invite test of members.test.ts.

describe('teams invite', () => {
  test('invites one user by email', async ({ login, seed, cli, api }) => {
    const { team } = await login();
    const invitee = await seed.user();

    const r = await cli.run(['teams', 'invite', invitee.email], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`Inviting team members to ${team.name}`);
    expect(r.stderr).toContain(invitee.email);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/teams/:teamId/members',
        params: { teamId: team.id },
        body: { email: invitee.email },
      },
    ]);
    expectTelemetryEvents(r, [
      { key: 'subcommand:invite', value: 'invite' },
      { key: 'argument:email', value: 'ONE' },
      { key: 'output:invite-emails', value: '1' },
      { key: 'output:invites-sent', value: '1' },
      { key: 'output:invites-failed', value: '0' },
    ]);
    expect(await memberUids(api, team.id)).toContain(invitee.id);
  });

  test('invites several users under --non-interactive', async ({
    login,
    seed,
    cli,
    api,
  }) => {
    const { team } = await login();
    const one = await seed.user();
    const two = await seed.user();

    const r = await cli.run(
      ['teams', 'invite', one.email, two.email, '--non-interactive'],
      { env: TELEMETRY_DEBUG_ENV }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/teams/:teamId/members',
        params: { teamId: team.id },
        body: { email: one.email },
      },
      {
        method: 'POST',
        path: '/teams/:teamId/members',
        params: { teamId: team.id },
        body: { email: two.email },
      },
    ]);
    expectTelemetryEvents(r, [
      { key: 'subcommand:invite', value: 'invite' },
      { key: 'argument:email', value: 'MANY' },
      { key: 'output:invite-emails', value: '2' },
      { key: 'output:invites-sent', value: '2' },
      { key: 'output:invites-failed', value: '0' },
    ]);
    const uids = await memberUids(api, team.id);
    expect(uids).toContain(one.id);
    expect(uids).toContain(two.id);
  });

  test('invites through teams members invite', async ({
    login,
    seed,
    cli,
    api,
  }) => {
    const { team } = await login();
    const invitee = await seed.user();

    const r = await cli.run(['teams', 'members', 'invite', invitee.email], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(invitee.email);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/teams/:teamId/members',
        params: { teamId: team.id },
        body: { email: invitee.email },
      },
    ]);
    expectTelemetryEvents(r, [
      { key: 'subcommand:members', value: 'members invite' },
      { key: 'argument:email', value: 'ONE' },
      { key: 'output:invite-emails', value: '1' },
      { key: 'output:invites-sent', value: '1' },
      { key: 'output:invites-failed', value: '0' },
    ]);
    expect(await memberUids(api, team.id)).toContain(invitee.id);
  });

  test('asks for an email under --non-interactive', async ({ login, cli }) => {
    await login();
    const r = await cli.run(['teams', 'invite', '--non-interactive']);
    expect(r.exitCode, r.stderr).toBe(2);
    const payload = JSON.parse(r.stdout);
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'missing_arguments',
    });
    expect(payload.message).toContain('email');
    expect(payload.next[0].command).toContain('teams invite');
    expect(payload.next[0].command).toContain('<email>');
    expectApiWrites(r, []);
  });

  test('needs a team scope, keeping the global flags in next', async ({
    login,
    cli,
    tmpDir,
  }) => {
    await login();
    const cwd = tmpDir();
    // `--token` drops any saved team and `scope: null` sends no `--scope`,
    // so the run has no team.
    const r = await cli.run(
      ['teams', 'invite', 'me@example.com', '--non-interactive', '--cwd', cwd],
      { scope: null }
    );
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = JSON.parse(r.stdout);
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'team_scope_required',
    });
    const next = payload.next[0].command;
    expect(next).toContain('teams switch');
    expect(next).toContain('<slug>');
    expect(next).toContain(`--cwd ${cwd}`);
    expect(next).toContain('--non-interactive');
    expectApiWrites(r, []);
  });

  test('reports an email with no user under --non-interactive', async ({
    login,
    cli,
    api,
    proxy,
  }) => {
    const { team } = await login();
    const email = `${uniqueName('nobody')}@example.com`;
    // Testserver invites any email, so the 404 comes from a fault rule.
    proxy.fault({
      method: 'POST',
      path: '/teams/:teamId/members',
      action: 'respond',
      response: {
        status: 404,
        body: { error: { code: 'user_not_found', message: 'User not found' } },
      },
    });

    const r = await cli.run(['teams', 'invite', email, '--non-interactive']);
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = JSON.parse(r.stdout);
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'user_not_found',
    });
    expect(payload.message).toContain(email);
    expect(payload.next[0].command).toContain('teams invite');
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/teams/:teamId/members',
        body: { email },
        status: 404,
      },
    ]);
    expect(await memberUids(api, team.id)).toHaveLength(1);
  });
});
