import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import {
  SNAPSHOT,
  entry,
  fsError,
  run,
  stderr,
  useDriveFsSetup,
} from './fs-fixture';

const FILE = Buffer.from('hello drive');

// Stands in for the FUSE helper: sends the requests a mount makes, writes the
// CLI's answers into the mount folder, and exits.
function fakeHelper(script: string) {
  const path = join(setupTmpDir(), 'drives-mount');
  writeFileSync(
    path,
    `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const mountpoint = process.argv[2];
const send = message => process.stdout.write(JSON.stringify(message) + '\\n');
const answers = [];
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const ask = async message => {
  send(message);
  const { value } = await lines.next();
  answers.push(JSON.parse(value));
};
const done = () => {
  writeFileSync(join(mountpoint, 'answers.json'), JSON.stringify(answers));
  process.exit(0);
};
(async () => { ${script} })();
`
  );
  chmodSync(path, 0o755);
  vi.stubEnv('VERCEL_DRIVES_MOUNT_HELPER', path);
}

function useDrive({
  readError,
  readStatus = 206,
}: {
  readError?: [number, string];
  readStatus?: number;
} = {}) {
  client.scenario.get('/v1/drives/:name/fs/list', (req, res) => {
    expect(req.query.ref).toBe(SNAPSHOT);
    const page = req.query.cursor === 'page-2' ? 2 : 1;
    res.json({
      entries: [entry(page === 1 ? '/a.txt' : '/b.txt', { size: FILE.length })],
      pagination: {
        count: 1,
        next: page === 1 && req.query.limit !== '1' ? 'page-2' : null,
      },
    });
  });
  client.scenario.get('/v1/drives/:name/fs/read', (req, res) => {
    if (readError) {
      const { status, body } = fsError(...readError);
      res.status(status).json(body);
      return;
    }
    if (readStatus === 200) {
      res.send(FILE);
      return;
    }
    const [start, end] = String(req.headers.range)
      .replace('bytes=', '')
      .split('-')
      .map(Number);
    res.status(206).send(FILE.subarray(start, end + 1));
  });
}

function mountDir() {
  mkdirSync(join(client.cwd, 'mnt'));
  return join(client.cwd, 'mnt');
}

