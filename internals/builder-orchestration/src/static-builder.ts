import minimatch, { Minimatch } from 'minimatch';
import { resolve } from 'path';
import {
  FileBlob,
  createStaticPublishFilter,
  MANIFEST_FILENAME,
  MANIFEST_VERSION,
  getReportedServiceType,
  shouldServe as defaultShouldServe,
} from '@vercel/build-utils';
import type {
  BuildV2,
  Diagnostics,
  File,
  Files,
  ShouldServe,
} from '@vercel/build-utils';

export const version = 2;

/** Read by container builds from the uploaded source, never published. */
export const CONTAINER_IGNORE_FILES = [
  '**/.dockerignore',
  '**/.containerignore',
];

/**
 * Project files that should never be served as static assets, such as
 * dependencies, env files, lockfiles, and Vercel config. Patterns are relative
 * to the directory being published.
 *
 * `@vercel/static` always skips these. `@vercel/static-build` only skips them
 * when it publishes the project root, because a build output directory like
 * `dist` contains only generated files.
 */
export const STATIC_EXCLUDED_FILES = [
  '.git/**',
  '.vercel/**',
  '.vercel_build_output/**',
  'node_modules/**',
  '.env*',
  '.env*/**',
  '.gitignore',
  ...CONTAINER_IGNORE_FILES,
  'package.json',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'README.md',
  'vercel.json',
  'vercel.toml',
  'vercel.ts',
  'vercel.mts',
  'vercel.js',
  'vercel.mjs',
  'vercel.cjs',
  '.vercelignore',
  'now.json',
  '.nowignore',
];

function normalizeGlobs(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : typeof value === 'string'
      ? [value]
      : [];
}

/** Matches project-relative paths against `excludeFiles`. */
export function createExcludeFilesMatcher(
  excludeFiles: unknown
): (srcFilename: string) => boolean {
  // Compile each pattern once; `minimatch()` recompiles on every call.
  const matchers = normalizeGlobs(excludeFiles).map(
    pattern => new Minimatch(pattern, { dot: true })
  );
  return srcFilename => matchers.some(matcher => matcher.match(srcFilename));
}

export function createStaticBuilder(vercelConfigExtensions: readonly string[]) {
  const isStaticExcluded = createExcludeFilesMatcher([
    ...STATIC_EXCLUDED_FILES,
    ...vercelConfigExtensions.map(ext => `vercel.${ext}`),
  ]);

  const build: BuildV2 = async ({
    entrypoint,
    files,
    config,
    workPath,
    meta = {},
    service,
  }) => {
    const candidates: Array<
      [filename: string, srcFilename: string, file: File]
    > = [];
    const outputDirectory = config.zeroConfig ? config.outputDirectory : '';
    const isExcluded = createExcludeFilesMatcher(config.excludeFiles);
    const filter =
      meta.daemonContext || meta.servicesContext
        ? await createStaticPublishFilter({
            meta,
            publishPath: resolve(workPath, outputDirectory || '.'),
            serviceName: service?.name,
          })
        : undefined;

    for (const [srcFilename, file] of Object.entries(files)) {
      if (
        entrypoint &&
        !(
          entrypoint === srcFilename ||
          minimatch(srcFilename, entrypoint, { dot: true })
        )
      ) {
        continue;
      }
      if (isExcluded(srcFilename)) {
        continue;
      }

      // Static output files are moved to the root directory, so remove the
      // output directory prefix first. The exclusion checks below must run
      // against the published path (e.g. `.env.local`), not the
      // project-relative path (e.g. `dist/.env.local`), or nested sensitive
      // files would bypass them and become public deployment assets.
      let filename = srcFilename;
      if (outputDirectory) {
        const outputMatch = outputDirectory + '/';
        if (filename.startsWith(outputMatch)) {
          filename = filename.slice(outputMatch.length);
        }
      }

      if (isStaticExcluded(filename)) {
        continue;
      }

      candidates.push([filename, srcFilename, file]);
    }

    const publishable = filter
      ? await Promise.all(
          candidates.map(([, srcFilename]) =>
            filter.canPublish(resolve(workPath, srcFilename))
          )
        )
      : undefined;
    const output: Files = {};
    candidates.forEach(([filename, , file], i) => {
      if (!publishable || publishable[i]) output[filename] = file;
    });

    filter?.report({ published: Object.keys(output).length });
    return { output };
  };

  const shouldServe: ShouldServe = _opts => {
    const opts = { ..._opts };
    const {
      config: { zeroConfig, outputDirectory },
    } = opts;

    // Add the output directory prefix
    if (zeroConfig && outputDirectory) {
      opts.entrypoint = `${outputDirectory}/${opts.entrypoint}`;
      opts.requestPath = `${outputDirectory}/${opts.requestPath}`;
    }

    return defaultShouldServe(opts);
  };

  const diagnostics: Diagnostics = async ({ service }) => ({
    [MANIFEST_FILENAME]: new FileBlob({
      data: JSON.stringify({
        version: MANIFEST_VERSION,
        runtime: 'static',
        // Static builder is only used for app builds.
        // Set it explicitly here so that the build type detection doesn't need
        // to be aware of the static builder.
        buildType: 'app',
        dependencies: [],
        serviceType:
          service !== undefined ? getReportedServiceType(service) : undefined,
      }),
    }),
  });

  return { version, build, shouldServe, diagnostics } as const;
}
