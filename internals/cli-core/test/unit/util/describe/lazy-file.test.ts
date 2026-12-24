import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import fs from 'fs-extra';
import {
  FileBlob,
  FileFsRef,
  Lambda,
  streamToBuffer,
  type Files,
} from '@vercel/build-utils';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { openFilesOnFirstRead } from '../../../../src/util/describe/lazy-file';

// More files than the 20 open-file slots, so one set of unread streams can
// hold every slot.
const FILE_COUNT = 25;

async function writeFiles(dir: string, contents = 'file'): Promise<Files> {
  const files: Files = {};
  for (let i = 0; i < FILE_COUNT; i++) {
    const fsPath = join(dir, `file-${i}.txt`);
    await fs.outputFile(fsPath, `${contents} ${i}`);
    files[`file-${i}.txt`] = await FileFsRef.fromFsPath({ fsPath });
  }
  return files;
}

const zip = (files: Files) =>
  new Lambda({
    files,
    handler: 'index.handler',
    runtime: 'nodejs22.x',
  }).createZip();

const bytes = (buffer: Buffer) =>
  new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);

// A stream that waits for a slot never ends. Without a timeout, a regression
// stops at the watchdog of the test run and not at a failed test.
describe('openFilesOnFirstRead', { timeout: 10_000 }, () => {
  it('opens a file on the first read of its stream', async () => {
    const fsPath = join(setupTmpDir(), 'late.txt');
    const { file } = openFilesOnFirstRead({
      file: new FileFsRef({ fsPath }),
    });

    // The file does not exist yet. An eager stream fails here with ENOENT.
    const stream = file.toStream();
    expect((stream as Readable).readableObjectMode).toBe(false);
    await fs.outputFile(fsPath, 'written after toStream()');

    expect((await streamToBuffer(stream)).toString()).toBe(
      'written after toStream()'
    );
  });

  it('does not hold an open-file slot before the first read', async () => {
    const files = await writeFiles(setupTmpDir());

    // A ZIP writer makes a stream for every file before it reads the first.
    const unread = Object.values(openFilesOnFirstRead(files)).map(file =>
      file.toStream()
    );
    try {
      // A second ZIP completes while the streams above are still unread.
      const second = await zip(openFilesOnFirstRead(files));
      expect(second.length).toBeGreaterThan(0);
    } finally {
      for (const stream of unread) (stream as NodeJS.ReadStream).destroy();
    }
  });

  it('releases the slot when a stream ends', async () => {
    const files = openFilesOnFirstRead(await writeFiles(setupTmpDir()));

    // All the streams are read at the same time. The last five wait for a slot.
    const contents = await Promise.all(
      Object.values(files).map(file => streamToBuffer(file.toStream()))
    );

    expect(contents.map(String)).toEqual(
      Array.from({ length: FILE_COUNT }, (_, i) => `file ${i}`)
    );
  });

  it('releases the slot when the file cannot be opened', async () => {
    const dir = setupTmpDir();
    const missing = openFilesOnFirstRead(
      Object.fromEntries(
        Array.from({ length: FILE_COUNT }, (_, i) => [
          `missing-${i}.txt`,
          new FileFsRef({ fsPath: join(dir, `missing-${i}.txt`) }),
        ])
      )
    );

    const results = await Promise.allSettled(
      Object.values(missing).map(file => streamToBuffer(file.toStream()))
    );

    expect(results).toHaveLength(FILE_COUNT);
    for (const result of results) {
      expect(result).toMatchObject({
        status: 'rejected',
        reason: { code: 'ENOENT' },
      });
    }
    const [present] = Object.values(
      openFilesOnFirstRead(await writeFiles(dir))
    );
    expect((await streamToBuffer(present.toStream())).toString()).toBe(
      'file 0'
    );
  });

  it('releases the slot when the consumer destroys the stream', async () => {
    const dir = setupTmpDir();
    const fsPath = join(dir, 'large.bin');
    // Larger than one stream chunk, so the first read does not end the file.
    await fs.outputFile(fsPath, Buffer.alloc(512 * 1024, 1));
    const file = new FileFsRef({ fsPath });

    for (let i = 0; i < FILE_COUNT; i++) {
      const stream = openFilesOnFirstRead({ file }).file.toStream();
      for await (const chunk of stream as NodeJS.ReadStream) {
        expect(chunk.length).toBeGreaterThan(0);
        // Leaving the loop destroys the stream before the end of the file.
        break;
      }
    }

    const complete = await streamToBuffer(
      openFilesOnFirstRead({ file }).file.toStream()
    );
    expect(complete.length).toBe(512 * 1024);
  });

  it('makes the same ZIP as the eager file references', async () => {
    const dir = setupTmpDir();
    const files = await writeFiles(dir, 'zip entry');
    // One file larger than a stream chunk, with bytes that do not repeat.
    const large = Buffer.alloc(300 * 1024);
    for (let i = 0; i < large.length; i++) large[i] = (i * 31 + (i >> 8)) % 251;
    await fs.outputFile(join(dir, 'nested/large.bin'), large);
    await fs.outputFile(join(dir, 'run.sh'), '#!/bin/sh\n', { mode: 0o755 });
    await fs.symlink('file-0.txt', join(dir, 'link.txt'));
    await fs.mkdirp(join(dir, 'empty'));
    for (const name of ['nested/large.bin', 'run.sh', 'link.txt', 'empty']) {
      files[name] = await FileFsRef.fromFsPath({ fsPath: join(dir, name) });
    }
    files['blob.txt'] = new FileBlob({ data: 'in memory' });
    files['typed.txt'] = new FileFsRef({
      fsPath: join(dir, 'file-1.txt'),
      contentType: 'text/plain',
    });

    const lazy = openFilesOnFirstRead(files);

    expect(Object.keys(lazy)).toEqual(Object.keys(files));
    expect(lazy['blob.txt']).toBe(files['blob.txt']);
    for (const [name, file] of Object.entries(files)) {
      if (file.type !== 'FileFsRef') continue;
      expect(lazy[name]).toMatchObject({
        type: 'FileFsRef',
        mode: file.mode,
        fsPath: file.fsPath,
        size: file.size,
        contentType: file.contentType,
      });
    }
    expect(lazy['typed.txt'].contentType).toBe('text/plain');
    // Functions in other bundles get the same lazy references.
    expect(openFilesOnFirstRead(files)['file-0.txt']).toBe(lazy['file-0.txt']);
    expect(
      Buffer.compare(bytes(await zip(lazy)), bytes(await zip(files)))
    ).toBe(0);
  });
});
