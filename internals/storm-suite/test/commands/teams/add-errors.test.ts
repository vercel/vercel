import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel teams create` (src/commands/teams/add.ts) refusing under
// `--non-interactive`: a missing or invalid flag, and an API error. Each
// prints its JSON and exits at once. Ports the non-interactive refusal tests
// of test/unit/commands/teams/add.test.ts.

describe('teams create --non-interactive refusals', () => {
  test('asks for --slug, keeping the flags typed', async ({ login, cli }) => {
    await login();
    const added = await cli.run([
      'teams',
      'add',
      '--name',
      'Acme Corp',
      '--non-interactive',
    ]);
    expect(added.exitCode, added.stderr).toBe(2);
    const payload = JSON.parse(added.stdout);
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'missing_arguments',
    });
    expect(payload.message).toContain('--slug');
    expect(payload.next[0].command).toContain('teams create');
    expect(payload.next[0].command).toContain('<slug>');
    expectApiWrites(added, []);

    const created = await cli.run([
      'teams',
      'create',
      '--name',
      'Acme Corp',
      '--non-interactive',
    ]);
    expect(created.exitCode, created.stderr).toBe(2);
    const next = JSON.parse(created.stdout).next[0].command;
    expect(next).toContain('teams create');
    expect(next).toContain('--name Acme Corp');
    expectApiWrites(created, []);
  });

  test('asks for --name', async ({ login, cli }) => {
    await login();
    const r = await cli.run([
      'teams',
      'create',
      '--slug',
      uniqueName('acme'),
      '--non-interactive',
    ]);
    expect(r.exitCode, r.stderr).toBe(2);
    const payload = JSON.parse(r.stdout);
    expect(payload.status).toBe('action_required');
    expect(payload.message).toContain('--name');
    expectApiWrites(r, []);
  });

  test('refuses an invalid --slug', async ({ login, cli }) => {
    await login();
    const r = await cli.run([
      'teams',
      'create',
      '--slug',
      '123invalid',
      '--name',
      'Acme',
      '--non-interactive',
    ]);
    expect(r.exitCode, r.stderr).toBe(2);
    const payload = JSON.parse(r.stdout);
    expect(payload).toMatchObject({ status: 'error', reason: 'invalid_slug' });
    expect(payload.message).toContain('--slug');
    expectApiWrites(r, []);
  });

  test('points at billing when the API requires a payment method', async ({
    login,
    cli,
    proxy,
  }) => {
    await login();
    const slug = uniqueName('acme');
    // A fault rule answers in vercel/api's error format.
    proxy.fault({
      method: 'POST',
      path: '/teams',
      action: 'respond',
      response: {
        status: 400,
        body: {
          error: {
            code: 'payment_method_required',
            message:
              'A payment method is required to create a team, please try again.',
          },
        },
      },
    });

    const r = await cli.run([
      'teams',
      'create',
      '--slug',
      slug,
      '--name',
      'Acme Corp',
      '--non-interactive',
    ]);
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = JSON.parse(r.stdout);
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'payment_required',
    });
    expect(payload.message).toContain('payment');
    expect(payload.message).toContain('vercel.com/account/billing');
    expect(payload.next[0].command).toContain('vercel.com/account/billing');
    expect(payload.next[0].command).toMatch(/open |start |xdg-open /);
    expectApiWrites(r, [
      { method: 'POST', path: '/teams', body: { slug }, status: 400 },
    ]);
  });
});
