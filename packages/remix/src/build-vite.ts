import { readFileSync, promises as fs, statSync, existsSync } from 'fs';
import { basename, dirname, join, relative } from 'path';
import { isErrnoException, errorToString } from '@vercel/error-utils';
import { nodeFileTrace, type NodeFileTraceResult } from '@vercel/nft';
import {
  BuildResultV2Typical,
  debug,
  execCommand,
  markBuildStep,
  generateProjectManifest,
  getEnvForPackageManager,
  getReportedServiceType,
  getNodeVersion,
  glob,
  runNpmInstall,
  runPackageJsonScript,
  scanParentDirs,
  FileFsRef,
  EdgeFunction,
  NodejsLambda,
} from '@vercel/build-utils';
import {
  findPrerenderedHtmlFile,
  getPathFromRoute,
  getPrerenderDocumentRewrite,
  getReactRouterCatchAllDest,
  getReactRouterDataPaths,
  getRegExpFromPath,
  getRouteSpecificityScore,
  getPackageVersion,
  getSkewProtectionRoute,
  hasScript,
  logNftWarnings,
  shouldRegisterSsrForPrerenderedRoute,
} from './utils';
import type { BuildV2, Files, NodeVersion } from '@vercel/build-utils';

const DEFAULTS_PATH = join(__dirname, '../defaults');

const edgeServerSrcPromise = fs.readFile(
  join(DEFAULTS_PATH, 'server-edge.mjs'),
  'utf-8'
);
const nodeServerSrcPromise = fs.readFile(
  join(DEFAULTS_PATH, 'server-node.mjs'),
  'utf-8'
);
const reactRouterServerSrcPromise = fs.readFile(
  join(DEFAULTS_PATH, 'server-react-router.mjs'),
  'utf-8'
);

interface BuildResultBase {
  buildManifest: {
    serverBundles?: Record<
      string,
      { id: string; file: string; config: Record<string, unknown> }
    >;
    routeIdToServerBundleId?: Record<string, string>;
    routes: Record<
      string,
      {
        id: string;
        file: string;
        path?: string;
        index?: boolean;
        parentId?: string;
        config: Record<string, unknown>;
      }
    >;
  };
  viteConfig?: {
    build?: {
      assetsDir: string;
    };
  };
}

interface RemixBuildResult extends BuildResultBase {
  remixConfig: {
    buildDirectory: string;
  };
}

interface ReactRouterBuildResult extends BuildResultBase {
  reactRouterConfig: {
    buildDirectory: string;
  };
}

type BuildResult = RemixBuildResult | ReactRouterBuildResult;

interface RenderFunctionOptions {
  nodeVersion: NodeVersion;
  entrypointDir: string;
  rootDir: string;
  serverBuildPath: string;
  serverEntryPoint: string | undefined;
  frameworkVersion: string;
  config: /*TODO: ResolvedNodeRouteConfig*/ any;
}

const COMMON_NODE_RUNTIME_SETTINGS = {
  traceFunction: traceNodeFiles,
  createRuntimeFunction: createNodeFunction,
};

const COMMON_EDGE_RUNTIME_SETTINGS = {
  traceFunction: traceEdgeFiles,
  createRuntimeFunction: createEdgeFunction,
};

interface FrameworkRuntimeSettings {
  serverSourcePromise: Promise<string>;
  traceWarningTag: string;
  traceFunction: ({
    handlerPath,
    rootDir,
    entrypointDir,
  }: {
    handlerPath: string;
    rootDir: string;
    entrypointDir: string;
  }) => Promise<NodeFileTraceResult>;
}

interface FrameworkEdgeSettings extends FrameworkRuntimeSettings {
  options?: undefined;
  createRuntimeFunction: typeof createEdgeFunction;
}

interface FrameworkNodeSettings extends FrameworkRuntimeSettings {
  options: { useWebApi?: boolean };
  createRuntimeFunction: typeof createNodeFunction;
}

