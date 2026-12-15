import { createHash } from 'node:crypto';
import path from 'node:path';
import { EdgeRuntime } from 'edge-runtime';
import { build } from 'esbuild';
import { beforeAll, describe, expect, test } from 'vitest';

/**
 * Smoke test: the Runtime Cache must load and hash keys in the Edge Runtime.
 *
 * The default key hash uses `node:crypto` via `process.getBuiltinModule` when
 * available and falls back to Web Crypto. A static `node:crypto` import would
 * break Edge bundles at module evaluation, and unit tests run in Node, where
 * that import succeeds, so they can't catch it. This bundles
 * `src/cache/index.ts` the way edge bundlers do (browser platform,
 * `edge-light` condition) and runs it in `edge-runtime`, which has no
 * `getBuiltinModule`, so it also exercises the Web Crypto path.
 */
describe('getCache in the Edge Runtime', () => {
  let code: string;
  let inputs: string[];
  let imports: string[];

  beforeAll(async () => {
    const result = await build({
      stdin: {
        contents: `
          import { getCache } from './index';
          globalThis.__getCache = getCache;
        `,
        resolveDir: path.join(__dirname, '../../../src/cache'),
        loader: 'ts',
      },
      bundle: true,
      write: false,
      metafile: true,
      format: 'iife',
      platform: 'browser',
      conditions: ['edge-light'],
      target: 'es2022',
      logLevel: 'silent',
    });
    code = result.outputFiles[0].text;
    inputs = Object.keys(result.metafile.inputs);
    imports = Object.values(result.metafile.outputs).flatMap(output =>
      output.imports.map(entry => entry.path)
    );
  });

  test('bundle does not include node:crypto', () => {
    expect(inputs.some(input => input.includes('@noble/hashes'))).toBe(false);
    expect(imports).toEqual([]);
    expect(code).not.toMatch(/require\(\s*["'](node:)?crypto["']\s*\)/);
    expect(code).not.toMatch(/from\s*["'](node:)?crypto["']/);
  });

  test('getCache() hashes keys and round-trips values', async () => {
    const runtime = new EdgeRuntime({
      extend: context => {
        // Vercel's Edge Runtime and edge bundlers provide `process.env`.
        Object.assign(context, { process: { env: {} } });
        return context;
      },
    });
    runtime.evaluate(code);

    // Request-context cache that records the hashed keys it receives.
    const keys = await runtime.evaluate(`
      (async () => {
        const store = new Map();
        const keys = [];
        const cache = {
          get: async key => { keys.push(key); return store.get(key) ?? null; },
          set: async (key, value) => { keys.push(key); store.set(key, value); },
          delete: async key => { store.delete(key); },
          expireTag: async () => {},
        };
        globalThis[Symbol.for('@vercel/request-context')] = {
          get: () => ({ cache }),
        };
        const runtimeCache = globalThis.__getCache();
        if ((await runtimeCache.get('x')) !== null) throw new Error('expected miss');
        await runtimeCache.set('x', 'value');
        if ((await runtimeCache.get('x')) !== 'value') throw new Error('expected hit');
        return JSON.stringify(keys);
      })()
    `);

    const expected = createHash('sha256').update('x').digest('hex');
    expect(JSON.parse(keys)).toEqual([expected, expected, expected]);
  });
});
