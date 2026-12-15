import {
  routesSchema,
  cleanUrlsSchema,
  headersSchema,
  redirectsSchema,
  rewritesSchema,
  trailingSlashSchema,
} from '@vercel/routing-utils';
import type { VercelConfig } from './dev/types';
import {
  getFunctionsSchema,
  buildsSchema,
  getMaxDurationSchema,
  NowBuildError,
  PERIMETER_ID_PATTERN,
  getPrettyError,
  getVcrImageProblem,
  DAEMON_NAME_PATTERN,
  DOCKERFILE_STAGE_HINT,
  isValidDockerfileStage,
  type ServiceConfig,
  SERVICE_NAME_PATTERN,
  SERVICE_IMAGE_BUILD_SETTINGS,
  SUBSCRIBER_CONSUMER_NAME_PATTERN,
  sanitizeConsumerName,
  queueTopicsOverlap,
  SUBSCRIBER_TOPIC_PATTERN,
  splitDockerfileEntrypoint,
} from '@vercel/build-utils';
import { fileNameSymbol } from '@vercel/client/dist/types';
import { validateProxyConfig } from '@vercel/fs-detectors';
import {
  isNodeScheduleEntrypoint,
  parsePythonScheduleModule,
} from '@vercel-internals/runtimes/entrypoint';
import { getConfigValidator } from './config-validator';

const imagesSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['sizes'],
  properties: {
    contentDispositionType: {
      enum: ['inline', 'attachment'],
    },
    contentSecurityPolicy: {
      type: 'string',
      minLength: 1,
      maxLength: 256,
    },
    dangerouslyAllowSVG: {
      type: 'boolean',
    },
    domains: {
      type: 'array',
      minItems: 0,
      maxItems: 50,
      items: {
        type: 'string',
        minLength: 1,
        maxLength: 256,
      },
    },
    formats: {
      type: 'array',
      minItems: 1,
      maxItems: 4,
      items: {
        enum: ['image/avif', 'image/webp', 'image/jpeg', 'image/png'],
      },
    },
    localPatterns: {
      type: 'array',
      minItems: 0,
      maxItems: 25,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          pathname: {
            type: 'string',
            minLength: 1,
            maxLength: 256,
          },
          search: {
            type: 'string',
            minLength: 0,
            maxLength: 256,
          },
        },
      },
    },
    minimumCacheTTL: {
      type: 'integer',
      minimum: 1,
      maximum: 315360000,
    },
    qualities: {
      type: 'array',
      minItems: 1,
      maxItems: 20,
      items: {
        type: 'integer',
        minimum: 1,
        maximum: 100,
      },
    },
    remotePatterns: {
      type: 'array',
      minItems: 0,
      maxItems: 50,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['hostname'],
        properties: {
          protocol: {
            enum: ['http', 'https'],
          },
          hostname: {
            type: 'string',
            minLength: 1,
            maxLength: 256,
          },
          port: {
            type: 'string',
            minLength: 0,
            maxLength: 5,
          },
          pathname: {
            type: 'string',
            minLength: 1,
            maxLength: 256,
          },
          search: {
            type: 'string',
            minLength: 0,
            maxLength: 256,
          },
        },
      },
    },
    sizes: {
      type: 'array',
      minItems: 1,
      maxItems: 50,
      items: {
        type: 'number',
      },
    },
  },
};

const cronsSchema = {
  type: 'array',
  minItems: 0,
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['path', 'schedule'],
    properties: {
      path: {
        type: 'string',
        minLength: 1,
        maxLength: 512,
        pattern: '^/.*',
      },
      schedule: {
        type: 'string',
        minLength: 9,
        maxLength: 256,
      },
    },
  },
};

const envVarNamesSchema = {
  pattern: '^[A-Za-z_][A-Za-z0-9_]*$',
  maxLength: 256,
};

const servicesBindingSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['service', 'format', 'env'],
  properties: {
    type: {
      description:
        'Optional binding type marker. Currently the only supported type is `service`. When present this must be `service`.',
      const: 'service',
    },
    service: {
      type: 'string',
      minLength: 1,
      maxLength: 64,
      pattern: SERVICE_NAME_PATTERN,
    },
    format: { const: 'url' },
    env: {
      type: 'string',
      ...envVarNamesSchema,
    },
  },
};

const servicesBindingsSchema = {
  type: 'array',
  maxItems: 100,
  items: servicesBindingSchema,
};

// Bindings on daemons and schedules. Unlike on services, the binding type is
// required, as it is in the API.
const typedBindingsSchema = {
  ...servicesBindingsSchema,
  items: {
    ...servicesBindingSchema,
    required: ['type', ...servicesBindingSchema.required],
  },
};

// The format is checked after the schema, by `getVcrImageProblem`, so an
// invalid image gets an error that says what to fix.
const containerImageSchema = {
  type: 'string',
  minLength: 1,
  maxLength: 1024,
};

const scheduleNameSchema = {
  type: 'string',
  minLength: 1,
  maxLength: 256,
  pattern: '^[0-9A-Za-z][0-9A-Za-z._-]*$',
};

// Extends the server-side Build Output API schema with entrypoints that the
// build runs as services. The name is the schedule's key. `validateConfig`
// requires `runtime` for an `entrypoint` without `run`, and `schedule` unless
// that entrypoint's declarations set it.
const scheduleDefinitionSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    schedule: {
      type: 'string',
      minLength: 9,
      maxLength: 256,
    },
    timezone: {
      type: 'string',
      minLength: 1,
      maxLength: 50,
      description: 'IANA timezone for cron evaluation. Defaults to UTC.',
    },
    jitter: {
      type: 'integer',
      minimum: 1,
      maximum: 15,
    },
    path: {
      description:
        'Deployment path to invoke over HTTP, like `crons[].path`. Must start with `/`.',
      type: 'string',
      maxLength: 512,
      pattern: '^/',
    },
    requestMethod: {
      description:
        'HTTP method used to invoke `path`. Only valid with `path`. Defaults to `POST`.',
      enum: ['GET', 'POST'],
    },
    function: {
      type: 'string',
      minLength: 1,
    },
    service: {
      description:
        'Service that owns `function`, from `services`. When set, `function` is the path within that service. Only valid with `function`.',
      type: 'string',
      minLength: 1,
      maxLength: 64,
      pattern: SERVICE_NAME_PATTERN,
    },
    topic: {
      type: 'string',
      minLength: 1,
      maxLength: 256,
      pattern: '^[A-Za-z0-9_-]+$',
    },
    run: {
      description:
        'Command to run for each firing. Valid with a Dockerfile or Containerfile `entrypoint`, or a prebuilt `image`.',
      type: 'array',
      minItems: 1,
      items: [{ type: 'string', pattern: '\\S' }],
      additionalItems: { type: 'string' },
    },
    root: {
      description:
        "Directory of the service that runs the schedule's `entrypoint`, which is relative to it. Required with `entrypoint`.",
      type: 'string',
      minLength: 1,
      maxLength: 512,
    },
    entrypoint: {
      type: 'string',
      minLength: 1,
      maxLength: 512,
    },
    image: containerImageSchema,
    runtime: {
      description:
        'Runtime of an `entrypoint` without `run`: `python` for a module path like `jobs.tasks`, or `node` for a JavaScript or TypeScript file.',
      enum: ['python', 'node'],
    },
    bindings: typedBindingsSchema,
    publishContainerImages: { type: 'boolean' },
  },
  dependencies: {
    requestMethod: ['path'],
    service: ['function'],
    run: {
      anyOf: [{ required: ['entrypoint', 'root'] }, { required: ['image'] }],
    },
    entrypoint: ['root'],
    root: ['entrypoint'],
    image: ['run'],
    bindings: {
      anyOf: [{ required: ['entrypoint'] }, { required: ['image'] }],
    },
  },
  oneOf: [
    { required: ['path'] },
    { required: ['function'] },
    { required: ['topic'] },
    { required: ['entrypoint'] },
    { required: ['image'] },
  ],
};

