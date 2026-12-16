import { createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';
import bytes from 'bytes';
import { remoteText } from '../../util/output/remote-text';

const BLOCK = 512;
const END_OF_ARCHIVE = Buffer.alloc(2 * BLOCK);
/** The edge takes request bodies up to 2 GiB, so no piece can be larger. */
export const MAX_PIECE_SIZE = 2 * 1024 ** 3;
export const DEFAULT_PIECE_SIZE = 1024 ** 3;
export const MIN_PIECE_SIZE = 4 * BLOCK;
/** As in Go's archive/tar, which reads the archive on the other end. */
const MAX_EXTENDED_HEADER = 1024 ** 2;
const HEADER_ONLY_TYPES = new Set(['1', '2', '3', '4', '5', '6']);

/** An archive that can't be read, or split into pieces the API takes. */
export class ArchiveError extends Error {
  constructor(
    message: string,
    readonly offset: number,
    /** The input ended between entries, so there's no piece after it. */
    readonly cutOff = false
  ) {
    super(message);
  }
}

/** The archive file got shorter after it was planned. */
export class ShortReadError extends ArchiveError {
  constructor(position: number, end: number) {
    super(
      `The file got shorter after the import started. It ends at byte ${position}, before byte ${end}.`,
      position
    );
  }
}

/** The archive file changed after it was checked. */
export class ArchiveChangedError extends Error {
  constructor() {
    super('The archive file changed after it was checked.');
  }
}

interface Member {
  /** The entry's header and any pax, GNU long-name or sparse blocks with it. */
  headers: Buffer[];
  headerBytes: number;
  /** The entry's data, padded to whole blocks. */
  dataBytes: number;
  name: string;
  /** A pax global header, which applies to every entry after it. */
  global: boolean;
}

const memberBytes = (member: Member) => member.headerBytes + member.dataBytes;
const padded = (size: number) => Math.ceil(size / BLOCK) * BLOCK;

/**
 * Reads the headers of the next entry, or null at the end of the archive.
 * `read` returns fewer bytes than asked for only at the end of the input.
 * With `endRequired`, input that ends without the end-of-archive marker is
 * an error, since a stream that was cut off can end between entries.
 */
async function readMember(
  read: (length: number) => Promise<Buffer>,
  offset: number,
  endRequired = false
): Promise<Member | null> {
  const headers: Buffer[] = [];
  let headerBytes = 0;
  let paxSize: number | undefined;
  let paxPath: string | undefined;
  let longName: string | undefined;
  const take = async (length: number) => {
    const block = await read(length);
    if (block.length < length) {
      throw new ArchiveError(
        `It ends in the middle of the entry at byte ${offset}.`,
        offset
      );
    }
    headers.push(block);
    headerBytes += length;
    return block;
  };
  for (;;) {
    const at = offset + headerBytes;
    const header = await read(BLOCK);
    if (header.length === 0 && headerBytes === 0) {
      if (!endRequired) return null;
      throw new ArchiveError(
        at === 0
          ? 'The archive is empty.'
          : `The archive looks cut off. It stops after the entry that ends at byte ${at}, without the empty blocks that end a tar archive.`,
        at,
        true
      );
    }
    if (header.length < BLOCK) {
      throw new ArchiveError(
        `It ends in the middle of a header at byte ${at}.`,
        at
      );
    }
    if (header.every(byte => byte === 0)) {
      if (headerBytes === 0) {
        // As in Go's archive/tar, which reads the archive on the other end:
        // two empty blocks, or one at the end of the input, end the archive,
        // and one followed by anything else is damage.
        const next = await read(BLOCK);
        if (next.length === 0 || next.every(byte => byte === 0)) return null;
        throw new ArchiveError(
          `It isn't a valid tar archive. The empty block at byte ${at} is followed by more data instead of a second empty block.`,
          at
        );
      }
      throw new ArchiveError(
        `The entry at byte ${offset} has no header.`,
        offset
      );
    }
    if (!validChecksum(header)) {
      throw new ArchiveError(
        at === 0 && header[0] === 0x1f && header[1] === 0x8b
          ? "It's compressed with gzip, and an import takes an uncompressed tar archive. Pipe it through gunzip -c first."
          : `It isn't a valid tar archive. The header at byte ${at} is damaged.`,
        at
      );
    }
    headers.push(header);
    headerBytes += BLOCK;
    const type = String.fromCharCode(header[156]);
    const size = readNumber(header, 124, 12, at);
    if (type === 'x' || type === 'g' || type === 'L' || type === 'K') {
      if (size > MAX_EXTENDED_HEADER) {
        throw new ArchiveError(
          `The extended header at byte ${at} is larger than ${bytes(MAX_EXTENDED_HEADER)}.`,
          at
        );
      }
      const data = (await take(padded(size))).subarray(0, size);
      if (type === 'g') {
        return { headers, headerBytes, dataBytes: 0, name: '', global: true };
      }
      if (type === 'x') {
        const records = readPaxRecords(data, at);
        const recordedSize = records.get('size');
        if (recordedSize !== undefined) {
          paxSize = /^\d+$/.test(recordedSize) ? Number(recordedSize) : NaN;
        }
        paxPath = records.get('path') ?? paxPath;
        if (paxSize !== undefined && !Number.isSafeInteger(paxSize)) {
          throw new ArchiveError(
            `The extended header at byte ${at} has an invalid size.`,
            at
          );
        }
      } else if (type === 'L') {
        longName = cString(data);
      }
      continue;
    }
    // An old GNU sparse entry keeps the rest of its map in blocks of its own.
    if (type === 'S' && header[482] !== 0) {
      while ((await take(BLOCK))[504] !== 0);
    }
    return {
      headers,
      headerBytes,
      dataBytes: HEADER_ONLY_TYPES.has(type) ? 0 : padded(paxSize ?? size),
      name: paxPath ?? longName ?? ustarName(header),
      global: false,
    };
  }
}

function validChecksum(header: Buffer) {
  let unsigned = 0;
  let signed = 0;
  for (let i = 0; i < BLOCK; i++) {
    const byte = i >= 148 && i < 156 ? 0x20 : header[i];
    unsigned += byte;
    signed += byte > 0x7f ? byte - 0x100 : byte;
  }
  const field = header.subarray(148, 156).toString('latin1');
  const stored = Number.parseInt(field.replace(/[\0 ]+$/g, '').trim(), 8);
  return stored === unsigned || stored === signed;
}

function readNumber(header: Buffer, start: number, length: number, at: number) {
  const field = header.subarray(start, start + length);
  let value: number;
  if (field[0] & 0x80) {
    // GNU base-256, for sizes past the 8 GiB that octal fits.
    if (field[0] !== 0x80) value = Number.NaN;
    else value = Number(BigInt(`0x${field.subarray(1).toString('hex')}`));
  } else {
    const text = field.toString('latin1').replace(/\0.*$/s, '').trim();
    value = text === '' ? 0 : /^[0-7]+$/.test(text) ? parseInt(text, 8) : NaN;
  }
  if (!Number.isSafeInteger(value)) {
    throw new ArchiveError(`The header at byte ${at} has an invalid size.`, at);
  }
  return value;
}

function readPaxRecords(data: Buffer, at: number) {
  const records = new Map<string, string>();
  let position = 0;
  while (position < data.length) {
    const space = data.indexOf(0x20, position);
    const length = Number(data.subarray(position, space).toString('latin1'));
    const record = data.subarray(space + 1, position + length);
    const equals = record.indexOf(0x3d);
    if (
      space < 0 ||
      !Number.isSafeInteger(length) ||
      length <= space - position ||
      position + length > data.length ||
      record[record.length - 1] !== 0x0a ||
      equals < 0
    ) {
      throw new ArchiveError(
        `The extended header at byte ${at} is damaged.`,
        at
      );
    }
    records.set(
      record.subarray(0, equals).toString('utf8'),
      record.subarray(equals + 1, record.length - 1).toString('utf8')
    );
    position += length;
  }
  return records;
}

function cString(data: Buffer) {
  const end = data.indexOf(0);
  return data.subarray(0, end < 0 ? data.length : end).toString('utf8');
}

function ustarName(header: Buffer) {
  const name = cString(header.subarray(0, 100));
  const posix = header.subarray(257, 263).toString('latin1') === 'ustar\0';
  const prefix = posix ? cString(header.subarray(345, 500)) : '';
  return prefix ? `${prefix}/${name}` : name;
}

/**
 * Packs entries into pieces in order. A piece takes entries until the next
 * one would take it past the piece size, and an entry larger than that goes
 * alone. Each piece after the first starts with the pax global headers that
 * came before it, so they still apply to its entries.
 */
class Packer {
  private globals: Buffer[] = [];
  private globalBytes = 0;
  private bytes = 0;
  private entries = 0;

  constructor(private readonly pieceSize: number) {}

  /** Places an entry, and returns the next piece's prefix when it starts one. */
  place(member: Member, offset: number): Buffer[] | undefined {
    const length = memberBytes(member);
    let prefix: Buffer[] | undefined;
    if (
      this.entries > 0 &&
      this.bytes + length + END_OF_ARCHIVE.length > this.pieceSize
    ) {
      prefix = [...this.globals];
      this.bytes = this.globalBytes;
      this.entries = 0;
    }
    if (this.bytes + length + END_OF_ARCHIVE.length > MAX_PIECE_SIZE) {
      const name = remoteText(member.name) || `at byte ${offset}`;
      throw new ArchiveError(
        `The entry ${name} is ${bytes(member.dataBytes)}, and an entry can't be split, so it has to fit in one import of at most ${bytes(MAX_PIECE_SIZE)}.`,
        offset
      );
    }
    this.bytes += length;
    if (member.global) {
      this.globals.push(...member.headers);
      this.globalBytes += member.headerBytes;
      if (this.globalBytes > MAX_EXTENDED_HEADER) {
        throw new ArchiveError(
          `Its global headers add up to more than ${bytes(MAX_EXTENDED_HEADER)}.`,
          offset
        );
      }
    } else {
      this.entries++;
    }
    return prefix;
  }
}

export interface FilePiece {
  number: number;
  /** Where the piece's entries start and end in the file. */
  start: number;
  end: number;
  prefix: Buffer[];
  /** The archive as it is, when it fits in one piece. */
  whole: boolean;
  size: number;
}

/**
 * Splits an archive file into pieces by reading only its headers. A file
 * that fits in one piece is sent as it is, so it isn't read here, unless
 * `split` asks for its entries to be sent with the CLI's own end of archive,
 * as a checked import needs: what tar pads after the end can be longer than
 * the check holds back.
 */
export async function planFilePieces(
  handle: FileHandle,
  fileSize: number,
  pieceSize: number,
  { split = false }: { split?: boolean } = {}
): Promise<FilePiece[]> {
  if (fileSize <= pieceSize) {
    if (split) {
      // A file that fits stays one piece, with room for the end blocks the
      // CLI adds.
      return planOpenFile(
        handle,
        fileSize,
        Math.min(MAX_PIECE_SIZE, fileSize + END_OF_ARCHIVE.length)
      );
    }
    return [
      {
        number: 1,
        start: 0,
        end: fileSize,
        prefix: [],
        whole: true,
        size: fileSize,
      },
    ];
  }
  return planOpenFile(handle, fileSize, pieceSize);
}

async function planOpenFile(
  handle: FileHandle,
  fileSize: number,
  pieceSize: number
) {
  const packer = new Packer(pieceSize);
  const pieces: FilePiece[] = [];
  let position = 0;
  const read = async (length: number) => {
    const buffer = new Uint8Array(length);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    position += bytesRead;
    return Buffer.from(buffer.buffer, 0, bytesRead);
  };
  let piece: FilePiece = {
    number: 1,
    start: 0,
    end: 0,
    prefix: [],
    whole: false,
    size: END_OF_ARCHIVE.length,
  };
  for (;;) {
    const offset = position;
    const member = await readMember(read, offset);
    if (!member) break;
    const prefix = packer.place(member, offset);
    if (prefix) {
      pieces.push(piece);
      piece = {
        number: piece.number + 1,
        start: offset,
        end: offset,
        prefix,
        whole: false,
        size: byteLength(prefix) + END_OF_ARCHIVE.length,
      };
    }
    position = offset + memberBytes(member);
    if (position > fileSize) {
      throw new ArchiveError(
        `It ends in the middle of the entry at byte ${offset}.`,
        offset
      );
    }
    piece.end = position;
    piece.size += memberBytes(member);
  }
  pieces.push(piece);
  return pieces;
}

const byteLength = (buffers: Buffer[]) =>
  buffers.reduce((total, buffer) => total + buffer.length, 0);

const FILE_CHUNK = 64 * 1024;
/**
 * What a checked range holds back until it matches. A checked piece ends at
 * its last entry, and the CLI adds the end of the archive only after the
 * check, so the API can't see the archive end before the check passes.
 */
const HOLD_BACK = 64 * 1024;

/**
 * The hash of a piece covers the prefix it's sent with as well as its range
 * of the file, so an approval covers every byte the piece sends.
 */
function pieceHash(prefix: Buffer[]) {
  const hash = createHash('sha256');
  for (const buffer of prefix) {
    hash.update(
      new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.length)
    );
  }
  return hash;
}