interface FrameworkSettings {
  primaryPackageName: string;
  buildCommand: string;
  buildResultFilePath: string;
  presetDocumentationLink: string;
  slug: string;
  sourceSearchValue: string;
  edge: FrameworkEdgeSettings;
  node: FrameworkNodeSettings;

  getRuntimeSettings: (
    runtime: string
  ) => FrameworkEdgeSettings | FrameworkNodeSettings;

  createRenderFunction: (
    options: RenderFunctionOptions
  ) => Promise<EdgeFunction | NodejsLambda>;
}

const REMIX_FRAMEWORK_SETTINGS: FrameworkSettings = {
  primaryPackageName: '@remix-run/dev',
  buildCommand: 'remix build',
  buildResultFilePath: '.vercel/remix-build-result.json',
  presetDocumentationLink:
    'https://vercel.com/docs/frameworks/remix#vercel-vite-preset',
  slug: 'remix',
  sourceSearchValue: '@remix-run/dev/server-build',
  edge: {
    ...COMMON_EDGE_RUNTIME_SETTINGS,
    serverSourcePromise: edgeServerSrcPromise,
    traceWarningTag: '@remix-run/server-runtime',
  },
  node: {
    ...COMMON_NODE_RUNTIME_SETTINGS,
    serverSourcePromise: nodeServerSrcPromise,
    traceWarningTag: '@remix-run/node',
    options: {},
  },

  getRuntimeSettings(runtime: string) {
    if (runtime === 'edge') {
      return this.edge;
    }
    return this.node;
  },

  createRenderFunction({
    nodeVersion,
    entrypointDir,
    rootDir,
    serverBuildPath,
    serverEntryPoint,
    frameworkVersion,
    config,
  }: RenderFunctionOptions): Promise<EdgeFunction | NodejsLambda> {
    return createRenderFunction({
      entrypointDir,
      rootDir,
      serverBuildPath,
      serverEntryPoint,
      frameworkVersion,
      config,
      frameworkRuntimeSettings: this.getRuntimeSettings(config.runtime),
      sourceSearchValue: this.sourceSearchValue,
      frameworkSlug: this.slug,
      nodeVersion,
    });
  },
};

const REACT_ROUTER_FRAMEWORK_SETTINGS: FrameworkSettings = {
  primaryPackageName: 'react-router',
  buildCommand: 'react-router build',
  buildResultFilePath: '.vercel/react-router-build-result.json',
  presetDocumentationLink:
    'https://vercel.com/docs/frameworks/react-router#vercel-react-router-preset',
  slug: 'react-router',
  sourceSearchValue: 'virtual:react-router/server-build',
  // React Router uses the same server source for both node and edge
  edge: {
    ...COMMON_EDGE_RUNTIME_SETTINGS,
    serverSourcePromise: reactRouterServerSrcPromise,
    traceWarningTag: 'react-router',
  },
  node: {
    ...COMMON_NODE_RUNTIME_SETTINGS,
    serverSourcePromise: reactRouterServerSrcPromise,
    traceWarningTag: 'react-router',
    options: { useWebApi: true },
  },

  getRuntimeSettings(runtime: string) {
    if (runtime === 'edge') {
      return this.edge;
    }
    return this.node;
  },

  createRenderFunction({
    nodeVersion,
    entrypointDir,
    rootDir,
    serverBuildPath,
    serverEntryPoint,
    frameworkVersion,
    config,
  }: RenderFunctionOptions): Promise<EdgeFunction | NodejsLambda> {
    return createRenderFunction({
      entrypointDir,
      rootDir,
      serverBuildPath,
      serverEntryPoint,
      frameworkVersion,
      config,
      frameworkRuntimeSettings: this.getRuntimeSettings(config.runtime),
      sourceSearchValue: this.sourceSearchValue,
      frameworkSlug: this.slug,
      nodeVersion,
    });
  },
};

interface HandlerOptions {
  rootDir: string;
  serverBuildPath: string;
  serverEntryPoint?: string;
  serverSourcePromise: Promise<string>;
  sourceSearchValue: string;
}

