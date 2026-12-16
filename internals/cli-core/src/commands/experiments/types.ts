export type ExperimentState = 'draft' | 'running' | 'completed';

export interface ExperimentVariant {
  id: string;
  value: unknown;
  label?: string;
}

export interface ExperimentMetric {
  type: 'conversion' | 'mean' | 'funnel' | 'ratio' | 'retention';
  [key: string]: unknown;
}

export interface ExperimentEpoch {
  rampId: string;
  startedAt: number;
  endedAt?: number;
  ramps: Array<{ rampPercentage: number; startedAt: number }>;
}

export interface Experiment {
  typeName: 'experiment';
  id: string;
  projectId: string;
  flagId: string;
  flagSlug: string;
  name: string;
  slug?: string;
  hypothesis?: string;
  kind: string;
  base: { type: 'entity'; kind: string; attribute: string };
  variants: ExperimentVariant[];
  controlVariantId: string;
  weights: Record<string, number>;
  conditions?: unknown[];
  metrics?: Record<string, ExperimentMetric>;
  primaryMetric?: string;
  secondaryMetrics?: string[];
  guardrailMetrics?: string[];
  targetPercentage: number;
  state: ExperimentState;
  rampId?: string;
  rampPercentage?: number;
  enrollmentSeed: number;
  epochs: ExperimentEpoch[];
  stopReason?: string;
  stopCause?: 'manual' | 'guardrail' | 'srm';
  decision?: {
    outcome: 'winner' | 'abandon';
    winnerVariantId?: string;
    rationale: string;
    decidedAt: number;
    decidedBy: string;
  };
  previousExperimentId?: string;
  createdAt: number;
  createdBy: string;
  updatedAt: number;
  updatedBy: string;
  launchedAt?: number;
  stoppedAt?: number;
  completedAt?: number;
}

export type ExperimentAction =
  | { action: 'start'; rampPercentage: number }
  | { action: 'set-ramp'; rampPercentage: number }
  | { action: 'reseed-enrollment' }
  | {
      action: 'return-to-draft';
      cause?: 'manual' | 'guardrail' | 'srm';
      reason?: string;
    }
  | {
      action: 'complete';
      outcome: 'winner' | 'abandon';
      winnerVariantId?: string;
      rationale: string;
    };

export interface ExperimentAnalysis {
  version: 3;
  controlVariantId: string;
  excludeContaminated: boolean;
  rampId: string;
  variants: Array<{
    variantId: string;
    uniqueUnits: number;
    firstSeen: string;
    lastSeen: string;
    daysActive: number;
    unitsPerDay: number;
  }>;
  contamination: { totalUnits: number; contaminatedUnits: number };
  metrics: Record<
    string,
    {
      type: ExperimentMetric['type'];
      variants: Array<{
        variantId: string;
        isBaseline: boolean;
        exposedUnits: number;
        lift: number | null;
        confidenceInterval: { lower: number; upper: number } | null;
        pValue: number | null;
        isSignificant: boolean;
        requiredSampleSize?: number | null;
        convertedUnits?: number;
        retainedUnits?: number;
        matureUnits?: number;
        meanNumerator?: number;
        meanDenominator?: number;
        total?: number;
        conversionRate?: number;
        overallRate?: number;
        mean?: number;
        ratio?: number | null;
        retentionRate?: number;
      }>;
      [key: string]: unknown;
    }
  >;
  primaryMetric: string | null;
  timeseries: unknown;
  srm: {
    variants: Array<{ variantId: string; uniqueUnits: number }>;
    pValue: number;
    isValid: boolean;
    /** Server allocation verdict; older deployments return only `isValid`. */
    status?: AllocationStatus;
  };
  /** Server health KPIs; older deployments omit them. */
  health?: ExperimentAnalysisHealth;
  warnings: string[];
}

export type AllocationStatus =
  | 'no_data'
  | 'insufficient_data'
  | 'invalid_allocation'
  | 'passed'
  | 'mismatch';

export interface ExperimentAnalysisHealth {
  population: {
    enrolledUnits: number;
    analyzedUnits: number;
    excludedUnits: number;
    contaminatedUnits: number;
    contaminationRate: number | null;
    analysisInclusionRate: number | null;
  };
  allocation: {
    status: AllocationStatus;
    threshold: number;
    minimumExpectedUnits: number;
  };
  enrollment: {
    firstEnrolledAt: string | null;
    lastEnrolledAt: string | null;
    enrollmentDays: number;
    unitsPerDay: number | null;
  };
  metrics: Record<
    string,
    {
      denominatorMismatch: boolean;
      variants: Array<{
        variantId: string;
        exposedUnits: number;
        comparisonAvailable: boolean;
      }>;
    }
  >;
}

