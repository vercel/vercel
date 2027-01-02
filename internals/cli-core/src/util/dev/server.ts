import url, { URL } from 'url';
import http from 'http';
import { Readable } from 'node:stream';
import { Socket } from 'net';
import fs from 'fs-extra';
import ms from 'ms';
import chalk from 'chalk';
import { directFetch } from '../fetch';
import plural from 'pluralize';
import rawBody from 'raw-body';
import { listen } from 'async-listen';
import minimatch from 'minimatch';
import httpProxy from 'http-proxy-node16';
import { randomBytes, timingSafeEqual } from 'crypto';
import serveHandler from 'serve-handler';
import PCRE from 'pcre-to-regexp';
import { watch, type FSWatcher } from 'chokidar';
import { parse as parseDotenv } from 'dotenv';
import path, { isAbsolute, basename, dirname, extname, join, sep } from 'path';
import once from '@tootallnate/once';
import directoryTemplate from 'serve-handler/src/directory';
import getPort from 'get-port';
import deepEqual from 'fast-deep-equal';
import { checkForPort, waitForPortToFree } from './port-utils';
import npa from 'npm-package-arg';
import type { ChildProcess } from 'child_process';
import JSONparse from 'json-parse-better-errors';

import { getVercelIgnore, fileNameSymbol } from '@vercel/client';
import {
  convertRewrites,
  getTransformedRoutes,
  appendRoutesToPhase,
  isHandler,
  type HandleValue,
  type Rewrite,
  type Route,
  type RouteWithSrc,
  type ServiceDestination,
} from '@vercel/routing-utils';
import {
  type Builder,
  type Config,
  cloneEnv,
  type DevSidecar,
  type Env,
  getNodeBinPaths,
  isQueueBackedService,
  isExperimentalService,
  isExperimentalServiceV2,
  type Service,
  type StartDevServerResult,
  FileFsRef,
  type PackageJson,
  spawnCommand,
  shouldUseExperimentalBackends,
  getNamedSchedules,
  normalizeFunctionTriggers,
} from '@vercel/build-utils';
import {
  detectApiDirectory,
  detectApiExtensions,
  getProxyBuilder,
  isOfficialRuntime,
} from '@vercel/fs-detectors';
import { detectBuildersWithServices } from '@vercel-internals/cli-builder-integration/detect-builders-with-services';
import { frameworkList } from '@vercel/frameworks';
import {
  ScheduleBroker,
  type ScheduleDispatch,
} from '@vercel-internals/local-schedules';

import cmd from '../output/cmd';
import link from '../output/link';
import { printAlignedLabel } from '../output/print-aligned-label';
import { relative } from '../path-helpers';
import cliPkg from '../pkg';
import getVercelConfigPath, { localConfigFlagPath } from '../config/local-path';
import { MissingDotenvVarsError } from '../errors-ts';
import { getVercelDirectory } from '../projects/link';
import { staticFiles as getFiles } from '../get-files';
import { validateConfig } from '../validate-config';
import { devRouter, getRoutesTypes, resolveRouteParameters } from './router';
import {
  applyRequestTransforms,
  applyResponseTransforms,
  hasResponseTransforms,
  type Transform,
} from './transforms';
import getMimeType from './mime-type';
import { executeBuild, getBuildMatches, shutdownBuilder } from './builder';
import {
  buildpackDevUnsupportedError,
  getBuildpackRuntime,
} from './buildpack-dev';
import { generateErrorMessage, generateHttpStatusDescription } from './errors';
import { dev, DevCommandExitError } from './diagnostics';
import { createErrorReporter } from './report-error';
import output from '../../output-manager';

// HTML templates
import errorTemplate from './templates/error';
import errorTemplateBase from './templates/error_base';
import errorTemplate404 from './templates/error_404';
import errorTemplate502 from './templates/error_502';
import redirectTemplate from './templates/redirect';

import type {
  VercelConfig,
  DevServerOptions,
  BuildMatch,
  BuildResult,
  BuilderInputs,
  BuilderOutput,
  BuiltLambda,
  HttpHandler,
  InvokePayload,
  InvokeResult,
  ListenSpec,
  RouteResult,
  HttpHeadersConfig,
  EnvConfigs,
} from './types';
import type { ProjectSettings } from '@vercel-internals/types';
import { treeKill } from '../tree-kill';
import { ServicesOrchestrator } from './services-orchestrator';
import {
  QueueBroker,
  type FunctionDispatch,
  type FunctionInvocationRequest,
  type FunctionQueueSubscription,
} from './queue-broker';
import {
  collectDevFunctions,
  deriveQueueSubscriptions,
  parseRuntimeDevManifest,
  withRuntimeDevManifest,
  type DevFunctionRegistry,
  type RegisteredDevFunction,
  type RuntimeDevManifest,
} from './function-registry';
import { RUNTIME_MANIFEST_ROUTE } from './runtime-manifest-route';
import {
  DEV_RUNTIME_CACHE_API_PREFIX,
  DEV_RUNTIME_CACHE_PREFIX,
  HEADER_CACHE_ITEM_NAME,
  HEADER_CACHE_STATE,
  HEADER_CACHE_TAGS,
  HEADER_REVALIDATE,
  RuntimeCacheStore,
  getDevRuntimeCacheEnv,
} from './runtime-cache';
import {
  DEV_QUEUE_API_PREFIX,
  DEV_QUEUE_DEFAULT_PORT,
  DEV_QUEUE_PROXY_PREFIX,
  DEV_RESOURCE_TOKEN,
  DEV_RUNTIME_CACHE_DEFAULT_PORT,
  DEV_SCHEDULES_DEFAULT_PORT,
  DEV_SCHEDULES_PROXY_PREFIX,
  type DevResourceEndpoints,
  getDevQueueEnv,
  getDevSchedulesEnv,
  isValidDevResourceHost,
  listenOnDevResourcePort,
} from './resource-servers';
import { handleSchedulesRequest } from './schedules';
import {
  createLocalSchedulesSession,
  LOCAL_SCHEDULES_SESSION_HEADER,
} from './schedules-session';
import { collectStaticSchedules } from './static-schedules';
import {
  collectBuilderDevSidecars,
  toOrchestratorService,
} from './dev-sidecars';
import { injectNextDevWebSocketShimIfNeeded } from './next-dev-websocket-shim-injection';
import replaceDevCommandPort from './replace-dev-command-port';
import {
  applyChainResponseHeader,
  applyOverriddenHeaders,
  nodeHeadersToFetchHeaders,
} from './headers';
import { formatQueryString, parseQueryString } from './parse-query-string';
import {
  errorToString,
  isErrnoException,
  isError,
  isSpawnError,
} from '@vercel/error-utils';
import isURL from './is-url';
import { pickOverrides } from '../projects/project-settings';
import { replaceLocalhost } from './parse-listen';
import {
  type BulkRedirectTable,
  getBulkRedirectsSignature,
  loadBulkRedirects,
  resolveBulkRedirect,
  resolveBulkRedirectsPath,
} from './bulk-redirects';

const DEV_SERVER_PORT_BIND_TIMEOUT = ms('5m');
const DEV_COMMAND_PORT_RELEASE_TIMEOUT = ms('10s');
const DEV_QUEUES_DEFAULT_VISIBILITY_TIMEOUT_SECONDS = 60;
const DEV_RUNTIME_CACHE_MAX_ITEM_SIZE = 2 * 1024 * 1024;
const DEV_RUNTIME_CACHE_ONE_YEAR_SECONDS = 31_536_000;
// Middleware and the destination share a one-shot stream. Cache only for
// requests that actually matched middleware, including across rewrites.
const middlewareRequestBodies = new WeakMap<http.IncomingMessage, Buffer>();
const HOP_BY_HOP_REQUEST_HEADERS = [
  'connection',
  'expect',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
];

interface FSEvent {
  type: string;
  path: string;
}

type WithFileNameSymbol<T> = T & {
  [fileNameSymbol]: string;
};

const frameworkRuntimeSet = new Set(
  frameworkList.map(f => f.useRuntime?.use || '@vercel/static-build')
);

