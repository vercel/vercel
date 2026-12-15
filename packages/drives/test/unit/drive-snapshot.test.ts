import { WORKFLOW_DESERIALIZE, WORKFLOW_SERIALIZE } from '@workflow/serde';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const isNode20 = process.versions.node.startsWith('20.');

const credentials = {
  token: 'test-token',
  teamId: 'team_123',
  projectId: 'prj_123',
};

const drivePayload = {
  id: 'drive_123',
  name: 'workspace',
  projectId: credentials.projectId,
  region: 'iad1',
  maxSizeBytes: 1024,
  createdAt: 1,
  updatedAt: 2,
};

const snapshotPayload = {
  id: 'drive_snap_123',
  name: 'backup',
  driveId: drivePayload.id,
  driveName: drivePayload.name,
  projectId: drivePayload.projectId,
  region: drivePayload.region,
  maxSizeBytes: 1024,
  sizeBytes: 512,
  createdAt: 3,
};

describe.skipIf(isNode20)('Drive snapshots', () => {
  let Drive: typeof import('../../src/index.js').Drive;
  let DriveSnapshot: typeof import('../../src/index.js').DriveSnapshot;
  let APIError: typeof import('../../src/index.js').APIError;

  beforeAll(async () => {
    ({ Drive, DriveSnapshot, APIError } = await import('../../src/index.js'));
  });

  function mockDriveFetch() {
    return vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ drive: drivePayload }));
  }

  it('creates a named snapshot with mount fields and supports fork and delete', async () => {
    const forkPayload = {
      ...drivePayload,
      id: 'drive_fork',
      name: 'workspace-fork',
      parentDriveId: drivePayload.id,
    };
    const fetch = mockDriveFetch()
      .mockResolvedValueOnce(
        Response.json({ snapshot: snapshotPayload }, { status: 201 })
      )
      .mockResolvedValueOnce(
        Response.json({ drive: forkPayload }, { status: 201 })
      )
      .mockResolvedValueOnce(Response.json({ snapshot: snapshotPayload }));
    const drive = await Drive.get({ ...credentials, name: 'workspace', fetch });
    const signal = new AbortController().signal;

    const snapshot = await drive.snapshot({ name: 'backup', signal });
    const fork = await snapshot.fork({ name: 'workspace-fork', signal });
    await snapshot.delete({ signal });

    expect(snapshot).toBeInstanceOf(DriveSnapshot);
    expect(snapshot).toMatchObject({
      snapshotId: snapshotPayload.id,
      name: 'backup',
      drive: 'workspace',
      snapshot: 'backup',
      mode: 'snapshot',
      sizeBytes: 512,
      createdAt: new Date(3),
    });
    expect(fork).toBeInstanceOf(Drive);
    expect(fork).toMatchObject({
      driveId: 'drive_fork',
      name: 'workspace-fork',
      parentDriveId: drivePayload.id,
    });

    const [create, forkRequest, deletion] = fetch.mock.calls.slice(1);
    expect(new URL(String(create[0])).pathname).toBe(
      '/v1/drives/workspace/snapshots'
    );
    expect(create[1]).toMatchObject({ method: 'POST', signal });
    expect(JSON.parse(String(create[1]?.body))).toEqual({
      name: 'backup',
      projectId: 'prj_123',
    });
    expect(new URL(String(forkRequest[0])).pathname).toBe(
      '/v1/drives/workspace/snapshots/backup/fork'
    );
    expect(forkRequest[1]).toMatchObject({ method: 'POST', signal });
    expect(JSON.parse(String(forkRequest[1]?.body))).toEqual({
      name: 'workspace-fork',
    });
    expect(new URL(String(deletion[0])).pathname).toBe(
      `/v1/drives/${drivePayload.id}/snapshots/${snapshotPayload.id}`
    );
    expect(deletion[1]).toMatchObject({ method: 'DELETE', signal });
    for (const [url, init] of [forkRequest, deletion]) {
      expect(new URL(String(url)).searchParams.get('projectId')).toBe(
        'prj_123'
      );
      expect(new Headers(init?.headers).get('authorization')).toBe(
        'Bearer test-token'
      );
    }

    const serialized = DriveSnapshot[WORKFLOW_SERIALIZE](snapshot);
    expect(serialized).toEqual({ snapshot: snapshotPayload });
    expect(DriveSnapshot[WORKFLOW_DESERIALIZE](serialized)).toMatchObject({
      drive: 'workspace',
      snapshot: 'backup',
      mode: 'snapshot',
    });
  });

  it('paginates snapshots and keeps the initial filters', async () => {
    const fetch = mockDriveFetch()
      .mockResolvedValueOnce(
        Response.json({
          snapshots: [snapshotPayload],
          pagination: { count: 1, next: 'next-cursor' },
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          snapshots: [
            { ...snapshotPayload, id: 'drive_snap_456', name: 'next' },
          ],
          pagination: { count: 1, next: null },
        })
      );
    const drive = await Drive.get({ ...credentials, name: 'workspace', fetch });
    const result = await drive.listSnapshots({
      cursor: 'initial-cursor',
      limit: 1,
      sortBy: 'createdAt',
      sortOrder: 'desc',
    });

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.snapshots[0]).toBeInstanceOf(DriveSnapshot);
    expect((await result.toArray()).map(snapshot => snapshot.name)).toEqual([
      'backup',
      'next',
    ]);
    expect(fetch).toHaveBeenCalledTimes(3);
    for (const [request, cursor] of [
      [fetch.mock.calls[1], 'initial-cursor'],
      [fetch.mock.calls[2], 'next-cursor'],
    ] as const) {
      const url = new URL(String(request[0]));
      expect(url.pathname).toBe('/v1/drives/workspace/snapshots');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        teamId: 'team_123',
        projectId: 'prj_123',
        cursor,
        limit: '1',
        sortBy: 'createdAt',
        sortOrder: 'desc',
      });
    }
  });

  it('gets a snapshot by name and preserves a missing snapshot error', async () => {
    const fetch = mockDriveFetch()
      .mockResolvedValueOnce(Response.json({ snapshot: snapshotPayload }))
      .mockResolvedValueOnce(
        Response.json(
          { error: { code: 'not_found', message: 'Snapshot not found.' } },
          { status: 404 }
        )
      );
    const drive = await Drive.get({ ...credentials, name: 'workspace', fetch });

    const snapshot = await drive.getSnapshot({ name: 'backup' });
    expect(snapshot.snapshotId).toBe('drive_snap_123');

    const result = drive.getSnapshot({ name: 'missing' });
    await expect(result).rejects.toBeInstanceOf(APIError);
    await expect(result).rejects.toMatchObject({
      response: { status: 404 },
      json: { error: { code: 'not_found' } },
    });
    const [url, init] = fetch.mock.calls[2];
    expect(new URL(String(url)).pathname).toBe(
      '/v1/drives/workspace/snapshots/missing'
    );
    expect(init?.method).toBe('GET');
  });
});
