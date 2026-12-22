import type { JSONValue } from '@vercel-internals/types';
import type { FlagConditionComparator } from './comparators';

export type FlagKind = 'boolean' | 'string' | 'number' | 'json';

export type FlagVariantValue = JSONValue;

export interface FlagVariant {
  id: string;
  value: FlagVariantValue;
  label?: string;
  description?: string;
}

export interface FlagOutcome {
  type: 'variant';
  variantId: string;
}

export interface FlagSplitOutcome {
  type: 'split';
  base: {
    type: 'entity';
    kind: string;
    attribute: string;
  };
  weights: Record<string, number>;
  defaultVariantId: string;
}

export interface FlagExperimentOutcome {
  type: 'experiment';
}

export type FlagServingOutcome =
  | FlagOutcome
  | FlagSplitOutcome
  | FlagRolloutOutcome
  | FlagExperimentOutcome;

export interface FlagRolloutOutcome {
  type: 'rollout';
  base: {
    type: 'entity';
    kind: string;
    attribute: string;
  };
  startTimestamp: number;
  rollFromVariantId: string;
  rollToVariantId: string;
  defaultVariantId: string;
  /** Traffic after the schedule ends; defaults to 100_000 (100%). */
  finalPromille?: number;
  slots: Array<{
    durationMs: number;
    promille: number;
  }>;
}

export interface FlagCondition {
  lhs:
    | { type: 'segment' }
    | { type: 'entity'; kind: string; attribute: string };
  cmp: string;
  cmpOptions?: {
    ignoreCase?: boolean;
  };
  rhs?: string | number | boolean | { type: string; items?: unknown[] };
}

export interface FlagRule {
  id: string;
  conditions: FlagCondition[];
  outcome: FlagServingOutcome;
}

export interface FlagEnvironmentConfig {
  active: boolean;
  reuse?: {
    active: boolean;
    environment: string;
  };
  pausedOutcome?: FlagOutcome;
  fallthrough: FlagServingOutcome;
  rules: FlagRule[];
  targets?: Record<
    string,
    Record<string, Record<string, Array<{ value: string; note?: string }>>>
  >;
  revision?: number;
}

export interface Flag {
  id: string;
  slug: string;
  description?: string;
  kind: FlagKind;
  state: 'active' | 'archived';
  variants: FlagVariant[];
  environments: Record<string, FlagEnvironmentConfig>;
  createdAt: number;
  updatedAt: number;
  createdBy: string;
  projectId: string;
  ownerId: string;
  revision: number;
  seed: number;
  typeName: 'flag';
  tags?: string[];
  maintainerIds?: string[];
  /** Permanent flags are meant to stay in code and are excluded from cleanup. */
  permanent?: boolean;
  metadata?: {
    creator?: {
      id: string;
      name: string;
    };
  };
  experiment?: {
    id?: string;
    base: { type: 'entity'; kind: string; attribute: string };
    weights?: Record<string, number>;
    controlVariantId?: string;
    enrollmentSeed?: number;
    rampId?: string;
    rampPercentage?: number;
  } | null;
}

export interface FlagsListResponse {
  data: Flag[];
  pagination?: {
    next: string | null;
  };
}

export type KnownStaleFlagReason =
  | 'unused'
  | 'redundant'
  | 'orphaned'
  | 'quiet'
  | 'referenced'
  | 'deletable';

/** The API can add reasons, so unknown values must not break the CLI. */
export type StaleFlagReason = KnownStaleFlagReason | (string & {});

export interface StaleFlag {
  slug: string;
  reason: StaleFlagReason;
}

export interface StaleFlagsResponse {
  data: StaleFlag[];
  pagination: {
    next: string | null;
  };
}

export interface FlagCleanupResult {
  status: string;
  pullRequestUrl: string | null;
  reason: string;
}

export interface FlagCleanupStep {
  id: string;
  title: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  startedAt?: number;
  completedAt?: number;
}

