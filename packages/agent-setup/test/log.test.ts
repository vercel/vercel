import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendSetupLog, readSetupLogs, setupLogDir } from '../src/log';

const posix = process.platform !== 'win32';
let root: string;
let dir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'agent-setup-log-'));
  dir = join(root, 'logs');
});

afterEach(async () => {
  vi.restoreAllMocks();
  delete process.env.VERCEL_AGENT_SETUP_DIR;
  await rm(root, { recursive: true, force: true });
});

describe('setup log', () => {
  it('lives in the state directory', () => {
    process.env.VERCEL_AGENT_SETUP_DIR = join(root, 'state');
    expect(setupLogDir('/home/me')).toBe(join(root, 'state', 'logs'));
  });

  it('scrubs each event before writing it, quoted values and nested data included', async () => {
    await appendSetupLog(
      dir,
      'helper',
      {
        op: 'apply',
        error: 'bad file {"apiKey": "sk-or-v1-secretvalue123456"}',
        message: 'export OPENAI_API_KEY="sk-proj-secretvalue123456"',
        data: {
          token: 'tok_abcdefghijklmnopqrstuvwxyz',
          password: 'p4ssw0rd-p4ssw0rd',
          headers: { authorization: 'Basic dXNlcjpzdXBlcnNlY3JldHBhc3N3b3Jk' },
          host: 'the host said hunter22',
        },
      },
      ['hunter22']
    );
    const raw = await readFile(join(dir, 'helper.log'), 'utf8');
    for (const leak of [
      'secretvalue',
      'abcdefghijklmnop',
      'p4ssw0rd',
      'dXNlcjpz',
      'hunter22',
    ]) {
      expect(raw).not.toContain(leak);
    }
    expect(JSON.parse(raw)).toMatchObject({ op: 'apply', level: 'error' });
    if (posix) {
      expect((await stat(dir)).mode & 0o777).toBe(0o700);
      expect((await stat(join(dir, 'helper.log'))).mode & 0o777).toBe(0o600);
    }
  });

  it('reads every writer, oldest first, rotated files included, and scrubs again', async () => {
    let tick = 0;
    vi.spyOn(Date.prototype, 'toISOString').mockImplementation(
      () => `2026-10-27T10:00:0${tick++}.000Z`
    );
    const big = 'x'.repeat(300 * 1024);
    await appendSetupLog(dir, 'app', { op: 'one', data: { big } });
    await appendSetupLog(dir, 'app', { op: 'two', data: { big } });
    await appendSetupLog(dir, 'app', { op: 'three' });
    await appendSetupLog(dir, 'helper', { op: 'four' });
    await writeFile(
      join(dir, 'old.log'),
      `${JSON.stringify({ time: '2000-01-01T00:00:00.000Z', op: 'old', error: 'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789' })}\nnot json\n`
    );
    await writeFile(join(dir, 'notes.txt'), 'ignored\n');
    expect((await readdir(dir)).sort()).toEqual([
      'app.log',
      'app.log.1',
      'helper.log',
      'notes.txt',
      'old.log',
    ]);
    const lines = await readSetupLogs(dir);
    expect(
      lines.map(line => [line.file, line.text.match(/"op":"(\w+)"/)?.[1]])
    ).toEqual([
      ['old', undefined],
      ['old', 'old'],
      ['app', 'one'],
      ['app', 'two'],
      ['app', 'three'],
      ['helper', 'four'],
    ]);
    expect(lines.map(line => line.text).join('\n')).not.toContain('AbCdEfGh');
    expect(await readSetupLogs(dir, 2)).toHaveLength(2);
  });

  it('keeps every event when concurrent appends rotate the same log', async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'app.log'),
      `${JSON.stringify({ op: 'seed', data: { big: 'x'.repeat(520 * 1024) } })}\n`
    );
    await Promise.all(
      ['one', 'two', 'three', 'four'].map(op =>
        appendSetupLog(dir, 'app', { op })
      )
    );
    const ops = (await readSetupLogs(dir)).map(
      line => line.text.match(/"op":"(\w+)"/)?.[1]
    );
    expect(ops).toEqual(
      expect.arrayContaining(['one', 'two', 'three', 'four'])
    );
  });

  it('refuses a name that could leave the log directory', async () => {
    for (const name of ['../escape', 'a/b', '', '.hidden', 'App']) {
      await expect(appendSetupLog(dir, name, { op: 'x' })).rejects.toThrow(
        /log name/
      );
    }
  });

  it('never fails the work it describes', async () => {
    await writeFile(dir, 'a file where the directory should be');
    await expect(
      appendSetupLog(dir, 'app', { op: 'x' })
    ).resolves.toBeUndefined();
    expect(await readSetupLogs(join(root, 'missing'))).toEqual([]);
  });
});
