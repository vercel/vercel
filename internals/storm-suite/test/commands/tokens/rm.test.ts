import { describe } from 'vitest';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';
import { answerRevoke } from './setup.ts';

// `vercel tokens revoke <id>`, and its deprecated names `remove`, `rm` and
// `delete` (src/commands/tokens/rm.ts). Each test revokes a second token of
// the login's user, not the one the CLI runs as. Testserver can't revoke
// tokens, so a fault rule answers `DELETE /v3/user/tokens/:id` (see
// setup.ts). `--confirm-name <id>` approves the revoke; `--yes` still works
// for people and scripts, with a deprecation warning, but not for agents.
// `--json` picks the output only and never approves. Ports
// test/unit/commands/tokens/rm.test.ts.

const NO_APPROVAL_WARNING =
  'Revoking a token without approval will need --confirm-name in a future major version.';

/**
 * `stderr` without line breaks. The prompt wraps the long token id at the
 * terminal's width.
 */
function unwrapped(stderr: string): string {
  return stderr.replace(/\r?\n/g, '');
}

function revoked(id: string) {
  return {
    method: 'DELETE',
    path: '/v3/user/tokens/:id',
    params: { id },
    status: 200,
  } as const;
}

describe('tokens revoke', () => {
  test('revokes a token with --confirm-name', async ({
    login,
    seed,
    cli,
    proxy,
  }) => {
    const { user } = await login();
    const other = await seed.token({ user });
    answerRevoke(proxy);

    const r = await cli.run(
      ['tokens', 'revoke', other.id, '--confirm-name', other.id],
      { env: TELEMETRY_DEBUG_ENV }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`Revoked token ${other.id}`);
    expect(r.stderr).not.toContain('is deprecated');
    expect(r.stderr).not.toContain('future major');
    expectApiWrites(r, [revoked(other.id)]);
    expectTelemetryEvents(r, [
      { key: 'subcommand:revoke', value: 'revoke' },
      { key: 'argument:id', value: '[REDACTED]' },
      { key: 'option:confirm-name', value: '[REDACTED]' },
      { key: 'approval', value: 'destructive:approved' },
    ]);
  });

  test('keeps --yes working, with a deprecation warning', async ({
    login,
    seed,
    cli,
    proxy,
  }) => {
    const { user } = await login();
    const other = await seed.token({ user });
    answerRevoke(proxy);

    const r = await cli.run(['tokens', 'revoke', other.id, '--yes']);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      `--yes is deprecated for this command. Use --confirm-name ${other.id}.`
    );
    expectApiWrites(r, [revoked(other.id)]);
  });

  test('revokes nothing when --confirm-name names another token', async ({
    login,
    seed,
    cli,
  }) => {
    const { user } = await login();
    const other = await seed.token({ user });

    const r = await cli.run([
      'tokens',
      'revoke',
      other.id,
      '--confirm-name',
      'tok_other',
    ]);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(unwrapped(r.stderr)).toContain(
      `--confirm-name is "tok_other", not the token ID "${other.id}". Nothing was changed.`
    );
    expectApiWrites(r, []);
  });

  test('warns when run as a deprecated name', async ({
    login,
    seed,
    cli,
    proxy,
  }) => {
    const { user } = await login();
    for (const name of ['remove', 'rm', 'delete']) {
      const other = await seed.token({ user });
      answerRevoke(proxy);

      const r = await cli.run(
        ['tokens', name, other.id, '--confirm-name', other.id],
        { env: TELEMETRY_DEBUG_ENV }
      );
      expect(r.exitCode, `${name}: ${r.stderr}`).toBe(0);
      expect(r.stderr).toContain(
        `\`vercel tokens ${name}\` is deprecated. Use \`vercel tokens revoke\`.`
      );
      expectApiWrites(r, [revoked(other.id)]);
      expectTelemetryEvents(r, [
        { key: 'subcommand:revoke', value: name },
        { key: 'argument:id', value: '[REDACTED]' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    }
  });

  test('asks before revoking at a terminal', async ({
    login,
    seed,
    cli,
    proxy,
  }) => {
    const { user } = await login();
    const other = await seed.token({ user });
    answerRevoke(proxy);

    const r = await cli.interact(
      ['tokens', 'revoke', other.id],
      { terminal: true },
      async session => {
        await session.waitFor('(y/N)');
        session.type('y');
        session.press('enter');
        await session.waitFor('Revoked token');
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(unwrapped(r.stderr)).toContain(
      `Revoke token ${other.id}? Anything that uses it will stop working.`
    );
    expectApiWrites(r, [revoked(other.id)]);
  });

  test('revokes nothing when the prompt is declined', async ({
    login,
    seed,
    cli,
  }) => {
    const { user } = await login();
    const other = await seed.token({ user });

    const r = await cli.interact(
      ['tokens', 'revoke', other.id],
      { terminal: true },
      async session => {
        await session.waitFor('(y/N)');
        session.type('n');
        session.press('enter');
      }
    );
    expect(r.exitCode, r.stderr).toBe(130);
    expect(r.stderr).toContain('Canceled. Nothing was changed.');
    expectApiWrites(r, []);
  });

  test('still revokes without a terminal, with a warning', async ({
    login,
    seed,
    cli,
    proxy,
  }) => {
    const { user } = await login();
    const other = await seed.token({ user });
    answerRevoke(proxy);

    const r = await cli.run(['tokens', 'revoke', other.id], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(unwrapped(r.stderr)).toContain(
      `${NO_APPROVAL_WARNING} Add --confirm-name ${other.id} to keep this working.`
    );
    expectApiWrites(r, [revoked(other.id)]);
    // Counts the runs that still revoke without approval.
    expectTelemetryEvents(r, [
      { key: 'subcommand:revoke', value: 'revoke' },
      { key: 'argument:id', value: '[REDACTED]' },
      { key: 'approval', value: 'destructive:unconfirmed' },
    ]);
  });

  test('does not take --json as approval at a terminal', async ({
    login,
    seed,
    cli,
    proxy,
  }) => {
    const { user } = await login();
    const other = await seed.token({ user });
    answerRevoke(proxy);

    // At a terminal, so a prompt would show. `--json` never prompts, so the
    // revoke goes ahead as for a script, with the warning in the result.
    const r = await cli.run(['tokens', 'revoke', other.id, '--json'], {
      terminal: true,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      ok: true,
      id: other.id,
      warnings: [
        {
          reason: 'deprecated',
          message: `${NO_APPROVAL_WARNING} Add --confirm-name ${other.id} to keep this working.`,
        },
      ],
    });
    expect(r.stderr).not.toContain('Revoke token');
    expect(r.stderr).not.toContain('future major');
    expectApiWrites(r, [revoked(other.id)]);
  });

  test.for([
    { label: 'no flag', args: [] },
    { label: '--yes', args: ['--yes'] },
    { label: '--json', args: ['--json'] },
  ])('stops an agent passing $label, naming the command to run', async ({
    args,
  }, { login, seed, cli }) => {
    const { user } = await login();
    const other = await seed.token({ user });

    const r = await cli.run(['tokens', 'revoke', other.id, ...args], {
      env: { CLAUDECODE: '1' },
    });
    expect(r.exitCode, r.stderr).toBe(2);
    const payload = JSON.parse(r.stdout) as {
      next: { command: string }[];
    };
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
      userActionRequired: true,
      data: {
        consequence: 'destructive',
        kind: 'revoke',
        noun: 'token',
        target: other.id,
      },
    });
    expect(payload.next[0]?.command).toContain(`--confirm-name ${other.id}`);
    expect(payload.next[0]?.command).not.toContain('--yes');
    expectApiWrites(r, []);
  });

  test('revokes for an agent with --confirm-name', async ({
    login,
    seed,
    cli,
    proxy,
  }) => {
    const { user } = await login();
    const other = await seed.token({ user });
    answerRevoke(proxy);

    const r = await cli.run(
      ['tokens', 'revoke', other.id, '--confirm-name', other.id],
      { env: { CLAUDECODE: '1' } }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [revoked(other.id)]);
  });

  test('needs exactly one id', async ({ login, cli }) => {
    await login();
    const missing = await cli.run(['tokens', 'revoke']);
    expect(missing.exitCode, missing.stderr).toBe(2);
    expect(missing.stderr).toContain('Token id is required');
    expectApiWrites(missing, []);

    const many = await cli.run(['tokens', 'revoke', 'tok_a', 'tok_b']);
    expect(many.exitCode, many.stderr).toBe(2);
    expect(many.stderr).toContain('Too many arguments');
    expectApiWrites(many, []);
  });

  test('prints next steps as JSON when the id is missing under --non-interactive', async ({
    login,
    cli,
    tmpDir,
  }) => {
    await login();
    const cwd = tmpDir();
    const r = await cli.run([
      'tokens',
      'revoke',
      '--non-interactive',
      `--cwd=${cwd}`,
    ]);
    expect(r.exitCode, r.stderr).toBe(2);
    const payload = JSON.parse(r.stdout) as {
      status: string;
      reason: string;
      next: { command: string }[];
    };
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'missing_arguments',
    });
    const commands = payload.next.map(n => n.command);
    expect(
      commands.some(c => c.includes('tokens ls') && c.includes(`--cwd=${cwd}`))
    ).toBe(true);
    expect(
      commands.some(
        c =>
          c.includes('tokens revoke <token_id>') &&
          c.includes('--non-interactive')
      )
    ).toBe(true);
    expectApiWrites(r, []);
  });
});
