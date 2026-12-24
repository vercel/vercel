import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DriveSnapshotMetadata } from '@vercel/drives';
import { outputJsonSync } from 'fs-extra';
import { join } from 'path';
import * as gitHelpers from '../../../../src/util/git-helpers';
import {
  encodeDriveListCursor,
  encodeSnapshotListCursor,
} from '../../../../src/util/drives/list-cursor';
import drives, {
  preflightSnapshotCreate,
} from '../../../../src/commands/drives';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

const projectId = 'prj_drives';
const teamId = 'team_dummy';
const snapshot: DriveSnapshotMetadata = {
  id: 'drive_snap_123',
  name: 'backup',
  driveId: 'drive_123',
  driveName: 'cache',
  projectId,
  region: 'iad1',
  sizeBytes: 512,
  maxSizeBytes: 1024,
  createdAt: 1735689600000,
};
const snapshotDeletePath = `/v1/drives/${snapshot.driveId}/snapshots/${snapshot.id}`;

function run(...args: string[]) {
  client.setArgv('drives', 'snapshot', ...args, '--project', 'app');
  return drives(client);
}

function runSnapshots(...args: string[]) {
  client.setArgv('drives', 'snapshots', ...args, '--project', 'app');
  return drives(client);
}

function useSnapshot(driveName = snapshot.driveName, value = snapshot) {
  client.scenario.get(
    `/v1/drives/${driveName}/snapshots/backup`,
    (_req, res) => {
      res.json({ snapshot: value });
    }
  );
}

function useSnapshotDelete() {
  const deleted = vi.fn();
  client.scenario.delete(snapshotDeletePath, (req, res) => {
    expect(req.query).toEqual({ projectId, teamId });
    deleted();
    res.json({ snapshot });
  });
  return deleted;
}

