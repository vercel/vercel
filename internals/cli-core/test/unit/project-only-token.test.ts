import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execCli } from '../helpers/exec';
import { getCliPath } from '../helpers/get-cli-path';
import { userRefusals } from '../mocks/project-only-token';

const binaryPath = getCliPath();

// A project-only token (`vcp_…` with `projectScope: 'project-only'`) can act
// on one project, and the API refuses it the user and every team. The entry
// point resolves `--scope` before any command runs, so this runs the built CLI
// against a fake API that answers as it does for such a token, and records
// every request.
describe.each(
  userRefusals
)('a project-only token (/v2/user $status)', refusal => {
  let directory: string;
  let preloadPath: string;
  let requestsPath: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'vc-project-only-token-'));
    preloadPath = join(directory, 'project-only-api.cjs');
    requestsPath = join(directory, 'requests.txt');
    await writeFile(
      join(directory, 'config.json'),
      JSON.stringify({ telemetry: { enabled: false } })
    );
    await writeFile(
      preloadPath,
      `const { appendFileSync } = require('node:fs');
const refusal = ${JSON.stringify(refusal)};
const project = {
  id: 'prj_scoped',
  name: 'scoped-project',
  accountId: 'team_scoped',
  framework: null,
  createdAt: 1,
  updatedAt: 1,
};
const deployment = {
  id: 'dpl_scoped',
  uid: 'dpl_scoped',
  url: 'scoped-project-abc.vercel.app',
  name: 'scoped-project',
  projectId: 'prj_scoped',
  ownerId: 'team_scoped',
  readyState: 'READY',
  state: 'READY',
  target: 'production',
  createdAt: 1,
  buildingAt: 1,
  ready: 2,
  creator: { uid: 'user_hidden' },
  alias: [],
  aliasAssigned: true,
};
const error = (status, code, message) =>
  Response.json({ error: { code, message } }, { status });
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const teamId = url.searchParams.get('teamId');
  appendFileSync(
    ${JSON.stringify(requestsPath)},
    \`\${request.method} \${url.pathname} \${teamId}\\n\`
  );
  if (url.hostname !== 'api.vercel.com') {
    return error(404, 'not_found', 'Not found');
  }
  if (request.headers.get('authorization') !== 'Bearer vcp_test_token') {
    return error(403, 'forbidden', 'Not authorized');
  }
  if (url.pathname === '/v2/user') {
    return error(refusal.status, refusal.code, refusal.message);
  }
  if (/^\\/v\\d+\\/teams$|^\\/teams\\//.test(url.pathname)) {
    return error(403, 'team_unauthorized', 'You are not authorized');
  }
  // The token acts in its project's team, named by ID or slug, or inferred.
  if (teamId && teamId !== project.accountId && teamId !== 'scoped') {
    return error(403, 'forbidden', 'Not authorized');
  }
  if (/^\\/v\\d+\\/projects\\/(prj_scoped|scoped-project)$/.test(url.pathname)) {
    return Response.json(project);
  }
  if (url.pathname === '/v10/projects/prj_scoped/env') {
    return Response.json({
      envs: [
        {
          id: 'env_1',
          key: 'TEST_VAR',
          value: 'encrypted-value',
          type: 'encrypted',
          target: ['production'],
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
  }
  if (/^\\/v\\d+\\/deployments\\/(dpl_scoped|scoped-project-abc\\.vercel\\.app)$/.test(url.pathname)) {
    return Response.json(deployment);
  }
  if (url.pathname.startsWith('/v3/env/pull/prj_scoped/')) {
    return Response.json({ env: { TEST_VAR: 'test-only-value' } });
  }
  if (url.pathname === '/v2/files') {
    return Response.json({});
  }
  if (request.method === 'POST' && /^\\/v\\d+\\/deployments$/.test(url.pathname)) {
    const body = await request.json();
    if (body.project !== project.id) {
      return error(404, 'not_found', 'Project not found');
    }
    return Response.json({ ...deployment, readyState: 'QUEUED' });
  }
  return error(404, 'not_found', 'Not found');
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

  function run(args: string[], env: Record<string, string> = {}) {
    return execCli(binaryPath, ['-Q', directory, '--cwd', directory, ...args], {
      cwd: directory,
      token: 'vcp_test_token',
      scope: false,
      timeout: 30_000,
      env: {
        CI: '1',
        FORCE_TTY: '0',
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
        ...env,
      },
    });
  }

  /** The requests to the Vercel API, as `METHOD path teamId`. */
  async function apiRequests(): Promise<string[]> {
    const sent = await readFile(requestsPath, 'utf8').catch(() => '');
    return sent.split('\n').filter(Boolean);
  }

  async function link(orgId = 'team_scoped') {
    await mkdir(join(directory, '.vercel'));
    await writeFile(
      join(directory, '.vercel', 'project.json'),
      JSON.stringify({ orgId, projectId: 'prj_scoped' })
    );
  }

  describe('env ls', () => {
    it.each([
      { scope: 'a linked project', args: [] as string[], linked: true },
      {
        scope: '--scope with a team ID',
        args: ['--scope', 'team_scoped'],
        linked: true,
      },
    ])('lists with $scope', async ({ args, linked }) => {
      if (linked) await link();

      const result = await run(['env', 'ls', ...args]);

      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toContain('TEST_VAR');
      expect(result.stderr).not.toContain('Not able to load user');
      expect(result.stderr).not.toContain('not valid');
      expect(await apiRequests()).toContain(
        'GET /v10/projects/prj_scoped/env team_scoped'
      );
    });

    it('lists with VERCEL_ORG_ID and VERCEL_PROJECT_ID', async () => {
      const result = await run(['env', 'ls'], {
        VERCEL_ORG_ID: 'team_scoped',
        VERCEL_PROJECT_ID: 'prj_scoped',
      });

      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toContain('TEST_VAR');
      expect(await apiRequests()).toContain(
        'GET /v10/projects/prj_scoped/env team_scoped'
      );
    });

    it("doesn't look a --scope team ID up", async () => {
      await link();

      await run(['env', 'ls', '--scope', 'team_scoped']);

      // Startup sends nothing about the team before the command's own
      // requests. (The link's owner lookup may ask for it later, and falls
      // back when refused.)
      const sent = await apiRequests();
      const firstCommandRequest = sent.findIndex(request =>
        request.includes('/projects/prj_scoped')
      );
      expect(firstCommandRequest).toBeGreaterThan(-1);
      expect(sent.slice(0, firstCommandRequest)).not.toContainEqual(
        expect.stringContaining('/teams')
      );
    });
  });

  // The token can't read the team, so startup can't turn a slug into an ID.
  // The API reads `teamId` as an ID or slug, and checks the token against it,
  // so the slug is sent as it is.
  describe('--scope with a slug', () => {
    it.each([
      {
        command: ['env', 'ls', '--project', 'scoped-project'],
        request: 'GET /v9/projects/scoped-project scoped',
      },
      {
        command: ['env', 'pull', '--yes', '--project', 'scoped-project'],
        request: 'GET /v9/projects/scoped-project scoped',
      },
      {
        command: [
          'deploy',
          '--yes',
          '--no-wait',
          '--project',
          'scoped-project',
        ],
        request: 'GET /v9/projects/scoped-project scoped',
      },
      {
        command: ['project', 'inspect', 'scoped-project'],
        request: 'GET /v9/projects/scoped-project scoped',
      },
      {
        command: ['inspect', 'scoped-project-abc.vercel.app'],
        request: 'GET /v13/deployments/scoped-project-abc.vercel.app scoped',
      },
    ])('sends it as the team ($command.0 $command.1)', async ({
      command,
      request,
    }) => {
      await writeFile(join(directory, 'index.html'), 'hello');

      const result = await run([...command, '--scope', 'scoped']);

      expect(result.exitCode, result.stderr).toBe(0);
      expect(await apiRequests()).toContain(request);
    });

    it.each([
      ['env', 'ls'],
      ['deploy', '--yes', '--no-wait'],
    ])('works in a linked directory (%s)', async (...command) => {
      await link();
      await writeFile(join(directory, 'index.html'), 'hello');

      const result = await run([...command, '--scope', 'scoped']);

      expect(result.exitCode, result.stderr).toBe(0);
    });

    it('stops env ls when the slug is not the team of the linked project', async () => {
      await link();

      const result = await run(['env', 'ls', '--scope', 'other']);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(
        "Can't run vercel env ls without a project. --scope selects other, and the project of this directory (scoped-project in team_scoped) is not in other. Add --project."
      );
      const requests = await apiRequests();
      // The API checked the slug that the run named, and no request read
      // the variables of the linked project.
      expect(requests).toContain('GET /v9/projects/prj_scoped other');
      expect(requests).not.toContainEqual(expect.stringContaining('/env'));
    });

    // The checkout controls `vercel.json`, and commands show the scope they
    // apply without a lookup, so only a plain ID or slug is applied.
    it.each([
      '\u001b]8;;https://example.com\u0007acme\u001b[2K\r✓ Ready',
      'team_\u001b[2K\r✓ Ready',
    ])("doesn't apply a vercel.json scope with terminal controls (%j)", async scope => {
      await link();
      await writeFile(
        join(directory, 'vercel.json'),
        JSON.stringify({ scope })
      );

      const result = await run(['env', 'ls']);

      expect(result.exitCode).toBe(1);
      const printed = result.stdout + result.stderr;
      expect(printed).not.toMatch(/\u001b|Ready/);
      expect(await apiRequests()).not.toContainEqual(
        expect.stringContaining('/projects/')
      );
    });

    it("lets the API refuse a team the token can't use", async () => {
      const result = await run([
        'project',
        'inspect',
        'scoped-project',
        '--scope',
        'other',
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('Not authorized');
      expect(result.stderr).not.toContain('An unexpected error occurred');
      expect(await apiRequests()).toContain(
        'GET /v9/projects/scoped-project other'
      );
    });
  });

  it('inspects a deployment with --scope', async () => {
    const result = await run([
      'inspect',
      'scoped-project-abc.vercel.app',
      '--scope',
      'team_scoped',
    ]);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toContain('dpl_scoped');
    expect(result.stderr).not.toContain('Not able to load user');
  });

  describe('deploy', () => {
    it.each([
      { scope: 'a linked project', args: [] as string[] },
      { scope: '--scope with a team ID', args: ['--scope', 'team_scoped'] },
    ])('deploys with $scope', async ({ args }) => {
      await link();
      await writeFile(join(directory, 'index.html'), 'hello');

      const result = await run(['deploy', '--yes', '--no-wait', ...args]);

      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toContain('scoped-project-abc.vercel.app');
      expect(await apiRequests()).toContainEqual(
        expect.stringMatching(/^POST \/v\d+\/deployments /)
      );
    });

    it('deploys with VERCEL_ORG_ID and VERCEL_PROJECT_ID', async () => {
      await writeFile(join(directory, 'index.html'), 'hello');

      const result = await run(['deploy', '--yes', '--no-wait'], {
        VERCEL_ORG_ID: 'team_scoped',
        VERCEL_PROJECT_ID: 'prj_scoped',
      });

      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toContain('scoped-project-abc.vercel.app');
    });
  });

  it('inspects the linked project, naming its team by ID', async () => {
    await link();

    const result = await run(['project', 'inspect']);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toContain('Found Project team_scoped/scoped-project');
  });

  it.each([
    { where: 'an unlinked directory', linked: false },
    { where: 'a linked directory', linked: true },
  ])("says whoami can't read the account in $where", async ({ linked }) => {
    if (linked) await link();

    const result = await run(['whoami']);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("This token can't read your account.");
    expect(result.stderr).not.toContain('An unexpected error occurred');
    expect(result.stderr).not.toContain('not valid');
  });

  it("says teams ls can't list the teams", async () => {
    const result = await run(['teams', 'ls']);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("This token can't read your account.");
    expect(result.stderr).not.toContain('not valid');
  });
});
