import { getMaxDurationSchema } from './max-duration';
import { MAX_CONCURRENCY } from './max-concurrency';

/** A perimeter ID: `pmtr_` followed by 28 lowercase letters or digits. */
export const PERIMETER_ID_PATTERN = '^pmtr_[a-z0-9]{28}$';

const triggerEventSchemaV1 = {
  type: 'object',
  properties: {
    type: {
      type: 'string',
      const: 'queue/v1beta',
    },
    topic: {
      type: 'string',
      minLength: 1,
    },
    consumer: {
      type: 'string',
      minLength: 1,
    },
    maxDeliveries: {
      type: 'number',
      minimum: 1,
    },
    retryAfterSeconds: {
      type: 'number',
      exclusiveMinimum: 0,
    },
    initialDelaySeconds: {
      type: 'number',
      minimum: 0,
    },
    maxConcurrency: {
      type: 'number',
      minimum: 1,
    },
  },
  required: ['type', 'topic', 'consumer'],
  additionalProperties: false,
};

const triggerEventSchemaV2 = {
  type: 'object',
  properties: {
    type: {
      type: 'string',
      const: 'queue/v2beta',
    },
    topic: {
      type: 'string',
      minLength: 1,
    },
    maxDeliveries: {
      type: 'number',
      minimum: 1,
    },
    retryAfterSeconds: {
      type: 'number',
      exclusiveMinimum: 0,
    },
    initialDelaySeconds: {
      type: 'number',
      minimum: 0,
    },
    maxConcurrency: {
      type: 'number',
      minimum: 1,
    },
  },
  required: ['type', 'topic'],
  additionalProperties: false,
};

const scheduleTriggerEventSchemaV1 = {
  type: 'object',
  properties: {
    type: {
      type: 'string',
      const: 'schedule/v1beta',
    },
  },
  required: ['type'],
  additionalProperties: false,
};

const queueTriggerMarkerSchema = {
  type: 'object',
  properties: {
    type: {
      type: 'string',
      const: 'queue/v1',
    },
  },
  required: ['type'],
  additionalProperties: false,
};

const triggerEventSchema = {
  oneOf: [
    triggerEventSchemaV1,
    triggerEventSchemaV2,
    scheduleTriggerEventSchemaV1,
    queueTriggerMarkerSchema,
  ],
};

export const getFunctionsSchema = () => ({
  type: 'object',
  minProperties: 1,
  maxProperties: 50,
  additionalProperties: false,
  patternProperties: {
    '^.{1,256}$': {
      type: 'object',
      additionalProperties: false,
      properties: {
        architecture: {
          type: 'string',
          enum: ['x86_64', 'arm64'],
        },
        runtime: {
          type: 'string',
          maxLength: 256,
        },
        memory: {
          minimum: 128,
          maximum: 10240,
        },
        maxDuration: getMaxDurationSchema(),
        affinity: {
          type: 'object',
          additionalProperties: false,
          required: ['mode'],
          properties: {
            mode: {
              type: 'string',
              const: 'strict',
            },
          },
        },
        maxConcurrency: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_CONCURRENCY,
        },
        regions: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        functionFailoverRegions: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        includeFiles: {
          type: 'string',
          maxLength: 256,
        },
        excludeFiles: {
          type: 'string',
          maxLength: 256,
        },
        installCommand: {
          type: 'string',
          maxLength: 256,
        },
        triggers: {
          type: 'array',
          items: triggerEventSchema,
        },
        experimentalTriggers: {
          type: 'array',
          items: triggerEventSchema,
        },
        supportsCancellation: {
          type: 'boolean',
        },
        perimeter: {
          type: 'string',
          pattern: PERIMETER_ID_PATTERN,
        },
      },
    },
  },
});

/**
 * @deprecated Evaluated once at module load, so it does not reflect
 * `VERCEL_CLI_SKIP_MAX_DURATION_LIMIT` when the variable is set after this
 * module is first imported. Prefer {@link getFunctionsSchema}, which reads the
 * limit at call time.
 */
export const functionsSchema = getFunctionsSchema();

export const buildsSchema = {
  type: 'array',
  minItems: 0,
  maxItems: 128,
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['use'],
    properties: {
      src: {
        type: 'string',
        minLength: 1,
        maxLength: 4096,
      },
      use: {
        type: 'string',
        minLength: 3,
        maxLength: 256,
      },
      config: { type: 'object' },
    },
  },
};

/**
 * JSON Schema for builder-produced `package-manifest.json` files.
 *
 * Each builder (e.g. @vercel/python) may emit a `package-manifest.json`
 * in its diagnostics output.
 */
export const packageManifestSchema = {
  type: 'object',
  required: ['runtime', 'dependencies'],
  additionalProperties: false,
  properties: {
    version: {
      type: 'string',
      description: 'Manifest schema version, e.g. "20260304".',
    },
    runtime: {
      type: 'string',
      description: 'Runtime identifier, e.g. "python", "node".',
    },
    framework: {
      type: 'string',
      description: 'Detected framework slug, e.g. "fastapi", "flask", "hono".',
    },
    serviceType: {
      type: 'string',
      description:
        'Deployment topology for service builds: "web", "schedule", "queue", or "workflow".',
    },
    buildType: {
      type: 'string',
      enum: ['app', 'api-dir', 'middleware', 'daemon'],
      description:
        'What triggered this build: "app" (full application build), "api-dir" (api/ directory build), "middleware" (middleware build), or "daemon" (vercel.json daemon build).',
    },
    runtimeVersion: {
      type: 'object',
      additionalProperties: false,
      required: ['resolved'],
      properties: {
        requested: {
          type: 'string',
          description:
            'Version constraint from the project manifest, e.g. ">=3.10".',
        },
        requestedSource: {
          type: 'string',
          description:
            'File that declared the constraint, e.g. "pyproject.toml".',
        },
        resolved: {
          type: 'string',
          description: 'Actual resolved version, e.g. "3.12".',
        },
      },
    },
    dependencies: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'type', 'scopes', 'resolved'],
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          type: { type: 'string', enum: ['direct', 'transitive', 'peer'] },
          scopes: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Dependency groups this package belongs to, e.g. ["main", "dev"].',
          },
          requested: {
            type: 'string',
            description: 'Version specifier as declared, e.g. "flask>=2.0".',
          },
          resolved: {
            type: 'string',
            description: 'Resolved version, e.g. "3.1.0".',
          },
          source: {
            type: 'string',
            description: 'Package source type, e.g. "registry", "git", "path".',
          },
          sourceUrl: {
            type: 'string',
            description: 'Source URL, e.g. "https://pypi.org".',
          },
        },
      },
    },
  },
} as const;