// Matches the API's cap. The API holds Hobby deployments to 100 at build
// time, since the plan isn't known here.
const maxSchedules = 500;

const schedulesSchema = {
  type: 'object',
  maxProperties: maxSchedules,
  propertyNames: scheduleNameSchema,
  additionalProperties: scheduleDefinitionSchema,
};

const experimentalServicesMountSchema = {
  oneOf: [
    {
      type: 'string',
      minLength: 1,
      maxLength: 512,
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: {
          type: 'string',
          minLength: 1,
          maxLength: 512,
        },
        subdomain: {
          type: 'string',
          minLength: 1,
          maxLength: 63,
        },
      },
      anyOf: [{ required: ['path'] }, { required: ['subdomain'] }],
    },
  ],
};

const staticExperimentalServiceScheduleSchema = {
  type: 'string',
  minLength: 9,
  maxLength: 256,
  not: { const: '<dynamic>' },
};

const experimentalServiceScheduleSchema = {
  oneOf: [
    {
      type: 'string',
      minLength: 9,
      maxLength: 256,
    },
    {
      type: 'array',
      minItems: 1,
      items: staticExperimentalServiceScheduleSchema,
    },
  ],
};

const experimentalServiceQueueTopicSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['topic'],
  properties: {
    topic: {
      type: 'string',
      minLength: 1,
      maxLength: 256,
    },
    retryAfterSeconds: {
      type: 'integer',
      minimum: 1,
      maximum: 86400,
    },
    initialDelaySeconds: {
      type: 'integer',
      minimum: 0,
      maximum: 86400,
    },
  },
};

const experimentalServiceTopicsSchema = {
  oneOf: [
    {
      type: 'array',
      minItems: 1,
      items: {
        type: 'string',
        minLength: 1,
        maxLength: 256,
      },
    },
    {
      type: 'array',
      minItems: 1,
      items: experimentalServiceQueueTopicSchema,
    },
  ],
};

const getExperimentalServicesCommonProperties = () => ({
  entrypoint: {
    type: 'string',
    minLength: 1,
    maxLength: 512,
  },
  root: {
    type: 'string',
    minLength: 1,
    maxLength: 512,
  },
  workspace: {
    type: 'string',
    minLength: 1,
    maxLength: 512,
  },
  framework: {
    type: 'string',
    minLength: 1,
    maxLength: 256,
  },
  builder: {
    type: 'string',
    minLength: 1,
    maxLength: 256,
  },
  runtime: {
    type: 'string',
    minLength: 1,
    maxLength: 256,
  },
  buildCommand: {
    type: 'string',
    minLength: 1,
    maxLength: 2048,
  },
  installCommand: {
    type: 'string',
    minLength: 1,
    maxLength: 2048,
  },
  preDeployCommand: {
    type: 'string',
    minLength: 1,
    maxLength: 2048,
  },
  command: {
    oneOf: [
      { type: 'string', minLength: 1, maxLength: 2048 },
      {
        type: 'array',
        minItems: 1,
        items: { type: 'string', minLength: 1, maxLength: 2048 },
      },
    ],
  },
  memory: {
    type: 'integer',
    minimum: 128,
    maximum: 10240,
  },
  maxDuration: getMaxDurationSchema(),
  includeFiles: {
    oneOf: [
      { type: 'string', minLength: 1 },
      {
        type: 'array',
        items: { type: 'string', minLength: 1 },
      },
    ],
  },
  excludeFiles: {
    oneOf: [
      { type: 'string', minLength: 1 },
      {
        type: 'array',
        items: { type: 'string', minLength: 1 },
      },
    ],
  },
});

const experimentalServicesRoutableProperties = {
  mount: experimentalServicesMountSchema,
  routePrefix: {
    type: 'string',
    minLength: 1,
    maxLength: 512,
  },
  subdomain: {
    type: 'string',
    minLength: 1,
    maxLength: 63,
  },
};

const getExperimentalServicesServiceConfigSchema = () => ({
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...getExperimentalServicesCommonProperties(),
        ...experimentalServicesRoutableProperties,
        type: {
          enum: ['web'],
        },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'trigger', 'schedule'],
      properties: {
        ...getExperimentalServicesCommonProperties(),
        type: {
          const: 'job',
        },
        trigger: {
          const: 'schedule',
        },
        schedule: experimentalServiceScheduleSchema,
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'trigger', 'topics'],
      properties: {
        ...getExperimentalServicesCommonProperties(),
        type: {
          const: 'job',
        },
        trigger: {
          const: 'queue',
        },
        topics: experimentalServiceTopicsSchema,
        consumer: {
          type: 'string',
          minLength: 1,
          maxLength: 256,
        },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'trigger', 'entrypoint'],
      properties: {
        ...getExperimentalServicesCommonProperties(),
        type: {
          const: 'job',
        },
        trigger: {
          const: 'workflow',
        },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type'],
      properties: {
        ...getExperimentalServicesCommonProperties(),
        type: {
          const: 'worker',
        },
        topics: {
          type: 'array',
          items: {
            type: 'string',
            minLength: 1,
            maxLength: 256,
          },
          minItems: 1,
        },
        consumer: {
          type: 'string',
          minLength: 1,
          maxLength: 256,
        },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'schedule'],
      properties: {
        ...getExperimentalServicesCommonProperties(),
        type: {
          const: 'cron',
        },
        schedule: experimentalServiceScheduleSchema,
      },
    },
  ],
});