export type FlagCleanupPhase =
  | 'queued'
  | 'checking'
  | 'removing'
  | 'pull_request_open'
  | 'pull_request_merged'
  | 'removed'
  | 'blocked'
  | 'failed';

/** A Vercel Agent run that removes a flag from code. */
export interface FlagCleanupRun {
  id: string;
  status: 'running' | 'completed' | 'failed';
  createdAt: number;
  /** Set once the run has completed. */
  result?: FlagCleanupResult | null;
  /** The run's steps. Absent when the API doesn't report them. */
  steps?: FlagCleanupStep[] | null;
  phase?: FlagCleanupPhase;
  automationId?: string;
}

export type FlagCleanupCheckId =
  | 'intent'
  | 'configuration'
  | 'archived-state'
  | 'deployment'
  | 'evaluations';

export interface FlagCleanupCheck {
  id: FlagCleanupCheckId;
  status: 'passed' | 'warning' | 'unavailable';
  message: string;
}

export interface FlagCleanupReplacement {
  /**
   * `production` for active flags (the one value production serves),
   * `code-default` for archived flags (the default declared in code).
   */
  source: 'production' | 'code-default';
  variantId: string;
  label: string | null;
  value: FlagVariantValue;
}

export type FlagCleanupAction =
  | 'remove_from_code'
  | 'start_agent_cleanup'
  | 'archive'
  | 'delete'
  | 'review'
  | 'wait';

export interface FlagCleanupRecommendation {
  action: FlagCleanupAction;
  message: string;
  /** The check the step addresses. */
  checkId?: FlagCleanupCheckId;
  /** When to check again, in milliseconds since the epoch. */
  after?: number;
  /** True when a human must approve the step first. */
  requiresConfirmation?: boolean;
  /** Ordered instructions for steps without a single command. */
  steps?: string[];
}

/** The cleanup checklist and latest Vercel Agent run the API returns. */
export interface FlagCleanup {
  /** True when every check that could be evaluated passed. */
  ready: boolean;
  checks: FlagCleanupCheck[];
  /** The value that replaces the flag in code, when it is known. */
  replacement: FlagCleanupReplacement | null;
  recommendations: FlagCleanupRecommendation[];
  run: FlagCleanupRun | null;
}

export interface FlagVersion {
  id: string;
  flagId: string;
  revision: number;
  createdAt: number;
  createdBy?: string;
  message?: string;
  changedEnvironments: string[];
  metadata?: {
    creator?: {
      id: string;
      name: string;
    };
  };
  data: {
    description?: string;
    maintainerIds?: string[];
    permanent?: boolean;
    tags?: string[];
    variants: FlagVariant[];
    environments: Record<string, FlagEnvironmentConfig>;
    seed?: number;
    state?: 'active' | 'archived';
  };
}

export interface FlagVersionsResponse {
  versions: FlagVersion[];
  pagination?: {
    next?: string | null;
    cursor?: string | null;
    hasNext?: boolean;
  };
}

export interface SdkKey {
  hashKey: string;
  projectId: string;
  type: 'server' | 'mobile' | 'client';
  environment: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  label?: string;
  deletedAt?: number;
  // Server-masked preview of the key value, e.g. `vf_server_abc********`.
  // Safe to display; never contains the full secret.
  partialKeyValue?: string;
}

// Returned only from the create endpoint, where the API reveals the
// plaintext key once. The list endpoint never returns these fields, and the
// CLI must never emit them in `flags sdk-keys ls` output (table or JSON).
export interface CreatedSdkKey extends SdkKey {
  keyValue?: string;
  tokenValue?: string;
  connectionString?: string;
}

export interface SdkKeysListResponse {
  data: SdkKey[];
}

// Lets the consumer project read the flags of the source project with its
// own deployment identity. Both projects belong to the same team.
export interface FlagsProjectConnection {
  sourceProjectId: string;
  consumerProjectId: string;
  createdBy: string;
  createdAt: number;
}

export interface FlagsProjectConnectionsListResponse {
  data: FlagsProjectConnection[];
}

