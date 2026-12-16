import Sema from 'async-sema';
import fs from 'fs-extra';
import { Readable } from 'node:stream';
import { FileFsRef, type Files } from '@vercel/build-utils';

/** The same limit as the open-file guard in `@vercel/build-utils`. */
const openFiles = new Sema(20);

/**
 * A file reference that opens its file when the consumer first reads the
 * stream.
 *
 * `FileFsRef.toStream()` takes one of 20 process-wide slots and opens the file
 * when it makes the stream. A ZIP writer makes a stream for every file first,
 * then reads the streams one at a time. One ZIP thus holds all the slots while
 * it reads its files, and concurrent ZIPs complete one after the other.
 */
class LazyFileFsRef extends FileFsRef {
  toStream(): NodeJS.ReadableStream {
    const { fsPath } = this;
    const read = async function* () {
      await openFiles.acquire();
      try {
        // The consumer can destroy the stream while it waits for a slot.
        if (stream.destroyed) return;
        yield* fs.createReadStream(fsPath);
      } finally {
        openFiles.release();
      }
    };
    const stream: Readable = Readable.from(read(), { objectMode: false });
    return stream;
  }
}

/** Bundled functions share file references, so they share the lazy ones too. */
const lazyFiles = new WeakMap<FileFsRef, LazyFileFsRef>();

/**
 * Returns the same files, with each file on disk opened on the first read of
 * its stream. The file contents and the file metadata do not change.
 */
export function openFilesOnFirstRead(files: Files): Files {
  const lazy: Files = {};
  for (const [name, file] of Object.entries(files)) {
    if (file.type !== 'FileFsRef') {
      lazy[name] = file;
      continue;
    }
    let lazyFile = lazyFiles.get(file);
    if (!lazyFile) {
      lazyFile = new LazyFileFsRef({
        mode: file.mode,
        contentType: file.contentType,
        fsPath: file.fsPath,
        size: file.size,
      });
      lazyFiles.set(file, lazyFile);
    }
    lazy[name] = lazyFile;
  }
  return lazy;
}
