import { gzipSync, gunzipSync } from 'node:zlib';

const COMPRESSION_THRESHOLD = 64 * 1024;
const MAX_DECOMPRESSED_BYTES = 4 * 1024 * 1024;

export function encodeHandoff(payload: object): string | Buffer {
  const serialized = JSON.stringify(payload);
  const bytes = Buffer.byteLength(serialized);
  // Keep large waterfalls from waiting for the worker to drain its stdin pipe.
  // Larger legacy batches stay plain JSON to preserve their existing behavior.
  return bytes > COMPRESSION_THRESHOLD && bytes <= MAX_DECOMPRESSED_BYTES
    ? gzipSync(serialized, { level: 1 })
    : serialized;
}

export function decodeHandoff(bytes: Buffer): string {
  return (
    bytes[0] === 0x1f && bytes[1] === 0x8b
      ? gunzipSync(new Uint8Array(bytes), {
          maxOutputLength: MAX_DECOMPRESSED_BYTES,
        })
      : bytes
  ).toString('utf8');
}