/**
 * Schema for experimental services configuration.
 * Map of service name to service configuration.
 * @experimental This feature is experimental and may change.
 */
const getExperimentalServicesSchema = () => ({
  type: 'object',
  propertyNames: {
    pattern: '^[a-zA-Z]([a-zA-Z0-9_-]*[a-zA-Z0-9])?$',
    maxLength: 64,
  },
  additionalProperties: getExperimentalServicesServiceConfigSchema(),
});

/**
 * Schema for experimental service groups configuration.
 * Map of group name to array of service names belonging to that group.
 * @experimental This feature is experimental and may change.
 * @example { "app": ["site", "backend"], "admin": ["admin", "backend"] }
 */
const experimentalServiceGroupsSchema = {
  type: 'object',
  propertyNames: {
    pattern: '^[a-zA-Z]([a-zA-Z0-9_-]*[a-zA-Z0-9])?$',
    maxLength: 64,
  },
  additionalProperties: {
    type: 'array',
    items: {
      type: 'string',
      minLength: 1,
      maxLength: 256,
    },
  },
};

const servicesPathSchema = {
  type: 'string',
  minLength: 1,
  maxLength: 512,
};

const servicesCommandSchema = {
  type: 'string',
  minLength: 1,
  maxLength: 2048,
};

const getServicesServiceConfigSchema = () => ({
  type: 'object',
  additionalProperties: false,
  // A prebuilt `image` isn't built, so it needs no root.
  anyOf: [{ required: ['root'] }, { required: ['image'] }],
  properties: {
    root: servicesPathSchema,
    framework: {
      type: 'string',
      minLength: 1,
      maxLength: 256,
    },
    runtime: {
      type: 'string',
      minLength: 1,
      maxLength: 256,
    },
    entrypoint: servicesPathSchema,
    image: containerImageSchema,
    command: {
      oneOf: [
        { type: 'string', minLength: 1, maxLength: 4096 },
        {
          type: 'array',
          minItems: 1,
          maxItems: 128,
          items: { type: 'string', minLength: 1, maxLength: 4096 },
        },
      ],
    },
    publishContainerImages: { type: 'boolean' },
    installCommand: servicesCommandSchema,
    buildCommand: servicesCommandSchema,
    devCommand: servicesCommandSchema,
    ignoreCommand: servicesCommandSchema,
    outputDirectory: servicesPathSchema,
    bindings: servicesBindingsSchema,
    functions: getFunctionsSchema(),
    proxy: proxySchema,
    headers: headersSchema,
    redirects: redirectsSchema,
    rewrites: rewritesSchema,
    routes: routesSchema,
    cleanUrls: cleanUrlsSchema,
    trailingSlash: trailingSlashSchema,
  },
});

const daemonConfigSchema = {
  type: 'object',
  additionalProperties: false,
  anyOf: [{ required: ['instances'] }, { required: ['replicas'] }],
  properties: {
    root: servicesPathSchema,
    entrypoint: servicesPathSchema,
    image: containerImageSchema,
    command: {
      type: 'array',
      minItems: 1,
      maxItems: 128,
      items: { type: 'string', minLength: 1, maxLength: 4096 },
    },
    instances: {
      type: 'object',
      additionalProperties: { type: 'integer', minimum: 0 },
    },
    replicas: {
      description:
        'Deprecated. Use `instances`. Ignored when `instances` is set.',
      deprecated: true,
      type: 'object',
      additionalProperties: { type: 'integer', minimum: 0 },
    },
    resources: {
      type: 'object',
      additionalProperties: false,
      required: ['requests'],
      properties: {
        requests: {
          type: 'object',
          additionalProperties: false,
          required: ['memory'],
          properties: { memory: { enum: ['1Gi', '2Gi', '4Gi', '8Gi'] } },
        },
      },
    },
    terminationGracePeriodSeconds: { type: 'integer', minimum: 0 },
    livenessProbe: {
      type: 'object',
      additionalProperties: false,
      required: ['httpGet'],
      properties: {
        httpGet: {
          type: 'object',
          additionalProperties: false,
          required: ['port'],
          properties: {
            path: { type: 'string', minLength: 1 },
            port: { type: 'integer', minimum: 1, maximum: 65535 },
            host: { type: 'string', minLength: 1 },
            scheme: { enum: ['HTTP', 'HTTPS'] },
            httpHeaders: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['name', 'value'],
                properties: {
                  name: { type: 'string', minLength: 1 },
                  value: { type: 'string' },
                },
              },
            },
          },
        },
        initialDelaySeconds: { type: 'integer', minimum: 0, maximum: 86400 },
        periodSeconds: { type: 'integer', minimum: 1, maximum: 86400 },
        timeoutSeconds: { type: 'integer', minimum: 1, maximum: 86400 },
        successThreshold: { type: 'integer', minimum: 1, maximum: 10 },
        failureThreshold: { type: 'integer', minimum: 1, maximum: 10 },
      },
    },
    bindings: typedBindingsSchema,
    perimeter: { type: 'string', pattern: PERIMETER_ID_PATTERN },
  },
};

const getServicesSchema = () => ({
  type: 'object',
  propertyNames: {
    pattern: SERVICE_NAME_PATTERN,
    maxLength: 64,
  },
  additionalProperties: getServicesServiceConfigSchema(),
});

// Matches the API's cap.
const maxDaemons = 100;

const daemonsSchema = {
  type: 'object',
  maxProperties: maxDaemons,
  propertyNames: {
    pattern: DAEMON_NAME_PATTERN,
    maxLength: 64,
  },
  additionalProperties: daemonConfigSchema,
};

const subscriberTopicStringSchema = {
  type: 'string',
  minLength: 1,
  maxLength: 256,
  pattern: SUBSCRIBER_TOPIC_PATTERN,
};

const subscriberTopicConfigSchema = {
  oneOf: [
    subscriberTopicStringSchema,
    {
      type: 'object',
      additionalProperties: false,
      required: ['topic'],
      properties: {
        topic: subscriberTopicStringSchema,
        maxDeliveries: {
          type: 'integer',
          minimum: 1,
          maximum: 1048576,
        },
        maxConcurrency: {
          type: 'integer',
          minimum: 1,
          maximum: 1024,
        },
      },
    },
  ],
};

const subscriberDefinitionSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    function: {
      type: 'string',
      minLength: 1,
    },
    service: {
      type: 'string',
      minLength: 1,
      maxLength: 64,
      pattern: SERVICE_NAME_PATTERN,
    },
    root: servicesPathSchema,
    entrypoint: servicesPathSchema,
    runtime: {
      enum: ['python', 'node'],
    },
    command: {
      type: 'array',
      minItems: 1,
      maxItems: 128,
      items: [{ type: 'string', pattern: '\\S', maxLength: 4096 }],
      additionalItems: { type: 'string', maxLength: 4096 },
    },
    topics: {
      type: 'array',
      minItems: 1,
      maxItems: 50,
      items: subscriberTopicConfigSchema,
    },
    bindings: typedBindingsSchema,
  },
  dependencies: {
    function: ['topics'],
    service: ['function'],
    entrypoint: ['root'],
    root: ['entrypoint'],
    runtime: ['entrypoint', 'root'],
    command: ['entrypoint', 'root'],
    bindings: ['entrypoint', 'root'],
  },
  oneOf: [{ required: ['function'] }, { required: ['entrypoint'] }],
};

// Matches the API's cap.
const maxSubscribers = 100;

const subscribersSchema = {
  type: 'object',
  maxProperties: maxSubscribers,
  additionalProperties: false,
  patternProperties: {
    [SUBSCRIBER_CONSUMER_NAME_PATTERN]: subscriberDefinitionSchema,
  },
};

const proxySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['entrypoint'],
  properties: {
    entrypoint: {
      type: 'string',
      minLength: 1,
    },
    matcher: {
      oneOf: [
        {
          type: 'string',
          minLength: 1,
        },
        {
          type: 'array',
          minItems: 1,
          items: {
            type: 'string',
            minLength: 1,
          },
        },
      ],
    },
  },
};

export function buildVercelConfigSchema() {
  return {
    type: 'object',
    // These are not all possibilities because `vc dev`
    // doesn't need to know about `regions`, `public`, etc.
    additionalProperties: true,
    properties: {
      builds: buildsSchema,
      routes: routesSchema,
      cleanUrls: cleanUrlsSchema,
      headers: headersSchema,
      redirects: redirectsSchema,
      rewrites: rewritesSchema,
      trailingSlash: trailingSlashSchema,
      functions: getFunctionsSchema(),
      images: imagesSchema,
      crons: cronsSchema,
      schedules: schedulesSchema,
      subscribers: subscribersSchema,
      bunVersion: { type: 'string' },
      publishContainerImages: { type: 'boolean' },
      proxy: proxySchema,
      experimentalServices: getExperimentalServicesSchema(),
      experimentalServiceGroups: experimentalServiceGroupsSchema,
      services: getServicesSchema(),
      experimentalServicesV2: getServicesSchema(),
      daemons: daemonsSchema,
    },
  };
}

// Split on both path separators so the answer doesn't depend on the OS. A
// `#stage` after the path, like `Dockerfile#worker`, isn't part of the name.
const isDockerfilePath = (entrypoint: string) =>
  /(docker|container)file/i.test(
    splitDockerfileEntrypoint(entrypoint).path.split(/[\\/]/).pop() ?? ''
  );

/** `jobs/tasks.py` as the module path `jobs.tasks`, for error messages. */
const toPythonModulePath = (entrypoint: string) =>
  entrypoint
    .replace(/\.py$/, '')
    .replace(/[\\/]+/g, '.')
    .replace(/(^|\.)__init__$/, '');

const hasInvalidDockerfileStage = (entrypoint: string) => {
  const { buildTarget } = splitDockerfileEntrypoint(entrypoint);
  return buildTarget !== undefined && !isValidDockerfileStage(buildTarget);
};

function getDuplicateTriggersError(config: VercelConfig): NowBuildError | null {
  const functionGroups: [string, VercelConfig['functions']][] = [
    ['functions', config.functions],
    ...(['services', 'experimentalServicesV2'] as const).flatMap(key =>
      Object.entries(config[key] ?? {}).map(
        ([name, service]): [string, VercelConfig['functions']] => [
          `${key}.${name}.functions`,
          service.functions,
        ]
      )
    ),
  ];
  for (const [path, functions] of functionGroups) {
    for (const [pattern, fn] of Object.entries(functions ?? {})) {
      if (fn.triggers !== undefined && fn.experimentalTriggers !== undefined) {
        return new NowBuildError({
          code: 'INVALID_FUNCTION_TRIGGERS',
          message: `Invalid ${config[fileNameSymbol] || 'vercel.json'} - \`${path}[${JSON.stringify(pattern)}]\` cannot set both \`triggers\` and \`experimentalTriggers\`. Remove \`experimentalTriggers\`.`,
        });
      }
    }
  }
  return null;
}

function validateQueueV1Markers(config: VercelConfig): NowBuildError | null {
  const functionGroups = [
    { prefix: 'functions', functions: config.functions },
    ...Object.entries(config.services ?? {}).map(([name, service]) => ({
      prefix: `services[${JSON.stringify(name)}].functions`,
      functions: service.functions,
    })),
  ];
  for (const { prefix, functions } of functionGroups) {
    for (const [pattern, fn] of Object.entries(functions ?? {})) {
      const triggersKey =
        fn.triggers !== undefined ? 'triggers' : 'experimentalTriggers';
      const triggers = fn[triggersKey];
      if (
        triggers &&
        triggers.length > 1 &&
        triggers.some(trigger => trigger.type === 'queue/v1')
      ) {
        return new NowBuildError({
          code: 'INVALID_FUNCTION_TRIGGERS',
          message: `Invalid ${config[fileNameSymbol] || 'vercel.json'} - \`${prefix}[${JSON.stringify(
            pattern
          )}].${triggersKey}\` must contain only one item when using \`queue/v1\`.`,
        });
      }
    }
  }
  return null;
}

