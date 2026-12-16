// `getBuiltinModule` (Node.js 22.3+) loads `node:crypto` without a
// static import, so Edge bundles never reference it.
const nodeCrypto = globalThis.process?.getBuiltinModule?.('node:crypto');

const encoder = new TextEncoder();

// Remove in favor of `Uint8Array.prototype.toHex()` once the minimum
// supported Node.js version has it (it is `undefined` on Node.js 24).
function toHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * SHA-256 hex digest of the UTF-8 encoded key. Synchronous via `node:crypto`
 * in Node.js, async via Web Crypto elsewhere (Edge Runtime).
 */
export function sha256Hex(key: string): string | Promise<string> {
  if (nodeCrypto) {
    return nodeCrypto.hash('sha256', key);
  }
  return crypto.subtle
    .digest('SHA-256', encoder.encode(key))
    .then(digest => toHex(new Uint8Array(digest)));
}
