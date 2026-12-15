import {
  chmodSync,
  chownSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  StreamReadError,
  saveStream,
} from '../../../../src/util/drives/save-stream';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';

const linkFailure = vi.hoisted(() => ({
  code: undefined as string | undefined,
}));
const chownFailure = vi.hoisted(() => ({
  code: undefined as string | undefined,
}));
const writeFailure = vi.hoisted(() => ({
  code: undefined as string | undefined,
}));
// The temporary file's mode when it is linked or renamed to the destination.
const stagedModes = vi.hoisted(() => [] as number[]);
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const recordMode = async (path: Parameters<typeof actual.stat>[0]) => {
    stagedModes.push((await actual.stat(path)).mode & 0o777);
  };
  return {
    ...actual,
    link: async (...args: Parameters<typeof actual.link>) => {
      await recordMode(args[0]);
      if (linkFailure.code) {
        throw Object.assign(new Error('link failed'), {
          code: linkFailure.code,
        });
      }
      return actual.link(...args);
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      await recordMode(args[0]);
      return actual.rename(...args);
    },
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      const code = writeFailure.code;
      if (!code) return actual.writeFile(...args);
      // Fails after the first chunk, as a full disk would.
      await (args[1] as AsyncIterable<unknown>)[Symbol.asyncIterator]().next();
      throw Object.assign(new Error('write failed'), { code });
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      if (chownFailure.code) {
        const code = chownFailure.code;
        handle.chown = () =>
          Promise.reject(Object.assign(new Error('chown failed'), { code }));
      }
      return handle;
    },
  };
});

// Windows has no file modes.
const posixIt = it.skipIf(process.platform === 'win32');

function modeOf(path: string) {
  return statSync(path).mode & 0o777;
}

/** A group of this process that a new file in `directory` doesn't get. */
function otherGroup(directory: string) {
  const probe = join(directory, 'probe');
  writeFileSync(probe, '');
  const { gid } = statSync(probe);
  return process.getgroups?.().find(group => group !== gid);
}

/** Waits for the write stream to create its temporary file. */
async function temporaryFile(directory: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const name = readdirSync(directory).find(name => name.endsWith('.tmp'));
    if (name) return join(directory, name);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`No temporary file appeared in ${directory}`);
}

/** Yields two chunks and records the temporary file's mode between them. */
function watchedStream(directory: string, modes: number[]) {
  return Readable.from(
    (async function* () {
      yield Buffer.from('new ');
      modes.push(modeOf(await temporaryFile(directory)));
      yield Buffer.from('contents');
    })()
  );
}

/** Yields two chunks and lets `swap` replace the temporary file between them. */
function swappedStream(directory: string, swap: (temporary: string) => void) {
  return Readable.from(
    (async function* () {
      yield Buffer.from('new ');
      swap(await temporaryFile(directory));
      yield Buffer.from('contents');
    })()
  );
}

