import { join } from 'node:path';
import { outputJsonSync } from 'fs-extra';
import { describe, expect, it, vi } from 'vitest';
import drives from '../../../../src/commands/drives';
import { client } from '../../../mocks/client';
import {
  REVISION,
  fsError,
  jsonError,
  run,
  stderr,
  stdout,
  useDestination,
  useDriveFsSetup,
  useFlush,
} from './fs-fixture';

// A 429 without a usable Retry-After waits a second before the change is
// sent again.
vi.mock('../../../../src/util/sleep', () => ({ default: async () => {} }));

function useRename(
  respond: (attempt: number) => { status: number; body: unknown } = () => ({
    status: 200,
    body: {},
  })
) {
  const renames: { query: unknown; body: unknown }[] = [];
  client.scenario.post('/v1/drives/:name/fs/rename', (req, res) => {
    expect(req.params.name).toBe('cache');
    renames.push({ query: req.query, body: req.body });
    const { status, body } = respond(renames.length);
    if (status === 429) res.set('retry-after', '0');
    res.status(status).json(body);
  });
  return renames;
}

function rename(...args: string[]) {
  return run('files', 'rename', 'cache', ...args);
}

describe('drives files rename', () => {
  useDriveFsSetup();
  const check = useDestination();

  it('renames a path, flushes the drive, and returns its revision as JSON', async () => {
    const renames = useRename();
    const flushes = useFlush();

    expect(
      await rename(
        'data/draft.csv',
        '/data/report.csv',
        '--if-revision',
        'flush_previous',
        '--json'
      )
    ).toBe(0);
    expect(renames).toEqual([
      {
        query: { teamId: 'team_dummy', projectId: 'prj_drives' },
        body: {
          from: '/data/draft.csv',
          to: '/data/report.csv',
          ifRevision: 'flush_previous',
        },
      },
    ]);
    expect(flushes).toHaveLength(1);
    expect(JSON.parse(stdout())).toEqual({
      file: { drive: 'cache', from: '/data/draft.csv', to: '/data/report.csv' },
      replaced: false,
      flushed: true,
      revision: REVISION,
      outcome: 'renamed',
    });
  });

  it('renames without a prompt and prints a receipt', async () => {
    client.stdout.isTTY = false;
    useRename();
    useFlush();
    const confirm = vi.spyOn(client.input, 'confirm');

    expect(await rename('/data/draft.csv', '/data/report.csv')).toBe(0);
    expect(confirm).not.toHaveBeenCalled();
    expect(stdout()).toBe(`${REVISION}\n`);
    expect(stderr()).toMatch(/Renamed\s+\/data\/report\.csv/);
    expect(stderr()).toMatch(/From\s+\/data\/draft\.csv/);
  });

  it('leaves the rename pending with --no-flush', async () => {
    const renames = useRename();
    const flushes = useFlush();

    expect(await rename('/a', '/b', '--no-flush', '--json')).toBe(0);
    expect(renames).toHaveLength(1);
    expect(flushes).toEqual([]);
    expect(JSON.parse(stdout())).toMatchObject({
      flushed: false,
      revision: null,
    });
  });

  it.each([
    [['/a']],
    [['/a', '/b', '/c']],
    [['/', '/b']],
    [['/a', '/']],
    [['/a', '/a/b']],
    [['/a', 'a/']],
    [['/a/../b', '/c']],
    [['/a', '/b\u001b[31m']],
    [['/a', '/b', '--if-revision', '']],
  ])('rejects %j before any request', async args => {
    const fetch = vi.spyOn(client, 'fetch');

    expect(await rename(...args, '--json')).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(jsonError().reason).toBe('invalid_arguments');
  });

  it('allows a new path that only starts with the same name', async () => {
    const renames = useRename();
    useFlush();

    expect(await rename('/a', '/ab', '--json')).toBe(0);
    expect(renames).toHaveLength(1);
  });

  it('reports a missing source', async () => {
    useRename(() => fsError(404, 'ENOENT'));

    expect(await rename('/data/draft.csv', '/b', '--json')).toBe(1);
    const error = jsonError();
    expect(error.message).toBe("Couldn't find /data/draft.csv in drive cache.");
    expect(error.next[0].argv).toEqual(
      expect.arrayContaining(['files', 'list', 'cache', '/data'])
    );
  });

  it.each([
    ['ENOTEMPTY', "The destination is a directory that isn't empty."],
    ['EISDIR', 'The destination is a directory.'],
    ['EEXIST', 'The destination already exists.'],
  ])('reports %s', async (code, cause) => {
    useRename(() => fsError(409, code));

    expect(await rename('/a', '/b', '--json')).toBe(1);
    const error = jsonError();
    expect(error.message).toBe(
      `Can't rename /a to /b in drive cache. ${cause}`
    );
    expect(error.next).toEqual([]);
  });

  it('does not send the rename again after a 502', async () => {
    const renames = useRename(() => fsError(502, 'bad_gateway'));

    expect(await rename('/a', '/b', '--json')).toBe(1);
    expect(renames).toHaveLength(1);
    expect(jsonError().reason).toBe('unknown_outcome');
  });

  it('sends the rename again after a 429', async () => {
    const renames = useRename(attempt =>
      attempt === 1 ? fsError(429, 'rate_limited') : { status: 200, body: {} }
    );
    useFlush();

    expect(await rename('/a', '/b', '--json')).toBe(0);
    expect(renames).toHaveLength(2);
  });

  it('reports a rename whose flush failed as pending', async () => {
    useRename();
    client.scenario.post('/v1/drives/:name/fs/flush', (_req, res) => {
      const { status, body } = fsError(403, 'forbidden');
      res.status(status).json(body);
    });

    expect(await rename('/a', '/b', '--json')).toBe(1);
    expect(jsonError()).toMatchObject({
      reason: 'permission_denied',
      data: { outcome: 'renamed', flushed: false },
    });
    expect(jsonError().next).toEqual([]);
  });

  it('checks the new path and refuses to replace a file', async () => {
    check.destination = 'exists';
    const renames = useRename();

    expect(await rename('/a', '/data/report.csv', '--no-flush', '--json')).toBe(
      1
    );
    expect(check.paths).toEqual(['/data/report.csv']);
    expect(renames).toEqual([]);
    const error = jsonError();
    expect(error).toMatchObject({
      reason: 'conflict',
      message:
        "Can't rename to /data/report.csv in drive cache. A file or directory already exists there.",
    });
    expect(error.next[0].argv).toEqual(
      expect.arrayContaining([
        'files',
        'rename',
        'cache',
        '/a',
        '/data/report.csv',
        '--no-flush',
        '--force',
      ])
    );
  });

  it('names the project linked through --cwd in the replace suggestion', async () => {
    check.destination = 'exists';
    useRename();
    outputJsonSync(join(client.cwd, '.vercel/project.json'), {
      orgId: 'team_dummy',
      projectId: 'prj_drives',
    });
    client.setArgv(
      'drives',
      'files',
      'rename',
      'cache',
      '/data/draft.csv',
      '/data/report.csv',
      '--cwd',
      client.cwd,
      '--json'
    );

    expect(await drives(client)).toBe(1);
    expect(jsonError().next[0].command).toBe(
      'vercel drives files rename cache /data/draft.csv /data/report.csv --force --project prj_drives --scope team_dummy'
    );
  });

  it('replaces a file with --force', async () => {
    check.destination = 'exists';
    const renames = useRename();
    useFlush();

    expect(await rename('/a', '/b', '--force')).toBe(0);
    expect(renames).toHaveLength(1);
    expect(stderr()).toMatch(/Replaced\s+the existing file/);
  });

  it('renames without a warning when nothing is at the new path', async () => {
    useRename();
    useFlush();

    expect(await rename('/a', '/b', '--json')).toBe(0);
    expect(JSON.parse(stdout())).not.toHaveProperty('warnings');
    expect(stderr()).toBe('');
  });

  it('renames with a warning when live reads are not available', async () => {
    check.destination = 'unsupported';
    const renames = useRename();
    useFlush();

    expect(await rename('/a', '/b', '--json')).toBe(0);
    expect(renames).toHaveLength(1);
    const result = JSON.parse(stdout());
    expect(result.replaced).toBeNull();
    expect(result.warnings).toEqual([
      expect.objectContaining({ reason: 'replace_unchecked' }),
    ]);
  });

  it('prints the warning in human output', async () => {
    check.destination = 'unsupported';
    useRename();
    useFlush();

    expect(await rename('/a', '/b')).toBe(0);
    expect(stderr()).toContain('A file there will be replaced.');
  });

  it('replaces a directory with --force', async () => {
    check.destination = 'directory';
    const renames = useRename();
    useFlush();

    expect(await rename('/a', '/b', '--force', '--json')).toBe(0);
    expect(renames).toHaveLength(1);
    expect(JSON.parse(stdout()).replaced).toBe(true);
  });

  it('refuses the same old and new path before any request', async () => {
    const fetch = vi.spyOn(client, 'fetch');

    expect(await rename('/data/a', 'data/a/', '--json')).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(jsonError().message).toBe(
      'The new path is the same as the old one.'
    );
  });
});
