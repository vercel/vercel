/**
 * AUTO-GENERATED — DO NOT EDIT
 *
 * This file is generated from the vercel.json OpenAPI schema.
 * To modify, update scripts/generate-types.ts and re-run:
 *   pnpm generate-types
 *
 * Schema: https://openapi.vercel.sh/vercel.json
 */

export type Framework =
  | 'container'
  | 'blitzjs'
  | 'nextjs'
  | 'gatsby'
  | 'remix'
  | 'react-router'
  | 'astro'
  | 'hexo'
  | 'eleventy'
  | 'docusaurus-2'
  | 'docusaurus'
  | 'preact'
  | 'solidstart-1'
  | 'solidstart'
  | 'dojo'
  | 'ember'
  | 'vue'
  | 'scully'
  | 'ionic-angular'
  | 'angular'
  | 'polymer'
  | 'svelte'
  | 'sveltekit'
  | 'sveltekit-1'
  | 'ionic-react'
  | 'create-react-app'
  | 'gridsome'
  | 'umijs'
  | 'sapper'
  | 'saber'
  | 'stencil'
  | 'nuxtjs'
  | 'redwoodjs'
  | 'hugo'
  | 'jekyll'
  | 'brunch'
  | 'middleman'
  | 'zola'
  | 'hydrogen'
  | 'vite'
  | 'tanstack-start'
  | 'tanstack-start-lovable'
  | 'vitepress'
  | 'vuepress'
  | 'parcel'
  | 'fastapi'
  | 'flask'
  | 'fasthtml'
  | 'django'
  | 'ash'
  | 'factory-eve'
  | 'eve'
  | 'sanity'
  | 'sanity-v2'
  | 'storybook'
  | 'nitro'
  | 'hono'
  | 'express'
  | 'h3'
  | 'koa'
  | 'nestjs'
  | 'elysia'
  | 'fastify'
  | 'xmcp'
  | 'python'
  | 'ruby'
  | 'rust'
  | 'axum'
  | 'actix-web'
  | 'bun'
  | 'node'
  | 'go'
  | 'services'
  | 'mastra'
  | null;

export interface FunctionConfig {
  /**
   * A glob pattern to match files that should be excluded from your Serverless Function. If you’re using a Community Runtime, the behavior might vary.
   */
  excludeFiles?: string;
  /**
   * A glob pattern to match files that should be included in your Serverless Function. If you’re using a Community Runtime, the behavior might vary.
   */
  includeFiles?: string;
  /**
   * The command used to install dependencies for this Serverless Function instead of the default install. An empty string skips the install. Only supported by the Node.js runtime.
   */
  installCommand?: string;
  /**
   * How long your Serverless Function should be allowed to run on every request in seconds (between 1 and the maximum limit of your plan), or "max" to use the maximum allowed by your plan.
   */
  maxDuration?: number | 'max';
  /**
   * Controls how requests are assigned to instances of this Serverless Function.
   */
  affinity?: {
    mode: 'strict';
  };
  /**
   * The maximum number of requests that one instance of your Serverless Function can process concurrently.
   */
  maxConcurrency?: number;
  /**
   * An integer defining the memory your Serverless Function should be provided with (between 128 and 10240).
   */
  memory?: number;
  /**
   * The npm package name of a Runtime, including its version
   */
  runtime?: string;
  /**
   * An array of regions this Serverless Function should be deployed to.
   */
  regions?: string[];
  /**
   * An array of passive regions this Serverless Function can fail over to during a lambda outage.
   */
  functionFailoverRegions?: string[];
  /**
   * A boolean that defines whether the Function supports cancellation (default: false)
   */
  supportsCancellation?: boolean;
  /**
   * The ID of the perimeter the function runs in.
   */
  perimeter?: string;
  /**
   * An array of triggers for this Serverless Function. Supports queue and schedule triggers.
   */
  triggers?: (
    | {
        /**
         * Event type pattern this trigger handles
         */
        type: 'queue/v1beta';
        /**
         * Name of the queue topic to consume from
         */
        topic: string;
        /**
         * Name of the consumer group for this trigger
         */
        consumer: string;
        /**
         * Maximum number of delivery attempts
         */
        maxDeliveries?: number;
        /**
         * Delay in seconds before retrying failed executions
         */
        retryAfterSeconds?: number;
        /**
         * Initial delay in seconds before first execution attempt
         */
        initialDelaySeconds?: number;
        /**
         * Maximum number of concurrent executions for this consumer
         */
        maxConcurrency?: number;
      }
    | {
        /**
         * Event type pattern this trigger handles
         */
        type: 'queue/v2beta';
        /**
         * Name of the queue topic to consume from
         */
        topic: string;
        /**
         * Maximum number of delivery attempts
         */
        maxDeliveries?: number;
        /**
         * Delay in seconds before retrying failed executions
         */
        retryAfterSeconds?: number;
        /**
         * Initial delay in seconds before first execution attempt
         */
        initialDelaySeconds?: number;
        /**
         * Maximum number of concurrent executions for this consumer
         */
        maxConcurrency?: number;
      }
    | {
        /**
         * Event type pattern this trigger handles
         */
        type: 'schedule/v1beta';
      }
    | {
        /**
         * Marks this function as a queue subscriber. Configure topics and delivery options in `subscribers`.
         */
        type: 'queue/v1';
      }
  )[];
  /**
   * Deprecated alias of `triggers`. Cannot be set together with `triggers`.
   */
  experimentalTriggers?: (
    | {
        /**
         * Event type pattern this trigger handles
         */
        type: 'queue/v1beta';
        /**
         * Name of the queue topic to consume from
         */
        topic: string;
        /**
         * Name of the consumer group for this trigger
         */
        consumer: string;
        /**
         * Maximum number of delivery attempts
         */
        maxDeliveries?: number;
        /**
         * Delay in seconds before retrying failed executions
         */
        retryAfterSeconds?: number;
        /**
         * Initial delay in seconds before first execution attempt
         */
        initialDelaySeconds?: number;
        /**
         * Maximum number of concurrent executions for this consumer
         */
        maxConcurrency?: number;
      }
    | {
        /**
         * Event type pattern this trigger handles
         */
        type: 'queue/v2beta';
        /**
         * Name of the queue topic to consume from
         */
        topic: string;
        /**
         * Maximum number of delivery attempts
         */
        maxDeliveries?: number;
        /**
         * Delay in seconds before retrying failed executions
         */
        retryAfterSeconds?: number;
        /**
         * Initial delay in seconds before first execution attempt
         */
        initialDelaySeconds?: number;
        /**
         * Maximum number of concurrent executions for this consumer
         */
        maxConcurrency?: number;
      }
    | {
        /**
         * Event type pattern this trigger handles
         */
        type: 'schedule/v1beta';
      }
    | {
        /**
         * Marks this function as a queue subscriber. Configure topics and delivery options in `subscribers`.
         */
        type: 'queue/v1';
      }
  )[];
}

export interface CronJob {
  schedule: string;
  path: string;
}

/**
 * A schedule without its name, which is its key in `schedules`.
 */
export type ScheduleDefinition = {
  schedule?: string;
  /**
   * IANA timezone for cron evaluation. Defaults to UTC.
   */
  timezone?: string;
  jitter?: number;
  /**
   * Command to run for each firing. Valid with a Dockerfile or Containerfile `entrypoint`, or a prebuilt `image`.
   */
  run?: string[];
  /**
   * Runtime of an `entrypoint` without `run`: `python` for a module path like `jobs.tasks`, or `node` for a JavaScript or TypeScript file.
   */
  runtime?: 'python' | 'node';
  /**
   * Caller-side bindings to other services.
   */
  bindings?: {
    /**
     * Must be "service" for service bindings.
     */
    type: 'service';
    /**
     * Target service name from services.
     */
    service: string;
    /**
     * Generated value shape. Must be "url".
     */
    format: 'url';
    /**
     * Environment variable name that receives the generated URL.
     */
    env: string;
  }[];
  /**
   * Pushes this schedule image built from a Dockerfile to Vercel Container Registry instead of packaging it only with the deployment. Only valid with `run` and `entrypoint`. Overrides the top-level `publishContainerImages`.
   */
  publishContainerImages?: boolean;
} & (
  | {
      /**
       * Deployment path to invoke over HTTP, like `crons[].path`. Must start with `/`.
       */
      path: string;
      /**
       * HTTP method used to invoke `path`. Only valid with `path`. Defaults to `POST`.
       */
      requestMethod?: 'GET' | 'POST';
      function?: never;
      topic?: never;
      entrypoint?: never;
      image?: never;
    }
  | {
      function: string;
      /**
       * Service that owns `function`, from `services`. When set, `function` is the path within that service. Only valid with `function`.
       */
      service?: string;
      path?: never;
      topic?: never;
      entrypoint?: never;
      image?: never;
    }
  | {
      /**
       * Queue topic name. Must contain only letters, numbers, underscores, and hyphens.
       */
      topic: string;
      path?: never;
      function?: never;
      entrypoint?: never;
      image?: never;
    }
  | {
      entrypoint: string;
      /**
       * Directory of the service that runs `run`, or the `entrypoint` of a `runtime`, relative to vercel.json. `entrypoint` is relative to it.
       */
      root?: string;
      path?: never;
      function?: never;
      topic?: never;
      image?: never;
    }
  | {
      /**
       * Prebuilt image to run instead of building one, from the Vercel Container Registry, such as `vcr.vercel.com/<team>/<project>/<repository>:<tag>` or `vcr.vercel.com/<team>/<project>/<repository>@sha256:<digest>`. Without a tag or digest, the tag is `latest`. Tags are resolved to a digest on every deploy.
       */
      image: string;
      path?: never;
      function?: never;
      topic?: never;
      entrypoint?: never;
    }
);

export interface GitDeploymentConfig {
  [branch: string]: boolean;
}

