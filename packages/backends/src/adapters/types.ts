import type { BuildOptions, Files, Span } from '@vercel/build-utils';

/**
 * Routes and extra dependencies a framework reports about the built app.
 * Matches the shape `rolldown/introspection.ts` returns.
 */
export interface AdapterIntrospectionResult {
  routes: Array<{
    src: string;
    dest: string;
    methods: string[];
  }>;
  additionalFolders: string[];
  additionalDeps: string[];
}

export type AdapterIntrospectFn = (
  args: BuildOptions & { span: Span; files: Files; handler: string }
) => Promise<AdapterIntrospectionResult>;

/**
 * How the builder runs `tsc` for an adapter's projects:
 *
 * - `unless-build-command` runs it unless the project configures a Build
 *   Command, which then owns compilation and typechecking. This is the
 *   historical behavior for every framework.
 * - `always` and `never` ignore the Build Command setting.
 */
export type AdapterTypecheck = 'unless-build-command' | 'always' | 'never';

/**
 * A framework adapter for `@vercel/backends`.
 *
 * The builder runs one pipeline for every Node backend: detect the
 * entrypoint, run the Build Command, bundle with rolldown, typecheck, trace
 * with nft, introspect routes, apply platform wrappers (services, crons),
 * and emit the lambda. An adapter does not implement any of those stages.
 * It supplies the framework-specific data and small hooks the pipeline asks
 * for at each one, and inherits the default for everything it leaves out.
 *
 * Platform wrappers (the services route-prefix shim, cron dispatch and
 * schedules) are deliberately not part of this interface: they apply to
 * every adapter.
 */
export interface BackendAdapter {
  /**
   * Stable identifier. Matches the framework preset slug where one exists
   * (`express`, `nestjs`, ...).
   */
  slug: string;

  /**
   * Name used in user-facing messages, such as "No entrypoint found which
   * imports <name>". Matches the wrapper builders' `frameworkName`.
   */
  name: string;

  /** When this adapter applies to a project. See `resolveAdapter`. */
  detect?: {
    /**
     * Selects the adapter when this package is listed in the project's
     * `package.json` `dependencies`.
     */
    dependency?: string;
    /**
     * Selects the adapter when the project's framework preset is one of
     * these, before any dependency is checked.
     */
    presets?: string[];
  };

  /** Entrypoint detection rules. */
  entrypoint: {
    /**
     * Candidate paths without extension, relative to the project, in
     * priority order. Each is tried with every supported extension.
     */
    filenames: string[];
    /**
     * When set, a candidate is only accepted if its source matches. This is
     * how framework adapters require the entrypoint to import the framework.
     * Without it, the first existing candidate wins.
     */
    importPattern?: RegExp;
  };

  /**
   * Package that identifies this framework when the rolldown bundle imports
   * it. The bundle step records the framework it saw, and the pipeline uses
   * that (not the project's dependencies) to pick the adapter whose
   * `introspect` hook runs.
   */
  bundleImport?: string;

  /**
   * Route introspection. Runs against the bundled handler and returns the
   * routes to emit ahead of the catch-all route.
   */
  introspect?: AdapterIntrospectFn;

  /**
   * Prebuilt output handling. After a Build Command runs, the pipeline looks
   * for a server entrypoint inside these directories (when the project sets
   * no `outputDirectory`) and, if it finds one, ships that directory instead
   * of the rolldown bundle.
   */
  prebuilt?: {
    outputDirectories: string[];
  };

  /** When to typecheck. Defaults to `unless-build-command`. */
  typecheck?: AdapterTypecheck;

  /** `vercel dev` settings for Node (not Bun) entrypoints. */
  dev?: {
    /**
     * Module passed to `node --import` so the dev server can load
     * TypeScript sources. Receives the project directory. Only called for
     * Node.js entrypoints; returning `undefined` uses `tsx`.
     */
    importLoader?: (
      workPath: string
    ) => string | undefined | Promise<string | undefined>;
  };
}

/** What the pipeline knows about a project when it picks an adapter. */
export interface AdapterResolutionInput {
  /** The framework preset (`config.framework`), when one is set. */
  preset?: string | null;
  /** The project's `package.json` `dependencies`. */
  dependencies?: Record<string, string> | null;
}