async function determineHandler({
  rootDir,
  serverBuildPath,
  serverEntryPoint,
  serverSourcePromise,
  sourceSearchValue,
}: HandlerOptions) {
  let handler = relative(rootDir, serverBuildPath);
  let handlerPath = join(rootDir, handler);
  if (!serverEntryPoint) {
    const baseServerBuildPath = basename(serverBuildPath, '.js');
    handler = join(dirname(handler), `server-${baseServerBuildPath}.mjs`);
    handlerPath = join(rootDir, handler);

    const serverSource = await serverSourcePromise;
    await fs.writeFile(
      handlerPath,
      serverSource.replace(sourceSearchValue, `./${baseServerBuildPath}.js`)
    );
  }
  return { handler, handlerPath };
}

export const build: BuildV2 = async ({
  entrypoint,
  workPath,
  repoRootPath,
  config,
  meta = {},
  service,
  diagnosticsValues,
}) => {
  const { installCommand, buildCommand } = config;
  const mountpoint = dirname(entrypoint);
  const entrypointFsDirname = join(workPath, mountpoint);

  const frameworkSettings =
    config.framework === 'react-router'
      ? REACT_ROUTER_FRAMEWORK_SETTINGS
      : REMIX_FRAMEWORK_SETTINGS;

  // Run "Install Command"
  const nodeVersion = await getNodeVersion(
    entrypointFsDirname,
    undefined,
    config,
    meta
  );

  const {
    cliType,
    lockfilePath,
    lockfileVersion,
    packageJson,
    packageJsonPackageManager,
    packageJsonDevEngines,
    turboSupportsCorepackHome,
  } = await scanParentDirs(entrypointFsDirname, true);

  const spawnEnv = getEnvForPackageManager({
    cliType,
    lockfileVersion,
    packageJsonPackageManager,
    packageJsonDevEngines,
    nodeVersion,
    env: process.env,
    turboSupportsCorepackHome,
    projectCreatedAt: config.projectSettings?.createdAt,
  });

  if (typeof installCommand === 'string') {
    if (installCommand.trim()) {
      markBuildStep('INSTALLING_DEPENDENCIES');
      console.log(`Running "install" command: \`${installCommand}\`...`);
      await execCommand(installCommand, {
        env: spawnEnv,
        cwd: entrypointFsDirname,
      });
    } else {
      console.log(`Skipping "install" command...`);
    }
  } else {
    await runNpmInstall(
      entrypointFsDirname,
      [],
      { env: spawnEnv },
      meta,
      config.projectSettings?.createdAt
    );
  }

  try {
    await generateProjectManifest({
      workPath: entrypointFsDirname,
      nodeVersion,
      cliType,
      lockfilePath,
      lockfileVersion,
      framework: diagnosticsValues?.framework,
      serviceType: service ? getReportedServiceType(service) : undefined,
    });
  } catch (err) {
    debug(
      `Failed to write remix manifest: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  // Determine the version of framework:
  //   Remix - use "@remix-run/dev"
  //   React Router - use "react-router"
  const frameworkVersion = await getPackageVersion(
    frameworkSettings.primaryPackageName,
    entrypointFsDirname,
    repoRootPath
  );

  // Run "Build Command"
  if (buildCommand) {
    debug(`Executing build command "${buildCommand}"`);
    markBuildStep('BUILDING');
    await execCommand(buildCommand, {
      env: spawnEnv,
      cwd: entrypointFsDirname,
    });
  } else {
    if (hasScript('vercel-build', packageJson)) {
      debug(`Executing "vercel-build" script`);
      await runPackageJsonScript(
        entrypointFsDirname,
        'vercel-build',
        { env: spawnEnv },
        config.projectSettings?.createdAt
      );
    } else if (hasScript('build', packageJson)) {
      debug(`Executing "build" script`);
      await runPackageJsonScript(
        entrypointFsDirname,
        'build',
        { env: spawnEnv },
        config.projectSettings?.createdAt
      );
    } else {
      markBuildStep('BUILDING');
      await execCommand(frameworkSettings.buildCommand, {
        env: spawnEnv,
        cwd: entrypointFsDirname,
      });
    }
  }

  // If the Build Command or Framework output files according
  // to the Build Output v3 API, then stop processing here
  // since the output is already in its final form.
  const buildOutputPath = join(entrypointFsDirname, '.vercel/output');
  let buildOutputVersion: undefined | number;
  try {
    const boaConfigPath = join(buildOutputPath, 'config.json');
    const buildResultContents = await fs.readFile(boaConfigPath, 'utf8');
    buildOutputVersion = JSON.parse(buildResultContents).version;
  } catch (err: unknown) {
    if (isErrnoException(err) && err.code === 'ENOENT') {
      // ENOENT is fine, no need to log
    } else {
      debug(
        `Error reading ".vercel/output/config.json": ${errorToString(err)}`
      );
    }
  }
  if (buildOutputVersion) {
    if (buildOutputVersion !== 3) {
      throw new Error(
        `The "version" property in ".vercel/output/config.json" must be 3 (received ${buildOutputVersion})`
      );
    }
    return { buildOutputVersion: 3, buildOutputPath };
  }

  const buildResultJsonPath = join(
    entrypointFsDirname,
    frameworkSettings.buildResultFilePath
  );
  let buildResult: BuildResult | undefined;
  try {
    const buildResultContents = readFileSync(buildResultJsonPath, 'utf8');
    buildResult = JSON.parse(buildResultContents);
  } catch (err: unknown) {
    if (!isErrnoException(err) || err.code !== 'ENOENT') {
      throw err;
    }
    // The project has not configured the `vercelPreset()`
    // Preset in the "vite.config" file. Attempt to check
    // for the default build output directory.
    const buildDirectory = join(entrypointFsDirname, 'build');
    if (statSync(buildDirectory).isDirectory()) {
      console.warn('WARN: The `vercelPreset()` Preset was not detected.');
      console.warn(
        `See ${frameworkSettings.presetDocumentationLink} for more information`
      );
      buildResult = {
        buildManifest: {
          routes: {
            root: {
              path: '',
              id: 'root',
              file: 'app/root.tsx',
              config: {},
            },
            'routes/_index': {
              file: 'app/routes/_index.tsx',
              id: 'routes/_index',
              index: true,
              parentId: 'root',
              config: {},
            },
          },
        },
        remixConfig: {
          buildDirectory,
        },
      };
      // Detect if a server build exists (won't be the case when `ssr: false`)
      const serverPath = 'build/server/index.js';
      if (existsSync(join(entrypointFsDirname, serverPath))) {
        buildResult.buildManifest.routeIdToServerBundleId = {
          'routes/_index': '',
        };
        buildResult.buildManifest.serverBundles = {
          '': {
            id: '',
            file: serverPath,
            config: {},
          },
        };
      }
    }
  }

  if (!buildResult) {
    throw new Error(
      `Could not determine build output directory. Please configure the \`vercelPreset()\` Preset from the \`@vercel/${frameworkSettings.slug}\` npm package`
    );
  }

  const { buildManifest, viteConfig } = buildResult;
  const buildDirectory =
    'remixConfig' in buildResult
      ? buildResult.remixConfig.buildDirectory
      : buildResult.reactRouterConfig.buildDirectory;

  const staticDir = join(buildDirectory, 'client');
  const serverBundles = Object.values(buildManifest.serverBundles ?? {});

  const [staticFiles, ...functions] = await Promise.all([
    glob('**', staticDir),
    ...serverBundles.map(bundle => {
      return frameworkSettings.createRenderFunction({
        nodeVersion,
        entrypointDir: entrypointFsDirname,
        rootDir: repoRootPath,
        serverBuildPath: join(entrypointFsDirname, bundle.file),
        serverEntryPoint: undefined,
        frameworkVersion,
        config: bundle.config,
      });
    }),
  ]);

  const functionsMap = new Map<string, EdgeFunction | NodejsLambda>();
  for (let i = 0; i < serverBundles.length; i++) {
    functionsMap.set(serverBundles[i].id, functions[i]);
  }

  const output: BuildResultV2Typical['output'] = staticFiles;
  const assetsDir = viteConfig?.build?.assetsDir || 'assets';

  // React Router v7 single-fetch rewrites loader/action network requests from
  // `<path>` to `<path>.data`. Without an entry for the `.data` variant, the
  // filesystem handle misses and traffic falls through to the SSR catch-all,
  // bypassing any per-route `runtime` / `memory` / `regions` overrides.
  const isReactRouter = frameworkSettings.slug === 'react-router';

  // Snapshot the static file keys before we mutate `output` below, so that
  // prerender detection sees only the original glob result (the `client/`
  // directory contents, including any prerender artifacts).
  const staticFileKeys = new Set(Object.keys(staticFiles));

  // Pre-filesystem rewrites that map `/foo` to `/foo.html` for prerendered
  // routes. We collect these first and prepend them to the routes array so
  // they run before the filesystem handle resolves the rewritten path.
  const prerenderRewrites: { src: string; dest: string }[] = [];

  const routes: any[] = [];
  let hasReactRouterIndexFunction = false;

  // Vercel routes are matched in order and the first match wins, so the
  // routes must be sorted by specificity (like React Router does) rather than
  // by definition order. Otherwise an earlier, less specific dynamic route
  // (e.g. `/:slug/*`) would shadow a more specific route that lives in its
  // own server bundle. `Array.prototype.sort()` is stable, so routes with
  // equal specificity keep their definition order.
  const routeEntries = Object.entries(
    buildManifest.routeIdToServerBundleId ?? {}
  )
    .map(([id, functionId]) => {
      const { path, rePath } = getPathFromRoute(
        buildManifest.routes[id],
        buildManifest.routes
      );
      return { id, functionId, path, rePath };
    })
    .sort(
      (a, b) =>
        getRouteSpecificityScore(b.path) - getRouteSpecificityScore(a.path)
    );

  for (const { id, functionId, path, rePath } of routeEntries) {
    // If the route is a pathless layout route (at the root level)
    // and doesn't have any sub-routes, then a function should not be created.
    if (!path) {
      continue;
    }

    // If React Router's `prerender()` emitted a static HTML file for this
    // route, serve that instead of routing through the SSR function. The
    // function bundle still ships (in case other dynamic routes share it),
    // but we skip the per-route overrides that would shadow the prerender
    // artifacts. `<path>.data` files are emitted as-is by RR and already
    // present in `output` from the static glob, so they resolve naturally.
    //
    // The index route is special: even when prerendered, we still register
    // its SSR function so the catch-all can handle internal runtime routes
    // like `/__manifest` (which return JSON, not prerendered HTML). A
    // pre-filesystem rewrite maps `/` to `/index.html` so document requests
    // still serve the prerender artifact instead of invoking the function.
    if (isReactRouter) {
      const htmlFile = findPrerenderedHtmlFile(path, staticFileKeys);
      if (htmlFile) {
        // BOA's filesystem handle matches keys exactly, so requests for
        // `/about` won't auto-resolve `about.html`. Add an explicit rewrite
        // that runs before the filesystem handle. The root route needs the
        // same treatment: without it, the catch-all `/(.*) -> index` would
        // serve the prerendered homepage for runtime-only paths.
        prerenderRewrites.push(getPrerenderDocumentRewrite(path, htmlFile));
        if (!shouldRegisterSsrForPrerenderedRoute(path)) {
          continue;
        }
      }
    }

    const func = functionsMap.get(functionId);
    if (!func) {
      throw new Error(`Could not determine server bundle for "${id}"`);
    }

    output[path] = func;
    if (isReactRouter) {
      if (path === 'index') {
        hasReactRouterIndexFunction = true;
      }
      // Emit parallel entries so the filesystem handle resolves the
      // single-fetch URL(s) for this route to the same bundle. Note that
      // the root index route uses `/_root.data` rather than `/index.data`.
      // Skip keys that already have prerendered static artifacts.
      for (const dataPath of getReactRouterDataPaths(path)) {
        if (!staticFileKeys.has(dataPath)) {
          output[dataPath] = func;
        }
      }
    }

    // If this is a dynamic route then add a Vercel route
    const re = getRegExpFromPath(rePath);
    if (re) {
      // Push the `.data` variant first so dynamic `.data` requests resolve to
      // the `<path>.data` entry (preserving the suffix for the single-fetch
      // handler) instead of matching the non-data rule, which would rewrite
      // the URL and strip the suffix.
      if (isReactRouter) {
        const reData = getRegExpFromPath(`${rePath}.data`);
        if (reData) {
          routes.push({
            src: reData.source,
            dest: `${path}.data`,
          });
        }
      }
      routes.push({
        src: re.source,
        dest: path,
      });
    }
  }

  // Pre-filesystem prerender rewrites must come before the filesystem
  // handle so the rewritten path (e.g. `/about.html`) gets resolved by
  // the static lookup.
  routes.unshift(...prerenderRewrites, { handle: 'filesystem' });

  // When Skew Protection is enabled, the routing layer stamps the `__vdpl`
  // deployment ID cookie onto document responses instead of the rendering
  // function, so the origin response stays free of `Set-Cookie` and remains
  // cacheable by the CDN. This must be the first route (before the
  // filesystem handle) so the cookie is applied to cache HITs and
  // prerendered static files as well.
  if (isReactRouter) {
    const skewProtectionRoute = getSkewProtectionRoute();
    if (skewProtectionRoute) {
      routes.unshift(skewProtectionRoute);
    }
  }

  // For the 404 case, invoke the Function (or serve the static file
  // for `ssr: false` mode) at the `/` path. Remix will serve its 404 route.
  // React Router SSR builds use the `index` output key (not `/`) so
  // runtime-only paths like `/__manifest` reach the SSR handler instead of a
  // prerendered `index.html`. SPA builds do not emit that function, so their
  // catch-all must continue to resolve through `/` and serve `index.html`.
  routes.push({
    src: '/(.*)',
    dest:
      isReactRouter && hasReactRouterIndexFunction
        ? getReactRouterCatchAllDest()
        : '/',
  });

  // Routes to call after a file has been matched.
  // Cache headers are set here so they only apply to files that exist,
  // preventing 404 responses from being cached with immutable headers.
  routes.push({
    handle: 'hit',
  });
  routes.push({
    src: `^/${assetsDir}/(.*)$`,
    headers: { 'cache-control': 'public, max-age=31536000, immutable' },
    continue: true,
  });

  return {
    routes,
    output,
    framework: { slug: 'remix', version: frameworkVersion },
  };
};