function isApiDirBuild(build: Builder): boolean {
  const src = build.src?.replace(/^\.\//, '');
  return typeof src === 'string' && src.startsWith('api/');
}

function sortBuilders(buildA: Builder, buildB: Builder) {
  if (buildA && buildA.use && isOfficialRuntime('static-build', buildA.use)) {
    return 1;
  }

  if (buildB && buildB.use && isOfficialRuntime('static-build', buildB.use)) {
    return -1;
  }

  return 0;
}

const RUNTIME_MANIFEST_POLL_INTERVAL_MS = 2000;
const RUNTIME_MANIFEST_TIMEOUT_MS = 5000;
export default class DevServer {
  public cwd: string;
  public repoRoot: string;
  public proxy: httpProxy;
  public envConfigs: EnvConfigs;
  public files: BuilderInputs;

  private _address: URL | undefined;
  public get address(): URL {
    if (!this._address) {
      throw dev.DEV_INTERNAL_ADDRESS_UNAVAILABLE();
    }
    return this._address;
  }

  public devCacheDir: string;
  private currentDevCommand?: string;
  private initialDevCommandStarted = false;
  private caseSensitive: boolean;
  private apiDir: string | null;
  private apiExtensions: Set<string>;
  private server: http.Server;
  private queueServer: http.Server;
  private runtimeCacheServer: http.Server;
  private schedulesServer: http.Server;
  private queueOrigin?: string;
  private runtimeCacheOrigin?: string;
  private schedulesOrigin?: string;
  private schedulesSession?: Awaited<
    ReturnType<typeof createLocalSchedulesSession>
  >;
  private schedulesSessionPublication?: Promise<void>;
  private listenerStartup?: Promise<unknown>;
  private queuePort?: number;
  private runtimeCachePort?: number;
  private schedulesPort?: number;
  private routing: boolean;
  private devCommandPort?: number;
  private onConfig?: (config: VercelConfig) => void;
  private resourceProxyToken: string;
  private stopping: boolean;
  private stopPromise?: Promise<void>;
  private buildMatches: Map<string, BuildMatch>;
  private inProgressBuilds: Map<BuildMatch, Map<string | null, Promise<void>>>;
  private watcher?: FSWatcher;
  private watchAggregationId: NodeJS.Timer | null;
  private watchAggregationEvents: FSEvent[];
  private watchAggregationTimeout: number;
  private filter: (path: string) => boolean;
  private podId: string;
  private devProcess?: ChildProcess;
  private devProcessOrigin?: string;
  private devCommandEnv?: Env;
  private devCommandStarts = new Set<Promise<void>>();
  private shutdownCallbacks: Map<
    number /* PID */,
    undefined | (() => Promise<void>)
  >;
  private originalProjectSettings?: ProjectSettings;
  private projectSettings?: ProjectSettings;
  private services?: Service[];
  private orchestrator?: ServicesOrchestrator;
  private sidecarOrchestrator?: ServicesOrchestrator;
  private queueBroker?: QueueBroker;
  private scheduleBroker: ScheduleBroker;
  private staticSchedulesSnapshot?: ReturnType<typeof collectStaticSchedules>;
  private functionDispatchReady = false;
  private functionReconciliations = 0;
  private configGeneration = 0;
  private unmatchedQueuePatterns = new Set<string>();
  private functionDiscovery?: {
    key: string;
    promise: ReturnType<typeof collectDevFunctions>;
  };
  // Functions and schedules a framework dev server serves at
  // RUNTIME_MANIFEST_ROUTE, merged into the builder-discovered registry.
  private builderFunctionRegistry?: DevFunctionRegistry;
  private authoredSchedules?: Parameters<typeof collectStaticSchedules>[0];
  private runtimeManifest?: RuntimeDevManifest;
  private runtimeManifestOrigins = new Map<string, boolean>();
  private runtimeManifestTimer?: NodeJS.Timeout;
  private runtimeManifestPolling = false;
  private runtimeManifestAbort?: AbortController;
  private runtimeManifestWarning?: string;
  private functionRegistry: DevFunctionRegistry = {
    functions: new Map(),
    schedules: [],
    unmatchedPatterns: [],
  };
  private functionConfig?: VercelConfig;
  private runtimeCache?: RuntimeCacheStore;
  private sidecars?: DevSidecar[];
  private serviceRoutesTable?: Map<string, Route[]>;

  private vercelConfigWarning: boolean;
  private getVercelConfigPromise: Promise<VercelConfig> | null;
  private blockingBuildsPromise: Promise<void> | null;
  private startPromise: Promise<void> | null;
  private bulkRedirects: BulkRedirectTable | null;
  private bulkRedirectsSignature: string | null;
  private bulkRedirectsLastPath: string | null;
  private bulkRedirectsResolvedPath: string | null;
  private bulkRedirectsDirty: boolean;

  private envValues: Record<string, string>;
  /** Whether `envConfigs` came from `envValues` rather than .env files. */
  private envFromCloud = false;
  private useImplicitServicesEnvInjection: boolean;
  private projectId?: string;
  private orgId?: string;
  private reportError: (err: unknown) => void;

  private responseTransformsByReq = new WeakMap<
    http.IncomingMessage,
    Transform[]
  >();

  private shouldUseServicesOrchestrator(): boolean {
    return Boolean(this.services && this.services.length > 0);
  }

  private hasSubscribers(): boolean {
    return Boolean(this.sidecars?.length);
  }

  private getDevQueueEnv(): Record<string, string> {
    if (!this.queueOrigin) {
      return {};
    }
    return getDevQueueEnv(this.queueOrigin, this.hasSubscribers());
  }

  /**
   * Point Runtime Cache clients at the dev server's store, unless the developer
   * already configured a cache endpoint of their own (in their shell or env
   * files).
   */
  private getDevRuntimeCacheEnv(env: Env): Record<string, string> {
    if (!this.runtimeCacheOrigin || env.RUNTIME_CACHE_ENDPOINT) {
      return {};
    }

    if (process.env.RUNTIME_CACHE_ENDPOINT) {
      return {
        RUNTIME_CACHE_ENDPOINT: process.env.RUNTIME_CACHE_ENDPOINT,
        ...(process.env.RUNTIME_CACHE_HEADERS
          ? { RUNTIME_CACHE_HEADERS: process.env.RUNTIME_CACHE_HEADERS }
          : {}),
      };
    }

    return getDevRuntimeCacheEnv(
      this.runtimeCacheOrigin,
      DEV_RUNTIME_CACHE_API_PREFIX
    );
  }

  private get resourceEndpoints(): DevResourceEndpoints {
    if (!this.queueOrigin || !this.runtimeCacheOrigin) {
      throw new Error('Local resource servers have not started');
    }
    // The proxy paths are the router's; without it, only the direct ones exist.
    const proxied = (direct: string, path: string) =>
      this.routing ? `${this.address.origin}${path}` : direct;
    const runtimeCache = `${this.runtimeCacheOrigin}${DEV_RUNTIME_CACHE_API_PREFIX}`;
    return {
      queues: {
        direct: this.queueOrigin,
        proxy: proxied(
          this.queueOrigin,
          `${DEV_QUEUE_PROXY_PREFIX}/${this.resourceProxyToken}`
        ),
      },
      runtimeCache: {
        direct: runtimeCache,
        proxy: proxied(
          runtimeCache,
          `${DEV_RUNTIME_CACHE_PREFIX}${this.resourceProxyToken}${DEV_RUNTIME_CACHE_API_PREFIX}`
        ),
      },
      ...(this.schedulesOrigin
        ? {
            schedules: {
              direct: this.schedulesOrigin,
              proxy: proxied(
                this.schedulesOrigin,
                `${DEV_SCHEDULES_PROXY_PREFIX}/${this.resourceProxyToken}`
              ),
            },
          }
        : {}),
    };
  }

  private getDevResourceMeta(): {
    devResourceEndpoints: DevResourceEndpoints;
  } {
    return { devResourceEndpoints: this.resourceEndpoints };
  }

  private handleResourceServerRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    origin: string | undefined,
    handler: (
      req: http.IncomingMessage,
      res: http.ServerResponse,
      pathname: string
    ) => Promise<void>
  ): void {
    if (!origin || !this.isAuthorizedResourceRequest(req, DEV_RESOURCE_TOKEN)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Bearer' });
      res.end('Unauthorized');
      return;
    }

    if (!isValidDevResourceHost(origin, req.headers.host)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    void handler(req, res, pathname).catch(err => {
      output.debug(
        `Local resource request failed for ${req.url || '/'}: ${errorToString(err)}`
      );
      if (!res.headersSent) {
        res.writeHead(500);
      }
      res.end('Internal Server Error');
    });
  }

  private isAuthorizedResourceRequest(
    req: http.IncomingMessage,
    token: string
  ): boolean {
    const authorization = req.headers.authorization;
    if (typeof authorization !== 'string') return false;

    const encoder = new TextEncoder();
    const actual = encoder.encode(authorization);
    const expected = encoder.encode(`Bearer ${token}`);
    return (
      actual.length === expected.length && timingSafeEqual(actual, expected)
    );
  }

  private getBuilderDevEnv(match: BuildMatch, env: Env): Env {
    const result = { ...env, ...getDevSchedulesEnv(this.schedulesOrigin) };
    if (match.builderWithPkg.pkg.name !== '@vercel/container') return result;

    const endpoints = this.resourceEndpoints;
    Object.assign(result, getDevSchedulesEnv(endpoints.schedules?.proxy, true));
    if (result.VERCEL_QUEUE_BASE_URL === endpoints.queues.direct) {
      Object.assign(
        result,
        getDevQueueEnv(
          endpoints.queues.proxy,
          result.VERCEL_HAS_WORKER_SERVICES !== undefined
        )
      );
    }
    if (result.RUNTIME_CACHE_ENDPOINT === endpoints.runtimeCache.direct) {
      Object.assign(
        result,
        getDevRuntimeCacheEnv(endpoints.runtimeCache.proxy, '')
      );
    }
    return result;
  }

  private getSidecarDevMeta(match: BuildMatch): {
    serviceCount?: number;
  } {
    const serviceCount = (this.sidecars ?? []).filter(sidecar => {
      if (sidecar.builder.use !== match.use) return false;
      return !sidecar.workspace || sidecar.workspace === '.';
    }).length;

    return serviceCount > 0 ? { serviceCount } : {};
  }

  private async setupBuilderDevSidecars(): Promise<void> {
    if (this.shouldUseServicesOrchestrator()) {
      return;
    }

    // Sidecar topology is resolved once at startup, like configured services;
    // the individual service dev servers remain responsible for source reloads.
    const sidecars = this.sidecars ?? [];
    if (sidecars.length === 0) {
      return;
    }

    Object.assign(this.envConfigs.runEnv, this.getDevQueueEnv());

    const services = sidecars.map(toOrchestratorService);

    const orchestrator = new ServicesOrchestrator({
      services,
      cwd: this.cwd,
      repoRoot: this.repoRoot,
      env: this.envConfigs.allEnv,
      proxyOrigin: this.address.origin,
      resourceEndpoints: this.resourceEndpoints,
      useImplicitEnvInjection: false,
      preferServiceBuilder: true,
      onQueueSubscriptions: (serviceName, subscriptions) =>
        this.queueBroker?.updateServiceSubscriptions(
          serviceName,
          subscriptions
        ),
    });

    this.sidecarOrchestrator = orchestrator;
    this.queueBroker?.registerServices(services);

    try {
      await orchestrator.startAll();
    } catch (err) {
      await orchestrator.stopAll();
      this.sidecarOrchestrator = undefined;
      this.sidecars = [];
      throw err;
    }

    output.log(
      `Started ${sidecars.length} development ${plural(
        'sidecar',
        sidecars.length
      )}`
    );
  }

  private shouldBuildInDev = (build: Builder): boolean => {
    // `api/` builds are standalone serverless functions, never the frontend
    // build owned by the framework dev command. In services mode, the
    // orchestrator owns every service build, including services with `api/`
    // entrypoints.
    if (!this.shouldUseServicesOrchestrator() && isApiDirBuild(build)) {
      return true;
    }

    const { name } = npa(build.use);
    return !frameworkRuntimeSet.has(name || '');
  };

  constructor(cwd: string, options: DevServerOptions) {
    this.cwd = cwd;
    this.repoRoot = options.repoRoot ?? cwd;
    this.envConfigs = { buildEnv: {}, runEnv: {}, allEnv: {} };
    this.envValues = options.envValues || {};
    this.projectId = options.projectId;
    this.orgId = options.orgId;
    this.queuePort = options.queuePort;
    this.runtimeCachePort = options.runtimeCachePort;
    this.schedulesPort = options.schedulesPort;
    this.routing = options.routing ?? true;
    this.devCommandPort = options.devCommandPort;
    this.onConfig = options.onConfig;
    if (!this.routing && !this.devCommandPort) {
      throw new Error('Running without the router needs a `devCommandPort`');
    }
    this.scheduleBroker = new ScheduleBroker({
      ownerId: this.orgId ?? 'team_local',
      projectId: this.projectId ?? 'prj_local',
      trackId: 'development',
      dispatch: invocation => this.dispatchSchedule(invocation),
      onError: (err, invocation) => {
        try {
          output.error(
            `Failed to dispatch schedule "${invocation.schedule.name}": ${errorToString(err)}`
          );
        } catch {
          // Error reporting must never interrupt the scheduler.
        }
      },
    });
    this.resourceProxyToken = randomBytes(32).toString('base64url');
    this.reportError = createErrorReporter(code => options.onErrorCode?.(code));
    this.files = {};
    this.originalProjectSettings = options.projectSettings;
    this.projectSettings = options.projectSettings;
    this.services = options.services;
    this.useImplicitServicesEnvInjection =
      options.useImplicitServicesEnvInjection ?? true;
    this.caseSensitive = false;
    this.apiDir = null;
    this.apiExtensions = new Set();

    this.proxy = httpProxy.createProxyServer({
      changeOrigin: true,
      ws: true,
      xfwd: true,
    });
    this.proxy.on('proxyReqWs', (proxyReq, _req, socket) => {
      socket.once('close', () => proxyReq.destroy());
    });
    this.proxy.on('proxyRes', (proxyRes, req) => {
      // override "server" header, like production
      proxyRes.headers['server'] = 'Vercel';

      // Apply transform context for response that was stored
      // before proxying this request
      const responseTransforms = this.responseTransformsByReq.get(req);
      if (responseTransforms) {
        this.responseTransformsByReq.delete(req);
        applyResponseTransforms(proxyRes.headers, responseTransforms);
      }
    });
    this.proxy.on('error', (err, req, res) => {
      output.debug(
        `Proxy error for ${req?.url ?? 'unknown request'}: ${errorToString(err)}`
      );

      if (!res) {
        return;
      }

      if ('destroy' in res && typeof res.destroy === 'function') {
        res.destroy();
        return;
      }

      if (res instanceof http.ServerResponse) {
        if (!res.headersSent) {
          res.writeHead(502);
        }
        res.end();
      }
    });

    this.server = http.createServer(this.devServerHandler);
    this.server.timeout = 0; // Disable timeout
    this.queueServer = http.createServer((req, res) => {
      this.handleResourceServerRequest(
        req,
        res,
        this.queueOrigin,
        this.handleQueuesRoute
      );
    });
    this.runtimeCacheServer = http.createServer((req, res) => {
      this.handleResourceServerRequest(
        req,
        res,
        this.runtimeCacheOrigin,
        this.handleRuntimeCacheRoute
      );
    });
    this.schedulesServer = http.createServer((req, res) => {
      if (this.schedulesSession) {
        res.setHeader(
          LOCAL_SCHEDULES_SESSION_HEADER,
          this.schedulesSession.session.id
        );
      }
      this.handleResourceServerRequest(
        req,
        res,
        this.schedulesOrigin,
        this.handleSchedulesRoute
      );
    });
    this.stopping = false;
    this.buildMatches = new Map();
    this.inProgressBuilds = new Map();
    this.devCacheDir = join(getVercelDirectory(cwd), 'cache');

    this.vercelConfigWarning = false;
    this.getVercelConfigPromise = null;
    this.blockingBuildsPromise = null;
    this.startPromise = null;
    this.bulkRedirects = null;
    this.bulkRedirectsSignature = null;
    this.bulkRedirectsLastPath = null;
    this.bulkRedirectsResolvedPath = null;
    this.bulkRedirectsDirty = true;

    this.watchAggregationId = null;
    this.watchAggregationEvents = [];
    this.watchAggregationTimeout = 500;

    this.filter = path => Boolean(path);
    this.podId = Math.random().toString(32).slice(-5);

    this.shutdownCallbacks = new Map();
  }

  async exit(code = 1) {
    await this.stop(code);
    process.exit(code);
  }

  enqueueFsEvent(type: string, path: string): void {
    if (
      this.bulkRedirectsResolvedPath &&
      (path === this.bulkRedirectsResolvedPath ||
        path.startsWith(this.bulkRedirectsResolvedPath + sep))
    ) {
      this.bulkRedirectsDirty = true;
    }
    this.watchAggregationEvents.push({ type, path });
    if (this.watchAggregationId === null) {
      this.watchAggregationId = setTimeout(() => {
        const events = this.watchAggregationEvents.slice();
        this.watchAggregationEvents.length = 0;
        this.watchAggregationId = null;
        // Nothing awaits this, so a rejection (for example a `vercel.json`
        // edit that no longer resolves) would otherwise be unhandled. Report
        // it and keep serving; the next change re-resolves the config.
        this.handleFilesystemEvents(events).catch((err: unknown) => {
          output.prettyError(err);
          if (isError(err) && typeof err.stack === 'string') {
            output.debug(err.stack);
          }
        });
      }, this.watchAggregationTimeout);
    }
  }

  async handleFilesystemEvents(events: FSEvent[]): Promise<void> {
    if (this.stopping) return;
    output.debug(`Filesystem watcher notified of ${events.length} events`);

    const filesChanged: Set<string> = new Set();
    const filesRemoved: Set<string> = new Set();

    const distPaths: string[] = [];

    for (const buildMatch of this.buildMatches.values()) {
      for (const buildResult of buildMatch.buildResults.values()) {
        if (buildResult.distPath) {
          distPaths.push(buildResult.distPath);
        }
      }
    }

    events = events.filter(event =>
      distPaths.every(distPath => !event.path.startsWith(distPath))
    );
    if (events.length === 0) return;
    // Pause entrypoint dispatch until every watcher pass reconciles its builds.
    // The finally block also restores readiness after a rejected reload.
    this.functionReconciliations++;
    try {
      this.configGeneration++;
      this.functionDiscovery = undefined;

      // First, update the `files` mapping of source files
      for (const event of events) {
        if (event.type === 'add') {
          await this.handleFileCreated(event.path, filesChanged, filesRemoved);
        } else if (event.type === 'unlink') {
          this.handleFileDeleted(event.path, filesChanged, filesRemoved);
        } else if (event.type === 'change') {
          await this.handleFileModified(event.path, filesChanged, filesRemoved);
        }
      }

      const vercelConfig = await this.getVercelConfig();
      if (this.stopping) return;

      // Update the build matches in case an entrypoint was created or deleted
      await this.updateBuildMatches(vercelConfig);

      const filesChangedArray = [...filesChanged];
      const filesRemovedArray = [...filesRemoved];

      // Trigger rebuilds of any existing builds that are dependent
      // on one of the files that has changed
      const needsRebuild: Map<BuildResult, [string | null, BuildMatch]> =
        new Map();

      for (const match of this.buildMatches.values()) {
        this.canonicalizeFunctionBuild(match);
        for (const [requestPath, result] of match.buildResults) {
          // If the `BuildResult` is already queued for a re-build,
          // then we can skip subsequent lookups
          if (needsRebuild.has(result)) continue;

          if (Array.isArray(result.watch)) {
            for (const pattern of result.watch) {
              if (
                minimatches(filesChangedArray, pattern) ||
                minimatches(filesRemovedArray, pattern)
              ) {
                needsRebuild.set(result, [requestPath, match]);
                break;
              }
            }
          }
        }
      }

      if (needsRebuild.size > 0) {
        output.debug(`Triggering ${needsRebuild.size} rebuilds`);
        if (filesChangedArray.length > 0) {
          output.debug(`Files changed: ${filesChangedArray.join(', ')}`);
        }
        if (filesRemovedArray.length > 0) {
          output.debug(`Files removed: ${filesRemovedArray.join(', ')}`);
        }
        for (const [result, [requestPath, match]] of needsRebuild) {
          if (
            requestPath === null ||
            (await shouldServe(
              match,
              this.files,
              requestPath,
              this,
              vercelConfig
            ))
          ) {
            this.triggerBuild(
              match,
              requestPath,
              null,
              vercelConfig,
              result,
              filesChangedArray,
              filesRemovedArray
            ).catch((err: Error) => {
              output.warn(
                `An error occurred while rebuilding \`${match.src}\`:`
              );
              // biome-ignore lint/suspicious/noConsole: intentional console usage
              console.error(err.stack);
            });
          } else {
            output.debug(
              `Not rebuilding because \`shouldServe()\` returned \`false\` for "${match.use}" request path "${requestPath}"`
            );
          }
        }
      }
    } finally {
      this.functionReconciliations--;
    }
  }

  async handleFileCreated(
    fsPath: string,
    changed: Set<string>,
    removed: Set<string>
  ): Promise<void> {
    const name = relative(this.cwd, fsPath);
    try {
      await this.getVercelConfig();

      this.files[name] = await FileFsRef.fromFsPath({ fsPath });
      const extensionless = this.getExtensionlessFile(name);
      if (extensionless) {
        this.files[extensionless] = await FileFsRef.fromFsPath({ fsPath });
      }
      fileChanged(name, changed, removed);
      output.debug(`File created: ${name}`);
    } catch (err: unknown) {
      if (isErrnoException(err) && err.code === 'ENOENT') {
        output.debug(`File created, but has since been deleted: ${name}`);
        fileRemoved(name, this.files, changed, removed);
      } else {
        throw err;
      }
    }
  }

  handleFileDeleted(
    fsPath: string,
    changed: Set<string>,
    removed: Set<string>
  ): void {
    const name = relative(this.cwd, fsPath);
    output.debug(`File deleted: ${name}`);
    fileRemoved(name, this.files, changed, removed);
    const extensionless = this.getExtensionlessFile(name);
    if (extensionless) {
      output.debug(`File deleted: ${extensionless}`);
      fileRemoved(extensionless, this.files, changed, removed);
    }
  }

  async handleFileModified(
    fsPath: string,
    changed: Set<string>,
    removed: Set<string>
  ): Promise<void> {
    const name = relative(this.cwd, fsPath);
    try {
      this.files[name] = await FileFsRef.fromFsPath({ fsPath });
      fileChanged(name, changed, removed);
      output.debug(`File modified: ${name}`);
    } catch (err: unknown) {
      if (isErrnoException(err) && err.code === 'ENOENT') {
        output.debug(`File modified, but has since been deleted: ${name}`);
        fileRemoved(name, this.files, changed, removed);
      } else {
        throw err;
      }
    }
  }

  async updateBuildMatches(
    vercelConfig: VercelConfig,
    isInitial = false
  ): Promise<void> {
    const fileList = this.resolveBuildFiles(this.files);
    const matches = await getBuildMatches(
      vercelConfig,
      this.cwd,
      this,
      fileList
    );
    const sources = matches.map(m => m.src);

    if (isInitial && fileList.length === 0) {
      output.warn('There are no files inside your deployment.');
    }

    // Delete build matches that no longer exists
    const ops: Promise<void>[] = [];
    for (const src of this.buildMatches.keys()) {
      if (!sources.includes(src)) {
        output.debug(`Removing build match for "${src}"`);
        const match = this.buildMatches.get(src);
        if (match) {
          ops.push(shutdownBuilder(match));
        }
        this.buildMatches.delete(src);
      }
    }
    await Promise.all(ops);

    // Add the new matches to the `buildMatches` map
    const blockingBuilds: Promise<void>[] = [];
    for (const match of matches) {
      const currentMatch = this.buildMatches.get(match.src);
      if (!buildMatchEquals(currentMatch, match)) {
        output.debug(
          `Adding build match for "${match.src}" with "${match.use}"`
        );
        this.buildMatches.set(match.src, match);
        if (!isInitial && needsBlockingBuild(match)) {
          const buildPromise = executeBuild(
            vercelConfig,
            this,
            this.files,
            match,
            null,
            false
          );
          blockingBuilds.push(buildPromise);
        }
      }
    }

    if (blockingBuilds.length > 0) {
      output.debug(`Waiting for ${blockingBuilds.length} "blocking builds"`);
      this.blockingBuildsPromise = Promise.all(blockingBuilds)
        .then(() => {
          output.debug(
            `Cleaning up "blockingBuildsPromise" after successful resolve`
          );
          this.blockingBuildsPromise = null;
        })
        .catch((err?: Error) => {
          output.debug(
            `Cleaning up "blockingBuildsPromise" after error: ${err}`
          );
          this.blockingBuildsPromise = null;
          if (err) {
            output.prettyError(err);
          }
        });
    }

    // Sort build matches to make sure `@vercel/static-build` is always last
    this.buildMatches = new Map(
      [...this.buildMatches.entries()].sort((matchA, matchB) => {
        return sortBuilders(matchA[1] as Builder, matchB[1] as Builder);
      })
    );

    if (isInitial) {
      const warnings = new Set<string>();
      for (const match of this.buildMatches.values()) {
        const { builder } = match.builderWithPkg;
        if (!builder.getDevWarnings) continue;

        const builderWarnings = await builder.getDevWarnings({
          files: this.files,
          entrypoint: match.entrypoint,
          workPath: this.cwd,
          repoRootPath: this.repoRoot,
          config: { projectSettings: this.projectSettings, ...match.config },
          meta: {
            isDev: true,
            env: this.getBuilderDevEnv(match, this.envConfigs.runEnv),
            buildEnv: { ...this.envConfigs.buildEnv },
          },
        });
        for (const warning of builderWarnings) warnings.add(warning);
      }
      for (const warning of warnings) output.warn(warning);
    }
  }

  async getLocalEnv(fileName: string, base?: Env): Promise<Env> {
    // TODO: use the file watcher to only invalidate the env `dotfile`
    // once a change to the `fileName` occurs
    const filePath = join(this.cwd, fileName);
    let env: Env = {};
    try {
      const dotenv = await fs.readFile(filePath, 'utf8');
      output.debug(`Using local env: ${filePath}`);
      env = parseDotenv(dotenv);
      env = this.injectSystemValuesInDotenv(env);
    } catch (err: unknown) {
      if (!isErrnoException(err) || err.code !== 'ENOENT') {
        throw err;
      }
    }
    try {
      return {
        ...this.validateEnvConfig(fileName, base || {}, env),
      };
    } catch (err) {
      if (err instanceof MissingDotenvVarsError) {
        this.reportError(err);
        await this.exit();
      } else {
        throw err;
      }
    }
    return {};
  }

  clearVercelConfigPromise = () => {
    this.getVercelConfigPromise = null;
  };

  getVercelConfig(): Promise<VercelConfig> {
    if (this.getVercelConfigPromise) {
      return this.getVercelConfigPromise;
    }
    this.getVercelConfigPromise = (async () => {
      for (;;) {
        const generation = this.configGeneration;
        try {
          const config = await this._getVercelConfig();
          if (this.stopping || generation === this.configGeneration)
            return config;
        } catch (err) {
          if (this.stopping || generation === this.configGeneration) throw err;
        }
        // An edit arrived during async resolution. All callers await the fresh
        // pass, including the watcher, without needing a subsequent HTTP request.
        this.functionDiscovery = undefined;
      }
    })();

    // Clean up the promise once it has settled. Callers handle rejections on
    // the returned promise; this derived one must not reject unobserved, or a
    // config error would also surface as an unhandled rejection.
    const clear = this.clearVercelConfigPromise;
    this.getVercelConfigPromise.then(clear, clear);

    return this.getVercelConfigPromise;
  }

  get devCommand() {
    return this.getDevCommand(this.projectSettings);
  }

  /** Where the Development Command answers, once it's ready. */
  get devCommandOrigin(): string | undefined {
    return this.devProcessOrigin;
  }

  private getDevCommand(projectSettings?: ProjectSettings) {
    if (projectSettings?.devCommand) {
      return projectSettings.devCommand;
    } else if (projectSettings?.framework) {
      const frameworkSlug = projectSettings.framework;
      const framework = frameworkList.find(f => f.slug === frameworkSlug);

      if (framework) {
        const defaults = framework.settings.devCommand.value;
        if (defaults) {
          return defaults;
        }
      }

      // Once we're happy with this approach, the backend framework definitions
      // can be updated to contain a dev command. And we can remove this
      if (shouldUseExperimentalBackends(frameworkSlug)) {
        return 'npx @vercel/cervel dev';
      }
    }
    return undefined;
  }

  private getFunctionDiscovery(
    options: Parameters<typeof collectDevFunctions>[0]
  ): ReturnType<typeof collectDevFunctions> {
    const key = JSON.stringify(options);
    if (!this.functionDiscovery || this.functionDiscovery.key !== key) {
      const promise = collectDevFunctions(options);
      this.functionDiscovery = { key, promise };
      void promise.catch(() => {
        if (this.functionDiscovery?.promise === promise)
          this.functionDiscovery = undefined;
      });
    }
    return this.functionDiscovery.promise;
  }

  getDevFunction(outputPath: string): RegisteredDevFunction | undefined {
    return this.functionRegistry.functions.get(outputPath);
  }

  getDevSchedules(): DevFunctionRegistry['schedules'] {
    return this.functionRegistry.schedules;
  }

  private async dispatchSchedule({
    delivery,
    signal,
  }: ScheduleDispatch): Promise<void> {
    signal.throwIfAborted();
    if (this.stopping) throw new Error('Local Schedules is stopping');
    if (delivery.type === 'queue') {
      if (!this.queueBroker) throw new Error('Local Queue broker is not ready');
      this.queueBroker.enqueue(
        delivery.topic,
        Buffer.from(JSON.stringify(delivery.message)),
        'application/json'
      );
      return;
    }
    if (delivery.type === 'path') {
      // Like the hosted dispatcher, which requests the path on the deployment,
      // go through vercel dev's own routing so builder functions, rewrites,
      // and the framework dev server all handle it as they would a request.
      if (!this._address) {
        throw new Error(
          `Schedule path "${delivery.path}" is not ready because vercel dev is not listening yet`
        );
      }
      signal.throwIfAborted();
      // Like the hosted dispatcher, a path receives CRON_SECRET as a bearer token.
      const cronSecret =
        this.envConfigs.runEnv.CRON_SECRET ?? process.env.CRON_SECRET;
      const response = await directFetch(
        `${this._address.origin}${delivery.path}`,
        {
          method: delivery.requestMethod,
          headers: {
            ...delivery.headers,
            ...(cronSecret ? { authorization: `Bearer ${cronSecret}` } : {}),
          },
          signal,
        }
      );
      if (!response.ok) {
        throw new Error(
          `Schedule path "${delivery.path}" returned HTTP ${response.status}`
        );
      }
      return;
    }
    const invoke = this.resolveDevFunction(delivery.function);
    if (!invoke) {
      throw new Error(
        `Schedule function "${delivery.function}" is missing or not ready`
      );
    }
    signal.throwIfAborted();
    let onAbort: () => void = () => {};
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      // HTTP dispatch honors the signal. Legacy Lambda invocation cannot be
      // interrupted; release its waiter on cancellation and let shutdown own
      // the process. Work already accepted cannot be undone.
      const result = await Promise.race([
        aborted,
        invoke({
          method: 'POST',
          headers: delivery.headers,
          body: Buffer.alloc(0),
          signal,
        }),
      ]);
      if (!result)
        throw new Error(
          `Schedule function "${delivery.function}" is missing or not ready`
        );
      if (!result.ok)
        throw new Error(
          `Schedule function "${delivery.function}" returned HTTP ${result.status}`
        );
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  // Resolve only after the match scan, never by public URL or shouldServe().
  // The broker can defer without consuming an attempt while targets are absent.
  resolveDevFunction(outputPath: string): FunctionDispatch | null {
    const fn = this.getDevFunction(outputPath);
    if (!fn || this.stopping) return null;
    if (fn.invocation.type === 'http') {
      if (!this.devProcessOrigin) return null;
    } else if (
      !this.functionDispatchReady ||
      this.functionReconciliations > 0 ||
      !this.getDevFunctionMatch(fn)
    ) {
      return null;
    }
    return request => this.invokeDevFunction(outputPath, request);
  }

  private getDevFunctionMatch(
    fn: RegisteredDevFunction
  ): BuildMatch | undefined {
    if (fn.invocation.type !== 'entrypoint' || fn.scope.target !== 'builder')
      return;
    const { entrypoint } = fn.invocation;
    return [...this.buildMatches.values()].find(
      match =>
        match.entrypoint === entrypoint &&
        match.use === fn.scope.build.use &&
        deepEqual(match.config ?? {}, fn.scope.build.config ?? {})
    );
  }

  private canonicalizeFunctionBuild(match: BuildMatch): boolean {
    if (
      ![...this.functionRegistry.functions.values()].some(
        fn => this.getDevFunctionMatch(fn) === match
      )
    )
      return false;

    // A registered entrypoint has one build, independent of its public URL.
    // Retain watches from results created before the function was registered.
    if (
      match.buildResults.size &&
      !(match.buildResults.size === 1 && match.buildResults.has(null))
    ) {
      const results = [...match.buildResults.values()];
      const result = results[results.length - 1];
      result.watch = [...new Set(results.flatMap(result => result.watch))];
      match.buildResults.clear();
      match.buildResults.set(null, result);
    }
    return true;
  }

  async invokeDevFunction(
    outputPath: string,
    request: FunctionInvocationRequest
  ): ReturnType<FunctionDispatch> {
    request.signal?.throwIfAborted();
    const fn = this.getDevFunction(outputPath);
    if (!fn || !this.resolveDevFunction(outputPath)) return null;
    const generation = this.configGeneration;
    const isCurrent = () =>
      !this.stopping &&
      generation === this.configGeneration &&
      this.getDevFunction(outputPath) === fn;
    if (fn.invocation.type === 'http') {
      // Framework paths belong to its dev origin, not the public CLI router.
      const response = await directFetch(
        `${this.devProcessOrigin}${fn.invocation.pathname}`,
        { ...request, redirect: 'manual' }
      );
      await response.arrayBuffer();
      return { ok: response.ok, status: response.status };
    }

    const match = this.getDevFunctionMatch(fn)!;
    const config = this.functionConfig!;
    const req = new http.IncomingMessage(new Socket());
    req.method = request.method;
    req.url = `/${outputPath}`;
    req.headers = { host: this.address.host, ...request.headers };
    const requestId = generateRequestId(this.podId, true);
    const currentMatch = () =>
      !request.signal?.aborted &&
      isCurrent() &&
      this.getDevFunctionMatch(fn) === match;
    const devServerResult = await this.startBuildMatchDevServer(
      match,
      outputPath
    );
    if (devServerResult) {
      const { port, pid, shutdown, persistent } = devServerResult;
      this.shutdownCallbacks.set(pid, shutdown);
      try {
        if (!currentMatch()) return null;
        const response = await directFetch(
          `http://127.0.0.1:${port}/${outputPath}`,
          {
            ...request,
            headers: nodeHeadersToFetchHeaders({
              ...req.headers,
              ...this.getProxyHeaders(req, requestId, true),
            }),
            redirect: 'manual',
          }
        );
        await response.arrayBuffer();
        return { ok: response.ok, status: response.status };
      } finally {
        const current = this.getDevFunction(outputPath);
        if (
          (this.stopping ||
            !persistent ||
            !current ||
            this.getDevFunctionMatch(current) !== match) &&
          this.shutdownCallbacks.has(pid)
        ) {
          await this.killBuilderDevServer(pid);
        }
      }
    }
    if (!currentMatch()) return null;
    // Scalar v3 results are stored under the builder entrypoint in dev. This
    // artifact key is distinct from the deployment output identity and URL.
    // VX builders only reveal their result version after the build completes.
    const { entrypoint } = fn.invocation;
    const getAsset = () =>
      match.buildOutput[
        (match.buildResultVersion ?? match.builderWithPkg.builder.version) === 2
          ? outputPath
          : entrypoint
      ];
    this.canonicalizeFunctionBuild(match);
    let asset = getAsset();
    if (!asset || this.inProgressBuilds.get(match)?.size) {
      // Direct builds must rebuild on watched changes even when shouldServe()
      // rejects every public path. Reuse the unconditional build/memo slot.
      await this.triggerBuild(match, null, null, config);
      asset = getAsset();
    }
    if (!currentMatch()) return null;
    if (!asset || asset.type !== 'Lambda' || !asset.fn) {
      return { ok: false, status: 404 };
    }
    const result = await this.invokeBuiltLambda(
      asset,
      req,
      requestId,
      request.body
    );
    return {
      ok: result.statusCode >= 200 && result.statusCode < 300,
      status: result.statusCode,
    };
  }

  private async startBuildMatchDevServer(
    match: BuildMatch,
    requestPath: string
  ): Promise<StartDevServerResult> {
    const { builder } = match.builderWithPkg;
    if (!builder.startDevServer) return null;
    const { envConfigs, files, devCacheDir, cwd: workPath } = this;
    return builder.startDevServer({
      files,
      entrypoint: match.entrypoint,
      workPath,
      config: match.config || {},
      repoRootPath: this.repoRoot,
      meta: {
        isDev: true,
        ...this.getDevResourceMeta(),
        requestPath,
        devCacheDir,
        ...this.getSidecarDevMeta(match),
        env: this.getBuilderDevEnv(match, {
          ...envConfigs.runEnv,
          VERCEL_DEBUG_PREFIX: output.debugEnabled ? '[builder]' : undefined,
        }),
        buildEnv: { ...envConfigs.buildEnv },
      },
    });
  }

  private invokeBuiltLambda(
    asset: BuiltLambda,
    req: http.IncomingMessage,
    requestId: string,
    body: Buffer
  ): Promise<InvokeResult> {
    const payload: InvokePayload = {
      method: req.method || 'GET',
      host: req.headers.host,
      path: req.url || '/',
      headers: {
        ...req.headers,
        ...this.getProxyHeaders(req, requestId, true),
      },
      encoding: 'base64',
      body: body.toString('base64'),
    };
    return asset.fn!<InvokeResult>({
      Action: 'Invoke',
      body: JSON.stringify(payload),
    });
  }

  async _getVercelConfig(): Promise<VercelConfig> {
    const generation = this.configGeneration;
    // --local-config names the config outright, so vercel.ts isn't compiled:
    // a compile failure would otherwise fail every reload.
    let configPath = localConfigFlagPath();
    if (!configPath) {
      const { compileVercelConfig } = await import('../compile-vercel-config');
      const compiled = await compileVercelConfig(this.cwd);
      // Dev follows authored sources, not orphaned compiled output after a
      // source is removed (including across restarts).
      configPath = getVercelConfigPath(this.cwd, !!compiled.sourceFile);
    }

    const [
      pkg = null,
      // The default empty `vercel.json` is used to serve all
      // files as static when no `vercel.json` is present
      authoredVercelConfig = { version: 2, [fileNameSymbol]: 'vercel.json' },
    ] = await Promise.all([
      this.readJsonFile<PackageJson>('package.json'),
      this.readJsonFile<VercelConfig>(configPath, true),
    ]);

    // Validate what the user actually wrote. Everything below turns
    // `vercelConfig` into a derived build plan (zero-config builders, the
    // `proxy` builder, transformed routes), and those derived fields must not
    // be fed back through a validator whose rules are about authored config.
    await this.validateVercelConfig(authoredVercelConfig);
    const vercelConfig = normalizeFunctionTriggers(authoredVercelConfig);

    // Builder detection consumes and deletes `functions`; discovery needs
    // the authored configuration, not the resulting build plan.
    const functionConfig = structuredClone(vercelConfig);
    let sourceFiles: string[] | undefined;
    for (const [name, service] of Object.entries(
      this.queueBroker
        ? (vercelConfig.services ?? vercelConfig.experimentalServicesV2 ?? {})
        : {}
    )) {
      if (
        Object.values(service.functions ?? {}).some(fn =>
          fn.experimentalTriggers?.some(
            trigger => trigger.type === 'queue/v2beta'
          )
        )
      ) {
        throw dev.DEV_QUEUE_FUNCTION_UNSUPPORTED({
          sourceFile: `services.${name}.functions`,
          reason:
            'service-hosted function queue triggers are not supported locally yet',
        });
      }
    }

    const nextProjectSettings = {
      ...this.originalProjectSettings,
      ...pickOverrides(vercelConfig),
    };

    const { error: routeError, routes: maybeRoutes } =
      getTransformedRoutes(vercelConfig);
    if (routeError) {
      this.reportError(routeError);
      await this.exit();
    }
    vercelConfig.routes = maybeRoutes || [];
    const hasServices = (this.services?.length ?? 0) > 0;

    // no builds -> zero config
    //
    // Skip zero-config builder detection when the dev server already has
    // resolved services (`experimentalServices`/`experimentalServicesV2`): the
    // services orchestrator owns building and running them.
    const hasResolvedServices = !!this.services && this.services.length > 0;
    if (
      !vercelConfig.experimentalServices &&
      !hasResolvedServices &&
      (!vercelConfig.builds || vercelConfig.builds.length === 0)
    ) {
      const featHandleMiss = true; // enable for zero config
      const { projectSettings, cleanUrls, trailingSlash } = vercelConfig;

      const files = (await getFiles(this.cwd, {})).map(f =>
        relative(this.cwd, f)
      );
      sourceFiles = files;

      const detectionOptions = {
        tag: 'latest',
        bunVersion: vercelConfig.bunVersion,
        functions: vercelConfig.functions,
        projectSettings: projectSettings || nextProjectSettings,
        featHandleMiss,
        cleanUrls,
        trailingSlash,
        proxy: vercelConfig.proxy,
        workPath: this.cwd,
      };
      let detectedBuilders = await detectBuildersWithServices(
        files,
        pkg,
        detectionOptions
      );
      while (
        detectedBuilders.errors?.length === 1 &&
        detectedBuilders.errors[0].code === 'unused_function'
      ) {
        // The detector exposes the unused pattern only in its message. Retry
        // without that trigger declaration; discovery diagnoses the root map,
        // including missing static schedule targets, without exiting on reload.
        const error = detectedBuilders.errors[0];
        const unmatchedTrigger = Object.entries(
          detectionOptions.functions ?? {}
        ).find(
          ([pattern, fn]) =>
            error.message.startsWith(
              `The pattern "${pattern}" defined in \`functions\` `
            ) &&
            fn.experimentalTriggers?.some(
              trigger =>
                trigger.type === 'queue/v2beta' ||
                trigger.type === 'schedule/v1beta'
            )
        );
        if (!unmatchedTrigger) break;
        detectionOptions.functions = { ...detectionOptions.functions };
        delete detectionOptions.functions[unmatchedTrigger[0]];
        detectedBuilders = await detectBuildersWithServices(
          files,
          pkg,
          detectionOptions
        );
      }
      const {
        builders,
        warnings,
        errors,
        defaultRoutes,
        redirectRoutes,
        rewriteRoutes,
        errorRoutes,
      } = detectedBuilders;
      const hostRewriteRoutes = (
        detectedBuilders as typeof detectedBuilders & {
          hostRewriteRoutes?: Route[] | null;
        }
      ).hostRewriteRoutes;

      if (errors) {
        if (this.functionConfig) throw errors[0];
        this.reportError(errors[0]);
        await this.exit();
      }

      if (warnings?.length > 0) {
        warnings.forEach(warning =>
          output.warn(warning.message, null, warning.link, warning.action)
        );
      }

      if (builders) {
        // A buildpack-backed framework build (`<detect>` + `config.buildpack`)
        // produces a container image, which has no dev equivalent yet.
        const buildpackRuntime = builders
          .map(getBuildpackRuntime)
          .find((runtime): runtime is string => runtime !== undefined);
        if (buildpackRuntime) {
          throw buildpackDevUnsupportedError(buildpackRuntime);
        }
        vercelConfig.builds = vercelConfig.builds || [];
        vercelConfig.builds.push(...builders);

        delete vercelConfig.functions;
      }

      // If auto-detection generated top-level service rewrites (V2),
      // convert them to Route[] separately so they can be appended to the
      // route table without re-running getTransformedRoutes on an already-
      // transformed vercelConfig (which would double-transform routes).
      const serviceRewrites = (
        detectedBuilders as typeof detectedBuilders & {
          serviceRewrites?: Rewrite[];
        }
      ).serviceRewrites;
      const serviceRewriteRoutes =
        serviceRewrites && serviceRewrites.length > 0
          ? convertRewrites(serviceRewrites)
          : null;

      let routes: Route[] = [];
      routes.push(...(redirectRoutes || []));
      routes = appendRoutesToPhase({
        routes,
        newRoutes: hostRewriteRoutes ?? null,
        phase: null,
      });
      routes.push(
        ...appendRoutesToPhase({
          routes: vercelConfig.routes,
          newRoutes: [
            ...(rewriteRoutes || []),
            ...(serviceRewriteRoutes || []),
          ],
          phase: 'filesystem',
        })
      );
      routes = appendRoutesToPhase({
        routes,
        newRoutes: errorRoutes,
        phase: 'error',
      });
      routes.push(...(defaultRoutes || []));
      vercelConfig.routes = routes;
    } else if (hasResolvedServices && vercelConfig.proxy) {
      // Service builds are owned by the orchestrator; only the top-level
      // proxy participates in the dev server's build pipeline.
      const { entrypoint } = vercelConfig.proxy;
      if (!(await fs.pathExists(join(this.cwd, entrypoint)))) {
        output.error(
          `The proxy entrypoint \`${entrypoint}\` does not exist. Set \`proxy.entrypoint\` to an existing \`.js\` or \`.ts\` file.`
        );
        await this.exit();
      }
      vercelConfig.builds = vercelConfig.builds || [];
      vercelConfig.builds.push(
        getProxyBuilder(vercelConfig.proxy, 'latest', vercelConfig.functions)
      );
    }

    if (this.sidecars === undefined) {
      const services = (this.services ?? []).filter(isExperimentalServiceV2);
      this.sidecars = await collectBuilderDevSidecars({
        builds: this.shouldUseServicesOrchestrator()
          ? services.map(service => service.builder)
          : (vercelConfig.builds ?? []),
        workPath: this.cwd,
        services,
      });
    }

    // Retain original provider scopes even when a Development Command takes
    // their place in the build pipeline. Providers select their own sources.
    const functionBuilds = [...(vercelConfig.builds ?? [])];
    if (Array.isArray(vercelConfig.builds)) {
      if (this.getDevCommand(nextProjectSettings) || hasServices) {
        vercelConfig.builds = vercelConfig.builds.filter(this.shouldBuildInDev);
      }

      // `@vercel/static-build` needs to be the last builder
      // since it might catch all other requests
      vercelConfig.builds.sort(sortBuilders);
    }

    // TODO: temporarily strip and warn since `has` is not implemented yet
    vercelConfig.routes = (vercelConfig.routes || []).filter(route => {
      if ('has' in route) {
        if (!this.vercelConfigWarning) {
          this.vercelConfigWarning = true;
          output.warn(
            `The "has" property in ${vercelConfig[fileNameSymbol]} will be ignored during development. Deployments will work as expected.`
          );
        }
        return false;
      }
      return true;
    });

    // Update the env vars configuration
    let [runEnv, buildEnv] = await Promise.all([
      this.getLocalEnv('.env', vercelConfig.env),
      this.getLocalEnv('.env.build', vercelConfig.build?.env),
    ]);

    let allEnv = { ...buildEnv, ...runEnv };

    // If no .env/.build.env is present, use cloud environment variables
    const envFromCloud = Object.keys(allEnv).length === 0;
    if (envFromCloud) {
      const envValues = { ...this.envValues };
      if (this.address.host) {
        envValues['VERCEL_URL'] = this.address.host;
      }
      allEnv = { ...envValues };
      runEnv = { ...envValues };
      buildEnv = { ...envValues };
    }

    // Default runtimes only after local/cloud resolution, preserving overrides.
    runEnv.NODE_ENV ??= process.env.NODE_ENV ?? 'development';
    allEnv.NODE_ENV ??= runEnv.NODE_ENV;

    // legacy NOW_REGION env variable
    runEnv['NOW_REGION'] = 'dev1';
    buildEnv['NOW_REGION'] = 'dev1';
    allEnv['NOW_REGION'] = 'dev1';

    // simulate parts of the platform for local environment
    allEnv['VERCEL_ENV'] = 'development';
    allEnv['VERCEL'] = '1';

    // Expose the linked project's IDs the same way the platform does in
    // prod/preview. Don't override a value the user explicitly set in their
    // shell or `.env` files.
    if (this.projectId && !process.env.VERCEL_PROJECT_ID) {
      if (!('VERCEL_PROJECT_ID' in allEnv)) {
        allEnv['VERCEL_PROJECT_ID'] = this.projectId;
      }
      if (!('VERCEL_PROJECT_ID' in runEnv)) {
        runEnv['VERCEL_PROJECT_ID'] = this.projectId;
      }
    }
    if (this.orgId && !process.env.VERCEL_ORG_ID) {
      if (!('VERCEL_ORG_ID' in allEnv)) {
        allEnv['VERCEL_ORG_ID'] = this.orgId;
      }
      if (!('VERCEL_ORG_ID' in runEnv)) {
        runEnv['VERCEL_ORG_ID'] = this.orgId;
      }
    }

    // mirror how VERCEL_REGION is injected in prod/preview
    // only inject in `runEnvs`, because `allEnvs` is exposed to dev command
    // and should not contain VERCEL_REGION
    if (nextProjectSettings?.autoExposeSystemEnvs) {
      runEnv['VERCEL_REGION'] = 'dev1';
    }

    // Reapply CLI and resource configuration when a config refresh recreates runEnv.
    runEnv.VERCEL_CLI_VERSION = cliPkg.version;
    Object.assign(runEnv, this.getDevQueueEnv());
    Object.assign(runEnv, getDevSchedulesEnv(this.schedulesOrigin));
    Object.assign(allEnv, getDevSchedulesEnv(this.schedulesOrigin));

    // Functions share the dev server's Runtime Cache store.
    Object.assign(runEnv, this.getDevRuntimeCacheEnv(runEnv));

    const hasQueueFunctions = Object.values(
      functionConfig.functions ?? {}
    ).some(fn =>
      fn.experimentalTriggers?.some(trigger => trigger.type === 'queue/v2beta')
    );
    if (this.queueBroker && hasQueueFunctions && hasResolvedServices) {
      throw dev.DEV_QUEUE_FUNCTION_UNSUPPORTED({
        sourceFile: 'functions',
        reason:
          'service-hosted function queue triggers are not supported locally yet',
      });
    }
    let registry = await this.getFunctionDiscovery({
      scopes: (hasResolvedServices ? [] : functionBuilds).map(build => ({
        build,
        target: vercelConfig.builds?.includes(build) ? 'builder' : 'framework',
      })),
      workPath: this.cwd,
      files: (
        sourceFiles ??
        (await getFiles(this.cwd, {})).map(f => relative(this.cwd, f))
      ).sort(),
      // Builder Config predates nullable project command overrides. Keep
      // the authored values intact rather than turning null into defaults.
      config: functionConfig as unknown as Config,
      env: {
        ...process.env,
        ...allEnv,
        ...this.getDevQueueEnv(),
        ...getDevSchedulesEnv(this.schedulesOrigin),
        ...this.getDevRuntimeCacheEnv(allEnv),
      },
    });
    let subscriptions: FunctionQueueSubscription[];
    let staticSchedules: ReturnType<typeof collectStaticSchedules>;
    let sourceChanged: boolean;
    const builderRegistry = registry;
    const authoredSchedules = getNamedSchedules(functionConfig.schedules);
    try {
      subscriptions = deriveQueueSubscriptions(builderRegistry);
      this.queueBroker?.validateFunctionSubscriptions(subscriptions);
      registry = withRuntimeDevManifest(builderRegistry, this.runtimeManifest);
      staticSchedules = collectStaticSchedules(authoredSchedules, registry);
      sourceChanged = !deepEqual(this.staticSchedulesSnapshot, staticSchedules);
      if (sourceChanged) this.scheduleBroker.validateStatic(staticSchedules);
    } catch (err) {
      this.functionDiscovery = undefined;
      throw err;
    }
    const { unmatchedPatterns } = registry;

    await this.refreshBulkRedirects(vercelConfig.bulkRedirectsPath);
    // Watchers can run before the initial command is ready. Let that start
    // settle before comparing environments or replacing its child.
    if (this.devCommandStarts.size) await Promise.all(this.devCommandStarts);
    if (this.stopping || generation !== this.configGeneration)
      return vercelConfig;

    const restartForFunctionEnv = Boolean(
      this.devCommandEnv &&
        [...registry.functions.values()].some(
          fn => fn.invocation.type === 'http'
        ) &&
        !deepEqual(this.devCommandEnv, allEnv)
    );

    const previousProcess = this.devProcess;
    const previousOrigin = this.devProcessOrigin;
    const previousCommand = this.currentDevCommand;
    const previousEnv = this.devCommandEnv;
    const previousRuntime = {
      projectSettings: this.projectSettings,
      allEnv: previousEnv ?? this.envConfigs.allEnv,
    };
    let restarted: { origin?: string } | undefined;
    let validated = false;
    try {
      // The initial dev command start lives in start(), in parallel with scanning.
      if (this.initialDevCommandStarted) {
        await this.runDevCommand(
          restartForFunctionEnv,
          { projectSettings: nextProjectSettings, allEnv },
          origin => {
            restarted = { origin };
          }
        );
      }
      if (this.stopping || generation !== this.configGeneration)
        return vercelConfig;

      // Runtime subscriptions and dynamic schedules can arrive during restart.
      // Keep the candidate origin unavailable until both checks pass.
      this.queueBroker?.validateFunctionSubscriptions(subscriptions);
      sourceChanged = !deepEqual(this.staticSchedulesSnapshot, staticSchedules);
      // A changed source snapshot reapplies ALL static definitions, like a
      // deployment. Unchanged sources preserve SDK edits, including replacement
      // by a same-name dynamic schedule, without preparing core definitions.
      if (sourceChanged) {
        this.scheduleBroker.validateStatic(staticSchedules);
        this.scheduleBroker.reconcileStatic(staticSchedules);
        this.staticSchedulesSnapshot = structuredClone(staticSchedules);
      }
      validated = true;
    } finally {
      if (
        !this.stopping &&
        !validated &&
        (this.devProcess !== previousProcess ||
          this.devProcessOrigin !== previousOrigin ||
          this.currentDevCommand !== previousCommand ||
          this.devCommandEnv !== previousEnv)
      ) {
        await this.runDevCommand(true, previousRuntime);
      }
    }

    this.projectSettings = nextProjectSettings;
    this.caseSensitive = hasNewRoutingProperties(vercelConfig);
    this.apiDir = detectApiDirectory(vercelConfig.builds || []);
    this.apiExtensions = detectApiExtensions(vercelConfig.builds || []);
    this.envConfigs = { buildEnv, runEnv, allEnv };
    this.envFromCloud = envFromCloud;
    this.functionRegistry = registry;
    this.builderFunctionRegistry = builderRegistry;
    this.authoredSchedules = authoredSchedules;
    this.functionConfig = vercelConfig;
    if (restarted) this.devProcessOrigin = restarted.origin;
    this.queueBroker?.setFunctionSubscriptions(subscriptions, outputPath =>
      this.resolveDevFunction(outputPath)
    );
    for (const pattern of unmatchedPatterns) {
      if (!this.unmatchedQueuePatterns.has(pattern)) {
        const warning = dev.DEV_QUEUE_FUNCTION_UNMATCHED({ pattern });
        output.warn(`[${warning.name}] ${warning.message} ${warning.fix}`);
      }
    }
    this.unmatchedQueuePatterns = new Set(unmatchedPatterns);
    this.onConfig?.(functionConfig);

    return vercelConfig;
  }

  private startRuntimeManifestPolling(): void {
    void this.refreshRuntimeManifest();
    this.runtimeManifestTimer = setInterval(
      () => void this.refreshRuntimeManifest(),
      RUNTIME_MANIFEST_POLL_INTERVAL_MS
    );
    this.runtimeManifestTimer.unref();
  }

  /**
   * Fetches the framework dev server's runtime manifest and reconciles its
   * functions and schedules. Dev servers that respond 404 on their first fetch
   * are not polled again until the dev command restarts on a new origin.
   */
  async refreshRuntimeManifest(): Promise<void> {
    const origin = this.devProcessOrigin;
    if (
      !origin ||
      this.stopping ||
      this.runtimeManifestPolling ||
      this.getVercelConfigPromise ||
      this.runtimeManifestOrigins.get(origin) === false
    ) {
      return;
    }
    this.runtimeManifestPolling = true;
    const generation = this.configGeneration;
    // A restart or config reload while the request is in flight makes its
    // manifest stale: the next poll fetches it again from the current state.
    const isCurrent = () =>
      !this.stopping &&
      origin === this.devProcessOrigin &&
      generation === this.configGeneration &&
      !this.getVercelConfigPromise;
    // Bounds the headers and the body, so a stalled response can't hold
    // `runtimeManifestPolling` and stop every later poll.
    const abort = new AbortController();
    this.runtimeManifestAbort = abort;
    const timeout = setTimeout(
      () => abort.abort(),
      RUNTIME_MANIFEST_TIMEOUT_MS
    );
    timeout.unref();
    try {
      let response: Awaited<ReturnType<typeof directFetch>>;
      let body: unknown;
      try {
        response = await directFetch(`${origin}${RUNTIME_MANIFEST_ROUTE}`, {
          headers: { accept: 'application/json' },
          signal: abort.signal,
        });
        if (response.ok) body = await response.text();
      } catch {
        // The dev server is restarting, not listening yet, or timed out.
        return;
      }
      if (!isCurrent()) return;
      let manifest: RuntimeDevManifest | undefined;
      if (response.status === 404 || response.status === 405) {
        if (!this.runtimeManifestOrigins.has(origin)) {
          this.runtimeManifestOrigins.set(origin, false);
        }
      } else if (!response.ok) {
        return;
      } else {
        this.runtimeManifestOrigins.set(origin, true);
        try {
          manifest = parseRuntimeDevManifest(JSON.parse(body as string));
        } catch (reason) {
          this.warnRuntimeManifest(
            dev.DEV_RUNTIME_MANIFEST_INVALID({
              origin,
              reason: String(reason),
            })
          );
          return;
        }
      }
      if (deepEqual(this.runtimeManifest, manifest)) return;
      this.applyRuntimeManifest(manifest);
    } finally {
      clearTimeout(timeout);
      if (this.runtimeManifestAbort === abort) {
        this.runtimeManifestAbort = undefined;
      }
      this.runtimeManifestPolling = false;
    }
  }

  private applyRuntimeManifest(manifest: RuntimeDevManifest | undefined) {
    if (!this.builderFunctionRegistry) return;
    try {
      const registry = withRuntimeDevManifest(
        this.builderFunctionRegistry,
        manifest
      );
      const staticSchedules = collectStaticSchedules(
        this.authoredSchedules ?? [],
        registry
      );
      if (!deepEqual(this.staticSchedulesSnapshot, staticSchedules)) {
        this.scheduleBroker.validateStatic(staticSchedules);
        this.scheduleBroker.reconcileStatic(staticSchedules);
        this.staticSchedulesSnapshot = structuredClone(staticSchedules);
      }
      this.functionRegistry = registry;
      this.runtimeManifest = manifest;
      this.runtimeManifestWarning = undefined;
    } catch (err) {
      // Keep the last valid snapshot, like builder manifest errors.
      this.warnRuntimeManifest(err);
    }
  }

  private warnRuntimeManifest(err: unknown) {
    const diagnostic = err as { name?: string; message?: string; fix?: string };
    const message =
      err instanceof Error || (err && typeof err === 'object')
        ? [
            diagnostic.name && `[${diagnostic.name}]`,
            diagnostic.message,
            diagnostic.fix,
          ]
            .filter(Boolean)
            .join(' ')
        : String(err);
    if (message === this.runtimeManifestWarning) return;
    this.runtimeManifestWarning = message;
    output.warn(message);
  }

  private async refreshBulkRedirects(
    bulkRedirectsPath?: string | null
  ): Promise<void> {
    const configPath = bulkRedirectsPath ?? null;

    // Skip the signature walk unless the config path changed or the
    // watcher saw a change under the redirects path.
    if (configPath === this.bulkRedirectsLastPath && !this.bulkRedirectsDirty) {
      return;
    }

    this.bulkRedirectsLastPath = configPath;
    this.bulkRedirectsDirty = false;
    this.bulkRedirectsResolvedPath = configPath
      ? resolveBulkRedirectsPath(this.cwd, configPath)
      : null;

    if (!configPath) {
      this.bulkRedirects = null;
      this.bulkRedirectsSignature = null;
      return;
    }

    const signature = await getBulkRedirectsSignature(this.cwd, configPath);
    if (signature === this.bulkRedirectsSignature) {
      return;
    }
    this.bulkRedirectsSignature = signature;

    try {
      const result = await loadBulkRedirects(this.cwd, configPath);
      this.bulkRedirects = result.table;
      for (const warning of result.warnings) {
        output.warn(warning);
      }
      const count = result.table.size;
      if (count > 0) {
        output.log(
          `Loaded ${count} bulk ${plural('redirect', count)} from ${configPath}`
        );
      }
    } catch (err: unknown) {
      this.bulkRedirects = null;
      output.warn(
        `Failed to load bulk redirects from "${configPath}": ${errorToString(err)}`
      );
    }
  }

  async readJsonFile<T>(
    filePath: string,
    strict = false
  ): Promise<WithFileNameSymbol<T> | void> {
    let rel, abs;
    if (isAbsolute(filePath)) {
      rel = path.relative(this.cwd, filePath);
      abs = filePath;
    } else {
      rel = filePath;
      abs = join(this.cwd, filePath);
    }
    output.debug(`Reading \`${rel}\` file`);

    try {
      const raw = await fs.readFile(abs, 'utf8');
      const parsed: WithFileNameSymbol<T> = JSONparse(raw);
      parsed[fileNameSymbol] = rel;
      return parsed;
    } catch (err: unknown) {
      if (strict && !(isErrnoException(err) && err.code === 'ENOENT')) {
        throw err;
      }
      if (isError(err)) {
        if (isErrnoException(err) && err.code === 'ENOENT') {
          output.debug(`No \`${rel}\` file present`);
        } else if (err.name === 'SyntaxError') {
          output.warn(
            `There is a syntax error in the \`${rel}\` file: ${err.message}`
          );
        }
      } else {
        throw err;
      }
    }
  }

  async tryValidateOrExit(
    config: VercelConfig,
    validate: (c: VercelConfig) => string | null
  ): Promise<void> {
    const message = validate(config);

    if (message) {
      output.error(message);
      await this.exit(1);
    }
  }

  async validateVercelConfig(config: VercelConfig): Promise<void> {
    if (config.version === 1) {
      if (this.functionConfig) throw dev.DEV_UNSUPPORTED_CONFIG_VERSION();
      this.reportError(dev.DEV_UNSUPPORTED_CONFIG_VERSION());
      await this.exit(1);
      return;
    }

    const error = validateConfig(config);

    if (error) {
      if (this.functionConfig) throw error;
      this.reportError(error);
      await this.exit(1);
    }
  }

  validateEnvConfig(type: string, env: Env = {}, localEnv: Env = {}): Env {
    // Validate if there are any missing env vars defined in `vercel.json`,
    // but not in the `.env` / `.build.env` file
    const missing: string[] = Object.entries(env)
      .filter(
        ([name, value]) =>
          typeof value === 'string' &&
          value.startsWith('@') &&
          !hasProp(localEnv, name)
      )
      .map(([name]) => name);

    if (missing.length > 0) {
      throw new MissingDotenvVarsError(type, missing);
    }

    const merged: Env = { ...env, ...localEnv };

    // Validate that the env var name satisfies what Vercel's platform accepts.
    let hasInvalidName = false;
    for (const key of Object.keys(merged)) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) {
        output.warn(
          `Ignoring ${type
            .split('.')
            .slice(1)
            .reverse()
            .join(' ')} var ${JSON.stringify(key)} because name is invalid`
        );
        hasInvalidName = true;
        delete merged[key];
      }
    }
    if (hasInvalidName) {
      output.log(
        'The name contains invalid characters. Only letters, digits, and underscores are allowed. Furthermore, the name should not start with a digit'
      );
    }

    return merged;
  }

  injectSystemValuesInDotenv(env: Env): Env {
    for (const name of Object.keys(env)) {
      if (name === 'VERCEL_URL') {
        env['VERCEL_URL'] = this.address.host;
      } else if (name === 'VERCEL_REGION') {
        env['VERCEL_REGION'] = 'dev1';
      }
    }

    return env;
  }

  /**
   * Create an array of from builder inputs
   * and filter them
   */
  resolveBuildFiles(files: BuilderInputs) {
    return Object.keys(files).filter(this.filter);
  }

  /**
   * `this.filter` expects gitignore-style relative paths but chokidar reports
   * absolute ones, so without relativizing, anchored patterns never match —
   * including the default `target/` rule for Cargo crates.
   */
  private isWatcherIgnored(fsPath: string): boolean {
    const relativePath = relative(this.cwd, fsPath);
    // chokidar tests the watch root itself, which must never be ignored
    if (relativePath === '') {
      return false;
    }
    return !this.filter(relativePath);
  }

  start(...listenSpec: ListenSpec): Promise<void> {
    if (!this.startPromise) {
      this.startPromise = this._start(...listenSpec).catch(async err => {
        await this.stop();
        throw err;
      });
    }
    return this.startPromise;
  }

  /**
   * Launches the `vercel dev` server.
   */
  async _start(...listenSpec: ListenSpec): Promise<void> {
    if (this.stopping) return;
    if (!fs.existsSync(this.cwd)) {
      throw dev.DEV_CWD_NOT_FOUND({ cwd: this.cwd });
    }

    if (!fs.lstatSync(this.cwd).isDirectory()) {
      throw dev.DEV_CWD_NOT_DIRECTORY({ cwd: this.cwd });
    }

    // `isIgnored` also skips the `target/` of a Cargo crate in a subdirectory,
    // such as a Rust service, which `ig` alone doesn't match.
    const { isIgnored } = await getVercelIgnore(this.cwd);
    this.filter = path => !isIgnored(path);

    // Without the router nothing listens in front of the Development Command,
    // so its port is where the app is reached.
    let address: string | null = this.routing
      ? null
      : `http://localhost:${this.devCommandPort}`;
    while (typeof address !== 'string') {
      if (this.stopping) return;
      try {
        address = (
          await (this.listenerStartup = listen(this.server, ...listenSpec))
        ).toString();
      } catch (err: unknown) {
        if (isErrnoException(err)) {
          output.debug(`Got listen error: ${err.code}`);
          if (err.code === 'EADDRINUSE') {
            if (typeof listenSpec[0] === 'number') {
              // Increase port and try again
              output.note(
                `Requested port ${chalk.yellow(
                  String(listenSpec[0])
                )} is already in use`
              );
              listenSpec[0]++;
            } else {
              this.reportError(
                dev.DEV_LISTEN_ADDRESS_IN_USE({
                  address: String(listenSpec[0]),
                })
              );
              process.exit(1);
            }
          } else {
            throw err;
          }
        } else {
          throw err;
        }
      }
    }

    if (this.stopping) return;
    this._address = new URL(replaceLocalhost(address));

    // One store for the whole project, created before any service starts so
    // that early reads and writes hit the same cache the rest of the run does.
    this.runtimeCache = new RuntimeCacheStore();

    // These listen before the Development Command starts, so keep them off
    // its pinned port.
    const devCommandPorts = this.devCommandPort ? [this.devCommandPort] : [];

    // Reserve Runtime Cache first so a Queue fallback cannot claim its default.
    // Skip an explicitly pinned Queue port while finding a cache fallback.
    const runtimeCacheListener = await (this.listenerStartup =
      listenOnDevResourcePort(this.runtimeCacheServer, {
        name: 'Runtime Cache',
        flag: '--runtime-cache-port',
        defaultPort: DEV_RUNTIME_CACHE_DEFAULT_PORT,
        port: this.runtimeCachePort,
        reservedPorts: [
          this.queuePort,
          this.schedulesPort ?? DEV_SCHEDULES_DEFAULT_PORT,
          ...devCommandPorts,
        ].filter((port): port is number => port !== undefined && port !== 0),
      }));
    if (this.stopping) return;
    this.runtimeCacheOrigin = runtimeCacheListener.origin;
    if (runtimeCacheListener.defaultPort !== undefined) {
      output.warn(
        `Runtime Cache default port ${runtimeCacheListener.defaultPort} is unavailable; listening on ${runtimeCacheListener.port} instead.\n` +
          `External clients configured for ${runtimeCacheListener.defaultPort} will not reach this dev server. Pin a port with --runtime-cache-port.`
      );
    }

    const queueListener = await (this.listenerStartup = listenOnDevResourcePort(
      this.queueServer,
      {
        name: 'Vercel Queues',
        flag: '--queue-port',
        defaultPort: DEV_QUEUE_DEFAULT_PORT,
        port: this.queuePort,
        reservedPorts: [
          this.schedulesPort ?? DEV_SCHEDULES_DEFAULT_PORT,
          ...devCommandPorts,
        ],
      }
    ));
    if (this.stopping) return;
    this.queueOrigin = queueListener.origin;
    if (queueListener.defaultPort !== undefined) {
      output.warn(
        `Vercel Queues default port ${queueListener.defaultPort} is unavailable; listening on ${queueListener.port} instead.\n` +
          `External clients configured for ${queueListener.defaultPort} will not reach this dev server. Pin a port with --queue-port.`
      );
    }
    this.queueBroker = new QueueBroker([], name => {
      return (
        this.orchestrator?.getServiceOrigin(name) ??
        this.sidecarOrchestrator?.getServiceOrigin(name) ??
        null
      );
    });

    const schedulesListener = await (this.listenerStartup =
      listenOnDevResourcePort(this.schedulesServer, {
        name: 'Vercel Schedules',
        flag: '--schedules-port',
        defaultPort: DEV_SCHEDULES_DEFAULT_PORT,
        port: this.schedulesPort,
        reservedPorts: devCommandPorts,
      }));
    if (this.stopping) return;
    this.schedulesOrigin = schedulesListener.origin;
    this.schedulesSessionPublication = createLocalSchedulesSession(
      this.cwd,
      `http://127.0.0.1:${schedulesListener.port}`,
      this.projectId ?? 'prj_local'
    ).then(async published => {
      if (this.stopping) {
        await published.dispose();
      } else {
        this.schedulesSession = published;
      }
    });
    await this.schedulesSessionPublication;
    if (this.stopping) return;
    if (schedulesListener.defaultPort !== undefined) {
      output.print(
        chalk.yellow(
          `! Vercel Schedules default port ${schedulesListener.defaultPort} is unavailable; listening on ${schedulesListener.port} instead.\n` +
            '  Pin a port with --schedules-port for clients outside the dev server.\n'
        )
      );
    }

    const vercelConfig = await this.getVercelConfig();
    if (this.stopping) return;

    let devCommandPromise: Promise<void> | undefined;
    const startDevCommand = () => {
      this.initialDevCommandStarted = true;
      devCommandPromise = this.runDevCommand();
      // Failures surface at the `await devCommandPromise` below; this only
      // prevents an unhandled rejection in the interim.
      void devCommandPromise.catch(() => {});
    };

    if (this.shouldUseServicesOrchestrator()) {
      const orchestratorServices = [
        ...(this.services || []),
        ...(this.sidecars || []).map(toOrchestratorService),
      ];
      this.orchestrator = new ServicesOrchestrator({
        services: orchestratorServices,
        cwd: this.cwd,
        repoRoot: this.repoRoot,
        env: this.envConfigs.allEnv,
        proxyOrigin: this.address.origin,
        resourceEndpoints: this.resourceEndpoints,
        useImplicitEnvInjection: this.useImplicitServicesEnvInjection,
        onQueueSubscriptions: (serviceName, subscriptions) =>
          this.queueBroker?.updateServiceSubscriptions(
            serviceName,
            subscriptions
          ),
      });
      const queueServices = orchestratorServices
        .filter(isExperimentalService)
        .filter(isQueueBackedService);
      this.queueBroker.registerServices(queueServices);
      devCommandPromise = this.orchestrator.startAll();
      this.devProcessOrigin = undefined;

      let addressFormatted = this.address.toString();
      if (this.address.pathname === '/' && this.address.protocol === 'http:') {
        // log address without trailing slash to maintain backwards compatibility
        addressFormatted = addressFormatted.replace(/\/$/, '');
      }

      output.print(`${chalk.cyan('>')} Available at:\n`);
      // `experimentalServices` mount at a public `routePrefix` and can be accessed only from it,
      // when `experimentalServicesV2` services are internal and can be reached only
      // through the defined routes
      const v1WebServices = (this.services || [])
        .filter(isExperimentalService)
        .filter(service => service.type === 'web');
      if (v1WebServices.length > 0) {
        for (const service of v1WebServices) {
          const servicePath = service.routePrefix || '/';
          const serviceUrl = `${addressFormatted}${servicePath === '/' ? '' : servicePath}`;
          output.print(`  ${chalk.bold(service.name)}: ${link(serviceUrl)}\n`);
        }
      } else {
        output.print(`  ${link(addressFormatted)}\n`);
      }
    } else if (!this.hasSubscribers()) {
      // Boot the dev command in parallel with file scanning, build-match
      // setup, and watcher init instead of serializing behind its port bind.
      startDevCommand();
    }

    const files = await getFiles(this.cwd, {});
    this.files = {};
    for (const fsPath of files) {
      const path = relative(this.cwd, fsPath);
      const { mode } = await fs.stat(fsPath);
      this.files[path] = new FileFsRef({ mode, fsPath });
      const extensionless = this.getExtensionlessFile(path);
      if (extensionless) {
        this.files[extensionless] = new FileFsRef({ mode, fsPath });
      }
    }

    await this.updateBuildMatches(vercelConfig, true);

    await this.setupBuilderDevSidecars();

    // Subscriber projects defer the dev command until the queue broker and
    // sidecars can accept work enqueued during app boot.
    if (!this.shouldUseServicesOrchestrator() && !devCommandPromise) {
      startDevCommand();
    }

    // Builders that do not define a `shouldServe()` function need to be
    // executed at boot-up time in order to get the initial assets and/or routes
    // that can be served by the builder.
    const blockingBuilds = Array.from(this.buildMatches.values()).filter(
      needsBlockingBuild
    );
    if (blockingBuilds.length > 0) {
      output.log(`Creating initial ${plural('build', blockingBuilds.length)}`);

      for (const match of blockingBuilds) {
        await executeBuild(vercelConfig, this, this.files, match, null, true);
      }

      output.success('Build completed');
    }

    // Ensure that the dev cache directory exists so that runtimes
    // don't need to create it themselves.
    await fs.mkdirp(this.devCacheDir);

    // Start the filesystem watcher
    this.watcher = watch(this.cwd, {
      ignored: (fsPath: string) => this.isWatcherIgnored(fsPath),
      ignoreInitial: true,
      usePolling: false,
      persistent: true,
    });
    this.watcher.on('add', (path: string) => {
      this.enqueueFsEvent('add', path);
    });
    this.watcher.on('change', (path: string) => {
      this.enqueueFsEvent('change', path);
    });
    this.watcher.on('unlink', (path: string) => {
      this.enqueueFsEvent('unlink', path);
    });
    this.watcher.on('error', (err: Error) => {
      output.error(`Watcher error: ${err}`);
    });

    // Wait for "ready" event of the watcher
    await once(this.watcher, 'ready');

    // Configure the server to forward WebSocket "upgrade" events to the proxy.
    this.server.on('upgrade', async (req, socket, head) => {
      socket.once('error', () => socket.destroy());
      await this.startPromise;

      if (socket.destroyed) return;

      if (this.orchestrator || this.sidecarOrchestrator) {
        // Services V1 and sidecars use routePrefixes for WebSocket routing.
        const pathname = url.parse(req.url || '/').pathname || '/';
        const service =
          this.orchestrator?.getServiceForRoute(pathname) ||
          this.sidecarOrchestrator?.getServiceForRoute(pathname);
        if (service) {
          const target = `http://${service.host}:${service.port}`;
          output.debug(
            `Detected "upgrade" event, proxying to service "${service.name}" at ${target}`
          );
          this.proxy.ws(req, socket, head, { target });
          return;
        }

        if (this.orchestrator) {
          // Services V2 sets routePrefixes: [] and relies on the vercel.json route table.
          const vercelConfig = await this.getVercelConfig();
          if (vercelConfig.experimentalServicesV2 || vercelConfig.services) {
            const routeResult = await devRouter(
              req.url || '/',
              req.method,
              vercelConfig.routes,
              this,
              vercelConfig
            );
            if (isServiceDestination(routeResult.matched_route)) {
              const { service: serviceName } =
                routeResult.matched_route.destination;
              const origin = this.orchestrator.getServiceOrigin(serviceName);
              if (origin) {
                output.debug(
                  `Detected "upgrade" event, proxying to service "${serviceName}" at ${origin}`
                );
                this.proxy.ws(req, socket, head, { target: origin });
                return;
              }
            }
          }

          output.debug(
            `Detected "upgrade" event, but no matching service found for ${pathname}`
          );
          socket.destroy();
          return;
        }
      }

      if (this.devProcessOrigin) {
        const target = this.devProcessOrigin;
        output.debug(`Detected "upgrade" event, proxying to ${target}`);
        this.proxy.ws(req, socket, head, { target });
        return;
      }

      // Try to find a builder dev server (e.g. Python persistent server)
      // that can handle the WebSocket upgrade. For now this picks the
      // first builder that returns a running dev server — sufficient for
      // single-entrypoint projects where one process handles all routes.
      const pathname = url.parse(req.url || '/').pathname || '/';
      for (const match of this.buildMatches.values()) {
        const { builder } = match.builderWithPkg;
        if (typeof builder.startDevServer === 'function') {
          try {
            const result = await builder.startDevServer({
              files: this.files,
              entrypoint: match.entrypoint,
              workPath: this.cwd,
              config: match.config || {},
              repoRootPath: this.repoRoot,
              meta: {
                isDev: true,
                ...this.getDevResourceMeta(),
                requestPath: pathname,
                devCacheDir: this.devCacheDir,
                ...this.getSidecarDevMeta(match),
                env: this.getBuilderDevEnv(match, this.envConfigs.runEnv),
                buildEnv: { ...this.envConfigs.buildEnv },
              },
            });
            if (result) {
              const { port, pid, shutdown } = result;
              this.shutdownCallbacks.set(pid, shutdown);
              const target = `http://127.0.0.1:${port}`;
              output.debug(
                `Detected "upgrade" event, proxying to builder dev server at ${target}`
              );
              this.proxy.ws(req, socket, head, { target });
              return;
            }
          } catch (err) {
            output.debug(`Failed to start dev server for upgrade: ${err}`);
          }
        }
      }

      output.debug(
        `Detected "upgrade" event, but no backend available for ${pathname}`
      );
      socket.destroy();
    });

    await devCommandPromise;
    if (this.stopping) return;
    this.functionDispatchReady = true;
    this.scheduleBroker.start();
    this.startRuntimeManifestPolling();

    output.log('Local resources:');
    printAlignedLabel('Vercel Queues', link(this.queueOrigin!));
    printAlignedLabel('Vercel Schedules', link(this.schedulesOrigin!));
    printAlignedLabel(
      'Runtime Cache',
      link(this.resourceEndpoints.runtimeCache.direct)
    );

    // For multi-service mode, URLs were already printed.
    if (!this.orchestrator?.hasServices()) {
      let addressFormatted = this.address.toString();
      if (this.address.pathname === '/' && this.address.protocol === 'http:') {
        // log address without trailing slash to maintain backwards compatibility
        addressFormatted = addressFormatted.replace(/\/$/, '');
      }
      output.ready(`Available at ${link(addressFormatted)}`);
    }
  }

  /**
   * Shuts down the `vercel dev` server, and cleans up any temporary resources.
   */
  stop(_exitCode?: number): Promise<void> {
    if (!this.stopPromise) {
      this.stopPromise = this._stop();
    }
    return this.stopPromise;
  }

  private async _stop(): Promise<void> {
    this.stopping = true;
    this.devProcessOrigin = undefined;
    clearInterval(this.runtimeManifestTimer);
    this.runtimeManifestAbort?.abort();
    // Drain only the active bind: startPromise handles failures by awaiting stop().
    await this.listenerStartup?.catch(() => {});
    // Drain publication before cleanup so shutdown cannot leave a late file.
    await this.schedulesSessionPublication?.catch(() => {});
    await this.scheduleBroker.close();

    const { devProcess } = this;
    const { debug } = output;
    const ops: Promise<any>[] = [];
    if (this.schedulesSession) {
      ops.push(this.schedulesSession.dispose());
      this.schedulesSession = undefined;
    }

    for (const match of this.buildMatches.values()) {
      ops.push(shutdownBuilder(match));
    }

    if (devProcess?.pid) {
      ops.push(treeKill(devProcess.pid));
    }
    // A restart may still be allocating a port or waiting for the killed child.
    // Drain command starts, not config resolution, which can itself call stop().
    ops.push(
      ...Array.from(this.devCommandStarts, start => start.catch(() => {}))
    );

    if (this.orchestrator) {
      ops.push(this.orchestrator.stopAll());
    }
    if (this.sidecarOrchestrator) {
      ops.push(this.sidecarOrchestrator.stopAll());
    }

    if (this.queueBroker) {
      this.queueBroker.stop();
    }

    if (this.runtimeCache) {
      this.runtimeCache.stop();
      this.runtimeCache = undefined;
    }

    ops.push(close(this.queueServer));
    ops.push(close(this.runtimeCacheServer));
    ops.push(close(this.schedulesServer));
    ops.push(close(this.server));
    if (!this.functionDispatchReady) {
      // Startup-waiting requests cannot drain while start() awaits this cleanup.
      this.server.closeAllConnections();
    }

    if (this.watcher) {
      debug(`Closing file watcher`);
      const closePromise = this.watcher.close();
      if (closePromise) {
        ops.push(closePromise);
      }
    }

    for (const pid of this.shutdownCallbacks.keys()) {
      ops.push(this.killBuilderDevServer(pid));
    }

    await Promise.all(ops);
    this.devProcess = undefined;
    this.devCommandEnv = undefined;
    this.currentDevCommand = undefined;
  }

  async killBuilderDevServer(pid: number) {
    const { debug } = output;
    debug(`Killing builder dev server with PID ${pid}`);
    const shutdownCb = this.shutdownCallbacks.get(pid);
    this.shutdownCallbacks.delete(pid);

    if (shutdownCb) {
      debug(`Running shutdown callback for PID ${pid}`);
      await shutdownCb();
      return;
    }

    try {
      await treeKill(pid);
      debug(`Killed builder dev server with PID ${pid}`);
    } catch (err) {
      debug(`Failed to kill builder dev server with PID ${pid}: ${err}`);
    }
  }

  async send404(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    requestId: string
  ): Promise<void> {
    return this.sendError(req, res, requestId, 'NOT_FOUND', 404);
  }

  async sendError(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    requestId: string,
    errorCode?: string,
    statusCode: number = 500,
    headers: HttpHeadersConfig = {}
  ): Promise<void> {
    res.statusCode = statusCode;
    this.setResponseHeaders(res, requestId, headers);

    const http_status_description = generateHttpStatusDescription(statusCode);
    const error_code = errorCode || http_status_description;
    const errorMessage = generateErrorMessage(statusCode, error_code);

    let body: string;
    const { accept = 'text/plain' } = req.headers;
    if (accept.includes('json')) {
      res.setHeader('content-type', 'application/json');
      const json = JSON.stringify({
        error: {
          code: statusCode,
          message: errorMessage.title,
        },
      });
      body = `${json}\n`;
    } else if (accept.includes('html')) {
      res.setHeader('content-type', 'text/html; charset=utf-8');

      let view: string;
      if (statusCode === 404) {
        view = errorTemplate404({
          ...errorMessage,
          http_status_code: statusCode,
          http_status_description,
          error_code,
          request_id: requestId,
        });
      } else if (statusCode === 502) {
        view = errorTemplate502({
          ...errorMessage,
          http_status_code: statusCode,
          http_status_description,
          error_code,
          request_id: requestId,
        });
      } else {
        view = errorTemplate({
          http_status_code: statusCode,
          http_status_description,
          error_code,
          request_id: requestId,
        });
      }
      body = errorTemplateBase({
        http_status_code: statusCode,
        http_status_description,
        view,
      });
    } else {
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      body = `${errorMessage.title}\n\n${error_code}\n`;
    }
    res.end(body);
  }

  async sendRedirect(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    requestId: string,
    location: string,
    statusCode: number = 302,
    responseTransforms?: Transform[]
  ): Promise<void> {
    output.debug(`Redirect ${statusCode}: ${location}`);

    res.statusCode = statusCode;
    // Apply any previously stored response-transform context to the redirect's
    // headers.
    const redirectHeaders: http.OutgoingHttpHeaders = { location };
    if (responseTransforms) {
      applyResponseTransforms(redirectHeaders, responseTransforms);
    }
    this.setResponseHeaders(res, requestId, redirectHeaders);

    let body: string;
    const { accept = 'text/plain' } = req.headers;
    if (accept.includes('json')) {
      res.setHeader('content-type', 'application/json');
      const json = JSON.stringify({
        redirect: location,
        status: String(statusCode),
      });
      body = `${json}\n`;
    } else if (accept.includes('html')) {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      body = redirectTemplate({ location, statusCode });
    } else {
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      body = `Redirecting...\n`;
    }
    res.end(body);
  }

  getRequestIp(req: http.IncomingMessage): string {
    // TODO: respect the `x-forwarded-for` headers
    return req.connection.remoteAddress || '127.0.0.1';
  }

  /**
   * Sets the response `headers` including the platform headers to `res`.
   */
  setResponseHeaders(
    res: http.ServerResponse,
    requestId: string,
    headers: http.OutgoingHttpHeaders = {}
  ): void {
    const allHeaders = {
      'cache-control': 'public, max-age=0, must-revalidate',
      ...headers,
      server: 'Vercel',
      'x-vercel-id': requestId,
      'x-vercel-cache': 'MISS',
    };
    for (const [name, value] of Object.entries(allHeaders)) {
      res.setHeader(name, value);
    }
  }

  private prepareTransforms(
    req: http.IncomingMessage,
    requestTransforms: Transform[] | undefined,
    responseTransforms?: Transform[] | undefined
  ): void {
    // Request-side transforms are applied immediately to the outgoing request
    if (requestTransforms && requestTransforms.length > 0) {
      applyRequestTransforms(req, requestTransforms);
    }
    // Response-side transforms are deferred: store the latest context so
    // it can be applied once the response comes back
    if (responseTransforms && hasResponseTransforms(responseTransforms)) {
      this.responseTransformsByReq.set(req, responseTransforms);
    }
  }

  clearResponseTransforms(req: http.IncomingMessage): void {
    this.responseTransformsByReq.delete(req);
  }

  /**
   * Returns the request `headers` that will be sent to the Lambda.
   */
  getProxyHeaders(
    req: http.IncomingMessage,
    requestId: string,
    xfwd: boolean
  ): http.IncomingHttpHeaders {
    const ip = this.getRequestIp(req);
    const { host } = req.headers;
    const headers: http.IncomingHttpHeaders = {
      connection: 'close',
      'x-real-ip': ip,
      'x-vercel-deployment-url': host,
      'x-vercel-forwarded-for': ip,
      'x-vercel-id': requestId,
    };
    if (xfwd) {
      headers['x-forwarded-host'] = host;
      headers['x-forwarded-proto'] = 'http';
      headers['x-forwarded-for'] = ip;
    }
    return headers;
  }

  private getServiceRouteTable(serviceName: string): Route[] {
    if (!this.serviceRoutesTable) {
      this.serviceRoutesTable = new Map();
      for (const service of this.services || []) {
        if (!isExperimentalServiceV2(service)) continue;

        const { routes, error } = getTransformedRoutes({
          routes: service.routes,
          rewrites: service.rewrites,
          redirects: service.redirects,
          headers: service.headers,
          cleanUrls: service.cleanUrls,
          trailingSlash: service.trailingSlash,
        });
        if (error) {
          output.warn(
            `Invalid routes for service "${service.name}": ${error.message}`
          );
          this.serviceRoutesTable.set(service.name, []);
        } else {
          this.serviceRoutesTable.set(service.name, routes || []);
        }
      }
    }
    return this.serviceRoutesTable.get(serviceName) || [];
  }

  private async delegateToService(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    requestId: string,
    matchedRoute: RouteWithSrc & { destination: ServiceDestination },
    vercelConfig: VercelConfig,
    requestTransforms?: Transform[],
    responseTransforms?: Transform[]
  ): Promise<void> {
    const { debug } = output;
    const { service: serviceName, path: destPath } = matchedRoute.destination;

    const origin = this.orchestrator?.getServiceOrigin(serviceName);
    if (!origin) {
      output.error(
        `Cannot route to service ${cmd(serviceName)}: it is not running.`
      );
      await this.sendError(
        req,
        res,
        requestId,
        'FUNCTION_INVOCATION_FAILED',
        502
      );
      return;
    }

    // Resolve lookup path for the service's route table
    const parsed = url.parse(req.url || '/');
    const originalPathname = parsed.pathname || '/';

    let lookupPath = originalPathname;
    if (typeof destPath === 'string' && matchedRoute.src) {
      const keys: string[] = [];
      const matcher = PCRE(
        `%${matchedRoute.src}%${this.isCaseSensitive() ? '' : 'i'}`,
        keys
      );
      const match =
        matcher.exec(originalPathname) ||
        matcher.exec(originalPathname.substring(1));
      lookupPath = match
        ? resolveRouteParameters(destPath, match, keys)
        : destPath;
    }

    const serviceRoutes = this.getServiceRouteTable(serviceName);
    const proxyHeaders = this.getProxyHeaders(req, requestId, false);

    const requestTransformsToApply: Transform[] = [
      ...(requestTransforms ?? []),
    ];
    let responseTransformsToApply = responseTransforms;

    const lookupUrl = `${lookupPath}${parsed.search || ''}`;
    let rewrittenUrl: string | undefined;
    let externalDestUrl: string | undefined;

    if (serviceRoutes.length > 0) {
      const serviceResult = await devRouter(
        lookupUrl,
        req.method,
        serviceRoutes,
        this,
        vercelConfig
      );

      if (serviceResult.requestTransforms) {
        requestTransformsToApply.push(...serviceResult.requestTransforms);
      }
      // The service table's latest context replaces the carried one
      if (serviceResult.responseTransforms) {
        responseTransformsToApply = serviceResult.responseTransforms;
      }

      const location = serviceResult.headers?.location;
      if (
        location &&
        typeof serviceResult.status === 'number' &&
        serviceResult.status >= 300 &&
        serviceResult.status < 400
      ) {
        await this.sendRedirect(
          req,
          res,
          requestId,
          location,
          serviceResult.status,
          responseTransformsToApply
        );
        return;
      }

      if (serviceResult.headers) {
        for (const [name, value] of Object.entries(serviceResult.headers)) {
          if (name === 'location') continue;
          res.setHeader(name, value);
        }
      }

      if (serviceResult.dest) {
        // Mix the service route table's dest query params into the dest path
        const destParsed = url.parse(serviceResult.dest);
        const destQuery = parseQueryString(destParsed.search);
        Object.assign(destQuery, serviceResult.query);
        destParsed.search = formatQueryString(destQuery);
        const resolvedDest = url.format(destParsed);
        if (serviceResult.isDestUrl) {
          externalDestUrl = resolvedDest;
        } else if (resolvedDest !== lookupUrl) {
          rewrittenUrl = resolvedDest;
        }
      }
    }

    // Apply the rewritten path so service-level rewrites reach the service.
    // This happens before request transforms so that `request.path` transforms
    // operate on the rewritten path.
    if (rewrittenUrl !== undefined) {
      req.url = rewrittenUrl;
    }

    for (const [name, value] of Object.entries(proxyHeaders)) {
      req.headers[name] = value;
    }

    // Apply request-time transforms and store the response-transform context
    this.prepareTransforms(
      req,
      requestTransformsToApply,
      responseTransformsToApply
    );

    this.setResponseHeaders(res, requestId);

    if (externalDestUrl) {
      debug(
        `Service "${serviceName}" rewrite to external URL: ${externalDestUrl}`
      );
      return proxyPass(req, res, externalDestUrl, this, requestId);
    }

    debug(`Delegating to service "${serviceName}": ${origin}${req.url}`);
    return proxyPass(req, res, origin, this, requestId, false);
  }

  async triggerBuild(
    match: BuildMatch,
    requestPath: string | null,
    req: http.IncomingMessage | null,
    vercelConfig: VercelConfig,
    previousBuildResult?: BuildResult,
    filesChanged?: string[],
    filesRemoved?: string[]
  ) {
    // If the requested asset wasn't found in the match's
    // outputs then trigger a build
    const functionBuild = this.canonicalizeFunctionBuild(match);
    const cacheKey = functionBuild ? null : requestPath;
    const builds =
      this.inProgressBuilds.get(match) ??
      new Map<string | null, Promise<void>>();
    if (functionBuild && [...builds.keys()].some(key => key !== null)) {
      // A public build can already be running when discovery registers this
      // function. Join it before starting a null-slot build on the same worker.
      const pending = [...new Set(builds.values())];
      const promise =
        pending.length === 1 ? pending[0] : Promise.all(pending).then(() => {});
      builds.clear();
      builds.set(null, promise);
    }
    const buildKey =
      requestPath === null
        ? match.entrypoint
        : `${match.entrypoint}-${requestPath}`;
    let buildPromise = builds.get(cacheKey);
    if (buildPromise) {
      // A build for `buildKey` is already in progress, so don't trigger
      // another rebuild for this request - just wait on the existing one.
      let msg = `De-duping build "${buildKey}"`;
      if (req) {
        msg += ` for "${req.method} ${req.url}"`;
      }
      output.debug(msg);
    } else {
      if (previousBuildResult) {
        // Tear down any `output` assets from a previous build, so that they
        // are not available to be served while the rebuild is in progress.
        for (const [name] of Object.entries(previousBuildResult.output)) {
          output.debug(`Removing asset "${name}"`);
          delete match.buildOutput[name];
          // TODO: shut down Lambda instance
        }
      }
      let msg = `Building asset "${buildKey}"`;
      if (req) {
        msg += ` for "${req.method} ${req.url}"`;
      }
      output.debug(msg);
      buildPromise = executeBuild(
        vercelConfig,
        this,
        this.files,
        match,
        requestPath,
        false,
        filesChanged,
        filesRemoved
      );
      builds.set(cacheKey, buildPromise);
      this.inProgressBuilds.set(match, builds);
    }
    try {
      await buildPromise;
      // Preserve the original requestPath passed to the builder, but publish
      // its completed result under the shared, unconditionally watched slot.
      this.canonicalizeFunctionBuild(match);
    } finally {
      output.debug(`Built asset ${buildKey}`);
      if (builds.get(cacheKey) === buildPromise) builds.delete(cacheKey);
      if (builds.size === 0 && this.inProgressBuilds.get(match) === builds) {
        this.inProgressBuilds.delete(match);
      }
    }
  }

  getExtensionlessFile = (path: string) => {
    const ext = extname(path);
    if (
      this.apiDir &&
      path.startsWith(this.apiDir + '/') &&
      this.apiExtensions.has(ext)
    ) {
      // lambda function files are trimmed of their file extension
      return path.slice(0, -ext.length);
    }
    return null;
  };

  /**
   * DevServer HTTP handler
   */
  devServerHandler: HttpHandler = async (
    req: http.IncomingMessage,
    res: http.ServerResponse
  ) => {
    // Containers can register schedules during app boot. Never wait for the
    // app's readiness promise on this dedicated local-resource alias.
    if (await this.handleSchedulesProxyRequest(req, res)) return;
    try {
      await this.startPromise;
    } catch {
      // The startup caller reports the failure; do not reject an HTTP callback.
      res.destroy();
      return;
    }

    const requestId = generateRequestId(this.podId);

    if (this.stopping) {
      res.setHeader('Connection', 'close');
      await this.send404(req, res, requestId);
      return;
    }

    const method = req.method || 'GET';
    output.debug(`${chalk.bold(method)} ${req.url}`);

    try {
      const vercelConfig = await this.getVercelConfig();
      await this.serveProjectAsNowV2(req, res, requestId, vercelConfig);
    } catch (err: unknown) {
      // biome-ignore lint/suspicious/noConsole: intentional console usage
      console.error(err);

      if (isError(err) && typeof err.stack === 'string') {
        output.debug(err.stack);
      }

      if (!res.finished) {
        res.statusCode = 500;
        res.end(errorToString(err));
      }
    }
  };

  private handleSchedulesRoute = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    pathname: string
  ): Promise<void> => {
    const session = this.schedulesSession?.session;
    if (
      this.stopping ||
      (!session && req.method === 'GET' && pathname === '/v1/info')
    ) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          error: {
            code: 'local_session_unavailable',
            message:
              'Local Schedules is not ready or is stopping. Wait for vercel dev to start and try again.',
          },
        })
      );
      return;
    }
    if (
      req.headers[LOCAL_SCHEDULES_SESSION_HEADER] !== undefined &&
      req.headers[LOCAL_SCHEDULES_SESSION_HEADER] !== session?.id
    ) {
      res.writeHead(409, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          error: {
            code: 'local_session_mismatch',
            message:
              'The local Schedules session has changed. Run the command again to discover the current session.',
          },
        })
      );
      return;
    }
    if (req.method === 'GET' && pathname === '/v1/info') {
      res.writeHead(200, {
        'content-type': 'application/json',
      });
      res.end(JSON.stringify(session));
      return;
    }
    await handleSchedulesRequest(
      this.scheduleBroker,
      this.projectId ?? 'prj_local',
      req,
      res,
      pathname
    );
  };

  private async handleSchedulesProxyRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<boolean> {
    const pathname = (req.url || '/').split('?')[0];
    if (!pathname.startsWith(`${DEV_SCHEDULES_PROXY_PREFIX}/`)) return false;
    if (this.schedulesSession) {
      res.setHeader(
        LOCAL_SCHEDULES_SESSION_HEADER,
        this.schedulesSession.session.id
      );
    }
    const prefix = `${DEV_SCHEDULES_PROXY_PREFIX}/${this.resourceProxyToken}`;
    if (!this.schedulesOrigin || !pathname.startsWith(`${prefix}/`)) {
      res.writeHead(404);
      res.end('Not Found');
    } else if (!this.isAuthorizedResourceRequest(req, DEV_RESOURCE_TOKEN)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Bearer' });
      res.end('Unauthorized');
    } else if (
      !isValidDevResourceHost(this.address.origin, req.headers.host) &&
      req.headers.host?.toLowerCase() !== this.address.host &&
      req.headers.host?.toLowerCase() !==
        `host.docker.internal${this.address.port ? `:${this.address.port}` : ''}`
    ) {
      res.writeHead(403);
      res.end('Forbidden');
    } else {
      await this.handleSchedulesRoute(req, res, pathname.slice(prefix.length));
    }
    return true;
  }

  /**
   * This is the equivalent to now-proxy exit_with_status() function.
   */
  exitWithStatus = async (
    match: BuildMatch | null,
    routeResult: RouteResult,
    phase: HandleValue | null,
    req: http.IncomingMessage,
    res: http.ServerResponse,
    requestId: string,
    responseTransforms?: Transform[]
  ): Promise<boolean> => {
    const { status, headers, dest } = routeResult;
    const location = headers['location'] || dest;

    if (status && location && 300 <= status && status <= 399) {
      output.debug(`Route found with redirect status code ${status}`);
      await this.sendRedirect(
        req,
        res,
        requestId,
        location,
        status,
        responseTransforms
      );
      return true;
    }

    if (!match && status && phase !== 'miss') {
      if (routeResult.userDest) {
        // If it's a user defined route then we continue routing
        return false;
      }

      output.debug(`Route found with with status code ${status}`);
      const errorHeaders: HttpHeadersConfig = { ...headers };
      if (responseTransforms) {
        applyResponseTransforms(errorHeaders, responseTransforms);
      }
      await this.sendError(req, res, requestId, '', status, errorHeaders);
      return true;
    }

    return false;
  };

  /**
   * Handle the native Queues API path for both the dedicated listener and the
   * compatibility route on the main dev server.
   */
  private handleQueuesRoute = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    pathname: string
  ) => {
    if (!this.queueBroker) {
      res.writeHead(503);
      res.end('Queues broker not initialized');
      return;
    }

    // `/api/v3/topic` is the base path for all Queues V3 routes.
    if (!pathname.startsWith(DEV_QUEUE_API_PREFIX)) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const topicPath = pathname.slice(DEV_QUEUE_API_PREFIX.length);

    // POST {topic} - send a message
    const sendMatch = topicPath.match(/^([A-Za-z0-9_-]+)$/);
    if (req.method === 'POST' && sendMatch) {
      const topic = sendMatch[1];
      const contentType =
        (req.headers['content-type'] as string) || 'application/json';
      const payload = await rawBody(req);

      const retentionHeader = req.headers['vqs-retention-seconds'] as
        | string
        | undefined;
      const retentionSeconds =
        retentionHeader && !isNaN(parseInt(retentionHeader, 10))
          ? parseInt(retentionHeader, 10)
          : undefined;

      const delayHeader = req.headers['vqs-delay-seconds'] as
        | string
        | undefined;
      const delaySeconds =
        delayHeader && !isNaN(parseInt(delayHeader, 10))
          ? parseInt(delayHeader, 10)
          : undefined;
      const idempotencyKey = req.headers['vqs-idempotency-key'] as
        | string
        | undefined;

      const { messageId } = this.queueBroker.enqueue(
        topic,
        payload,
        contentType,
        { retentionSeconds, delaySeconds, idempotencyKey }
      );

      res.writeHead(201, {
        'Content-Type': 'application/json',
        'Vqs-Message-Id': messageId,
      });
      res.end(JSON.stringify({ messageId }));
      return;
    }

    // POST {topic}/consumer/{consumer}/id/{messageId} - receive by ID
    const receiveByIdMatch = topicPath.match(
      /^([A-Za-z0-9_-]+)\/consumer\/([A-Za-z0-9_-]+)\/id\/([^/]+)$/
    );
    if (req.method === 'POST' && receiveByIdMatch) {
      const [, queueName, consumer, messageId] = receiveByIdMatch;
      const originalMessageId =
        this.queueBroker.getOriginalMessageIdForDuplicate(queueName, messageId);
      if (originalMessageId) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error:
              'This messageId was a duplicate - use originalMessageId instead',
            originalMessageId,
          })
        );
        return;
      }

      const result = this.queueBroker.receiveById(
        queueName,
        messageId,
        consumer
      );

      if (!result) {
        res.writeHead(404);
        res.end('Message not found');
        return;
      }

      const boundary = `----vcdevboundary${randomBytes(8).toString('hex')}`;
      const partHeaders = [
        `Vqs-Message-Id: ${messageId}`,
        `Vqs-Delivery-Count: ${result.deliveryCount}`,
        `Vqs-Timestamp: ${result.createdAt}`,
        `Vqs-Receipt-Handle: ${result.receiptHandle}`,
        `Content-Type: ${result.contentType}`,
      ].join('\r\n');

      const body = Buffer.concat([
        Uint8Array.from(Buffer.from(`--${boundary}\r\n${partHeaders}\r\n\r\n`)),
        Uint8Array.from(result.payload),
        Uint8Array.from(Buffer.from(`\r\n--${boundary}--\r\n`)),
      ]);

      res.writeHead(200, {
        'Content-Type': `multipart/mixed; boundary=${boundary}`,
        'Content-Length': body.length,
      });
      res.end(body);
      return;
    }

    // POST {topic}/consumer/{consumer} - receive messages (batch)
    const receiveMatch = topicPath.match(
      /^([A-Za-z0-9_-]+)\/consumer\/([A-Za-z0-9_-]+)$/
    );
    if (req.method === 'POST' && receiveMatch) {
      const [, queueName, consumer] = receiveMatch;
      const timeoutHeader = req.headers['vqs-visibility-timeout-seconds'] as
        | string
        | undefined;
      const visibilityTimeoutSeconds =
        timeoutHeader && !isNaN(parseInt(timeoutHeader, 10))
          ? parseInt(timeoutHeader, 10)
          : undefined;
      const limitHeader = req.headers['vqs-max-messages'] as string | undefined;
      const limit =
        limitHeader && !isNaN(parseInt(limitHeader, 10))
          ? parseInt(limitHeader, 10)
          : undefined;

      const messages = this.queueBroker.receiveMessages(queueName, consumer, {
        limit,
        visibilityTimeoutSeconds,
      });

      if (messages.length === 0) {
        res.writeHead(204);
        res.end();
        return;
      }

      const boundary = `----vcdevboundary${randomBytes(8).toString('hex')}`;
      const parts: Uint8Array[] = [];
      for (const msg of messages) {
        const partHeaders = [
          `Vqs-Message-Id: ${msg.messageId}`,
          `Vqs-Delivery-Count: ${msg.deliveryCount}`,
          `Vqs-Timestamp: ${msg.createdAt}`,
          `Vqs-Receipt-Handle: ${msg.receiptHandle}`,
          `Content-Type: ${msg.contentType}`,
        ].join('\r\n');

        parts.push(
          Uint8Array.from(
            Buffer.from(`--${boundary}\r\n${partHeaders}\r\n\r\n`)
          ),
          Uint8Array.from(msg.payload),
          Uint8Array.from(Buffer.from('\r\n'))
        );
      }
      parts.push(Uint8Array.from(Buffer.from(`--${boundary}--\r\n`)));

      const body = Buffer.concat(parts);
      res.writeHead(200, {
        'Content-Type': `multipart/mixed; boundary=${boundary}`,
        'Content-Length': body.length,
      });
      res.end(body);
      return;
    }

    // DELETE/PATCH
    // {topic}/consumer/{consumer}/lease/{receiptHandle} or
    // {topic}/consumer/{consumer}/lease/{receiptHandle}/visibility -
    // acknowledge message or extend its lease
    const leaseMatch = topicPath.match(
      /^([A-Za-z0-9_-]+)\/consumer\/([A-Za-z0-9_-]+)\/lease\/([^/]+)(?:\/visibility)?$/
    );
    if (leaseMatch && (req.method === 'DELETE' || req.method === 'PATCH')) {
      const [, , consumer, receiptHandle] = leaseMatch;
      const messageId = this.queueBroker.findMessageIdByReceiptHandle(
        consumer,
        receiptHandle
      );

      if (!messageId) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Message not found' }));
        return;
      }

      // acknowledge the message
      if (req.method === 'DELETE') {
        this.queueBroker.acknowledge(messageId, consumer, receiptHandle);
        res.writeHead(204);
        res.end();
        return;
      }

      // otherwise it's PATCH, so we need to extend the lease
      const body = await rawBody(req);
      let timeoutSeconds = DEV_QUEUES_DEFAULT_VISIBILITY_TIMEOUT_SECONDS;
      try {
        const parsed = JSON.parse(body.toString());
        if (
          typeof parsed.visibilityTimeoutSeconds === 'number' &&
          parsed.visibilityTimeoutSeconds >= 0
        ) {
          timeoutSeconds = parsed.visibilityTimeoutSeconds;
        }
      } catch (err) {
        output.debug(`queues: failed to parse visibility timeout body: ${err}`);
      }

      this.queueBroker.changeVisibility(
        messageId,
        consumer,
        receiptHandle,
        timeoutSeconds
      );
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true }));
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  };

  /**
   * Handle the native Runtime Cache API path for both the dedicated listener
   * and the compatibility route on the main dev server.
   */
  private handleRuntimeCacheRoute = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    pathname: string
  ) => {
    const store = this.runtimeCache;
    if (!store) {
      res.writeHead(503);
      res.end('Runtime Cache not initialized');
      return;
    }

    if (!pathname.startsWith(DEV_RUNTIME_CACHE_API_PREFIX)) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    const itemPath = pathname.slice(DEV_RUNTIME_CACHE_API_PREFIX.length);
    const searchParams = new URL(req.url || '/', 'http://localhost')
      .searchParams;

    // POST revalidate?tags=a,b&itemId=key - expire tags and/or a single item
    if (itemPath === 'revalidate') {
      if (req.method !== 'POST') {
        res.writeHead(405);
        res.end('Method Not Allowed');
        return;
      }

      const tags = (searchParams.get('tags') || '')
        .split(',')
        .map(tag => tag.trim())
        .filter(Boolean);
      const itemId = searchParams.get('itemId') || undefined;

      if (tags.length === 0 && !itemId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'No tags or itemId provided' }));
        return;
      }

      if (tags.length > 0) {
        store.expireTags(tags);
        output.debug(`runtime cache: expired tags "${tags.join(',')}"`);
      }
      if (itemId) {
        store.delete(itemId);
        output.debug(`runtime cache: expired item "${itemId}"`);
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ revalidated: true }));
      return;
    }

    // Decode so that clients which escape characters like `$` in the namespace
    // separator address the same entry as clients which don't.
    let key: string;
    try {
      key = decodeURIComponent(itemPath);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid cache key' }));
      return;
    }
    if (!key) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    if (req.method === 'GET') {
      const hit = store.get(key);
      if (!hit) {
        output.debug(`runtime cache: MISS "${key}"`);
        res.writeHead(404);
        res.end('Not Found');
        return;
      }

      output.debug(`runtime cache: HIT "${key}"`);
      const headers: http.OutgoingHttpHeaders = {
        'Content-Type': 'application/json',
        'Content-Length': hit.value.length,
        [HEADER_CACHE_STATE]: 'fresh',
        Age: String(hit.ageSeconds),
      };
      if (hit.tags.length > 0) {
        headers[HEADER_CACHE_TAGS] = hit.tags.join(',');
      }
      res.writeHead(200, headers);
      res.end(hit.value);
      return;
    }

    if (req.method === 'POST') {
      const revalidateHeader = req.headers[HEADER_REVALIDATE] as
        | string
        | undefined;
      let ttlSeconds: number | undefined;

      if (revalidateHeader) {
        if (
          revalidateHeader === 'Infinity' ||
          ['false', 'False', 'FALSE', 'f', 'F'].includes(revalidateHeader)
        ) {
          ttlSeconds = DEV_RUNTIME_CACHE_ONE_YEAR_SECONDS;
        } else if (/^[+-]?\d+$/.test(revalidateHeader)) {
          const parsedRevalidate = Number(revalidateHeader);
          if (!Number.isSafeInteger(parsedRevalidate) || parsedRevalidate < 0) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Invalid revalidate value' }));
            return;
          }
          if (parsedRevalidate === 0) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true }));
            return;
          }
          ttlSeconds = parsedRevalidate;
        } else {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid revalidate value' }));
          return;
        }
      }

      let value: Buffer;
      try {
        value = await rawBody(req, {
          limit: DEV_RUNTIME_CACHE_MAX_ITEM_SIZE,
        });
      } catch (err) {
        if ((err as { statusCode?: number }).statusCode === 413) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Cache item is too large' }));
          return;
        }
        throw err;
      }

      const tagsHeader = req.headers[HEADER_CACHE_TAGS] as string | undefined;

      store.set(key, value, {
        ttlSeconds,
        tags: (tagsHeader || '')
          .split(',')
          .map(tag => tag.trim())
          .filter(Boolean),
      });

      // Keys are hashed by the SDKs; the item name carries the original key.
      const name = req.headers[HEADER_CACHE_ITEM_NAME] as string | undefined;
      output.debug(
        `runtime cache: SET "${key}"${name ? ` (${name})` : ''} ${value.length} bytes`
      );
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true }));
      return;
    }

    if (req.method === 'DELETE') {
      store.delete(key);
      output.debug(`runtime cache: DELETE "${key}"`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true }));
      return;
    }

    res.writeHead(405);
    res.end('Method Not Allowed');
  };

  /**
   * Serve project directory as a v2 deployment.
   */
  serveProjectAsNowV2 = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    requestId: string,
    vercelConfig: VercelConfig,
    routes: Route[] | undefined = vercelConfig.routes,
    callLevel: number = 0
  ) => {
    const { debug } = output;

    if (callLevel === 0 && (await this.handleSchedulesProxyRequest(req, res)))
      return;

    // If there is a double-slash present in the URL,
    // then perform a redirect to make it "clean".
    const parsed = url.parse(req.url || '/');
    if (typeof parsed.pathname === 'string' && parsed.pathname.includes('//')) {
      let location = parsed.pathname.replace(/\/+/g, '/');
      if (parsed.search) {
        location += parsed.search;
      }

      // Only `GET` requests are redirected.
      // Other methods are normalized without redirecting.
      if (req.method === 'GET') {
        await this.sendRedirect(req, res, requestId, location, 301);
        return;
      }

      debug(`Rewriting URL from "${req.url}" to "${location}"`);
      req.url = location;
    }

    const queueProxyPrefix = `${DEV_QUEUE_PROXY_PREFIX}/${this.resourceProxyToken}`;
    const runtimeCacheProxyPrefix = `${DEV_RUNTIME_CACHE_PREFIX}${this.resourceProxyToken}`;

    // Container-reachable aliases use an unguessable per-session path and the
    // same dev authorization header as the loopback listeners.
    if (callLevel === 0 && this.queueBroker) {
      const pathname = parsed.pathname || '/';
      if (pathname.startsWith(`${queueProxyPrefix}/`)) {
        if (!this.isAuthorizedResourceRequest(req, DEV_RESOURCE_TOKEN)) {
          res.writeHead(401, { 'WWW-Authenticate': 'Bearer' });
          res.end('Unauthorized');
          return;
        }
        await this.handleQueuesRoute(
          req,
          res,
          pathname.slice(queueProxyPrefix.length)
        );
        return;
      }
    }

    if (callLevel === 0) {
      const pathname = parsed.pathname || '/';
      if (pathname.startsWith(`${runtimeCacheProxyPrefix}/`)) {
        if (!this.isAuthorizedResourceRequest(req, DEV_RESOURCE_TOKEN)) {
          res.writeHead(401, { 'WWW-Authenticate': 'Bearer' });
          res.end('Unauthorized');
          return;
        }
        await this.handleRuntimeCacheRoute(
          req,
          res,
          pathname.slice(runtimeCacheProxyPrefix.length)
        );
        return;
      }
    }

    // Bulk redirects run at the CDN before any other routing. Apply them
    // on the original incoming request only (not rewritten follow-ups).
    if (callLevel === 0 && this.bulkRedirects) {
      const bulkMatch = resolveBulkRedirect(
        this.bulkRedirects,
        req.url || '/',
        typeof req.headers.host === 'string' ? req.headers.host : undefined
      );
      if (bulkMatch) {
        debug(
          `Bulk redirect ${bulkMatch.statusCode}: ${req.url} -> ${bulkMatch.location}`
        );
        await this.sendRedirect(
          req,
          res,
          requestId,
          bulkMatch.location,
          bulkMatch.statusCode
        );
        return;
      }
    }

    if (callLevel === 0) {
      await this.updateBuildMatches(vercelConfig);
    }

    if (this.blockingBuildsPromise) {
      debug('Waiting for builds to complete before handling request');
      await this.blockingBuildsPromise;
    }

    const getReqUrl = (rr: RouteResult): string | undefined => {
      if (rr.dest) {
        if (rr.query) {
          const destParsed = url.parse(rr.dest);
          const destQuery = parseQueryString(destParsed.search);
          Object.assign(destQuery, rr.query);
          destParsed.search = formatQueryString(destQuery);
          return url.format(destParsed);
        }
        return rr.dest;
      }
      return req.url;
    };

    const handleMap = getRoutesTypes(routes);
    const missRoutes = handleMap.get('miss') || [];
    const hitRoutes = handleMap.get('hit') || [];
    const errorRoutes = handleMap.get('error') || [];
    const filesystemRoutes = handleMap.get('filesystem') || [];
    const phases: (HandleValue | null)[] = [null, 'filesystem'];

    let routeResult: RouteResult | null = null;
    let match: BuildMatch | null = null;
    let statusCode: number | undefined;
    let prevUrl = req.url;
    let prevHeaders: HttpHeadersConfig = {};
    const requestTransforms: Transform[] = [];
    let responseTransforms: Transform[] | undefined;

    // Run the ordered chain of middleware files, if present, and apply any
    // mutations to the incoming request based on each middleware's
    // response, before serving the app. A `null` result from
    // `startDevServer()` means the matcher missed. The loop skips that
    // middleware and continues to the next one in declared order.
    const middlewares = [...this.buildMatches.values()].filter(
      m => m.config?.middleware === true
    );
    for (const middleware of middlewares) {
      let startMiddlewareResult: StartDevServerResult | undefined;
      let middlewarePid: number | undefined;
      const currentUrl = prevUrl || '/';
      // TODO: can we add some caching to prevent (re-)starting
      // the middleware server for every HTTP request?
      const { envConfigs, files, devCacheDir, cwd: workPath } = this;
      try {
        const { builder } = middleware.builderWithPkg;
        if (typeof builder.startDevServer === 'function') {
          startMiddlewareResult = await builder.startDevServer({
            files,
            entrypoint: middleware.entrypoint,
            workPath,
            repoRootPath: this.repoRoot,
            // `projectSettings.createdAt` decides the default middleware runtime.
            config: {
              projectSettings: this.projectSettings,
              ...middleware.config,
            },
            meta: {
              isDev: true,
              ...this.getDevResourceMeta(),
              devCacheDir,
              requestUrl: currentUrl,
              env: this.getBuilderDevEnv(middleware, envConfigs.runEnv),
              buildEnv: { ...envConfigs.buildEnv },
            },
          });
        }

        if (startMiddlewareResult) {
          const { port, pid, shutdown } = startMiddlewareResult;
          middlewarePid = pid;
          this.shutdownCallbacks.set(pid, shutdown);

          debug(`Invoking middleware "${middleware.src}" (port=${port})`);

          const middlewareReqHeaders = nodeHeadersToFetchHeaders(req.headers);
          // Let fetch compute the framing for the middleware request. Preserve
          // the original headers for the downstream proxy.
          middlewareReqHeaders.delete('content-length');
          for (const name of HOP_BY_HOP_REQUEST_HEADERS) {
            middlewareReqHeaders.delete(name);
          }

          // Add the Vercel platform proxy request headers
          const proxyHeaders = this.getProxyHeaders(req, requestId, true);
          for (const [name, value] of nodeHeadersToFetchHeaders(proxyHeaders)) {
            middlewareReqHeaders.set(name, value);
          }

          // Recompute the request path on every iteration. An earlier
          // middleware may have rewritten the destination. This middleware
          // must see that rewritten path.
          const middlewareReqPath = url.parse(currentUrl).path || '/';

          let body = middlewareRequestBodies.get(req);
          if (
            !body &&
            req.method !== 'GET' &&
            req.method !== 'HEAD' &&
            (req.headers['content-length'] || req.headers['transfer-encoding'])
          ) {
            body = await rawBody(req);
            middlewareRequestBodies.set(req, body);
          }

          const middlewareRes = await directFetch(
            `http://127.0.0.1:${port}${middlewareReqPath}`,
            {
              headers: middlewareReqHeaders,
              body,
              method: req.method,
              redirect: 'manual',
            }
          );

          const middlewareBody = Buffer.from(await middlewareRes.arrayBuffer());

          if (middlewareRes.status === 500 && middlewareBody.byteLength === 0) {
            await this.sendError(
              req,
              res,
              requestId,
              'EDGE_FUNCTION_INVOCATION_FAILED',
              500
            );
            return;
          }

          // Apply status code from middleware invocation,
          // for i.e. redirects or a custom 404 page
          res.statusCode = middlewareRes.status;

          let rewritePath = '';
          let contentType = '';
          let shouldContinue = false;
          const skipMiddlewareHeaders = new Set([
            'date',
            'connection',
            'content-length',
            'transfer-encoding',
          ]);

          const middlewareHeaders = applyOverriddenHeaders(
            req.headers,
            middlewareRes.headers
          );

          for (const [name, value] of middlewareHeaders) {
            if (name === 'x-middleware-next') {
              shouldContinue = value === '1';
            } else if (name === 'x-middleware-rewrite') {
              rewritePath = value;
              shouldContinue = true;
            } else if (name === 'content-type') {
              contentType = value;
            } else if (!skipMiddlewareHeaders.has(name)) {
              // Any other kind of response header should be included
              // on both the incoming HTTP request (for when proxying
              // to another function) and the outgoing HTTP response.
              applyChainResponseHeader(res, name, value);
              req.headers[name] = value;
            }
          }

          if (!shouldContinue) {
            this.setResponseHeaders(res, requestId);
            if (middlewareBody.length > 0) {
              res.setHeader('content-length', middlewareBody.length);
              if (contentType) {
                res.setHeader('content-type', contentType);
              }
              res.end(middlewareBody);
            } else {
              res.end();
            }
            return;
          }

          if (rewritePath) {
            debug(`Detected rewrite path from middleware: "${rewritePath}"`);

            const beforeRewriteUrl = req.url || '/';

            if (isURL(rewritePath)) {
              const rewriteUrlParsed = new URL(rewritePath);

              // `this.address` already has localhost normalized from ip4 and ip6 values
              if (this.address.origin === rewriteUrlParsed.origin) {
                // remove origin, leaving the normalized path and query
                const resolvedUrl = `${rewriteUrlParsed.pathname}${rewriteUrlParsed.search}`;
                req.url = resolvedUrl;
                prevUrl = resolvedUrl;
              } else {
                // Proxy to absolute URL with different origin
                debug(`ProxyPass: ${rewritePath}`);
                this.setResponseHeaders(res, requestId);
                proxyPass(req, res, rewritePath, this, requestId);
                return;
              }
            } else {
              const origin = this._address?.origin || 'http://dev.invalid';
              const baseUrl = new URL(origin);
              const prevParsed = url.parse(currentUrl);
              baseUrl.pathname = prevParsed.pathname || '/';
              baseUrl.search = prevParsed.search || '';

              const rewriteDest = new URL(rewritePath, baseUrl);
              if (rewriteDest.origin !== origin) {
                // Reject protocol-relative or non-HTTP rewrites targeting another origin
                // so later middleware and final routing never diverge.
                throw new Error(
                  `Invalid relative middleware rewrite destination: "${rewritePath}"`
                );
              }

              prevUrl = `${rewriteDest.pathname}${rewriteDest.search}`;

              // Retain original pathname, but override query parameters from the rewrite
              const rewriteUrlParsed = url.parse(beforeRewriteUrl);
              rewriteUrlParsed.search = rewriteDest.search || null;
              req.url = url.format(rewriteUrlParsed);
            }

            debug(
              `Rewrote incoming HTTP URL from "${beforeRewriteUrl}" to "${req.url}"`
            );
          }
        }
      } catch (err: unknown) {
        // `startDevServer()` threw an error. Most likely this means the dev
        // server process exited before sending the port information message
        // (missing dependency at runtime, for example).
        if (isSpawnError(err) && err.code === 'ENOENT') {
          err.message = `Command not found: ${chalk.cyan(
            err.path,
            ...err.spawnargs
          )}\nPlease ensure that ${cmd(err.path!)} is properly installed`;
          (err as any).link = 'https://vercel.link/command-not-found';
        }

        output.prettyError(err);

        await this.sendError(
          req,
          res,
          requestId,
          'MIDDLEWARE_INVOCATION_FAILED',
          500
        );
        return;
      } finally {
        if (middlewarePid) {
          this.killBuilderDevServer(middlewarePid);
        }
      }
    }

    // `experimentalServices` mount at a route prefix. Route to them only after
    // the middleware chain, so the proxy can deny, rewrite or add headers to
    // service requests, and pick the service from the rewritten path.
    if (callLevel === 0 && this.orchestrator) {
      const pathname = url.parse(prevUrl || '/').pathname || '/';
      const service = this.orchestrator.getServiceForRoute(pathname);
      if (service) {
        debug(`Found service: ${service.name}`);
        const upstream = `http://${service.host}:${service.port}`;
        debug(`Proxying to service "${service.name}": ${upstream}`);

        // Add the Vercel platform proxy request headers
        const headers = this.getProxyHeaders(req, requestId, false);
        for (const [name, value] of Object.entries(headers)) {
          req.headers[name] = value;
        }

        this.setResponseHeaders(res, requestId);
        return proxyPass(req, res, upstream, this, requestId, false);
      }
    }

    for (const phase of phases) {
      statusCode = undefined;

      const phaseRoutes = handleMap.get(phase) || [];
      routeResult = await devRouter(
        prevUrl,
        req.method,
        phaseRoutes,
        this,
        vercelConfig,
        prevHeaders,
        missRoutes,
        phase
      );

      if (routeResult.requestTransforms) {
        requestTransforms.push(...routeResult.requestTransforms);
      }
      if (routeResult.responseTransforms) {
        responseTransforms = routeResult.responseTransforms;
      }

      if (routeResult.continue) {
        if (routeResult.dest) {
          prevUrl = getReqUrl(routeResult);
        }

        if (routeResult.headers) {
          prevHeaders = routeResult.headers;
        }
      }

      if (
        callLevel === 0 &&
        this.orchestrator &&
        !routeResult.continue &&
        isServiceDestination(routeResult.matched_route)
      ) {
        return this.delegateToService(
          req,
          res,
          requestId,
          routeResult.matched_route,
          vercelConfig,
          requestTransforms,
          responseTransforms
        );
      }

      if (routeResult.isDestUrl) {
        // Mix the `routes` result dest query params into the req path
        const destParsed = url.parse(routeResult.dest);
        const destQuery = parseQueryString(destParsed.search);
        Object.assign(destQuery, routeResult.query);
        destParsed.search = formatQueryString(destQuery);
        const destUrl = url.format(destParsed);

        this.prepareTransforms(req, requestTransforms, responseTransforms);

        debug(`ProxyPass: ${destUrl}`);
        this.setResponseHeaders(res, requestId);
        return proxyPass(req, res, destUrl, this, requestId);
      }

      match = await findBuildMatch(
        this.buildMatches,
        this.files,
        routeResult.dest,
        this,
        vercelConfig
      );

      if (
        await this.exitWithStatus(
          match,
          routeResult,
          phase,
          req,
          res,
          requestId,
          responseTransforms
        )
      ) {
        return;
      }

      if (!match && missRoutes.length > 0) {
        // Since there was no build match, enter the miss phase
        routeResult = await devRouter(
          getReqUrl(routeResult),
          req.method,
          missRoutes,
          this,
          vercelConfig,
          routeResult.headers,
          [],
          'miss'
        );

        if (routeResult.requestTransforms) {
          requestTransforms.push(...routeResult.requestTransforms);
        }
        if (routeResult.responseTransforms) {
          responseTransforms = routeResult.responseTransforms;
        }

        match = await findBuildMatch(
          this.buildMatches,
          this.files,
          routeResult.dest,
          this,
          vercelConfig
        );
        if (
          await this.exitWithStatus(
            match,
            routeResult,
            phase,
            req,
            res,
            requestId,
            responseTransforms
          )
        ) {
          return;
        }
      } else if (match && hitRoutes.length > 0) {
        // Since there was a build match, enter the hit phase.
        // The hit phase must not set status code.
        const prevStatus = routeResult.status;
        routeResult = await devRouter(
          getReqUrl(routeResult),
          req.method,
          hitRoutes,
          this,
          vercelConfig,
          routeResult.headers,
          [],
          'hit'
        );
        routeResult.status = prevStatus;

        if (routeResult.requestTransforms) {
          requestTransforms.push(...routeResult.requestTransforms);
        }
        if (routeResult.responseTransforms) {
          responseTransforms = routeResult.responseTransforms;
        }
      }

      statusCode = routeResult.status;

      if (match) {
        // end the phase
        break;
      }

      if (phase === null && filesystemRoutes.length === 0) {
        // hack to skip the reset from null to filesystem
        break;
      }
    }

    if (!match && routeResult && errorRoutes.length > 0) {
      // error phase
      const routeResultForError = await devRouter(
        getReqUrl(routeResult),
        req.method,
        errorRoutes,
        this,
        vercelConfig,
        routeResult.headers,
        [],
        'error'
      );
      const { matched_route } = routeResultForError;

      const matchForError = await findBuildMatch(
        this.buildMatches,
        this.files,
        routeResultForError.dest,
        this,
        vercelConfig
      );

      if (matchForError) {
        debug(`Route match detected in error phase, breaking loop`);
        routeResult = routeResultForError;
        statusCode = routeResultForError.status;
        match = matchForError;
        // Thread the error phase's transforms like the hit/miss phases do, so
        // an error route's transforms apply (the proxy runs apply/store in the
        // error phase too).
        if (routeResult.requestTransforms) {
          requestTransforms.push(...routeResult.requestTransforms);
        }
        if (routeResult.responseTransforms) {
          responseTransforms = routeResult.responseTransforms;
        }
      } else if (matched_route && matched_route.src && !matched_route.dest) {
        debug(
          'Route without `dest` detected in error phase, attempting to exit early'
        );
        if (
          await this.exitWithStatus(
            matchForError,
            routeResultForError,
            'error',
            req,
            res,
            requestId,
            responseTransforms
          )
        ) {
          return;
        }
      }
    }

    if (!routeResult) {
      throw dev.DEV_INTERNAL_NO_ROUTE_RESULT();
    }

    const { dest, query, headers } = routeResult;

    // Set any headers defined in the matched `route` config
    for (const [name, value] of Object.entries(headers)) {
      res.setHeader(name, value);
    }

    if (statusCode) {
      // Set the `statusCode` as read-only so that `http-proxy`
      // is not able to modify the value in the future
      Object.defineProperty(res, 'statusCode', {
        get() {
          return statusCode;
        },
        set(_: number) {
          /* ignore */
        },
      });
    }

    const requestPath = dest.replace(/^\//, '');

    if (!match) {
      // If the dev command is started, then proxy to it
      if (this.devProcessOrigin) {
        const upstream = this.devProcessOrigin;
        debug(`Proxying to frontend dev server: ${upstream}`);

        // Add the Vercel platform proxy request headers
        const headers = this.getProxyHeaders(req, requestId, false);
        for (const [name, value] of Object.entries(headers)) {
          req.headers[name] = value;
        }

        this.setResponseHeaders(res, requestId);
        const origUrl = url.parse(req.url || '/');
        const origQuery = parseQueryString(origUrl.search);
        origUrl.pathname = dest;
        Object.assign(origQuery, query);
        origUrl.search = formatQueryString(origQuery);
        req.url = url.format(origUrl);
        this.prepareTransforms(req, requestTransforms, responseTransforms);
        return proxyPass(req, res, upstream, this, requestId, false);
      }

      if (
        (statusCode === 404 && routeResult.phase === 'miss') ||
        !this.renderDirectoryListing(req, res, requestPath, requestId)
      ) {
        await this.send404(req, res, requestId);
      }
      return;
    }

    const buildRequestPath = match.buildResults.has(null) ? null : requestPath;
    const buildResult = match.buildResults.get(buildRequestPath);

    if (
      buildResult &&
      Array.isArray(buildResult.routes) &&
      buildResult.routes.length > 0
    ) {
      const origUrl = url.parse(req.url || '/');
      const origQuery = parseQueryString(origUrl.search);
      origUrl.pathname = dest;
      Object.assign(origQuery, query);
      origUrl.search = formatQueryString(origQuery);
      const newUrl = url.format(origUrl);
      debug(
        `Checking build result's ${buildResult.routes.length} \`routes\` to match ${newUrl}`
      );
      const matchedRoute = await devRouter(
        newUrl,
        req.method,
        buildResult.routes,
        this,
        vercelConfig
      );
      if (matchedRoute.found && callLevel === 0) {
        debug(`Found matching route ${matchedRoute.dest} for ${newUrl}`);
        req.url = newUrl;
        await this.serveProjectAsNowV2(
          req,
          res,
          requestId,
          vercelConfig,
          buildResult.routes,
          callLevel + 1
        );
        return;
      }
    }

    // Before doing any asset matching, check if this builder supports the
    // `startDevServer()` optimization. Builders may own a persistent server
    // across requests; all other dev servers retain the request-scoped
    // lifecycle.
    const { builder, pkg: builderPkg } = match.builderWithPkg;
    if (typeof builder.startDevServer === 'function') {
      let devServerResult: StartDevServerResult = null;
      try {
        devServerResult = await this.startBuildMatchDevServer(
          match,
          requestPath
        );
      } catch (err: unknown) {
        // `startDevServer()` threw an error. Most likely this means the dev
        // server process exited before sending the port information message
        // (missing dependency at runtime, for example).
        if (isSpawnError(err) && err.code === 'ENOENT') {
          err.message = `Command not found: ${chalk.cyan(
            err.path,
            ...err.spawnargs
          )}\nPlease ensure that ${cmd(err.path!)} is properly installed`;
          (err as any).link = 'https://vercel.link/command-not-found';
        }

        output.prettyError(err);

        await this.sendError(
          req,
          res,
          requestId,
          'NO_RESPONSE_FROM_FUNCTION',
          502
        );
        return;
      }

      if (devServerResult) {
        // When invoking lambda functions, the region where the lambda was invoked
        // is also included in the request ID. So use the same `dev1` fake region.
        requestId = generateRequestId(this.podId, true);

        const { port, pid, shutdown, persistent } = devServerResult;
        this.shutdownCallbacks.set(pid, shutdown);
        if (!persistent) {
          res.once('close', () => {
            this.killBuilderDevServer(pid);
          });
        }

        debug(
          `Proxying to "${builderPkg.name}" dev server (port=${port}, pid=${pid})`
        );

        // Mix in the routing based query parameters
        const origUrl = url.parse(req.url || '/');
        const origQuery = parseQueryString(origUrl.search);
        Object.assign(origQuery, query);
        origUrl.search = formatQueryString(origQuery);
        req.url = url.format({
          pathname: origUrl.pathname,
          search: origUrl.search,
        });

        // Add the Vercel platform proxy request headers
        const headers = this.getProxyHeaders(req, requestId, false);
        for (const [name, value] of Object.entries(headers)) {
          req.headers[name] = value;
        }

        this.prepareTransforms(req, requestTransforms, responseTransforms);
        this.setResponseHeaders(res, requestId);
        return proxyPass(
          req,
          res,
          `http://127.0.0.1:${port}`,
          this,
          requestId,
          false
        );
      } else {
        debug(`Skipping \`startDevServer()\` for ${match.entrypoint}`);
      }
    }
    let foundAsset = findAsset(match, requestPath, vercelConfig);

    if (!foundAsset && callLevel === 0) {
      await this.triggerBuild(match, buildRequestPath, req, vercelConfig);

      // Since the `asset` was just built, resolve again to get the new asset
      foundAsset = findAsset(match, requestPath, vercelConfig);
    }

    // Proxy to the dev server:
    // - when there is no asset
    // - when the asset is not a Lambda (the dev server must take care of all static files)
    if (
      this.devProcessOrigin &&
      (!foundAsset || (foundAsset && foundAsset.asset.type !== 'Lambda'))
    ) {
      debug('Proxying to frontend dev server');

      // Add the Vercel platform proxy request headers
      const headers = this.getProxyHeaders(req, requestId, false);
      for (const [name, value] of Object.entries(headers)) {
        req.headers[name] = value;
      }

      this.prepareTransforms(req, requestTransforms, responseTransforms);
      this.setResponseHeaders(res, requestId);
      return proxyPass(req, res, this.devProcessOrigin, this, requestId, false);
    }

    if (!foundAsset) {
      await this.send404(req, res, requestId);
      return;
    }

    const { asset, assetKey } = foundAsset;
    debug(
      `Serving asset: [${asset.type}] ${assetKey} ${
        (asset as any).contentType || ''
      }`
    );

    switch (asset.type) {
      case 'FileFsRef':
        this.setResponseHeaders(res, requestId);
        const staticResHeaders: http.OutgoingHttpHeaders = {};
        applyResponseTransforms(staticResHeaders, responseTransforms ?? []);
        for (const [name, value] of Object.entries(staticResHeaders)) {
          if (value !== undefined) res.setHeader(name, value);
        }
        req.url = `/${basename(asset.fsPath)}`;
        return serveStaticFile(req, res, dirname(asset.fsPath), {
          headers: [
            {
              source: '**/*',
              headers: [
                {
                  key: 'Content-Type',
                  value: asset.contentType || getMimeType(assetKey),
                },
              ],
            },
          ],
        });

      case 'FileBlob':
        const headers: http.OutgoingHttpHeaders = {
          'Content-Length': asset.data.length,
          'Content-Type': asset.contentType || getMimeType(assetKey),
        };
        applyResponseTransforms(headers, responseTransforms ?? []);
        this.setResponseHeaders(res, requestId, headers);
        res.end(asset.data);
        return;

      case 'Lambda':
        if (!asset.fn) {
          // This is mostly to appease TypeScript since `fn` is an optional prop,
          // but this shouldn't really ever happen since we run the builds before
          // responding to HTTP requests.
          await this.sendError(
            req,
            res,
            requestId,
            'INTERNAL_LAMBDA_NOT_FOUND'
          );
          return;
        }

        // When invoking lambda functions, the region where the lambda was invoked
        // is also included in the request ID. So use the same `dev1` fake region.
        requestId = generateRequestId(this.podId, true);

        // Mix the `routes` result dest query params into the req path
        const origUrl = url.parse(req.url || '/');
        const origQuery = parseQueryString(origUrl.search);
        Object.assign(origQuery, query);
        origUrl.search = formatQueryString(origQuery);
        req.url = url.format({
          pathname: origUrl.pathname,
          search: origUrl.search,
        });

        applyRequestTransforms(req, requestTransforms);
        const path = req.url || '/';

        const body = middlewareRequestBodies.get(req) ?? (await rawBody(req));
        debug(`Invoking lambda: "${assetKey}" with ${path}`);

        let result: InvokeResult;
        try {
          result = await this.invokeBuiltLambda(asset, req, requestId, body);
        } catch (err) {
          // biome-ignore lint/suspicious/noConsole: intentional console usage
          console.error(err);
          await this.sendError(
            req,
            res,
            requestId,
            'NO_RESPONSE_FROM_FUNCTION',
            502
          );
          return;
        }

        if (!statusCode) {
          res.statusCode = result.statusCode;
        }
        const lambdaHeaders = result.headers ?? {};
        applyResponseTransforms(lambdaHeaders, responseTransforms ?? []);
        this.setResponseHeaders(res, requestId, lambdaHeaders);

        let resBody: Buffer | string | undefined;
        if (result.encoding === 'base64' && typeof result.body === 'string') {
          resBody = Buffer.from(result.body, 'base64');
        } else {
          resBody = result.body;
        }
        return res.end(resBody);

      default:
        // This shouldn't really ever happen...
        await this.sendError(req, res, requestId, 'UNKNOWN_ASSET_TYPE');
    }
  };

  renderDirectoryListing(
    _req: http.IncomingMessage,
    res: http.ServerResponse,
    requestPath: string,
    requestId: string
  ): boolean {
    // If the "directory listing" feature is disabled in the
    // Project's settings, then don't render the directory listing
    if (this.projectSettings?.directoryListing === false) {
      return false;
    }

    let prefix = requestPath;
    if (prefix.length > 0 && !prefix.endsWith('/')) {
      prefix += '/';
    }

    const dirs: Set<string> = new Set();
    const files = Array.from(this.buildMatches.keys())
      .filter(p => {
        const base = basename(p);
        if (
          base === 'now.json' ||
          base === 'vercel.json' ||
          base === 'vercel.toml' ||
          base === '.nowignore' ||
          base === '.vercelignore' ||
          !p.startsWith(prefix)
        ) {
          return false;
        }
        const rel = relative(prefix, p);
        if (rel.includes('/')) {
          const dir = rel.split('/')[0];
          if (dirs.has(dir)) {
            return false;
          }
          dirs.add(dir);
        }
        return true;
      })
      .map(p => {
        let base = basename(p);
        let ext = '';
        let type = 'file';
        let href: string;

        const rel = relative(prefix, p);
        if (rel.includes('/')) {
          // Directory
          type = 'folder';
          base = rel.split('/')[0];
          href = `/${prefix}${base}/`;
        } else {
          // File / Lambda
          ext = extname(p).substring(1);
          href = `/${prefix}${base}`;
        }
        return {
          type,
          relative: href,
          ext,
          title: href,
          base,
        };
      });

    if (files.length === 0) {
      return false;
    }

    const directory = `/${prefix}`;
    const paths = [
      {
        name: directory,
        url: requestPath,
      },
    ];
    const directoryHtml = directoryTemplate({
      files,
      paths,
      directory,
    });
    this.setResponseHeaders(res, requestId);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader(
      'Content-Length',
      String(Buffer.byteLength(directoryHtml, 'utf8'))
    );
    res.end(directoryHtml);
    return true;
  }

  async hasFilesystem(
    dest: string,
    vercelConfig: VercelConfig
  ): Promise<boolean> {
    if (
      await findBuildMatch(
        this.buildMatches,
        this.files,
        dest,
        this,
        vercelConfig,
        true
      )
    ) {
      return true;
    }
    return false;
  }

  isCaseSensitive(): boolean {
    return this.caseSensitive;
  }

  /**
   * Replace cloud env values, like a refreshed OIDC token, and restart the
   * Development Command with them. Nothing restarts when .env files supply
   * the env instead, since they still take precedence.
   */
  async updateEnvValues(values: Record<string, string>) {
    Object.assign(this.envValues, values);
    // A config pass in flight may have copied the previous values.
    await this.getVercelConfigPromise?.catch(() => {});
    if (this.stopping || !this.envFromCloud) return;
    const { allEnv, runEnv, buildEnv } = this.envConfigs;
    Object.assign(allEnv, values);
    Object.assign(runEnv, values);
    Object.assign(buildEnv, values);
    await this.runDevCommand(true);
  }

  runDevCommand(...args: Parameters<DevServer['_runDevCommand']>) {
    const start = this._runDevCommand(...args);
    this.devCommandStarts.add(start);
    const clear = () => {
      this.devCommandStarts.delete(start);
    };
    void start.then(clear, clear);
    return start;
  }

  private async _runDevCommand(
    forceRestart: boolean = false,
    { projectSettings, allEnv } = {
      projectSettings: this.projectSettings,
      allEnv: this.envConfigs.allEnv,
    },
    onReady = (origin: string | undefined) => {
      this.devProcessOrigin = origin;
    }
  ) {
    // In multi-service setup, all services are managed by orchestrator
    if (this.stopping || this.shouldUseServicesOrchestrator()) {
      return;
    }

    const { cwd } = this;
    const devCommand = this.getDevCommand(projectSettings);

    // A matching command without a ready child must retry a failed start.
    if (
      devCommand === this.currentDevCommand &&
      !forceRestart &&
      (!devCommand || (this.devProcess && this.devProcessOrigin))
    ) {
      return;
    }

    this.currentDevCommand = devCommand;
    this.devProcessOrigin = undefined;

    const previous = this.devProcess;
    if (previous) {
      if (previous.pid) await treeKill(previous.pid);
      // A pinned port is free again only once the old command has exited.
      if (
        this.devCommandPort &&
        previous.exitCode === null &&
        previous.signalCode === null
      ) {
        await once(previous, 'exit');
      }
      this.devProcess = undefined;
    }
    this.devCommandEnv = undefined;
    if (this.stopping) return;

    if (!devCommand) {
      onReady(undefined);
      return;
    }

    output.log(`Running Dev Command ${chalk.cyan.bold(`“${devCommand}”`)}`);

    const port = this.devCommandPort ?? (await getPort());
    if (this.stopping) return;
    // After a restart the old app can still be closing the port, once the
    // shell or package manager that ran it has exited.
    if (
      this.devCommandPort &&
      !(await waitForPortToFree(
        port,
        previous ? DEV_COMMAND_PORT_RELEASE_TIMEOUT : 0
      ))
    ) {
      throw dev.DEV_COMMAND_PORT_IN_USE({ port });
    }
    if (this.stopping) return;

    const env: Env = cloneEnv(
      {
        // Because of child process 'pipe' below, isTTY will be false.
        // Most frameworks use `chalk`/`supports-color` so we enable it anyway.
        FORCE_COLOR: process.stdout.isTTY ? '1' : '0',
        // Prevent framework dev servers from automatically opening a web
        // browser window, since it will not be the port that `vc dev`
        // is listening on and thus will be missing Vercel features.
        BROWSER: 'none',
      },
      process.env,
      allEnv,
      this.getDevQueueEnv(),
      getDevSchedulesEnv(this.schedulesOrigin),
      {
        PORT: `${port}`,
        VERCEL_CLI_VERSION: cliPkg.version,
      }
    );

    // The dev command hosts the framework's server-side code, so it reads and
    // writes the same Runtime Cache store as functions and services.
    Object.assign(env, this.getDevRuntimeCacheEnv(env));

    // add the node_modules/.bin directory to the PATH
    const nodeBinPaths = getNodeBinPaths({ base: this.repoRoot, start: cwd });
    const nodeBinPath = nodeBinPaths.join(path.delimiter);
    env.PATH = `${nodeBinPath}${path.delimiter}${env.PATH}`;

    // This is necesary so that the dev command in the Project
    // will work cross-platform (especially Windows).
    const command = replaceDevCommandPort(devCommand, port);

    injectNextDevWebSocketShimIfNeeded(env, command, projectSettings);

    output.debug(
      `Starting dev command with parameters: ${JSON.stringify({
        cwd,
        command,
        port,
      })}`
    );

    output.debug(`Spawning dev command: ${command}`);

    const proxyPort = new RegExp(port.toString(), 'g');
    const p = spawnCommand(command, {
      stdio: ['inherit', 'pipe', 'pipe'],
      cwd,
      env,
    });
    this.devProcess = p;
    this.devCommandEnv = { ...allEnv };

    if (!p.stdout || !p.stderr) {
      throw dev.DEV_INTERNAL_MISSING_CHILD_STDIO();
    }

    p.stderr.pipe(process.stderr);
    p.stdout.setEncoding('utf8');

    p.stdout.on('data', (data: string) => {
      process.stdout.write(data.replace(proxyPort, this.address.port));
    });

    const devProcessExited = new Promise<never>((_, reject) => {
      p.on('error', err => {
        output.debug(`Dev command errored: ${err}`);
        reject(err);
      });
      p.on('exit', (code, signal) => {
        output.debug(`Dev command exited with "${signal || code}"`);
        reject(
          new DevCommandExitError(
            `Dev command “${devCommand}” exited with code ${signal || code}`,
            code ?? 1
          )
        );
      });
    });

    p.on('close', (code, signal) => {
      output.debug(`Dev command closed with "${signal || code}"`);
      if (this.devProcess === p) this.devProcessOrigin = undefined;
    });

    const devProcessHost = await Promise.race([
      checkForPort(port, DEV_SERVER_PORT_BIND_TIMEOUT),
      devProcessExited,
    ]);
    if (this.stopping) return;
    onReady(`http://${devProcessHost}:${port}`);
  }
}

