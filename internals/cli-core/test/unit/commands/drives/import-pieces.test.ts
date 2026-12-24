import { writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  ArchiveChangedError,
  ArchiveError,
  ShortReadError,
  StreamPieces,
  filePieceBody,
  hashFilePieces,
  planFilePieces,
} from '../../../../src/commands/drives/import-pieces';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import {
  END,
  archive,
  concat,
  entries,
  file,
  globalHeader,
  gnuLongFile,
  header,
  paxFile,
} from './tar-fixture';

const KIB = Buffer.alloc(1024, 7);
/** A file entry with 1 KiB of data takes 1.5 KiB. */
const MEMBER = 1536;

async function read(body: Readable) {
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(chunk);
  return concat(chunks);
}

function writeArchive(tar: Buffer) {
  const path = join(setupTmpDir(), 'data.tar');
  writeFileSync(path, new Uint8Array(tar));
  return path;
}

async function plan(tar: Buffer, pieceSize: number) {
  const handle = await open(writeArchive(tar), 'r');
  try {
    return await planFilePieces(handle, tar.length, pieceSize);
  } finally {
    await handle.close();
  }
}

async function filePieces(tar: Buffer, pieceSize: number) {
  const handle = await open(writeArchive(tar), 'r');
  try {
    const pieces = await planFilePieces(handle, tar.length, pieceSize);
    return await Promise.all(
      pieces.map(async piece => ({
        piece,
        body: await read(filePieceBody(handle, piece)),
      }))
    );
  } finally {
    await handle.close();
  }
}

/** Feeds the archive a few bytes at a time, as a pipe would. */
function slowStream(tar: Buffer, chunk = 100) {
  const stream = new PassThrough();
  (async () => {
    for (let i = 0; i < tar.length; i += chunk) {
      stream.write(tar.subarray(i, i + chunk));
      await new Promise(resolve => setImmediate(resolve));
    }
    stream.end();
  })();
  return stream;
}

async function streamPieces(input: Readable, pieceSize: number) {
  const pieces = new StreamPieces(input, pieceSize);
  const bodies: Buffer[] = [];
  for (let body = await pieces.next(); body; body = await pieces.next()) {
    bodies.push(await read(body));
  }
  return bodies;
}

const both = [
  [
    'a file',
    async (tar: Buffer, size: number) =>
      (await filePieces(tar, size)).map(({ body }) => body),
  ],
  [
    'a stream',
    (tar: Buffer, size: number) => streamPieces(slowStream(tar), size),
  ],
] as const;