/**
 * Reads a range of the file. With `check`, the SHA-256 of the piece, it
 * holds back the last bytes until the piece matches, and throws
 * `ArchiveChangedError` when it doesn't, or when the file is shorter, so a
 * request never ends with bytes that weren't checked. `check.onMatch` runs
 * once the whole range matched.
 */
async function* readRange(
  handle: FileHandle,
  start: number,
  end: number,
  check?: { expected: string; prefix: Buffer[]; onMatch?: () => void }
) {
  const hash = check === undefined ? undefined : pieceHash(check.prefix);
  const held: Buffer[] = [];
  let heldBytes = 0;
  for (let position = start; position < end; ) {
    const length = Math.min(FILE_CHUNK, end - position);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(
      new Uint8Array(buffer.buffer, buffer.byteOffset, length),
      0,
      length,
      position
    );
    if (bytesRead === 0) {
      // Ending the body here would send a cut-off entry as a whole archive.
      if (hash) throw new ArchiveChangedError();
      throw new ShortReadError(position, end);
    }
    const chunk = buffer.subarray(0, bytesRead);
    position += bytesRead;
    if (!hash) {
      yield chunk;
      continue;
    }
    hash.update(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length));
    held.push(chunk);
    heldBytes += chunk.length;
    while (heldBytes - held[0].length >= HOLD_BACK) {
      const next = held.shift()!;
      heldBytes -= next.length;
      yield next;
    }
  }
  if (hash && check) {
    if (hash.digest('hex') !== check.expected) throw new ArchiveChangedError();
    check.onMatch?.();
  }
  yield* held;
}

