export interface PostureSample {
  id: string;
  label: string;
  samples?: PostureSample[];
}

export interface PostureItem {
  violationsCount: number;
  samples: PostureSample[];
  mutedCount?: number;
  computedAt?: number;
  truncated?: boolean;
  unavailable?: boolean;
  unavailableReason?: string;
}

export interface SecurityPostureMute {
  facet: string;
  entityId?: string;
  labelSnapshot?: { label: string; groupLabel?: string };
}

export interface SecurityDashboardResponse {
  report: Record<string, PostureItem | undefined>;
  mutes?: SecurityPostureMute[];
}

export interface SecurityFinding {
  id: string;
  label: string;
  groupLabel?: string;
  muted?: boolean;
}

export interface SecurityFindingsResponse {
  findings: SecurityFinding[];
  cursor: string | null;
}

/** What a vulnerability belongs to: a project, or a repository for code no deployment runs. */
export interface SecurityVulnerabilityTarget {
  kind: 'project' | 'repository';
  /** The project's ID, or the repository's, such as `github:1296269`. */
  id: string;
}

/** The GitHub change a vulnerability was found or fixed in. */
export interface SecurityVulnerabilityChange {
  repository: string;
  commitSha: string;
  pullRequestNumber: number | null;
}

export interface RelatedSecurityVulnerability {
  findingId: string;
  number: number;
  title: string;
  severity: SecurityVulnerability['severity'];
  status: SecurityVulnerability['status'];
  environment: string | null;
  branchRef: string | null;
  target: SecurityVulnerabilityTarget;
}

export interface SecurityVulnerability {
  /** The vulnerability ID, a ULID unique to the team. */
  findingId: string;
  /** Unique within its target; `<target>/<number>` is the vulnerability's reference. */
  number: number;
  vulnerabilityClass: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  title: string;
  description: string;
  summary: string;
  fix: string;
  target: SecurityVulnerabilityTarget;
  /** Null for a repository's own vulnerabilities, which have only a branch. */
  environment: string | null;
  branchRef: string | null;
  status: 'open' | 'closed' | 'dismissed';
  dismissalReason: 'false-positive' | 'accepted-risk' | null;
  dismissalDescription: string | null;
  /** The user ID of the team member it is assigned to. */
  assignee: string | null;
  firstSeenDeploymentId: string | null;
  firstSeenDeploymentUrl: string | null;
  foundIn: SecurityVulnerabilityChange | null;
  resolvedIn: SecurityVulnerabilityChange | null;
  relatedFindings: RelatedSecurityVulnerability[];
  createdAt: number;
  updatedAt: number;
}

export interface SecurityVulnerabilitiesResponse {
  findings: SecurityVulnerability[];
  /** The names of the repositories the page's vulnerabilities and their related ones belong to. */
  repositories: { id: string; name: string }[];
  nextCursor: string | null;
}

/** One Security Review run over code: a deep scan of a project or repository, or a diff scan of a change. */
export interface SecurityScan {
  /** A ULID for a deep scan. */
  scanId: string;
  type: 'deep' | 'diff';
  status:
    | 'preparing'
    | 'awaiting_start'
    | 'running'
    | 'completed'
    | 'failed'
    | 'skipped'
    | 'canceled';
  error: string | null;
  createdAt: number;
  completedAt: number | null;
  durationMs: number | null;
  /** Who started a deep scan, or prepared one not yet started. */
  startedBy: string | null;
  repository: string | null;
  branchRef: string | null;
  /** How many reviews the scan runs; null while a deep scan prepares. */
  plannedReviewCount: number | null;
  finishedReviewCount: number;
  /** What a deep scan's reviews are estimated to cost, in USD; null until it is prepared. */
  estimatedUsd: string | null;
  /** What the scan is billed, in USD; null until it starts, or when it is hidden. */
  billedUsd: string | null;
  model: string | null;
  skipCache: boolean | null;
  projects: { id: string; name: string }[];
  /** Vulnerabilities the scan first reported. */
  findingCount: number;
  findingsBySeverity: Record<SecurityVulnerability['severity'], number>;
}

export interface SecurityScansResponse {
  scans: SecurityScan[];
  nextCursor: string | null;
}
