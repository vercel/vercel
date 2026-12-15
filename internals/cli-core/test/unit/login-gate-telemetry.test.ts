import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execCli } from '../helpers/exec';
import { getCliPath } from '../helpers/get-cli-path';

const binaryPath = getCliPath();

describe('login gate telemetry', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'vc-login-gate-'));
    await writeFile(
      join(directory, 'config.json'),
      JSON.stringify({ credStorage: 'file' })
    );
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('reports a run stopped at the login gate as a failed command', async () => {
    const result = await execCli(
      binaryPath,
      ['-Q', directory, 'ls', '--json'],
      {
        cwd: directory,
        token: false,
        scope: false,
        timeout: 30_000,
        env: {
          CI: '1',
          HOME: directory,
          XDG_CONFIG_HOME: directory,
          VERCEL_TOKEN: '',
          VERCEL_TELEMETRY_DEBUG: '1',
        },
      }
    );

    expect(result.exitCode, result.stderr).toBe(1);
    const traceLine = result.stderr
      .split('\n')
      .find(line => line.includes('Command trace '));
    expect(traceLine, result.stderr).toBeDefined();
    const trace = JSON.parse(traceLine!.split('Command trace ')[1]);
    expect(trace.event).toMatchObject({
      name: 'vc.cli.command',
      tags: {
        command: 'list',
        outcome: 'failure',
        error_code: 'login_required',
      },
    });
  });
});