describe('drives snapshot', () => {
  beforeEach(() => {
    client.reset();
    client.cwd = setupTmpDir();
    client.config.currentTeam = teamId;
    for (const variable of [
      'VERCEL_ORG_ID',
      'VERCEL_PROJECT_ID',
      'NOW_ORG_ID',
      'NOW_PROJECT_ID',
    ]) {
      vi.stubEnv(variable, undefined);
    }
    useUser();
    useTeams(teamId, { failNoAccess: true, apiVersion: 1 });
    useProject({
      ...defaultProject,
      id: projectId,
      name: 'app',
      accountId: teamId,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    [],
    ['cache'],
    ['cache', 'invalid/name'],
    ['cache', 'backup', 'extra'],
  ])('rejects invalid creation arguments: %j', async (...args) => {
    const fetch = vi.spyOn(client, 'fetch');
    expect(await run(...args, '--json')).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.parse(client.stderr.getFullOutput()).reason).toBe(
      'invalid_arguments'
    );
  });

  it('rejects invalid creation arguments in startup before resolving scope', () => {
    client.setArgv(
      'drives',
      'snapshot',
      'cache',
      '--scope',
      'uncached',
      '--json'
    );
    const fetch = vi.spyOn(client, 'fetch');
    expect(preflightSnapshotCreate(client)).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      reason: 'invalid_arguments',
      message: 'Specify the drive name and the snapshot name.',
    });
  });

  it('creates a named snapshot in the selected project and returns it as JSON', async () => {
    client.scenario.post('/v1/drives/cache/snapshots', (req, res) => {
      expect(req.query).toMatchObject({ teamId });
      expect(req.body).toEqual({ name: 'backup', projectId });
      res.status(201).json({ snapshot });
    });
    expect(await run('cache', 'backup', '--json')).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      snapshot,
      outcome: 'created',
    });
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('explains why a drive with no saved data cannot be snapshotted', async () => {
    client.scenario.post('/v1/drives/cache/snapshots', (_req, res) => {
      res.status(400).json({
        error: {
          code: 'drive_not_initialized',
          message: 'No committed data.',
        },
      });
    });
    expect(await run('cache', 'backup', '--json')).toBe(1);
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      reason: 'drive_not_initialized',
      message: expect.stringContaining(
        'Mount it read-write in a sandbox first.'
      ),
    });
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    ['Drive not found.', "Couldn't find drive cache in app."],
    [
      'Not found',
      'Check that the drive exists and snapshots are available for this team.',
    ],
  ])('explains a creation 404: %s', async (message, expected) => {
    client.scenario.post('/v1/drives/cache/snapshots', (_req, res) => {
      res.status(404).json({ error: { code: 'not_found', message } });
    });
    expect(await run('cache', 'backup', '--json')).toBe(1);
    expect(JSON.parse(client.stderr.getFullOutput()).message).toContain(
      expected
    );
  });

  it('suggests a direct read of the selected snapshot after an unknown creation outcome', async () => {
    client.scenario.post('/v1/drives/cache/snapshots', (_req, res) => {
      res.status(503).json({ error: { code: 'service_unavailable' } });
    });
    expect(await run('cache', 'backup', '--json')).toBe(1);
    const error = JSON.parse(client.stderr.getFullOutput());
    expect(error.reason).toBe('unknown_outcome');
    expect(error.next[0].argv).toEqual([
      'vercel',
      'api',
      `/v1/drives/cache/snapshots/backup?projectId=${projectId}`,
      '--scope',
      teamId,
    ]);
  });

  it('creates a named snapshot on a drive named list', async () => {
    client.scenario.post('/v1/drives/list/snapshots', (req, res) => {
      expect(req.body).toEqual({ projectId, name: 'daily' });
      res
        .status(201)
        .json({ snapshot: { ...snapshot, driveName: 'list', name: 'daily' } });
    });
    expect(await run('list', 'daily', '--json')).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).snapshot).toMatchObject({
      driveName: 'list',
      name: 'daily',
    });
  });

  it.each([
    ['list', 'cache', '--limit', '1.5'],
    ['list', 'cache', '--sort-by', 'size'],
    ['list', 'cache', '--sort-order', 'up'],
    ['list', '--next', 'invalid'],
  ])('rejects invalid list options before requests: %j', async (...args) => {
    const fetch = vi.spyOn(client, 'fetch');
    expect(await runSnapshots(...args, '--json')).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps the selected drive, project, filter, and sort when fetching the next page', async () => {
    const queries: unknown[] = [];
    const recent = { ...snapshot, name: 'backup-new' };
    client.scenario.get('/v1/drives/cache/snapshots', (req, res) => {
      queries.push(req.query);
      const cursor = req.query.cursor;
      res.json({
        snapshots:
          cursor === 'next'
            ? [snapshot]
            : cursor === 'filtered'
              ? [recent]
              : [{ ...snapshot, name: 'unmatched' }],
        pagination: {
          next:
            cursor === 'next'
              ? null
              : cursor === 'filtered'
                ? 'next'
                : 'filtered',
        },
      });
    });
    expect(
      await runSnapshots(
        '--sort-by',
        'createdAt',
        'ls',
        'cache',
        '--sort-order',
        'asc',
        '--name-prefix',
        'backup',
        '-n',
        '1',
        '--json'
      )
    ).toBe(0);
    const firstOutput = client.stdout.getFullOutput();
    const firstPage = JSON.parse(firstOutput);
    expect(firstPage).toEqual({
      snapshots: [recent],
      pagination: { next: expect.any(String) },
      next: [
        {
          command: expect.any(String),
          argv: expect.arrayContaining(['--scope', teamId, '--json']),
          when: 'Next page',
        },
      ],
    });
    client.config.currentTeam = 'team_other';
    const fetch = vi.spyOn(client, 'fetch');
    client.setArgv(
      'drives',
      'snapshots',
      'list',
      'cache',
      '--next',
      firstPage.pagination.next,
      '--json'
    );
    expect(await drives(client)).toBe(0);
    expect(fetch).toHaveBeenCalledWith(
      `/v9/projects/${projectId}`,
      expect.objectContaining({ accountId: teamId })
    );
    const secondPage = JSON.parse(
      client.stdout.getFullOutput().slice(firstOutput.length)
    );
    expect(secondPage).toEqual({
      snapshots: [snapshot],
      pagination: { next: null },
    });
    const query = { projectId, teamId, sortBy: 'createdAt', sortOrder: 'asc' };
    expect(queries).toEqual([
      { ...query, limit: '1' },
      { ...query, limit: '1', cursor: 'filtered' },
      { ...query, limit: '50', cursor: 'next' },
    ]);
    expect(
      await runSnapshots(
        'list',
        'other-drive',
        '--next',
        firstPage.pagination.next,
        '--json'
      )
    ).toBe(2);
    expect(queries).toHaveLength(3);
  });

  it('rejects a different explicit team before fetching the project', async () => {
    const cursor = encodeSnapshotListCursor({
      cursor: 'next',
      projectId,
      teamId,
      driveName: 'cache',
      namePrefix: '',
      sortBy: 'name',
      sortOrder: 'desc',
    });
    client.config.currentTeam = 'team_other';
    const fetch = vi.spyOn(client, 'fetch');
    expect(
      await runSnapshots(
        'list',
        'cache',
        '--next',
        cursor,
        '--scope',
        'team_other',
        '--json'
      )
    ).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.parse(client.stderr.getFullOutput()).message).toBe(
      'Keep the same project and scope with --next.'
    );
  });

  it('generates a runnable continuation for a drive name that starts with a hyphen', async () => {
    client.scenario.get('/v1/drives/-cache/snapshots', (req, res) => {
      res.json({
        snapshots: [{ ...snapshot, driveName: '-cache' }],
        pagination: { next: req.query.cursor ? null : 'next' },
      });
    });
    client.setArgv(
      'drives',
      'snapshots',
      'list',
      '--project',
      'app',
      '--limit',
      '1',
      '--json',
      '--',
      '-cache'
    );
    expect(await drives(client)).toBe(0);
    const firstOutput = client.stdout.getFullOutput();
    const [continuation] = JSON.parse(firstOutput).next;
    expect(continuation.argv.slice(-4)).toEqual([
      '--scope',
      teamId,
      '--',
      '-cache',
    ]);
    client.setArgv(continuation.argv.slice(1));
    expect(await drives(client)).toBe(0);
    expect(
      JSON.parse(client.stdout.getFullOutput().slice(firstOutput.length))
        .pagination.next
    ).toBeNull();
  });

  it('rejects a cursor from drives list', async () => {
    const cursor = encodeDriveListCursor({
      cursor: 'previous',
      projectId,
      teamId,
      namePrefix: '',
      sortOrder: 'desc',
    });
    const fetch = vi.spyOn(client, 'fetch');
    expect(
      await runSnapshots('list', 'cache', '--next', cursor, '--json')
    ).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('requires a source drive before making any requests', async () => {
    const fetch = vi.spyOn(client, 'fetch');
    expect(await runSnapshots('fork', 'backup', 'cache-copy', '--json')).toBe(
      2
    );
    expect(JSON.parse(client.stderr.getFullOutput()).message).toBe(
      'Specify the source drive with --drive <DRIVE>.'
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('stops if the snapshot is missing from the specified drive', async () => {
    useSnapshot();
    client.scenario.get(
      '/v1/drives/workspace/snapshots/backup',
      (_req, res) => {
        res.status(404).json({
          error: { code: 'not_found', message: 'Drive snapshot not found.' },
        });
      }
    );
    const fetch = vi.spyOn(client, 'fetch');
    expect(
      await runSnapshots(
        'fork',
        'backup',
        'cache-copy',
        '--drive',
        'workspace',
        '--json'
      )
    ).toBe(1);
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      reason: 'not_found',
      message: expect.stringContaining('snapshot backup of drive workspace'),
    });
    expect(
      fetch.mock.calls
        .map(([path]) => path.split('?')[0])
        .filter(path => path.startsWith('/v1/drives'))
    ).toEqual(['/v1/drives/workspace/snapshots/backup']);
  });

  it('uses the API spelling for the selected drive and snapshot without listing drives', async () => {
    useSnapshot('cache', { ...snapshot, driveName: 'Cache', name: 'Backup' });
    client.scenario.post(
      '/v1/drives/cache/snapshots/backup/fork',
      (req, res) => {
        expect(req.path).toBe('/v1/drives/Cache/snapshots/Backup/fork');
        expect(req.query).toEqual({ projectId, teamId });
        expect(req.body).toEqual({ name: 'cache-copy' });
        res.status(201).json({ drive: { id: 'drv_copy', name: 'cache-copy' } });
      }
    );
    expect(
      await runSnapshots(
        '--drive',
        'cache',
        'fork',
        'backup',
        'cache-copy',
        '--json'
      )
    ).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).outcome).toBe('forked');
  });

  it('shows the exact target and stops when the user cancels', async () => {
    useSnapshot();
    const deleted = useSnapshotDelete();
    const confirm = vi.spyOn(client.input, 'text').mockResolvedValue('');
    expect(await runSnapshots('delete', 'backup', '--drive', 'cache')).toBe(
      130
    );
    expect(confirm).toHaveBeenCalledWith({
      message: 'To confirm, type the snapshot name "backup":',
    });
    expect(client.stderr.getFullOutput()).toContain('/app/cache/backup');
    expect(client.stderr.getFullOutput()).toContain('This cannot be undone.');
    expect(deleted).not.toHaveBeenCalled();
  });

  it('deletes the approved snapshot by drive and snapshot ID', async () => {
    useSnapshot();
    const deleted = useSnapshotDelete();
    const confirm = vi.spyOn(client.input, 'text');
    expect(
      await runSnapshots(
        'rm',
        'backup',
        '--drive',
        'cache',
        '--scope',
        teamId,
        '--confirm-name',
        'backup',
        '--json'
      )
    ).toBe(0);
    expect(deleted).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      snapshot,
      outcome: 'deleted',
    });
  });

  it('rejects deletion without a source drive before making requests', async () => {
    const fetch = vi.spyOn(client, 'fetch');
    expect(await runSnapshots('delete', 'backup', '--json')).toBe(2);
    expect(JSON.parse(client.stderr.getFullOutput()).message).toBe(
      'Specify the source drive with --drive <DRIVE>.'
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects approval without an explicit project even when the checkout is linked', async () => {
    outputJsonSync(join(client.cwd, '.vercel/project.json'), {
      orgId: teamId,
      projectId,
    });
    const fetch = vi.spyOn(client, 'fetch');
    client.setArgv(
      'drives',
      'snapshots',
      'delete',
      'backup',
      '--drive',
      'cache',
      '--scope',
      teamId,
      '--confirm-name',
      'backup',
      '--json'
    );
    expect(await drives(client)).toBe(2);
    expect(JSON.parse(client.stderr.getFullOutput()).message).toContain(
      'With --confirm-name, pass --project <PROJECT>'
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { args: ['snapshot', 'cache', 'backup'] },
    { args: ['snapshots', 'list', 'cache'] },
    { args: ['snapshots', 'fork', 'backup', 'cache-copy', '--drive', 'cache'] },
    { args: ['snapshots', 'delete', 'backup', '--drive', 'cache'] },
  ])('does not start Git when resolving the project for $args', async ({
    args,
  }) => {
    const findGitRoot = vi
      .spyOn(gitHelpers, 'getGitRootDirectory')
      .mockReturnValue(null);
    client.setArgv('drives', ...args, '--json');
    expect(await drives(client)).toBe(1);
    expect(JSON.parse(client.stderr.getFullOutput()).reason).toBe('not_linked');
    expect(findGitRoot).not.toHaveBeenCalled();
  });

  it('keeps the specified drive and resolved project in an approval continuation', async () => {
    outputJsonSync(join(client.cwd, '.vercel/project.json'), {
      orgId: teamId,
      projectId,
    });
    useSnapshot();
    const deleted = useSnapshotDelete();
    const confirm = vi.spyOn(client.input, 'text');
    client.isAgent = true;
    client.setArgv(
      'drives',
      'snapshots',
      'delete',
      'backup',
      '--drive',
      'cache',
      '--scope',
      teamId,
      '--json'
    );
    expect(await drives(client)).toBe(2);
    const error = JSON.parse(client.stderr.getFullOutput());
    expect(error.reason).toBe('confirmation_required');
    expect(error.data.effects[0]).toMatch(/in project app \(team .+\)/);
    expect(error.next[0].command).toContain('--drive cache');
    expect(error.next[0].command).toContain(`--project ${projectId}`);
    expect(error.next[0].command).toContain(
      '--confirm-name backup --effects-digest'
    );
    expect(deleted).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('does not delete a snapshot that was replaced during confirmation', async () => {
    let current = snapshot;
    client.scenario.get('/v1/drives/cache/snapshots/backup', (_req, res) => {
      res.json({ snapshot: current });
    });
    const deleted = useSnapshotDelete();
    vi.spyOn(client.input, 'text').mockImplementation(async () => {
      current = { ...snapshot, id: 'drive_snap_replacement' };
      return 'backup';
    });
    expect(await runSnapshots('delete', 'backup', '--drive', 'cache')).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      'The snapshot changed during approval.'
    );
    expect(deleted).not.toHaveBeenCalled();
  });

  it('uses the API spelling in recovery and keeps the project set by the environment', async () => {
    vi.stubEnv('VERCEL_ORG_ID', teamId);
    vi.stubEnv('VERCEL_PROJECT_ID', projectId);
    outputJsonSync(join(client.cwd, '.vercel/project.json'), {
      orgId: teamId,
      projectId: 'prj_other',
    });
    useSnapshot('cache', { ...snapshot, driveName: 'Cache', name: 'Backup' });
    client.scenario.delete(snapshotDeletePath, (req, res) => {
      expect(req.query).toEqual({ projectId, teamId });
      res.status(503).json({ error: { code: 'service_unavailable' } });
    });
    client.setArgv(
      'drives',
      'snapshots',
      'delete',
      'backup',
      '--drive',
      'cache',
      '--confirm-name',
      'backup',
      '--scope',
      teamId,
      '--cwd',
      client.cwd,
      '--json'
    );
    expect(await drives(client)).toBe(1);
    const error = JSON.parse(client.stderr.getFullOutput());
    expect(error.reason).toBe('unknown_outcome');
    expect(error.next[0].argv).toEqual([
      'vercel',
      'api',
      `/v1/drives/Cache/snapshots/Backup?projectId=${projectId}`,
      '--scope',
      teamId,
    ]);
  });
});