function isServiceDestination(
  route: Route | undefined
): route is RouteWithSrc & { destination: ServiceDestination } {
  return (
    !!route &&
    !isHandler(route) &&
    typeof route.destination === 'object' &&
    route.destination !== null &&
    'service' in route.destination &&
    typeof route.destination.service === 'string'
  );
}

/**
 * Mimic nginx's `proxy_pass` for routes using a URL as `dest`.
 */
function proxyPass(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  dest: string,
  devServer: DevServer,
  requestId: string,
  ignorePath: boolean = true
): void {
  const body = middlewareRequestBodies.get(req);
  devServer.proxy.web(
    req,
    res,
    { target: dest, ignorePath, buffer: body && Readable.from(body) },
    (error: NodeJS.ErrnoException) => {
      // response transforms for this request would never be applied
      // so clear the stored transforms
      devServer.clearResponseTransforms(req);
      // only debug output this error because it's always something generic like
      // "Error: socket hang up"
      // and the original error should have already been logged
      output.debug(`Failed to complete request to ${req.url}: ${error}`);
      if (!res.headersSent) {
        devServer.sendError(req, res, requestId, 'FUNCTION_INVOCATION_FAILED');
      }
    }
  );
}

/**
 * Handle requests for static files with serve-handler.
 */
function serveStaticFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  cwd: string,
  opts?: object
) {
  return serveHandler(req, res, {
    public: cwd,
    cleanUrls: false,
    etag: true,
    ...opts,
  });
}

