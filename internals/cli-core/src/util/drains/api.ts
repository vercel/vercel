import type { JSONObject } from '@vercel-internals/types';
import type Client from '../client';
import { isAPIError } from '../errors-ts';
import { trackCreatedId } from '../telemetry/created-id';

export const LOG_SOURCES = [
  'lambda',
  'edge',
  'static',
  'external',
  'build',
  'firewall',
  'redirect',
] as const;

export const DRAIN_ENVIRONMENTS = ['production', 'preview'] as const;

export interface HttpDelivery {
  type: 'http';
  endpoint: string;
  encoding: 'json' | 'ndjson';
  compression?: 'gzip' | 'none';
  headers: Record<string, string>;
  secret?: unknown;
}

export interface OtlpHttpDelivery {
  type: 'otlphttp';
  endpoint: { traces: string };
  encoding: 'json' | 'proto';
  headers: Record<string, string>;
  secret?: unknown;
}

export const S3_COMPRESSIONS = ['gzip', 'none'] as const;
export const S3_ENCRYPTIONS = ['AES256', 'aws:kms', 'aws:kms:dsse'] as const;
export const S3_OBJECT_ACLS = [
  'private',
  'bucket-owner-read',
  'bucket-owner-full-control',
] as const;

export type S3Compression = (typeof S3_COMPRESSIONS)[number];
export type S3Encryption = (typeof S3_ENCRYPTIONS)[number];
export type S3ObjectAcl = (typeof S3_OBJECT_ACLS)[number];

/** Mirrors `DrainDeliveryS3` in vercel/api `packages/drains-types/delivery.ts`. */
export interface S3Delivery {
  type: 's3';
  /** `s3://bucket[/prefix]` */
  endpoint: string;
  encoding: 'json' | 'ndjson';
  compression: S3Compression;
  fileStructure: 'hive';
  roleArn: string;
  region: string;
  /** The API treats an absent value as `AES256`. */
  serverSideEncryption?: S3Encryption;
  /** A KMS key ARN, despite the field name. Only with a KMS encryption. */
  kmsKeyId?: string;
  objectAcl?: S3ObjectAcl;
}

/** The deliveries the CLI builds and sends. */
export type WritableDelivery = HttpDelivery | OtlpHttpDelivery | S3Delivery;
export type DeliveryKind = WritableDelivery['type'];

/** Deliveries the CLI only reads (ClickHouse, internal) pass through unchanged. */
export interface OtherDelivery {
  type: string;
  endpoint?: unknown;
  encoding?: string;
  headers?: Record<string, string>;
  secret?: unknown;
  [key: string]: unknown;
}

export type DrainDelivery = WritableDelivery | OtherDelivery;

/** Everything the CLI knows about one `--type` value. */
export interface DrainTypeSpec {
  /** The API schema, and the version the dashboard creates for it. */
  readonly schema: string;
  readonly version: string;
  /**
   * The deliveries the API accepts for this schema. A URL selects the one
   * whose protocols include its scheme (see `DELIVERY_KINDS` in
   * `commands/drains/delivery.ts`).
   */
  readonly deliveries: readonly DeliveryKind[];
  /** Takes `--source` and `--environment`. */
  readonly filters: boolean;
  /** Takes `--project`. Audit logs belong to the team. */
  readonly projects: boolean;
  /** Takes `--sample-rate`. The API never samples audit logs. */
  readonly sampling: boolean;
  /** The compression a new S3 delivery gets, like the dashboard. */
  readonly s3Compression: S3Compression;
  /** The plan the API requires, when it isn't every plan with drains. */
  readonly plan?: 'Enterprise';
}

/**
 * The one list of drain types. `DrainType`, `DRAIN_TYPES`, the request
 * `schemas`, which options a type takes, and where it can deliver all derive
 * from it.
 */
export const DRAIN_TYPE_SPECS = {
  logs: {
    schema: 'log',
    version: 'v1',
    deliveries: ['http', 's3'],
    filters: true,
    projects: true,
    sampling: true,
    s3Compression: 'gzip',
  },
  traces: {
    schema: 'trace',
    version: 'v1',
    deliveries: ['otlphttp', 's3'],
    filters: false,
    projects: true,
    sampling: true,
    s3Compression: 'gzip',
  },
  analytics: {
    schema: 'analytics',
    version: 'v2',
    deliveries: ['http', 's3'],
    filters: false,
    projects: true,
    sampling: true,
    s3Compression: 'gzip',
  },
  'speed-insights': {
    schema: 'speed_insights',
    version: 'v1',
    deliveries: ['http', 's3'],
    filters: false,
    projects: true,
    sampling: true,
    s3Compression: 'gzip',
  },
  connect: {
    schema: 'connect',
    version: 'v1',
    deliveries: ['http', 's3'],
    filters: false,
    projects: true,
    sampling: true,
    s3Compression: 'gzip',
  },
  'audit-logs': {
    schema: 'audit_log',
    version: 'v1',
    deliveries: ['http', 's3'],
    filters: false,
    projects: false,
    sampling: false,
    s3Compression: 'none',
    plan: 'Enterprise',
  },
} as const satisfies Record<string, DrainTypeSpec>;

export type DrainType = keyof typeof DRAIN_TYPE_SPECS;

export const DRAIN_TYPES = Object.keys(DRAIN_TYPE_SPECS) as DrainType[];

