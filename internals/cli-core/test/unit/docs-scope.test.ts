import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execCli } from '../helpers/exec';
import { getCliPath } from '../helpers/get-cli-path';

const binaryPath = getCliPath();

// The docs are public, so a logged-out `vercel docs` must reach the
// command even when a team is set. The entry point resolves the team before
// any command runs, so this runs the built CLI with the network turned off:
// reaching docs shows up as its own network error, not a login error.
describe('docs with a team set', () => {
  let directory: string;
  let preloadPath: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'vc-docs-scope-'));
    preloadPath = join(directory, 'no-network.cjs');
    await writeFile(
      join(directory, 'config.json'),
      JSON.stringify({ telemetry: { enabled: false } })
    );
    await writeFile(
      preloadPath,
      `const rejectNetwork = () => {
  throw new Error('Network is off in this test');
};
globalThis.fetch = rejectNetwork;
for (const protocol of ['node:http', 'node:https']) {
  const transport = require(protocol);
  transport.request = rejectNetwork;
  transport.get = rejectNetwork;
}
`
    );
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  function run(args: string[]) {
    return execCli(binaryPath, ['-Q', directory, '--cwd', directory, ...args], {
      cwd: directory,
      token: false,
      scope: false,
      timeout: 30_000,
      env: {
        CI: '1',
        FORCE_TTY: '0',
        VERCEL_TOKEN: '',
        VERCEL_SCOPE: '',
        VERCEL_TEAM_ID: '',
        VERCEL_ORG_ID: '',
        VERCEL_PROJECT_ID: '',
        VERCEL_TELEMETRY_DISABLED: '1',
        NODE_OPTIONS: `--require ${JSON.stringify(preloadPath)}`,
      },
    });
  }

  it('reaches docs when --scope is given while logged out', async () => {
    const result = await run([
      'docs',
      'search',
      'rewrites',
      '--scope',
      'acme',
      '--json',
    ]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('"reason":"network_error"');
    expect(result.stderr).not.toMatch(/log ?in/i);
  });

  it('reaches docs when vercel.json sets a scope while logged out', async () => {
    await writeFile(
      join(directory, 'vercel.json'),
      JSON.stringify({ scope: 'acme' })
    );

    const result = await run(['docs', 'inspect', 'functions', '--json']);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('"reason":"network_error"');
    expect(result.stderr).not.toMatch(/log ?in/i);
  });
});