describe('saveStream', () => {
  let umask: number;
  beforeEach(() => {
    umask = process.umask(0o022);
  });
  afterEach(() => {
    process.umask(umask);
    linkFailure.code = undefined;
    chownFailure.code = undefined;
    writeFailure.code = undefined;
    stagedModes.length = 0;
    vi.restoreAllMocks();
  });

  posixIt('keeps a private file private while it replaces it', async () => {
    const cwd = setupTmpDir();
    const path = join(cwd, 'private.csv');
    writeFileSync(path, 'old');
    chmodSync(path, 0o600);
    const modes: number[] = [];

    expect(
      await saveStream(watchedStream(cwd, modes), path, {
        cwd,
        replace: true,
      })
    ).toBe(12);
    expect(modes).toEqual([0o600]);
    expect(modeOf(path)).toBe(0o600);
    expect(readFileSync(path, 'utf8')).toBe('new contents');
  });

  posixIt('keeps the group of the file it replaces', async ({ skip }) => {
    const cwd = setupTmpDir();
    const group = otherGroup(cwd);
    if (group === undefined) return skip('This process has one group.');
    const path = join(cwd, 'shared.csv');
    writeFileSync(path, 'old');
    chownSync(path, -1, group);
    chmodSync(path, 0o640);

    await saveStream(Readable.from([Buffer.from('new')]), path, {
      cwd,
      replace: true,
    });
    expect(stagedModes).toEqual([0o600]);
    expect(statSync(path).gid).toBe(group);
    expect(modeOf(path)).toBe(0o640);
    expect(readFileSync(path, 'utf8')).toBe('new');
  });

  posixIt(
    "leaves the file as it was when its group can't be kept",
    async ({ skip }) => {
      const cwd = setupTmpDir();
      const group = otherGroup(cwd);
      if (group === undefined) return skip('This process has one group.');
      const path = join(cwd, 'shared.csv');
      writeFileSync(path, 'old');
      chownSync(path, -1, group);
      chmodSync(path, 0o640);
      chownFailure.code = 'EPERM';

      await expect(
        saveStream(Readable.from([Buffer.from('new')]), path, {
          cwd,
          replace: true,
        })
      ).rejects.toMatchObject({ code: 'EPERM' });
      expect(statSync(path).gid).toBe(group);
      expect(readFileSync(path, 'utf8')).toBe('old');
      expect(readdirSync(cwd).sort()).toEqual(['probe', 'shared.csv']);
    }
  );

  posixIt(
    'gives a new file the default permissions only once it is complete',
    async () => {
      const cwd = setupTmpDir();
      const path = join(cwd, 'out.csv');
      const modes: number[] = [];

      await saveStream(watchedStream(cwd, modes), path, {
        cwd,
        replace: false,
      });
      expect(modes).toEqual([0o600]);
      expect(modeOf(path)).toBe(0o644);
      expect(readdirSync(cwd)).toEqual(['out.csv']);
    }
  );

  posixIt.each(['before it starts', 'while it downloads'])(
    'keeps the temporary file private when a readable file appears at the destination %s, and fails',
    async when => {
      process.umask(0o077);
      const cwd = setupTmpDir();
      const path = join(cwd, 'out.csv');
      const plant = () => {
        writeFileSync(path, 'planted');
        chmodSync(path, 0o644);
      };
      if (when === 'before it starts') plant();

      await expect(
        saveStream(
          swappedStream(cwd, () => {
            if (when === 'while it downloads') plant();
          }),
          path,
          { cwd, replace: false }
        )
      ).rejects.toMatchObject({ code: 'EEXIST' });
      expect(stagedModes).toEqual([0o600]);
      expect(readFileSync(path, 'utf8')).toBe('planted');
      expect(modeOf(path)).toBe(0o644);
      expect(readdirSync(cwd)).toEqual(['out.csv']);
    }
  );

  posixIt(
    'gives a forced download nothing from a file that appears while it runs',
    async () => {
      const cwd = setupTmpDir();
      const path = join(cwd, 'out.csv');

      await saveStream(
        swappedStream(cwd, () => {
          writeFileSync(path, 'planted');
          chmodSync(path, 0o666);
        }),
        path,
        { cwd, replace: true }
      );
      expect(stagedModes).toEqual([0o600]);
      expect(modeOf(path)).toBe(0o644);
      expect(readFileSync(path, 'utf8')).toBe('new contents');
    }
  );

  posixIt(
    'fails when the file it replaces is swapped while it downloads',
    async () => {
      process.umask(0o077);
      const cwd = setupTmpDir();
      const path = join(cwd, 'out.csv');
      writeFileSync(path, 'old');
      chmodSync(path, 0o600);

      await expect(
        saveStream(
          swappedStream(cwd, () => {
            renameSync(path, join(cwd, 'moved.csv'));
            writeFileSync(path, 'planted');
            chmodSync(path, 0o644);
          }),
          path,
          { cwd, replace: true }
        )
      ).rejects.toMatchObject({
        code: 'UNSAFE_WRITE_PATH',
        meta: { path, problem: 'destination_replaced' },
      });
      expect(stagedModes).toEqual([]);
      expect(readFileSync(path, 'utf8')).toBe('planted');
      expect(readdirSync(cwd).sort()).toEqual(['moved.csv', 'out.csv']);
    }
  );

  posixIt(
    "gives a forced download the default permissions in place of another user's file",
    async () => {
      const cwd = setupTmpDir();
      const path = join(cwd, 'out.csv');
      writeFileSync(path, 'planted');
      chmodSync(path, 0o666);
      vi.spyOn(process, 'getuid').mockReturnValue(
        Number(statSync(path).uid) + 1
      );

      await saveStream(Readable.from([Buffer.from('new')]), path, {
        cwd,
        replace: true,
      });
      expect(stagedModes).toEqual([0o600]);
      expect(modeOf(path)).toBe(0o644);
      expect(readFileSync(path, 'utf8')).toBe('new');
    }
  );

  it('fails without replacing a file that exists', async () => {
    const cwd = setupTmpDir();
    const path = join(cwd, 'out.csv');
    writeFileSync(path, 'keep');

    await expect(
      saveStream(Readable.from([Buffer.from('new')]), path, {
        cwd,
        replace: false,
      })
    ).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readFileSync(path, 'utf8')).toBe('keep');
    expect(readdirSync(cwd)).toEqual(['out.csv']);
  });

  posixIt(
    'fails without changing the target of a symbolic link swapped in for the temporary file',
    async () => {
      const cwd = setupTmpDir();
      const outside = setupTmpDir();
      const victim = join(outside, 'victim.txt');
      writeFileSync(victim, 'secret');
      chmodSync(victim, 0o600);
      const path = join(cwd, 'out.csv');

      await expect(
        saveStream(
          swappedStream(cwd, temporary => {
            renameSync(temporary, join(outside, 'moved.tmp'));
            symlinkSync(victim, temporary);
          }),
          path,
          { cwd, replace: false }
        )
      ).rejects.toMatchObject({ code: 'UNSAFE_WRITE_PATH' });
      expect(modeOf(victim)).toBe(0o600);
      expect(readFileSync(victim, 'utf8')).toBe('secret');
      expect(readdirSync(cwd)).toEqual([]);
    }
  );

  posixIt(
    'fails without moving a file swapped in for the temporary file',
    async () => {
      const cwd = setupTmpDir();
      const outside = setupTmpDir();
      const path = join(cwd, 'out.csv');
      writeFileSync(path, 'keep');

      await expect(
        saveStream(
          swappedStream(cwd, temporary => {
            renameSync(temporary, join(outside, 'moved.tmp'));
            writeFileSync(temporary, 'planted');
          }),
          path,
          { cwd, replace: true }
        )
      ).rejects.toMatchObject({ code: 'UNSAFE_WRITE_PATH' });
      expect(readFileSync(path, 'utf8')).toBe('keep');
      expect(readdirSync(cwd)).toEqual(['out.csv']);
    }
  );

  posixIt.each([false, true])(
    'fails without writing outside a directory swapped while it downloads (replace: %s)',
    async replace => {
      const cwd = setupTmpDir();
      const outside = setupTmpDir();
      const directory = join(cwd, 'out');
      mkdirSync(directory);
      const path = join(directory, 'report.csv');
      if (replace) writeFileSync(path, 'keep');

      await expect(
        saveStream(
          swappedStream(directory, temporary => {
            const moved = join(cwd, 'moved');
            renameSync(directory, moved);
            symlinkSync(outside, directory);
            // The same file, so the temporary file check still passes.
            renameSync(
              join(moved, basename(temporary)),
              join(outside, basename(temporary))
            );
          }),
          path,
          { cwd, replace }
        )
      ).rejects.toMatchObject({
        code: 'UNSAFE_WRITE_PATH',
        meta: { path: directory, problem: 'directory_replaced' },
      });
      expect(readdirSync(outside)).toEqual([]);
    }
  );

  // Root can read any directory.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'saves into a directory it can write but not read',
    async () => {
      const cwd = setupTmpDir();
      const directory = join(cwd, 'drop');
      mkdirSync(directory);
      chmodSync(directory, 0o300);
      try {
        expect(
          await saveStream(
            Readable.from([Buffer.from('new')]),
            join(directory, 'report.csv'),
            { cwd, replace: false }
          )
        ).toBe(3);
      } finally {
        chmodSync(directory, 0o700);
      }
      expect(readFileSync(join(directory, 'report.csv'), 'utf8')).toBe('new');
    }
  );

  posixIt(
    'copies the file when the file system has no hard links',
    async () => {
      linkFailure.code = 'EPERM';
      const cwd = setupTmpDir();
      const path = join(cwd, 'out.csv');

      expect(
        await saveStream(Readable.from([Buffer.from('new contents')]), path, {
          cwd,
          replace: false,
        })
      ).toBe(12);
      expect(readFileSync(path, 'utf8')).toBe('new contents');
      expect(modeOf(path)).toBe(0o644);
      expect(readdirSync(cwd)).toEqual(['out.csv']);
    }
  );

  // Windows may keep an open file listed until it closes.
  posixIt.each(['SIGINT', 'SIGTERM'] as const)(
    'removes the temporary file and ends the process on %s',
    async signal => {
      const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
      const cwd = setupTmpDir();
      const before = process.listeners(signal);
      let started = () => {};
      const writing = new Promise<void>(resolve => {
        started = resolve;
      });
      let resume = () => {};
      const paused = new Promise<void>(resolve => {
        resume = resolve;
      });
      const saving = saveStream(
        Readable.from(
          (async function* () {
            yield Buffer.from('partial');
            started();
            await paused;
            yield Buffer.from(' rest');
          })()
        ),
        join(cwd, 'out.csv'),
        { cwd, replace: false }
      );
      try {
        await writing;
        expect(basename(await temporaryFile(cwd))).toMatch(
          /^\.out\.csv\.[0-9a-f]{8}\.tmp$/
        );
        const [onSignal] = process
          .listeners(signal)
          .filter(listener => !before.includes(listener));

        onSignal(signal);
        expect(readdirSync(cwd)).toEqual([]);
        expect(kill).toHaveBeenCalledWith(process.pid, signal);
        expect(process.listeners(signal)).toEqual(before);
      } finally {
        resume();
        await saving.catch(() => undefined);
      }
      expect(readdirSync(cwd)).toEqual([]);
    }
  );

  it('stops listening for signals once it finishes or fails', async () => {
    const cwd = setupTmpDir();
    const before = process.listeners('SIGINT');

    await saveStream(Readable.from([Buffer.from('new')]), join(cwd, 'a.csv'), {
      cwd,
      replace: false,
    });
    expect(process.listeners('SIGINT')).toEqual(before);
    writeFailure.code = 'EIO';
    await expect(
      saveStream(Readable.from([Buffer.from('new')]), join(cwd, 'b.csv'), {
        cwd,
        replace: false,
      })
    ).rejects.toMatchObject({ code: 'EIO' });
    expect(process.listeners('SIGINT')).toEqual(before);
  });

  it('tells a failed read apart from a failed write', async () => {
    const cwd = setupTmpDir();
    const dropped = Object.assign(new Error('socket hang up'), {
      code: 'ECONNRESET',
    });

    const read = saveStream(
      Readable.from(
        (async function* () {
          yield Buffer.from('partial');
          throw dropped;
        })()
      ),
      join(cwd, 'read.csv'),
      { cwd, replace: false }
    );
    await expect(read).rejects.toBeInstanceOf(StreamReadError);
    await expect(read).rejects.toMatchObject({ cause: dropped });
    writeFailure.code = 'EDQUOT';
    const write = saveStream(
      Readable.from([Buffer.from('new')]),
      join(cwd, 'write.csv'),
      { cwd, replace: false }
    );
    await expect(write).rejects.toMatchObject({ code: 'EDQUOT' });
    await expect(write).rejects.not.toBeInstanceOf(StreamReadError);
    expect(readdirSync(cwd)).toEqual([]);
  });

  it('rejects with StreamReadError when the stream errors before reading starts', async () => {
    const cwd = setupTmpDir();
    const dropped = Object.assign(new Error('other side closed'), {
      code: 'UND_ERR_SOCKET',
    });
    const uncaught: unknown[] = [];
    const onUncaught = (error: unknown) => uncaught.push(error);
    process.on('uncaughtException', onUncaught);
    try {
      const stream = new PassThrough();
      stream.write('partial');
      const saving = saveStream(stream, join(cwd, 'early.csv'), {
        cwd,
        replace: false,
      });
      // Emit error immediately while saveStream is still awaiting local fs checks.
      stream.destroy(dropped);

      await expect(saving).rejects.toBeInstanceOf(StreamReadError);
      await expect(saving).rejects.toMatchObject({ cause: dropped });
      expect(uncaught).toEqual([]);
      expect(readdirSync(cwd)).toEqual([]);
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });

  it('destroys an unconsumed stream and suppresses late errors when setup fails', async () => {
    const cwd = setupTmpDir();
    const uncaught: unknown[] = [];
    const onUncaught = (error: unknown) => uncaught.push(error);
    process.on('uncaughtException', onUncaught);
    try {
      const stream = new PassThrough();
      await expect(
        saveStream(stream, join(cwd, 'missing', 'out.csv'), {
          cwd,
          replace: false,
        })
      ).rejects.toMatchObject({ code: 'ENOENT' });
      expect(stream.destroyed).toBe(true);
      stream.emit('error', new Error('late socket error'));
      expect(uncaught).toEqual([]);
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });
});