/**
 * Hashes the part of the file each piece sends, through the handle the
 * pieces are then read from. A file shorter than its plan has changed.
 */
export async function hashFilePieces(
  handle: FileHandle,
  pieces: FilePiece[]
): Promise<string[]> {
  const hashes: string[] = [];
  for (const piece of pieces) {
    const hash = pieceHash(piece.prefix);
    try {
      for await (const chunk of readRange(handle, piece.start, piece.end)) {
        hash.update(
          new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length)
        );
      }
    } catch (error) {
      if (error instanceof ShortReadError) throw new ArchiveChangedError();
      throw error;
    }
    hashes.push(hash.digest('hex'));
  }
  return hashes;
}

/**
 * The body of a piece of an archive file, read when it's sent. With `hash`,
 * from `hashFilePieces`, it fails before its end when the file changed, and
 * calls `onMatch` once the piece matched.
 */
export function filePieceBody(
  handle: FileHandle,
  piece: FilePiece,
  hash?: string,
  onMatch?: () => void
): Readable {
  return Readable.from(
    (async function* () {
      yield* piece.prefix;
      yield* readRange(
        handle,
        piece.start,
        piece.end,
        hash === undefined
          ? undefined
          : { expected: hash, prefix: piece.prefix, onMatch }
      );
      if (!piece.whole) yield END_OF_ARCHIVE;
    })(),
    { objectMode: false }
  );
}

