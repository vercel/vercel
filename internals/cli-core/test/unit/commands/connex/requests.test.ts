import { beforeEach, describe, expect, it, vi } from 'vitest';
import { join } from 'path';
import { mkdirp, writeFile, writeJSON } from 'fs-extra';
import connect from '../../../../src/commands/connex';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeam } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { getRepoLink } from '../../../../src/util/link/repo';
import { TEAM_NOT_CHOSEN } from '../../../../src/util/client';

// The request commands must find a repository link without Git, which on
// Windows can be a `git.exe` the checkout supplies.
vi.mock('../../../../src/util/link/repo', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../../../src/util/link/repo')>();
  return { ...actual, getRepoLink: vi.fn(actual.getRepoLink) };
});

const PROJECT_ID = 'prj_requests';
const PROJECT_NAME = 'my-app';
const REQUEST_ID = 'cdr_3f2a9c1e-8b4d-4e6f-a1b2-c3d4e5f60718';
const TEAM_REQUEST_ID = 'cdr_0b6d2e4a-1c3f-4a5b-9c8d-7e6f5a4b3c2d';
const REV_1 = `sha256:${'1'.repeat(8)}${'a'.repeat(56)}`;
const REV_2 = `sha256:${'2'.repeat(8)}${'b'.repeat(56)}`;
const USER_ID = 'user_cli';

const MANIFEST = {
  version: 1,
  requirements: [
    {
      connect: {
        manifest: {
          $type: 'https://vercel.com/schemas/connect/create-request/v1',
          create: {
            path: '/v1/connect/connectors',
            body: { service: 'linear', connectionMethod: 'api-key' },
          },
        },
      },
    },
  ],
};

async function setupLinkedProject() {
  await mkdirp(join(client.cwd, '.vercel'));
  await writeJSON(join(client.cwd, '.vercel', 'project.json'), {
    orgId: 'team_test',
    projectId: PROJECT_ID,
    projectName: PROJECT_NAME,
  });
}

function fakeRequest(overrides: Record<string, unknown> = {}) {
  return {
    id: REQUEST_ID,
    ownerId: 'team_test',
    name: 'linear',
    configuration: JSON.stringify(MANIFEST),
    status: 'pending',
    createdBy: 'user_requester',
    createdAt: Date.now() - 60_000,
    revision: REV_1,
    project: { id: PROJECT_ID, environments: ['production', 'preview'] },
    secretPaths: [],
    ...overrides,
  };
}

function useRequestDetail(
  request: Record<string, unknown>,
  capabilities: Record<string, boolean> = {
    propose: true,
    review: true,
    withdraw: false,
    update: true,
    delete: false,
  }
) {
  client.scenario.get('/v1/connect/connector-drafts/:id', (req, res) => {
    expect(req.params.id).toBe(request.id);
    res.json({ draft: request, capabilities });
  });
}

