import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  gnuHash,
  missingSymbols,
  readSections,
  restoreSymbolTables,
} from '../../../scripts/repair-elf-symbol-tables.mjs';

const node = readFileSync(process.execPath);
const isElf64 =
  node.readUInt32BE(0) === 0x7f454c46 && node[4] === 2 && node[5] === 1;

function sectionOf(buf: Buffer, name: string) {
  const found = readSections(buf).get(name);
  if (!found) throw new Error(`Missing ${name}`);
  return found;
}

// Reproduce what postject does to the arm64 musl Node: move a section up a
// page without updating the .dynsym values that point into it, keep the
// .gnu.hash header but zero its bloom filter and buckets, and point some
// .dynsym names at other strings.
function corrupt() {
  const out = readFileSync(process.execPath);
  const text = sectionOf(out, '.text');
  const shoff = Number(out.readBigUInt64LE(0x28));
  const shentsize = out.readUInt16LE(0x3a);
  out.writeBigUInt64LE(
    text.addr + 0x1000n,
    shoff + text.index * shentsize + 0x10
  );

  const hash = sectionOf(out, '.gnu.hash');
  const nbuckets = out.readUInt32LE(hash.offset);
  const bloomSize = out.readUInt32LE(hash.offset + 8);
  out.fill(
    0,
    hash.offset + 16,
    hash.offset + 16 + 8 * bloomSize + 4 * nbuckets
  );

  const dynsym = sectionOf(out, '.dynsym');
  for (let i = 1; i < 20; i++) {
    out.writeUInt32LE(i * 7, dynsym.offset + 24 * i);
  }
  return out;
}

describe('gnuHash()', () => {
  it('matches the GNU hash function', () => {
    expect(gnuHash('')).toBe(0x1505);
    expect(gnuHash('printf')).toBe(0x156b2bb8);
  });
});

describe.runIf(isElf64)('repairing a Linux Node binary', () => {
  it('resolves every export in an intact binary', () => {
    expect(missingSymbols(node, node)).toEqual([]);
  });

  it('restores the tables and moves values with their section', () => {
    const corrupted = corrupt();
    expect(missingSymbols(node, corrupted).length).toBeGreaterThan(0);

    const repaired = restoreSymbolTables(node, corrupted);
    expect(missingSymbols(node, repaired)).toEqual([]);

    const text = sectionOf(node, '.text');
    const before = sectionOf(node, '.dynsym');
    const after = sectionOf(repaired, '.dynsym');
    let moved = 0;
    for (let i = 0; i < before.size; i += 24) {
      if (node.readUInt16LE(before.offset + i + 6) !== text.index) continue;
      expect(repaired.readBigUInt64LE(after.offset + i + 8)).toBe(
        node.readBigUInt64LE(before.offset + i + 8) + 0x1000n
      );
      moved++;
    }
    expect(moved).toBeGreaterThan(0);
  });

  it('refuses a .dynsym table whose entries were reordered', () => {
    const corrupted = corrupt();
    const dynsym = sectionOf(corrupted, '.dynsym');
    const size = dynsym.offset + 24 * 2 + 16;
    corrupted.writeBigUInt64LE(corrupted.readBigUInt64LE(size) + 1n, size);
    expect(() => restoreSymbolTables(node, corrupted)).toThrow(
      /\.dynsym entry 2 differs/
    );
  });
});

describe('build-binary-musl.sh', () => {
  it('repairs the binary before smoke testing it', () => {
    const script = readFileSync(
      join(__dirname, '../../../scripts/build-binary-musl.sh'),
      'utf8'
    );
    const build = script.indexOf('node scripts/build-binary.mjs');
    const repair = script.indexOf(
      'node scripts/repair-elf-symbol-tables.mjs "$(command -v node)" "$OUTPUT"'
    );
    const smoke = script.indexOf('node scripts/smoke-test-binary.mjs');
    expect(build).toBeGreaterThan(-1);
    expect(repair).toBeGreaterThan(build);
    expect(smoke).toBeGreaterThan(repair);
  });
});
