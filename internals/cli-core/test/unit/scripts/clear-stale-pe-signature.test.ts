import { describe, expect, it } from 'vitest';
import {
  clearStalePeSignature,
  readSecurityDirectory,
} from '../../../scripts/clear-stale-pe-signature.mjs';

const PE = 0x40;
const OPTIONAL = PE + 24;
const SECURITY_ENTRY = OPTIONAL + 112 + 4 * 8;
const SECTION_START = 0x400;
const SECTION_END = 0x800;

// A minimal PE32+ file with one section at 0x400..0x800. `stale` reproduces
// what SEA injection leaves behind: the security directory still points at
// node.exe's old certificate offset, which is now inside section data.
function makePe(certificate: 'none' | 'stale' | 'valid') {
  const buf = Buffer.alloc(SECTION_END + (certificate === 'valid' ? 16 : 0));
  buf.write('MZ', 0, 'latin1');
  buf.writeUInt32LE(PE, 0x3c);
  buf.write('PE\0\0', PE, 'latin1');
  buf.writeUInt16LE(0x8664, PE + 4);
  buf.writeUInt16LE(1, PE + 6);
  buf.writeUInt16LE(240, PE + 20);
  buf.writeUInt16LE(0x20b, OPTIONAL);
  buf.writeUInt32LE(16, OPTIONAL + 108);
  const section = OPTIONAL + 240;
  buf.write('.rsrc', section, 'latin1');
  buf.writeUInt32LE(SECTION_END - SECTION_START, section + 16);
  buf.writeUInt32LE(SECTION_START, section + 20);
  buf.fill(0xab, SECTION_START, SECTION_END);
  if (certificate === 'stale') {
    buf.writeUInt32LE(SECTION_START + 0x100, SECURITY_ENTRY);
    buf.writeUInt32LE(0x80, SECURITY_ENTRY + 4);
  } else if (certificate === 'valid') {
    buf.writeUInt32LE(SECTION_END, SECURITY_ENTRY);
    buf.writeUInt32LE(16, SECURITY_ENTRY + 4);
    buf.writeUInt32LE(16, SECTION_END);
    buf.writeUInt16LE(0x0200, SECTION_END + 4);
    buf.writeUInt16LE(0x0002, SECTION_END + 6);
  }
  return buf;
}

describe('clearStalePeSignature', () => {
  it('zeroes a security directory that points into section data', () => {
    const buf = makePe('stale');
    const before = buf.toString('hex');
    expect(clearStalePeSignature(buf)).toBe('cleared');
    expect(readSecurityDirectory(buf)).toMatchObject({ offset: 0, size: 0 });
    // Only the 8-byte directory entry changed.
    const after = buf.toString('hex');
    const changed = [...before].filter((c, i) => c !== after[i]).length;
    expect(changed).toBeGreaterThan(0);
    expect(changed).toBeLessThanOrEqual(16);
    expect(before.slice(0, SECURITY_ENTRY * 2)).toBe(
      after.slice(0, SECURITY_ENTRY * 2)
    );
    expect(before.slice((SECURITY_ENTRY + 8) * 2)).toBe(
      after.slice((SECURITY_ENTRY + 8) * 2)
    );
  });

  it('zeroes a table at the end of the file without a certificate header', () => {
    const buf = makePe('valid');
    buf.fill(0, SECTION_END);
    expect(clearStalePeSignature(buf)).toBe('cleared');
  });

  it('leaves a real certificate table and unsigned files untouched', () => {
    for (const [kind, result] of [
      ['valid', 'signed'],
      ['none', 'unsigned'],
    ] as const) {
      const buf = makePe(kind);
      const before = buf.toString('hex');
      expect(clearStalePeSignature(buf)).toBe(result);
      expect(buf.toString('hex')).toBe(before);
    }
  });

  it('rejects files that are not PE executables', () => {
    expect(() => clearStalePeSignature(Buffer.alloc(0x100))).toThrow(
      /not a PE file/
    );
  });
});
