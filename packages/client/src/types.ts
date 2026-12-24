import type {
  Builder,
  BuilderFunctions,
  Images,
  ProjectSettings,
  Cron,
  VercelJsonSchedules,
  VercelJsonSubscribers,
  ExperimentalServices,
  ExperimentalServiceGroups,
  ExperimentalServicesV2,
  Services,
  Daemons,
  ProxyConfig,
} from '@vercel/build-utils';
import type { Header, Route, Redirect, Rewrite } from '@vercel/routing-utils';

export type { DeploymentEventType } from './utils';

/**
 * Minimal interface of an undici `Dispatcher` (e.g. `undici.ProxyAgent`),
 * passed to `fetch` as the non-standard `dispatcher` init option to customize
 * connection handling, such as routing requests through an HTTP(S) proxy.
 */
export interface FetchDispatcher {
  dispatch(options: unknown, handler: unknown): boolean;
}

export interface Dictionary<T> {
  [key: string]: T;
}

export type { ProxyConfig };

export const VALID_ARCHIVE_FORMATS = ['tgz'] as const;
export type ArchiveFormat = (typeof VALID_ARCHIVE_FORMATS)[number];

export interface DeploymentAliasError {
  code: string;
  message: string;
}

export interface DeploymentAliasWarning extends DeploymentAliasError {
  link?: string;
  action?: string;
}

export interface DeploymentAliasAssignedEvent {
  type: 'alias-assigned';
  deploymentId: string;
  date: number;
  alias: string[];
  aliasError: DeploymentAliasError | null;
  aliasWarning: DeploymentAliasWarning | null;
}

/**
 * Builds the auth headers for one API request. Return every header the
 * request needs to authenticate, such as `authorization` and a `dpop` proof
 * (RFC 9449), which is signed for one method and URL. `onResponse` is given
 * each response's headers, so a DPoP proof can carry the server's latest
 * `DPoP-Nonce`.
 */
export interface GetAuthHeaders {
  (
    method: string,
    url: string
  ): Record<string, string> | Promise<Record<string, string>>;
  onResponse?: (
    url: string,
    headers: { get(name: string): string | null }
  ) => void;
  /**
   * Called when a request fails with HTTP 401 or 403 and was not already
   * retried as a DPoP nonce/clock challenge. Return `true` if the auth
   * provider updated its credentials (for example, reloaded a newer saved
   * login) and the request should be resent once.
   */
  onAuthError?: (
    res: {
      status: number;
      clone(): { json(): Promise<unknown> };
    },
    authorization?: string
  ) => boolean | Promise<boolean>;
}

/** A deployment creation request that ended. */
export interface CreationRequest {
  /** The byte length of the request body as sent. */
  bytes: number;
  /** The byte length of the body before compression. */
  decodedBytes: number;
  gzip: boolean;
  /** The response status. Not set when there was no response. */
  status?: number;
}

/** Details about a rate-limit or service-unavailable wait before a retry. */
export interface RetryAfterWaitInfo {
  status: number;
  waitMs: number;
  retryAfterMs: number;
  attempt: number;
  maxRetries: number;
}