export interface BasicDrainFilter {
  type: 'basic';
  project?: { ids: string[] };
  log?: { sources?: string[]; [key: string]: unknown };
  deployment?: { environments: string[] };
}

export interface DrainFilter {
  version: 'v2';
  filter: BasicDrainFilter | { type: 'odata'; text: string };
}

export interface HeadSamplingRule {
  type: 'head_sampling';
  rate: number;
  env?: string;
  requestPath?: string;
}

/**
 * Delivery health over the last 24 hours. The API only returns it with
 * `includeDeliveryStats=true`, and only for teams with drain delivery metrics.
 */
export interface DrainDeliveryStats {
  state: 'healthy' | 'failing' | 'unknown';
  totalSuccessfulDeliveries: number;
  totalFailedDeliveries: number;
  totalRetriedDeliveries: number;
  window: string;
}

export interface Drain {
  id: string;
  name: string;
  ownerId: string;
  createdAt: number;
  updatedAt: number;
  projectIds?: string[];
  schemas: Record<string, { version: string }>;
  delivery?: DrainDelivery;
  sampling?: HeadSamplingRule[];
  status?: 'enabled' | 'disabled' | 'errored';
  disabledAt?: number;
  disabledReason?: string;
  source?: { kind: string; [key: string]: unknown };
  filterV2?: DrainFilter;
  deliveryStats?: DrainDeliveryStats;
  [key: string]: unknown;
}

/** What a drain's type takes and needs. */
export type DrainCapabilities = Pick<
  DrainTypeSpec,
  'filters' | 'projects' | 'sampling'
>;

/**
 * The capabilities of a stored drain, from its schemas. A drain of a type the
 * CLI doesn't create (AI Gateway) scopes by project and samples but has no log
 * filters.
 */
export function capabilitiesOf(
  schemas: Drain['schemas'] = {}
): DrainCapabilities {
  const specs = Object.values<DrainTypeSpec>(DRAIN_TYPE_SPECS).filter(
    spec => spec.schema in schemas
  );
  return {
    filters: specs.some(spec => spec.filters),
    projects: specs.every(spec => spec.projects),
    sampling: specs.every(spec => spec.sampling),
  };
}

export interface CreateDrainBody {
  name: string;
  projects: 'all' | 'some';
  projectIds?: string[];
  schemas: Record<string, { version: string }>;
  delivery: WritableDelivery;
  sampling?: HeadSamplingRule[];
  filter?: DrainFilter;
  source: { kind: 'self-served' };
}

export interface UpdateDrainBody {
  name?: string;
  projects?: 'all' | 'some';
  projectIds?: string[];
  delivery?: WritableDelivery;
  sampling?: HeadSamplingRule[] | null;
  filter?: DrainFilter | null;
  status?: 'enabled' | 'disabled';
}

export interface DrainList {
  drains: Drain[];
  /**
   * False when the team doesn't have delivery stats, or the API couldn't
   * compute them for this request.
   */
  hasDeliveryStats: boolean;
  /** True when the API failed to compute the stats it would have returned. */
  deliveryStatsUnavailable: boolean;
}

function drainPath(id: string) {
  return `/v1/drains/${encodeURIComponent(id)}`;
}

/**
 * Lists the team's drains and asks for their delivery stats. Teams without
 * drain delivery metrics get the drains without stats, and a failed stats
 * query is retried once without them, so the list itself never fails because
 * of the stats.
 */
export async function listDrains(
  client: Client,
  opts: { project?: string } = {}
): Promise<DrainList> {
  const query = new URLSearchParams();
  if (opts.project) query.set('projectId', opts.project);

  const withStats = new URLSearchParams(query);
  withStats.set('includeDeliveryStats', 'true');
  try {
    const { drains } = await client.fetch<{ drains: Drain[] }>(
      `/v1/drains?${withStats}`,
      { retry: { retries: 0 } }
    );
    return {
      drains,
      hasDeliveryStats: drains.some(drain => drain.deliveryStats),
      deliveryStatsUnavailable: false,
    };
  } catch (err) {
    if (
      !isAPIError(err) ||
      err.status !== 503 ||
      err.code !== 'delivery_stats_unavailable'
    ) {
      throw err;
    }
  }

  const suffix = opts.project ? `?${query}` : '';
  const { drains } = await client.fetch<{ drains: Drain[] }>(
    `/v1/drains${suffix}`
  );
  return { drains, hasDeliveryStats: false, deliveryStatsUnavailable: true };
}

export function getDrain(client: Client, id: string): Promise<Drain> {
  return client.fetch<Drain>(drainPath(id));
}

/**
 * Creating a drain isn't idempotent, so a failed request is never retried: a
 * retry after a lost response would create a second drain.
 */
export async function createDrain(
  client: Client,
  body: CreateDrainBody
): Promise<Drain> {
  const drain = await client.fetch<Drain>('/v1/drains', {
    method: 'POST',
    body: body as unknown as JSONObject,
    retry: { retries: 0 },
  });
  trackCreatedId(client, 'drain', drain.id);
  return drain;
}

export function updateDrain(
  client: Client,
  id: string,
  body: UpdateDrainBody
): Promise<Drain> {
  return client.fetch<Drain>(drainPath(id), {
    method: 'PATCH',
    body: body as unknown as JSONObject,
  });
}

export async function deleteDrain(client: Client, id: string): Promise<void> {
  await client.fetch(drainPath(id), { method: 'DELETE' });
}
