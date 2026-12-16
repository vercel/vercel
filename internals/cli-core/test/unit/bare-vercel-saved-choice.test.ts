import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execCli } from '../helpers/exec';
import { getCliPath } from '../helpers/get-cli-path';

const binaryPath = getCliPath();

const QUESTION = 'Upload and deploy this directory?';

// The deploy command's own refusal to run unattended without `--yes`: the
// deploy started, which help or an early crash wouldn't print.
const DEPLOY_STARTED = 'Command `vercel deploy` requires confirmation.';
// With `--yes` the deploy goes on to its first request, which the preload
// rejects.
const DEPLOY_REQUESTED = 'Network is off in this test';

// Bare `vercel` follows the saved `deployWithoutCommand` answer, and never
// asks outside a terminal. This runs the built CLI with the network turned
// off, so a run that tries to deploy fails on its first request.
describe('bare vercel', () => {
  let directory: string;
  let preloadPath: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'vc-bare-choice-'));
    preloadPath = join(directory, 'no-network.cjs');
    await writeFile(
      preloadPath,
      `const rejectNetwork = () => {
  // AbortError makes Client.fetch bail immediately instead of retrying 3x (~7s backoff).
  const err = new Error('Network is off in this test');
  err.name = 'AbortError';
  throw err;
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

  async function run(
    config: Record<string, unknown>,
    args: string[] = [],
    env: Record<string, string> = {}
  ) {
    await writeFile(
      join(directory, 'config.json'),
      JSON.stringify({ telemetry: { enabled: false }, ...config })
    );
    return execCli(
      binaryPath,
      ['-Q', directory, '--cwd', directory, '--non-interactive=false', ...args],
      {
        cwd: directory,
        token: 'dummy_token',
        scope: false,
        timeout: 30_000,
        env: {
          // `CI=false` turns off CI detection, including vendor variables
          // that a CI runner sets; tests that need CI pass `CI: '1'`.
          CI: 'false',
          FORCE_TTY: '0',
          VERCEL_TOKEN: '',
          VERCEL_SCOPE: '',
          VERCEL_TEAM_ID: '',
          VERCEL_ORG_ID: '',
          VERCEL_PROJECT_ID: '',
          VERCEL_TELEMETRY_DISABLED: '1',
          NODE_OPTIONS: `--require ${JSON.stringify(preloadPath)}`,
          ...env,
        },
      }
    );
  }

  it.each([
    [[], DEPLOY_STARTED],
    [['--token', 'test_token'], DEPLOY_STARTED],
    // `--scope` loads the user before the deploy asks for confirmation.
    [['--scope', 'my-team'], DEPLOY_REQUESTED],
    [['--debug'], DEPLOY_STARTED],
  ])('still deploys %j with no terminal when the saved answer is no', async (args, started) => {
    // A script, git hook, or build runs with nobody watching, so a saved no
    // must not turn its deploy into help and exit 0.
    const result = await run({ deployWithoutCommand: false }, args);

    expect(result.stdout).not.toContain('Deploy and Develop:');
    expect(result.stderr).toContain(started);
    expect(result.stderr).not.toContain(QUESTION);
  });

  it.each([
    [['deploy', '--yes']],
    [['--prod', '--yes']],
    [['--yes']],
    [['.', '--yes']],
  ])('still deploys for %j when the saved answer is no', async args => {
    const result = await run({ deployWithoutCommand: false }, args);

    expect(result.stdout).not.toContain('Deploy and Develop:');
    expect(result.stderr).toContain(DEPLOY_REQUESTED);
  });

  it('deploys in CI even when the saved answer is no', async () => {
    const result = await run({ deployWithoutCommand: false }, [], { CI: '1' });

    expect(result.stdout).not.toContain('Deploy and Develop:');
    expect(result.stderr).toContain(DEPLOY_STARTED);
  });

  it('deploys without asking in CI when nothing is saved', async () => {
    const result = await run({}, [], { CI: '1' });

    expect(result.stdout).not.toContain('Deploy and Develop:');
    expect(result.stderr).toContain(DEPLOY_STARTED);
    expect(result.stderr).not.toContain(QUESTION);
  });

  // `VERCEL_TELEMETRY_DEBUG` prints each event on stderr instead of sending it.
  it.each([
    // With no terminal, the saved answer doesn't apply.
    [{ deployWithoutCommand: false }, 'not-asked'],
    [{}, 'not-asked'],
  ])('records %j as deploy-without-command %s', async (config, value) => {
    const result = await run(config, [], {
      VERCEL_TELEMETRY_DISABLED: '',
      VERCEL_TELEMETRY_DEBUG: '1',
    });

    const events = result.stderr
      .split('\n')
      .filter(line => line.startsWith('> {'))
      .map(line => JSON.parse(line.slice(2)));
    expect(events).toContainEqual(
      expect.objectContaining({ key: 'deploy-without-command', value })
    );
  });
});