export interface VercelClientOptions {
  token: string;
  /**
   * Builds the auth headers for each API request, retries included. When
   * unset, requests send `authorization: Bearer <token>`.
   */
  getAuthHeaders?: GetAuthHeaders;
  path: string | string[];
  debug?: boolean;
  teamId?: string;
  apiUrl?: string;
  force?: boolean;
  prebuilt?: boolean;
  /**
   * The project has no deployments yet, so the server has none of its files.
   * A deployment of up to 1 MB is then sent inline, which skips the
   * missing-files round trip without sending files the server already has.
   */
  firstDeployment?: boolean;
  vercelOutputDir?: string;
  rootDirectory?: string | null;
  withCache?: boolean;
  userAgent?: string;
  defaultName?: string;
  isDirectory?: boolean;
  skipAutoDetectionConfirmation?: boolean;
  archive?: ArchiveFormat;
  dispatcher?: FetchDispatcher;
  projectName?: string;
  /**
   * Path to a file containing bulk redirects (relative to the project root).
   * This file will be included in prebuilt deployments.
   */
  bulkRedirectsPath?: string | null;
  /**
   * When the upload is a plain HTML site with no top-level `index.html`, also
   * send its page as `index.html`, so `/` serves it instead of a 404. Applies
   * only with exactly one `.html` or `.htm` file, at the top level, and no
   * `package.json`, root `middleware.js` or `middleware.ts`, or `api/` or
   * `public/` files. Both names share one upload.
   * Ignored for prebuilt and archived deployments.
   */
  servePageAtRoot?: boolean;
  /**
   * When true, creates an experimental manual deployment. This mode requires
   * that the user later continues the deployment with an API call.
   */
  manual?: boolean;
  /**
   * Called before each deployment creation request, to measure it, with the
   * byte length of the body before compression. The function that it returns
   * is called when the request ends.
   */
  onCreationRequest?: (
    decodedBytes: number
  ) => ((request: CreationRequest) => void) | void;
  /**
   * Aborted with a `DeploymentAliasAssignedEvent` when an existing deployment
   * event stream observes alias assignment.
   */
  aliasAssignedSignal?: AbortSignal;
  /**
   * Fail immediately instead of waiting to retry rate-limited (429) or
   * Retry-After responses.
   */
  noRetry?: boolean;
  /**
   * Called before sleeping on a rate-limited (429) or service-unavailable (503)
   * deployment status response.
   */
  onRetryAfterWait?: (info: RetryAfterWaitInfo) => void;
}

/** @deprecated Use VercelClientOptions instead. */
export type NowClientOptions = VercelClientOptions;

/** @deprecated Use VercelConfig instead. */
export type NowConfig = VercelConfig;

export interface Deployment {
  id: string;
  deploymentId?: string;
  url: string;
  inspectorUrl: string;
  name: string;
  meta: Dictionary<string | number | boolean>;
  version: 2;
  regions: string[];
  routes: Route[];
  builds?: Builder[];
  functions?: BuilderFunctions;
  plan: string;
  public: boolean;
  ownerId: string;
  readyState:
    | 'INITIALIZING'
    | 'ANALYZING'
    | 'BUILDING'
    | 'DEPLOYING'
    | 'READY'
    | 'QUEUED'
    | 'CANCELED'
    | 'ERROR'
    | 'BLOCKED';
  state?:
    | 'INITIALIZING'
    | 'ANALYZING'
    | 'BUILDING'
    | 'DEPLOYING'
    | 'READY'
    | 'QUEUED'
    | 'CANCELED'
    | 'ERROR'
    | 'BLOCKED';
  /** Why the deployment is in its `readyState`, such as a `BLOCKED` reason. */
  readyStateReason?: string;
  errorLink?: string;
  /** Set when the deployment will never build, such as a `BLOCKED` one. */
  alwaysRefuseToBuild?: boolean;
  /** Set when the commit author's team access blocked the deployment. */
  seatBlock?: DeploymentSeatBlock;
  ready?: number;
  createdAt: number;
  createdIn: string;
  buildingAt?: number;
  creator?: {
    uid?: string;
    email?: string;
    name?: string;
    username?: string;
  };
  env: Dictionary<string>;
  build: {
    env: Dictionary<string>;
  };
  target: string;
  alias: string[];
  aliasAssigned: boolean | number | null;
  aliasError: string | DeploymentAliasError | null;
  aliasWarning?: DeploymentAliasWarning | null;
  checks?: Record<
    string,
    {
      state: 'pending' | 'succeeded' | 'failed';
      startedAt?: string;
      completedAt?: string;
    }
  >;
  expiration?: number;
  proposedExpiration?: number;
  undeletedAt?: number;
}

