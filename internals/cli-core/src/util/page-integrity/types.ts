export type PageIntegrityKind = 'script' | 'header' | 'connectSrc';
export type PageIntegrityResourceStatus = string;
export type PageIntegrityResourceSource = string;
export type PageIntegrityApprovalScope = 'all' | 'preview';
export type PageIntegrityEnforcementScope = 'all' | 'preview';

export type PageIntegrityPathMatch = 'path-to-regexp' | 'equals' | 'regex';

export interface PageIntegrityPathPattern {
  match: string;
  value: string;
}

export interface PageIntegrityConfig {
  enabled: boolean;
  mode: 'report-only' | 'enforce';
  enforcementScope: PageIntegrityEnforcementScope;
  enforcePercentage: number;
  enabledForPaths: PageIntegrityPathPattern[];
  newResourceBlockingPolicy?: 'allow' | 'block';
  allowUnsafeScriptSrcKeywords?: boolean;
  omitScriptNonce?: boolean;
  notifications?: {
    enabled: boolean;
    autosubscribeOwners: boolean;
    userPreferences?: { subscribed: boolean }[];
  };
  enforcementWarnings?: PageIntegrityEnforcementWarning[];
}

/**
 * The `PUT /config` body. The API replaces the config with it, and resets
 * `enforcePercentage`, `newResourceBlockingPolicy`,
 * `allowUnsafeScriptSrcKeywords`, and `omitScriptNonce` to their defaults when
 * they're left out. Fields not listed here keep their stored values.
 */
export interface PageIntegrityConfigUpdate {
  enabled: boolean;
  mode: 'report-only' | 'enforce';
  enabledForPaths: PageIntegrityPathPattern[];
  enforcementScope: PageIntegrityEnforcementScope;
  enforcePercentage: number;
  newResourceBlockingPolicy: 'allow' | 'block';
  allowUnsafeScriptSrcKeywords: boolean;
  omitScriptNonce: boolean;
}

/** A problem the proxy saw that stops blocking from working on some responses. */
export interface PageIntegrityEnforcementWarning {
  type: string;
  directive: 'script-src' | 'default-src' | null;
  lastSeen: number;
  samplePath: string | null;
}

export interface PageIntegrityPendingCounts {
  scripts: number;
  headers: number;
  connections: number;
}

/** The `configuration` object in `--json` output. */
export interface PageIntegrityEnabledState {
  monitoring: { enabled: boolean; paths: PageIntegrityPathPattern[] };
  blocking: {
    enabled: boolean;
    percentage: number;
    scope: PageIntegrityEnforcementScope;
  };
}

export type PageIntegrityConfigResult =
  | { available: true; config: PageIntegrityConfig }
  | { available: false; config: null; apiMessage?: string };

export interface PageIntegrityDecisionHistoryEntry {
  status: 'approved' | 'rejected';
  userId: string;
  justification: string;
  hash: string;
  timestamp: number;
  source?: 'script-approval-rule';
  approvalRuleKey?: string;
  ruleCreatedAt?: number;
}

export interface PageIntegrityStaticSignals {
  inputCapture: string[];
  networkApis: string[];
  destinationHosts: string[];
  hasDynamicDestinations: boolean;
  targetingKeywords: string[];
  obfuscation?: {
    computedMemberRatio: number;
    hexIdentifierRatio: number;
    stringArrayIndirection: number;
    highEntropyLiteralRatio: number;
    encodedExecutionDensity: number;
    indirectExecutionChain: number;
  };
}

interface PageIntegrityUrlResource {
  id: string;
  status: PageIntegrityResourceStatus;
  justification: string | null;
  modifiedBy: string | null;
  modifiedAt: number | null;
  firstSeen: number;
  lastSeen: number;
  source: PageIntegrityResourceSource;
  approvalScope?: PageIntegrityApprovalScope | null;
  decisionHistory?: PageIntegrityDecisionHistoryEntry[];
  seenInProduction?: boolean;
  seenInPreview?: boolean;
  seenOnPages?: string[];
}

export interface PageIntegrityScriptResource extends PageIntegrityUrlResource {
  kind: 'script';
  approvalRuleKey?: string | null;
  contentHash: string | null;
  staticSignals?: PageIntegrityStaticSignals | null;
  lastChecked: number;
}

interface PageIntegrityHeaderHash {
  hash: string;
  value: string | null;
  decisionHistory?: PageIntegrityDecisionHistoryEntry[];
}

export interface PageIntegrityHeaderReviewedHash
  extends PageIntegrityHeaderHash {
  modifiedBy: string | null;
  modifiedAt: number | null;
  decisionHistory?: PageIntegrityDecisionHistoryEntry[];
}

export interface PageIntegrityHeaderPendingHash
  extends PageIntegrityHeaderHash {
  firstSeen: number;
  lastSeen: number;
  observationCount: number;
  sampleDeploymentId: string | null;
  samplePath: string | null;
}

export interface PageIntegrityHeaderResource {
  id: string;
  kind: 'header';
  headerName: string;
  approved: PageIntegrityHeaderReviewedHash[];
  rejected: PageIntegrityHeaderReviewedHash[];
  pending: PageIntegrityHeaderPendingHash[];
}

export interface PageIntegrityConnectSrcResource
  extends PageIntegrityUrlResource {
  kind: 'connectSrc';
  seenInProduction: boolean;
  seenInPreview: boolean;
  normalization?: {
    normalized: boolean;
    appliedDomain: string | null;
    ruleSource: 'default' | 'user' | null;
    justification: string | null;
  } | null;
}

export type PageIntegrityResource =
  | PageIntegrityScriptResource
  | PageIntegrityHeaderResource
  | PageIntegrityConnectSrcResource;

export interface PageIntegrityResourcesPage {
  items: PageIntegrityResource[];
  next: string | null;
}

export interface PageIntegrityTarget {
  teamId: string;
  projectId: string;
}

export interface ListPageIntegrityResourcesOptions extends PageIntegrityTarget {
  kind: PageIntegrityKind;
  limit: number;
  next?: string;
  q?: string;
  /** The statuses to return. Omit it for every status, auto-approved included. */
  statuses?: string[];
}

export interface FindPageIntegrityResourceOptions extends PageIntegrityTarget {
  kind: PageIntegrityKind;
  id: string;
}

export type PageIntegrityReviewDecision = 'approve' | 'reject';

/**
 * The body of `POST /resources/approve` and `POST /resources/reject`. A header
 * is reviewed one value at a time, and `hash` names the value. `scope` is for
 * approvals only: the environments a script or connection is approved for.
 * Leaving it out keeps the scope of a resource that's already approved, and
 * approves any other for all environments.
 */
export type PageIntegrityReview =
  | {
      kind: 'script' | 'connectSrc';
      id: string;
      justification: string;
      scope?: PageIntegrityApprovalScope;
    }
  | { kind: 'header'; id: string; justification: string; hash: string };

/**
 * What the two review endpoints return. The API also sends who made the
 * decision, which `--json` passes through.
 */
export interface PageIntegrityReviewResult {
  id: string;
  kind: PageIntegrityKind;
  status: 'approved' | 'rejected';
  /** Approved scripts and connections only. */
  approvalScope?: PageIntegrityApprovalScope;
  /** Headers only. */
  hash?: string;
  /** Missing when the header value was already approved. */
  justification?: string | null;
  modifiedBy: string | null;
}
