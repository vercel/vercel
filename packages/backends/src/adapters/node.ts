import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import type { BackendAdapter } from './types.js';

const require_ = createRequire(import.meta.url);

/**
 * Entrypoint candidates for projects with no recognized framework
 * dependency (historical backends order).
 */
export const GENERIC_ENTRYPOINT_FILENAMES = [
  'app',
  'index',
  'server',
  'main',
  'src/app',
  'src/index',
  'src/server',
  'src/main',
];

/**
 * Entrypoint candidates for framework projects. The wrapper builders
 * (`@vercel/express`, `@vercel/hono`, ...) search app/index/server (+src);
 * historical backends also searched main/src/main for every framework, so
 * those stay appended and existing projects keep their entrypoint.
 */
export const FRAMEWORK_ENTRYPOINT_FILENAMES = [
  'app',
  'index',
  'server',
  'src/app',
  'src/index',
  'src/server',
  'main',
  'src/main',
];

/** Prebuilt output directories searched after a Build Command runs. */
export const DEFAULT_PREBUILT_OUTPUT_DIRECTORIES = ['dist', 'build', 'output'];

/**
 * Builds the pattern that requires an entrypoint to import `pkg`, the same
 * check the wrapper builders run. With `subpaths`, imports of `pkg/...` also
 * match, for frameworks whose apps import only from subpath exports.
 */
export const importsPackage = (
  pkg: string,
  options?: { subpaths?: boolean }
): RegExp => {
  const escaped = pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const specifier = options?.subpaths ? `${escaped}(?:/[^"']*)?` : escaped;
  return new RegExp(
    `(?:from|require|import)\\s*(?:\\(\\s*)?["']${specifier}["']\\s*(?:\\))?`
  );
};

let tsxLoader: string | undefined;

/** `tsx`, resolved from this package, as a `node --import` specifier. */
export const tsxImportLoader = () => {
  tsxLoader ??= pathToFileURL(require_.resolve('tsx')).href;
  return tsxLoader;
};

/**
 * The default adapter, used when no framework adapter matches. Every stage
 * keeps the builder's framework-agnostic behavior:
 *
 * - entrypoint: the generic filename list, accepting the first existing file
 *   without an import check, then `package.json` `main`
 * - Build Command output: `dist/`, `build/` or `output/`
 * - typecheck unless a Build Command is configured
 * - no route introspection
 * - `vercel dev`: srvx with `tsx`
 *
 * It sets no `detect`, `bundleImport` or `introspect`.
 */
export const nodeAdapter: BackendAdapter = {
  slug: 'node',
  name: 'node',
  entrypoint: {
    filenames: GENERIC_ENTRYPOINT_FILENAMES,
  },
  prebuilt: {
    outputDirectories: DEFAULT_PREBUILT_OUTPUT_DIRECTORIES,
  },
  typecheck: 'unless-build-command',
  dev: {
    importLoader: tsxImportLoader,
  },
};

/**
 * Declares a framework adapter: the default adapter's behavior, with the
 * framework's own entrypoint rules and anything else it overrides.
 */
export const defineAdapter = (
  adapter: Omit<BackendAdapter, 'entrypoint'> & {
    entrypoint?: Partial<BackendAdapter['entrypoint']>;
  }
): BackendAdapter => ({
  ...nodeAdapter,
  ...adapter,
  entrypoint: {
    filenames: FRAMEWORK_ENTRYPOINT_FILENAMES,
    ...(adapter.detect?.dependency
      ? { importPattern: importsPackage(adapter.detect.dependency) }
      : {}),
    ...adapter.entrypoint,
  },
  dev: { ...nodeAdapter.dev, ...adapter.dev },
});
