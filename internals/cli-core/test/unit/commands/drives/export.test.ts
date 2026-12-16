import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { outputJsonSync } from 'fs-extra';
import { describe, expect, it, vi } from 'vitest';
import drives from '../../../../src/commands/drives';
import { client } from '../../../mocks/client';
import {
  SNAPSHOT,
  fsError,
  jsonError,
  run,
  stderr,
  stdout,
  useDriveFsSetup,
} from './fs-fixture';

const saveFailure = vi.hoisted(() => ({
  code: undefined as string | undefined,
}));
vi.mock('../../../../src/util/drives/save-stream', async importOriginal => {
  const actual =
    await importOriginal<
      typeof import('../../../../src/util/drives/save-stream')
    >();
  return {
    ...actual,
    saveStream: (...args: Parameters<typeof actual.saveStream>) =>
      saveFailure.code
        ? Promise.reject(
            Object.assign(new Error('write failed'), {
              code: saveFailure.code,
            })
          )
        : actual.saveStream(...args),
  };
});

// The mock stdout keeps text, so the archive is ASCII with control bytes.
const ARCHIVE = Buffer.from([0x75, 0x73, 0x74, 0x61, 0x72, 0x00, 0x1b, 0x0d]);
const NEW_SNAPSHOT = 'drive_snap_AGzSNjSSjyApnZLo2X0Z5lkQytyw';

function useExport({ snapshot = NEW_SNAPSHOT }: { snapshot?: string } = {}) {
  const queries: Record<string, unknown>[] = [];
  client.scenario.get('/v1/drives/:name/fs/export', (req, res) => {
    expect(req.params.name).toBe('cache');
    queries.push(req.query);
    if (snapshot) res.set('drive-snapshot', snapshot);
    res.type('application/x-tar').send(ARCHIVE);
  });
  return queries;
}