describe('connect requests', () => {
  beforeEach(() => {
    client.reset();
    useUser({ id: USER_ID });
    const team = useTeam('team_test');
    client.config.currentTeam = team.id;
    client.cwd = setupTmpDir();
    useProject({
      ...defaultProject,
      id: PROJECT_ID,
      name: PROJECT_NAME,
      customEnvironments: [
        {
          id: 'env_qa123',
          slug: 'qa',
          type: 'preview',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
  });

  describe('list', () => {
    it("lists the team's queue in a table", async () => {
      let query: Record<string, unknown> = {};
      client.scenario.get('/v1/connect/connector-drafts', (req, res) => {
        query = req.query;
        res.json({
          drafts: [
            {
              ...fakeRequest(),
              project: {
                id: PROJECT_ID,
                name: PROJECT_NAME,
                environments: ['production'],
              },
            },
            fakeRequest({
              id: TEAM_REQUEST_ID,
              name: 'support-bot',
              status: 'approved',
              project: undefined,
            }),
          ],
          pagination: { next: null },
          capabilities: { propose: true, review: true },
        });
      });
      client.setArgv('connect', 'requests', 'list');

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      expect(query.teamId).toBe('team_test');
      expect(query.mine).toBeUndefined();
      const out = client.stderr.getFullOutput();
      expect(out).toContain(REQUEST_ID);
      expect(out).toContain('my-app');
      expect(out).toContain(TEAM_REQUEST_ID);
      expect(out).toContain('Team');
      expect(out).not.toContain('Next page');
    });

    it('passes the status, mine and project filters', async () => {
      let query: Record<string, unknown> = {};
      client.scenario.get('/v1/connect/connector-drafts', (req, res) => {
        query = req.query;
        res.json({ drafts: [], pagination: { next: null } });
      });
      client.setArgv(
        'connect',
        'requests',
        'list',
        '--status',
        'pending',
        '--mine',
        '--project',
        PROJECT_NAME
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      expect(query).toMatchObject({
        status: 'pending',
        mine: 'true',
        projectId: PROJECT_ID,
      });
      expect(client.stderr.getFullOutput()).toContain(
        'No connector requests match the filters.'
      );
    });

    it('says when the team has no requests at all', async () => {
      client.scenario.get('/v1/connect/connector-drafts', (_req, res) => {
        res.json({ drafts: [], pagination: { next: null } });
      });
      client.setArgv('connect', 'requests', 'list');

      expect(await connect(client)).toBe(0);
      const out = client.stderr.getFullOutput();
      expect(out).toContain('No connector requests found');
      expect(out).not.toContain('match the filters');
    });

    it('rejects an empty --project', async () => {
      client.setArgv('connect', 'requests', 'list', '--project', '');

      expect(await connect(client)).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        'Missing project name or ID for --project'
      );
    });

    it('rejects an unknown status before calling the API', async () => {
      client.setArgv('connect', 'requests', 'list', '--status', 'open');

      const exitCode = await connect(client);

      expect(exitCode).toBe(2);
      expect(client.stderr.getFullOutput()).toContain('Invalid status');
    });

    it('prints the next page command and forwards --next', async () => {
      let query: Record<string, unknown> = {};
      client.scenario.get('/v1/connect/connector-drafts', (req, res) => {
        query = req.query;
        res.json({
          drafts: [fakeRequest()],
          pagination: { next: 'cursor_2' },
        });
      });
      client.setArgv('connect', 'requests', 'list', '--next', 'cursor_1');

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      expect(query.cursor).toBe('cursor_1');
      expect(client.stderr.getFullOutput()).toContain('--next=cursor_2');
    });

    it('outputs JSON keyed by noun with pagination', async () => {
      client.scenario.get('/v1/connect/connector-drafts', (_req, res) => {
        res.json({
          drafts: [fakeRequest({ project: undefined })],
          pagination: { next: null },
          capabilities: { propose: true, review: false },
        });
      });
      client.setArgv('connect', 'requests', 'list', '--json');

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.connectorRequests).toHaveLength(1);
      expect(json.connectorRequests[0]).toMatchObject({
        id: REQUEST_ID,
        status: 'pending',
        project: null,
      });
      expect(json.pagination).toEqual({ next: null });
      expect(json.capabilities).toEqual({ propose: true, review: false });
    });

    it('prints the API error when requests are not enabled', async () => {
      client.scenario.get('/v1/connect/connector-drafts', (_req, res) => {
        res.status(404).json({
          error: {
            code: 'not_found',
            message: 'Connect requests are not available.',
          },
        });
      });
      client.setArgv('connect', 'requests', 'list');

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Connect requests are not available.'
      );
    });
  });

  describe('inspect', () => {
    it('shows the request and the actions the caller can take', async () => {
      useRequestDetail(
        fakeRequest({
          reason: 'Triage support tickets',
          secretPaths: ['/data/values/0/value'],
        })
      );
      client.setArgv('connect', 'requests', 'inspect', REQUEST_ID);

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      const out = client.stderr.getFullOutput();
      expect(out).toContain('Connector request linear');
      expect(out).toContain('pending');
      expect(out).toContain('/v1/connect/connectors');
      expect(out).toContain('Triage support tickets');
      expect(out).toContain('1 stored');
      expect(out).toContain(`connect requests approve ${REQUEST_ID}`);
      expect(out).toContain(`connect requests reject ${REQUEST_ID}`);
      expect(out).not.toContain('connect requests withdraw');
    });

    it('shows the project name when the API returns it, and the ID otherwise', async () => {
      useRequestDetail(
        fakeRequest({
          project: {
            id: PROJECT_ID,
            name: PROJECT_NAME,
            environments: ['production'],
          },
        })
      );
      client.setArgv('connect', 'requests', 'inspect', REQUEST_ID);
      expect(await connect(client)).toBe(0);
      const named = client.stderr.getFullOutput();
      expect(named).toContain(`${PROJECT_NAME} (production)`);
      expect(named).not.toContain(PROJECT_ID);

      client.reset();
      useUser({ id: USER_ID });
      client.config.currentTeam = useTeam('team_test').id;
      useRequestDetail(fakeRequest());
      client.setArgv('connect', 'requests', 'inspect', REQUEST_ID);
      expect(await connect(client)).toBe(0);
      expect(client.stderr.getFullOutput()).toContain(
        `${PROJECT_ID} (production, preview)`
      );
    });

    it('outputs the request and capabilities as JSON', async () => {
      useRequestDetail(fakeRequest(), { review: false, withdraw: true });
      client.setArgv('connect', 'requests', 'inspect', REQUEST_ID, '--json');

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.connectorRequest.id).toBe(REQUEST_ID);
      expect(json.connectorRequest.configuration).toBe(
        JSON.stringify(MANIFEST)
      );
      expect(json.capabilities).toEqual({ review: false, withdraw: true });
    });

    it('accepts an uppercase request ID and sends it lowercased', async () => {
      useRequestDetail(fakeRequest());
      client.setArgv(
        'connect',
        'requests',
        'inspect',
        REQUEST_ID.toUpperCase().replace('CDR_', 'cdr_')
      );
      expect(await connect(client)).toBe(0);

      client.setArgv(
        'connect',
        'requests',
        'inspect',
        REQUEST_ID.toUpperCase()
      );
      expect(await connect(client)).toBe(0);
    });

    it('requires a request ID', async () => {
      client.setArgv('connect', 'requests', 'inspect');

      const exitCode = await connect(client);

      expect(exitCode).toBe(2);
      expect(client.stderr.getFullOutput()).toContain('Missing request ID');
    });
  });

  describe('create', () => {
    async function writeManifest(contents: string = JSON.stringify(MANIFEST)) {
      const path = join(client.cwd, 'manifest.json');
      await writeFile(path, contents);
      return '@manifest.json';
    }

    it('submits a team-level request from a manifest file', async () => {
      const manifest = await writeManifest();
      let body: Record<string, unknown> = {};
      client.scenario.post('/v1/connect/connector-drafts', (req, res) => {
        body = req.body;
        res.status(201).json({
          draft: fakeRequest({ name: 'support-bot', project: undefined }),
        });
      });
      client.setArgv(
        'connect',
        'requests',
        'create',
        '--name',
        'support-bot',
        '--data',
        manifest,
        '--no-project',
        '--reason',
        'Support triage'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      expect(body).toEqual({
        name: 'support-bot',
        configuration: JSON.stringify(MANIFEST),
        reason: 'Support triage',
      });
      const out = client.stderr.getFullOutput();
      expect(out).toContain('Requested connector support-bot');
      expect(out).toContain('Team');
      expect(out).toContain(`connect requests inspect ${REQUEST_ID}`);
    });

    it('targets a project with every system environment by default', async () => {
      const manifest = await writeManifest();
      let body: Record<string, unknown> = {};
      client.scenario.post('/v1/connect/connector-drafts', (req, res) => {
        body = req.body;
        res.status(201).json({ draft: fakeRequest() });
      });
      client.setArgv(
        'connect',
        'requests',
        'create',
        '--name',
        'linear',
        '--data',
        manifest,
        '--project',
        PROJECT_NAME
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      expect(body.project).toEqual({
        id: PROJECT_ID,
        environments: ['production', 'preview', 'development'],
      });
    });

    it('resolves custom environment slugs and passes a preview branch', async () => {
      const manifest = await writeManifest();
      const bodies: Record<string, unknown>[] = [];
      client.scenario.post('/v1/connect/connector-drafts', (req, res) => {
        bodies.push(req.body);
        res.status(201).json({ draft: fakeRequest() });
      });

      client.setArgv(
        'connect',
        'requests',
        'create',
        '--name',
        'linear',
        '--data',
        manifest,
        '--project',
        PROJECT_NAME,
        '-e',
        'production,qa'
      );
      expect(await connect(client)).toBe(0);

      client.setArgv(
        'connect',
        'requests',
        'create',
        '--name',
        'linear',
        '--data',
        manifest,
        '--project',
        PROJECT_NAME,
        '--git-branch',
        'feature-x'
      );
      expect(await connect(client)).toBe(0);

      expect(bodies[0].project).toEqual({
        id: PROJECT_ID,
        environments: ['production', 'env_qa123'],
      });
      expect(bodies[1].project).toEqual({
        id: PROJECT_ID,
        environments: ['preview'],
        branch: 'feature-x',
      });
    });

    it('reads the manifest from stdin and outputs JSON', async () => {
      let body: Record<string, unknown> = {};
      client.scenario.post('/v1/connect/connector-drafts', (req, res) => {
        body = req.body;
        res.status(201).json({ draft: fakeRequest() });
      });
      (client.stdin as unknown as { isTTY: boolean }).isTTY = false;
      client.setArgv(
        'connect',
        'requests',
        'create',
        '--name',
        'linear',
        '--data',
        '@-',
        '--no-project',
        '--json'
      );

      const exitCodePromise = connect(client);
      client.stdin.end(`${JSON.stringify(MANIFEST, null, 2)}\n`);
      const exitCode = await exitCodePromise;

      expect(exitCode).toBe(0);
      expect(body.configuration).toBe(JSON.stringify(MANIFEST));
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.outcome).toBe('created');
      expect(json.connectorRequest.id).toBe(REQUEST_ID);
      expect(json.next[0].command).toContain(
        `connect requests inspect ${REQUEST_ID}`
      );
    });

    it('explains where secrets go when the API finds a credential', async () => {
      const manifest = await writeManifest();
      client.scenario.post('/v1/connect/connector-drafts', (_req, res) => {
        res.status(400).json({
          error: {
            code: 'credentials_in_draft',
            message:
              'Enter credentials as write-only secrets, not in the configuration.',
          },
        });
      });
      client.setArgv(
        'connect',
        'requests',
        'create',
        '--name',
        'linear',
        '--data',
        manifest,
        '--no-project'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'https://vercel.com/schemas/connect/create-request/v1'
      );
    });

    it('does not retry a failed submit', async () => {
      const manifest = await writeManifest();
      let calls = 0;
      client.scenario.post('/v1/connect/connector-drafts', (_req, res) => {
        calls++;
        res.status(500).json({
          error: { code: 'internal_error', message: 'Something went wrong.' },
        });
      });
      client.setArgv(
        'connect',
        'requests',
        'create',
        '--name',
        'linear',
        '--data',
        manifest,
        '--no-project'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      expect(calls).toBe(1);
    });

    it('targets the linked project by default', async () => {
      await setupLinkedProject();
      const manifest = await writeManifest();
      let body: Record<string, unknown> = {};
      client.scenario.post('/v1/connect/connector-drafts', (req, res) => {
        body = req.body;
        res.status(201).json({ draft: fakeRequest() });
      });
      client.setArgv(
        'connect',
        'requests',
        'create',
        '--name',
        'linear',
        '--data',
        manifest
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      expect(body.project).toEqual({
        id: PROJECT_ID,
        environments: ['production', 'preview', 'development'],
      });
    });

    it('rejects a link file with unsafe IDs', async () => {
      await mkdirp(join(client.cwd, '.vercel'));
      await writeJSON(join(client.cwd, '.vercel', 'project.json'), {
        orgId: 'team_test',
        projectId: '../../v1/user',
      });
      const manifest = await writeManifest();
      client.setArgv(
        'connect',
        'requests',
        'create',
        '--name',
        'linear',
        '--data',
        manifest
      );

      expect(await connect(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'The project link in .vercel is not valid'
      );
    });

    it('never detects services in the checkout from a service directory', async () => {
      // From a service subdirectory, `getLinkedProject` would resolve the
      // project root by detecting services, which can load builders from the
      // checkout. The request reads only the link file in the current
      // directory instead.
      const root = client.cwd;
      await setupLinkedProject();
      await writeJSON(join(root, 'vercel.json'), {
        experimentalServices: { web: { entrypoint: 'web/index.js' } },
      });
      await mkdirp(join(root, 'web'));
      await writeFile(join(root, 'web', 'index.js'), '');
      client.cwd = join(root, 'web');
      const detect = await import(
        '../../../../src/util/projects/detect-services'
      );
      const spy = vi.spyOn(detect, 'tryDetectServices');
      await writeFile(
        join(client.cwd, 'manifest.json'),
        JSON.stringify(MANIFEST)
      );
      client.setArgv(
        'connect',
        'requests',
        'create',
        '--name',
        'linear',
        '--data',
        '@manifest.json'
      );

      const exitCode = await connect(client);

      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
      expect(exitCode).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        'No project is linked in this directory'
      );
    });

    it('lets VERCEL_ORG_ID outrank the directory link for agents', async () => {
      await setupLinkedProject();
      const other = useTeam('team_other');
      process.env.VERCEL_ORG_ID = other.id;
      try {
        const manifest = await writeManifest();
        let posted = 0;
        client.scenario.post('/v1/connect/connector-drafts', (req, res) => {
          posted++;
          expect(req.query.teamId).toBe(other.id);
          res.status(201).json({ draft: fakeRequest({ project: undefined }) });
        });

        // An agent run ignores the saved team and starts with none chosen.
        client.ignoresSavedTeam = true;
        client.config.currentTeam = TEAM_NOT_CHOSEN;
        client.setArgv(
          'connect',
          'requests',
          'create',
          '--name',
          'linear',
          '--data',
          manifest,
          '--no-project'
        );
        expect(await connect(client)).toBe(0);
        expect(posted).toBe(1);

        client.config.currentTeam = TEAM_NOT_CHOSEN;
        client.setArgv(
          'connect',
          'requests',
          'create',
          '--name',
          'linear',
          '--data',
          manifest
        );
        expect(await connect(client)).toBe(1);
        expect(posted).toBe(1);
        expect(client.stderr.getFullOutput()).toContain(
          'The linked project belongs to a different team'
        );
      } finally {
        delete process.env.VERCEL_ORG_ID;
        client.ignoresSavedTeam = false;
      }
    });

    it('asks for --project or --no-project outside a linked directory', async () => {
      const manifest = await writeManifest();
      client.setArgv(
        'connect',
        'requests',
        'create',
        '--name',
        'linear',
        '--data',
        manifest
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(2);
      const out = client.stderr.getFullOutput();
      expect(out).toContain('No project is linked in this directory');
      expect(out).toContain('--no-project');
    });

    it('accepts an inline manifest and warns about inline credentials', async () => {
      let body: Record<string, unknown> = {};
      client.scenario.post('/v1/connect/connector-drafts', (req, res) => {
        body = req.body;
        res.status(201).json({ draft: fakeRequest({ project: undefined }) });
      });
      const inline = {
        requirements: [
          {
            connect: {
              manifest: {
                create: { body: { data: { clientSecret: 'shh' } } },
              },
            },
          },
        ],
      };
      client.setArgv(
        'connect',
        'requests',
        'create',
        '--name',
        'linear',
        '--data',
        JSON.stringify(inline),
        '--no-project'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      expect(body.configuration).toBe(JSON.stringify(inline));
      const out = client.stderr.getFullOutput();
      expect(out).toContain('appears to contain a credential ("clientSecret")');
      expect(out).not.toContain('shh');
    });

    it('validates input before calling the API', async () => {
      const manifest = await writeManifest('{not json');
      const base = ['--name', 'linear', '--data', manifest];
      const cases: [string[], string][] = [
        [['--data', manifest, '--no-project'], 'Missing connector name'],
        [['--name', 'linear', '--no-project'], 'Missing manifest'],
        [[...base, '--no-project'], 'Invalid JSON for --data'],
        [
          [...base, '--no-project', '-e', 'production'],
          '--environment cannot be combined with --no-project',
        ],
        [
          [...base, '--project', ''],
          'Missing project name or ID for --project',
        ],
        [
          [...base, '--project', PROJECT_NAME, '--no-project'],
          '--project and --no-project cannot be combined',
        ],
        [
          [
            ...base,
            '--project',
            PROJECT_NAME,
            '-e',
            'production',
            '--git-branch',
            'main',
          ],
          '--git-branch only applies to preview',
        ],
      ];
      for (const [args, message] of cases) {
        client.setArgv('connect', 'requests', 'create', ...args);
        const exitCode = await connect(client);
        expect(exitCode).toBe(2);
        expect(client.stderr.getFullOutput()).toContain(message);
      }
    });
  });

  describe('approve, reject and withdraw', () => {
    it('approves the current revision', async () => {
      useRequestDetail(fakeRequest());
      let body: Record<string, unknown> = {};
      client.scenario.post(
        '/v1/connect/connector-drafts/:id/review',
        (req, res) => {
          body = req.body;
          res.json({ draft: fakeRequest({ status: 'approved' }) });
        }
      );
      client.setArgv('connect', 'requests', 'approve', REQUEST_ID);

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      expect(body).toEqual({ revision: REV_1, decision: 'approved' });
      const out = client.stderr.getFullOutput();
      expect(out).toContain('Approved connector request linear');
      expect(out).toContain('Approval creates no connector');
    });

    it('rejects with a reason and a pinned revision, as JSON', async () => {
      useRequestDetail(fakeRequest({ revision: REV_2 }));
      let body: Record<string, unknown> = {};
      client.scenario.post(
        '/v1/connect/connector-drafts/:id/review',
        (req, res) => {
          body = req.body;
          res.json({ draft: fakeRequest({ status: 'rejected' }) });
        }
      );
      client.setArgv(
        'connect',
        'requests',
        'reject',
        REQUEST_ID,
        '--reason',
        'Use the shared connector',
        '--revision',
        REV_2,
        '--json'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      expect(body).toEqual({
        revision: REV_2,
        decision: 'rejected',
        reason: 'Use the shared connector',
      });
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.outcome).toBe('rejected');
      expect(json.connectorRequest.status).toBe('rejected');
    });

    it('explains a change that lands while the command runs', async () => {
      useRequestDetail(fakeRequest());
      client.scenario.post(
        '/v1/connect/connector-drafts/:id/review',
        (_req, res) => {
          res.status(409).json({
            error: { code: 'draft_changed', message: 'Reload the draft.' },
          });
        }
      );
      client.setArgv('connect', 'requests', 'approve', REQUEST_ID);

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      const out = client.stderr.getFullOutput();
      expect(out).toContain('The request changed while this command ran');
      expect(out).not.toContain('Reload the draft');
    });

    it('expands a revision prefix to the current revision', async () => {
      useRequestDetail(fakeRequest());
      let body: Record<string, unknown> = {};
      client.scenario.post(
        '/v1/connect/connector-drafts/:id/review',
        (req, res) => {
          body = req.body;
          res.json({ draft: fakeRequest({ status: 'approved' }) });
        }
      );
      client.setArgv(
        'connect',
        'requests',
        'approve',
        REQUEST_ID,
        '--revision',
        'sha256:11111111'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      expect(body.revision).toBe(REV_1);
    });

    it('stops before posting when a revision prefix no longer matches', async () => {
      useRequestDetail(fakeRequest());
      let posted = false;
      client.scenario.post(
        '/v1/connect/connector-drafts/:id/review',
        (_req, res) => {
          posted = true;
          res.json({ draft: fakeRequest() });
        }
      );
      client.setArgv(
        'connect',
        'requests',
        'approve',
        REQUEST_ID,
        '--revision',
        '222222'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      expect(posted).toBe(false);
      expect(client.stderr.getFullOutput()).toContain(
        'The request changed since revision 222222'
      );
    });

    it.each([
      'pending',
      'approved',
    ])('stops on a stale full revision for a %s request', async status => {
      useRequestDetail(fakeRequest({ status, revision: REV_2 }));
      let posted = false;
      client.scenario.post(
        '/v1/connect/connector-drafts/:id/review',
        (_req, res) => {
          posted = true;
          res.json({ draft: fakeRequest() });
        }
      );
      client.setArgv(
        'connect',
        'requests',
        'approve',
        REQUEST_ID,
        '--revision',
        REV_1,
        '--json'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      expect(posted).toBe(false);
      expect(client.stdout.getFullOutput()).not.toContain('unchanged');
      expect(client.stderr.getFullOutput()).toContain(
        'The request changed since revision'
      );
    });

    it('rejects a malformed revision', async () => {
      useRequestDetail(fakeRequest());
      client.setArgv(
        'connect',
        'requests',
        'approve',
        REQUEST_ID,
        '--revision',
        'rev_1'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(2);
      expect(client.stderr.getFullOutput()).toContain('Invalid revision');
    });

    it.each([
      ['approve', 'rejected', 'Only pending requests can be approved'],
      ['withdraw', 'approved', 'Only pending requests can be withdrawn'],
      [
        'reject',
        'provisioned',
        'Only pending or approved requests can be rejected',
      ],
    ])('names the status when %s is not allowed on a %s request', async (action, status, message) => {
      useRequestDetail(fakeRequest({ status }), {
        review: true,
        withdraw: true,
      });
      let posted = false;
      client.scenario.post(
        '/v1/connect/connector-drafts/:id/:action',
        (_req, res) => {
          posted = true;
          res.json({ draft: fakeRequest() });
        }
      );
      client.setArgv('connect', 'requests', action, REQUEST_ID);

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      expect(posted).toBe(false);
      expect(client.stderr.getFullOutput()).toContain(
        `${message}; linear is ${status}.`
      );
    });

    it('allows rejecting an approved request', async () => {
      useRequestDetail(fakeRequest({ status: 'approved' }));
      client.scenario.post(
        '/v1/connect/connector-drafts/:id/review',
        (_req, res) => {
          res.json({ draft: fakeRequest({ status: 'rejected' }) });
        }
      );
      client.setArgv('connect', 'requests', 'reject', REQUEST_ID);

      expect(await connect(client)).toBe(0);
    });

    it('explains that the CLI cannot review your own request', async () => {
      useRequestDetail(fakeRequest({ createdBy: USER_ID }), {
        review: false,
        withdraw: true,
      });
      client.setArgv('connect', 'requests', 'approve', REQUEST_ID);

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        "You can't review a request you created or last edited from the CLI"
      );
    });

    it('explains missing review permission', async () => {
      useRequestDetail(fakeRequest(), { review: false });
      client.setArgv('connect', 'requests', 'reject', REQUEST_ID);

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        "You don't have permission to review connector requests for this project"
      );
    });

    it('explains that only the requester can withdraw', async () => {
      useRequestDetail(fakeRequest(), { review: true, withdraw: false });
      client.setArgv('connect', 'requests', 'withdraw', REQUEST_ID);

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Only the person who submitted a request can withdraw it'
      );
    });

    it('maps a self_review error from the API', async () => {
      useRequestDetail(fakeRequest());
      client.scenario.post(
        '/v1/connect/connector-drafts/:id/review',
        (_req, res) => {
          res.status(403).json({
            error: {
              code: 'self_review',
              message:
                'Review your own request from a signed-in session, not an App token.',
            },
          });
        }
      );
      client.setArgv('connect', 'requests', 'approve', REQUEST_ID);

      const exitCode = await connect(client);

      expect(exitCode).toBe(1);
      const out = client.stderr.getFullOutput();
      expect(out).toContain('review it in the dashboard');
      expect(out).not.toContain('App token');
    });

    it('rejects a malformed request ID before calling the API', async () => {
      client.setArgv('connect', 'requests', 'approve', 'cdr_abc123');

      const exitCode = await connect(client);

      expect(exitCode).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        'Not a connector request ID'
      );
    });

    it('rejects a reason over 100 characters', async () => {
      client.setArgv(
        'connect',
        'requests',
        'reject',
        REQUEST_ID,
        '--reason',
        'x'.repeat(101)
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(2);
      expect(client.stderr.getFullOutput()).toContain('The reason is too long');
    });

    it('withdraws the caller’s request', async () => {
      useRequestDetail(fakeRequest(), { withdraw: true });
      let body: Record<string, unknown> = {};
      client.scenario.post(
        '/v1/connect/connector-drafts/:id/withdraw',
        (req, res) => {
          body = req.body;
          res.json({ draft: fakeRequest({ status: 'withdrawn' }) });
        }
      );
      client.setArgv('connect', 'requests', 'withdraw', REQUEST_ID);

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      expect(body).toEqual({ revision: REV_1 });
      expect(client.stderr.getFullOutput()).toContain(
        'Withdrew connector request linear'
      );
    });

    it('does not accept --reason on withdraw', async () => {
      client.setArgv(
        'connect',
        'requests',
        'withdraw',
        REQUEST_ID,
        '--reason',
        'no'
      );

      const exitCode = await connect(client);

      expect(exitCode).toBe(2);
    });

    it('is a no-op when the request already has that status', async () => {
      useRequestDetail(fakeRequest({ status: 'approved' }));
      client.setArgv('connect', 'requests', 'approve', REQUEST_ID, '--json');

      const exitCode = await connect(client);

      expect(exitCode).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput()).outcome).toBe(
        'unchanged'
      );
    });
  });

  it('tracks telemetry without recording request IDs or reasons', async () => {
    useRequestDetail(fakeRequest());
    client.scenario.post(
      '/v1/connect/connector-drafts/:id/review',
      (_req, res) => {
        res.json({ draft: fakeRequest({ status: 'rejected' }) });
      }
    );
    client.setArgv(
      'connect',
      'requests',
      'reject',
      REQUEST_ID,
      '--reason',
      'secret plans'
    );

    await connect(client);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:requests', value: 'requests' },
      { key: 'subcommand:reject', value: 'reject' },
      { key: 'argument:request', value: '[REDACTED]' },
      { key: 'option:reason', value: '[REDACTED]' },
    ]);
  });

  it('shows an error for an unknown requests subcommand', async () => {
    client.setArgv('connect', 'requests', 'frobnicate');

    const exitCode = await connect(client);

    expect(exitCode).toBe(2);
  });

  it('rejects a malformed ID on inspect', async () => {
    client.setArgv('connect', 'requests', 'inspect', 'cdr_abc123');

    expect(await connect(client)).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Not a connector request ID'
    );
  });

  it('is hidden from connect help but still runs', async () => {
    client.setArgv('connect', '--help');
    expect(await connect(client)).toBe(0);
    expect(client.stderr.getFullOutput()).not.toContain('requests');

    client.setArgv('connect', 'requests', '--help');
    expect(await connect(client)).toBe(0);
    expect(client.stderr.getFullOutput()).toContain('connect requests');
  });

  it.each([
    [['list']],
    [['inspect', REQUEST_ID]],
    [['approve', REQUEST_ID]],
    [['create', '--name', 'linear', '--data', '{}']],
  ])('finds a repository link without Git for %j', async args => {
    const gitAllowed: boolean[] = [];
    const actual = await vi.importActual<
      typeof import('../../../../src/util/link/repo')
    >('../../../../src/util/link/repo');
    vi.mocked(getRepoLink).mockImplementation((c, cwd, opts) => {
      gitAllowed.push(opts?.git ?? !c.filesystemOnlyRepoDiscovery);
      return actual.getRepoLink(c, cwd, opts);
    });
    useRequestDetail(fakeRequest());
    client.scenario.get('/v1/connect/connector-drafts', (_req, res) => {
      res.json({ drafts: [], pagination: { next: null } });
    });
    client.scenario.post(
      '/v1/connect/connector-drafts/:id/review',
      (_req, res) => {
        res.json({ draft: fakeRequest({ status: 'approved' }) });
      }
    );
    client.setArgv('connect', 'requests', ...args);

    await connect(client);

    expect(gitAllowed).not.toContain(true);
  });
});