/** One of the three questions the dashboard's Experiment Health answers. */
export interface ExperimentHealthStatus<Status extends string> {
  status: Status;
  /** Sentence-case label, as the dashboard shows it. */
  label: string;
}

export interface ExperimentHealthAssessment {
  dataHealth: ExperimentHealthStatus<
    'checks_passed' | 'review_needed' | 'insufficient_data' | 'not_started'
  >;
  decisionReadiness: ExperimentHealthStatus<
    | 'results_ready'
    | 'inconclusive'
    | 'review_data'
    | 'insufficient_data'
    | 'unavailable'
    | 'not_started'
  >;
  metricImpact: ExperimentHealthStatus<
    | 'increase_detected'
    | 'decrease_detected'
    | 'mixed_changes'
    | 'no_clear_change'
    | 'unavailable'
    | 'not_started'
  >;
}

export interface ExperimentAnalysisAssessment {
  /** The main result, with the same rules as the dashboard. */
  health: ExperimentHealthAssessment;
  /** @deprecated Use `health`. Kept for compatibility; its rules differ. */
  trust: {
    deprecated?: string;
    status: 'passed' | 'directional' | 'caution' | 'failed';
    summary: string;
    reasons: Array<
      | 'sample_ratio_mismatch'
      | 'exposure_invariant_failed'
      | 'contamination_included'
      | 'insufficient_sample_size'
    >;
  };
  /** @deprecated Use `health`. Kept for compatibility. */
  sampleSize: {
    deprecated?: string;
    status: 'insufficient' | 'no_insufficiency_detected' | 'unavailable';
    issues: Array<{
      metric: string;
      role: string;
      variantId: string;
      controlUnits: number;
      variantUnits: number;
      requiredUnitsPerArm: number;
      remainingUnitsInSmallerArm: number;
    }>;
  };
}

export interface NextCommand {
  label: string;
  command: string;
}

export type WebAnalyticsEventType = 'pageview' | 'event' | 'exposure';

export interface AnalyticsEventRow {
  timestamp: string;
  type: WebAnalyticsEventType;
  eventName?: string;
  eventData?: string;
  /** Unit columns, read only when the experiment's unit lives in one. */
  visitorId?: string | number;
  userId?: string | number;
  groupId?: string | number;
}

export interface AnalyticsEventsResponse {
  events: AnalyticsEventRow[];
}

export interface DiagnosedEvent {
  timestamp: string;
  kind: 'exposure' | 'event';
  /**
   * Metric event name. Unset for an exposure, whose name only ever repeats the
   * experiment ID.
   */
  name?: string;
  /** The experiment unit, which is what ties an exposure to a metric event. */
  unit?: string;
  variantId?: string;
  /** Ramp that assigned an exposure. */
  rampId?: string;
  /**
   * Why the exposure served its variant, as the SDK reported it: `experiment`
   * for a random assignment. Unset when the SDK reports no reason.
   */
  assignmentReason?: string;
  /** Set on an exposure from a ramp other than the current one. */
  earlierRamp?: true;
  /**
   * Set when the page proves this exposure contaminates its unit: the unit has
   * an earlier random assignment from the current ramp, and this exposure is
   * non-random or gives it another variant.
   */
  contaminates?: true;
  /**
   * For a metric event, the variant of the newest exposure of the same unit on
   * the page, Outside Ramp ones aside. Metric events carry no variant.
   */
  exposedVariantId?: string;
  payload?: Record<string, unknown>;
}

export interface ExperimentDiagnosis {
  /** Exposures and metric events interleaved, newest first. */
  events: DiagnosedEvent[];
  /** Project the rows were read from; a microfrontend child resolves to its default app. */
  projectId: string;
  /** Counts below cover only the rows on this page, not the analysis window. */
  exposureCount: number;
  metricEventCount: number;
  /** Distinct units with an exposure, whatever the assignment reason. */
  exposedUnits: number;
  /**
   * Distinct units with a random assignment from the current ramp, the units
   * the current analysis enrolls.
   */
  enrolledUnits: number;
  /**
   * Exposures that don't enroll their unit in the current analysis: another
   * assignment reason, no reason, or an earlier ramp.
   */
  notEnrolledExposures: number;
  metricEventNames: string[];
  /** The one environment the page and the tail read, such as `production`. */
  environment: string;
  /** The experiment's unit key, such as `device_id` or `event_data.visitorId`. */
  unitKey: string;
  /** Column or `eventData` field holding a metric event's unit; empty when unknown. */
  unitField: string;
  /** Set when the page filled `--limit`, so older rows exist. */
  truncated: boolean;
  /** Exposures assigned by a ramp other than the current one. */
  staleRampExposures: number;
  window: { start: string; end: string };
}
