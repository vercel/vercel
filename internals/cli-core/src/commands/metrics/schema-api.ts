import type Client from '../../util/client';
import output from '../../output-manager';
import { isAPIError } from '../../util/errors-ts';
import { formatErrorJson, handleApiError } from './output';
import type { MetricListItem } from './types';

export const OBSERVABILITY_METRICS_PATH = '/metrics/v1';
const METRIC_CATALOG_PAGE_SIZE = 250;

export interface MetricCatalogMetric {
  readonly id: string;
  readonly description: string;
  readonly dimensions: readonly string[];
  readonly unit: string;
  readonly aggregations: readonly string[];
}

type MetricCatalogKind = 'all' | 'system' | 'custom';

interface MetricCatalogResponse {
  metrics: MetricCatalogMetric[];
  pagination: {
    hasMore: boolean;
    nextCursor: string | null;
  };
}

export async function fetchMetricCatalog(
  client: Client,
  accountId: string,
  kind: MetricCatalogKind,
  search?: string,
  activeSince?: string,
  projectId?: string
): Promise<MetricCatalogMetric[]> {
  const metrics: MetricCatalogMetric[] = [];
  let cursor: string | null = null;

  do {
    const searchParams = new URLSearchParams({
      limit: String(METRIC_CATALOG_PAGE_SIZE),
      kind,
    });
    if (projectId) {
      searchParams.set('projectId', projectId);
    }
    if (search) {
      searchParams.set('search', search);
    }
    if (activeSince) {
      searchParams.set('activeSince', activeSince);
    }
    if (cursor) {
      searchParams.set('cursor', cursor);
    }

    const response = await client.fetch<MetricCatalogResponse>(
      `${OBSERVABILITY_METRICS_PATH}?${searchParams}`,
      { accountId, bailOn429: true, redactQuery: true }
    );
    metrics.push(
      ...response.metrics.map(metric => ({
        id: metric.id,
        description: metric.description,
        dimensions: metric.dimensions,
        unit: metric.unit,
        aggregations: metric.aggregations,
      }))
    );
    cursor = response.pagination.hasMore
      ? response.pagination.nextCursor
      : null;
  } while (cursor);

  return metrics
    .filter(
      metric =>
        (kind === 'all' ||
          (kind === 'system'
            ? metric.id.startsWith('vercel.')
            : !metric.id.startsWith('vercel.'))) &&
        (!search || metric.id.startsWith(search))
    )
    .sort((left, right) => left.id.localeCompare(right.id));
}

async function fetchCatalogMetricDetail(
  client: Client,
  accountId: string,
  metricId: string,
  kind: MetricCatalogKind,
  activeSince?: string,
  projectId?: string
): Promise<MetricCatalogMetric[]> {
  const metrics = await fetchMetricCatalog(
    client,
    accountId,
    kind,
    metricId,
    activeSince,
    projectId
  );
  const exactMetric = metrics.find(metric => metric.id === metricId);
  return exactMetric ? [exactMetric] : metrics;
}

async function fetchSchemaOrExit<T>(
  client: Client,
  jsonOutput: boolean,
  operation: () => Promise<T>,
  accountId?: string,
  projectName?: string
): Promise<T | number> {
  try {
    return await operation();
  } catch (err: unknown) {
    if (isAPIError(err)) {
      return handleApiError(
        err,
        jsonOutput,
        client,
        {
          401: {
            code: 'SCHEMA_UNAUTHORIZED',
            message:
              'The metrics schema API request was not authorized. Run `vercel login` to authenticate and `vercel switch` to select a team, then try again.',
          },
          403: projectName
            ? {
                code: 'FORBIDDEN',
                message: `You do not have permission to read custom metrics for project "${projectName}".`,
              }
            : {
                code: 'SCHEMA_UNAUTHORIZED',
                message:
                  'The metrics schema API request was not authorized. Run `vercel login` to authenticate and `vercel switch` to select a team, then try again.',
              },
        },
        {
          ...(accountId?.startsWith('team_') ? { scope: accountId } : {}),
          ...(projectName ? { projectName } : {}),
        }
      );
    }

    const message =
      err instanceof Error
        ? `Failed to fetch metrics schema: ${err.message}`
        : `Failed to fetch metrics schema: ${String(err)}`;
    if (jsonOutput) {
      client.stdout.write(formatErrorJson('SCHEMA_FETCH_FAILED', message));
    } else {
      output.error(message);
    }
    return 1;
  }
}

export function fetchCatalogMetricDetailOrExit(
  client: Client,
  accountId: string,
  jsonOutput: boolean,
  metricId: string,
  kind: MetricCatalogKind,
  activeSince?: string,
  projectId?: string,
  projectName?: string
): Promise<MetricCatalogMetric[] | number> {
  return fetchSchemaOrExit(
    client,
    jsonOutput,
    () =>
      fetchCatalogMetricDetail(
        client,
        accountId,
        metricId,
        kind,
        activeSince,
        projectId
      ),
    accountId,
    projectName
  );
}

export function fetchMetricCatalogListOrExit(
  client: Client,
  accountId: string,
  jsonOutput: boolean,
  projectId?: string,
  projectName?: string
): Promise<MetricListItem[] | number> {
  return fetchSchemaOrExit(
    client,
    jsonOutput,
    () =>
      fetchMetricCatalog(
        client,
        accountId,
        'all',
        undefined,
        undefined,
        projectId
      ).then(metrics =>
        metrics.map(({ id, description }) => ({ id, description }))
      ),
    accountId,
    projectName
  );
}
