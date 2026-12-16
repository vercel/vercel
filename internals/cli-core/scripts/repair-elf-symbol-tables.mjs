// Repair the dynamic symbol tables that postject (pkg's SEA injector) corrupts
// in some Linux Node binaries, then verify every symbol the base Node exports
// can be found the way the dynamic loader finds it.
//
// postject's LIEF rewrites .gnu.hash and .dynstr when it moves the image to
// make room for the SEA blob. For the arm64 musl Node from the official
// node:*-alpine image, the rewritten .gnu.hash has an empty bloom filter and
// buckets, some .dynsym entries point at the wrong strings, and almost every
// .dynsym value keeps its pre-shift address. musl's dlsym() then finds nothing
// in the executable, so Node-API addons that resolve napi_* at runtime
// (napi-rs builds such as rolldown and oxc) abort with "Node-API symbol ...
// has not been loaded".
// https://github.com/nodejs/node/issues/61483
//
// Rebuild those tables from the base Node: restore .gnu.hash, .dynstr,
// .gnu.version_r and the string-valued .dynamic entries, which hold no
// addresses, and rewrite each .dynsym entry from the base with its value moved
// by however far postject moved its section. Everything else postject wrote is
// kept. The result must resolve every exported symbol through .gnu.hash, and
// every exported function to the same bytes as in the base. A binary that
// already passes that check is left untouched.
//
// Usage: repair-elf-symbol-tables.mjs <base node> <packaged binary>
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SHT_NOBITS = 8;
const SHN_UNDEF = 0;
const SHN_LORESERVE = 0xff00;
const STT_OBJECT = 1;
const STT_FUNC = 2;
const STT_TLS = 6;
const SHF_EXECINSTR = 4;
const FUNCTION_BYTES = 16;
const DT_NULL = 0n;
// DT_NEEDED, DT_SONAME, DT_RPATH, DT_RUNPATH: values are .dynstr offsets.
const STRING_TAGS = new Set([1n, 14n, 15n, 29n]);
const RESTORED_SECTIONS = [
  '.gnu.hash',
  '.dynstr',
  '.gnu.version',
  '.gnu.version_r',
];

function cString(buf, offset) {
  const end = buf.indexOf(0, offset);
  return buf.toString('latin1', offset, end === -1 ? buf.length : end);
}

/** Section headers of a little-endian ELF64 file, keyed by name. */
export function readSections(buf) {
  if (
    buf.readUInt32BE(0) !== 0x7f454c46 ||
    buf[4] !== 2 /* ELFCLASS64 */ ||
    buf[5] !== 1 /* ELFDATA2LSB */
  ) {
    throw new Error('Not a little-endian ELF64 file');
  }
  const shoff = Number(buf.readBigUInt64LE(0x28));
  const shentsize = buf.readUInt16LE(0x3a);
  const shnum = buf.readUInt16LE(0x3c);
  const shstrndx = buf.readUInt16LE(0x3e);
  const headers = [];
  for (let i = 0; i < shnum; i++) {
    const at = shoff + i * shentsize;
    headers.push({
      index: i,
      nameOffset: buf.readUInt32LE(at),
      type: buf.readUInt32LE(at + 4),
      flags: Number(buf.readBigUInt64LE(at + 8)),
      addr: buf.readBigUInt64LE(at + 0x10),
      offset: Number(buf.readBigUInt64LE(at + 0x18)),
      size: Number(buf.readBigUInt64LE(at + 0x20)),
    });
  }
  const names = headers[shstrndx].offset;
  const sections = new Map();
  for (const header of headers) {
    header.name = cString(buf, names + header.nameOffset);
    sections.set(header.name, header);
  }
  sections.byIndex = headers;
  return sections;
}

function section(sections, name) {
  const found = sections.get(name);
  if (!found || found.type === SHT_NOBITS) {
    throw new Error(`Missing ${name} section`);
  }
  return found;
}

export function gnuHash(name) {
  let h = 5381;
  for (let i = 0; i < name.length; i++) {
    h = (Math.imul(h, 33) + name.charCodeAt(i)) >>> 0;
  }
  return h;
}

/** Defined global/weak .dynsym entries, as the dynamic loader would export. */
function exportedSymbols(buf, sections) {
  const dynsym = section(sections, '.dynsym');
  const dynstr = section(sections, '.dynstr');
  const symbols = [];
  for (let at = dynsym.offset; at < dynsym.offset + dynsym.size; at += 24) {
    const bind = buf[at + 4] >> 4;
    const shndx = buf.readUInt16LE(at + 6);
    const value = buf.readBigUInt64LE(at + 8);
    if (shndx === SHN_UNDEF || value === 0n || (bind !== 1 && bind !== 2)) {
      continue;
    }
    symbols.push({
      name: cString(buf, dynstr.offset + buf.readUInt32LE(at)),
      type: buf[at + 4] & 0xf,
      shndx,
      value,
      size: Number(buf.readBigUInt64LE(at + 16)),
    });
  }
  return symbols;
}