export interface DeploymentSeatBlock {
  blockCode: 'TEAM_ACCESS_REQUIRED' | 'COMMIT_AUTHOR_REQUIRED' | (string & {});
  userId?: string;
  isVerified?: boolean;
}

export interface DeploymentBuild {
  id: string;
  use: string;
  createdIn: string;
  deployedTo: string;
  readyState:
    | 'INITIALIZING'
    | 'ANALYZING'
    | 'BUILDING'
    | 'DEPLOYING'
    | 'READY'
    | 'ERROR';
  state?:
    | 'INITIALIZING'
    | 'ANALYZING'
    | 'BUILDING'
    | 'DEPLOYING'
    | 'READY'
    | 'ERROR';
  readyStateAt: string;
  path: string;
}

export interface DeploymentGithubData {
  enabled: boolean;
  autoAlias: boolean;
  silent: boolean;
  autoJobCancelation: boolean;
}

export const fileNameSymbol = Symbol('fileName');

export interface VercelConfig {
  [fileNameSymbol]?: string;
  name?: string;
  meta?: string[];
  version?: number;
  env?: Dictionary<string>;
  build?: {
    env?: Dictionary<string>;
  };
  builds?: Builder[];
  routes?: Route[];
  files?: string[];
  cleanUrls?: boolean;
  rewrites?: Rewrite[];
  redirects?: Redirect[];
  headers?: Header[];
  trailingSlash?: boolean;
  functions?: BuilderFunctions;
  github?: DeploymentGithubData;
  scope?: string;
  alias?: string | string[];
  regions?: string[];
  projectSettings?: ProjectSettings;
  buildCommand?: string | null;
  ignoreCommand?: string | null;
  devCommand?: string | null;
  installCommand?: string | null;
  framework?: string | null;
  outputDirectory?: string | null;
  images?: Images;
  crons?: Cron[];
  /** Schedules keyed by name. */
  schedules?: VercelJsonSchedules;
  /** Queue subscribers keyed by consumer group name. */
  subscribers?: VercelJsonSubscribers;
  bunVersion?: string;
  publishContainerImages?: boolean;
  proxy?: ProxyConfig;
  /**
   * Path to a file containing bulk redirects (relative to the project root).
   * This file will be included in prebuilt deployments.
   */
  bulkRedirectsPath?: string | null;
  /**
   * @experimental This feature is experimental and may change.
   */
  experimentalServices?: ExperimentalServices;
  /**
   * @experimental This feature is experimental and may change.
   */
  experimentalServiceGroups?: ExperimentalServiceGroups;
  /**
   * Configures multiple services in this project.
   */
  services?: Services;
  /**
   * @deprecated Use `services` instead.
   */
  experimentalServicesV2?: ExperimentalServicesV2;
  /**
   * Long-running containers without ingress, keyed by name.
   */
  daemons?: Daemons;
}

export interface GitMetadata {
  commitAuthorName?: string | undefined;
  commitMessage?: string | undefined;
  commitRef?: string | undefined;
  commitSha?: string | undefined;
  dirty?: boolean | undefined;
  remoteUrl?: string;
  /**
   * Path of the deployed directory relative to the detected git repository
   * root. Empty string when deploying from the repository root.
   */
  rootDirectory?: string;
}

/**
 * Options that will be sent to the API.
 */
export interface DeploymentOptions {
  version?: number;
  regions?: string[];
  routes?: Route[];
  cleanUrls?: boolean;
  rewrites?: Rewrite[];
  redirects?: Redirect[];
  headers?: Header[];
  trailingSlash?: boolean;
  builds?: Builder[];
  functions?: BuilderFunctions;
  env?: Dictionary<string>;
  build?: {
    env?: Dictionary<string>;
  };
  source?: string;
  target?: string;
  name?: string;
  meta?: Dictionary<string>;
  projectSettings?: ProjectSettings;
  gitMetadata?: GitMetadata;
  actor?: string;
  autoAssignCustomDomains?: boolean;
  customEnvironmentSlugOrId?: string;
}
