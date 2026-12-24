import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import { memberUids, seedTeamWithBilling } from './setup.ts';

// `vercel teams members remove <member>` (src/commands/teams/members-remove.ts)
// when invoices go to the member: it asks for a new invoice recipient,
// updates it (`PATCH /stripe/invoices/settings`), then removes the member.
// `seed.team` can't set an invoice recipient, so these teams come from the
// `teams` factory (`seedTeamWithBilling`). Ports the invoice recipient tests
// of test/unit/commands/teams/members.test.ts.

describe('teams members remove, invoice recipient', () => {
  test('hands off invoice delivery before removing its recipient', async ({
    login,
    seed,
    factories,
    cli,
    api,
  }) => {
    const { user } = await login();
    const member = await seed.user();
    const team = await seedTeamWithBilling(factories, {
      owner: user,
      members: [member],
      billing: { email: member.email },
    });
    const recipient = `${uniqueName('billing')}@example.com`;

    const r = await cli.interact(
      ['teams', 'members', 'remove', member.email],
      { scope: team, terminal: true },
      async session => {
        await session.waitFor(
          `Invoices currently go to ${member.email}. Future invoices will be sent to:`
        );
        await session.waitFor('New invoice recipient?');
        session.type(recipient);
        session.press('enter');
        await session.waitFor(
          'Update the invoice recipient and remove this team member?'
        );
        session.type('y');
        session.press('enter');
        await session.waitFor('Removed');
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toMatch(new RegExp(`Invoice To\\s+${member.email}`));
    expect(r.stderr).toMatch(new RegExp(`New Recipient\\s+${recipient}`));
    expect(r.stderr).toMatch(/✓ Updated\s+Invoice recipient/);
    expect(r.stderr).toContain('✓ Removed');
    expectApiWrites(r, [
      {
        method: 'PATCH',
        path: '/stripe/invoices/settings',
        query: { teamId: team.id },
        body: { email: recipient },
      },
      {
        method: 'DELETE',
        path: '/v2/teams/:teamId/members/:uid',
        params: { teamId: team.id, uid: member.id },
      },
    ]);
    await expect.poll(() => memberUids(api, team.id)).toEqual([user.id]);
  });

  test('does not infer the recipient from a fuzzy member search', async ({
    login,
    seed,
    factories,
    cli,
    api,
  }) => {
    const { user } = await login();
    const username = uniqueName('joann').replace('-', '');
    const member = await seed.user({
      username,
      email: `${uniqueName('notifications')}@example.com`,
    });
    const team = await seedTeamWithBilling(factories, {
      owner: user,
      members: [member],
      billing: { email: `${uniqueName('ann')}@example.com` },
    });

    const r = await cli.interact(
      ['teams', 'members', 'remove', username],
      { scope: team, terminal: true },
      async session => {
        await session.waitFor('Remove this team member?');
        session.type('y');
        session.press('enter');
        await session.waitFor('Removed');
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).not.toContain('New invoice recipient?');
    expect(r.stderr).not.toContain('Update the invoice recipient');
    expectApiWrites(r, [
      {
        method: 'DELETE',
        path: '/v2/teams/:teamId/members/:uid',
        params: { teamId: team.id, uid: member.id },
      },
    ]);
    await expect.poll(() => memberUids(api, team.id)).toEqual([user.id]);
  });

  test('needs a terminal to choose a new recipient', async ({
    login,
    seed,
    factories,
    cli,
    api,
  }) => {
    const { user } = await login();
    const member = await seed.user();
    const team = await seedTeamWithBilling(factories, {
      owner: user,
      members: [member],
      billing: { email: member.email },
    });

    const r = await cli.run(
      ['teams', 'members', 'remove', member.email, '--non-interactive'],
      { scope: team }
    );
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = JSON.parse(r.stdout);
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'missing_requirements',
      userActionRequired: true,
      message:
        'Invoices currently go to this team member. Rerun this command in an interactive terminal to choose where future invoices are sent.',
      hint: 'Run this command in an interactive terminal to choose a new invoice recipient.',
      missing: ['interactive_terminal'],
      data: { invoiceRecipient: member.email },
    });
    expect(payload.next[0].command).toContain('teams members remove <member>');
    expect(payload.next[0].command).not.toContain('invoice-recipient');
    expect(payload.next[0].command).not.toContain('--non-interactive');
    expectApiWrites(r, []);
    expect(await memberUids(api, team.id)).toEqual([user.id, member.id].sort());
  });

  test('keeps the member when the recipient update fails', async ({
    login,
    seed,
    factories,
    cli,
    api,
    proxy,
  }) => {
    const { user } = await login();
    const member = await seed.user();
    const team = await seedTeamWithBilling(factories, {
      owner: user,
      members: [member],
      billing: { email: member.email },
    });
    proxy.fault({
      method: 'PATCH',
      path: '/stripe/invoices/settings',
      action: 'respond',
      response: {
        status: 403,
        body: { error: { code: 'forbidden', message: 'Forbidden' } },
      },
    });
    const recipient = `${uniqueName('billing')}@example.com`;

    const r = await cli.interact(
      ['teams', 'members', 'remove', member.email],
      { scope: team, terminal: true },
      async session => {
        await session.waitFor('New invoice recipient?');
        session.type(recipient);
        session.press('enter');
        await session.waitFor(
          'Update the invoice recipient and remove this team member?'
        );
        session.type('y');
        session.press('enter');
      }
    );
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      "Couldn't update the invoice recipient. Check your billing permissions or try again."
    );
    expectApiWrites(r, [
      {
        method: 'PATCH',
        path: '/stripe/invoices/settings',
        body: { email: recipient },
        status: 403,
      },
    ]);
    expect(await memberUids(api, team.id)).toEqual([user.id, member.id].sort());
  });

  test('does not accept the departing member as the new recipient', async ({
    login,
    seed,
    factories,
    cli,
    api,
  }) => {
    const { user } = await login();
    const member = await seed.user();
    const team = await seedTeamWithBilling(factories, {
      owner: user,
      members: [member],
      billing: { email: member.email },
    });

    // The prompt's own validation refuses the address, case-insensitively,
    // so the prompt stays open. The unit test's exit 2 needs a prompt that
    // skips its validation, which a terminal can't do.
    const r = await cli.interact(
      ['teams', 'members', 'remove', member.email],
      { scope: team, terminal: true },
      async session => {
        await session.waitFor('New invoice recipient?');
        session.type(member.email.toUpperCase());
        session.press('enter');
        await session.waitFor('You must provide a valid value');
      }
    );
    // Closing stdin cancels the open prompt.
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).not.toContain('remove this team member?');
    expectApiWrites(r, []);
    expect(await memberUids(api, team.id)).toEqual([user.id, member.id].sort());
  });
});
