import { afterEach, beforeEach } from 'vitest';

/**
 * Run the tests of a `describe` as this Node.js version, for code that reads
 * `process.versions.node`.
 */
export function useNodeVersion(version: string) {
  const descriptor = Object.getOwnPropertyDescriptor(process.versions, 'node')!;

  beforeEach(() => {
    Object.defineProperty(process.versions, 'node', {
      value: version,
      configurable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(process.versions, 'node', descriptor);
  });
}