export interface GitConfig {
  /**
   * Specifies the branches that will not trigger an auto-deployment when committing to them. Any non specified branch is `true` by default.
   */
  deploymentEnabled?: boolean | GitDeploymentConfig;
  /**
   * If specified, the git repository will be exclusive to the specificed Team IDs. Teams that are not specified in the list will not be able to link new projects or create new deployments.
   * @private
   */
  exclusivity?: {
    /**
     * A list of allowed Team IDs.
     */
    teams?: string[];
  };
  /**
   * Configures how skipping unaffected projects treats changed files. Only read from the repository root `vercel.json`.
   * @private
   */
  skipUnaffectedProjects?: {
    /**
     * Glob patterns, relative to the repository root, for changed files that should not cause any project to be affected. Supports `*`, `**` and `?`. Extglobs, braces, character classes and escapes are not supported.
     */
    ignorePaths?: string[];
  };
}

export interface GithubConfig {
  /**
   * When set to `false`, Vercel for GitHub will not deploy the given project regardless of the GitHub app being installed.
   */
  autoAlias?: boolean;
  /**
   * When set to `false`, Vercel for GitHub will always build pushes in sequence without cancelling a build for the most recent commit.
   */
  autoJobCancelation?: boolean;
  /**
   * When set to false, Vercel for GitHub will not apply the alias upon merge.
   */
  enabled?: boolean;
  /**
   * [deprecated] Please use the Project Settings in the dashboard instead: https://vercel.link/46vERTS When set to `true`, Vercel for GitHub will stop commenting on pull requests and commits.
   * @deprecated
   */
  silent?: boolean;
}

export interface ImageConfig {
  contentDispositionType?: 'inline' | 'attachment';
  contentSecurityPolicy?: string;
  dangerouslyAllowSVG?: boolean;
  domains?: string[];
  formats?: ('image/avif' | 'image/webp' | 'image/jpeg' | 'image/png')[];
  localPatterns?: {
    pathname?: string;
    search?: string;
  }[];
  minimumCacheTTL?: number;
  qualities?: number[];
  remotePatterns?: {
    protocol?: 'http' | 'https';
    hostname: string;
    port?: string;
    pathname?: string;
    search?: string;
  }[];
  sizes: number[];
}

/**
 * Value for condition matching - can be a string or an operator object
 */
export type MatchableValue =
  | string
  | {
      /**
       * Equal to
       */
      eq?: string | number;
      /**
       * Not equal
       */
      neq?: string;
      /**
       * In array
       */
      inc?: string[];
      /**
       * Not in array
       */
      ninc?: string[];
      /**
       * Starts with
       */
      pre?: string;
      /**
       * Ends with
       */
      suf?: string;
      /**
       * Regex
       */
      re?: string;
      /**
       * Greater than
       */
      gt?: number;
      /**
       * Greater than or equal to
       */
      gte?: number;
      /**
       * Less than
       */
      lt?: number;
      /**
       * Less than or equal to
       */
      lte?: number;
    };

/**
 * Condition for matching in redirects, rewrites, and headers
 */
export type Condition =
  | { type: 'host'; value: MatchableValue }
  | {
      type: 'header' | 'cookie' | 'query';
      key: string;
      value?: MatchableValue;
    };

/**
 * The object form of MatchableValue (excludes the plain string shorthand)
 */
export type MatchableValueObject = Exclude<MatchableValue, string>;

/**
 * HTTP header key/value pair
 */
export interface Header {
  key: string;
  value: string;
}

/**
 * Redirect definition matching vercel.json schema
 */
export interface Redirect {
  /**
   * A pattern that matches each incoming pathname (excluding querystring) or a full URL including domain.
   */
  source: string;
  /**
   * A location destination defined as an absolute pathname or external URL.
   */
  destination: string;
  /**
   * A boolean to toggle between permanent and temporary redirect. When `true`, the status code is `308`. When `false` the status code is `307`.
   */
  permanent?: boolean;
  /**
   * An optional integer to define the status code of the redirect.
   * @private
   */
  statusCode?: number;
  /**
   * An array of requirements that are needed to match
   */
  has?: Condition[];
  /**
   * An array of requirements that are needed to match
   */
  missing?: Condition[];
  /**
   * An array of environment variable names that should be replaced at runtime in the destination
   */
  env?: string[];
}

/**
 * Rewrite definition matching vercel.json schema
 */
export interface Rewrite {
  /**
   * A pattern that matches each incoming pathname (excluding querystring).
   */
  source: string;
  /**
   * An absolute pathname to an existing resource, an external URL, or a service-targeted destination object.
   */
  destination:
    | string
    | {
        /**
         * Optional explicit format marker. The destination shape is identified by the `service` property, so `type` is no longer required. When present it must be `service`.
         */
        type?: 'service';
        /**
         * A service name identifier.
         */
        service: string;
        /**
         * Routing-only path used to select a route inside the target service. It does not mutate the URL observed by user code.
         */
        path?: string;
      };
  /**
   * A list of request path transforms using path-to-regexp parameters.
   */
  transforms?: {
    /**
     * The request path to expose to the target runtime
     */
    type: 'request.path';
    /**
     * Replace the runtime-visible request path
     */
    op: 'set';
    /**
     * An origin-form request path. Route parameters use path-to-regexp syntax such as `/:path*`.
     */
    args: string;
    /**
     * An array of environment variable names that should be replaced at runtime in the args value
     */
    env?: string[];
    /**
     * Keep an earlier runtime-visible request path when one is already set
     */
    fallback?: boolean;
  }[];
  /**
   * An array of requirements that are needed to match
   */
  has?: Condition[];
  /**
   * An array of requirements that are needed to match
   */
  missing?: Condition[];
  /**
   * An optional integer to override the status code of the response.
   */
  statusCode?: number;
  /**
   * An array of environment variable names that should be replaced at runtime in the destination
   */
  env?: string[];
  /**
   * When set to true (default), external rewrites will respect the Cache-Control header from the origin. When false, caching is disabled for this rewrite.
   */
  respectOriginCacheControl?: boolean;
  allowedFunctionRegions?: string[];
}

/**
 * Header rule definition matching vercel.json schema
 */
export interface HeaderRule {
  /**
   * A pattern that matches each incoming pathname (excluding querystring)
   */
  source: string;
  /**
   * An array of key/value pairs representing each response header.
   */
  headers: Header[];
  /**
   * An array of requirements that are needed to match
   */
  has?: Condition[];
  /**
   * An array of requirements that are needed to match
   */
  missing?: Condition[];
}

/**
 * Union type for all routing helper outputs
 */
export type RouteType = Redirect | Rewrite | HeaderRule | any; // Route is internal to router

export interface WildcardDomain {
  domain: string;
  value: string;
}

export interface BuildConfig {
  env?: Record<string, string>;
}

export interface BuildItem {
  config?: Record<string, any>;
  src?: string;
  use: string;
}

