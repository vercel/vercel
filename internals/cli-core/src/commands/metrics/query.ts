import chalk from 'chalk';
import type Client from '../../util/client';
import { getTypedOptionName, parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import output from '../../output-manager';
import { metricsCommand } from './command';
import { validateJsonOutput } from '../../util/output-format';
import {
  validateOrderBy,
  validateOrderDirection,
  validateRequiredMetric,
} from './validation';
import { validateAllProjectMutualExclusivity } from '../../util/command-validation';
import {
  fetchCatalogMetricDetailOrExit,
  OBSERVABILITY_METRICS_PATH,
  type MetricCatalogMetric,
} from './schema-api';
import {
  formatErrorJson,
  formatQueryJson,
  getRollupColumnName,
  handleApiError,
  toPublicQueryMeta,
  type QueryJsonDetails,
} from './output';
import { getDefaultCustomMetricAggregation } from './metric-units';
import { formatText } from './text-output';
import {
  alignTimeRangeToGranularity,
  canonicalResponseToMetricsResponse,
  createCanonicalMetricsRequest,
} from './canonical-query';
import { computeGranularity } from './time-utils';
import {
  FILTER_DEPRECATION_WARNING,
  usesODataSyntax,
} from '../../util/metrics/filter-syntax';
import { warnDeprecatedProdFlag } from '../../util/parse-target';
import { getRenamedOption } from '../../util/renamed-option';
import { resolveTimeRange } from '../../util/time-utils';
import type { MetricsTelemetryClient } from '../../util/telemetry/commands/metrics';
import type {
  Aggregation,
  CanonicalMetricSelection,
  CanonicalMetricsQueryResponse,
  Scope,
  ValidationError,
  MetricsQueryResponse,
  OrderBy,
} from './types';
import { getLinkedProject } from '../../util/projects/link';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import getScope from '../../util/get-scope';
import { isAPIError, ProjectNotFound } from '../../util/errors-ts';

export function handleValidationError(
  result: ValidationError,
  jsonOutput: boolean,
  client: Client,
  telemetry: MetricsTelemetryClient
): number {
  telemetry.trackCliError(result.code);
  if (jsonOutput) {
    client.stdout.write(
      formatErrorJson(result.code, result.message, result.allowedValues)
    );
  } else {
    output.error(result.message);
    if (result.allowedValues && result.allowedValues.length > 0) {
      output.print(`\nAvailable values: ${result.allowedValues.join(', ')}\n`);
    }
  }
  return 1;
}

// Environment slugs, like production, preview, or a custom environment.
const ENVIRONMENT_PATTERN = /^[a-z0-9][a-z0-9-]*$/i;
const SUM_DEFAULT_METRIC_UNITS = new Set(['bytes', 'count', 'usd', 'units']);
function combineFilters(
  filters: string[] | undefined,
  environment: string | undefined,
  syntax: 'odata' | 'kql' = 'odata'
): string | undefined {
  const nonEmptyFilters = [
    ...(filters?.filter(filter => filter.length > 0) ?? []),
    ...(environment
      ? [
          syntax === 'kql'
            ? `environment:${environment}`
            : `environment eq '${environment}'`,
        ]
      : []),
  ];

  if (nonEmptyFilters.length === 0) {
    return undefined;
  }

  if (nonEmptyFilters.length === 1) {
    return nonEmptyFilters[0];
  }

  const conjunction = syntax === 'kql' ? ' AND ' : ' and ';
  return nonEmptyFilters.map(filter => `(${filter})`).join(conjunction);
}

function getCatalogDefaultAggregation(
  metric: MetricCatalogMetric,
  isPlatformMetric: boolean
): string | undefined {
  if (!isPlatformMetric) {
    return getDefaultCustomMetricAggregation(metric.unit, metric.aggregations);
  }

  const defaultAggregation = SUM_DEFAULT_METRIC_UNITS.has(metric.unit)
    ? 'sum'
    : 'avg';
  if (metric.aggregations.includes(defaultAggregation)) {
    return defaultAggregation;
  }
  if (defaultAggregation === 'sum' && metric.aggregations.includes('count')) {
    return 'count';
  }
  return metric.aggregations.includes('sum') ? 'sum' : metric.aggregations[0];
}

function getUndiscoveredDefaultAggregation(metric: string): 'count' | 'sum' {
  return metric.startsWith('vercel.') && metric.endsWith('.count')
    ? 'count'
    : 'sum';
}

function toCanonicalMetricSelection(
  metric: string,
  aggregation: string,
  supportedAggregations: readonly string[] | undefined
): CanonicalMetricSelection {
  const [aggregationName, ...dimensionParts] = aggregation.split('/');
  const dimension = dimensionParts.join('/') || undefined;
  const additiveAggregation = supportedAggregations
    ? supportedAggregations.includes('count') &&
      !supportedAggregations.includes('sum')
      ? 'count'
      : 'sum'
    : getUndiscoveredDefaultAggregation(metric);

  if (aggregation === 'persecond') {
    return { metric, aggregation: additiveAggregation, per: 'second' };
  }
  if (aggregation === 'percent') {
    return { metric, aggregation: additiveAggregation, normalize: 'percent' };
  }
  // `unique/<dim>` and `singleton/<dim>` carry the dimension they count over.
  // The catalog leaves `singleton` out of a metric's aggregations because it
  // always needs a dimension, so it is only reachable in this qualified form.
  if (
    (aggregationName === 'unique' || aggregationName === 'singleton') &&
    dimension
  ) {
    return { metric, aggregation: aggregationName, dimensions: [dimension] };
  }
  return { metric, aggregation };
}

function getCanonicalOrderBy(
  orderBy: OrderBy | undefined,
  selection: CanonicalMetricSelection,
  supportedAggregations: readonly string[] | undefined
): OrderBy {
  if (orderBy) {
    return orderBy;
  }
  const supportsCount =
    supportedAggregations === undefined ||
    supportedAggregations.includes('count');
  return selection.aggregation === 'count' || supportsCount ? 'count' : 'value';
}

export async function resolveQueryScope(
  client: Client,
  telemetry: MetricsTelemetryClient,
  opts: {
    project: string | undefined;
    all: boolean | undefined;
    jsonOutput: boolean;
  }
): Promise<
  | {
      scope: Scope;
      accountId: string;
      teamName?: string;
      projectName?: string;
    }
  | number
> {
  if (opts.project || opts.all) {
    const { team } = await getScope(client);
    if (!team) {
      const errMsg =
        'No team context found. Run `vercel switch` to select a team, or use `vercel link` in a project directory.';
      return handleValidationError(
        { valid: false, code: 'NO_TEAM', message: errMsg },
        opts.jsonOutput,
        client,
        telemetry
      );
    }

    if (opts.all) {
      return {
        scope: { type: 'owner', ownerId: team.id },
        accountId: team.id,
        teamName: team.slug,
      };
    }

    const project = await getProjectByNameOrId(client, opts.project!, team.id);
    if (project instanceof ProjectNotFound) {
      const errMsg = `Project "${opts.project}" was not found in team "${team.slug}".`;
      return handleValidationError(
        { valid: false, code: 'PROJECT_NOT_FOUND', message: errMsg },
        opts.jsonOutput,
        client,
        telemetry
      );
    }

    return {
      scope: {
        type: 'project',
        ownerId: team.id,
        projectIds: [project.id],
      },
      accountId: team.id,
      teamName: team.slug,
      projectName: project.name,
    };
  }

  const linkedProject = await getLinkedProject(client);
  if (linkedProject.status === 'error') {
    telemetry.trackCliError('LINK_ERROR');
    return linkedProject.exitCode;
  }
  if (linkedProject.status === 'not_linked') {
    const errMsg =
      'No linked project found. Run `vercel link` to link a project, or use --project <name-or-id> or --all.';
    return handleValidationError(
      { valid: false, code: 'NOT_LINKED', message: errMsg },
      opts.jsonOutput,
      client,
      telemetry
    );
  }

  return {
    scope: {
      type: 'project',
      ownerId: linkedProject.org.id,
      projectIds: [linkedProject.project.id],
    },
    accountId: linkedProject.org.id,
    teamName: linkedProject.org.slug,
    projectName: linkedProject.project.name,
  };
}

export default async function query(
  client: Client,
  telemetry: MetricsTelemetryClient
): Promise<number> {
  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(metricsCommand.options);
  try {
    parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification);
  } catch (err) {
    telemetry.trackCliError('INVALID_ARGUMENTS');
    printError(err, client);
    return 2;
  }

  const flags = parsedArgs.flags;
  const positionalArgs = parsedArgs.args.slice(1);
  const positionalMetric =
    positionalArgs[0] === 'query' ? positionalArgs[1] : positionalArgs[0];

  // Validate output format
  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    telemetry.trackCliError('INVALID_OUTPUT_FORMAT');
    output.error(formatResult.error);
    return 2;
  }
  const jsonOutput = formatResult.jsonOutput;

  // Extract raw flag values
  const metricFlag = positionalMetric;
  const aggregationFlag = flags['--aggregation'];
  const groupBy = flags['--group-by'] ?? [];
  const limit = flags['--limit'];
  const orderByInput =
    typeof flags['--order-by'] === 'string'
      ? flags['--order-by'].trim().toLowerCase()
      : undefined;
  const orderInput =
    typeof flags['--order'] === 'string'
      ? flags['--order'].trim().toLowerCase()
      : undefined;
  const environmentFlag = flags['--environment'];
  const prod = flags['--prod'];
  const since = flags['--since'];
  const until = flags['--until'];
  const granularity = flags['--granularity'];
  const bucketTimezone = flags['--bucket-timezone']?.trim();
  const project = flags['--project'];
  const all = flags['--all'];

  // Track telemetry
  telemetry.trackCliArgumentMetricId(metricFlag);
  telemetry.trackCliOptionAggregation(aggregationFlag);
  telemetry.trackCliOptionGroupBy(groupBy.length > 0 ? groupBy : undefined);
  telemetry.trackCliOptionLimit(limit);
  telemetry.trackCliOptionOrderBy(orderByInput);
  telemetry.trackCliOptionOrder(orderInput);
  telemetry.trackCliOptionQuery(flags['--query']);
  telemetry.trackCliOptionFilter(flags['--filter']);
  telemetry.trackCliOptionEnvironment(environmentFlag);
  telemetry.trackCliFlagProd(prod);
  telemetry.trackCliOptionSince(since);
  telemetry.trackCliOptionUntil(until);
  telemetry.trackCliOptionGranularity(granularity);
  telemetry.trackCliOptionBucketTimezone(bucketTimezone);
  telemetry.trackCliOptionProject(project);
  telemetry.trackCliFlagAll(all);
  telemetry.trackCliOptionFormat(flags['--format']);

  const queryOption = getRenamedOption<string[]>(flags, '--query', '--filter', {
    json: jsonOutput,
    typedName: getTypedOptionName(
      client.argv.slice(2),
      getFlagsSpecification(metricsCommand.options),
      '--filter'
    ),
  });
  if ('error' in queryOption) {
    handleValidationError(
      { valid: false, code: 'CONFLICTING_OPTIONS', message: queryOption.error },
      jsonOutput,
      client,
      telemetry
    );
    return 2;
  }
  const filters = queryOption.value;

  // Both are usage errors, so they exit 2 like other flag conflicts.
  if (prod && environmentFlag !== undefined) {
    handleValidationError(
      {
        valid: false,
        code: 'CONFLICTING_OPTIONS',
        message: "Can't use --prod with --environment. Use --environment.",
      },
      jsonOutput,
      client,
      telemetry
    );
    return 2;
  }
  if (
    environmentFlag !== undefined &&
    !ENVIRONMENT_PATTERN.test(environmentFlag)
  ) {
    handleValidationError(
      {
        valid: false,
        code: 'INVALID_ENVIRONMENT',
        message: `Can't query metrics for environment ${JSON.stringify(environmentFlag)}. Environments use letters, numbers, and hyphens, like production or preview.`,
      },
      jsonOutput,
      client,
      telemetry
    );
    return 2;
  }
  warnDeprecatedProdFlag(client, flags);
  const environment = environmentFlag ?? (prod ? 'production' : undefined);

  const orderByResult = validateOrderBy(orderByInput);
  if (!orderByResult.valid) {
    return handleValidationError(orderByResult, jsonOutput, client, telemetry);
  }
  const orderByMode = orderByResult.value;

  // Validate that a metric id was provided.
  const requiredMetric = validateRequiredMetric(metricFlag);
  if (!requiredMetric.valid) {
    return handleValidationError(requiredMetric, jsonOutput, client, telemetry);
  }
  const metric = requiredMetric.value;

  const mutualResult = validateAllProjectMutualExclusivity(all, project);
  if (!mutualResult.valid) {
    return handleValidationError(mutualResult, jsonOutput, client, telemetry);
  }

  const orderDirectionResult = validateOrderDirection(orderInput);
  if (!orderDirectionResult.valid) {
    return handleValidationError(
      orderDirectionResult,
      jsonOutput,
      client,
      telemetry
    );
  }
  const orderDirection = orderDirectionResult.value;

  const scopeResult = await resolveQueryScope(client, telemetry, {
    project,
    all,
    jsonOutput,
  });
  if (typeof scopeResult === 'number') {
    return scopeResult;
  }
  const { scope, accountId, teamName, projectName } = scopeResult;

  const isPlatformMetric = metric.startsWith('vercel.');
  const filterUsesOData = usesODataSyntax(filters);
  if (filterUsesOData) {
    output.print(`${chalk.yellow('!')} ${FILTER_DEPRECATION_WARNING}\n`);
  }
  const filter = combineFilters(
    filters,
    environment,
    filterUsesOData ? 'odata' : 'kql'
  );

  let startTime: Date;
  let endTime: Date;
  try {
    ({ startTime, endTime } = resolveTimeRange(since, until));
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return handleValidationError(
      { valid: false, code: 'INVALID_TIME', message: errMsg },
      jsonOutput,
      client,
      telemetry
    );
  }

  const catalogOrExitCode = await fetchCatalogMetricDetailOrExit(
    client,
    accountId,
    jsonOutput,
    metric,
    isPlatformMetric ? 'system' : 'custom',
    startTime.toISOString()
  );
  if (typeof catalogOrExitCode === 'number') {
    telemetry.trackCliError('SCHEMA_FETCH_FAILED');
    return catalogOrExitCode;
  }
  const catalogMetric = catalogOrExitCode.find(item => item.id === metric);
  const metricUnit = catalogMetric?.unit;
  const canonicalAggregations = catalogMetric?.aggregations;
  const aggregation =
    aggregationFlag ??
    (catalogMetric &&
      getCatalogDefaultAggregation(catalogMetric, isPlatformMetric)) ??
    getUndiscoveredDefaultAggregation(metric);

  // Compute granularity — may adjust the user's --granularity upward if it's
  // too fine for the time range (granResult.adjusted will be true in that case).
  const rangeMs = endTime.getTime() - startTime.getTime();
  const granResult = computeGranularity(rangeMs, granularity);
  // The API checks timestamp precision before aligning buckets. Keep flag
  // bounds compatible with sources that require whole-second timestamps.
  const queryTimeRange = alignTimeRangeToGranularity(
    startTime,
    endTime,
    granResult.duration
  );
  if (!jsonOutput && granResult.adjusted && granResult.notice) {
    output.log(`Notice: ${granResult.notice}`);
  }

  if (bucketTimezone) {
    return handleValidationError(
      {
        valid: false,
        code: 'UNSUPPORTED_BUCKET_TIMEZONE',
        message:
          '--bucket-timezone is not supported by the new Observability query API yet.',
      },
      jsonOutput,
      client,
      telemetry
    );
  }
  const selection = toCanonicalMetricSelection(
    metric,
    aggregation,
    canonicalAggregations
  );
  const canonicalOrderBy =
    groupBy.length > 0
      ? getCanonicalOrderBy(orderByMode, selection, canonicalAggregations)
      : undefined;
  const body = createCanonicalMetricsRequest({
    scope,
    metric,
    selection,
    startTime: queryTimeRange.startTime,
    endTime: queryTimeRange.endTime,
    granularity: granResult.duration,
    groupBy,
    filter,
    limit: limit ?? 10,
    orderBy: canonicalOrderBy,
    orderDirection,
  });

  const resolvedOrderBy = canonicalOrderBy ?? orderByMode;

  if (!jsonOutput) {
    output.spinner('Querying metrics...');
  }
  let response: MetricsQueryResponse;
  let jsonDetails: QueryJsonDetails;
  try {
    const canonicalResponse = await client.fetch<CanonicalMetricsQueryResponse>(
      OBSERVABILITY_METRICS_PATH,
      {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
        accountId,
        bailOn429: true,
      }
    );
    const rollupColumn = getRollupColumnName(metric, aggregation);
    response = canonicalResponseToMetricsResponse(
      canonicalResponse,
      rollupColumn,
      canonicalOrderBy,
      groupBy.length > 0 ? (orderDirection ?? 'desc') : undefined
    );
    jsonDetails = {
      queryId: canonicalResponse.queryId ?? null,
      // The request's one output is `value`; rows carry it as rollupColumn.
      meta: toPublicQueryMeta(canonicalResponse.meta, {
        value: rollupColumn,
      }),
    };
  } catch (err: unknown) {
    if (isAPIError(err)) {
      telemetry.trackCliError(err.code ?? 'API_ERROR', err.status);
      return handleApiError(
        err,
        jsonOutput,
        client,
        {},
        {
          scope: accountId.startsWith('team_')
            ? teamName || accountId
            : undefined,
          projectName,
        }
      );
    }
    const errMsg = err instanceof Error ? err.message : String(err);
    telemetry.trackCliError('NETWORK_ERROR');
    if (jsonOutput) {
      client.stdout.write(formatErrorJson('NETWORK_ERROR', errMsg));
    } else {
      output.error(errMsg);
    }
    return 1;
  } finally {
    if (!jsonOutput) {
      output.stopSpinner();
    }
  }

  const effectiveTimeRange = jsonDetails.meta.effectiveTimeRange ?? {
    start: queryTimeRange.startTime.toISOString(),
    end: queryTimeRange.endTime.toISOString(),
  };

  if (jsonOutput) {
    client.stdout.write(
      formatQueryJson(
        {
          metric,
          aggregation: aggregation as Aggregation,
          groupBy,
          filter,
          startTime: effectiveTimeRange.start,
          endTime: effectiveTimeRange.end,
          granularity: granResult.duration,
          ...(bucketTimezone ? { bucketTimezone } : {}),
          ...(resolvedOrderBy ? { orderBy: resolvedOrderBy } : {}),
          ...(orderDirection ? { orderDirection } : {}),
        },
        response,
        [queryOption.warning],
        jsonDetails
      )
    );
  } else {
    client.stdout.write(
      formatText(response, {
        metric,
        metricUnit,
        aggregation: aggregation as Aggregation,
        groupBy,
        filter,
        scope,
        projectName,
        teamName,
        periodStart: effectiveTimeRange.start,
        periodEnd: effectiveTimeRange.end,
        granularity: granResult.duration,
        bucketTimezone: bucketTimezone,
        orderBy: resolvedOrderBy,
        orderDirection,
      })
    );
  }

  return 0;
}