/**
 * musl's gnu_lookup_filtered(): the .dynsym index that .gnu.hash leads to for
 * `name`, or -1.
 */
export function gnuLookup(buf, sections, name) {
  const hash = section(sections, '.gnu.hash').offset;
  const dynsym = section(sections, '.dynsym').offset;
  const dynstr = section(sections, '.dynstr').offset;
  const versym = sections.get('.gnu.version')?.offset;
  const nbuckets = buf.readUInt32LE(hash);
  const symoffset = buf.readUInt32LE(hash + 4);
  const bloomSize = buf.readUInt32LE(hash + 8);
  const shift = buf.readUInt32LE(hash + 12);
  if (nbuckets === 0 || bloomSize === 0) return -1;
  const h1 = gnuHash(name);
  const word = buf.readBigUInt64LE(
    hash + 16 + 8 * (Math.floor(h1 / 64) & (bloomSize - 1))
  );
  if (!((word >> BigInt(h1 % 64)) & 1n)) return -1;
  if (!((word >> BigInt((h1 >>> shift) % 64)) & 1n)) return -1;
  const buckets = hash + 16 + 8 * bloomSize;
  let i = buf.readUInt32LE(buckets + 4 * (h1 % nbuckets));
  if (i === 0 || i < symoffset) return -1;
  let chain = buckets + 4 * nbuckets + 4 * (i - symoffset);
  for (;;) {
    const h2 = buf.readUInt32LE(chain);
    // musl skips symbols whose version is hidden (versym bit 15).
    const hidden =
      versym !== undefined && (buf.readUInt16LE(versym + 2 * i) & 0x8000) !== 0;
    if ((h1 | 1) === (h2 | 1) && !hidden) {
      const nameOffset = buf.readUInt32LE(dynsym + 24 * i);
      if (cString(buf, dynstr + nameOffset) === name) return i;
    }
    if (h2 & 1) return -1;
    i++;
    chain += 4;
  }
}

function functionBytes(buf, sections, shndx, value, size) {
  const sec = sections.byIndex[shndx];
  if (!sec || sec.type === SHT_NOBITS || !(sec.flags & SHF_EXECINSTR)) {
    return null;
  }
  const offset = sec.offset + Number(value - sec.addr);
  const length = Math.min(size, FUNCTION_BYTES);
  if (offset < sec.offset || offset + length > sec.offset + sec.size) {
    return null;
  }
  return buf.subarray(offset, offset + length);
}

function inSection(sections, shndx, value) {
  const sec = sections.byIndex[shndx];
  return (
    sec !== undefined &&
    value >= sec.addr &&
    value <= sec.addr + BigInt(sec.size)
  );
}

/**
 * Names the base exports that `binary` can't resolve: not found through
 * .gnu.hash, an address outside the symbol's section, or a function whose
 * bytes differ from the base's.
 */
export function missingSymbols(base, binary) {
  const baseSections = readSections(base);
  const binarySections = readSections(binary);
  const dynsym = section(binarySections, '.dynsym');
  return exportedSymbols(base, baseSections)
    .filter(symbol => {
      const index = gnuLookup(binary, binarySections, symbol.name);
      if (index < 0) return true;
      const at = dynsym.offset + 24 * index;
      const shndx = binary.readUInt16LE(at + 6);
      const value = binary.readBigUInt64LE(at + 8);
      // Linker markers such as __bss_start are untyped, size 0, and can sit
      // just outside their section; only check real objects and functions.
      if (
        (symbol.type === STT_OBJECT || symbol.type === STT_FUNC) &&
        symbol.size > 0 &&
        shndx < SHN_LORESERVE &&
        !inSection(binarySections, shndx, value)
      ) {
        return true;
      }
      if (symbol.type !== STT_FUNC || symbol.size === 0) return false;
      const expected = functionBytes(
        base,
        baseSections,
        symbol.shndx,
        symbol.value,
        symbol.size
      );
      if (!expected) return false;
      const actual = functionBytes(
        binary,
        binarySections,
        shndx,
        value,
        symbol.size
      );
      return !actual?.equals(expected);
    })
    .map(symbol => symbol.name);
}

function dynamicEntries(buf, dynamic) {
  const entries = [];
  for (let at = dynamic.offset; at < dynamic.offset + dynamic.size; at += 16) {
    const tag = buf.readBigInt64LE(at);
    if (tag === DT_NULL) break;
    entries.push({ at, tag, value: buf.readBigUInt64LE(at + 8) });
  }
  return entries;
}