async function traceEdgeFiles({
  handlerPath,
  rootDir,
  entrypointDir,
}: {
  handlerPath: string;
  rootDir: string;
  entrypointDir: string;
}) {
  const EDGE_TRACE_CONDITIONS = [
    'edge-light',
    'browser',
    'module',
    'import',
    'require',
  ];
  async function edgeReadFile(fsPath: string) {
    let source: Buffer | string;
    try {
      source = await fs.readFile(fsPath);
    } catch (err: any) {
      if (err.code === 'ENOENT' || err.code === 'EISDIR') {
        return null;
      }
      throw err;
    }
    if (basename(fsPath) === 'package.json') {
      // For Edge Functions, patch "main" field to prefer "browser" or "module"
      const pkgJson = JSON.parse(source.toString());

      for (const prop of ['browser', 'module']) {
        const val = pkgJson[prop];
        if (typeof val === 'string') {
          pkgJson.main = val;

          // Return the modified `package.json` to nft
          source = JSON.stringify(pkgJson);
          break;
        }
      }
    }
    return source;
  }

  return await nodeFileTrace([handlerPath], {
    base: rootDir,
    processCwd: entrypointDir,
    conditions: EDGE_TRACE_CONDITIONS,
    readFile: edgeReadFile,
  });
}

async function traceNodeFiles({
  handlerPath,
  rootDir,
  entrypointDir,
}: {
  handlerPath: string;
  rootDir: string;
  entrypointDir: string;
}) {
  return await nodeFileTrace([handlerPath], {
    base: rootDir,
    processCwd: entrypointDir,
  });
}

