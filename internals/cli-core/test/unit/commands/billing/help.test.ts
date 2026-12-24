import { describe, expect, it } from 'vitest';
import { execCli } from '../../../helpers/exec';
import { getCliPath } from '../../../helpers/get-cli-path';

describe('legacy billing help', () => {
  it.each([
    ['usage', 'billing usage'],
    ['budgets', 'billing budgets'],
    ['budget', 'billing budgets'],
    ['budgets alerts ls', 'billing budgets alerts list'],
  ])('shows canonical help for %s through both entry points', async (legacy, canonical) => {
    for (const args of [
      [...legacy.split(' '), '--help'],
      ['help', ...legacy.split(' ')],
    ]) {
      const result = await execCli(getCliPath(), args, {
        token: false,
        scope: false,
        timeout: 30_000,
        env: { VERCEL_TELEMETRY_DISABLED: '1', VERCEL_TOKEN: '' },
      });

      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout.split('\n')[0]).toContain(`vercel ${canonical}`);
      expect(result.stdout).not.toContain(`vercel ${legacy}`);
      expect(result.stderr).not.toContain(`vercel ${canonical}`);
    }
  });
});

describe('billing overview help', () => {
  it('works offline through both entry points', async () => {
    for (const args of [
      ['billing', 'overview', '--help'],
      ['help', 'billing', 'overview'],
    ]) {
      const result = await execCli(getCliPath(), args, {
        token: false,
        scope: false,
        timeout: 30_000,
        env: { VERCEL_TELEMETRY_DISABLED: '1', VERCEL_TOKEN: '' },
      });

      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout.split('\n')[0]).toContain('vercel billing overview');
    }
  });
});