// The fake helpers are scripts that Windows can't run.
describe.skipIf(process.platform === 'win32')('drives mount', () => {
  useDriveFsSetup();

  it('answers the helper with the snapshot listing and file bytes', async () => {
    useDrive();
    const dir = mountDir();
    fakeHelper(`
      send({ event: 'ready' });
      await ask({ id: 1, op: 'list', path: '/' });
      await ask({ id: 2, op: 'read', path: '/a.txt', offset: 6, length: 5 });
      await ask({ id: 3, op: 'read', path: '/a.txt', offset: 0, length: 0 });
      done();
    `);

    expect(await run('mount', 'cache', 'mnt', '--snapshot', SNAPSHOT)).toBe(0);

    const answers = JSON.parse(readFileSync(join(dir, 'answers.json'), 'utf8'));
    expect(answers[0]).toMatchObject({
      id: 1,
      entries: [
        { name: 'a.txt', size: FILE.length },
        { name: 'b.txt', size: FILE.length },
      ],
    });
    expect(answers[1]).toEqual({
      id: 2,
      data: Buffer.from('drive').toString('base64'),
    });
    expect(answers[2]).toEqual({ id: 3, data: '' });
    expect(stderr()).toContain(`Mounted snapshot ${SNAPSHOT} of drive cache`);
  });

  it('answers folder listings from one listing of the whole tree', async () => {
    const calls: unknown[] = [];
    client.scenario.get('/v1/drives/:name/fs/list', (req, res) => {
      calls.push(req.query);
      res.json({
        entries: [
          entry('/d', { type: 'dir' }),
          entry('/d/e', { type: 'dir' }),
          entry('/d/e/f.txt'),
          entry('/d/g.txt'),
          entry('/h.txt'),
        ],
        pagination: { count: 5, next: null },
      });
    });
    const dir = mountDir();
    fakeHelper(`
      await ask({ id: 1, op: 'list', path: '/' });
      await ask({ id: 2, op: 'list', path: '/d' });
      await ask({ id: 3, op: 'list', path: '/d/e' });
      done();
    `);

    expect(await run('mount', 'cache', 'mnt', '--snapshot', SNAPSHOT)).toBe(0);

    const answers = JSON.parse(readFileSync(join(dir, 'answers.json'), 'utf8'));
    const names = (a: { entries: { name: string }[] }) =>
      a.entries.map(e => e.name);
    expect(answers.map(names)).toEqual([
      ['d', 'h.txt'],
      ['e', 'g.txt'],
      ['f.txt'],
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ path: '/', recursive: 'true' });
  });

  it('lists a folder again when the tree has more pages than it fetches', async () => {
    const calls: { path?: string; recursive?: string }[] = [];
    client.scenario.get('/v1/drives/:name/fs/list', (req, res) => {
      calls.push(req.query);
      if (req.query.recursive !== 'true') {
        res.json({
          entries: [entry('/a', { type: 'dir' }), entry('/b', { type: 'dir' })],
          pagination: { count: 2, next: null },
        });
        return;
      }
      const page = Number(req.query.cursor ?? 0);
      res.json({
        entries:
          page === 0
            ? [
                entry('/a', { type: 'dir' }),
                entry('/a/1.txt'),
                entry('/b', { type: 'dir' }),
              ]
            : [entry(`/b/${page}.txt`)],
        pagination: { count: 1, next: String(page + 1) },
      });
    });
    const dir = mountDir();
    fakeHelper(`
      await ask({ id: 1, op: 'list', path: '/' });
      await ask({ id: 2, op: 'list', path: '/a' });
      await ask({ id: 3, op: 'list', path: '/b' });
      done();
    `);

    expect(await run('mount', 'cache', 'mnt', '--snapshot', SNAPSHOT)).toBe(0);

    const answers = JSON.parse(readFileSync(join(dir, 'answers.json'), 'utf8'));
    expect(answers[0].entries.map((e: { name: string }) => e.name)).toEqual([
      'a',
      'b',
    ]);
    expect(answers[1].entries.map((e: { name: string }) => e.name)).toEqual([
      '1.txt',
    ]);
    const listings = calls.slice(1);
    expect(
      listings.filter(c => c.path === '/' && c.recursive === 'true')
    ).toHaveLength(10);
    expect(
      listings.filter(c => c.path === '/' && c.recursive !== 'true')
    ).toHaveLength(1);
    expect(listings.filter(c => c.path === '/a')).toHaveLength(0);
    expect(listings.filter(c => c.path === '/b')).not.toHaveLength(0);
  });

  it('passes the API error code to the helper', async () => {
    useDrive({ readError: [404, 'ENOENT'] });
    const dir = mountDir();
    fakeHelper(`
      await ask({ id: 1, op: 'read', path: '/gone', offset: 0, length: 4 });
      done();
    `);

    expect(await run('mount', 'cache', 'mnt', '--snapshot', SNAPSHOT)).toBe(0);

    const answers = JSON.parse(readFileSync(join(dir, 'answers.json'), 'utf8'));
    expect(answers).toEqual([{ id: 1, errno: 'ENOENT' }]);
  });

  it('answers a read past the end of the file with no bytes', async () => {
    useDrive({ readError: [416, 'range_not_satisfiable'] });
    const dir = mountDir();
    fakeHelper(`
      await ask({ id: 1, op: 'read', path: '/a.txt', offset: 99, length: 4 });
      done();
    `);

    expect(await run('mount', 'cache', 'mnt', '--snapshot', SNAPSHOT)).toBe(0);

    const answers = JSON.parse(readFileSync(join(dir, 'answers.json'), 'utf8'));
    expect(answers).toEqual([{ id: 1, data: '' }]);
  });

  it('fails a read the API answers with the whole file', async () => {
    useDrive({ readStatus: 200 });
    const dir = mountDir();
    fakeHelper(`
      await ask({ id: 1, op: 'read', path: '/a.txt', offset: 6, length: 5 });
      done();
    `);

    expect(await run('mount', 'cache', 'mnt', '--snapshot', SNAPSHOT)).toBe(0);

    const answers = JSON.parse(readFileSync(join(dir, 'answers.json'), 'utf8'));
    expect(answers).toEqual([{ id: 1, errno: 'EIO' }]);
  });

  it('tells the helper to try again when the API rate limits', async () => {
    useDrive({ readError: [429, 'rate_limited'] });
    const dir = mountDir();
    fakeHelper(`
      await ask({ id: 1, op: 'read', path: '/a.txt', offset: 0, length: 4 });
      done();
    `);

    expect(await run('mount', 'cache', 'mnt', '--snapshot', SNAPSHOT)).toBe(0);

    const answers = JSON.parse(readFileSync(join(dir, 'answers.json'), 'utf8'));
    expect(answers).toEqual([{ id: 1, errno: 'EAGAIN' }]);
  });

  it('runs at most 8 API calls at once', async () => {
    let running = 0;
    let most = 0;
    client.scenario.get('/v1/drives/:name/fs/read', (_req, res) => {
      running++;
      most = Math.max(most, running);
      setTimeout(() => {
        running--;
        res.status(206).send(FILE.subarray(0, 1));
      }, 20);
    });
    useDrive();
    const dir = mountDir();
    fakeHelper(`
      for (let id = 1; id <= 20; id++) {
        send({ id, op: 'read', path: '/a.txt', offset: 0, length: 1 });
      }
      for (let i = 0; i < 20; i++) {
        answers.push(JSON.parse((await lines.next()).value));
      }
      done();
    `);

    expect(await run('mount', 'cache', 'mnt', '--snapshot', SNAPSHOT)).toBe(0);

    const answers = JSON.parse(readFileSync(join(dir, 'answers.json'), 'utf8'));
    expect(answers).toHaveLength(20);
    expect(answers.every((a: { data?: string }) => a.data)).toBe(true);
    expect(most).toBe(8);
  });

  it('cancels a read the helper gave up on', async () => {
    let closed = false;
    client.scenario.get('/v1/drives/:name/fs/read', req => {
      req.on('close', () => {
        closed = true;
      });
    });
    useDrive();
    const dir = mountDir();
    fakeHelper(`
      send({ id: 1, op: 'read', path: '/a.txt', offset: 0, length: 4 });
      setTimeout(() => send({ id: 1, op: 'cancel', path: '' }), 100);
      answers.push(JSON.parse((await lines.next()).value));
      done();
    `);

    expect(await run('mount', 'cache', 'mnt', '--snapshot', SNAPSHOT)).toBe(0);

    const answers = JSON.parse(readFileSync(join(dir, 'answers.json'), 'utf8'));
    expect(answers).toEqual([{ id: 1, errno: 'EAGAIN' }]);
    expect(closed).toBe(true);
  }, 10_000);

  it('gives up on an API call after 30 seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      client.scenario.get('/v1/drives/:name/fs/read', () => {
        vi.advanceTimersByTime(30_000);
      });
      useDrive();
      const dir = mountDir();
      fakeHelper(`
        await ask({ id: 1, op: 'read', path: '/a.txt', offset: 0, length: 4 });
        done();
      `);

      expect(await run('mount', 'cache', 'mnt', '--snapshot', SNAPSHOT)).toBe(
        0
      );

      const answers = JSON.parse(
        readFileSync(join(dir, 'answers.json'), 'utf8')
      );
      expect(answers).toEqual([{ id: 1, errno: 'EAGAIN' }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels the reads still running when the helper exits', async () => {
    let closed = false;
    client.scenario.get('/v1/drives/:name/fs/read', req => {
      req.on('close', () => {
        closed = true;
      });
    });
    useDrive();
    mountDir();
    fakeHelper(`
      send({ id: 1, op: 'read', path: '/a.txt', offset: 0, length: 4 });
      setTimeout(() => process.exit(0), 300);
    `);

    expect(await run('mount', 'cache', 'mnt', '--snapshot', SNAPSHOT)).toBe(0);
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  it('says FUSE may be missing when the helper exits before mounting', async () => {
    useDrive();
    mountDir();
    fakeHelper(`process.exit(1);`);

    expect(await run('mount', 'cache', 'mnt', '--snapshot', SNAPSHOT)).toBe(1);
    expect(stderr()).toContain('Check that FUSE is installed');
  });

  it('fails when the helper cannot start', async () => {
    useDrive();
    mountDir();
    vi.stubEnv('VERCEL_DRIVES_MOUNT_HELPER', join(client.cwd, 'missing'));

    expect(await run('mount', 'cache', 'mnt', '--snapshot', SNAPSHOT)).toBe(1);
    expect(stderr()).toContain("Couldn't start the mount helper");
  });

  it('checks the snapshot before starting the helper', async () => {
    client.scenario.get('/v1/drives/:name/fs/list', (_req, res) => {
      const { status, body } = fsError(404, 'ENOENT');
      res.status(status).json(body);
    });
    mountDir();
    const marker = join(client.cwd, 'started');
    fakeHelper(
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '');`
    );

    expect(await run('mount', 'cache', 'mnt', '--snapshot', SNAPSHOT)).toBe(1);
    expect(existsSync(marker)).toBe(false);
  });

  it('needs an empty folder', async () => {
    writeFileSync(join(mountDir(), 'file'), '');
    expect(await run('mount', 'cache', 'mnt', '--snapshot', SNAPSHOT)).toBe(2);
    expect(stderr()).toContain("mnt isn't empty");
  });

  it('needs an existing folder', async () => {
    expect(await run('mount', 'cache', 'mnt', '--snapshot', SNAPSHOT)).toBe(2);
    expect(stderr()).toContain('mnt is not a folder');
  });

  it('needs a snapshot', async () => {
    mountDir();
    expect(await run('mount', 'cache', 'mnt')).toBe(2);
    expect(stderr()).toContain('--snapshot');
  });
});