export function validateConfig(config: VercelConfig): NowBuildError | null {
  const validate = getConfigValidator(buildVercelConfigSchema);
  if (!validate(config)) {
    if (validate.errors && validate.errors[0]) {
      const error = validate.errors[0];
      const fileName = config[fileNameSymbol] || 'vercel.json';
      const niceError = getPrettyError(error);
      niceError.message = `Invalid ${fileName} - ${niceError.message}`;
      return niceError;
    }
  }

  const functionTriggersError =
    getDuplicateTriggersError(config) ?? validateQueueV1Markers(config);
  if (functionTriggersError) {
    return functionTriggersError;
  }

  const serviceNames = new Set([
    ...Object.keys(config.services ?? {}),
    ...Object.keys(config.daemons ?? {}),
  ]);
  const scheduleServices = getScheduleServiceNames(config);
  const destinationServices = new Set(getDestinationServices(config));
  const invalidSchedule = (code: string, message: string) =>
    new NowBuildError({
      code,
      message: `Invalid ${config[fileNameSymbol] || 'vercel.json'} - ${message}`,
    });
  const invalidCommand = (message: string) =>
    invalidSchedule('INVALID_SCHEDULE_COMMAND', message);
  const invalidEntrypoint = (message: string) =>
    invalidSchedule('INVALID_SCHEDULE_ENTRYPOINT', message);
  for (const [name, schedule] of Object.entries(config.schedules ?? {})) {
    const path = `schedules.${name}`;
    if (
      'runtime' in schedule &&
      ('run' in schedule || !('entrypoint' in schedule))
    ) {
      return invalidEntrypoint(
        `\`${path}.runtime\` is only valid with an \`entrypoint\` and without \`run\`.`
      );
    }
    if ('entrypoint' in schedule && !('run' in schedule)) {
      const { entrypoint, runtime } = schedule;
      if (!runtime) {
        if (isDockerfilePath(entrypoint)) {
          return invalidEntrypoint(
            `\`${path}.entrypoint\` names a Dockerfile, so \`${path}\` must set \`run\`.`
          );
        }
        return invalidEntrypoint(
          `\`${path}\` must set \`runtime\` to run its \`entrypoint\`: "python" for a module path like "jobs.tasks", or "node" for a .js, .mjs, .ts, .mts or .cts file or a pattern of them like "*.ts".`
        );
      }
      if (runtime === 'python' && !parsePythonScheduleModule(entrypoint)) {
        const suggestion = entrypoint.endsWith('.py')
          ? toPythonModulePath(entrypoint)
          : '';
        return invalidEntrypoint(
          `\`${path}.entrypoint\` "${entrypoint}" must be a Python module path like "${
            parsePythonScheduleModule(suggestion) ? suggestion : 'jobs.tasks'
          }", since \`${path}.runtime\` is "python".`
        );
      }
      if (runtime === 'node' && !isNodeScheduleEntrypoint(entrypoint)) {
        return invalidEntrypoint(
          `\`${path}.entrypoint\` "${entrypoint}" must be a .js, .mjs, .ts, .mts or .cts file or a pattern of them like "*.ts", since \`${path}.runtime\` is "node".`
        );
      }
      const configured = (['schedule', 'timezone', 'jitter'] as const).find(
        key => key in schedule
      );
      if (configured) {
        return invalidEntrypoint(
          runtime === 'node'
            ? `\`${path}\` runs "${entrypoint}", whose \`export const config\` sets its cron, timezone and jitter. Remove \`${path}.${configured}\`.`
            : `\`${path}\` runs the Python module "${entrypoint}", whose \`@schedule\` handlers set their own cron, timezone and jitter. Remove \`${path}.${configured}\`.`
        );
      }
    } else if (!('schedule' in schedule)) {
      return invalidSchedule(
        'INVALID_SCHEDULE_EXPRESSION',
        `\`${path}\` is missing required property \`schedule\`.`
      );
    }
    if ('image' in schedule) {
      const imageProblem = getVcrImageProblem(schedule.image);
      if (imageProblem) {
        return invalidImage(config, `${path}.image`, imageProblem);
      }
      if ('publishContainerImages' in schedule) {
        return invalidCommand(
          `\`${path}.publishContainerImages\` cannot be used with \`image\`, because a prebuilt image is not built from a Dockerfile. Remove \`${path}.publishContainerImages\`.`
        );
      }
    }
    if ('publishContainerImages' in schedule && !('run' in schedule)) {
      return invalidCommand(
        `\`${path}.publishContainerImages\` is only valid with \`run\`, because only a schedule with \`run\` builds an image from a Dockerfile. Remove \`${path}.publishContainerImages\`.`
      );
    }
    if ('run' in schedule && 'entrypoint' in schedule) {
      if (!isDockerfilePath(schedule.entrypoint)) {
        return invalidCommand(
          `\`${path}.run\` requires a Dockerfile or Containerfile \`entrypoint\`.`
        );
      }
      if (hasInvalidDockerfileStage(schedule.entrypoint)) {
        return invalidCommand(
          `\`${path}.entrypoint\` "${schedule.entrypoint}" is invalid. ${DOCKERFILE_STAGE_HINT}`
        );
      }
    }
    if (scheduleServices.has(name)) {
      if (name.length > 64 || !new RegExp(SERVICE_NAME_PATTERN).test(name)) {
        return invalidScheduleService(
          config,
          `\`${path}\` runs as a service, so its name must be a valid service name: lowercase letters, digits, \`-\` and \`_\` (starting with a lowercase letter and ending with a lowercase letter or digit), at most 64 characters.`
        );
      }
      if (serviceNames.has(name)) {
        return invalidScheduleService(
          config,
          `\`${path}\` runs as service "${name}", which is already the name of a service or daemon.`
        );
      }
      if (destinationServices.has(name)) {
        return invalidScheduleService(
          config,
          `Rewrites and routes cannot target schedule "${name}" because schedules do not receive traffic.`
        );
      }
    }
    if (!('timezone' in schedule) || schedule.timezone === undefined) continue;
    try {
      // Intl also accepts numeric UTC offsets on newer Node.js versions.
      if (!/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(schedule.timezone)) {
        throw new RangeError('Expected a named timezone');
      }
      new Intl.DateTimeFormat('en-US', { timeZone: schedule.timezone });
    } catch {
      return new NowBuildError({
        code: 'INVALID_SCHEDULE_TIMEZONE',
        message: `Invalid ${config[fileNameSymbol] || 'vercel.json'} - \`schedules.${name}.timezone\` must be a valid IANA timezone, such as "America/New_York". Omit it to use UTC.`,
      });
    }
  }

  const functionMaps = [
    config.functions,
    ...Object.values(config.services ?? {}).map(service => service.functions),
    ...Object.values(config.experimentalServicesV2 ?? {}).map(
      service => service.functions
    ),
  ];
  for (const functions of functionMaps) {
    for (const [pattern, fn] of Object.entries(functions ?? {})) {
      const regions = [...new Set(fn.regions)];
      if (
        fn.affinity?.mode === 'strict' &&
        (regions.includes('all') || regions.length > 1)
      ) {
        return new NowBuildError({
          code: 'INVALID_FUNCTION_AFFINITY_REGIONS',
          message: `Function affinity mode "strict" requires at most one statically configured region. Update \`functions[${JSON.stringify(
            pattern
          )}].regions\` to contain a single region.`,
          link: 'https://vercel.com/docs/concepts/projects/project-configuration#functions',
        });
      }
    }
  }

  if (config.proxy) {
    const proxyError = validateProxyConfig(config.proxy, {
      field: 'proxy',
      level: 'project',
    });
    if (proxyError) {
      return new NowBuildError({
        code: proxyError.code.toUpperCase(),
        message: proxyError.message,
      });
    }
  }

  if (config.functions && config.builds) {
    return new NowBuildError({
      code: 'FUNCTIONS_AND_BUILDS',
      message:
        'The `functions` property cannot be used in conjunction with the `builds` property. Please remove one of them.',
      link: 'https://vercel.link/functions-and-builds',
    });
  }

  if (config.proxy && config.builds) {
    return new NowBuildError({
      code: 'PROXY_AND_BUILDS',
      message:
        'The `proxy` property cannot be used with the `builds` property. Remove `builds` to use an explicit proxy entrypoint.',
    });
  }

  const hasExperimentalServices = Boolean(config.experimentalServices);

  if (hasExperimentalServices && config.builds) {
    return new NowBuildError({
      code: 'EXPERIMENTAL_SERVICES_AND_BUILDS',
      message:
        'The `experimentalServices` property cannot be used in conjunction with the `builds` property. Please remove one of them.',
    });
  }

  if (hasExperimentalServices && config.functions) {
    return new NowBuildError({
      code: 'EXPERIMENTAL_SERVICES_AND_FUNCTIONS',
      message:
        'The `experimentalServices` property cannot be used in conjunction with the `functions` property. Please remove one of them.',
    });
  }

  if (config.experimentalServiceGroups && !config.experimentalServices) {
    return new NowBuildError({
      code: 'SERVICE_GROUPS_WITHOUT_SERVICES',
      message:
        'The `experimentalServiceGroups` property requires `experimentalServices` to be defined. Service groups reference services by name.',
    });
  }

  const hasServices = config.services != null;
  const hasExperimentalServicesV2 = config.experimentalServicesV2 != null;

  if (hasServices && hasExperimentalServicesV2) {
    return new NowBuildError({
      code: 'SERVICES_AND_EXPERIMENTAL_SERVICES_V2',
      message:
        'The `services` property cannot be used in conjunction with its deprecated alias `experimentalServicesV2`. Please use only `services`.',
    });
  }

  const servicesConfig = config.services ?? config.experimentalServicesV2;
  const servicesConfigKey = hasServices ? 'services' : 'experimentalServicesV2';
  const servicesErrorCodePrefix = hasServices
    ? 'SERVICES'
    : 'EXPERIMENTAL_SERVICES_V2';

  if (servicesConfig && hasExperimentalServices) {
    return new NowBuildError({
      code: `${servicesErrorCodePrefix}_AND_EXPERIMENTAL_SERVICES`,
      message: `The \`${servicesConfigKey}\` property cannot be used in conjunction with the \`experimentalServices\` property. Please use only one services configuration.`,
    });
  }

  if (servicesConfig && config.builds) {
    return new NowBuildError({
      code: `${servicesErrorCodePrefix}_AND_BUILDS`,
      message: `The \`${servicesConfigKey}\` property cannot be used in conjunction with the \`builds\` property. Please remove one of them.`,
    });
  }

  // In services mode some fields can be present only in service declarations.
  if (servicesConfig) {
    const ambiguousTopLevel: string[] = [];
    if (config.functions != null) {
      ambiguousTopLevel.push('functions');
    }
    if (config.installCommand != null) {
      ambiguousTopLevel.push('installCommand');
    }
    if (config.buildCommand != null) {
      ambiguousTopLevel.push('buildCommand');
    }
    if (config.devCommand != null) {
      ambiguousTopLevel.push('devCommand');
    }
    if (config.ignoreCommand != null) {
      ambiguousTopLevel.push('ignoreCommand');
    }
    if (config.outputDirectory != null) {
      ambiguousTopLevel.push('outputDirectory');
    }
    if (config.framework != null) {
      ambiguousTopLevel.push('framework');
    }

    if (ambiguousTopLevel.length > 0) {
      const count = ambiguousTopLevel.length;
      const fields = ambiguousTopLevel.map(field => `\`${field}\``).join(', ');
      return new NowBuildError({
        code: `${servicesErrorCodePrefix}_AND_TOP_LEVEL_BUILD_SETTINGS`,
        message:
          `The top-level ${count > 1 ? 'properties' : 'property'} ${fields} cannot be used with \`${servicesConfigKey}\` ` +
          `because the owning service is ambiguous. ` +
          `Move ${count > 1 ? 'them' : 'it'} under the relevant service in \`${servicesConfigKey}\`.`,
      });
    }
  }

  // Before the service binding checks, so a binding to a daemon gets the
  // daemon error rather than an unknown-service one.
  if (config.daemons) {
    const daemonError = validateDaemons(config, config.daemons);
    if (daemonError) {
      return daemonError;
    }
  }

  if (config.subscribers) {
    const subscriberError = validateSubscribers(config, config.subscribers);
    if (subscriberError) {
      return subscriberError;
    }
  }

  for (const [name, schedule] of Object.entries(config.schedules ?? {})) {
    if (!('entrypoint' in schedule) && !('image' in schedule)) continue;
    const bindingError = validateCallerBindings(
      config,
      `Schedule "${name}"`,
      schedule.bindings,
      message => invalidScheduleService(config, message)
    );
    if (bindingError) {
      return bindingError;
    }
  }

  if (servicesConfig) {
    const imageError = validateImageServices(
      config,
      servicesConfig,
      servicesConfigKey
    );
    if (imageError) {
      return imageError;
    }
    const serviceNames = new Set(Object.keys(servicesConfig));
    const subscriberNames = getSubscriberConsumerNames(config);
    for (const [serviceName, serviceConfig] of Object.entries(servicesConfig)) {
      for (const binding of serviceConfig.bindings ?? []) {
        if (!serviceNames.has(binding.service)) {
          if (scheduleServices.has(binding.service)) {
            return scheduleBindingError(
              config,
              `Service "${serviceName}"`,
              binding.service
            );
          }
          if (subscriberNames.has(binding.service)) {
            return subscriberBindingError(
              config,
              `Service "${serviceName}"`,
              binding.service
            );
          }
          return new NowBuildError({
            code: `${servicesErrorCodePrefix}_BINDING_UNKNOWN_SERVICE`,
            message:
              `Service "${serviceName}" declares a binding to unknown service "${binding.service}". ` +
              `Add "${binding.service}" to \`${servicesConfigKey}\` or fix the binding.`,
          });
        }
      }
    }
  }

  return null;
}

