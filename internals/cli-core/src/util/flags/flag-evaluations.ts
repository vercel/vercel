import type Client from '../client';
import output from '../../output-manager';
import { OBSERVABILITY_METRICS_PATH } from '../../commands/metrics/schema-api';
import type {
  CanonicalMetricsQueryRequest,
  CanonicalMetricsQueryResponse,
} from '../../commands/metrics/types';

export const FLAG_EVALUATIONS_METRIC = 'vercel.flags.evaluation';
export const FLAG_EVALUATIONS_AGGREGATION = 'sum';

const EVALUATIONS_TIMEOUT_MS = 5_000;

/**
 * `vercel.flags.evaluation` is stored with whole-second `DateTime`
 * timestamps, so the API rejects a range with a sub-second component. A
 * window taken from `new Date()` almost always has one.
 */
function toWholeSecond(date: Date): string {
  return new Date(Math.floor(date.getTime() / 1000) * 1000).toISOString();
}

/** Count the evaluations of one flag, or of everything an SDK key served. */
export type CountFlagEvaluationsOptions = {
  ownerId: string;
  projectId: string;
  startTime: Date;
  endTime: Date;
  /** Overrides the default 5 second deadline of the metrics query. */
  timeoutMs?: number;
  /** Called with the reason when the query fails and `null` is returned. */
  onError?: (error: unknown) => void;
} & ({ flagSlug: string } | { sdkKeyId: string });

/**
 * Total reported evaluations for one flag or one SDK key in the time range,
 * or `null` when the metrics query fails. Callers treat `null` as "unknown",
 * not as zero.
 */
export async function countFlagEvaluations(
  client: Client,
  options: CountFlagEvaluationsOptions
): Promise<number | null> {
  const { ownerId, projectId, startTime, endTime } = options;
  const [dimension, target] =
    'flagSlug' in options
      ? (['flagKey', options.flagSlug] as const)
      : (['sdkKeyId', options.sdkKeyId] as const);

  try {
    const body: CanonicalMetricsQueryRequest = {
      scope: { ownerId, projectIds: [projectId] },
      timeRange: {
        start: toWholeSecond(startTime),
        end: toWholeSecond(endTime),
      },
      metrics: {
        value: {
          metric: FLAG_EVALUATIONS_METRIC,
          aggregation: FLAG_EVALUATIONS_AGGREGATION,
        },
      },
      outputs: ['value'],
      filter: `${dimension}:${JSON.stringify(target)}`,
    };
    const response = await client.fetch<CanonicalMetricsQueryResponse>(
      OBSERVABILITY_METRICS_PATH,
      {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
        accountId: ownerId,
        signal: AbortSignal.timeout(
          options.timeoutMs ?? EVALUATIONS_TIMEOUT_MS
        ),
        retry: { retries: 0 },
        bailOn429: true,
      }
    );

    let total = 0;
    for (const row of response.summary ?? []) {
      const value = Number(row.values.value);
      if (Number.isFinite(value)) {
        total += value;
      }
    }
    return total;
  } catch (err) {
    options.onError?.(err);
    output.debug(
      `Could not count evaluations for ${dimension} ${target}: ${err instanceof Error ? err.message : String(err)}`
    );
    return null;
  }
}
