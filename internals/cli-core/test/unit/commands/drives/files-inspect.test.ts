import { describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import {
  SNAPSHOT,
  entry,
  fsError,
  jsonError,
  run,
  stdout,
  useDriveFsSetup,
} from './fs-fixture';

function useStat(stat: unknown) {
  const queries: Record<string, unknown>[] = [];
  client.scenario.get('/v1/drives/:name/fs/stat', (req, res) => {
    expect(req.params.name).toBe('cache');
    queries.push(req.query);
    res.json({ stat });
  });
  return queries;
}

describe('drives files inspect', () => {
  useDriveFsSetup();

  it('returns the file as JSON', async () => {
    const stat = entry('/data/report.csv');
    const queries = useStat(stat);

    expect(
      await run(
        'files',
        'inspect',
        'cache',
        'data/report.csv',
        '--snapshot',
        SNAPSHOT,
        '--json'
      )
    ).toBe(0);
    expect(JSON.parse(stdout())).toEqual({ file: stat });
    expect(queries).toEqual([
      {
        teamId: 'team_dummy',
        projectId: 'prj_drives',
        path: '/data/report.csv',
        ref: SNAPSHOT,
      },
    ]);
  });

  it('prints a detail view to stdout', async () => {
    client.stdout.isTTY = false;
    useStat(
      entry('/data/link', {
        type: 'symlink',
        size: 6,
        mode: 0o120777,
        linkTarget: 'report\u001b[31m.csv',
      })
    );

    expect(await run('files', 'inspect', 'cache', '/data/link')).toBe(0);
    const lines = stdout().trimEnd().split('\n');
    expect(lines.map(line => line.trim().split(/\s{2,}/))).toEqual([
      ['Path', '/data/link'],
      ['Drive', 'cache'],
      ['Type', 'symlink'],
      ['Size', '6B (6 bytes)'],
      ['Mode', '0777'],
      ['Modified', '2026-11-17T10:00:00.000Z'],
      ['Link target', 'report.csv'],
    ]);
  });

  it('inspects the root of a drive', async () => {
    const queries = useStat(entry('/', { type: 'dir' }));

    expect(await run('files', 'inspect', 'cache', '/', '--json')).toBe(0);
    expect(queries[0].path).toBe('/');
  });

  it('leaves the size out for a directory', async () => {
    useStat(entry('/data', { type: 'dir', size: 4096 }));

    expect(await run('files', 'inspect', 'cache', '/data')).toBe(0);
    expect(stdout()).not.toContain('Size');
  });

  it.each([
    [['cache']],
    [['cache', '/a/../b']],
    [['cache', '/a', 'b']],
    [['cache', '/a', '--snapshot', '']],
  ])('rejects %j before any request', async args => {
    const fetch = vi.spyOn(client, 'fetch');

    expect(await run('files', 'inspect', ...args, '--json')).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(jsonError().reason).toBe('invalid_arguments');
  });

  it('reports a missing file', async () => {
    client.scenario.get('/v1/drives/:name/fs/stat', (_req, res) => {
      const { status, body } = fsError(404, 'ENOENT');
      res.status(status).json(body);
    });

    expect(
      await run(
        'files',
        'inspect',
        'cache',
        '/missing',
        '--snapshot',
        SNAPSHOT,
        '--json'
      )
    ).toBe(1);
    const error = jsonError();
    expect(error.message).toBe("Couldn't find /missing in drive cache.");
    expect(error.next[0].argv).toEqual(
      expect.arrayContaining([
        'files',
        'list',
        'cache',
        '/',
        '--snapshot',
        SNAPSHOT,
      ])
    );
  });

  it('reports a missing snapshot', async () => {
    client.scenario.get('/v1/drives/:name/fs/stat', (_req, res) => {
      const { status, body } = fsError(404, 'not_found');
      res.status(status).json(body);
    });

    expect(
      await run(
        'files',
        'inspect',
        'cache',
        '/a',
        '--snapshot',
        SNAPSHOT,
        '--json'
      )
    ).toBe(1);
    expect(jsonError().message).toBe(
      `Couldn't find drive cache or its snapshot ${SNAPSHOT}.`
    );
  });
});