function validateDaemons(
  config: VercelConfig,
  daemons: NonNullable<VercelConfig['daemons']>
): NowBuildError | null {
  const invalid = (message: string) =>
    new NowBuildError({
      code: 'INVALID_DAEMON',
      message,
    });
  const daemonNames = new Set(Object.keys(daemons));

  for (const [name, daemon] of Object.entries(daemons)) {
    if (daemon.image !== undefined) {
      const imageProblem = getVcrImageProblem(daemon.image);
      if (imageProblem) {
        return invalidImage(config, `daemons.${name}.image`, imageProblem);
      }
      if (daemon.entrypoint !== undefined) {
        return invalid(
          `Daemon "${name}" can set \`image\` or \`entrypoint\`, not both.`
        );
      }
      continue;
    }
    if (daemon.root === undefined || daemon.entrypoint === undefined) {
      return invalid(
        `Daemon "${name}" must set \`image\`, or \`root\` and \`entrypoint\` to build one.`
      );
    }
    // The container builder only builds Dockerfiles for daemons today.
    if (!isDockerfilePath(daemon.entrypoint)) {
      return invalid(
        `Daemon "${name}" must set \`entrypoint\` to a Dockerfile or Containerfile.`
      );
    }
    if (hasInvalidDockerfileStage(daemon.entrypoint)) {
      return invalid(
        `Daemon "${name}" has invalid \`entrypoint\` "${daemon.entrypoint}". ${DOCKERFILE_STAGE_HINT}`
      );
    }
  }

  const services: Record<string, ServiceConfig> = {
    ...config.experimentalServicesV2,
    ...config.services,
  };
  // Daemons and services have separate namespaces, so `{ service: "x" }`
  // only targets a daemon when no service is named "x".
  const isDaemonTarget = (name: string) =>
    daemonNames.has(name) &&
    !Object.prototype.hasOwnProperty.call(services, name);

  for (const [name, service] of Object.entries(services)) {
    const binding = service.bindings?.find(binding =>
      isDaemonTarget(binding.service)
    );
    if (binding) {
      return invalid(
        `Service "${name}" cannot bind to daemon "${binding.service}" because daemons do not receive traffic.`
      );
    }
  }

  for (const [name, daemon] of Object.entries(daemons)) {
    const bindingError = validateCallerBindings(
      config,
      `Daemon "${name}"`,
      daemon.bindings,
      invalid
    );
    if (bindingError) {
      return bindingError;
    }
  }

  const daemonTarget = getDestinationServices(config).find(isDaemonTarget);
  if (daemonTarget) {
    return invalid(
      `Rewrites and routes cannot target daemon "${daemonTarget}" because daemons do not receive traffic.`
    );
  }

  return null;
}