export interface VercelConfig {
  /**
   * Aliases that will get assigned when the deployment is `READY` and the target is `production`. The client needs to make a `GET` request to its API to ensure the assignment
   */
  alias?: string | string[];
  /**
   * An object containing another object with information to be passed to the Build Process
   * @deprecated
   */
  build?: BuildConfig;
  /**
   * A list of build descriptions whose src references valid source files.
   * @deprecated
   */
  builds?: BuildItem[];
  /**
   * Opt in to omitting the request body from customer routing middleware. The destination request body is preserved. Defaults to false.
   */
  skipMiddlewareRequestBody?: boolean;
  /**
   * When set to `true`, all HTML files and Serverless Functions will have their extension removed. When visiting a path that ends with the extension, a 308 response will redirect the client to the extensionless path.
   */
  cleanUrls?: boolean;
  /**
   * An object containing the deployment's environment variable names and values. Secrets can be referenced by prefixing the value with `@`
   * @deprecated
   */
  env?: Record<string, string>;
  /**
   * An array of the passive regions the deployment's Serverless Functions should be deployed to that can be failed over to during a lambda outage
   */
  passiveRegions?: string[];
  /**
   * Same as passiveRegions. An array of the passive regions the deployment's Serverless Functions should be deployed to so we can failover to these regions on lambda outages
   */
  functionFailoverRegions?: string[];
  /**
   * An object describing custom options for your Serverless Functions. Each key must be glob pattern that matches the paths of the Serverless Functions you would like to customize (like `api/*.js` or `api/test.js`).
   */
  functions?: Record<string, FunctionConfig>;
  git?: GitConfig;
  /**
   * @private
   */
  github?: GithubConfig;
  /**
   * A list of header definitions.
   */
  headers?: HeaderRule[];
  images?: ImageConfig;
  /**
   * A name for the deployment
   */
  name?: string;
  /**
   * A list of redirect definitions.
   */
  redirects?: Redirect[];
  /**
   * The path to a file containing bulk redirects; supports JSON, JSONL, and CSV
   */
  bulkRedirectsPath?: string | null;
  /**
   * An array of the regions the deployment's Serverless Functions should be deployed to
   */
  regions?: string[];
  /**
   * A list of rewrite definitions.
   */
  rewrites?: Rewrite[];
  /**
   * A list of routes objects used to rewrite paths to point towards other internal or external paths
   */
  routes?: RouteType[];
  /**
   * This property determines the scope (user or team) under which the project will be deployed by Vercel CLI.
   * @private
   */
  scope?: string;
  /**
   * When `false`, visiting a path that ends with a forward slash will respond with a `308` status code and redirect to the path without the trailing slash.
   */
  trailingSlash?: boolean;
  /**
   * @private
   */
  version?: number;
  /**
   * @private
   */
  wildcard?: WildcardDomain[];
  /**
   * The build command for this project. When `null` is used this value will be automatically detected
   */
  buildCommand?: string | null;
  ignoreCommand?: string | null;
  /**
   * The dev command for this project. When `null` is used this value will be automatically detected
   */
  devCommand?: string | null;
  /**
   * The framework that is being used for this project. When `null` is used no framework is selected
   */
  framework?: Framework;
  /**
   * The install command for this project. When `null` is used this value will be automatically detected
   */
  installCommand?: string | null;
  /**
   * The output directory of the project. When `null` is used this value will be automatically detected
   */
  outputDirectory?: string | null;
  /**
   * An array of cron jobs that should be created for production Deployments.
   */
  crons?: CronJob[];
  /**
   * Schedules that should be created for production Deployments, keyed by schedule name.
   */
  schedules?: Record<string, ScheduleDefinition>;
  /**
   * An array of projectIds to associate with the current project.
   */
  relatedProjects?: string[];
  /**
   * Enables Fluid compute for the project. It's enabled by default for new projects.
   */
  fluid?: boolean;
  /**
   * Pushes images built from Dockerfiles to Vercel Container Registry instead of packaging them only with the deployment.
   */
  publishContainerImages?: boolean;
  /**
   * Enables Bun for the project and specifies the version to use.
   */
  bunVersion?: string;
  /**
   * Configures an explicit JavaScript, TypeScript, or Python Routing Middleware entrypoint.
   */
  proxy?: {
    /**
     * The path to the Routing Middleware entrypoint relative to the project root (`.js`, `.ts`, or `.py`), or a Python module entrypoint in the form `path.to.module:attribute`.
     */
    entrypoint: string;
    /**
     * A path matcher or array of path matchers that selects requests for the proxy.
     */
    matcher?: string | string[];
  };
  /**
   * Configures delivery of matching ATProto events to a route in the project's production deployment.
   * @private
   */
  experimentalAtproto?: {
    /**
     * ATProto collections to receive. Entries may be exact NSIDs, namespace wildcards such as `app.bsky.feed.*`, or `*` to receive all collections.
     */
    collections: string[];
    /**
     * Restrict events to the specified account DIDs. When omitted, events from all accounts are eligible.
     */
    dids?: string[];
    /**
     * Event kinds to receive. When omitted, `commit`, `identity`, `account`, and `sync` events are delivered.
     */
    kinds?: ('commit' | 'identity' | 'account' | 'sync')[];
    /**
     * Absolute route in the production deployment that receives matching ATProto events.
     */
    path: string;
  };
  /**
   * Initializes a deployment without building or provisioning functions, allowing an external process to build, provision, and continue the deployment.
   * @private
   */
  manualProvisioning?: boolean;
  /**
   * Enables the experimental BYOC git deployment flow, which initializes a deployment and requests an external build instead of starting a Vercel build immediately.
   * @private
   */
  experimentalBYOC?: boolean;
  /**
   * Declares environment variables required by this project. This experimental schema is intentionally relaxed while the feature shape is finalized.
   * @private
   */
  experimentalEnvironmentVariables?: Record<string, any>;
  /**
   * Configures Vercel CI jobs for the repository.
   * @private
   */
  ci?: {
    bootstrapping: {
      installCommand?: string;
      installEnv: Record<
        string,
        {
          constant: {
            value: string;
          };
        }
      >;
      resources?: {
        vcpus: number;
      };
    };
    jobs?: {
      name: string;
      command: string;
      env?: Record<
        string,
        {
          constant: {
            value: string;
          };
        }
      >;
    }[];
    tasks?: {
      name: string;
      env: Record<
        string,
        {
          constant: {
            value: string;
          };
        }
      >;
    }[];
  };
  /**
   * Enables configuration of multiple services in a single deployment. Map of service name to service configuration.
   * @private
   */
  experimentalServices?: Record<
    string,
    | {
        /**
         * Entry file for the service, relative to the workspace directory.
         */
        entrypoint?: string;
        /**
         * Command to execute the workload, typically for scheduled jobs or workers.
         */
        command?: string;
        /**
         * Root path to the service, relative to the project root. This is used to locate the app manifest.
         */
        root?: string;
        /**
         * Path to the directory containing the service manifest file (package.json, pyproject.toml, etc.). Defaults to "." (project root).
         */
        workspace?: string;
        /**
         * Framework to use.
         */
        framework?: string;
        /**
         * Builder to use, e.g. @vercel/node, @vercel/python.
         */
        builder?: string;
        /**
         * Specific lambda runtime to use, e.g. nodejs24.x, python3.14.
         */
        runtime?: string;
        /**
         * Build command for the service.
         */
        buildCommand?: string;
        /**
         * Install command for the service.
         */
        installCommand?: string;
        /**
         * Command to execute after build is completed but before the deployment outputs are uploaded.
         */
        preDeployCommand?: string;
        /**
         * Memory allocation in MB (128-10240).
         */
        memory?: number;
        /**
         * Max duration in seconds (between 1 and the maximum limit of your plan), or "max" to use the maximum allowed by your plan.
         */
        maxDuration?: number | 'max';
        /**
         * Files to include in bundle.
         */
        includeFiles?: string | string[];
        /**
         * Files to exclude from bundle.
         */
        excludeFiles?: string | string[];
        /**
         * Preferred routing config alias for routePrefix/subdomain.
         */
        mount?:
          | string
          | {
              path?: string;
              subdomain?: string;
            };
        /**
         * Additional routing rules for this service.
         */
        routing?: {
          /**
           * Optional feature flag gating these routing paths.
           */
          flag?: string;
          /**
           * Route patterns served by this service.
           */
          paths: string[];
        };
        /**
         * URL prefix for routing (web services only).
         */
        routePrefix?: string;
        /**
         * Subdomain for host-based routing (web services only).
         */
        subdomain?: string;
        /**
         * Service type. Defaults to web when omitted.
         */
        type?: 'web';
      }
    | {
        /**
         * Entry file for the service, relative to the workspace directory.
         */
        entrypoint?: string;
        /**
         * Command to execute the workload, typically for scheduled jobs or workers.
         */
        command?: string;
        /**
         * Root path to the service, relative to the project root. This is used to locate the app manifest.
         */
        root?: string;
        /**
         * Path to the directory containing the service manifest file (package.json, pyproject.toml, etc.). Defaults to "." (project root).
         */
        workspace?: string;
        /**
         * Framework to use.
         */
        framework?: string;
        /**
         * Builder to use, e.g. @vercel/node, @vercel/python.
         */
        builder?: string;
        /**
         * Specific lambda runtime to use, e.g. nodejs24.x, python3.14.
         */
        runtime?: string;
        /**
         * Build command for the service.
         */
        buildCommand?: string;
        /**
         * Install command for the service.
         */
        installCommand?: string;
        /**
         * Command to execute after build is completed but before the deployment outputs are uploaded.
         */
        preDeployCommand?: string;
        /**
         * Memory allocation in MB (128-10240).
         */
        memory?: number;
        /**
         * Max duration in seconds (between 1 and the maximum limit of your plan), or "max" to use the maximum allowed by your plan.
         */
        maxDuration?: number | 'max';
        /**
         * Files to include in bundle.
         */
        includeFiles?: string | string[];
        /**
         * Files to exclude from bundle.
         */
        excludeFiles?: string | string[];
        /**
         * Legacy scheduled service type.
         */
        type: 'cron';
        /**
         * Cron schedule expression(s) for cron services.
         */
        schedule: string | string[];
      }
    | {
        /**
         * Entry file for the service, relative to the workspace directory.
         */
        entrypoint?: string;
        /**
         * Command to execute the workload, typically for scheduled jobs or workers.
         */
        command?: string;
        /**
         * Root path to the service, relative to the project root. This is used to locate the app manifest.
         */
        root?: string;
        /**
         * Path to the directory containing the service manifest file (package.json, pyproject.toml, etc.). Defaults to "." (project root).
         */
        workspace?: string;
        /**
         * Framework to use.
         */
        framework?: string;
        /**
         * Builder to use, e.g. @vercel/node, @vercel/python.
         */
        builder?: string;
        /**
         * Specific lambda runtime to use, e.g. nodejs24.x, python3.14.
         */
        runtime?: string;
        /**
         * Build command for the service.
         */
        buildCommand?: string;
        /**
         * Install command for the service.
         */
        installCommand?: string;
        /**
         * Command to execute after build is completed but before the deployment outputs are uploaded.
         */
        preDeployCommand?: string;
        /**
         * Memory allocation in MB (128-10240).
         */
        memory?: number;
        /**
         * Max duration in seconds (between 1 and the maximum limit of your plan), or "max" to use the maximum allowed by your plan.
         */
        maxDuration?: number | 'max';
        /**
         * Files to include in bundle.
         */
        includeFiles?: string | string[];
        /**
         * Files to exclude from bundle.
         */
        excludeFiles?: string | string[];
        /**
         * Job service type.
         */
        type: 'job';
        /**
         * Trigger for job services.
         */
        trigger?: 'schedule';
        /**
         * Cron schedule expression(s) for schedule-triggered job services. When omitted with trigger "schedule", the schedule is treated as "<dynamic>".
         */
        schedule?: string | string[];
      }
    | {
        /**
         * Entry file for the service, relative to the workspace directory.
         */
        entrypoint?: string;
        /**
         * Command to execute the workload, typically for scheduled jobs or workers.
         */
        command?: string;
        /**
         * Root path to the service, relative to the project root. This is used to locate the app manifest.
         */
        root?: string;
        /**
         * Path to the directory containing the service manifest file (package.json, pyproject.toml, etc.). Defaults to "." (project root).
         */
        workspace?: string;
        /**
         * Framework to use.
         */
        framework?: string;
        /**
         * Builder to use, e.g. @vercel/node, @vercel/python.
         */
        builder?: string;
        /**
         * Specific lambda runtime to use, e.g. nodejs24.x, python3.14.
         */
        runtime?: string;
        /**
         * Build command for the service.
         */
        buildCommand?: string;
        /**
         * Install command for the service.
         */
        installCommand?: string;
        /**
         * Command to execute after build is completed but before the deployment outputs are uploaded.
         */
        preDeployCommand?: string;
        /**
         * Memory allocation in MB (128-10240).
         */
        memory?: number;
        /**
         * Max duration in seconds (between 1 and the maximum limit of your plan), or "max" to use the maximum allowed by your plan.
         */
        maxDuration?: number | 'max';
        /**
         * Files to include in bundle.
         */
        includeFiles?: string | string[];
        /**
         * Files to exclude from bundle.
         */
        excludeFiles?: string | string[];
        /**
         * Job service type.
         */
        type: 'job';
        /**
         * Trigger for job services.
         */
        trigger?: 'queue';
        /**
         * Queue topics for queue-triggered job services.
         */
        topics:
          | string[]
          | {
              /**
               * Queue topic name.
               */
              topic: string;
              /**
               * Delay in seconds before retrying a failed message delivery.
               */
              retryAfterSeconds?: number;
              /**
               * Initial delay in seconds before first message delivery.
               */
              initialDelaySeconds?: number;
            }[];
      }
    | {
        /**
         * Entry file for the service, relative to the workspace directory.
         */
        entrypoint: string;
        /**
         * Command to execute the workload, typically for scheduled jobs or workers.
         */
        command?: string;
        /**
         * Root path to the service, relative to the project root. This is used to locate the app manifest.
         */
        root?: string;
        /**
         * Path to the directory containing the service manifest file (package.json, pyproject.toml, etc.). Defaults to "." (project root).
         */
        workspace?: string;
        /**
         * Framework to use.
         */
        framework?: string;
        /**
         * Builder to use, e.g. @vercel/node, @vercel/python.
         */
        builder?: string;
        /**
         * Specific lambda runtime to use, e.g. nodejs24.x, python3.14.
         */
        runtime?: string;
        /**
         * Build command for the service.
         */
        buildCommand?: string;
        /**
         * Install command for the service.
         */
        installCommand?: string;
        /**
         * Command to execute after build is completed but before the deployment outputs are uploaded.
         */
        preDeployCommand?: string;
        /**
         * Memory allocation in MB (128-10240).
         */
        memory?: number;
        /**
         * Max duration in seconds (between 1 and the maximum limit of your plan), or "max" to use the maximum allowed by your plan.
         */
        maxDuration?: number | 'max';
        /**
         * Files to include in bundle.
         */
        includeFiles?: string | string[];
        /**
         * Files to exclude from bundle.
         */
        excludeFiles?: string | string[];
        /**
         * Job service type.
         */
        type: 'job';
        /**
         * Trigger for job services.
         */
        trigger: 'workflow';
      }
    | {
        /**
         * Entry file for the service, relative to the workspace directory.
         */
        entrypoint?: string;
        /**
         * Command to execute the workload, typically for scheduled jobs or workers.
         */
        command?: string;
        /**
         * Root path to the service, relative to the project root. This is used to locate the app manifest.
         */
        root?: string;
        /**
         * Path to the directory containing the service manifest file (package.json, pyproject.toml, etc.). Defaults to "." (project root).
         */
        workspace?: string;
        /**
         * Framework to use.
         */
        framework?: string;
        /**
         * Builder to use, e.g. @vercel/node, @vercel/python.
         */
        builder?: string;
        /**
         * Specific lambda runtime to use, e.g. nodejs24.x, python3.14.
         */
        runtime?: string;
        /**
         * Build command for the service.
         */
        buildCommand?: string;
        /**
         * Install command for the service.
         */
        installCommand?: string;
        /**
         * Command to execute after build is completed but before the deployment outputs are uploaded.
         */
        preDeployCommand?: string;
        /**
         * Memory allocation in MB (128-10240).
         */
        memory?: number;
        /**
         * Max duration in seconds (between 1 and the maximum limit of your plan), or "max" to use the maximum allowed by your plan.
         */
        maxDuration?: number | 'max';
        /**
         * Files to include in bundle.
         */
        includeFiles?: string | string[];
        /**
         * Files to exclude from bundle.
         */
        excludeFiles?: string | string[];
        /**
         * Worker service type.
         */
        type: 'worker';
        /**
         * Topic names consumed by this worker service.
         */
        topics?: string[];
        /**
         * Consumer group name for worker subscription.
         */
        consumer?: string;
      }
  >;
  /**
   * Enables grouping of services. Map of service group name to an array of service names belonging to that group.
   * @private
   */
  experimentalServiceGroups?: Record<string, string[]>;
  /**
   * Map of service name to service configuration.
   * @private
   */
  services?: Record<
    string,
    {
      /**
       * Path to the service root, relative to vercel.json. Required unless `image` is set.
       */
      root?: string;
      /**
       * Framework to use.
       */
      framework?: string;
      /**
       * Specific lambda runtime to use, e.g. nodejs24.x, python3.14.
       */
      runtime?: string;
      /**
       * Entry file for the service, relative to `root`. For a container service, a Dockerfile or Containerfile, optionally followed by `#stage` to build one stage of a multi-stage Dockerfile, such as `Dockerfile#web`.
       */
      entrypoint?: string;
      /**
       * Prebuilt image to run instead of building one, from the Vercel Container Registry, such as `vcr.vercel.com/<team>/<project>/<repository>:<tag>` or `vcr.vercel.com/<team>/<project>/<repository>@sha256:<digest>`. Without a tag or digest, the tag is `latest`. Tags are resolved to a digest on every deploy.
       */
      image?: string;
      /**
       * Command override for container services. Defaults to the image ENTRYPOINT and CMD.
       */
      command?: string | string[];
      /**
       * Pushes this service image built from a Dockerfile to Vercel Container Registry instead of packaging it only with the deployment. Overrides the top-level `publishContainerImages`.
       */
      publishContainerImages?: boolean;
      /**
       * Install command for the service.
       */
      installCommand?: string;
      /**
       * Build command for the service.
       */
      buildCommand?: string;
      /**
       * Service-level dev command override.
       */
      devCommand?: string;
      /**
       * Service-level ignore/build-skip command.
       */
      ignoreCommand?: string;
      /**
       * Service-level output directory when applicable.
       */
      outputDirectory?: string;
      /**
       * Caller-side bindings to other services.
       */
      bindings?: {
        /**
         * Must be "service" for service bindings.
         */
        type: 'service';
        /**
         * Target service name from services.
         */
        service: string;
        /**
         * Generated value shape. Must be "url".
         */
        format: 'url';
        /**
         * Environment variable name that receives the generated URL.
         */
        env: string;
      }[];
      /**
       * An object describing custom options for your Serverless Functions. Each key must be glob pattern that matches the paths of the Serverless Functions you would like to customize (like `api/*.js` or `api/test.js`).
       */
      functions?: Record<
        string,
        {
          /**
           * A glob pattern to match files that should be excluded from your Serverless Function. If you’re using a Community Runtime, the behavior might vary.
           */
          excludeFiles?: string;
          /**
           * A glob pattern to match files that should be included in your Serverless Function. If you’re using a Community Runtime, the behavior might vary.
           */
          includeFiles?: string;
          /**
           * The command used to install dependencies for this Serverless Function instead of the default install. An empty string skips the install. Only supported by the Node.js runtime.
           */
          installCommand?: string;
          /**
           * How long your Serverless Function should be allowed to run on every request in seconds (between 1 and the maximum limit of your plan), or "max" to use the maximum allowed by your plan.
           */
          maxDuration?: number | 'max';
          /**
           * Controls how requests are assigned to instances of this Serverless Function.
           */
          affinity?: {
            mode: 'strict';
          };
          /**
           * The maximum number of requests that one instance of your Serverless Function can process concurrently.
           */
          maxConcurrency?: number;
          /**
           * An integer defining the memory your Serverless Function should be provided with (between 128 and 10240).
           */
          memory?: number;
          /**
           * The npm package name of a Runtime, including its version
           */
          runtime?: string;
          /**
           * An array of regions this Serverless Function should be deployed to.
           */
          regions?: string[];
          /**
           * An array of passive regions this Serverless Function can fail over to during a lambda outage.
           */
          functionFailoverRegions?: string[];
          /**
           * A boolean that defines whether the Function supports cancellation (default: false)
           */
          supportsCancellation?: boolean;
          /**
           * The ID of the perimeter the function runs in.
           */
          perimeter?: string;
          /**
           * An array of triggers for this Serverless Function. Supports queue and schedule triggers.
           */
          triggers?: (
            | {
                /**
                 * Event type pattern this trigger handles
                 */
                type: 'queue/v1beta';
                /**
                 * Name of the queue topic to consume from
                 */
                topic: string;
                /**
                 * Name of the consumer group for this trigger
                 */
                consumer: string;
                /**
                 * Maximum number of delivery attempts
                 */
                maxDeliveries?: number;
                /**
                 * Delay in seconds before retrying failed executions
                 */
                retryAfterSeconds?: number;
                /**
                 * Initial delay in seconds before first execution attempt
                 */
                initialDelaySeconds?: number;
                /**
                 * Maximum number of concurrent executions for this consumer
                 */
                maxConcurrency?: number;
              }
            | {
                /**
                 * Event type pattern this trigger handles
                 */
                type: 'queue/v2beta';
                /**
                 * Name of the queue topic to consume from
                 */
                topic: string;
                /**
                 * Maximum number of delivery attempts
                 */
                maxDeliveries?: number;
                /**
                 * Delay in seconds before retrying failed executions
                 */
                retryAfterSeconds?: number;
                /**
                 * Initial delay in seconds before first execution attempt
                 */
                initialDelaySeconds?: number;
                /**
                 * Maximum number of concurrent executions for this consumer
                 */
                maxConcurrency?: number;
              }
            | {
                /**
                 * Event type pattern this trigger handles
                 */
                type: 'schedule/v1beta';
              }
            | {
                /**
                 * Marks this function as a queue subscriber. Configure topics and delivery options in `subscribers`.
                 */
                type: 'queue/v1';
              }
          )[];
          /**
           * Deprecated alias of `triggers`. Cannot be set together with `triggers`.
           */
          experimentalTriggers?: (
            | {
                /**
                 * Event type pattern this trigger handles
                 */
                type: 'queue/v1beta';
                /**
                 * Name of the queue topic to consume from
                 */
                topic: string;
                /**
                 * Name of the consumer group for this trigger
                 */
                consumer: string;
                /**
                 * Maximum number of delivery attempts
                 */
                maxDeliveries?: number;
                /**
                 * Delay in seconds before retrying failed executions
                 */
                retryAfterSeconds?: number;
                /**
                 * Initial delay in seconds before first execution attempt
                 */
                initialDelaySeconds?: number;
                /**
                 * Maximum number of concurrent executions for this consumer
                 */
                maxConcurrency?: number;
              }
            | {
                /**
                 * Event type pattern this trigger handles
                 */
                type: 'queue/v2beta';
                /**
                 * Name of the queue topic to consume from
                 */
                topic: string;
                /**
                 * Maximum number of delivery attempts
                 */
                maxDeliveries?: number;
                /**
                 * Delay in seconds before retrying failed executions
                 */
                retryAfterSeconds?: number;
                /**
                 * Initial delay in seconds before first execution attempt
                 */
                initialDelaySeconds?: number;
                /**
                 * Maximum number of concurrent executions for this consumer
                 */
                maxConcurrency?: number;
              }
            | {
                /**
                 * Event type pattern this trigger handles
                 */
                type: 'schedule/v1beta';
              }
            | {
                /**
                 * Marks this function as a queue subscriber. Configure topics and delivery options in `subscribers`.
                 */
                type: 'queue/v1';
              }
          )[];
        }
      >;
      /**
       * Routing Middleware for this service only. Runs after the top-level `proxy`.
       */
      proxy?: {
        /**
         * The path to the Routing Middleware entrypoint relative to `root` (`.js`, `.ts`, or `.py`), or a Python module entrypoint in the form `path.to.module:attribute`.
         */
        entrypoint: string;
        /**
         * A path matcher or array of path matchers that selects requests for the proxy.
         */
        matcher?: string | string[];
      };
      /**
       * A list of header definitions.
       */
      headers?: {
        /**
         * A pattern that matches each incoming pathname (excluding querystring)
         */
        source: string;
        /**
         * An array of key/value pairs representing each response header.
         */
        headers: {
          key: string;
          value: string;
        }[];
        /**
         * An array of requirements that are needed to match
         */
        has?: (
          | {
              /**
               * The type of request element to check
               */
              type: 'host';
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
          | {
              /**
               * The type of request element to check
               */
              type: 'header' | 'cookie' | 'query';
              /**
               * The name of the element contained in the particular type
               */
              key: string;
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value?:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
        )[];
        /**
         * An array of requirements that are needed to match
         */
        missing?: (
          | {
              /**
               * The type of request element to check
               */
              type: 'host';
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
          | {
              /**
               * The type of request element to check
               */
              type: 'header' | 'cookie' | 'query';
              /**
               * The name of the element contained in the particular type
               */
              key: string;
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value?:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
        )[];
      }[];
      /**
       * A list of redirect definitions.
       */
      redirects?: {
        /**
         * A pattern that matches each incoming pathname (excluding querystring) or a full URL including domain.
         */
        source: string;
        /**
         * A location destination defined as an absolute pathname or external URL.
         */
        destination: string;
        /**
         * A boolean to toggle between permanent and temporary redirect. When `true`, the status code is `308`. When `false` the status code is `307`.
         */
        permanent?: boolean;
        /**
         * An optional integer to define the status code of the redirect.
         * @private
         */
        statusCode?: number;
        /**
         * An array of requirements that are needed to match
         */
        has?: (
          | {
              /**
               * The type of request element to check
               */
              type: 'host';
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
          | {
              /**
               * The type of request element to check
               */
              type: 'header' | 'cookie' | 'query';
              /**
               * The name of the element contained in the particular type
               */
              key: string;
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value?:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
        )[];
        /**
         * An array of requirements that are needed to match
         */
        missing?: (
          | {
              /**
               * The type of request element to check
               */
              type: 'host';
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
          | {
              /**
               * The type of request element to check
               */
              type: 'header' | 'cookie' | 'query';
              /**
               * The name of the element contained in the particular type
               */
              key: string;
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value?:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
        )[];
        /**
         * An array of environment variable names that should be replaced at runtime in the destination
         */
        env?: string[];
      }[];
      /**
       * A list of rewrite definitions.
       */
      rewrites?: {
        /**
         * A pattern that matches each incoming pathname (excluding querystring).
         */
        source: string;
        /**
         * An absolute pathname to an existing resource, an external URL, or a service-targeted destination object.
         */
        destination:
          | string
          | {
              /**
               * Optional explicit format marker. The destination shape is identified by the `service` property, so `type` is no longer required. When present it must be `service`.
               */
              type?: 'service';
              /**
               * A service name identifier.
               */
              service: string;
              /**
               * Routing-only path used to select a route inside the target service. It does not mutate the URL observed by user code.
               */
              path?: string;
            };
        /**
         * A list of request path transforms using path-to-regexp parameters.
         */
        transforms?: {
          /**
           * The request path to expose to the target runtime
           */
          type: 'request.path';
          /**
           * Replace the runtime-visible request path
           */
          op: 'set';
          /**
           * An origin-form request path. Route parameters use path-to-regexp syntax such as `/:path*`.
           */
          args: string;
          /**
           * An array of environment variable names that should be replaced at runtime in the args value
           */
          env?: string[];
          /**
           * Keep an earlier runtime-visible request path when one is already set
           */
          fallback?: boolean;
        }[];
        /**
         * An array of requirements that are needed to match
         */
        has?: (
          | {
              /**
               * The type of request element to check
               */
              type: 'host';
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
          | {
              /**
               * The type of request element to check
               */
              type: 'header' | 'cookie' | 'query';
              /**
               * The name of the element contained in the particular type
               */
              key: string;
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value?:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
        )[];
        /**
         * An array of requirements that are needed to match
         */
        missing?: (
          | {
              /**
               * The type of request element to check
               */
              type: 'host';
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
          | {
              /**
               * The type of request element to check
               */
              type: 'header' | 'cookie' | 'query';
              /**
               * The name of the element contained in the particular type
               */
              key: string;
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value?:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
        )[];
        /**
         * An optional integer to override the status code of the response.
         */
        statusCode?: number;
        /**
         * An array of environment variable names that should be replaced at runtime in the destination
         */
        env?: string[];
        /**
         * When set to true (default), external rewrites will respect the Cache-Control header from the origin. When false, caching is disabled for this rewrite.
         */
        respectOriginCacheControl?: boolean;
      }[];
      /**
       * A list of routes objects used to rewrite paths to point towards other internal or external paths
       */
      routes?: (
        | {
            src?: string;
            source?: string;
            dest?: string;
            destination?:
              | string
              | {
                  /**
                   * Optional explicit format marker. The destination shape is identified by the `service` property, so `type` is no longer required. When present it must be `service`.
                   */
                  type?: 'service';
                  /**
                   * A service name identifier.
                   */
                  service: string;
                  /**
                   * Routing-only path used to select a route inside the target service. It does not mutate the URL observed by user code.
                   */
                  path?: string;
                };
            headers?: Record<string, string>;
            methods?: string[];
            caseSensitive?: boolean;
            /**
             * @deprecated
             */
            important?: boolean;
            user?: boolean;
            continue?: boolean;
            /**
             * @deprecated
             */
            override?: boolean;
            check?: boolean;
            isInternal?: boolean;
            status?: number;
            statusCode?: number;
            locale?: {
              redirect?: Record<string, string>;
              value?: string;
              path?: string;
              cookie?: string;
              default?: string;
            };
            middleware?: number;
            middlewarePath?: string;
            middlewareRawSrc?: string[];
            /**
             * An array of requirements that are needed to match
             */
            has?: (
              | {
                  /**
                   * The type of request element to check
                   */
                  type: 'host';
                  /**
                   * A value to match against. Can be a string (regex) or a condition operation object
                   */
                  value:
                    | string
                    | {
                        /**
                         * Equal to
                         */
                        eq?: string | number;
                        /**
                         * Not equal
                         */
                        neq?: string;
                        /**
                         * In array
                         */
                        inc?: string[];
                        /**
                         * Not in array
                         */
                        ninc?: string[];
                        /**
                         * Starts with
                         */
                        pre?: string;
                        /**
                         * Ends with
                         */
                        suf?: string;
                        /**
                         * Regex
                         */
                        re?: string;
                        /**
                         * Greater than
                         */
                        gt?: number;
                        /**
                         * Greater than or equal to
                         */
                        gte?: number;
                        /**
                         * Less than
                         */
                        lt?: number;
                        /**
                         * Less than or equal to
                         */
                        lte?: number;
                      };
                }
              | {
                  /**
                   * The type of request element to check
                   */
                  type: 'header' | 'cookie' | 'query';
                  /**
                   * The name of the element contained in the particular type
                   */
                  key: string;
                  /**
                   * A value to match against. Can be a string (regex) or a condition operation object
                   */
                  value?:
                    | string
                    | {
                        /**
                         * Equal to
                         */
                        eq?: string | number;
                        /**
                         * Not equal
                         */
                        neq?: string;
                        /**
                         * In array
                         */
                        inc?: string[];
                        /**
                         * Not in array
                         */
                        ninc?: string[];
                        /**
                         * Starts with
                         */
                        pre?: string;
                        /**
                         * Ends with
                         */
                        suf?: string;
                        /**
                         * Regex
                         */
                        re?: string;
                        /**
                         * Greater than
                         */
                        gt?: number;
                        /**
                         * Greater than or equal to
                         */
                        gte?: number;
                        /**
                         * Less than
                         */
                        lt?: number;
                        /**
                         * Less than or equal to
                         */
                        lte?: number;
                      };
                }
            )[];
            /**
             * An array of requirements that are needed to match
             */
            missing?: (
              | {
                  /**
                   * The type of request element to check
                   */
                  type: 'host';
                  /**
                   * A value to match against. Can be a string (regex) or a condition operation object
                   */
                  value:
                    | string
                    | {
                        /**
                         * Equal to
                         */
                        eq?: string | number;
                        /**
                         * Not equal
                         */
                        neq?: string;
                        /**
                         * In array
                         */
                        inc?: string[];
                        /**
                         * Not in array
                         */
                        ninc?: string[];
                        /**
                         * Starts with
                         */
                        pre?: string;
                        /**
                         * Ends with
                         */
                        suf?: string;
                        /**
                         * Regex
                         */
                        re?: string;
                        /**
                         * Greater than
                         */
                        gt?: number;
                        /**
                         * Greater than or equal to
                         */
                        gte?: number;
                        /**
                         * Less than
                         */
                        lt?: number;
                        /**
                         * Less than or equal to
                         */
                        lte?: number;
                      };
                }
              | {
                  /**
                   * The type of request element to check
                   */
                  type: 'header' | 'cookie' | 'query';
                  /**
                   * The name of the element contained in the particular type
                   */
                  key: string;
                  /**
                   * A value to match against. Can be a string (regex) or a condition operation object
                   */
                  value?:
                    | string
                    | {
                        /**
                         * Equal to
                         */
                        eq?: string | number;
                        /**
                         * Not equal
                         */
                        neq?: string;
                        /**
                         * In array
                         */
                        inc?: string[];
                        /**
                         * Not in array
                         */
                        ninc?: string[];
                        /**
                         * Starts with
                         */
                        pre?: string;
                        /**
                         * Ends with
                         */
                        suf?: string;
                        /**
                         * Regex
                         */
                        re?: string;
                        /**
                         * Greater than
                         */
                        gt?: number;
                        /**
                         * Greater than or equal to
                         */
                        gte?: number;
                        /**
                         * Less than
                         */
                        lt?: number;
                        /**
                         * Less than or equal to
                         */
                        lte?: number;
                      };
                }
            )[];
            /**
             * Mitigation action to take on a route
             */
            mitigate?: {
              /**
               * The mitigation action to take
               */
              action: 'challenge' | 'deny';
            };
            /**
             * A list of transform rules to adjust a request path, request query parameters, or request/response headers
             */
            transforms?: {
              /**
               * The scope of the transform to apply
               */
              type:
                | 'request.headers'
                | 'request.query'
                | 'response.headers'
                | 'request.path';
              /**
               * The operation to perform on the target
               */
              op: 'append' | 'set' | 'delete';
              /**
               * The target of the transform
               */
              target?: {
                /**
                 * A value to match against. Can be a string or a condition operation object (without regex support)
                 */
                key:
                  | string
                  | {
                      /**
                       * Equal to
                       */
                      eq?: string | number;
                      /**
                       * Not equal
                       */
                      neq?: string;
                      /**
                       * In array
                       */
                      inc?: string[];
                      /**
                       * Not in array
                       */
                      ninc?: string[];
                      /**
                       * Starts with
                       */
                      pre?: string;
                      /**
                       * Ends with
                       */
                      suf?: string;
                      /**
                       * Greater than
                       */
                      gt?: number;
                      /**
                       * Greater than or equal to
                       */
                      gte?: number;
                      /**
                       * Less than
                       */
                      lt?: number;
                      /**
                       * Less than or equal to
                       */
                      lte?: number;
                    };
              };
              /**
               * The arguments to the operation
               */
              args?: string | string[];
              /**
               * An array of environment variable names that should be replaced at runtime in the args value
               */
              env?: string[];
              /**
               * Keep an earlier runtime-visible request path when one is already set
               */
              fallback?: boolean;
            }[];
            /**
             * An array of environment variable names that should be replaced at runtime in the destination or headers
             */
            env?: string[];
            /**
             * When set to true (default), external rewrites will respect the Cache-Control header from the origin. When false, caching is disabled for this rewrite.
             */
            respectOriginCacheControl?: boolean;
          }
        | {
            handle:
              | 'error'
              | 'filesystem'
              | 'hit'
              | 'miss'
              | 'resource'
              | 'rewrite';
          }
      )[];
      /**
       * When set to `true`, all HTML files and Serverless Functions will have their extension removed. When visiting a path that ends with the extension, a 308 response will redirect the client to the extensionless path.
       */
      cleanUrls?: boolean;
      /**
       * When `false`, visiting a path that ends with a forward slash will respond with a `308` status code and redirect to the path without the trailing slash.
       */
      trailingSlash?: boolean;
    }
  >;
  /**
   * Deprecated alias for services. Map of service name to service configuration.
   * @deprecated
   * @private
   */
  experimentalServicesV2?: Record<
    string,
    {
      /**
       * Path to the service root, relative to vercel.json. Required unless `image` is set.
       */
      root?: string;
      /**
       * Framework to use.
       */
      framework?: string;
      /**
       * Specific lambda runtime to use, e.g. nodejs24.x, python3.14.
       */
      runtime?: string;
      /**
       * Entry file for the service, relative to `root`. For a container service, a Dockerfile or Containerfile, optionally followed by `#stage` to build one stage of a multi-stage Dockerfile, such as `Dockerfile#web`.
       */
      entrypoint?: string;
      /**
       * Prebuilt image to run instead of building one, from the Vercel Container Registry, such as `vcr.vercel.com/<team>/<project>/<repository>:<tag>` or `vcr.vercel.com/<team>/<project>/<repository>@sha256:<digest>`. Without a tag or digest, the tag is `latest`. Tags are resolved to a digest on every deploy.
       */
      image?: string;
      /**
       * Command override for container services. Defaults to the image ENTRYPOINT and CMD.
       */
      command?: string | string[];
      /**
       * Pushes this service image built from a Dockerfile to Vercel Container Registry instead of packaging it only with the deployment. Overrides the top-level `publishContainerImages`.
       */
      publishContainerImages?: boolean;
      /**
       * Install command for the service.
       */
      installCommand?: string;
      /**
       * Build command for the service.
       */
      buildCommand?: string;
      /**
       * Service-level dev command override.
       */
      devCommand?: string;
      /**
       * Service-level ignore/build-skip command.
       */
      ignoreCommand?: string;
      /**
       * Service-level output directory when applicable.
       */
      outputDirectory?: string;
      /**
       * Caller-side bindings to other services.
       */
      bindings?: {
        /**
         * Must be "service" for service bindings.
         */
        type: 'service';
        /**
         * Target service name from services.
         */
        service: string;
        /**
         * Generated value shape. Must be "url".
         */
        format: 'url';
        /**
         * Environment variable name that receives the generated URL.
         */
        env: string;
      }[];
      /**
       * An object describing custom options for your Serverless Functions. Each key must be glob pattern that matches the paths of the Serverless Functions you would like to customize (like `api/*.js` or `api/test.js`).
       */
      functions?: Record<
        string,
        {
          /**
           * A glob pattern to match files that should be excluded from your Serverless Function. If you’re using a Community Runtime, the behavior might vary.
           */
          excludeFiles?: string;
          /**
           * A glob pattern to match files that should be included in your Serverless Function. If you’re using a Community Runtime, the behavior might vary.
           */
          includeFiles?: string;
          /**
           * The command used to install dependencies for this Serverless Function instead of the default install. An empty string skips the install. Only supported by the Node.js runtime.
           */
          installCommand?: string;
          /**
           * How long your Serverless Function should be allowed to run on every request in seconds (between 1 and the maximum limit of your plan), or "max" to use the maximum allowed by your plan.
           */
          maxDuration?: number | 'max';
          /**
           * Controls how requests are assigned to instances of this Serverless Function.
           */
          affinity?: {
            mode: 'strict';
          };
          /**
           * The maximum number of requests that one instance of your Serverless Function can process concurrently.
           */
          maxConcurrency?: number;
          /**
           * An integer defining the memory your Serverless Function should be provided with (between 128 and 10240).
           */
          memory?: number;
          /**
           * The npm package name of a Runtime, including its version
           */
          runtime?: string;
          /**
           * An array of regions this Serverless Function should be deployed to.
           */
          regions?: string[];
          /**
           * An array of passive regions this Serverless Function can fail over to during a lambda outage.
           */
          functionFailoverRegions?: string[];
          /**
           * A boolean that defines whether the Function supports cancellation (default: false)
           */
          supportsCancellation?: boolean;
          /**
           * The ID of the perimeter the function runs in.
           */
          perimeter?: string;
          /**
           * An array of triggers for this Serverless Function. Supports queue and schedule triggers.
           */
          triggers?: (
            | {
                /**
                 * Event type pattern this trigger handles
                 */
                type: 'queue/v1beta';
                /**
                 * Name of the queue topic to consume from
                 */
                topic: string;
                /**
                 * Name of the consumer group for this trigger
                 */
                consumer: string;
                /**
                 * Maximum number of delivery attempts
                 */
                maxDeliveries?: number;
                /**
                 * Delay in seconds before retrying failed executions
                 */
                retryAfterSeconds?: number;
                /**
                 * Initial delay in seconds before first execution attempt
                 */
                initialDelaySeconds?: number;
                /**
                 * Maximum number of concurrent executions for this consumer
                 */
                maxConcurrency?: number;
              }
            | {
                /**
                 * Event type pattern this trigger handles
                 */
                type: 'queue/v2beta';
                /**
                 * Name of the queue topic to consume from
                 */
                topic: string;
                /**
                 * Maximum number of delivery attempts
                 */
                maxDeliveries?: number;
                /**
                 * Delay in seconds before retrying failed executions
                 */
                retryAfterSeconds?: number;
                /**
                 * Initial delay in seconds before first execution attempt
                 */
                initialDelaySeconds?: number;
                /**
                 * Maximum number of concurrent executions for this consumer
                 */
                maxConcurrency?: number;
              }
            | {
                /**
                 * Event type pattern this trigger handles
                 */
                type: 'schedule/v1beta';
              }
            | {
                /**
                 * Marks this function as a queue subscriber. Configure topics and delivery options in `subscribers`.
                 */
                type: 'queue/v1';
              }
          )[];
          /**
           * Deprecated alias of `triggers`. Cannot be set together with `triggers`.
           */
          experimentalTriggers?: (
            | {
                /**
                 * Event type pattern this trigger handles
                 */
                type: 'queue/v1beta';
                /**
                 * Name of the queue topic to consume from
                 */
                topic: string;
                /**
                 * Name of the consumer group for this trigger
                 */
                consumer: string;
                /**
                 * Maximum number of delivery attempts
                 */
                maxDeliveries?: number;
                /**
                 * Delay in seconds before retrying failed executions
                 */
                retryAfterSeconds?: number;
                /**
                 * Initial delay in seconds before first execution attempt
                 */
                initialDelaySeconds?: number;
                /**
                 * Maximum number of concurrent executions for this consumer
                 */
                maxConcurrency?: number;
              }
            | {
                /**
                 * Event type pattern this trigger handles
                 */
                type: 'queue/v2beta';
                /**
                 * Name of the queue topic to consume from
                 */
                topic: string;
                /**
                 * Maximum number of delivery attempts
                 */
                maxDeliveries?: number;
                /**
                 * Delay in seconds before retrying failed executions
                 */
                retryAfterSeconds?: number;
                /**
                 * Initial delay in seconds before first execution attempt
                 */
                initialDelaySeconds?: number;
                /**
                 * Maximum number of concurrent executions for this consumer
                 */
                maxConcurrency?: number;
              }
            | {
                /**
                 * Event type pattern this trigger handles
                 */
                type: 'schedule/v1beta';
              }
            | {
                /**
                 * Marks this function as a queue subscriber. Configure topics and delivery options in `subscribers`.
                 */
                type: 'queue/v1';
              }
          )[];
        }
      >;
      /**
       * Routing Middleware for this service only. Runs after the top-level `proxy`.
       */
      proxy?: {
        /**
         * The path to the Routing Middleware entrypoint relative to `root` (`.js`, `.ts`, or `.py`), or a Python module entrypoint in the form `path.to.module:attribute`.
         */
        entrypoint: string;
        /**
         * A path matcher or array of path matchers that selects requests for the proxy.
         */
        matcher?: string | string[];
      };
      /**
       * A list of header definitions.
       */
      headers?: {
        /**
         * A pattern that matches each incoming pathname (excluding querystring)
         */
        source: string;
        /**
         * An array of key/value pairs representing each response header.
         */
        headers: {
          key: string;
          value: string;
        }[];
        /**
         * An array of requirements that are needed to match
         */
        has?: (
          | {
              /**
               * The type of request element to check
               */
              type: 'host';
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
          | {
              /**
               * The type of request element to check
               */
              type: 'header' | 'cookie' | 'query';
              /**
               * The name of the element contained in the particular type
               */
              key: string;
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value?:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
        )[];
        /**
         * An array of requirements that are needed to match
         */
        missing?: (
          | {
              /**
               * The type of request element to check
               */
              type: 'host';
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
          | {
              /**
               * The type of request element to check
               */
              type: 'header' | 'cookie' | 'query';
              /**
               * The name of the element contained in the particular type
               */
              key: string;
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value?:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
        )[];
      }[];
      /**
       * A list of redirect definitions.
       */
      redirects?: {
        /**
         * A pattern that matches each incoming pathname (excluding querystring) or a full URL including domain.
         */
        source: string;
        /**
         * A location destination defined as an absolute pathname or external URL.
         */
        destination: string;
        /**
         * A boolean to toggle between permanent and temporary redirect. When `true`, the status code is `308`. When `false` the status code is `307`.
         */
        permanent?: boolean;
        /**
         * An optional integer to define the status code of the redirect.
         * @private
         */
        statusCode?: number;
        /**
         * An array of requirements that are needed to match
         */
        has?: (
          | {
              /**
               * The type of request element to check
               */
              type: 'host';
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
          | {
              /**
               * The type of request element to check
               */
              type: 'header' | 'cookie' | 'query';
              /**
               * The name of the element contained in the particular type
               */
              key: string;
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value?:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
        )[];
        /**
         * An array of requirements that are needed to match
         */
        missing?: (
          | {
              /**
               * The type of request element to check
               */
              type: 'host';
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
          | {
              /**
               * The type of request element to check
               */
              type: 'header' | 'cookie' | 'query';
              /**
               * The name of the element contained in the particular type
               */
              key: string;
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value?:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
        )[];
        /**
         * An array of environment variable names that should be replaced at runtime in the destination
         */
        env?: string[];
      }[];
      /**
       * A list of rewrite definitions.
       */
      rewrites?: {
        /**
         * A pattern that matches each incoming pathname (excluding querystring).
         */
        source: string;
        /**
         * An absolute pathname to an existing resource, an external URL, or a service-targeted destination object.
         */
        destination:
          | string
          | {
              /**
               * Optional explicit format marker. The destination shape is identified by the `service` property, so `type` is no longer required. When present it must be `service`.
               */
              type?: 'service';
              /**
               * A service name identifier.
               */
              service: string;
              /**
               * Routing-only path used to select a route inside the target service. It does not mutate the URL observed by user code.
               */
              path?: string;
            };
        /**
         * A list of request path transforms using path-to-regexp parameters.
         */
        transforms?: {
          /**
           * The request path to expose to the target runtime
           */
          type: 'request.path';
          /**
           * Replace the runtime-visible request path
           */
          op: 'set';
          /**
           * An origin-form request path. Route parameters use path-to-regexp syntax such as `/:path*`.
           */
          args: string;
          /**
           * An array of environment variable names that should be replaced at runtime in the args value
           */
          env?: string[];
          /**
           * Keep an earlier runtime-visible request path when one is already set
           */
          fallback?: boolean;
        }[];
        /**
         * An array of requirements that are needed to match
         */
        has?: (
          | {
              /**
               * The type of request element to check
               */
              type: 'host';
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
          | {
              /**
               * The type of request element to check
               */
              type: 'header' | 'cookie' | 'query';
              /**
               * The name of the element contained in the particular type
               */
              key: string;
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value?:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
        )[];
        /**
         * An array of requirements that are needed to match
         */
        missing?: (
          | {
              /**
               * The type of request element to check
               */
              type: 'host';
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
          | {
              /**
               * The type of request element to check
               */
              type: 'header' | 'cookie' | 'query';
              /**
               * The name of the element contained in the particular type
               */
              key: string;
              /**
               * A value to match against. Can be a string (regex) or a condition operation object
               */
              value?:
                | string
                | {
                    /**
                     * Equal to
                     */
                    eq?: string | number;
                    /**
                     * Not equal
                     */
                    neq?: string;
                    /**
                     * In array
                     */
                    inc?: string[];
                    /**
                     * Not in array
                     */
                    ninc?: string[];
                    /**
                     * Starts with
                     */
                    pre?: string;
                    /**
                     * Ends with
                     */
                    suf?: string;
                    /**
                     * Regex
                     */
                    re?: string;
                    /**
                     * Greater than
                     */
                    gt?: number;
                    /**
                     * Greater than or equal to
                     */
                    gte?: number;
                    /**
                     * Less than
                     */
                    lt?: number;
                    /**
                     * Less than or equal to
                     */
                    lte?: number;
                  };
            }
        )[];
        /**
         * An optional integer to override the status code of the response.
         */
        statusCode?: number;
        /**
         * An array of environment variable names that should be replaced at runtime in the destination
         */
        env?: string[];
        /**
         * When set to true (default), external rewrites will respect the Cache-Control header from the origin. When false, caching is disabled for this rewrite.
         */
        respectOriginCacheControl?: boolean;
      }[];
      /**
       * A list of routes objects used to rewrite paths to point towards other internal or external paths
       */
      routes?: (
        | {
            src?: string;
            source?: string;
            dest?: string;
            destination?:
              | string
              | {
                  /**
                   * Optional explicit format marker. The destination shape is identified by the `service` property, so `type` is no longer required. When present it must be `service`.
                   */
                  type?: 'service';
                  /**
                   * A service name identifier.
                   */
                  service: string;
                  /**
                   * Routing-only path used to select a route inside the target service. It does not mutate the URL observed by user code.
                   */
                  path?: string;
                };
            headers?: Record<string, string>;
            methods?: string[];
            caseSensitive?: boolean;
            /**
             * @deprecated
             */
            important?: boolean;
            user?: boolean;
            continue?: boolean;
            /**
             * @deprecated
             */
            override?: boolean;
            check?: boolean;
            isInternal?: boolean;
            status?: number;
            statusCode?: number;
            locale?: {
              redirect?: Record<string, string>;
              value?: string;
              path?: string;
              cookie?: string;
              default?: string;
            };
            middleware?: number;
            middlewarePath?: string;
            middlewareRawSrc?: string[];
            /**
             * An array of requirements that are needed to match
             */
            has?: (
              | {
                  /**
                   * The type of request element to check
                   */
                  type: 'host';
                  /**
                   * A value to match against. Can be a string (regex) or a condition operation object
                   */
                  value:
                    | string
                    | {
                        /**
                         * Equal to
                         */
                        eq?: string | number;
                        /**
                         * Not equal
                         */
                        neq?: string;
                        /**
                         * In array
                         */
                        inc?: string[];
                        /**
                         * Not in array
                         */
                        ninc?: string[];
                        /**
                         * Starts with
                         */
                        pre?: string;
                        /**
                         * Ends with
                         */
                        suf?: string;
                        /**
                         * Regex
                         */
                        re?: string;
                        /**
                         * Greater than
                         */
                        gt?: number;
                        /**
                         * Greater than or equal to
                         */
                        gte?: number;
                        /**
                         * Less than
                         */
                        lt?: number;
                        /**
                         * Less than or equal to
                         */
                        lte?: number;
                      };
                }
              | {
                  /**
                   * The type of request element to check
                   */
                  type: 'header' | 'cookie' | 'query';
                  /**
                   * The name of the element contained in the particular type
                   */
                  key: string;
                  /**
                   * A value to match against. Can be a string (regex) or a condition operation object
                   */
                  value?:
                    | string
                    | {
                        /**
                         * Equal to
                         */
                        eq?: string | number;
                        /**
                         * Not equal
                         */
                        neq?: string;
                        /**
                         * In array
                         */
                        inc?: string[];
                        /**
                         * Not in array
                         */
                        ninc?: string[];
                        /**
                         * Starts with
                         */
                        pre?: string;
                        /**
                         * Ends with
                         */
                        suf?: string;
                        /**
                         * Regex
                         */
                        re?: string;
                        /**
                         * Greater than
                         */
                        gt?: number;
                        /**
                         * Greater than or equal to
                         */
                        gte?: number;
                        /**
                         * Less than
                         */
                        lt?: number;
                        /**
                         * Less than or equal to
                         */
                        lte?: number;
                      };
                }
            )[];
            /**
             * An array of requirements that are needed to match
             */
            missing?: (
              | {
                  /**
                   * The type of request element to check
                   */
                  type: 'host';
                  /**
                   * A value to match against. Can be a string (regex) or a condition operation object
                   */
                  value:
                    | string
                    | {
                        /**
                         * Equal to
                         */
                        eq?: string | number;
                        /**
                         * Not equal
                         */
                        neq?: string;
                        /**
                         * In array
                         */
                        inc?: string[];
                        /**
                         * Not in array
                         */
                        ninc?: string[];
                        /**
                         * Starts with
                         */
                        pre?: string;
                        /**
                         * Ends with
                         */
                        suf?: string;
                        /**
                         * Regex
                         */
                        re?: string;
                        /**
                         * Greater than
                         */
                        gt?: number;
                        /**
                         * Greater than or equal to
                         */
                        gte?: number;
                        /**
                         * Less than
                         */
                        lt?: number;
                        /**
                         * Less than or equal to
                         */
                        lte?: number;
                      };
                }
              | {
                  /**
                   * The type of request element to check
                   */
                  type: 'header' | 'cookie' | 'query';
                  /**
                   * The name of the element contained in the particular type
                   */
                  key: string;
                  /**
                   * A value to match against. Can be a string (regex) or a condition operation object
                   */
                  value?:
                    | string
                    | {
                        /**
                         * Equal to
                         */
                        eq?: string | number;
                        /**
                         * Not equal
                         */
                        neq?: string;
                        /**
                         * In array
                         */
                        inc?: string[];
                        /**
                         * Not in array
                         */
                        ninc?: string[];
                        /**
                         * Starts with
                         */
                        pre?: string;
                        /**
                         * Ends with
                         */
                        suf?: string;
                        /**
                         * Regex
                         */
                        re?: string;
                        /**
                         * Greater than
                         */
                        gt?: number;
                        /**
                         * Greater than or equal to
                         */
                        gte?: number;
                        /**
                         * Less than
                         */
                        lt?: number;
                        /**
                         * Less than or equal to
                         */
                        lte?: number;
                      };
                }
            )[];
            /**
             * Mitigation action to take on a route
             */
            mitigate?: {
              /**
               * The mitigation action to take
               */
              action: 'challenge' | 'deny';
            };
            /**
             * A list of transform rules to adjust a request path, request query parameters, or request/response headers
             */
            transforms?: {
              /**
               * The scope of the transform to apply
               */
              type:
                | 'request.headers'
                | 'request.query'
                | 'response.headers'
                | 'request.path';
              /**
               * The operation to perform on the target
               */
              op: 'append' | 'set' | 'delete';
              /**
               * The target of the transform
               */
              target?: {
                /**
                 * A value to match against. Can be a string or a condition operation object (without regex support)
                 */
                key:
                  | string
                  | {
                      /**
                       * Equal to
                       */
                      eq?: string | number;
                      /**
                       * Not equal
                       */
                      neq?: string;
                      /**
                       * In array
                       */
                      inc?: string[];
                      /**
                       * Not in array
                       */
                      ninc?: string[];
                      /**
                       * Starts with
                       */
                      pre?: string;
                      /**
                       * Ends with
                       */
                      suf?: string;
                      /**
                       * Greater than
                       */
                      gt?: number;
                      /**
                       * Greater than or equal to
                       */
                      gte?: number;
                      /**
                       * Less than
                       */
                      lt?: number;
                      /**
                       * Less than or equal to
                       */
                      lte?: number;
                    };
              };
              /**
               * The arguments to the operation
               */
              args?: string | string[];
              /**
               * An array of environment variable names that should be replaced at runtime in the args value
               */
              env?: string[];
              /**
               * Keep an earlier runtime-visible request path when one is already set
               */
              fallback?: boolean;
            }[];
            /**
             * An array of environment variable names that should be replaced at runtime in the destination or headers
             */
            env?: string[];
            /**
             * When set to true (default), external rewrites will respect the Cache-Control header from the origin. When false, caching is disabled for this rewrite.
             */
            respectOriginCacheControl?: boolean;
          }
        | {
            handle:
              | 'error'
              | 'filesystem'
              | 'hit'
              | 'miss'
              | 'resource'
              | 'rewrite';
          }
      )[];
      /**
       * When set to `true`, all HTML files and Serverless Functions will have their extension removed. When visiting a path that ends with the extension, a 308 response will redirect the client to the extensionless path.
       */
      cleanUrls?: boolean;
      /**
       * When `false`, visiting a path that ends with a forward slash will respond with a `308` status code and redirect to the path without the trailing slash.
       */
      trailingSlash?: boolean;
    }
  >;
  /**
   * Map of daemon name to daemon configuration. Daemons are long-running containers without ingress.
   * @private
   */
  daemons?: Record<
    string,
    {
      /**
       * Path to the daemon root, relative to vercel.json. Required unless `image` is set.
       */
      root?: string;
      /**
       * What to build into the daemon image, relative to `root`. A Dockerfile or Containerfile, including suffixed names such as Dockerfile.worker, optionally followed by `#stage` to build one stage of a multi-stage Dockerfile, such as `Dockerfile#worker`. Required unless `image` is set.
       */
      entrypoint?: string;
      /**
       * Prebuilt image to run instead of building one, from the Vercel Container Registry, such as `vcr.vercel.com/<team>/<project>/<repository>:<tag>` or `vcr.vercel.com/<team>/<project>/<repository>@sha256:<digest>`. Without a tag or digest, the tag is `latest`. Tags are resolved to a digest on every deploy.
       */
      image?: string;
      /**
       * Arguments to run in the container. Defaults to the image ENTRYPOINT and CMD.
       */
      command?: string[];
      /**
       * Per-region instance counts.
       */
      instances?: Record<string, number>;
      /**
       * Deprecated. Use `instances`. Ignored when `instances` is set.
       * @deprecated
       */
      replicas?: Record<string, number>;
      /**
       * Resource requests.
       */
      resources?: {
        requests: {
          memory: '1Gi' | '2Gi' | '4Gi' | '8Gi';
        };
      };
      /**
       * Kubernetes-style termination grace period in seconds. Defaults to 30; maximum 3600 (1 hour).
       */
      terminationGracePeriodSeconds?: number;
      /**
       * Optional liveness HTTP probe. When omitted, liveness is inferred from process uptime only.
       */
      livenessProbe?: {
        /**
         * HTTP request details for the probe.
         */
        httpGet: {
          /**
           * Path to access on the HTTP server.
           */
          path?: string;
          /**
           * Port to access on the container.
           */
          port: number;
          /**
           * Host name to connect to.
           */
          host?: string;
          /**
           * Scheme used for the probe request.
           */
          scheme?: 'HTTP' | 'HTTPS';
          /**
           * Optional HTTP headers for the request.
           */
          httpHeaders?: {
            /**
             * HTTP header name.
             */
            name: string;
            /**
             * HTTP header value.
             */
            value: string;
          }[];
        };
        /**
         * Number of seconds after container start before probing.
         */
        initialDelaySeconds?: number;
        /**
         * How often to perform the probe in seconds.
         */
        periodSeconds?: number;
        /**
         * Probe timeout in seconds.
         */
        timeoutSeconds?: number;
        /**
         * Minimum consecutive successes after failure.
         */
        successThreshold?: number;
        /**
         * Minimum consecutive failures to consider probe failed.
         */
        failureThreshold?: number;
      };
      /**
       * Bindings to services in the same deployment.
       */
      bindings?: {
        /**
         * Must be "service" for service bindings.
         */
        type: 'service';
        /**
         * Target service name from services.
         */
        service: string;
        /**
         * Generated value shape. Must be "url".
         */
        format: 'url';
        /**
         * Environment variable name that receives the generated URL.
         */
        env: string;
      }[];
    }
  >;
  /**
   * Queue subscribers for this deployment, keyed by consumer group name or `function:<functions key>`.
   * @private
   */
  subscribers?: Record<
    string,
    {
      /**
       * Build-output function path to invoke for each message. Mutually exclusive with `entrypoint`.
       */
      function?: string;
      /**
       * Service that owns `function`, from `services`. When set, `function` is the path within that service. Only valid with `function`.
       */
      service?: string;
      /**
       * Entrypoint to build for this subscriber, relative to `root`. Either a Dockerfile or Containerfile (optionally with `#stage`), a Python module path like `jobs.tasks` when `runtime` is `python`, or a JavaScript or TypeScript file when `runtime` is `node`.
       */
      entrypoint?: string;
      /**
       * Directory of the subscriber, relative to vercel.json. Required with `entrypoint`; `entrypoint` is relative to it.
       */
      root?: string;
      /**
       * Runtime of a code `entrypoint`: `python` for a module path like `jobs.tasks`, or `node` for a JavaScript or TypeScript file.
       */
      runtime?: 'python' | 'node';
      /**
       * Arguments to run in the container. Defaults to the image ENTRYPOINT and CMD. Only valid with a container `entrypoint`.
       */
      command?: string[];
      /**
       * Queue topics consumed by this subscriber.
       */
      topics?: (
        | string
        | {
            /**
             * Queue topic name or trailing-wildcard prefix pattern. Must contain only letters, numbers, underscores, and hyphens before an optional trailing `*`.
             */
            topic: string;
            /**
             * Maximum number of delivery attempts.
             */
            maxDeliveries?: number;
            /**
             * Maximum number of concurrent executions for this topic subscription.
             */
            maxConcurrency?: number;
          }
      )[];
      /**
       * Bindings to services in the same deployment. Only valid with `entrypoint`.
       */
      bindings?: {
        /**
         * Must be "service" for service bindings.
         */
        type: 'service';
        /**
         * Target service name from services.
         */
        service: string;
        /**
         * Generated value shape. Must be "url".
         */
        format: 'url';
        /**
         * Environment variable name that receives the generated URL.
         */
        env: string;
      }[];
    }
  >;
}

/**
 * Runtime placeholder for VercelConfig to allow named imports.
 */
export const VercelConfig = {};