export type FlagsProjectConnectionRole = 'source' | 'consumer';

export interface CreateFlagRequest {
  slug: string;
  kind: FlagKind;
  description?: string;
  variants?: FlagVariant[];
  environments: Record<string, FlagEnvironmentConfig>;
}

export interface UpdateFlagRequest {
  message?: string;
  createdBy?: string;
  description?: string;
  variants?: FlagVariant[];
  environments?: Record<string, Partial<FlagEnvironmentConfig>>;
  state?: 'active' | 'archived';
}

export interface CreateSdkKeyRequest {
  sdkKeyType: 'server';
  environment: string;
  label?: string;
}

export type SegmentComparator = FlagConditionComparator;

export type SegmentListItem = {
  value: string | number;
  label?: string;
  note?: string;
};

export type SegmentConditionValue =
  | string
  | number
  | boolean
  | {
      type: 'list' | 'list/inline';
      items: SegmentListItem[];
    }
  | {
      type: 'regex';
      pattern: string;
      flags: string;
    };

export interface SegmentCondition {
  lhs:
    | { type: 'segment' }
    | { type: 'entity'; kind: string; attribute: string };
  cmp: SegmentComparator;
  rhs?: SegmentConditionValue;
  cmpOptions?: {
    ignoreCase?: boolean;
  };
}

export type SegmentRuleOutcome =
  | { type: 'all' }
  | {
      type: 'split';
      base: {
        type: 'entity';
        kind: string;
        attribute: string;
      };
      passPromille: number;
    };

export interface SegmentRule {
  id: string;
  conditions: SegmentCondition[];
  outcome: SegmentRuleOutcome;
}

export type SegmentValue = {
  value: string;
  note?: string;
};

export type SegmentMembershipMap = Record<
  string,
  Record<string, SegmentValue[]>
>;

export interface SegmentData {
  rules?: SegmentRule[];
  include?: SegmentMembershipMap;
  exclude?: SegmentMembershipMap;
}

export interface Segment {
  id: string;
  label: string;
  slug: string;
  description?: string;
  createdBy?: string;
  usedByFlags?: string[];
  usedBySegments?: string[];
  createdAt: number;
  updatedAt: number;
  projectId: string;
  typeName: 'segment';
  data: SegmentData;
  hint: string;
  metadata?: {
    creator?: {
      id: string;
      name: string;
    };
  };
}

export interface SegmentsListResponse {
  data: Segment[];
}

export interface CreateSegmentRequest {
  slug: string;
  label: string;
  description?: string;
  data: SegmentData;
  hint: string;
  createdBy?: string;
}

export type SegmentOperationAction = 'add' | 'remove';

export interface SegmentMembershipOperation {
  action: SegmentOperationAction;
  field: 'include' | 'exclude';
  entity: string;
  attribute: string;
  value: SegmentValue;
}

export type SegmentRuleOperation =
  | {
      action: 'add';
      field: 'rule';
      rule: SegmentRule;
    }
  | {
      action: 'remove';
      field: 'rule';
      rule?: SegmentRule;
      ruleId?: string;
    };

export type SegmentOperation =
  | SegmentMembershipOperation
  | SegmentRuleOperation;

export interface UpdateSegmentRequest {
  label?: string;
  description?: string;
  data?: SegmentData;
  hint?: string;
  operations?: SegmentMembershipOperation[];
}

// Flag Settings types
export interface FlagSettingsAttributeLabel {
  value: string;
  label: string;
}

export interface FlagSettingsAttribute {
  key: string;
  type: string;
  labels?: FlagSettingsAttributeLabel[];
}

export interface FlagSettingsEntity {
  kind: string;
  label: string;
  attributes: FlagSettingsAttribute[];
}

export interface FlagSettings {
  typeName: 'settings';
  projectId: string;
  enabled: boolean;
  environments: string[];
  entities: FlagSettingsEntity[];
}

export interface UpdateFlagSettingsRequest {
  enabled?: boolean;
  environments?: string[];
  entities?: FlagSettingsEntity[];
}