async function getFilesFromTrace({
  fileList,
  rootDir,
}: {
  fileList: Set<string>;
  rootDir: string;
}) {
  const files: Files = {};
  for (const file of fileList) {
    files[file] = await FileFsRef.fromFsPath({ fsPath: join(rootDir, file) });
  }
  return files;
}

function createEdgeFunction({
  files,
  handler,
  config,
  frameworkSlug,
  frameworkVersion,
}: {
  files: Files;
  handler: string;
  config: any;
  frameworkSlug: string;
  frameworkVersion: string;
  nodeVersion: NodeVersion;
  useWebApi?: boolean;
}) {
  return new EdgeFunction({
    deploymentTarget: 'v8-worker',
    files,
    entrypoint: handler,
    regions: config.regions,
    framework: {
      slug: frameworkSlug,
      version: frameworkVersion,
    },
  });
}

function createNodeFunction({
  files,
  handler,
  config,
  frameworkSlug,
  frameworkVersion,
  nodeVersion,
  useWebApi,
}: {
  files: Files;
  handler: string;
  config: any;
  frameworkSlug: string;
  frameworkVersion: string;
  nodeVersion: NodeVersion;
  useWebApi?: boolean;
}) {
  return new NodejsLambda({
    shouldAddHelpers: false,
    shouldAddSourcemapSupport: false,
    operationType: 'SSR',
    supportsResponseStreaming: true,
    files,
    handler,
    runtime: nodeVersion.runtime,
    regions: config.regions,
    memory: config.memory,
    maxDuration: config.maxDuration,
    useWebApi,
    framework: {
      slug: frameworkSlug,
      version: frameworkVersion,
    },
    shouldDisableAutomaticFetchInstrumentation:
      process.env.VERCEL_TRACING_DISABLE_AUTOMATIC_FETCH_INSTRUMENTATION ===
      '1',
  });
}

