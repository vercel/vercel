import { join } from 'node:path';
import { mkdirpSync, outputJsonSync } from 'fs-extra';
import { afterEach, describe, expect, it, vi } from 'vitest';
import drives from '../../../../src/commands/drives';
import { client } from '../../../mocks/client';
import { gitStarts, started } from '../../../helpers/child-process-starts';
import {
  decodeDriveFilesListCursor,
  encodeDriveFilesListCursor,
} from '../../../../src/util/drives/files-list-cursor';
import {
  SNAPSHOT,
  entry,
  fsError,
  jsonError,
  run,
  stderr,
  stdout,
  useDriveFsSetup,
} from './fs-fixture';

vi.mock('node:child_process', async importOriginal => {
  const { recordStarts } = await import(
    '../../../helpers/child-process-starts'
  );
  return recordStarts(
    await importOriginal<typeof import('node:child_process')>()
  );
});

const position = {
  cursor: 'api-page-2',
  projectId: 'prj_drives',
  teamId: 'team_dummy',
  drive: 'cache',
  path: '/data',
  recursive: true,
  snapshot: SNAPSHOT,
};

function useList(
  pages: Record<string, { entries: unknown[]; next: string | null }>
) {
  const queries: Record<string, unknown>[] = [];
  client.scenario.get('/v1/drives/:name/fs/list', (req, res) => {
    expect(req.params.name).toBe('cache');
    queries.push(req.query);
    const page = pages[String(req.query.cursor ?? '')];
    res.json({
      entries: page.entries,
      pagination: { count: page.entries.length, next: page.next },
    });
  });
  return queries;
}

