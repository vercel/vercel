// Clear the Authenticode certificate table entry that the official node.exe
// carries into the packaged Windows binary.
//
// node.exe is signed by the Node.js project, so its PE security directory
// points at a certificate table at the end of the file. pkg's SEA injector
// (postject) appends the CLI as a new .rsrc section starting at that same
// offset and keeps the directory entry, so it now points into section data
// instead of a certificate. Windows still runs the binary, but SignTool
// rejects it with 0x800700C1 (bad exe format) and it cannot be signed.
// Node's single-executable docs say to remove the signature before injecting.
//
// A certificate table is valid only as the last thing in the file, outside
// every section, and must start with a WIN_CERTIFICATE header. Anything else is
// stale: zero the directory entry so the binary is plainly unsigned. A valid
// table, such as one SignTool wrote, is left untouched.
//
// Usage: clear-stale-pe-signature.mjs <binary.exe>
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SECURITY_DIRECTORY = 4;
const WIN_CERT_REVISION_2_0 = 0x0200;
const WIN_CERT_TYPE_PKCS_SIGNED_DATA = 0x0002;

function fail(message) {
  throw new Error(`clear-stale-pe-signature: ${message}`);
}

/** Locate the security directory entry and the end of the last section. */
export function readSecurityDirectory(buf) {
  if (buf.length < 0x40 || buf.toString('latin1', 0, 2) !== 'MZ') {
    fail('not a PE file (no MZ header)');
  }
  const pe = buf.readUInt32LE(0x3c);
  if (pe + 24 > buf.length || buf.toString('latin1', pe, pe + 4) !== 'PE\0\0') {
    fail('not a PE file (no PE signature)');
  }
  const sections = buf.readUInt16LE(pe + 6);
  const optionalSize = buf.readUInt16LE(pe + 20);
  const optional = pe + 24;
  const magic = buf.readUInt16LE(optional);
  if (magic !== 0x10b && magic !== 0x20b) {
    fail(`unknown optional header magic 0x${magic.toString(16)}`);
  }
  const directories = optional + (magic === 0x20b ? 112 : 96);
  const count = buf.readUInt32LE(directories - 4);
  if (count <= SECURITY_DIRECTORY) {
    return { entry: -1, offset: 0, size: 0, sectionsEnd: 0 };
  }
  const entry = directories + SECURITY_DIRECTORY * 8;
  let sectionsEnd = 0;
  const table = optional + optionalSize;
  for (let i = 0; i < sections; i++) {
    const header = table + i * 40;
    const rawSize = buf.readUInt32LE(header + 16);
    const rawPointer = buf.readUInt32LE(header + 20);
    if (rawSize > 0) sectionsEnd = Math.max(sectionsEnd, rawPointer + rawSize);
  }
  return {
    entry,
    offset: buf.readUInt32LE(entry),
    size: buf.readUInt32LE(entry + 4),
    sectionsEnd,
  };
}

/** Whether the security directory describes a real certificate table. */
export function isValidCertificateTable(buf, { offset, size, sectionsEnd }) {
  if (offset < sectionsEnd || size < 8 || offset + size !== buf.length) {
    return false;
  }
  const length = buf.readUInt32LE(offset);
  return (
    length >= 8 &&
    length <= size &&
    buf.readUInt16LE(offset + 4) === WIN_CERT_REVISION_2_0 &&
    buf.readUInt16LE(offset + 6) === WIN_CERT_TYPE_PKCS_SIGNED_DATA
  );
}

/** Zero a stale security directory entry in place; returns what it did. */
export function clearStalePeSignature(buf) {
  const directory = readSecurityDirectory(buf);
  if (directory.entry < 0 || (directory.offset === 0 && directory.size === 0)) {
    return 'unsigned';
  }
  if (isValidCertificateTable(buf, directory)) {
    return 'signed';
  }
  buf.fill(0, directory.entry, directory.entry + 8);
  return 'cleared';
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [file] = process.argv.slice(2);
  if (!file) fail('usage: clear-stale-pe-signature.mjs <binary.exe>');
  const buf = readFileSync(file);
  const result = clearStalePeSignature(buf);
  if (result === 'cleared') {
    writeFileSync(file, buf);
    console.log(
      `Cleared the stale Node.js certificate table entry in ${file}.`
    );
  } else {
    console.log(`${file} is ${result}; left untouched.`);
  }
}
