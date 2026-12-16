import type FileRef from './file-ref';
import type FileFsRef from './file-fs-ref';
import type FileBlob from './file-blob';
import type { Lambda, LambdaAffinity, LambdaArchitecture } from './lambda';
import type { Prerender } from './prerender';
import type { EdgeFunction } from './edge-function';
import type { ContainerImage } from './container-image';
import type { DaemonConfig, DaemonOutput } from './daemons';
import type { Span } from './trace';
import type {
  HasField,
  Route,
  Rewrite,
  Redirect,
  Header,
} from '@vercel/routing-utils';

export interface Env {
  [name: string]: string | undefined;
}

export type File = FileRef | FileFsRef | FileBlob;
export interface FileBase {
  type: string;
  mode: number;
  contentType?: string;
  toStream: () => NodeJS.ReadableStream;
  toStreamAsync?: () => Promise<NodeJS.ReadableStream>;
}

export interface Files {
  [filePath: string]: File;
}

/** Data surrounding file content in a build-output upload. */
export interface ExtendedBodyData {
  prefix: string;
  suffix: string;
}

export interface Config {
  bunVersion?: string;
  /**
   * When `true`, also pushes Dockerfile images to Vercel Container Registry
   * when the deployment uses Build Output OCI layouts.
   */
  publishContainerImages?: boolean;
  maxLambdaSize?: string;
  includeFiles?: string | string[];
  excludeFiles?: string | string[];
  bundle?: boolean;
  ldsflags?: string;
  helpers?: boolean;
  rust?: string;
  debug?: boolean;
  zeroConfig?: boolean;
  import?: { [key: string]: string };
  functions?: BuilderFunctions;
  projectSettings?: ProjectSettings;
  outputDirectory?: string;
  installCommand?: string;
  buildCommand?: string;
  devCommand?: string;
  framework?: string | null;
  nodeVersion?: string;
  middleware?: boolean;
  /** Enforced runtime for explicitly configured Routing Middleware. */
  middlewareRuntime?: 'nodejs';
  /** Matcher supplied outside of the middleware source module. */
  middlewareMatcher?: string | string[];
  /** Owning service name; scopes per-function config such as the v2beta consumer. */
  serviceName?: string;
  /** Buildpack runtime slug (e.g. "ruby"). */
  buildpack?: string;
  /**
   * Set when this build serves a Python schedule's module: the `@schedule`
   * handlers that importing `module` registers.
   */
  schedulesModule?: { module: string };
  /**
   * Set when this build serves JavaScript or TypeScript schedules: the
   * `files` its entrypoint names, relative to its root. A file's default
   * export runs its firings, and its `export const config` sets its schedule.
   */
  schedulesEntrypoint?: { files: string[] };
  /** Set when this build produces the named daemon. */
  daemon?: DaemonConfig & {
    name: string;
    /** Dockerfile stage from an `entrypoint` like `Dockerfile#worker`. */
    buildTarget?: string;
  };
  [key: string]: unknown;
}

export type { HasField };

export interface Meta {
  daemonContext?: {
    projectRoot: string;
    daemons: Record<string, DaemonConfig>;
  };
  /**
   * Services whose sources static publishing must not include: every service
   * of a multi-service project and command schedule services. Static
   * publishing skips files under the roots of services other than the one
   * being built.
   */
  servicesContext?: {
    projectRoot: string;
    /**
     * Roots are relative to `projectRoot`, entrypoints to their root. An
     * entrypoint stays private even inside a publish directory in its root.
     * A service with several entrypoints is listed once for each.
     */
    services: Array<{ name: string; root: string; entrypoint?: string }>;
  };
  isDev?: boolean;
  devCacheDir?: string;
  skipDownload?: boolean;
  requestPath?: string | null;
  filesChanged?: string[];
  filesRemoved?: string[];
  env?: Env;
  buildEnv?: Env;
  port?: number;
  [key: string]: unknown;
}

export interface BuildOptions {
  /**
   * All source files of the project
   */
  files: Files;

  /**
   * Name of entrypoint file for this particular build job. Value
   * `files[entrypoint]` is guaranteed to exist and be a valid File reference.
   * `entrypoint` is always a discrete file and never a glob, since globs are
   * expanded into separate builds at deployment time.
   */
  entrypoint: string;

  /**
   * A writable temporary directory where you are encouraged to perform your
   * build process. This directory will be populated with the restored cache.
   */
  workPath: string;

  /**
   * The "Root Directory" is assigned to the `workPath` so the `repoRootPath`
   * is the Git Repository Root. This is only relevant for Monorepos.
   * See https://vercel.com/blog/monorepos
   */
  repoRootPath: string;

  /**
   * An arbitrary object passed by the user in the build definition defined
   * in `vercel.json`.
   */
  config: Config;

  /**
   * Metadata related to the invoker of the builder, used by `vercel dev`.
   * Builders may use the properties on this object to change behavior based
   * on the build environment.
   */
  meta?: Meta;

  /**
   * A callback to be invoked by a builder after a project's
   * build command has been run but before the outputs have been
   * fully processed
   */
  buildCallback?: (opts: Omit<BuildOptions, 'buildCallback'>) => Promise<void>;

  /**
   * Called by the builder to register a callback that will execute the
   * service's pre-deploy command. The CLI collects these and invokes
   * them only after every builder has succeeded.
   */
  registerPreDeploy?: (callback: () => Promise<void>) => void;