describe('drives files list', () => {
  useDriveFsSetup();

  it('pages until the limit and returns a cursor after the last entry', async () => {
    const queries = useList({
      '': { entries: [entry('/data/a'), entry('/data/b')], next: 'api-page-2' },
      'api-page-2': { entries: [entry('/data/c')], next: 'api-page-3' },
    });

    expect(
      await run(
        'files',
        'list',
        'cache',
        'data/',
        '--recursive',
        '--snapshot',
        SNAPSHOT,
        '--limit',
        '3',
        '--json'
      )
    ).toBe(0);
    const result = JSON.parse(stdout());
    expect(result.files.map((file: { path: string }) => file.path)).toEqual([
      '/data/a',
      '/data/b',
      '/data/c',
    ]);
    expect(decodeDriveFilesListCursor(result.pagination.next)).toEqual({
      version: 1,
      command: 'drives files list',
      ...position,
      cursor: 'api-page-3',
    });
    expect(queries).toEqual([
      {
        teamId: 'team_dummy',
        projectId: 'prj_drives',
        path: '/data',
        recursive: 'true',
        ref: SNAPSHOT,
        limit: '3',
      },
      {
        teamId: 'team_dummy',
        projectId: 'prj_drives',
        path: '/data',
        recursive: 'true',
        ref: SNAPSHOT,
        limit: '1',
        cursor: 'api-page-2',
      },
    ]);
    expect(stderr()).toBe('');
  });

  it('continues from a cursor and inherits its filters', async () => {
    const queries = useList({
      'api-page-2': { entries: [entry('/data/c')], next: null },
    });

    expect(
      await run(
        'files',
        'ls',
        'cache',
        '/data',
        '--next',
        encodeDriveFilesListCursor(position),
        '--json'
      )
    ).toBe(0);
    expect(queries[0]).toMatchObject({
      recursive: 'true',
      ref: SNAPSHOT,
      cursor: 'api-page-2',
    });
    expect(JSON.parse(stdout()).pagination).toEqual({ next: null });
  });

  it('writes tab-separated columns with exact sizes and ISO dates when piped', async () => {
    client.stdout.isTTY = false;
    useList({
      '': {
        entries: [
          entry('/data', { type: 'dir', size: 4096 }),
          entry('/report\t\u001b[31m.csv', { size: 1536 }),
        ],
        next: null,
      },
    });

    expect(await run('files', 'list', 'cache')).toBe(0);
    expect(stdout()).toBe(
      [
        'Path\tType\tSize\tModified',
        '/data\tdir\t4096\t2026-11-17T10:00:00.000Z',
        '/report\\t.csv\tfile\t1536\t2026-11-17T10:00:00.000Z',
        '',
      ].join('\n')
    );
  });

  it('prints the next page command with the drive, path, and cursor', async () => {
    useList({ '': { entries: [entry('/a')], next: 'api-page-2' } });

    expect(await run('files', 'list', 'cache', '/', '--limit', '1')).toBe(0);
    const hint = /Next page:\n {4}(.+)\n/.exec(stderr())?.[1] ?? '';
    const [, cursor] = /--next (\S+)/.exec(hint) ?? [];
    expect(hint).toBe(
      `vercel drives files list cache / --limit 1 --next ${cursor}`
    );
    expect(decodeDriveFilesListCursor(cursor)).toMatchObject({
      cursor: 'api-page-2',
      path: '/',
      recursive: false,
      snapshot: null,
    });
  });

  describe('a path with shell text', () => {
    const platform = process.platform;
    const setPlatform = (value: string) =>
      Object.defineProperty(process, 'platform', { value });

    afterEach(() => {
      setPlatform(platform);
    });

    it('is quoted in the next page command on POSIX shells', async () => {
      setPlatform('linux');
      useList({ '': { entries: [entry('/a&calc/x')], next: 'api-page-2' } });

      expect(
        await run('files', 'list', 'cache', '/a&calc', '--limit', '1')
      ).toBe(0);
      expect(stderr()).toMatch(
        /Next page:\n {4}vercel drives files list cache '\/a&calc' --limit 1 --next \S+\n/
      );
    });

    it.each([
      '/a&calc',
      '/50%off',
      "/it's",
      '/a\u2019b',
      '/a"b',
    ])('is a placeholder in the next page command on Windows: %j', async path => {
      setPlatform('win32');
      useList({ '': { entries: [entry(`${path}/x`)], next: 'api-page-2' } });

      expect(await run('files', 'list', 'cache', path, '--limit', '1')).toBe(0);
      const hint =
        /Next page, after filling in each <PATH>:\n {4}(.+)\n/.exec(
          stderr()
        )?.[1] ?? '';
      const [, cursor] = /--next (\S+)/.exec(hint) ?? [];
      expect(hint).toBe(
        `vercel drives files list cache <PATH> --limit 1 --next ${cursor}`
      );
      expect(decodeDriveFilesListCursor(cursor)).toMatchObject({ path });
    });
  });

  it.each([
    true,
    false,
  ])('keeps the empty state on stderr with stdout TTY=%s', async isTTY => {
    client.stdout.isTTY = isTTY;
    useList({ '': { entries: [], next: null } });

    expect(await run('files', 'list', 'cache', '/empty')).toBe(0);
    expect(stdout()).toBe(isTTY ? '' : 'Path\tType\tSize\tModified\n');
    expect(stderr()).toContain('No files in /empty of drive cache.');
  });

  it('caps the limit and reports a warning', async () => {
    const queries = useList({ '': { entries: [], next: null } });

    expect(
      await run('files', 'list', 'cache', '--limit', '20000', '--json')
    ).toBe(0);
    expect(queries[0].limit).toBe('1000');
    expect(JSON.parse(stdout()).warnings).toEqual([
      {
        reason: 'limit_clamped',
        message: 'The maximum limit is 10000. Using --limit 10000.',
      },
    ]);
  });

  it.each([
    [[]],
    [['cache', '/a', 'extra']],
    [['cache.v1']],
    [['cache', '../etc']],
    [['cache', '/data/./x']],
    [['cache', '/a\u001b[31m']],
    [['cache', 'C:\\data']],
    [['cache', '--limit', '0']],
    [['cache', '--snapshot', 'snap shot']],
    [['cache', '--snapshot', 'drive_snap_tooshort']],
    [['cache', '--next', 'not-a-cursor']],
    [['other', '/data', '--next', encodeDriveFilesListCursor(position)]],
    [['cache', '/', '--next', encodeDriveFilesListCursor(position)]],
    [
      [
        'cache',
        '/data',
        '--snapshot',
        'drive_snap_B2riVzzl6kTKC9CUdgdyWz34pG8l',
        '--next',
        encodeDriveFilesListCursor(position),
      ],
    ],
  ])('rejects %j before any request', async args => {
    const fetch = vi.spyOn(client, 'fetch');

    expect(await run('files', 'list', ...args, '--json')).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(stdout()).toBe('');
    expect(jsonError().reason).toBe('invalid_arguments');
  });

  it('points to the parent directory when the path is missing', async () => {
    client.scenario.get('/v1/drives/:name/fs/list', (_req, res) => {
      const { status, body } = fsError(404, 'ENOENT');
      res.status(status).json(body);
    });

    expect(
      await run(
        'files',
        'list',
        'cache',
        '/data/missing',
        '--snapshot',
        SNAPSHOT,
        '--json'
      )
    ).toBe(1);
    const error = jsonError();
    expect(error).toMatchObject({
      reason: 'not_found',
      message: "Couldn't find /data/missing in drive cache.",
    });
    expect(error.next[0].argv).toEqual(
      expect.arrayContaining(['drives', 'files', 'list', 'cache', '/data'])
    );
    expect(stderr()).not.toContain('server-secret');
  });

  it('lists the parent of the live drive for a missing path', async () => {
    client.scenario.get('/v1/drives/:name/fs/list', (_req, res) => {
      const { status, body } = fsError(404, 'ENOENT');
      res.status(status).json(body);
    });

    expect(await run('files', 'list', 'cache', '/a/missing', '--json')).toBe(1);
    const [step] = jsonError().next;
    expect(step.argv).toEqual(
      expect.arrayContaining(['drives', 'files', 'list', 'cache', '/a'])
    );
    expect(step.argv).not.toContain('--snapshot');
  });

  it('names the project linked through --cwd in the suggestion', async () => {
    outputJsonSync(join(client.cwd, '.vercel/project.json'), {
      orgId: 'team_dummy',
      projectId: 'prj_drives',
    });
    client.scenario.get('/v1/drives/:name/fs/list', (_req, res) => {
      const { status, body } = fsError(404, 'ENOENT');
      res.status(status).json(body);
    });
    client.setArgv(
      'drives',
      'files',
      'list',
      'cache',
      '/a/missing',
      '--cwd',
      client.cwd,
      '--json'
    );

    expect(await drives(client)).toBe(1);
    const [step] = jsonError().next;
    expect(step.command).toBe(
      'vercel drives files list cache /a --project prj_drives --scope team_dummy'
    );
  });

  it('keeps the scope the user passed in the suggestion', async () => {
    client.scenario.get('/v1/drives/:name/fs/list', (_req, res) => {
      const { status, body } = fsError(404, 'not_found');
      res.status(status).json(body);
    });

    expect(
      await run(
        'files',
        'list',
        'cache',
        '--snapshot',
        SNAPSHOT,
        '--scope',
        'team_dummy',
        '--json'
      )
    ).toBe(1);
    const [step] = jsonError().next;
    expect(step.argv).toEqual(
      expect.arrayContaining(['drives', 'list', '--project', 'prj_drives'])
    );
    expect(step.argv.filter((arg: string) => arg === '--scope')).toHaveLength(
      1
    );
  });

  it('shows the rows fetched and a cursor after them when a later page fails', async () => {
    client.stdout.isTTY = false;
    client.scenario.get('/v1/drives/:name/fs/list', (req, res) => {
      if (req.query.cursor) {
        res.status(500).json({ error: { code: 'internal' } });
        return;
      }
      res.json({
        entries: [entry('/a')],
        pagination: { count: 1, next: 'api-page-2' },
      });
    });

    expect(await run('files', 'list', 'cache', '--limit', '2')).toBe(1);
    expect(stdout()).toBe(
      'Path\tType\tSize\tModified\n/a\tfile\t11\t2026-11-17T10:00:00.000Z\n'
    );
    const [, next] = /--next (\S+)/.exec(stderr()) ?? [];
    expect(decodeDriveFilesListCursor(next)?.cursor).toBe('api-page-2');
  });

  it('keeps JSON empty and reports the rows fetched when a later page fails', async () => {
    client.scenario.get('/v1/drives/:name/fs/list', (req, res) => {
      if (req.query.cursor) {
        res.status(500).json({ error: { code: 'internal' } });
        return;
      }
      res.json({
        entries: [entry('/a')],
        pagination: { count: 1, next: 'api-page-2' },
      });
    });

    expect(await run('files', 'list', 'cache', '--limit', '2', '--json')).toBe(
      1
    );
    expect(stdout()).toBe('');
    expect(jsonError().data).toMatchObject({
      rowsFetched: 1,
      pagination: { next: null },
    });
  });

  it('stops paging when a page repeats its cursor', async () => {
    let requests = 0;
    client.scenario.get('/v1/drives/:name/fs/list', (_req, res) => {
      requests++;
      res.json({ entries: [], pagination: { count: 0, next: 'same' } });
    });

    expect(await run('files', 'list', 'cache', '--json')).toBe(0);
    expect(requests).toBe(2);
    expect(JSON.parse(stdout()).pagination).toEqual({ next: null });
  });

  it('explains a team without access to drive files', async () => {
    client.scenario.get('/v1/drives/:name/fs/list', (_req, res) => {
      res.status(403).json({
        error: {
          code: 'forbidden',
          message: 'The drive filesystem API is in private beta.\u001b[31m',
        },
      });
    });

    expect(await run('files', 'list', 'cache', '--json')).toBe(1);
    expect(jsonError()).toMatchObject({
      reason: 'permission_denied',
      message:
        "Can't list / in drive cache. The Vercel API denied access to drive files for this team.",
      data: {
        httpStatus: 403,
        remoteMessage: 'The drive filesystem API is in private beta.',
      },
    });
  });

  it('says when to try again when the drive is not ready', async () => {
    const fetch = client.fetch.bind(client);
    vi.spyOn(client, 'fetch').mockImplementation((url, opts) =>
      String(url).includes('/fs/list')
        ? Promise.reject(
            Object.assign(new Error('Service Unavailable (503)'), {
              status: 503,
              serverMessage: 'Service Unavailable',
              retryAfterMs: 7000,
            })
          )
        : fetch(url, opts)
    );

    expect(await run('files', 'list', 'cache', '--json')).toBe(1);
    expect(jsonError()).toMatchObject({
      message:
        "Couldn't list / in drive cache. The drive isn't ready. Try again in 7 seconds.",
      data: { retryAfter: 7 },
    });
  });

  it('tracks the nested command with its group', async () => {
    useList({ '': { entries: [], next: null } });

    expect(await run('files', 'ls', 'cache', '--json')).toBe(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:files', value: 'files' },
      { key: 'subcommand:files:list', value: 'ls' },
      { key: 'option:project', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
      { key: 'argument:drive', value: '[REDACTED]' },
    ]);
  });

  it('asks for a snapshot when the drive does not support live reads', async () => {
    client.scenario.get('/v1/drives/:name/fs/list', (_req, res) => {
      const { status, body } = fsError(400, 'ENOTSUP');
      res.status(status).json(body);
    });

    expect(await run('files', 'list', 'cache', '--json')).toBe(1);
    const error = jsonError();
    expect(error.message).toBe(
      "Can't list / in drive cache. Live reads aren't available for this drive yet. Pass a drive snapshot with --snapshot."
    );
    expect(error.next[0]).toMatchObject({
      command: expect.stringContaining(
        'vercel drives export cache --output <FILE>'
      ),
      when: 'Download the whole drive as a tar archive. The export prints a snapshot ID to pass as --snapshot',
    });
  });

  it('reports a missing drive', async () => {
    client.scenario.get('/v1/drives/:name/fs/list', (_req, res) => {
      const { status, body } = fsError(404, 'not_found');
      res.status(status).json(body);
    });

    expect(await run('files', 'list', 'cache', '--json')).toBe(1);
    expect(jsonError()).toMatchObject({
      reason: 'not_found',
      message: "Couldn't find drive cache in app.",
    });
  });

  it('rejects an unknown files command', async () => {
    expect(await run('files', 'nope', '--json')).toBe(2);
    expect(jsonError()).toMatchObject({
      reason: 'unknown_command',
      message: 'Unknown command nope for vercel drives files.',
    });
    expect(jsonError().next[0].argv).toEqual([
      'vercel',
      'drives',
      'files',
      '--help',
    ]);
  });

  it.each([
    [['files', 'list', 'cache']],
    [['list']],
  ])('finds the project of %j without starting Git', async args => {
    mkdirpSync(join(client.cwd, '.git'));
    started.length = 0;
    client.setArgv('drives', ...args, '--json');

    expect(await drives(client)).toBe(1);
    expect(jsonError().reason).toBe('not_linked');
    expect(gitStarts()).toEqual([]);
  });
});