/** Reads exact lengths from a stream that can only be read once. */
class StreamReader {
  private chunks: Buffer[] = [];
  private buffered = 0;
  private done = false;
  private readonly iterator: AsyncIterator<unknown>;

  constructor(input: Readable) {
    this.iterator = input[Symbol.asyncIterator]();
  }

  private async fill() {
    if (this.done) return false;
    const { value, done } = await this.iterator.next();
    if (done) {
      this.done = true;
      return false;
    }
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value as string);
    this.chunks.push(chunk);
    this.buffered += chunk.length;
    return true;
  }

  private take(length: number) {
    const all =
      this.chunks.length === 1
        ? this.chunks[0]
        : Buffer.concat(this.chunks as unknown as readonly Uint8Array[]);
    const taken = all.subarray(0, length);
    const rest = all.subarray(length);
    this.chunks = rest.length ? [rest] : [];
    this.buffered = rest.length;
    return taken;
  }

  /** Reads `length` bytes, or fewer at the end of the stream. */
  read = async (length: number) => {
    while (this.buffered < length && (await this.fill()));
    return this.take(Math.min(length, this.buffered));
  };

  /** Reads what's buffered, up to `length` bytes, or empty at the end. */
  async readSome(length: number) {
    if (this.buffered === 0) await this.fill();
    return this.take(Math.min(length, this.buffered));
  }
}