  /**
   * The current trace state from the internal vc tracing
   */
  span?: Span;

  /**
   * Service-specific options. Only present when the build is part of a
   * multi-service project.
   */
  service?: {
    /** The service name as declared in the project configuration. */
    name?: string;
    /** The service type (e.g., "web", "worker", "job"). */
    type?: ServiceType;
    /** The job trigger type (e.g., "queue", "schedule", "workflow"). */
    trigger?: JobTrigger;
    /** URL path prefix where the service is mounted (e.g., "/api"). */
    routePrefix?: string;
    /** Optional subdomain this service is mounted on (e.g., "api"). */
    subdomain?: string;
    /** Workspace directory for this service, relative to the project root. */
    workspace?: string;
    /** Cron schedule expression(s) (e.g., "0 0 * * *"). Only present for cron services. */
    schedule?: string | string[];
  };

  /** Values to report in diagnostics output. Does not affect the build. */
  diagnosticsValues?: DiagnosticsValues;
}

export interface DiagnosticsValues {
  /** Framework slug to report (e.g. "fastapi"). */
  framework?: string;
}

export interface PrepareCacheOptions {
  /**
   * All source files of the project
   */
  files: Files;

  /**
   * Name of entrypoint file for this particular build job. Value
   * `files[entrypoint]` is guaranteed to exist and be a valid File reference.
   * `entrypoint` is always a discrete file and never a glob, since globs are
   * expanded into separate builds at deployment time.
   */
  entrypoint: string;

  /**
   * A writable temporary directory where you are encouraged to perform your
   * build process.
   */
  workPath: string;

  /**
   * The "Root Directory" is assigned to the `workPath` so the `repoRootPath`
   * is the Git Repository Root. This is only relevant for Monorepos.
   * See https://vercel.com/blog/monorepos
   */
  repoRootPath: string;

  /**
   * An arbitrary object passed by the user in the build definition defined
   * in `vercel.json`.
   */
  config: Config;
}

export interface ShouldServeOptions {
  /**
   * A path string from a request.
   */
  requestPath: string;

  /**
   * Name of entrypoint file for this particular build job. Value
   * `files[entrypoint]` is guaranteed to exist and be a valid File reference.
   * `entrypoint` is always a discrete file and never a glob, since globs are
   * expanded into separate builds at deployment time.
   */
  entrypoint: string;

  /**
   * All source files of the project
   */
  files: {
    [path: string]: FileFsRef;
  };

  /**
   * A writable temporary directory where you are encouraged to perform your
   * build process. This directory will be populated with the restored cache.
   */
  workPath: string;

  /**
   * An arbitrary object passed by the user in the build definition defined
   * in `vercel.json`.
   */
  config: Config;

  /**
   * Whether another builder has already matched the given request.
   */
  hasMatched?: boolean;
}

/**
 * `startDevServer()` is given the same parameters as `build()`.
 */
export type StartDevServerOptions = BuildOptions & {
  /**
   * Directory to serve static files from in dev mode
   */
  publicDir?: string;
  /**
   * Optional callback for stdout output from the dev server process.
   * If provided, the builder should forward stdout to this callback
   * instead of (or in addition to) the default behavior.
   */
  onStdout?: (data: Buffer) => void;
  /**
   * Optional callback for stderr output from the dev server process.
   * If provided, the builder should forward stderr to this callback
   * instead of (or in addition to) the default behavior.
   */
  onStderr?: (data: Buffer) => void;
};

export interface StartDevServerSuccess {
  /**
   * Port number where the dev server can be connected to, assumed to be running
   * on `localhost`.
   */
  port: number;

  /**
   * Process ID number of the dev server. Useful for the `vercel dev` server to
   * shut down the dev server once an HTTP request has been fulfilled.
   */
  pid: number;

  /**
   * An optional function to shut down the dev server. If not provided, the
   * dev server will forcefully be killed.
   */
  shutdown?: () => Promise<void>;

  /**
   * Whether the builder owns this dev server's lifecycle across requests.
   * Persistent servers are still shut down when `vercel dev` exits.
   */
  persistent?: boolean;

  /**
   * Cron entries produced by the builder for this service.
   * Used by the dev orchestrator to schedule cron triggers.
   */
  crons?: Cron[];

  /**
   * Queue subscriptions registered by this dev server's code, introspected
   * from the runtime SDK. When present, the dev queue broker delivers with
   * these consumer groups (matching production trigger behavior) instead of
   * the synthesized per-service consumer name.
   */
  queueSubscriptions?: DevQueueSubscription[];
}

/**
 * A queue subscription registered by a dev server's code, keyed the way the
 * queue SDK dispatches deliveries: by consumer group and topic pattern.
 */
export interface DevQueueSubscription {
  topic: string;
  consumer: string;
  retryAfterSeconds?: number;
  initialDelaySeconds?: number;
  maxDeliveries?: number;
}

/**
 * `startDevServer()` may return `null` to opt-out of spawning a dev server for
 * a given `entrypoint`.
 */
export type StartDevServerResult = StartDevServerSuccess | null;

/**
 * Credit to Iain Reid, MIT license.
 * Source: https://gist.github.com/iainreid820/5c1cc527fe6b5b7dba41fec7fe54bf6e
 */
