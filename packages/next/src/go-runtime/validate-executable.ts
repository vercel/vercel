import { open, type FileHandle } from 'node:fs/promises';

const ELF_HEADER_SIZE = 64;
const PROGRAM_HEADER_SIZE = 56;

function invalidExecutable(path: string, reason: string): Error {
  return new Error(
    `Invalid Go server executable at "${path}": ${reason}. ` +
      'The Next.js Go proof of concept requires a statically linked Linux x86_64 executable (CGO_ENABLED=0).'
  );
}

async function readExactly(
  file: FileHandle,
  size: number,
  offset: number,
  path: string
): Promise<Buffer> {
  const bytes = new Uint8Array(size);
  let bytesRead = 0;
  while (bytesRead < size) {
    const result = await file.read(
      bytes,
      bytesRead,
      size - bytesRead,
      offset + bytesRead
    );
    if (result.bytesRead === 0) {
      throw invalidExecutable(path, 'truncated ELF data');
    }
    bytesRead += result.bytesRead;
  }
  return Buffer.from(bytes.buffer);
}

function fileOffset(value: bigint, size: number, path: string): number {
  if (value > BigInt(size)) {
    throw invalidExecutable(path, 'ELF data extends beyond the file');
  }
  return Number(value);
}

/**
 * Reject producer binaries incompatible with the Linux x86_64 function runtime.
 * Check 64-bit little-endian ELF headers, segment bounds and the entrypoint,
 * and reject dynamic interpreters or library dependencies. Static PIE is allowed.
 */
export async function validateExecutable(path: string): Promise<void> {
  const file = await open(path, 'r');
  try {
    const stats = await file.stat();
    if (!stats.isFile() || stats.size < ELF_HEADER_SIZE) {
      throw invalidExecutable(path, 'expected an ELF executable file');
    }
    const header = await readExactly(file, ELF_HEADER_SIZE, 0, path);
    if (
      header.readUInt32BE(0) !== 0x7f454c46 ||
      header[4] !== 2 ||
      header[5] !== 1 ||
      header[6] !== 1 ||
      (header[7] !== 0 && header[7] !== 3) ||
      header.readUInt32LE(20) !== 1
    ) {
      throw invalidExecutable(path, 'expected a 64-bit little-endian ELF file');
    }
    const executableType = header.readUInt16LE(16);
    if (
      (executableType !== 2 && executableType !== 3) ||
      header.readUInt16LE(18) !== 62
    ) {
      throw invalidExecutable(path, 'expected an x86_64 executable');
    }
    const entrypoint = header.readBigUInt64LE(24);
    const programHeaderOffset = fileOffset(
      header.readBigUInt64LE(32),
      stats.size,
      path
    );
    const programHeaderCount = header.readUInt16LE(56);
    if (
      header.readUInt16LE(52) !== ELF_HEADER_SIZE ||
      header.readUInt16LE(54) !== PROGRAM_HEADER_SIZE ||
      programHeaderCount === 0 ||
      // Extended counts require section headers, which this small validator
      // deliberately does not interpret.
      programHeaderCount === 0xffff ||
      programHeaderOffset < ELF_HEADER_SIZE ||
      programHeaderOffset + programHeaderCount * PROGRAM_HEADER_SIZE >
        stats.size
    ) {
      throw invalidExecutable(path, 'invalid ELF program headers');
    }
    const programHeaders = await readExactly(
      file,
      programHeaderCount * PROGRAM_HEADER_SIZE,
      programHeaderOffset,
      path
    );
    let hasExecutableEntrypoint = false;
    for (let i = 0; i < programHeaderCount; i++) {
      const offset = i * PROGRAM_HEADER_SIZE;
      const type = programHeaders.readUInt32LE(offset);
      if (type === 3) {
        throw invalidExecutable(
          path,
          'dynamic ELF interpreters are unsupported'
        );
      }
      const dataOffset = fileOffset(
        programHeaders.readBigUInt64LE(offset + 8),
        stats.size,
        path
      );
      const dataSize = fileOffset(
        programHeaders.readBigUInt64LE(offset + 32),
        stats.size,
        path
      );
      if (dataOffset + dataSize > stats.size) {
        throw invalidExecutable(path, 'ELF segment extends beyond the file');
      }
      if (type === 1) {
        const address = programHeaders.readBigUInt64LE(offset + 16);
        const memorySize = programHeaders.readBigUInt64LE(offset + 40);
        if (memorySize < BigInt(dataSize)) {
          throw invalidExecutable(path, 'invalid ELF load segment');
        }
        if (
          programHeaders.readUInt32LE(offset + 4) & 1 &&
          entrypoint >= address &&
          entrypoint < address + BigInt(dataSize)
        ) {
          hasExecutableEntrypoint = true;
        }
      }
      if (type === 2) {
        // A static PIE can have a dynamic table without library dependencies.
        // Read bounded chunks rather than allocating a producer-sized table.
        if (dataSize % 16 !== 0) {
          throw invalidExecutable(path, 'invalid ELF dynamic table');
        }
        let hasTerminator = false;
        for (
          let dynamicOffset = 0;
          dynamicOffset < dataSize && !hasTerminator;
          dynamicOffset += 65536
        ) {
          const entries = await readExactly(
            file,
            Math.min(65536, dataSize - dynamicOffset),
            dataOffset + dynamicOffset,
            path
          );
          for (
            let entryOffset = 0;
            entryOffset < entries.length;
            entryOffset += 16
          ) {
            const tag = entries.readBigUInt64LE(entryOffset);
            if (tag === BigInt(1)) {
              throw invalidExecutable(
                path,
                'dynamic library dependencies are unsupported'
              );
            }
            if (tag === BigInt(0)) {
              hasTerminator = true;
              break;
            }
          }
        }
        if (!hasTerminator) {
          throw invalidExecutable(path, 'unterminated ELF dynamic table');
        }
      }
    }
    if (!hasExecutableEntrypoint) {
      throw invalidExecutable(
        path,
        'entrypoint is outside executable ELF load segments'
      );
    }
  } finally {
    await file.close();
  }
}