const DATA_CHUNK = 64 * 1024;

/**
 * Splits an archive on a stream, such as stdin, into pieces as it reads it,
 * holding only headers in memory. A piece has to be sent in full before the
 * next one is read. An archive that turns out to be damaged at an entry's
 * header ends the piece before that entry, and `next()` throws the error.
 */
export class StreamPieces {
  private readonly reader: StreamReader;
  private readonly packer: Packer;
  private offset = 0;
  private pending: { member: Member; prefix: Buffer[] } | undefined;
  private started = false;
  private sending = false;
  private ended = false;
  private failure: unknown;
  /** Where the entries of the latest piece start and end in the stream. */
  start = 0;
  end = 0;

  constructor(input: Readable, pieceSize: number) {
    this.reader = new StreamReader(input);
    this.packer = new Packer(pieceSize);
  }

  /** The next piece's body, or null after the last one. */
  async next(): Promise<Readable | null> {
    if (this.sending) {
      throw new Error("The piece before wasn't sent in full.");
    }
    if (this.failure !== undefined) throw this.failure;
    if (!this.started) {
      this.started = true;
      const member = await readMember(this.reader.read, 0, true);
      if (member) {
        this.packer.place(member, 0);
        this.pending = { member, prefix: [] };
      } else {
        this.ended = true;
      }
      return this.body();
    }
    if (this.ended || !this.pending) return null;
    return this.body();
  }

  private body() {
    this.sending = true;
    return Readable.from(this.chunks(this.pending), { objectMode: false });
  }

  private async *chunks(
    first: { member: Member; prefix: Buffer[] } | undefined
  ) {
    this.pending = undefined;
    this.start = this.offset;
    this.end = this.offset;
    if (first) {
      yield* first.prefix;
      let member: Member | undefined = first.member;
      while (member) {
        yield* member.headers;
        this.offset += member.headerBytes;
        for (let left = member.dataBytes; left > 0; ) {
          const chunk = await this.reader.readSome(Math.min(left, DATA_CHUNK));
          if (chunk.length === 0) {
            throw new ArchiveError(
              `It ends in the middle of the entry ${remoteText(member.name)}.`,
              this.offset
            );
          }
          left -= chunk.length;
          this.offset += chunk.length;
          yield chunk;
        }
        this.end = this.offset;
        member = await this.nextMember();
      }
    }
    this.sending = false;
    yield END_OF_ARCHIVE;
  }

  /** The next entry in this piece, if there's one. */
  private async nextMember(): Promise<Member | undefined> {
    try {
      const member = await readMember(this.reader.read, this.offset, true);
      if (!member) {
        this.ended = true;
        return undefined;
      }
      const prefix = this.packer.place(member, this.offset);
      if (prefix) {
        this.pending = { member, prefix };
        return undefined;
      }
      return member;
    } catch (error) {
      this.failure = error;
      return undefined;
    }
  }
}