export namespace PackageJson {
  /**
   * An author or contributor
   */
  export interface Author {
    name: string;
    email?: string;
    homepage?: string;
  }

  /**
   * A map of exposed bin commands
   */
  export interface BinMap {
    [commandName: string]: string;
  }

  /**
   * A bugs link
   */
  export interface Bugs {
    email: string;
    url: string;
  }

  export interface Config {
    name?: string;
    config?: unknown;
  }

  /**
   * A map of dependencies
   */
  export interface DependencyMap {
    [dependencyName: string]: string;
  }

  /**
   * CommonJS package structure
   */
  export interface Directories {
    lib?: string;
    bin?: string;
    man?: string;
    doc?: string;
    example?: string;
  }

  export interface Engines {
    node?: string;
    npm?: string;
    pnpm?: string;
    bun?: string;
  }

  export interface DevEnginePackageManager {
    name?: string;
    version?: string;
    onFail?: 'download' | 'error' | 'warn' | 'ignore';
  }

  export interface DevEngines {
    packageManager?: DevEnginePackageManager | DevEnginePackageManager[];
  }

  export interface PublishConfig {
    registry?: string;
  }

  /**
   * A project repository
   */
  export interface Repository {
    type: string;
    url: string;
  }

  export interface ScriptsMap {
    [scriptName: string]: string;
  }
}

export interface PackageJson {
  readonly name?: string;
  readonly version?: string;
  readonly description?: string;
  readonly keywords?: string[];
  readonly homepage?: string;
  readonly bugs?: string | PackageJson.Bugs;
  readonly license?: string;
  readonly author?: string | PackageJson.Author;
  readonly contributors?: string[] | PackageJson.Author[];
  readonly files?: string[];
  readonly main?: string;
  readonly bin?: string | PackageJson.BinMap;
  readonly man?: string | string[];
  readonly directories?: PackageJson.Directories;
  readonly repository?: string | PackageJson.Repository;
  readonly scripts?: PackageJson.ScriptsMap;
  readonly config?: PackageJson.Config;
  readonly dependencies?: PackageJson.DependencyMap;
  readonly devDependencies?: PackageJson.DependencyMap;
  readonly peerDependencies?: PackageJson.DependencyMap;
  readonly optionalDependencies?: PackageJson.DependencyMap;
  readonly bundledDependencies?: string[];
  readonly engines?: PackageJson.Engines;
  readonly devEngines?: PackageJson.DevEngines;
  readonly os?: string[];
  readonly cpu?: string[];
  readonly preferGlobal?: boolean;
  readonly private?: boolean;
  readonly publishConfig?: PackageJson.PublishConfig;
  readonly packageManager?: string;
  readonly type?: string;
}

export interface ConstructorVersion {
  /** major version number: 18 */
  major: number;
  /** minor version number: 18 */
  minor?: number;
  /** major version range: "18.x" */
  range: string;
  /** runtime descriptor: "nodejs18.x" */
  runtime: string;
  discontinueDate?: Date;
}

interface BaseVersion extends ConstructorVersion {
  state: 'active' | 'deprecated' | 'discontinued';
}

export class Version implements BaseVersion {
  major: number;
  minor?: number;
  range: string;
  runtime: string;
  discontinueDate?: Date;
  constructor(version: ConstructorVersion) {
    this.major = version.major;
    this.minor = version.minor;
    this.range = version.range;
    this.runtime = version.runtime;
    this.discontinueDate = version.discontinueDate;
  }
  get state() {
    if (this.discontinueDate && this.discontinueDate.getTime() <= Date.now()) {
      return 'discontinued';
    } else if (this.discontinueDate) {
      return 'deprecated';
    }
    return 'active';
  }
  get formattedDate() {
    return (
      this.discontinueDate && this.discontinueDate.toISOString().split('T')[0]
    );
  }
}

export class NodeVersion extends Version {}

export class BunVersion extends Version {}

export interface Builder {
  use: string;
  src?: string;
  config?: Config;
}

export type MaxDuration = number | 'max';

export interface BuilderFunctions {
  [key: string]: {
    architecture?: LambdaArchitecture;
    memory?: number;
    maxDuration?: MaxDuration;
    affinity?: LambdaAffinity;
    maxConcurrency?: number;
    regions?: string[];
    functionFailoverRegions?: string[];
    runtime?: string;
    includeFiles?: string;
    excludeFiles?: string;
    /**
     * Overrides how dependencies are installed for this function. An empty
     * string skips the install. Only honored by `@vercel/node`.
     */
    installCommand?: string;
    triggers?: TriggerEventInput[];
    /** Deprecated alias of `triggers`. */
    experimentalTriggers?: TriggerEventInput[];
    supportsCancellation?: boolean;
    perimeter?: string;
  };
}

export interface ProjectSettings {
  vercelFlags?: {
    enabledAt?: number;
  };
  framework?: string | null;
  devCommand?: string | null;
  installCommand?: string | null;
  buildCommand?: string | null;
  outputDirectory?: string | null;
  rootDirectory?: string | null;
  nodeVersion?: string;
  monorepoManager?: string | null;
  createdAt?: number;
  autoExposeSystemEnvs?: boolean;
  sourceFilesOutsideRootDirectory?: boolean;
  directoryListing?: boolean;
  gitForkProtection?: boolean;
  commandForIgnoringBuildStep?: string | null;
}

