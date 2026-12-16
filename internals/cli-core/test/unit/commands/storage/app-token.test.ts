import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import storage from '../../../../src/commands/storage';
import { introspectToken } from '../../../../src/util/introspect-token';
import {
  setupTmpDir,
  setupUnitFixture,
} from '../../../helpers/setup-unit-fixture';
import { useAppToken } from '../../../mocks/app-token';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import {
  BLOB_STORE_ID,
  blobStore,
  mockConnectStoreError,
  mockCreateBlobStore,
  mockDeleteBlobStore,
  mockDisconnectAllConnections,
  useStorageStores,
} from '../../../mocks/storage';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

function useStoresInTeam() {
  const listTeamIds: unknown[] = [];
  client.scenario.get('/:version/storage/stores', (req, res) => {
    listTeamIds.push(req.query.teamId);
    res.json({ stores: [blobStore()] });
  });
  return listTeamIds;
}

describe('storage with an app token that cannot read its team', () => {
  beforeEach(() => {
    useTeams('team_dummy', { failNoAccess: true });
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
  });

  it('lists the stores in the token’s team', async () => {
    const listTeamIds = useStoresInTeam();
    client.cwd = setupTmpDir();
    client.setArgv('storage', 'list', '--json');

    const exitCode = await storage(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(listTeamIds).toEqual(['team_dummy']);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.stores.map((store: { id: string }) => store.id)).toEqual([
      BLOB_STORE_ID,
    ]);
  });

  it('connects a store to the linked project', async () => {
    useStoresInTeam();
    useProject({
      ...defaultProject,
      id: 'vercel-env-ls',
      name: 'vercel-env-ls',
      accountId: 'team_dummy',
    });
    const connections: { teamId: unknown; body: unknown }[] = [];
    client.scenario.post(
      '/:version/storage/stores/:storeId/connections',
      (req, res) => {
        connections.push({ teamId: req.query.teamId, body: req.body });
        res.status(201).json({});
      }
    );
    client.cwd = setupUnitFixture('commands/env/vercel-env-ls');
    client.setArgv('storage', 'connect', 'my-blob-store', '--yes');

    const exitCode = await storage(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(connections).toHaveLength(1);
    expect(connections[0]).toMatchObject({
      teamId: 'team_dummy',
      body: { projectId: 'vercel-env-ls' },
    });
  });
});

const unreadableProjectId = 'prj_storage_app';

function refuseProjectRead() {
  client.scenario.get(`/v9/projects/${unreadableProjectId}`, (_req, res) => {
    res
      .status(403)
      .json({ error: { code: 'forbidden', message: 'Not allowed' } });
  });
}

describe('storage with an app token that cannot read its linked project', () => {
  beforeEach(() => {
    useTeams('team_dummy', { failNoAccess: true });
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    refuseProjectRead();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('creates a store in the team of the local link', async () => {
    const calls = mockCreateBlobStore({ id: 'store_new123', region: 'fra1' });
    client.cwd = setupTmpDir();
    mkdirSync(join(client.cwd, '.vercel'));
    writeFileSync(
      join(client.cwd, '.vercel', 'project.json'),
      JSON.stringify({
        orgId: 'team_dummy',
        projectId: unreadableProjectId,
        projectName: 'storage-app',
      })
    );
    client.setArgv(
      'storage',
      'create',
      'my-uploads',
      '--type',
      'blob',
      '--access',
      'private',
      '--region',
      'fra1',
      '--json'
    );

    const exitCode = await storage(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(calls).toHaveLength(1);
    expect(calls[0].query.teamId).toEqual('team_dummy');
  });

  it.each([
    ['the linked project', [] as string[]],
    ['--project <id>', ['--project', unreadableProjectId]],
  ])('connects a store to %s', async (_label, projectArgs) => {
    useStoresInTeam();
    useProject({
      ...defaultProject,
      id: unreadableProjectId,
      name: 'storage-app',
      accountId: 'team_dummy',
    });
    const connections: { teamId: unknown; body: unknown }[] = [];
    client.scenario.post(
      '/:version/storage/stores/:storeId/connections',
      (req, res) => {
        connections.push({ teamId: req.query.teamId, body: req.body });
        res.status(201).json({});
      }
    );
    client.cwd = setupTmpDir();
    if (projectArgs.length === 0) {
      mkdirSync(join(client.cwd, '.vercel'));
      writeFileSync(
        join(client.cwd, '.vercel', 'project.json'),
        JSON.stringify({
          orgId: 'team_dummy',
          projectId: unreadableProjectId,
          projectName: 'storage-app',
        })
      );
    }
    client.setArgv(
      'storage',
      'connect',
      'my-blob-store',
      ...projectArgs,
      '--yes'
    );

    const exitCode = await storage(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(connections).toEqual([
      expect.objectContaining({
        teamId: 'team_dummy',
        body: expect.objectContaining({ projectId: unreadableProjectId }),
      }),
    ]);
  });

  it('names a linked project by ID in the suggested env remove command', async () => {
    useStoresInTeam();
    mockConnectStoreError(400, {
      error: {
        code: 'bad_request',
        message:
          'This project already has an existing environment variable with name BLOB_STORE_ID in one of the chosen environments',
      },
    });
    client.cwd = setupTmpDir();
    mkdirSync(join(client.cwd, '.vercel'));
    writeFileSync(
      join(client.cwd, '.vercel', 'project.json'),
      JSON.stringify({
        orgId: 'team_dummy',
        projectId: unreadableProjectId,
        projectName: 'app;touch pwned',
      })
    );
    client.setArgv(
      'storage',
      'connect',
      'my-blob-store',
      '--environment',
      'production',
      '--yes',
      '--json'
    );

    const exitCode = await storage(client);

    expect(exitCode).toEqual(1);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.next[0].command).toContain(
      `--project ${unreadableProjectId}`
    );
    expect(payload.next[0].command).not.toContain('touch pwned');
    expect(payload.message).toContain('app;touch pwned');
  });

  it('deletes a store in the team of VERCEL_ORG_ID and VERCEL_PROJECT_ID', async () => {
    useStorageStores([blobStore()]);
    mockDisconnectAllConnections();
    const deleted = mockDeleteBlobStore();
    client.cwd = setupTmpDir();
    vi.stubEnv('VERCEL_ORG_ID', 'team_dummy');
    vi.stubEnv('VERCEL_PROJECT_ID', unreadableProjectId);
    client.setArgv('storage', 'delete', 'my-blob-store');

    const exitCodePromise = storage(client);
    await expect(client.stderr).toOutput('Delete my-blob-store?');
    client.stdin.write('y\n');

    await expect(exitCodePromise).resolves.toEqual(0);
    expect(deleted).toEqual([BLOB_STORE_ID]);
  });
});

describe('storage with a user token that cannot read the team', () => {
  beforeEach(() => {
    useUser();
    useTeams('team_dummy', { failNoAccess: true });
    client.config.currentTeam = 'team_dummy';
  });

  it('still fails to list stores', async () => {
    const listTeamIds = useStoresInTeam();
    client.cwd = setupTmpDir();
    client.setArgv('storage', 'list', '--json');

    await expect(storage(client)).rejects.toMatchObject({
      code: 'team_unauthorized',
    });
    expect(listTeamIds).toEqual([]);
  });
});
