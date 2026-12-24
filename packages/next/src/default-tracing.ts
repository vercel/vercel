import { debug } from '@vercel/build-utils';
import { copy, mkdirp, readJSON, remove, stat, writeFile } from 'fs-extra';
import { createRequire } from 'module';
import path from 'path';
import semver from 'semver';

// First Next.js release with the `instrumentationInject` config option. Older
// versions ignore the entry and the adapter then keeps the runtime's fetch
// spans, so this cutoff only avoids a copy nothing would use.
const MINIMUM_NEXT_VERSION = 'v16.5.0-canary.40';

// The adapter (nextjs/adapter-vercel's `packages/adapter/src/tracing.ts`)
// injects whatever entry under ./.vercel/otel/ the build env names, so every
// check that doesn't need Next.js's resolved config happens here.
const WRAPPER_ENTRY =
  './.vercel/otel/node_modules/@vercel/default-tracing/instrumentation.mjs';
const OTEL_API = '@opentelemetry/api';
// The image pins @opentelemetry/api 1.9.0. It's copied next to @vercel/otel
// so @vercel/otel always resolves that API, even when Next.js
// finds a copy the project root can't see (pnpm's node_modules/.pnpm/node_modules).
const COPIED_PACKAGES = [
  '@vercel/otel',
  '@opentelemetry/api-logs',
  OTEL_API,
] as const;
// A newer API breaks the SDK that @vercel/otel bundles (it caps the API below
// 1.10), and an older one can't reach readers from 1.0 to 1.9.
const IMAGE_OTEL_API = /^1\.9\.\d+$/;
// Every 1.x API copy shares one global slot and accepts a provider registered
// by the same or a newer minor version, so registering through 1.9 reaches any
// reader from 1.0 to 1.9. A 1.10+ reader rejects it, a 2.x reader uses another
// slot, and a prerelease reader only accepts its exact version.
const PROJECT_OTEL_API = /^1\.[0-9]\.\d+$/;

// The wrapper sits in .vercel/otel/node_modules/, which ESLint and Prettier
// skip by default, because it exists before the customer's build command runs.
// It's in a package folder, not directly in node_modules/: with colors on,
// util.inspect on Node 20.20 and 22 runs out of memory formatting an error
// whose stack has a frame directly in node_modules/.
// .mjs, so webpack parses it as ESM even when the app's package.json sets
// "type": "commonjs". .vercel/otel/ has no package.json of its own.
// VERCEL_PROJECT_NAME is a system env var. When it's missing, @vercel/otel
// falls back to "app". A customer-set OTEL_SERVICE_NAME still wins.
// The import sits behind NEXT_RUNTIME, which Next.js inlines per runtime, so
// Edge bundles don't include @vercel/otel.
// A failure to start only logs: Next.js awaits register() on every request, so
// a throw here would fail every request for a customer who didn't opt in.
// The adapter turns off the runtime's own fetch spans whenever this file is
// compiled, so a function where @vercel/otel fails also has no fetch spans.
const WRAPPER_SOURCE = `export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    try {
      const { registerOTel } = await import('@vercel/otel')
      registerOTel({ serviceName: process.env.VERCEL_PROJECT_NAME })
    } catch (error) {
      console.warn('Vercel tracing could not start:', error)
    }
  }
}
`;

export type DefaultTracingOutcome =
  | 'prepared'
  | 'not_enabled'
  | 'next_version_too_old'
  | 'project_api_incompatible'
  | 'image_no_packages_dir'
  | 'image_missing_package'
  | 'image_runtime_dependencies'
  | 'image_api_not_1_9'
  | 'error';

export type DefaultTracingResult = {
  outcome: DefaultTracingOutcome;
  /** The error's `code`, such as `ENOSPC`, when the outcome is `error`. */
  errorCode?: string;
  /**
   * The wrapper's `instrumentationInject` entry, relative to `entryPath`.
   * Only set when the outcome is `prepared`.
   */
  entry?: string;
};

/**
 * Copies `@vercel/otel` from the build image to `.vercel/otel/` and writes the
 * wrapper the adapter adds to `instrumentationInject`. Runs once, before
 * `next build`, because the adapter's `modifyConfig` runs in every build worker.
 * Pass the returned `entry` to `next build` as `VERCEL_DEFAULT_NEXT_TRACING_ENTRY`:
 * the adapter injects only that entry, unless the project has its own
 * instrumentation file or other `instrumentationInject` entries, which need
 * the resolved config. A failed check here returns no entry, so the adapter
 * skips without failing the build. Call it on every adapter build: it always
 * clears an older tree first.
 *
 * Returns what happened, for the builder span: `not_enabled` when the
 * deployment doesn't enable default tracing.
 */