export interface GetDevSidecarsOptions {
  workPath: string;
  /** Original build configuration before source expansion or dev filtering. */
  build: Builder;
  /** Resolved Services V2 service when collecting its sidecars. */
  service?: ExperimentalServiceV2;
}

export interface DevSubscriber {
  type: 'subscriber';
  name: string;
  consumer: string;
  workspace: string;
  framework?: string;
  runtime?: string;
  builder: Builder;
  topics: ServiceTopics;
}

export type DevSidecar = DevSubscriber;

/** Returns additional processes that a builder needs alongside its primary dev server. */
export type GetDevSidecars = (
  options: GetDevSidecarsOptions
) => Promise<DevSidecar[]>;

/** A deployment function identity and its local execution target. */
export interface DevFunction {
  /** Build output function path, without a leading slash or .func suffix. */
  outputPath: string;
  /** Source path relative to workPath, when this is a source-backed function. */
  sourceFile?: string;
  invocation:
    | {
        type: 'http';
        /** Root-relative pathname within the owning dev server, including basePath. */
        pathname: string;
      }
    | {
        type: 'entrypoint';
        /** Select this builder entrypoint directly, without public URL routing. */
        entrypoint: string;
      };
  /** Normalized deployment trigger metadata, including Queue consumer identity. */
  experimentalTriggers?: TriggerEvent[];
}

export interface GetDevManifestOptions {
  /** Absolute project or service root. */
  workPath: string;
  /** Original builder entry, before source expansion or dev-command filtering. */
  build: Builder;
  /** Real source paths relative to workPath, using forward slashes. No aliases. */
  files: string[];
  /** Resolved authored configuration for this scope, including functions. */
  config: Config;
  /** Effective development environment. Do not mutate this object. */
  env: Env;
}

export interface DevManifest {
  /** Complete replacement snapshot for the invoking builder scope. */
  functions: DevFunction[];
  /** Native framework schedules keyed by name, using the static Build Output API schema. */
  schedules?: Schedules;
  /** Authored functions keys resolved by this provider, for unmatched diagnostics. */
  matchedFunctionPatterns: string[];
}

/**
 * Discover deployment function identities and optional native schedules without
 * starting an application server, scheduler, or delivery loop. The host owns
 * runtime origins, readiness, and trigger registration. Functions do not need a
 * Queue trigger to be discoverable; direct Schedule targets use outputPath.
 * Called before framework builders are filtered for a native dev command, and
 * again on source/config/environment changes. An empty snapshot removes this
 * owner's registrations. Errors must leave the last valid snapshot in place.
 * An absent hook permits the host's conventional per-entrypoint fallback; an
 * explicitly empty manifest is authoritative and must not enable that fallback.
 */
export type GetDevManifest = (
  options: GetDevManifestOptions
) => Promise<DevManifest>;

/** Return plain-text startup warnings without starting a development server. */
export type GetDevWarnings = (options: BuildOptions) => Promise<string[]>;

/*
 * This is a builder whose build output version may dynamically change.
 */
export interface BuilderVX {
  version: -1;
  build: BuildVX;
  diagnostics?: Diagnostics;
  prepareCache?: PrepareCache;
  shouldServe?: ShouldServe;
  startDevServer?: StartDevServer;
  getDevSidecars?: GetDevSidecars;
  getDevManifest?: GetDevManifest;
  getDevWarnings?: GetDevWarnings;
}

export interface BuilderV2 {
  version: 2;
  build: BuildV2;
  diagnostics?: Diagnostics;
  prepareCache?: PrepareCache;
  shouldServe?: ShouldServe;
  startDevServer?: StartDevServer;
  getDevSidecars?: GetDevSidecars;
  getDevManifest?: GetDevManifest;
  getDevWarnings?: GetDevWarnings;
}

export interface BuilderV3 {
  version: 3;
  build: BuildV3;
  diagnostics?: Diagnostics;
  prepareCache?: PrepareCache;
  shouldServe?: ShouldServe;
  startDevServer?: StartDevServer;
  getDevSidecars?: GetDevSidecars;
  getDevManifest?: GetDevManifest;
  getDevWarnings?: GetDevWarnings;
}

type ImageFormat = 'image/avif' | 'image/webp';

type ImageContentDispositionType = 'inline' | 'attachment';

export type RemotePattern = {
  /**
   * Must be `http` or `https`.
   */
  protocol?: 'http' | 'https';

  /**
   * Can be literal or wildcard.
   * Single `*` matches a single subdomain.
   * Double `**` matches any number of subdomains.
   */
  hostname: string;

  /**
   * Can be literal port such as `8080` or empty string
   * meaning no port.
   */
  port?: string;

  /**
   * Can be literal or wildcard.
   * Single `*` matches a single path segment.
   * Double `**` matches any number of path segments.
   */
  pathname?: string;

  /**
   * Can be literal query string such as `?v=1` or
   * empty string meaning no query string.
   */
  search?: string;
};

export interface LocalPattern {
  /**
   * Can be literal or wildcard.
   * Single `*` matches a single path segment.
   * Double `**` matches any number of path segments.
   */
  pathname?: string;

  /**
   * Can be literal query string such as `?v=1` or
   * empty string meaning no query string.
   */
  search?: string;
}