describe('drives export', () => {
  useDriveFsSetup();

  it('saves the archive and returns its snapshot as JSON', async () => {
    const queries = useExport();

    expect(
      await run(
        'export',
        'cache',
        'data',
        '--since-snapshot',
        SNAPSHOT,
        '-o',
        'changes.tar',
        '--json'
      )
    ).toBe(0);
    const path = join(client.cwd, 'changes.tar');
    expect(readFileSync(path)).toEqual(ARCHIVE);
    const result = JSON.parse(stdout());
    expect(result).toMatchObject({
      export: {
        drive: 'cache',
        path: '/data',
        snapshotId: NEW_SNAPSHOT,
        sinceSnapshotId: SNAPSHOT,
        size: ARCHIVE.length,
      },
      output: path,
      outcome: 'exported',
    });
    expect(result.next[0].argv).toEqual(
      expect.arrayContaining([
        'export',
        'cache',
        '/data',
        '--since-snapshot',
        NEW_SNAPSHOT,
      ])
    );
    expect(queries).toEqual([
      {
        teamId: 'team_dummy',
        projectId: 'prj_drives',
        path: '/data',
        since: SNAPSHOT,
        format: 'tar',
      },
    ]);
    expect(stderr()).toBe('');
  });

  it('names the project linked through --cwd in the next export', async () => {
    outputJsonSync(join(client.cwd, '.vercel/project.json'), {
      orgId: 'team_dummy',
      projectId: 'prj_drives',
    });
    useExport();
    client.setArgv(
      'drives',
      'export',
      'cache',
      '-o',
      'cache.tar',
      '--cwd',
      client.cwd,
      '--json'
    );

    expect(await drives(client)).toBe(0);
    expect(JSON.parse(stdout()).next[0].command).toBe(
      `vercel drives export cache --since-snapshot ${NEW_SNAPSHOT} --output <FILE> --project prj_drives --scope team_dummy`
    );
  });

  it('names the project linked through --cwd when the file already exists', async () => {
    const shell = client.cwd;
    outputJsonSync(join(shell, '.vercel/project.json'), {
      orgId: 'team_other',
      projectId: 'prj_other',
    });
    const site = join(shell, 'site');
    outputJsonSync(join(site, '.vercel/project.json'), {
      orgId: 'team_dummy',
      projectId: 'prj_drives',
    });
    writeFileSync(join(site, 'cache.tar'), 'keep');
    const queries = useExport();
    client.cwd = site;
    client.setArgv(
      'drives',
      'export',
      'cache',
      '-o',
      'cache.tar',
      '--cwd',
      site,
      '--json'
    );

    expect(await drives(client)).toBe(1);
    expect(queries).toEqual([]);
    expect(jsonError().next[0].argv).toEqual([
      'vercel',
      'drives',
      'export',
      'cache',
      '--output',
      join(site, 'cache.tar'),
      '--force',
      '--project',
      'prj_drives',
      '--scope',
      'team_dummy',
    ]);
    expect(readFileSync(join(site, 'cache.tar'), 'utf8')).toBe('keep');
  });

  it('streams the exact bytes to a pipe and prints the snapshot on stderr', async () => {
    client.stdout.isTTY = false;
    const queries = useExport();

    expect(await run('export', 'cache')).toBe(0);
    expect(Buffer.from(stdout())).toEqual(ARCHIVE);
    expect(queries[0]).not.toHaveProperty('path');
    expect(stderr()).toMatch(
      /Snapshot\s+drive_snap_AGzSNjSSjyApnZLo2X0Z5lkQytyw/
    );
    expect(stderr()).toContain(
      'vercel drives export cache --since-snapshot drive_snap_AGzSNjSSjyApnZLo2X0Z5lkQytyw --output <FILE>'
    );
  });

  it('fails without a receipt when the reader closes the pipe early', async () => {
    client.stdout.isTTY = false;
    useExport();
    // Stands in for the process guard, which exits 0 on EPIPE.
    const guard = vi.fn();
    client.stdout.on('error', guard);
    vi.spyOn(client.stdout, '_write').mockImplementation(
      (_chunk, _encoding, callback) =>
        callback(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
    );

    expect(await run('export', 'cache')).toBe(1);
    expect(guard).not.toHaveBeenCalled();
    expect(client.stdout.listeners('error')).toContain(guard);
    client.stdout.off('error', guard);
    expect(stderr()).toContain(
      `The reader closed the archive of drive cache before it ended. Don't use snapshot ${NEW_SNAPSHOT} as --since-snapshot.`
    );
    expect(stderr()).not.toContain('Exported');
  });

  it('fails when the pipe closes while stdout still holds the end of the archive', async () => {
    client.stdout.isTTY = false;
    useExport();
    const guard = vi.fn();
    client.stdout.on('error', guard);
    vi.spyOn(client.stdout, '_write').mockImplementation(
      (_chunk, _encoding, callback) =>
        setTimeout(
          () =>
            callback(
              Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })
            ),
          20
        )
    );

    expect(await run('export', 'cache')).toBe(1);
    // Every delayed write has failed by now, so a late error would show.
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(guard).not.toHaveBeenCalled();
    expect(stderr()).toContain('The reader closed the archive of drive cache');
    client.stdout.off('error', guard);
  });

  it('passes on the reason the API gives for an unsupported export', async () => {
    client.scenario.get('/v1/drives/:name/fs/export', (_req, res) => {
      res.status(400).json({
        error: {
          code: 'ENOTSUP',
          message: 'No directory at /data in the since snapshot.',
        },
      });
    });

    expect(
      await run(
        'export',
        'cache',
        '/data',
        '--since-snapshot',
        SNAPSHOT,
        '-o',
        'x.tar',
        '--json'
      )
    ).toBe(1);
    const error = jsonError();
    expect(error).toMatchObject({
      message:
        "Can't export /data in drive cache. The Vercel API doesn't support this export.",
      data: { remoteMessage: 'No directory at /data in the since snapshot.' },
      next: [],
    });
  });

  it('says export may not be enabled when the drive is not found', async () => {
    client.scenario.get('/v1/drives/:name/fs/export', (_req, res) => {
      const { status, body } = fsError(404, 'not_found');
      res.status(status).json(body);
    });

    expect(await run('export', 'cache', '-o', 'x.tar', '--json')).toBe(1);
    expect(jsonError().message).toBe(
      "Couldn't find drive cache, or export isn't enabled for this team."
    );
  });

  it('checks the output path before taking a snapshot', async () => {
    const queries = useExport();

    expect(await run('export', 'cache', '-o', 'missing/x.tar', '--json')).toBe(
      1
    );
    expect(jsonError().reason).toBe('write_failed');
    expect(queries).toEqual([]);
  });

  it('reports a local write that fails with EDQUOT as a failed save', async () => {
    useExport();
    saveFailure.code = 'EDQUOT';
    try {
      expect(await run('export', 'cache', '-o', 'out.tar', '--json')).toBe(1);
    } finally {
      saveFailure.code = undefined;
    }
    expect(jsonError()).toMatchObject({
      reason: 'write_failed',
      message: 'Failed to save to out.tar (EDQUOT).',
    });
  });

  it('leaves no file behind when the export stops', async () => {
    client.scenario.get('/v1/drives/:name/fs/export', (_req, res) => {
      res.set('drive-snapshot', NEW_SNAPSHOT).type('application/x-tar');
      res.write('partial');
      setTimeout(() => res.socket?.destroy(), 10);
    });

    expect(await run('export', 'cache', '-o', 'out.tar', '--json')).toBe(1);
    expect(jsonError()).toMatchObject({
      reason: 'network_error',
      message: `The export of drive cache stopped before it finished. Don't use snapshot ${NEW_SNAPSHOT} as --since-snapshot.`,
    });
    expect(readdirSync(client.cwd)).toEqual([]);
  });

  it('writes the snapshot ID to stdout after saving to a file when piped', async () => {
    client.stdout.isTTY = false;
    useExport();

    expect(await run('export', 'cache', '-o', 'cache.tar')).toBe(0);
    expect(stdout()).toBe(`${NEW_SNAPSHOT}\n`);
  });

  it('saves into a directory as <drive>.tar', async () => {
    useExport();

    expect(await run('export', 'cache', '-o', '.', '--json')).toBe(0);
    expect(readFileSync(join(client.cwd, 'cache.tar'))).toEqual(ARCHIVE);
  });

  it('refuses to write an archive to a terminal without --output', async () => {
    const fetch = vi.spyOn(client, 'fetch');

    expect(await run('export', 'cache')).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(stderr()).toContain("Can't write a tar archive to a terminal.");
  });

  it('refuses to replace a file without --force, before taking a snapshot', async () => {
    writeFileSync(join(client.cwd, 'cache.tar'), 'keep');
    const queries = useExport();

    expect(await run('export', 'cache', '-o', 'cache.tar', '--json')).toBe(1);
    expect(queries).toEqual([]);
    const error = jsonError();
    expect(error.reason).toBe('conflict');
    expect(error.next[0].argv).toEqual(
      expect.arrayContaining([
        'export',
        'cache',
        '--output',
        join(client.cwd, 'cache.tar'),
        '--force',
      ])
    );
  });

  it.each([
    [['cache', '--since-snapshot', '', '-o', 'x.tar']],
    [['cache', '--since-snapshot', 'a b', '-o', 'x.tar']],
    [['cache', '/a', 'b', '-o', 'x.tar']],
    [['cache', '--json']],
    [['cache', '-o', '-', '--force']],
  ])('rejects %j before any request', async args => {
    const fetch = vi.spyOn(client, 'fetch');

    expect(await run('export', ...args)).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not retry a failed export', async () => {
    let requests = 0;
    client.scenario.get('/v1/drives/:name/fs/export', (_req, res) => {
      requests++;
      res.status(500).json({ error: { code: 'internal' } });
    });

    expect(await run('export', 'cache', '-o', 'x.tar', '--json')).toBe(1);
    expect(requests).toBe(1);
  });

  it('says to export everything again when the since snapshot is gone', async () => {
    client.scenario.get('/v1/drives/:name/fs/export', (_req, res) => {
      const { status, body } = fsError(404, 'snapshot_deleted');
      res.status(status).json(body);
    });

    expect(
      await run(
        'export',
        'cache',
        '--since-snapshot',
        SNAPSHOT,
        '-o',
        'x.tar',
        '--json'
      )
    ).toBe(1);
    const error = jsonError();
    expect(error.message).toBe(
      `Can't export the changes since snapshot ${SNAPSHOT}. It has expired or was deleted. Export again without --since-snapshot and replace your copy with that archive.`
    );
    expect(error.next[0].argv).not.toContain('--since-snapshot');
  });

  it('fails when the response has no snapshot ID', async () => {
    useExport({ snapshot: '' });

    expect(await run('export', 'cache', '-o', 'x.tar', '--json')).toBe(1);
    expect(jsonError().reason).toBe('api_error');
  });
});