export async function prepareDefaultTracing(
  entryPath: string,
  env: NodeJS.ProcessEnv,
  nextVersion: string
): Promise<DefaultTracingResult> {
  const enabled = env.VERCEL_DEFAULT_TRACING_ENABLED === '1';
  const otelDir = path.join(entryPath, '.vercel', 'otel');
  // A tree left by an earlier build would otherwise be injected, even after
  // the flag is turned off or a check below starts failing.
  try {
    await remove(otelDir);
  } catch (error) {
    if (!enabled) return { outcome: 'not_enabled' };
    return skip('error', errorMessage(error), errorCode(error));
  }
  if (!enabled) return { outcome: 'not_enabled' };

  const packagesDir = env.VERCEL_OTEL_PACKAGES_DIR?.trim();
  // The flag comes from the deployment and the packages dir from the build
  // container, so one can be set without the other.
  if (!packagesDir) {
    return skip('image_no_packages_dir', 'VERCEL_OTEL_PACKAGES_DIR is not set');
  }

  if (!semver.gte(nextVersion, MINIMUM_NEXT_VERSION)) {
    return skip('next_version_too_old', `Next.js ${nextVersion}`);
  }

  try {
    const projectApi = await incompatibleProjectOtelApi(entryPath);
    if (projectApi) {
      return skip(
        'project_api_incompatible',
        `${projectApi.from} resolves ${OTEL_API} ${projectApi.version}`
      );
    }

    const problem = await checkImagePackages(packagesDir);
    if (problem) {
      return skip(problem.outcome, problem.detail);
    }

    for (const name of COPIED_PACKAGES) {
      const source = path.join(packagesDir, name);
      const dest = path.join(otelDir, 'node_modules', name);
      await mkdirp(path.dirname(dest));
      await copy(source, dest, {
        dereference: true,
        // yarn 1 nests a newer @opentelemetry/api under api-logs for its
        // "^1.3.0" range. Skip nested copies so every package uses the pinned one.
        filter: file => !isNestedOtelApi(path.relative(source, file)),
      });
    }
    const wrapper = path.join(entryPath, WRAPPER_ENTRY);
    await mkdirp(path.dirname(wrapper));
    await writeFile(wrapper, WRAPPER_SOURCE);
    return { outcome: 'prepared', entry: WRAPPER_ENTRY };
  } catch (error) {
    await remove(otelDir).catch(() => {});
    return skip('error', errorMessage(error), errorCode(error));
  }
}

// Checks the copy the app's own code resolves, and the copy Next.js's tracer
// resolves from its own folder, which pnpm can hide from the project root.
async function incompatibleProjectOtelApi(
  entryPath: string
): Promise<{ from: string; version: string } | undefined> {
  const fromProject = path.join(entryPath, 'package.json');
  const fromNext = resolveFrom(fromProject, 'next/package.json');
  const sources: [string, string][] = [['the project', fromProject]];
  if (fromNext) sources.push(['next', fromNext]);
  for (const [from, file] of sources) {
    const entry = resolveFrom(file, OTEL_API);
    if (!entry) continue;
    const version = (await packageVersion(entry)) ?? 'unknown';
    if (!PROJECT_OTEL_API.test(version)) return { from, version };
  }
  return undefined;
}

function resolveFrom(from: string, request: string): string | undefined {
  try {
    return createRequire(from).resolve(request);
  } catch {
    return undefined;
  }
}

async function packageVersion(entry: string): Promise<string | undefined> {
  for (let dir = path.dirname(entry); ; dir = path.dirname(dir)) {
    const pkg = await readPackage(dir);
    if (pkg?.name === OTEL_API) return pkg.version;
    if (path.dirname(dir) === dir) return undefined;
  }
}

async function checkImagePackages(
  packagesDir: string
): Promise<{ outcome: DefaultTracingOutcome; detail: string } | undefined> {
  for (const name of COPIED_PACKAGES) {
    const pkg = await readPackage(path.join(packagesDir, name));
    if (!pkg || pkg.name !== name) {
      return {
        outcome: 'image_missing_package',
        detail: `build image is missing ${name}`,
      };
    }
    // Only these packages are copied. One with runtime dependencies would fail
    // the build on a missing import.
    const outside = Object.keys(pkg.dependencies ?? {}).filter(
      dep => !(COPIED_PACKAGES as readonly string[]).includes(dep)
    );
    if (outside.length > 0) {
      return {
        outcome: 'image_runtime_dependencies',
        detail: `${name} has runtime dependencies: ${outside.join(', ')}`,
      };
    }
    if (name === OTEL_API && !IMAGE_OTEL_API.test(pkg.version ?? '')) {
      return {
        outcome: 'image_api_not_1_9',
        detail: `build image has ${OTEL_API} ${pkg.version}, not 1.9.x`,
      };
    }
  }
  return undefined;
}

type PackageJson = {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
};

async function readPackage(dir: string): Promise<PackageJson | undefined> {
  try {
    if (!(await stat(dir)).isDirectory()) return undefined;
    return (await readJSON(path.join(dir, 'package.json'))) as PackageJson;
  } catch {
    return undefined;
  }
}

function isNestedOtelApi(relative: string): boolean {
  const parts = relative.split(path.sep);
  return parts.some(
    (part, index) =>
      part === 'node_modules' &&
      parts[index + 1] === '@opentelemetry' &&
      parts[index + 2] === 'api'
  );
}

// Only printed with VERCEL_BUILDER_DEBUG=1, so customer build logs stay quiet.
// The returned outcome goes on the builder span, so skips can still be counted.
function skip(
  outcome: DefaultTracingOutcome,
  detail: string,
  code?: string
): DefaultTracingResult {
  debug(`Skipping Vercel tracing setup (${outcome}): ${detail}`);
  return code ? { outcome, errorCode: code } : { outcome };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Low cardinality, so it can go on the span next to the outcome.
function errorCode(error: unknown): string {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : 'unknown';
}