export interface Images {
  domains: string[];
  remotePatterns?: RemotePattern[];
  localPatterns?: LocalPattern[];
  qualities?: number[];
  sizes: number[];
  minimumCacheTTL?: number;
  formats?: ImageFormat[];
  dangerouslyAllowSVG?: boolean;
  contentSecurityPolicy?: string;
  contentDispositionType?: ImageContentDispositionType;
}

/**
 * If a Builder ends up creating filesystem outputs conforming to
 * the Build Output API, then the Builder should return this type.
 */
export interface BuildResultBuildOutput {
  /**
   * Version number of the Build Output API that was created.
   * Currently only `3` is a valid value.
   * @example 3
   */
  buildOutputVersion: 3;
  /**
   * Filesystem path to the Build Output directory.
   * @example "/path/to/.vercel/output"
   */
  buildOutputPath: string;
  framework?: {
    slug: string;
    version: string;
  };
}

export interface Cron {
  path: string;
  schedule: string;
}

export type ScheduleRequestMethod = 'GET' | 'POST';

/**
 * A schedule without its name, which is its key in `schedules`.
 */
export type ScheduleDefinition = {
  /** Cron expression describing when the schedule fires (REQUIRED) */
  schedule: string;
  /** IANA timezone for cron evaluation, e.g. "America/New_York". Defaults to UTC. */
  timezone?: string;
  /** Maximum random delay applied to each firing, from 1 to 15 whole minutes (OPTIONAL) */
  jitter?: number;
} & (
  | {
      /** Deployment path to invoke over HTTP, like `crons[].path`. Must start with `/`. */
      path: string;
      /** HTTP method used to invoke `path`. Defaults to `POST`. */
      requestMethod?: ScheduleRequestMethod;
    }
  | {
      /**
       * Build output path of the function to invoke, e.g. "api/cron". With
       * `service`, the path within that service.
       */
      function: string;
      /** Service that owns `function`, from `services` (OPTIONAL) */
      service?: string;
    }
  | {
      /** Name of the queue topic to publish to */
      topic: string;
    }
);

/** Schedules keyed by name, as in Build Output `config.json#schedules`. */
export type Schedules = Record<string, ScheduleDefinition>;

/** A schedule with its name. */
export type Schedule = {
  /** Unique name of the schedule within the deployment (REQUIRED) */
  name: string;
} & ScheduleDefinition;

export interface ServiceQueueTopic {
  topic: string;
  retryAfterSeconds?: number;
  initialDelaySeconds?: number;
}

export type ServiceTopics = string[] | ServiceQueueTopic[];
export const JOB_TRIGGERS = ['queue', 'schedule', 'workflow'] as const;
export type JobTrigger = (typeof JOB_TRIGGERS)[number];

export interface ServiceRefEnvVar {
  type: 'service-ref';
  service: string;
}

// union (in the future) type to handle all possible variants
export type EnvVar = ServiceRefEnvVar;

export type EnvVars = Record<string, EnvVar>;

export interface ExperimentalService {
  schema: 'experimentalServices';
  name: string;
  type: ServiceType;
  trigger?: JobTrigger;
  group?: string;
  workspace: string;
  entrypoint?: string;
  framework?: string;
  builder: Builder;
  runtime?: string;
  buildCommand?: string;
  installCommand?: string;
  preDeployCommand?: string;
  /* web service config */
  routePrefix?: string;
  routePrefixSource?: 'configured' | 'generated';
  subdomain?: string;
  /* scheduled job config */
  schedule?: string | string[];
  /* optional handler for a schedule-triggered job in format of {module}:{callable} */
  handlerFunction?: string;
  /* worker/job service config */
  topics?: ServiceTopics;
  /* environment variables declared by the user to be injected into this service. */
  env?: EnvVars;
}

export interface ExperimentalServiceV2 {
  schema: 'experimentalServicesV2';
  name: string;
  /** Path to the service root, relative to the project root. */
  root: string;
  framework?: string;
  runtime?: string;
  /** Resolved entrypoint, relative to the service root. */
  entrypoint?: string;
  /** Prebuilt image the service runs instead of building one. */
  image?: string;
  /** Command override for `runtime: "container"` services. */
  command?: string[];
  /** Builder selected by the resolver. */
  builder: Builder;
  installCommand?: string;
  buildCommand?: string;
  devCommand?: string;
  ignoreCommand?: string;
  outputDirectory?: string;
  /** Caller-side bindings to other services. */
  bindings?: ExperimentalServiceV2Binding[];
  /** Function configuration scoped to this service. */
  functions?: BuilderFunctions;
  /** Routing Middleware for this service. */
  proxy?: ProxyConfig;
  /* Per-service route table. Applied only after top-level routing. */
  headers?: Header[];
  redirects?: Redirect[];
  rewrites?: Rewrite[];
  routes?: Route[];
  cleanUrls?: boolean;
  trailingSlash?: boolean;
}

export type Service = ExperimentalService | ExperimentalServiceV2;

export function isExperimentalService(
  service: Service
): service is ExperimentalService {
  return service.schema === 'experimentalServices';
}

export function isExperimentalServiceV2(
  service: Service
): service is ExperimentalServiceV2 {
  return service.schema === 'experimentalServicesV2';
}

