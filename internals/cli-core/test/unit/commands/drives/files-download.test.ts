import {
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { outputJsonSync } from 'fs-extra';
import { describe, expect, it, vi } from 'vitest';
import drives from '../../../../src/commands/drives';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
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

const CONTENT = Buffer.from('id,total\n1,\u001b[31m42\n', 'utf8');

function useRead(body: Buffer = CONTENT) {
  const queries: Record<string, unknown>[] = [];
  client.scenario.get('/v1/drives/:name/fs/read', (req, res) => {
    expect(req.params.name).toBe('cache');
    queries.push(req.query);
    res.set('etag', '"v1"').type('application/octet-stream').send(body);
  });
  return queries;
}

describe('drives files download', () => {
  useDriveFsSetup();

  it('writes the exact bytes to a redirected stdout', async () => {
    client.stdout.isTTY = false;
    const queries = useRead();

    expect(
      await run(
        'files',
        'download',
        'cache',
        '/data/report.csv',
        '--snapshot',
        SNAPSHOT
      )
    ).toBe(0);
    expect(stdout()).toBe(CONTENT.toString());
    expect(queries).toEqual([
      {
        teamId: 'team_dummy',
        projectId: 'prj_drives',
        path: '/data/report.csv',
        ref: SNAPSHOT,
      },
    ]);
  });

  it('escapes control characters on a terminal', async () => {
    useRead();

    expect(await run('files', 'download', 'cache', '/data/report.csv')).toBe(0);
    expect(stdout()).toBe('id,total\n1,\\u001b[31m42\n');
  });

  it('writes raw bytes to a terminal with --output -', async () => {
    useRead();

    expect(
      await run('files', 'download', 'cache', '/data/report.csv', '-o', '-')
    ).toBe(0);
    expect(stdout()).toBe(CONTENT.toString());
  });

  it('saves to a file and reports it as JSON', async () => {
    useRead();

    expect(
      await run(
        'files',
        'download',
        'cache',
        '/data/report.csv',
        '--output',
        'out.csv',
        '--json'
      )
    ).toBe(0);
    const path = join(client.cwd, 'out.csv');
    expect(readFileSync(path)).toEqual(CONTENT);
    expect(JSON.parse(stdout())).toEqual({
      file: {
        drive: 'cache',
        path: '/data/report.csv',
        snapshot: null,
        size: CONTENT.length,
        etag: '"v1"',
      },
      output: path,
      replaced: false,
      outcome: 'downloaded',
    });
    expect(readdirSync(client.cwd)).toEqual(['out.csv']);
  });

  it('saves into a directory under the file name', async () => {
    client.stdout.isTTY = false;
    mkdirSync(join(client.cwd, 'out'));
    useRead();

    expect(
      await run('files', 'download', 'cache', '/data/report.csv', '-o', 'out')
    ).toBe(0);
    const path = join(client.cwd, 'out', 'report.csv');
    expect(readFileSync(path)).toEqual(CONTENT);
    expect(stdout()).toBe(`${path}\n`);
    expect(stderr()).toContain('Downloaded');
  });

  it('refuses to replace a file without --force, before downloading', async () => {
    writeFileSync(join(client.cwd, 'out.csv'), 'keep');
    const queries = useRead();

    expect(
      await run(
        'files',
        'download',
        'cache',
        '/data/report.csv',
        '-o',
        'out.csv',
        '--json'
      )
    ).toBe(1);
    expect(queries).toEqual([]);
    const error = jsonError();
    expect(error).toMatchObject({
      reason: 'conflict',
      message: "Can't save to out.csv. The file already exists.",
    });
    expect(error.next[0].argv).toEqual(
      expect.arrayContaining([
        '--output',
        join(client.cwd, 'out.csv'),
        '--force',
      ])
    );
    expect(readFileSync(join(client.cwd, 'out.csv'), 'utf8')).toBe('keep');
  });

  it('names the project linked through --cwd when the file already exists', async () => {
    const shell = client.cwd;
    outputJsonSync(join(shell, '.vercel/project.json'), {
      orgId: 'team_other',
      projectId: 'prj_other',
    });
    const site = join(shell, 'site');
    mkdirSync(site);
    outputJsonSync(join(site, '.vercel/project.json'), {
      orgId: 'team_dummy',
      projectId: 'prj_drives',
    });
    writeFileSync(join(site, 'report.csv'), 'keep');
    const queries = useRead();
    client.cwd = site;
    client.setArgv(
      'drives',
      'files',
      'download',
      'cache',
      '/data/report.csv',
      '-o',
      'report.csv',
      '--cwd',
      site,
      '--json'
    );

    expect(await drives(client)).toBe(1);
    expect(queries).toEqual([]);
    const error = jsonError();
    expect(error.reason).toBe('conflict');
    expect(error.next[0].argv).toEqual([
      'vercel',
      'drives',
      'files',
      'download',
      'cache',
      '/data/report.csv',
      '--output',
      join(site, 'report.csv'),
      '--force',
      '--project',
      'prj_drives',
      '--scope',
      'team_dummy',
    ]);
    expect(readFileSync(join(site, 'report.csv'), 'utf8')).toBe('keep');
  });

  it('names the project linked through --cwd when a file appears during the download', async () => {
    outputJsonSync(join(client.cwd, '.vercel/project.json'), {
      orgId: 'team_dummy',
      projectId: 'prj_drives',
    });
    client.scenario.get('/v1/drives/:name/fs/read', (_req, res) => {
      writeFileSync(join(client.cwd, 'out.csv'), 'keep');
      res.type('application/octet-stream').send(CONTENT);
    });
    client.setArgv(
      'drives',
      'files',
      'download',
      'cache',
      '/data/report.csv',
      '-o',
      'out.csv',
      '--cwd',
      client.cwd,
      '--json'
    );

    expect(await drives(client)).toBe(1);
    const error = jsonError();
    expect(error.reason).toBe('conflict');
    expect(error.next[0].argv).toEqual([
      'vercel',
      'drives',
      'files',
      'download',
      'cache',
      '/data/report.csv',
      '--output',
      join(client.cwd, 'out.csv'),
      '--force',
      '--project',
      'prj_drives',
      '--scope',
      'team_dummy',
    ]);
    expect(readFileSync(join(client.cwd, 'out.csv'), 'utf8')).toBe('keep');
  });

  it('replaces a file with --force', async () => {
    writeFileSync(join(client.cwd, 'out.csv'), 'old');
    useRead();

    expect(
      await run(
        'files',
        'download',
        'cache',
        '/data/report.csv',
        '-o',
        'out.csv',
        '--force'
      )
    ).toBe(0);
    expect(readFileSync(join(client.cwd, 'out.csv'))).toEqual(CONTENT);
    expect(stderr()).toMatch(/Replaced\s+the existing file/);
  });

  it('does not write through a symbolic link to a directory outside the working directory', async () => {
    const outside = setupTmpDir();
    symlinkSync(outside, join(client.cwd, 'linked'));
    const queries = useRead();

    expect(
      await run(
        'files',
        'download',
        'cache',
        '/data/report.csv',
        '-o',
        'linked/out.csv',
        '--json'
      )
    ).toBe(1);
    expect(jsonError().reason).toBe('unsafe_write_path');
    expect(readdirSync(outside)).toEqual([]);
    expect(queries).toEqual([]);
  });

  it('leaves no file behind when the download stops', async () => {
    client.scenario.get('/v1/drives/:name/fs/read', (_req, res) => {
      res.type('application/octet-stream').write('partial');
      setTimeout(() => res.socket?.destroy(), 10);
    });

    expect(
      await run(
        'files',
        'download',
        'cache',
        '/data/report.csv',
        '-o',
        'out.csv',
        '--json'
      )
    ).toBe(1);
    expect(jsonError().reason).toBe('network_error');
    expect(readdirSync(client.cwd)).toEqual([]);
  });

  it('sends --snapshot as the ref and redacts values in telemetry', async () => {
    const queries = useRead();

    expect(
      await run(
        'files',
        'download',
        'cache',
        '/data/report.csv',
        '--snapshot',
        SNAPSHOT,
        '-o',
        'out.csv'
      )
    ).toBe(0);
    expect(queries[0].ref).toBe(SNAPSHOT);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:files', value: 'files' },
      { key: 'subcommand:files:download', value: 'download' },
      { key: 'option:project', value: '[REDACTED]' },
      { key: 'option:snapshot', value: '[REDACTED]' },
      { key: 'option:output', value: '[REDACTED]' },
      { key: 'argument:drive', value: '[REDACTED]' },
      { key: 'argument:path', value: '[REDACTED]' },
    ]);
  });

  it('does not replace a file through a symbolic link', async () => {
    writeFileSync(join(client.cwd, 'target.csv'), 'keep');
    symlinkSync(join(client.cwd, 'target.csv'), join(client.cwd, 'out.csv'));
    useRead();

    expect(
      await run(
        'files',
        'download',
        'cache',
        '/data/report.csv',
        '-o',
        'out.csv',
        '--force',
        '--json'
      )
    ).toBe(1);
    expect(jsonError().reason).toBe('unsafe_write_path');
    expect(readFileSync(join(client.cwd, 'target.csv'), 'utf8')).toBe('keep');
  });

  it('reports a missing local directory', async () => {
    const queries = useRead();

    expect(
      await run(
        'files',
        'download',
        'cache',
        '/data/report.csv',
        '-o',
        'missing/out.csv',
        '--json'
      )
    ).toBe(1);
    expect(jsonError()).toMatchObject({
      reason: 'write_failed',
      message: `Failed to save to ${join('missing', 'out.csv')}. The directory doesn't exist.`,
    });
    expect(queries).toEqual([]);
  });

  it.each([
    'EDQUOT',
    'EIO',
  ])('reports a local write that fails with %s as a failed save', async code => {
    useRead();
    saveFailure.code = code;
    try {
      expect(
        await run(
          'files',
          'download',
          'cache',
          '/data/report.csv',
          '-o',
          'out.csv',
          '--json'
        )
      ).toBe(1);
    } finally {
      saveFailure.code = undefined;
    }
    expect(jsonError()).toMatchObject({
      reason: 'write_failed',
      message: `Failed to save to out.csv (${code}).`,
    });
  });

  it.each([
    [['cache', '/a', '--json']],
    [['cache', '/a', '-o', '-', '--json']],
    [['cache', '/a', '-o', '']],
    [['cache', '/a', '--force']],
    [['cache']],
  ])('rejects %j before any request', async args => {
    const fetch = vi.spyOn(client, 'fetch');

    expect(await run('files', 'download', ...args)).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(stdout()).toBe('');
  });

  it('points to export for a directory', async () => {
    client.scenario.get('/v1/drives/:name/fs/read', (_req, res) => {
      const { status, body } = fsError(400, 'EISDIR');
      res.status(status).json(body);
    });

    expect(
      await run('files', 'download', 'cache', '/data', '-o', 'x', '--json')
    ).toBe(1);
    const error = jsonError();
    expect(error.message).toBe(
      "Can't download /data in drive cache. It's a directory."
    );
    expect(error.next[0].argv).toEqual(
      expect.arrayContaining(['drives', 'export', 'cache', '/data'])
    );
  });
});
