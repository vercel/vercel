import { describe, expect, it } from 'vitest';
import { execCli } from '../../../helpers/exec';
import { getCliPath } from '../../../helpers/get-cli-path';

describe('moved billing command telemetry', () => {
  it.each([
    [['usage'], 'usage'],
    [['billing', 'usage'], 'billing'],
    [['budgets'], 'budgets'],
    [['budget', 'update'], 'budget update'],
    [['billing', 'budgets'], 'billing'],
  ])('records vercel %j as command:billing with the name typed', async (args, value) => {
    const result = await execCli(getCliPath(), [...args, '--format', 'zz'], {
      // A missing token starts the interactive login flow when the CLI runs
      // under an agent; the invalid option fails before the token is used.
      token: 'testtoken',
      scope: false,
      timeout: 30_000,
      env: { VERCEL_TELEMETRY_DEBUG: '1' },
    });

    const events = result.stderr
      .split('\n')
      .filter(line => line.startsWith('> {'))
      .map(line => JSON.parse(line.slice(2)));
    expect(events).toContainEqual(
      expect.objectContaining({ key: 'command:billing', value })
    );
  });
});