export function getServiceQueueTopicConfigs(config: {
  type?: ServiceType;
  topics?: ServiceTopics;
}): ServiceQueueTopic[] {
  if (Array.isArray(config.topics) && config.topics.length > 0) {
    return typeof config.topics[0] === 'string'
      ? (config.topics as string[]).map(topic => ({ topic }))
      : (config.topics as ServiceQueueTopic[]);
  }

  return config.type === 'worker' ? [{ topic: 'default' }] : [];
}

export function getServiceQueueTopics(config: {
  type?: ServiceType;
  topics?: ServiceTopics;
}): string[] {
  return getServiceQueueTopicConfigs(config).map(topic => topic.topic);
}

export function isQueueTriggeredService(service: {
  type?: ServiceType;
  trigger?: JobTrigger;
}): boolean {
  return (
    service.type === 'worker' ||
    (service.type === 'job' && service.trigger === 'queue')
  );
}

export function isScheduleTriggeredService(service: {
  type?: ServiceType;
  trigger?: JobTrigger;
}): boolean {
  return (
    service.type === 'cron' ||
    (service.type === 'job' && service.trigger === 'schedule')
  );
}

export function isWorkflowTriggeredService(service: {
  type?: ServiceType;
  trigger?: JobTrigger;
}): boolean {
  return service.type === 'job' && service.trigger === 'workflow';
}

/** Returns true for any service that consumes queue messages (worker, queue-triggered job, workflow-triggered job). */
export function isQueueBackedService(service: {
  type?: ServiceType;
  trigger?: JobTrigger;
}): boolean {
  return (
    isQueueTriggeredService(service) || isWorkflowTriggeredService(service)
  );
}

export type ReportedServiceType = 'web' | 'schedule' | 'queue' | 'workflow';

export function getReportedServiceType(service: {
  type?: ServiceType;
  trigger?: JobTrigger;
}): ReportedServiceType | undefined {
  switch (service.type) {
    case 'web':
      return 'web';
    case 'cron':
      return 'schedule';
    case 'worker':
      return 'queue';
    case 'job':
      if (service.trigger === 'schedule') return 'schedule';
      if (service.trigger === 'queue') return 'queue';
      if (service.trigger === 'workflow') return 'workflow';
      return undefined;
    default:
      return undefined;
  }
}

/** The framework which created the function */
export interface FunctionFramework {
  slug: string;
  version?: string;
}

export interface AfterCacheCondition {
  type: 'request.header' | 'cache.response.header';
  key: string;
  value?: HasField[number]['value'];
}

export interface AfterCacheBypassRule {
  name?: string;
  hasAll: AfterCacheCondition[];
}

/**
 * When a Builder implements `version: 2`, the `build()` function is expected
 * to return this type.
 */
export interface BuildResultV2Typical {
  // TODO: use proper `Route` type from `routing-utils` (perhaps move types to a common package)
  routes?: any[];
  /** Bypass cached responses when every condition in any rule matches. */
  afterCacheBypass?: AfterCacheBypassRule[];
  images?: Images;
  output: {
    [key: string]: File | Lambda | Prerender | EdgeFunction | ContainerImage;
  };
  wildcard?: Array<{
    domain: string;
    value: string;
  }>;
  framework?: {
    slug: string;
    version: string;
  };
  flags?: { definitions: FlagDefinitions };
  /**
   * User-configured deployment ID for skew protection.
   * This allows users to specify a custom deployment identifier
   * in their next.config.js that will be used for version skew protection
   * with pre-built deployments.
   * @example "abc123"
   */
  deploymentId?: string;
  crons?: Cron[];
  /** Schedules keyed by name, using the Build Output API schema. */
  schedules?: Schedules;
  /** Daemon descriptors, written to `daemons/<name>/.vc-config.json`. */
  daemons?: Record<string, DaemonOutput>;
}

export type BuildResultVX =
  | { resultVersion: 2; result: BuildResultV2 }
  | { resultVersion: 3; result: BuildResultV3 };

export type BuildResultV2 = BuildResultV2Typical | BuildResultBuildOutput;

export interface BuildResultV3 {
  // TODO: use proper `Route` type from `routing-utils` (perhaps move types to a common package)
  routes?: any[];
  output: Lambda | EdgeFunction;
  crons?: Cron[];
}

export type BuildVX = (options: BuildOptions) => Promise<BuildResultVX>;
export type BuildV2 = (options: BuildOptions) => Promise<BuildResultV2>;
export type BuildV3 = (options: BuildOptions) => Promise<BuildResultV3>;
export type PrepareCache = (options: PrepareCacheOptions) => Promise<Files>;
export type Diagnostics = (options: BuildOptions) => Promise<Files>;
export type ShouldServe = (
  options: ShouldServeOptions
) => boolean | Promise<boolean>;
export type StartDevServer = (
  options: StartDevServerOptions
) => Promise<StartDevServerResult>;

/**
 * TODO: The following types will eventually be exported by a more
 *       relevant package.
 */
type FlagJSONArray = ReadonlyArray<FlagJSONValue>;

type FlagJSONValue =
  | string
  | boolean
  | number
  | null
  | FlagJSONArray
  | { [key: string]: FlagJSONValue };

type FlagOption = {
  value: FlagJSONValue;
  label?: string;
};

export interface FlagDefinition {
  options?: FlagOption[];
  origin?: string;
  description?: string;
}

export type FlagDefinitions = Record<string, FlagDefinition>;

