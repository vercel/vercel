import type {
  AllocationStatus,
  Experiment,
  ExperimentAnalysis,
  ExperimentHealthAssessment,
} from './types';

type MetricVariant = ExperimentAnalysis['metrics'][string]['variants'][number];

/** Minimum expected units per positive-weight variant, as the API uses. */
const MINIMUM_EXPECTED_UNITS = 5;

/** Facts the three statuses are derived from, shown as their supporting numbers. */
export interface ExperimentHealthFacts {
  allocation: AllocationStatus;
  srmPValue: number;
  enrolledUnits: number;
  analyzedUnits: number;
  contaminatedUnits: number;
  contaminationRate: number | null;
  enrollmentDays: number | null;
  unitsPerDay: number | null;
  primaryMetric: string | null;
  /** Treatment comparisons of the primary metric. */
  comparisons: MetricVariant[];
  significantComparisons: number;
}

export interface ExperimentHealth {
  assessment: ExperimentHealthAssessment;
  facts: ExperimentHealthFacts;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function hasEstimate(variant: MetricVariant): boolean {
  return (
    variant.lift !== null &&
    Number.isFinite(variant.lift) &&
    variant.pValue !== null &&
    Number.isFinite(variant.pValue) &&
    variant.confidenceInterval !== null &&
    Number.isFinite(variant.confidenceInterval.lower) &&
    Number.isFinite(variant.confidenceInterval.upper)
  );
}

/**
 * The server verdict when the API returns one. Older deployments only return
 * `isValid`, so derive the same states, including the API's minimum of
 * expected units per variant.
 */
function allocationStatus(
  experiment: Experiment,
  analysis: ExperimentAnalysis
): AllocationStatus {
  const server = analysis.srm.status ?? analysis.health?.allocation.status;
  if (server) return server;
  const total = analysis.srm.variants.reduce(
    (sum, variant) => sum + variant.uniqueUnits,
    0
  );
  if (total === 0) return 'no_data';
  const weights = Object.values(experiment.weights);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  if (!(totalWeight > 0)) return 'invalid_allocation';
  const eligible = weights.every(
    weight =>
      weight === 0 || (weight / totalWeight) * total >= MINIMUM_EXPECTED_UNITS
  );
  if (!eligible) return 'insufficient_data';
  return analysis.srm.isValid ? 'passed' : 'mismatch';
}

/**
 * Data Health, Decision Readiness and Metric Impact, with the same rules as
 * the dashboard's Experiment Health. Significance is the server verdict, and
 * whether an increase is desirable is not configured, so impact stays neutral.
 */
export function deriveExperimentHealth(
  experiment: Experiment,
  analysis: ExperimentAnalysis
): ExperimentHealth {
  const expectedIds = Object.entries(experiment.weights)
    .filter(([, weight]) => weight > 0)
    .map(([id]) => id);
  const validWeights =
    expectedIds.length >= 2 &&
    expectedIds.includes(experiment.controlVariantId);
  const populations = new Map(
    analysis.variants.map(variant => [variant.variantId, variant.uniqueUnits])
  );
  const analyzedFromVariants = analysis.variants.reduce(
    (sum, variant) => sum + variant.uniqueUnits,
    0
  );
  const { totalUnits, contaminatedUnits } = analysis.contamination;
  const validContamination =
    isCount(totalUnits) &&
    isCount(contaminatedUnits) &&
    contaminatedUnits <= totalUnits;
  const serverPopulation = analysis.health?.population;
  const enrolledUnits = serverPopulation?.enrolledUnits ?? totalUnits;
  const analyzedUnits = serverPopulation?.analyzedUnits ?? analyzedFromVariants;

  // Metric populations must match the analysis population; retention's mature
  // units are a separate count and are not compared here.
  const inconsistentMetrics = Object.values(analysis.metrics).some(metric =>
    metric.variants.some(
      variant =>
        !isCount(variant.exposedUnits) ||
        (populations.has(variant.variantId) &&
          variant.exposedUnits !== populations.get(variant.variantId))
    )
  );
  const denominatorMismatch = Object.values(
    analysis.health?.metrics ?? {}
  ).some(metric => metric.denominatorMismatch);
  const exposureInvariantFailed = analysis.warnings.some(warning =>
    warning.startsWith('Exposure invariant failed')
  );
  const populationProblem =
    !validWeights ||
    !validContamination ||
    inconsistentMetrics ||
    denominatorMismatch ||
    exposureInvariantFailed;
  const hasPopulation =
    totalUnits > 0 &&
    analyzedUnits > 0 &&
    expectedIds.every(id => (populations.get(id) ?? 0) > 0);

  const allocation = allocationStatus(experiment, analysis);
  const dataProblem =
    populationProblem ||
    allocation === 'mismatch' ||
    allocation === 'invalid_allocation';
  const contaminationReview = validContamination && contaminatedUnits > 0;
  const dataAvailable = hasPopulation && allocation === 'passed';

  const dataHealth: ExperimentHealthAssessment['dataHealth'] =
    dataProblem || contaminationReview
      ? { status: 'review_needed', label: 'Review needed' }
      : dataAvailable
        ? { status: 'checks_passed', label: 'Checks passed' }
        : { status: 'insufficient_data', label: 'Insufficient data' };

  // The configured primary metric decides, as on the dashboard. `--metric`
  // only chooses which metric's timeseries the API returns.
  const primaryMetric =
    experiment.primaryMetric && experiment.primaryMetric in analysis.metrics
      ? experiment.primaryMetric
      : null;
  const primary = primaryMetric ? analysis.metrics[primaryMetric] : undefined;
  const baseline = primary?.variants.find(variant => variant.isBaseline);
  const comparisons =
    primary?.variants.filter(variant => !variant.isBaseline) ?? [];
  const serverComparisons = primaryMetric
    ? analysis.health?.metrics[primaryMetric]?.variants
    : undefined;
  const completePrimary =
    baseline !== undefined &&
    baseline.exposedUnits > 0 &&
    expectedIds
      .filter(id => id !== experiment.controlVariantId)
      .every(id =>
        comparisons.some(
          variant =>
            variant.variantId === id &&
            hasEstimate(variant) &&
            (serverComparisons === undefined ||
              serverComparisons.some(
                item => item.variantId === id && item.comparisonAvailable
              ))
        )
      );
  const significant = comparisons.filter(variant => variant.isSignificant);

  const decisionReadiness: ExperimentHealthAssessment['decisionReadiness'] =
    dataProblem || contaminationReview
      ? { status: 'review_data', label: 'Review data' }
      : !dataAvailable
        ? { status: 'insufficient_data', label: 'Insufficient data' }
        : !primary
          ? { status: 'unavailable', label: 'Unavailable' }
          : !completePrimary
            ? { status: 'insufficient_data', label: 'Insufficient data' }
            : significant.length === 0
              ? { status: 'inconclusive', label: 'Inconclusive' }
              : { status: 'results_ready', label: 'Results ready' };

  let metricImpact: ExperimentHealthAssessment['metricImpact'];
  if (dataProblem || !dataAvailable || !primary || !completePrimary) {
    metricImpact = { status: 'unavailable', label: 'Unavailable' };
  } else {
    // The interval is the absolute difference, so its sign is the direction.
    const increase = significant.some(
      variant => (variant.confidenceInterval?.lower ?? 0) > 0
    );
    const decrease = significant.some(
      variant => (variant.confidenceInterval?.upper ?? 0) < 0
    );
    metricImpact =
      increase && decrease
        ? { status: 'mixed_changes', label: 'Mixed changes' }
        : increase
          ? { status: 'increase_detected', label: 'Increase detected' }
          : decrease
            ? { status: 'decrease_detected', label: 'Decrease detected' }
            : { status: 'no_clear_change', label: 'No clear change' };
  }

  return {
    assessment: { dataHealth, decisionReadiness, metricImpact },
    facts: {
      allocation,
      srmPValue: analysis.srm.pValue,
      enrolledUnits,
      analyzedUnits,
      contaminatedUnits,
      contaminationRate:
        serverPopulation?.contaminationRate ??
        (totalUnits > 0 ? contaminatedUnits / totalUnits : null),
      enrollmentDays: analysis.health?.enrollment.enrollmentDays ?? null,
      unitsPerDay: analysis.health?.enrollment.unitsPerDay ?? null,
      primaryMetric,
      comparisons,
      significantComparisons: significant.length,
    },
  };
}
