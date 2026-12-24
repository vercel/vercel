import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BuildOptions } from '@vercel/build-utils';
import {
  elysiaAdapter,
  expressAdapter,
  fastifyAdapter,
  h3Adapter,
  honoAdapter,
  koaAdapter,
  nestjsAdapter,
} from './frameworks.js';
import { nodeAdapter, tsxImportLoader } from './node.js';
import type { AdapterResolutionInput, BackendAdapter } from './types.js';

export type {
  AdapterIntrospectFn,
  AdapterIntrospectionResult,
  AdapterResolutionInput,
  AdapterTypecheck,
  BackendAdapter,
} from './types.js';
export {
  defineAdapter,
  importsPackage,
  nodeAdapter,
  tsxImportLoader,
} from './node.js';

/**
 * Framework adapters in resolution order. `nestjs` comes first: Nest apps
 * commonly also depend on `express` (via `@nestjs/platform-express`), and
 * their entrypoints import `@nestjs/core`, not `express`.
 */
export const FRAMEWORK_ADAPTERS: readonly BackendAdapter[] = [
  nestjsAdapter,
  expressAdapter,
  honoAdapter,
  elysiaAdapter,
  fastifyAdapter,
  koaAdapter,
  h3Adapter,
];

/**
 * Picks the adapter for a project:
 *
 * 1. the first adapter that claims the framework preset in `detect.presets`
 * 2. the first adapter, in `FRAMEWORK_ADAPTERS` order, whose
 *    `detect.dependency` is in the project's `dependencies`
 * 3. the default Node adapter
 *
 * A dependency, not the preset, picks the built-in framework adapters, so a
 * project using the Node preset that depends on `express` still gets the
 * Express entrypoint rules.
 */
export const resolveAdapter = (
  input: AdapterResolutionInput,
  adapters: readonly BackendAdapter[] = FRAMEWORK_ADAPTERS
): BackendAdapter => {
  const { preset, dependencies } = input;
  if (preset) {
    const byPreset = adapters.find(adapter =>
      adapter.detect?.presets?.includes(preset)
    );
    if (byPreset) return byPreset;
  }
  if (dependencies) {
    const byDependency = adapters.find(
      adapter =>
        adapter.detect?.dependency && dependencies[adapter.detect.dependency]
    );
    if (byDependency) return byDependency;
  }
  return nodeAdapter;
};

export type ProjectPackageJson = {
  main?: unknown;
  dependencies?: Record<string, string>;
};

/** Reads `<dir>/package.json`, or `null` when it is missing or invalid. */
export const readProjectPackageJson = async (
  dir: string
): Promise<ProjectPackageJson | null> => {
  try {
    return JSON.parse(await readFile(join(dir, 'package.json'), 'utf-8'));
  } catch {
    return null;
  }
};

/** Resolves the adapter for the project in `dir`. */
export const resolveProjectAdapter = async (
  dir: string,
  preset?: string | null
): Promise<BackendAdapter> => {
  const packageJson = await readProjectPackageJson(dir);
  return resolveAdapter({ preset, dependencies: packageJson?.dependencies });
};

/** The framework preset from build or dev config, when one is set. */
export const getFrameworkPreset = (
  config: BuildOptions['config'] | undefined
): string | undefined => {
  const preset = config?.framework ?? config?.projectSettings?.framework;
  return typeof preset === 'string' && preset !== '' ? preset : undefined;
};

/**
 * The adapter for the framework the rolldown bundle imports, if any. Route
 * introspection keys on this rather than the project's adapter, so it runs
 * whenever the bundle imports the framework.
 */
export const resolveBundleAdapter = (
  bundleFrameworkSlug: string | undefined,
  adapters: readonly BackendAdapter[] = FRAMEWORK_ADAPTERS
): BackendAdapter | undefined => {
  if (!bundleFrameworkSlug) return undefined;
  return adapters.find(adapter => adapter.bundleImport === bundleFrameworkSlug);
};

/** Non-empty Build Command from project settings or `vercel.json`. */
export const hasExplicitBuildCommand = (
  config: BuildOptions['config']
): boolean => {
  const cmd = config.buildCommand ?? config.projectSettings?.buildCommand;
  return typeof cmd === 'string' && cmd.trim().length > 0;
};

/**
 * Why the typecheck stage is skipped for this adapter and config, or
 * `undefined` when it runs.
 */
export const getTypecheckSkipReason = (
  adapter: BackendAdapter,
  config: BuildOptions['config']
): string | undefined => {
  switch (adapter.typecheck ?? 'unless-build-command') {
    case 'always':
      return undefined;
    case 'never':
      return `${adapter.name} handles typechecking`;
    case 'unless-build-command':
      return hasExplicitBuildCommand(config)
        ? 'Build Command is configured'
        : undefined;
  }
};

/**
 * Module passed to `node --import` when `vercel dev` runs a Node.js
 * entrypoint: the adapter's loader, or `tsx` when it has none or returns
 * `undefined`.
 */
export const getDevImportLoader = async (
  adapter: BackendAdapter,
  workPath: string
): Promise<string> =>
  (await adapter.dev?.importLoader?.(workPath)) ?? tsxImportLoader();