export interface Chain {
  /**
   * The build output to use that references the lambda that will be used to
   * append to the response.
   */
  outputPath: string;

  /**
   * The headers to send when making the request to append to the response.
   */
  headers: Record<string, string>;
}

interface QueueTriggerEventBase {
  /** Name of the queue topic to consume from (REQUIRED) */
  topic: string;

  /**
   * Maximum number of delivery attempts for message processing (OPTIONAL)
   * This represents the total number of times a message can be delivered,
   * not the number of retries. Must be at least 1 if specified.
   * Behavior when not specified depends on the server's default configuration.
   */
  maxDeliveries?: number;

  /**
   * Delay in seconds before retrying failed executions (OPTIONAL)
   * Behavior when not specified depends on the server's default configuration.
   */
  retryAfterSeconds?: number;

  /**
   * Initial delay in seconds before first execution attempt (OPTIONAL)
   * Must be 0 or greater. Use 0 for no initial delay.
   * Behavior when not specified depends on the server's default configuration.
   */
  initialDelaySeconds?: number;

  /**
   * Maximum number of concurrent executions for this consumer (OPTIONAL)
   * Must be at least 1 if specified.
   * Behavior when not specified depends on the server's default configuration.
   */
  maxConcurrency?: number;
}

/**
 * Queue trigger input event for v1beta (from vercel.json config).
 * Requires explicit consumer name.
 */
export interface QueueTriggerEventInputV1 extends QueueTriggerEventBase {
  /** Event type - must be "queue/v1beta" (REQUIRED) */
  type: 'queue/v1beta';

  /** Name of the consumer group for this trigger (REQUIRED) */
  consumer: string;
}

/**
 * Queue trigger input event for v2beta (from vercel.json config).
 * Consumer name is implicitly derived from the function path.
 * Only one trigger per function is allowed.
 */
export interface QueueTriggerEventInputV2 extends QueueTriggerEventBase {
  /** Event type - must be "queue/v2beta" (REQUIRED) */
  type: 'queue/v2beta';
}

export interface ScheduleTriggerEventInputV1 {
  /** Event type - must be "schedule/v1beta" (REQUIRED) */
  type: 'schedule/v1beta';
}

export interface QueueMarkerTriggerEvent {
  /** Event type - must be "queue/v1" (REQUIRED) */
  type: 'queue/v1';
}

/**
 * Queue or Schedule trigger input event from vercel.json config.
 * v1beta requires explicit consumer, v2beta derives consumer from function path.
 */
export type TriggerEventInput =
  | QueueTriggerEventInputV1
  | QueueTriggerEventInputV2
  | ScheduleTriggerEventInputV1
  | QueueMarkerTriggerEvent;

/**
 * Processed queue trigger event for Lambda.
 * Consumer is always present (explicitly provided for v1beta, derived for v2beta).
 */
export interface QueueTriggerEvent extends QueueTriggerEventBase {
  /** Event type */
  type: 'queue/v1beta' | 'queue/v2beta';

  /** Name of the consumer group for this trigger (always present in processed output) */
  consumer: string;
}

export interface CompiledQueueTriggerEvent {
  type: 'queue/v1';
  topic: string;
  consumer: string;
  maxDeliveries?: number;
  maxConcurrency?: number;
}

/**
 * Schedule trigger event is the same as the input event.
 */
export type ScheduleTriggerEvent = ScheduleTriggerEventInputV1;

export type TriggerEvent =
  | QueueTriggerEvent
  | ScheduleTriggerEvent
  | QueueMarkerTriggerEvent
  | CompiledQueueTriggerEvent;

export type ServiceRuntime =
  | 'node'
  | 'python'
  | 'go'
  | 'rust'
  | 'ruby'
  | 'container';

export type ServiceType = 'web' | 'cron' | 'worker' | 'job';

export interface ExperimentalServiceMount {
  /** URL path prefix where the service is mounted. */
  path?: string;
  /** Optional subdomain this service is mounted on. */
  subdomain?: string;
}

export interface ServiceMount {
  /** URL path prefix where the service is mounted. */
  path: string;
}

/**
 * Configuration for a service in vercel.json.
 * @experimental This feature is experimental and may change.
 */
export interface ExperimentalServiceConfig {
  type?: ServiceType;
  trigger?: JobTrigger;
  /**
   * Path to the service's root directory relative to the project root.
   * Should contain a manifest file (package.json, pyproject.toml, etc.).
   * Defaults to ".".
   */
  root?: string;
  /**
   * Service entrypoint, relative to the service root directory.
   * Can be either a file path (runtime entrypoint) or a directory path
   * (service workspace for framework-based services).
   * @example "apps/web", "services/api/src/index.ts", "services/fastapi/main.py"
   */
  entrypoint?: string;

  /** Framework to use */
  framework?: string;
  /** Builder to use, e.g. @vercel/node, @vercel/python */
  builder?: string;
  /** Specific lambda runtime to use, e.g. nodejs24.x, python3.14, container */
  runtime?: string;
  /** Optional command override for container image services. */
  command?: string | string[];

  workspace?: string;
  buildCommand?: string;
  installCommand?: string;
  preDeployCommand?: string;

  /** Lambda config */
  memory?: number;
  maxDuration?: MaxDuration;
  includeFiles?: string | string[];
  excludeFiles?: string | string[];

