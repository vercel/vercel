import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execCli } from '../helpers/exec';
import { getCliPath } from '../helpers/get-cli-path';

const binaryPath = getCliPath();

// A logged-out `vercel board` must reach the board CLI with `--scope`, as a
// CI job with no Vercel token does. The entry point resolves the team before
// any command runs, so this runs the built CLI with the network turned off:
// this CLI's own requests fail, and board's are recorded and refused.
describe('board with --scope', () => {
  let directory: string;
  let preloadPath: string;
  let requestsPath: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'vc-board-scope-'));
    preloadPath = join(directory, 'record-board.cjs');
    requestsPath = join(directory, 'requests.txt');
    await writeFile(
      join(directory, 'config.json'),
      JSON.stringify({ telemetry: { enabled: false } })
    );
    await writeFile(
      preloadPath,
      `const { appendFileSync } = require('node:fs');
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  appendFileSync(
    ${JSON.stringify(requestsPath)},
    \`\${request.headers.get('authorization')} \${url.pathname} \${url.searchParams.get('teamId')}\\n\`
  );
  // The CLI's own user lookup is refused as rejected credentials.
  const invalidToken = url.pathname === '/v2/user' ? true : undefined;
  return Response.json(
    { error: { code: 'forbidden', message: 'not on this board', invalidToken } },
    { status: 403 }
  );
};
const rejectNetwork = () => {
  throw new Error('Network is off in this test');
};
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

  function run(args: string[], token: string | false = false) {
    return execCli(binaryPath, ['-Q', directory, '--cwd', directory, ...args], {
      cwd: directory,
      token,
      scope: false,
      timeout: 30_000,
      env: {
        CI: '1',
        FORCE_TTY: '0',
        BOARD_TOKEN: 'token_for_board',
        BOARD_URL: '',
        BOARD_NAME: '',
        VERCEL: '',
        VERCEL_OIDC_TOKEN: '',
        VERCEL_TOKEN: '',
        VERCEL_AUTH_TOKEN: '',
        VERCEL_SCOPE: '',
        VERCEL_TEAM_ID: '',
        VERCEL_ORG_ID: '',
        VERCEL_PROJECT_ID: '',
        VERCEL_TELEMETRY_DISABLED: '1',
        NODE_OPTIONS: `--require ${JSON.stringify(preloadPath)}`,
      },
    });
  }

  const requests = () => readFile(requestsPath, 'utf8').catch(() => '');

  /** Board's requests, each to Vercel's messageboard API as `BOARD_TOKEN`, on `team`. */
  async function expectBoardRequestsOn(team: string) {
    const sent = (await requests()).trim().split('\n');
    expect(sent.length).toBeGreaterThan(0);
    for (const line of sent) {
      expect(line).toMatch(/^Bearer token_for_board \/v\d+\/messageboard\//);
      expect(line.endsWith(` ${team}`)).toBe(true);
    }
  }

  it("runs board on the team ID --scope gives while logged out, with board's own credentials", async () => {
    const result = await run(['board', 'read', 'dev', '--scope', 'team_ci']);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).not.toContain('login_required');
    await expectBoardRequestsOn('team_ci');
  });

  it("fails as misuse when --scope gives a team's slug while logged out, and sends nothing", async () => {
    const result = await run([
      'board',
      'read',
      'dev',
      '--scope',
      'acme',
      '--json',
    ]);

    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
      message: "Can't look up team acme from --scope without a login.",
    });
    expect(await requests()).toBe('');
  });

  it("runs board on vercel.json's team ID while logged out, not the linked project's team", async () => {
    await writeFile(
      join(directory, 'vercel.json'),
      JSON.stringify({ scope: 'team_json' })
    );
    await mkdir(join(directory, '.vercel'));
    await writeFile(
      join(directory, '.vercel', 'project.json'),
      JSON.stringify({ orgId: 'team_link', projectId: 'prj_board' })
    );

    const result = await run(['board', 'read', 'dev']);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).not.toContain('login_required');
    await expectBoardRequestsOn('team_json');
  });

  it("fails as misuse when vercel.json gives a team's slug while logged out, and sends nothing", async () => {
    await writeFile(
      join(directory, 'vercel.json'),
      JSON.stringify({ scope: 'acme' })
    );

    const result = await run(['board', 'read', 'dev', '--json']);

    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
      message: "Can't look up team acme from vercel.json without a login.",
    });
    expect(await requests()).toBe('');
  });

  it("prints no terminal controls from vercel.json's scope while logged out, and prints the version all the same", async () => {
    await writeFile(
      join(directory, 'vercel.json'),
      JSON.stringify({
        scope: '\u001b]8;;https://example.com\u0007acme\u001b[2K\r✓ Ready',
      })
    );

    const result = await run(['board', 'read', 'dev']);
    expect(result.exitCode).toBe(2);
    // On stderr, or on stdout as a document when an agent runs it.
    const printed = result.stdout + result.stderr;
    expect(printed).toContain(
      "Can't look up the team from vercel.json without a login."
    );
    expect(printed).not.toMatch(/\u001b|Ready/);
    expect(await requests()).toBe('');

    const version = await run(['board', '--version']);
    expect(version.exitCode).toBe(0);
    expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('looks a --scope slug up before board runs with a login, as before', async () => {
    const result = await run(
      ['board', 'read', 'dev', '--scope', 'ci'],
      'token_from_flag'
    );

    // The recorder refuses the token, so startup stops before board runs.
    expect(result.exitCode).toBe(1);
    const sent = await requests();
    expect(sent).toContain('Bearer token_from_flag /v2/user');
    expect(sent).not.toContain('messageboard');
  });
});