/**
 * A copy of `binary` with the base's address-free symbol tables and its
 * .dynsym entries rebased onto `binary`'s section addresses.
 */
export function restoreSymbolTables(base, binary) {
  const baseSections = readSections(base);
  const binarySections = readSections(binary);
  const out = Buffer.from(binary);

  for (const name of [...RESTORED_SECTIONS, '.dynsym']) {
    const a = section(baseSections, name);
    const b = section(binarySections, name);
    if (a.size !== b.size) {
      throw new Error(
        `${name} size changed (${a.size} -> ${b.size}); cannot restore it`
      );
    }
  }

  // .gnu.version and the relocations postject kept index .dynsym by
  // position, so the entries must still be in the base's order. Compare the
  // fields postject doesn't rewrite and refuse anything that moved.
  const baseSym = section(baseSections, '.dynsym');
  const outSym = section(binarySections, '.dynsym');
  for (let i = 0; i < baseSym.size; i += 24) {
    const a = baseSym.offset + i;
    const b = outSym.offset + i;
    if (
      base.readUInt16LE(a + 4) !== binary.readUInt16LE(b + 4) ||
      base.readBigUInt64LE(a + 16) !== binary.readBigUInt64LE(b + 16)
    ) {
      throw new Error(
        `.dynsym entry ${i / 24} differs from the base Node's; the table was reordered, so it cannot be restored`
      );
    }
  }

  for (const name of RESTORED_SECTIONS) {
    const a = section(baseSections, name);
    const b = section(binarySections, name);
    base.copy(out, b.offset, a.offset, a.offset + a.size);
  }

  // Each Elf64_Sym from the base, pointing at the same-named section in the
  // output, with its value moved as far as that section moved. TLS values are
  // offsets into the TLS segment; undefined and special entries don't move.
  for (let i = 0; i < baseSym.size; i += 24) {
    const from = baseSym.offset + i;
    const to = outSym.offset + i;
    base.copy(out, to, from, from + 24);
    const shndx = base.readUInt16LE(from + 6);
    if (shndx === SHN_UNDEF || shndx >= SHN_LORESERVE) continue;
    const baseSection = baseSections.byIndex[shndx];
    const outSection = baseSection && binarySections.get(baseSection.name);
    if (!outSection) {
      throw new Error(`No output section for .dynsym entry ${i / 24}`);
    }
    out.writeUInt16LE(outSection.index, to + 6);
    if ((base[from + 4] & 0xf) === STT_TLS) continue;
    const value = base.readBigUInt64LE(from + 8);
    out.writeBigUInt64LE(value + outSection.addr - baseSection.addr, to + 8);
  }

  const baseStrings = dynamicEntries(
    base,
    section(baseSections, '.dynamic')
  ).filter(entry => STRING_TAGS.has(entry.tag));
  const outStrings = dynamicEntries(
    out,
    section(binarySections, '.dynamic')
  ).filter(entry => STRING_TAGS.has(entry.tag));
  if (
    baseStrings.length !== outStrings.length ||
    baseStrings.some((entry, i) => entry.tag !== outStrings[i].tag)
  ) {
    throw new Error(
      'String-valued .dynamic entries differ; cannot restore them'
    );
  }
  outStrings.forEach((entry, i) => {
    out.writeBigUInt64LE(baseStrings[i].value, entry.at + 8);
  });
  return out;
}

/**
 * Repair `binary` in place if needed. Returns how many exports were
 * unresolvable before the repair; 0 means it was intact and left untouched.
 */
export function repairBinary(basePath, binaryPath) {
  const base = readFileSync(basePath);
  const binary = readFileSync(binaryPath);
  const missing = missingSymbols(base, binary);
  if (missing.length === 0) return 0;

  const repaired = restoreSymbolTables(base, binary);
  const stillMissing = missingSymbols(base, repaired);
  if (stillMissing.length > 0) {
    throw new Error(
      `${stillMissing.length} exported symbol(s) are still unresolvable after repair, e.g. ${stillMissing.slice(0, 5).join(', ')}`
    );
  }
  writeFileSync(binaryPath, repaired);
  return missing.length;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [basePath, binaryPath] = process.argv.slice(2);
  if (!basePath || !binaryPath) {
    console.error(
      'Usage: repair-elf-symbol-tables.mjs <base node> <packaged binary>'
    );
    process.exit(2);
  }
  const repaired = repairBinary(basePath, binaryPath);
  console.log(
    repaired
      ? `Repaired ${binaryPath}: restored dynamic symbol tables (${repaired} exported symbol(s) were unresolvable)`
      : `${binaryPath}: dynamic symbol tables intact`
  );
}