  /* Web service config */
  /** Preferred routing config alias for routePrefix/subdomain. */
  mount?: string | ExperimentalServiceMount;
  /** URL prefix for routing (deprecated, use mount instead) */
  routePrefix?: string;
  /** Subdomain this service should respond to (web services only). */
  subdomain?: string;

  /* Scheduled job config */
  /** Cron schedule expression(s) (e.g., "0 0 * * *") */
  schedule?: string | string[];

  /* Worker/job service config */
  topics?: ServiceTopics;

  /* Environment variables to inject into this service env */
  env?: EnvVars;
}

/**
 * Map of service name to service configuration.
 * @experimental This feature is experimental and may change.
 */
export type ExperimentalServices = Record<string, ExperimentalServiceConfig>;

/**
 * Map of service group name to array of service names belonging to that group.
 * @experimental This feature is experimental and may change.
 * @example
 * {
 *   "app": ["site", "backend"],
 *   "admin": ["admin", "backend"]
 * }
 */
export type ExperimentalServiceGroups = Record<string, string[]>;

export interface ServiceBinding {
  /** If present, must be `"service"` for Service-to-Service HTTP bindings. */
  type?: 'service';
  /** Target service name from `services`. */
  service: string;
  /** Generated value shape, must be `"url"`. */
  format: 'url';
  /** Environment variable name that will store the generated value */
  env: string;
}

/**
 * Routing Middleware configured with the `proxy` property, either at the top
 * level of `vercel.json` or on a service.
 */
export interface ProxyConfig {
  /**
   * A `.js` or `.ts` file path, or a Python `module:attr` entrypoint.
   * Relative to the project root for the top-level `proxy`, and to the
   * service's `root` for a service's `proxy`.
   */
  entrypoint: string;
  /** Path matcher or matchers that select requests for the proxy. */
  matcher?: string | string[];
}

/** Configuration for a service in `vercel.json#services`. */
export interface ServiceConfig {
  /** Path to the service root, relative to `vercel.json`. Required unless `image` is set. */
  root?: string;
  /** Framework for this service. */
  framework?: string;
  /** Runtime for this service. */
  runtime?: string;
  /**
   * Service entrypoint, relative to the service root directory.
   * Can be a file path or a module specification (for Python).
   * For `runtime: "container"`, a Dockerfile path (built & pushed).
   */
  entrypoint?: string;
  /**
   * Prebuilt Vercel Container Registry image to run instead of building one.
   * Implies `runtime: "container"`.
   */
  image?: string;
  /** Command override for `runtime: "container"` services. */
  command?: string | string[];
  /**
   * When `true`, also pushes this service's Dockerfile image to Vercel
   * Container Registry when the deployment uses a Build Output OCI layout.
   * Overrides the top-level `publishContainerImages`.
   */
  publishContainerImages?: boolean;

  /* Service-level build setting overrides. */
  installCommand?: string;
  buildCommand?: string;
  devCommand?: string;
  ignoreCommand?: string;
  outputDirectory?: string;

  /** Caller-side bindings that grant this service access to another service. */
  bindings?: ServiceBinding[];

  /** Function configuration scoped to this service root. */
  functions?: BuilderFunctions;

  /**
   * Routing Middleware for this service.
   */
  proxy?: ProxyConfig;

  /* Service's route table. Applied only after top-level routing. */
  headers?: Header[];
  redirects?: Redirect[];
  rewrites?: Rewrite[];
  routes?: Route[];
  cleanUrls?: boolean;
  trailingSlash?: boolean;
}

/** Map of service name to service configuration for `vercel.json#services`. */
export type Services = Record<string, ServiceConfig>;

/** @deprecated Use `ServiceBinding` instead. */
export type ExperimentalServiceV2Binding = ServiceBinding;

/** @deprecated Use `ServiceConfig` instead. */
export type ExperimentalServiceV2Config = ServiceConfig;

/** @deprecated Use `Services` instead. */
export type ExperimentalServicesV2 = Services;

/**
 * Result of a runtime builder's normalized entrypoint detection.
 *
 * - `kind: 'file'` — `entrypoint` is a path relative to the scanned `workPath`
 *   (e.g. `"src/index.ts"`, `"main.go"`, `"main.py"`).
 * - `kind: 'py-module:attr'` — `entrypoint` is a Python `module:attr` reference
 *   where the module is dot-separated and resolved relative to the scanned
 *   `workPath` (e.g. `"main:app"`, `"src.main:app"`).
 *
 * @experimental This feature is experimental and may change.
 */
export type DetectedEntrypoint =
  | { kind: 'file'; entrypoint: string }
  | { kind: 'py-module:attr'; entrypoint: string }
  | null;

/**
 * Input to a runtime builder's normalized entrypoint detector.
 * @experimental This feature is experimental and may change.
 */
export interface DetectEntrypointOptions {
  /** Path to the candidate service directory relative to project root. */
  workPath: string;
  /** Framework slug detected for this directory, if any. */
  framework?: string;
}

/**
 * Normalized entrypoint detector signature, implemented by each runtime builder
 * and consumed by services auto-detection to populate suggested service configs.
 * @experimental This feature is experimental and may change.
 */
export type DetectEntrypointFn = (
  opts: DetectEntrypointOptions
) => Promise<DetectedEntrypoint>;