function close(server: http.Server | httpProxy): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err?: Error) => {
      if (
        err &&
        (!isErrnoException(err) || err.code !== 'ERR_SERVER_NOT_RUNNING')
      ) {
        reject(err);
      } else {
        resolve();
      }
    });
  });
}

/**
 * Generates a (fake) tracing ID for an HTTP request.
 *
 * Example: dev1:q4wlg-1562364135397-7a873ac99c8e
 */
function generateRequestId(podId: string, isInvoke = false): string {
  const invoke = isInvoke ? 'dev1::' : '';
  return `dev1::${invoke}${[
    podId,
    Date.now(),
    randomBytes(6).toString('hex'),
  ].join('-')}`;
}

function hasProp(obj: any, prop: string) {
  return Object.prototype.hasOwnProperty.call(obj, prop);
}

async function findBuildMatch(
  matches: Map<string, BuildMatch>,
  files: BuilderInputs,
  requestPath: string,
  devServer: DevServer,
  vercelConfig: VercelConfig,
  isFilesystem = false
): Promise<BuildMatch | null> {
  requestPath = requestPath.replace(/^\//, '');

  let bestIndexMatch: undefined | BuildMatch;
  for (const match of matches.values()) {
    if (
      await shouldServe(
        match,
        files,
        requestPath,
        devServer,
        vercelConfig,
        isFilesystem,
        !!bestIndexMatch
      )
    ) {
      if (!isIndex(match.src)) {
        return match;
      } else {
        // If isIndex === true and ends in `.html`, we're done.
        // Otherwise, keep searching.
        if (extname(match.src) === '.html') {
          return match;
        }
        bestIndexMatch = match;
      }
    }
  }

  // return a non-.html index file or none are found
  return bestIndexMatch || null;
}

async function shouldServe(
  match: BuildMatch,
  files: BuilderInputs,
  requestPath: string,
  devServer: DevServer,
  vercelConfig: VercelConfig,
  isFilesystem = false,
  hasMatched = false
): Promise<boolean> {
  const {
    src,
    config,
    builderWithPkg: { builder },
  } = match;

  // "middleware" file is not served as a regular asset,
  // instead it gets invoked as part of the routing logic.
  if (config?.middleware === true) {
    return false;
  }

  const cleanSrc = src.endsWith('.html') ? src.slice(0, -5) : src;
  const trimmedPath = requestPath.endsWith('/')
    ? requestPath.slice(0, -1)
    : requestPath;

  if (
    vercelConfig.cleanUrls &&
    vercelConfig.trailingSlash &&
    cleanSrc === trimmedPath
  ) {
    // Mimic fmeta-util and convert cleanUrls and trailingSlash
    return true;
  } else if (
    vercelConfig.cleanUrls &&
    !vercelConfig.trailingSlash &&
    cleanSrc === requestPath
  ) {
    // Mimic fmeta-util and convert cleanUrls
    return true;
  } else if (
    !vercelConfig.cleanUrls &&
    vercelConfig.trailingSlash &&
    src === trimmedPath
  ) {
    // Mimic fmeta-util and convert trailingSlash
    return true;
  } else if (typeof builder.shouldServe === 'function') {
    const shouldServe = await builder.shouldServe({
      entrypoint: src,
      files,
      config: config || {},
      requestPath,
      workPath: devServer.cwd,
      hasMatched,
    });
    if (shouldServe) {
      return true;
    }
  } else if (findAsset(match, requestPath, vercelConfig)) {
    // If there's no `shouldServe()` function, then look up if there's
    // a matching build asset on the `match` that has already been built.
    return true;
  } else if (
    !isFilesystem &&
    (await findMatchingRoute(match, requestPath, devServer, vercelConfig))
  ) {
    // If there's no `shouldServe()` function and no matched asset, then look
    // up if there's a matching build route on the `match` that has already
    // been built.
    return true;
  }
  return false;
}

async function findMatchingRoute(
  match: BuildMatch,
  requestPath: string,
  devServer: DevServer,
  vercelConfig: VercelConfig
): Promise<RouteResult | void> {
  const reqUrl = `/${requestPath}`;
  for (const buildResult of match.buildResults.values()) {
    if (!Array.isArray(buildResult.routes)) continue;
    const route = await devRouter(
      reqUrl,
      undefined,
      buildResult.routes,
      devServer,
      vercelConfig
    );
    if (route.found) {
      return route;
    }
  }
}

function findAsset(
  match: BuildMatch,
  requestPath: string,
  vercelConfig: VercelConfig
): { asset: BuilderOutput; assetKey: string } | void {
  if (!match.buildOutput) {
    return;
  }
  let assetKey: string = requestPath.replace(/\/$/, '');
  let asset = match.buildOutput[requestPath];

  if (vercelConfig.trailingSlash && requestPath.endsWith('/')) {
    asset = match.buildOutput[requestPath.slice(0, -1)];
  }

  // In the case of an index path, fall back to iterating over the
  // builder outputs and doing an "is index" check until a match is found.
  if (!asset) {
    for (const [name, a] of Object.entries(match.buildOutput)) {
      if (isIndex(name) && dirnameWithoutDot(name) === assetKey) {
        asset = a;
        assetKey = name;
        break;
      }
    }
  }

  if (asset) {
    return { asset, assetKey };
  }
}

function dirnameWithoutDot(path: string): string {
  let dir = dirname(path);
  if (dir === '.') {
    dir = '';
  }
  return dir;
}

function isIndex(path: string): boolean {
  const ext = extname(path);
  const name = basename(path, ext);
  return name === 'index';
}

function minimatches(files: string[], pattern: string): boolean {
  return files.some(
    file => file === pattern || minimatch(file, pattern, { dot: true })
  );
}

function fileChanged(
  name: string,
  changed: Set<string>,
  removed: Set<string>
): void {
  changed.add(name);
  removed.delete(name);
}

function fileRemoved(
  name: string,
  files: BuilderInputs,
  changed: Set<string>,
  removed: Set<string>
): void {
  delete files[name];
  changed.delete(name);
  removed.add(name);
}

function needsBlockingBuild(buildMatch: BuildMatch): boolean {
  const { builder } = buildMatch.builderWithPkg;
  return typeof builder.shouldServe !== 'function';
}

function hasNewRoutingProperties(vercelConfig: VercelConfig) {
  return (
    typeof vercelConfig.cleanUrls !== undefined ||
    typeof vercelConfig.headers !== undefined ||
    typeof vercelConfig.redirects !== undefined ||
    typeof vercelConfig.rewrites !== undefined ||
    typeof vercelConfig.trailingSlash !== undefined
  );
}

function buildMatchEquals(a?: BuildMatch, b?: BuildMatch): boolean {
  if (!a || !b) return false;
  if (a.src !== b.src) return false;
  if (a.use !== b.use) return false;
  if (!deepEqual(a.config || {}, b.config || {})) return false;
  return true;
}