/**
 * The bindings of a daemon or schedule: each targets a service, and no two
 * set the same environment variable.
 */
function validateCallerBindings(
  config: VercelConfig,
  caller: string,
  bindings: readonly { service: string; env: string }[] | undefined,
  invalid: (message: string) => NowBuildError
): NowBuildError | null {
  const services: Record<string, ServiceConfig> = {
    ...config.experimentalServicesV2,
    ...config.services,
  };
  const scheduleServices = getScheduleServiceNames(config);
  const subscriberNames = getSubscriberConsumerNames(config);
  const envs = new Set<string>();
  for (const binding of bindings ?? []) {
    if (!Object.prototype.hasOwnProperty.call(services, binding.service)) {
      if (scheduleServices.has(binding.service)) {
        return scheduleBindingError(config, caller, binding.service);
      }
      if (subscriberNames.has(binding.service)) {
        return subscriberBindingError(config, caller, binding.service);
      }
      return invalid(
        `${caller} declares a binding to unknown service "${binding.service}". Add "${binding.service}" to \`services\` or fix the binding.`
      );
    }
    if (envs.has(binding.env)) {
      return invalid(
        `${caller} declares more than one binding for the environment variable "${binding.env}".`
      );
    }
    envs.add(binding.env);
  }
  return null;
}

const SERVICE_NAME_REGEX = new RegExp(SERVICE_NAME_PATTERN);

function getSubscriberConsumerNames(config: VercelConfig): Set<string> {
  return new Set(Object.keys(config.subscribers ?? {}));
}

function validateSubscribers(
  config: VercelConfig,
  subscribers: NonNullable<VercelConfig['subscribers']>
): NowBuildError | null {
  const fileName = config[fileNameSymbol] || 'vercel.json';
  const invalid = (code: string, message: string) =>
    new NowBuildError({
      code,
      message: `Invalid ${fileName} - ${message}`,
    });
  const invalidSubscriber = (message: string) =>
    invalid('INVALID_SUBSCRIBER', message);
  const invalidEntrypoint = (message: string) =>
    invalid('INVALID_SUBSCRIBER_ENTRYPOINT', message);

  const services = config.services ?? {};
  const daemons = config.daemons ?? {};
  const destinationServices = new Set(getDestinationServices(config));
  const seenTopicsByConsumer = new Map<string, string[]>();
  for (const [service, functions] of [
    [undefined, config.functions] as const,
    ...Object.entries(services).map(
      ([service, config]) => [service, config.functions] as const
    ),
  ]) {
    for (const [key, fn] of Object.entries(functions ?? {})) {
      for (const trigger of fn.triggers ?? fn.experimentalTriggers ?? []) {
        if (trigger.type !== 'queue/v1beta' && trigger.type !== 'queue/v2beta')
          continue;
        const consumer =
          trigger.type === 'queue/v1beta'
            ? trigger.consumer
            : sanitizeConsumerName(
                service === undefined ? key : `${service}~${key}`
              );
        const topics = seenTopicsByConsumer.get(consumer) ?? [];
        topics.push(trigger.topic);
        seenTopicsByConsumer.set(consumer, topics);
      }
    }
  }

  for (const [name, subscriber] of Object.entries(subscribers)) {
    const path = `subscribers[${JSON.stringify(name)}]`;
    const service = 'service' in subscriber ? subscriber.service : undefined;
    if (service !== undefined && !Object.hasOwn(services, service)) {
      return invalid(
        'SUBSCRIBER_UNKNOWN_SERVICE',
        `${path}.service references unknown service "${service}".`
      );
    }
    if (
      Object.hasOwn(services, name) ||
      Object.hasOwn(daemons, name) ||
      Object.hasOwn(config.schedules ?? {}, name)
    ) {
      return invalidSubscriber(
        `${path} conflicts with a service, daemon, or schedule named "${name}".`
      );
    }
    if (destinationServices.has(name)) {
      return invalidSubscriber(
        `Rewrites and routes cannot target subscriber "${name}" because subscribers do not receive traffic.`
      );
    }

    const seenTopics = seenTopicsByConsumer.get(name) ?? [];
    for (const entry of subscriber.topics ?? []) {
      const topic = typeof entry === 'string' ? entry : entry.topic;
      if (
        typeof entry !== 'string' &&
        topic.endsWith('*') &&
        entry.maxConcurrency !== undefined
      ) {
        return invalid(
          'SUBSCRIBER_WILDCARD_MAX_CONCURRENCY',
          `${path}.topics entry "${topic}" cannot set \`maxConcurrency\` on a wildcard topic. List concrete topic names to set \`maxConcurrency\`.`
        );
      }
      const overlap = seenTopics.find(existing =>
        queueTopicsOverlap(topic, existing)
      );
      if (overlap !== undefined) {
        return invalidSubscriber(
          `${path} has duplicate or overlapping topic "${topic}" (conflicts with "${overlap}").`
        );
      }
      seenTopics.push(topic);
    }

    if ('entrypoint' in subscriber) {
      if (name.length > 64 || !SERVICE_NAME_REGEX.test(name)) {
        return invalidSubscriber(
          `\`${path}\` runs as a service, so its name must be a valid service name (up to 64 characters).`
        );
      }
      const { entrypoint } = subscriber;
      const runtime = 'runtime' in subscriber ? subscriber.runtime : undefined;
      if (runtime !== undefined) {
        if ('command' in subscriber && subscriber.command !== undefined) {
          return invalidEntrypoint(
            `\`${path}.command\` cannot be used with \`runtime\`.`
          );
        }
        if (runtime === 'python' && !parsePythonScheduleModule(entrypoint)) {
          const suggestion = entrypoint.endsWith('.py')
            ? toPythonModulePath(entrypoint)
            : '';
          return invalidEntrypoint(
            `\`${path}.entrypoint\` "${entrypoint}" must be a Python module path like "${
              parsePythonScheduleModule(suggestion) ? suggestion : 'jobs.tasks'
            }", since \`${path}.runtime\` is "python".`
          );
        }
      } else {
        const { path: entrypointPath, buildTarget } =
          splitDockerfileEntrypoint(entrypoint);
        const basename = entrypointPath.split(/[\\/]/).pop() ?? '';
        if (!/^(docker|container)file(\..+)?$/i.test(basename)) {
          return invalidEntrypoint(
            `\`${path}.entrypoint\` must be a Dockerfile or Containerfile when \`runtime\` is not set, or set \`runtime\` to "python" or "node".`
          );
        }
        if (buildTarget !== undefined && !isValidDockerfileStage(buildTarget)) {
          return invalidEntrypoint(
            `\`${path}.entrypoint\` "${entrypoint}" is invalid. ${DOCKERFILE_STAGE_HINT}`
          );
        }
        if (!subscriber.topics || subscriber.topics.length === 0) {
          return invalidSubscriber(
            `\`${path}\` must set \`topics\` when \`runtime\` is not set.`
          );
        }
      }
      const bindingError = validateCallerBindings(
        config,
        `Subscriber "${name}"`,
        subscriber.bindings,
        invalidSubscriber
      );
      if (bindingError) {
        return bindingError;
      }
    }
  }

  return null;
}

