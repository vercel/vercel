import { isDeepStrictEqual } from 'node:util';

/**
 * A parsed value with its tables as plain objects. smol-toml (1.9 and later) hands back null-prototype tables,
 * which `isDeepStrictEqual` tells apart from the `{}` a patch or a merge builds, so every comparison of a parsed
 * file with what it should hold would fail. Other objects (TOML dates) are kept as they are.
 */
function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  if (typeof value !== 'object' || value === null) return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    // A key named `__proto__` stays a key.
    Object.defineProperty(out, key, {
      value: plain(entry),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/** `isDeepStrictEqual`, except that a table's prototype (plain or null) doesn't count. */
export function sameValue(a: unknown, b: unknown): boolean {
  return isDeepStrictEqual(plain(a), plain(b));
}