async function createRenderFunction({
  rootDir,
  serverBuildPath,
  serverEntryPoint,
  entrypointDir,
  config,
  frameworkVersion,
  frameworkRuntimeSettings,
  sourceSearchValue,
  frameworkSlug,
  nodeVersion,
}: {
  rootDir: string;
  serverBuildPath: string;
  serverEntryPoint?: string;
  entrypointDir: string;
  config: any;
  frameworkVersion: string;
  sourceSearchValue: string;
  nodeVersion: NodeVersion;
  frameworkSlug: string;
  frameworkRuntimeSettings: FrameworkNodeSettings | FrameworkEdgeSettings;
}) {
  const { handler, handlerPath } = await determineHandler({
    rootDir,
    serverBuildPath,
    serverEntryPoint,
    serverSourcePromise: frameworkRuntimeSettings.serverSourcePromise,
    sourceSearchValue,
  });

  // Trace the handler with `@vercel/nft`
  const trace = await frameworkRuntimeSettings.traceFunction({
    handlerPath,
    rootDir,
    entrypointDir,
  });

  logNftWarnings(trace.warnings, frameworkRuntimeSettings.traceWarningTag);

  const files = await getFilesFromTrace({ fileList: trace.fileList, rootDir });

  const fn = frameworkRuntimeSettings.createRuntimeFunction({
    files,
    handler,
    config,
    frameworkSlug,
    frameworkVersion,
    nodeVersion,
    useWebApi: frameworkRuntimeSettings.options?.useWebApi,
  });

  return fn;
}
