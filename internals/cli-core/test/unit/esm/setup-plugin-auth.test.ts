import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const cliRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..');

describe('setup authentication', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'vc-plugin-auth-'));
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({ credStorage: 'file' })
    );
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function run(args: string[]) {
    return spawnSync(
      process.execPath,
      [join(cliRoot, 'dist/index.js'), '-Q', dir, ...args, '--non-interactive'],
      {
        cwd: dir,
        encoding: 'utf8',
        env: {
          ...process.env,
          CI: '1',
          HOME: dir,
          XDG_CONFIG_HOME: dir,
          VERCEL_TOKEN: '',
          VERCEL_TELEMETRY_DISABLED: '1',
          NO_UPDATE_NOTIFIER: '1',
          // No coding agent binaries: plugin setup returns a local no-op.
          PATH: dir,
        },
        timeout: 30_000,
      }
    );
  }

  it.each([
    'none',
    'explicit',
    'saved',
  ])('runs plugin setup without credentials (%s scope)', scope => {
    if (scope === 'saved') {
      writeFileSync(
        join(dir, 'vercel.json'),
        JSON.stringify({ scope: 'test-team' })
      );
    }
    const result = run([
      'setup',
      'plugin',
      '--agent',
      'opencode',
      '--dry-run',
      ...(scope === 'explicit' ? ['--scope', 'test-team'] : []),
    ]);

    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'ok',
      reason: 'plugin_not_detected',
    });
    expect(result.stderr).not.toContain('vercel login');
  });

  it.each(['', 'gateway'])('still requires credentials for setup %s', step => {
    const result = run(['setup', ...(step ? [step] : []), '--dry-run']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('No existing credentials found');
  });
});