function subscriberBindingError(
  config: VercelConfig,
  binder: string,
  subscriber: string
): NowBuildError {
  return new NowBuildError({
    code: 'INVALID_SUBSCRIBER',
    message: `Invalid ${config[fileNameSymbol] || 'vercel.json'} - ${binder} cannot bind to subscriber "${subscriber}" because subscribers do not receive traffic.`,
  });
}

function invalidImage(
  config: VercelConfig,
  path: string,
  problem: string
): NowBuildError {
  return new NowBuildError({
    code: 'INVALID_CONTAINER_IMAGE',
    message: `Invalid ${config[fileNameSymbol] || 'vercel.json'} - \`${path}\` ${problem}`,
  });
}

/**
 * A service that runs a prebuilt `image` is a container service that Vercel
 * doesn't build, so it can't set build settings, another runtime, or
 * `functions`. Matches the deployments API's checks.
 */
function validateImageServices(
  config: VercelConfig,
  services: Record<string, ServiceConfig>,
  servicesConfigKey: string
): NowBuildError | null {
  const fileName = config[fileNameSymbol] || 'vercel.json';
  for (const [name, service] of Object.entries(services)) {
    if (service.image === undefined) continue;
    const path = `${servicesConfigKey}.${name}`;
    const imageProblem = getVcrImageProblem(service.image);
    if (imageProblem) {
      return invalidImage(config, `${path}.image`, imageProblem);
    }
    const invalid = (code: string, problem: string) =>
      new NowBuildError({
        code,
        message: `Invalid ${fileName} - \`${path}\` sets \`image\`, so ${problem}`,
      });
    const buildSettings = SERVICE_IMAGE_BUILD_SETTINGS.filter(
      field => service[field] !== undefined
    );
    if (buildSettings.length > 0) {
      const fields = buildSettings.map(field => `\`${field}\``).join(', ');
      return invalid(
        'SERVICE_IMAGE_WITH_BUILD_SETTINGS',
        `it isn't built and can't set ${fields}.`
      );
    }
    if (service.runtime !== undefined && service.runtime !== 'container') {
      return invalid(
        'SERVICE_IMAGE_WITH_RUNTIME',
        'its `runtime` can only be "container".'
      );
    }
    if (service.functions !== undefined) {
      return invalid(
        'SERVICE_IMAGE_WITH_FUNCTIONS',
        "it can't set `functions`. The functions configuration isn't supported for image services."
      );
    }
  }
  return null;
}

/**
 * Schedules that run as a service named after the schedule: those with an
 * `entrypoint`, an `image`, or a `run`.
 */
function getScheduleServiceNames(config: VercelConfig): Set<string> {
  return new Set(
    Object.entries(config.schedules ?? {})
      .filter(
        ([, schedule]) =>
          'entrypoint' in schedule || 'image' in schedule || 'run' in schedule
      )
      .map(([name]) => name)
  );
}

function invalidScheduleService(
  config: VercelConfig,
  message: string
): NowBuildError {
  return new NowBuildError({
    code: 'INVALID_SCHEDULE_SERVICE',
    message: `Invalid ${config[fileNameSymbol] || 'vercel.json'} - ${message}`,
  });
}

function scheduleBindingError(
  config: VercelConfig,
  binder: string,
  schedule: string
): NowBuildError {
  return invalidScheduleService(
    config,
    `${binder} cannot bind to schedule "${schedule}" because schedules do not receive traffic.`
  );
}

/** The services that rewrites and routes send requests to. */
function getDestinationServices(config: VercelConfig): string[] {
  const services: Record<string, ServiceConfig> = {
    ...config.experimentalServicesV2,
    ...config.services,
  };
  return [
    ...(config.rewrites ?? []),
    ...(config.routes ?? []),
    ...Object.values(services).flatMap(service => [
      ...(service.rewrites ?? []),
      ...(service.routes ?? []),
    ]),
  ].flatMap(entry => {
    const destination = 'destination' in entry ? entry.destination : undefined;
    return typeof destination === 'object' && destination !== null
      ? [destination.service]
      : [];
  });
}