describe('import pieces', () => {
  it('sends a file that fits in one piece as it is', async () => {
    const tar = concat([archive(file('a', KIB)), Buffer.alloc(8192)]);
    const [{ piece, body }] = await filePieces(tar, tar.length);

    expect(piece).toMatchObject({ number: 1, whole: true, size: tar.length });
    expect(body.equals(new Uint8Array(tar))).toBe(true);
  });

  describe.each(both)('from %s', (_case, split) => {
    it('splits at entry boundaries, with each piece a whole archive', async () => {
      const tar = archive(file('a', KIB), file('b', KIB), file('c', KIB));

      const pieces = await split(tar, 2 * MEMBER + END.length);

      expect(pieces.map(entries)).toEqual([['0:a', '0:b'], ['0:c']]);
      expect(pieces.map(piece => piece.length)).toEqual([
        2 * MEMBER + END.length,
        MEMBER + END.length,
      ]);
      for (const piece of pieces) {
        expect(piece.subarray(-END.length).equals(new Uint8Array(END))).toBe(
          true
        );
      }
      expect(
        concat(pieces.map(piece => piece.subarray(0, -END.length))).equals(
          new Uint8Array(tar.subarray(0, -END.length))
        )
      ).toBe(true);
    });

    it('starts a new piece one byte under an exact fit', async () => {
      const tar = archive(file('a', KIB), file('b', KIB), file('c', KIB));

      const pieces = await split(tar, 2 * MEMBER + END.length - 1);

      expect(pieces.map(entries)).toEqual([['0:a'], ['0:b'], ['0:c']]);
    });

    it('keeps a pax long name with its entry', async () => {
      const name = `${'d/'.repeat(80)}long.txt`;
      const tar = archive(file('a', KIB), paxFile(name, KIB));

      // The pax header alone would still fit after a.
      const pieces = await split(tar, MEMBER + 1024 + END.length);

      expect(pieces.map(entries)).toEqual([
        ['0:a'],
        ['x:PaxHeader/long', `0:${name.slice(-100)}`],
      ]);
      expect(pieces[1].toString('latin1')).toContain(`path=${name}\n`);
    });

    it('keeps a GNU long name with its entry', async () => {
      const name = `${'d/'.repeat(80)}long.txt`;
      const tar = archive(file('a', KIB), gnuLongFile(name, KIB));

      const pieces = await split(tar, MEMBER + 1024 + END.length);

      expect(pieces.map(entries)).toEqual([
        ['0:a'],
        ['L:././@LongLink', `0:${name.slice(0, 100)}`],
      ]);
    });

    it('starts each later piece with the global headers before it', async () => {
      const global = globalHeader({ uname: 'builder' });
      const tar = archive(global, file('a', KIB), file('b', KIB));

      const pieces = await split(tar, global.length + MEMBER + END.length);

      expect(pieces.map(entries)).toEqual([
        ['g:GlobalHead', '0:a'],
        ['g:GlobalHead', '0:b'],
      ]);
    });

    it('sends an entry larger than the piece size alone', async () => {
      const big = Buffer.alloc(8 * 1024, 1);
      const tar = archive(file('a', KIB), file('big', big), file('c', KIB));

      const pieces = await split(tar, 2 * MEMBER + END.length);

      expect(pieces.map(entries)).toEqual([['0:a'], ['0:big'], ['0:c']]);
      expect(pieces[1].length).toBe(512 + big.length + END.length);
    });

    it('reads no data for an entry that has only a header, whatever its size says', async () => {
      const tar = archive(
        header('dir/', 0, '5'),
        header('link', 4096, '2'),
        file('a', KIB)
      );

      const pieces = await split(tar, 2 * 512 + MEMBER + END.length);

      expect(pieces.map(entries)).toEqual([['5:dir/', '2:link', '0:a']]);
    });
  });

  it('refuses an entry larger than one import takes before reading any data', async () => {
    const tar = archive(file('a', KIB), header('huge.bin', 3 * 1024 ** 3));

    const error = await plan(tar, 2048).catch(error => error);

    expect(error).toBeInstanceOf(ArchiveError);
    expect(error.message).toBe(
      "The entry huge.bin is 3GB, and an entry can't be split, so it has to fit in one import of at most 2GB."
    );
  });

  it('refuses a damaged header in a file', async () => {
    const tar = archive(file('a', KIB), file('b', KIB));
    tar[MEMBER] ^= 0xff;

    await expect(plan(tar, 2048)).rejects.toThrow(
      `It isn't a valid tar archive. The header at byte ${MEMBER} is damaged.`
    );
  });

  it('refuses a file that ends in the middle of an entry', async () => {
    const tar = concat([file('a', KIB), file('b', KIB)]).subarray(
      0,
      MEMBER + 1024
    );

    await expect(plan(tar, 2048)).rejects.toThrow(
      `It ends in the middle of the entry at byte ${MEMBER}.`
    );
  });

  it('checks each piece against its hash and holds back its last chunk', async () => {
    const big = Buffer.alloc(200 * 1024, 1);
    const tar = archive(file('a', big), file('b', big), file('c', big));
    const path = writeArchive(tar);
    const handle = await open(path, 'r');
    try {
      const pieces = await planFilePieces(handle, tar.length, 256 * 1024);
      expect(pieces).toHaveLength(3);
      const hashes = await hashFilePieces(handle, pieces);
      expect(await read(filePieceBody(handle, pieces[0], hashes[0]))).toEqual(
        await read(filePieceBody(handle, pieces[0]))
      );

      const changed = Buffer.from(new Uint8Array(tar));
      changed[pieces[1].end - 1024] ^= 0xff;
      writeFileSync(path, new Uint8Array(changed));
      expect(await read(filePieceBody(handle, pieces[0], hashes[0]))).toEqual(
        await read(filePieceBody(handle, pieces[0]))
      );
      const sent: Buffer[] = [];
      const error = await (async () => {
        for await (const chunk of filePieceBody(handle, pieces[1], hashes[1])) {
          sent.push(chunk);
        }
      })().catch(error => error);
      expect(error).toBeInstanceOf(ArchiveChangedError);
      expect(concat(sent).length).toBeLessThan(pieces[1].end - pieces[1].start);
    } finally {
      await handle.close();
    }
  });

  it('fails to hash a file that got shorter after it was planned', async () => {
    const tar = archive(file('a', KIB), file('b', KIB));
    const path = writeArchive(tar);
    const handle = await open(path, 'r');
    try {
      const pieces = await planFilePieces(handle, tar.length, 2048);
      writeFileSync(path, new Uint8Array(tar.subarray(0, MEMBER)));
      await expect(hashFilePieces(handle, pieces)).rejects.toBeInstanceOf(
        ArchiveChangedError
      );
    } finally {
      await handle.close();
    }
  });

  it('sends an empty archive on a stream as one piece', async () => {
    expect(await streamPieces(slowStream(END), 2048)).toEqual([END]);
  });

  describe('an empty block', () => {
    const BLOCK = Buffer.alloc(512);
    const damaged = concat([file('a', KIB), BLOCK, file('b', KIB), END]);
    const message =
      "It isn't a valid tar archive. The empty block at byte 1536 is followed by more data instead of a second empty block.";

    it('followed by another entry is damage in a file', async () => {
      await expect(plan(damaged, 2048)).rejects.toThrow(message);
    });

    it('followed by another entry is damage on a stream', async () => {
      await expect(streamPieces(slowStream(damaged), 2048)).rejects.toThrow(
        message
      );
    });

    it('at the end of the input ends the archive', async () => {
      const pieces = await plan(
        concat([file('a', KIB), file('b', KIB), BLOCK]),
        2048
      );

      expect(pieces.map(piece => [piece.start, piece.end])).toEqual([
        [0, MEMBER],
        [MEMBER, 2 * MEMBER],
      ]);
    });
  });

  it('fails a piece of a file that got shorter, without the end of the archive', async () => {
    const tar = archive(file('a', KIB), file('b', KIB), file('c', KIB));
    const path = writeArchive(tar);
    const handle = await open(path, 'r');
    try {
      const pieces = await planFilePieces(handle, tar.length, 2048);
      writeFileSync(path, new Uint8Array(tar.subarray(0, MEMBER + 700)));
      const sent: Buffer[] = [];
      const error = await (async () => {
        for await (const chunk of filePieceBody(handle, pieces[1])) {
          sent.push(chunk);
        }
      })().catch(error => error);

      expect(error).toBeInstanceOf(ShortReadError);
      expect(concat(sent).length).toBeLessThan(MEMBER);
    } finally {
      await handle.close();
    }
  });

  it('ends the piece before a damaged header on a stream, then throws', async () => {
    const tar = archive(file('a', KIB), file('b', KIB), file('c', KIB));
    tar[2 * MEMBER] ^= 0xff;
    const pieces = new StreamPieces(slowStream(tar), 1024 ** 2);

    const first = await read((await pieces.next())!);

    expect(entries(first)).toEqual(['0:a', '0:b']);
    expect(pieces.end).toBe(2 * MEMBER);
    await expect(pieces.next()).rejects.toThrow(
      `The header at byte ${2 * MEMBER} is damaged.`
    );
  });

  it('refuses the next piece while a body is unfinished', async () => {
    const pieces = new StreamPieces(slowStream(archive(file('a', KIB))), 2048);

    await pieces.next();

    await expect(pieces.next()).rejects.toThrow("wasn't sent in full");
  });

  it('ends the piece of a stream cut off between entries, then throws', async () => {
    const pieces = new StreamPieces(
      slowStream(concat([file('a', KIB), file('b', KIB)])),
      1024 ** 2
    );

    expect(entries(await read((await pieces.next())!))).toEqual(['0:a', '0:b']);
    expect([pieces.start, pieces.end]).toEqual([0, 2 * MEMBER]);
    await expect(pieces.next()).rejects.toThrow('The archive looks cut off.');
  });

  it('refuses an empty stream', async () => {
    await expect(
      new StreamPieces(slowStream(Buffer.alloc(0)), 2048).next()
    ).rejects.toThrow(/^The archive is empty\.$/);
  });

  it('refuses gzip on a stream before sending anything', async () => {
    const gzip = concat([Buffer.from([0x1f, 0x8b, 8, 0]), Buffer.alloc(1020)]);

    await expect(
      new StreamPieces(slowStream(gzip), 2048).next()
    ).rejects.toThrow('Pipe it through gunzip -c first.');
  });

  it('fails the body of a stream that ends in the middle of an entry', async () => {
    const tar = file('a', KIB).subarray(0, 700);
    const body = (await new StreamPieces(slowStream(tar), 2048).next())!;

    await expect(read(body)).rejects.toThrow(
      'It ends in the middle of the entry a.'
    );
  });
});
