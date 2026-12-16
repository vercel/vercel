import type { JSONObject } from '@vercel-internals/types';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import output from '../../output-manager';
import { parseJsonObjectFlag } from '../../util/kms/parse-json-input';
import { validateJsonOutput } from '../../util/output-format';
import { validateAllProjectMutualExclusivity } from '../../util/command-validation';
import { resolveTimeRange } from '../../util/time-utils';
import { isAPIError } from '../../util/errors-ts';
import getTeamByIdOrSlug from '../../util/teams/get-team-by-id-or-slug';
import type { MetricsTelemetryClient } from '../../util/telemetry/commands/metrics';
import { metricsCommand } from './command';
import { alignTimeRangeToStep } from './canonical-query';
import { OBSERVABILITY_METRICS_PATH } from './schema-api';
import { formatDataQueryJson, formatErrorJson, handleApiError } from './output';
import { formatDataQueryText } from './text-output';
import { handleValidationError, resolveQueryScope } from './query';
import type { DataQueryOutputMeta, DataQueryResponse, Scope } from './types';

// Flags that shape a single-metric query. With --data, the JSON body is the
// whole query, so these would be silently ignored.
const QUERY_SHAPE_FLAGS = [
  '--aggregation',
  '--group-by',
  '--limit',
  '--order-by',
  '--order',
  '--query',
  '--filter',
  '--environment',
  '--prod',
  '--granularity',
  '--bucket-timezone',
] as const;

const STDIN_HINT =
  'Pass the query inline, or - to read it from stdin (cat query.json | vercel metrics --data -).';

function isObject(value: unknown): value is JSONObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

// Row keys that `timestamp` and remainder rows already use.
const RESERVED_ROW_KEYS = ['timestamp', 'isRemainder'];

/**
 * Output aliases and grouped dimensions share one result row (and one table
 * header), so a name used twice or a reserved name would overwrite a value.
 * Only returned aliases reach a row: those in `outputs`, or every metric and
 * formula when the query leaves `outputs` out. An alias defined as both a
 * metric and a formula, or listed twice in `outputs`, is a clash too.
 */
function findRowNameClashes(body: JSONObject): string[] {
  const metricAliases = Object.keys(isObject(body.metrics) ? body.metrics : {});
  const formulaAliases = Object.keys(
    isObject(body.formulas) ? body.formulas : {}
  );
  const outputs = stringList(body.outputs);
  const aliases =
    outputs.length > 0 ? outputs : [...metricAliases, ...formulaAliases];
  const groupBy = stringList(body.groupBy);
  return [
    ...new Set([
      ...metricAliases.filter(alias => formulaAliases.includes(alias)),
      ...outputs.filter((alias, index) => outputs.indexOf(alias) !== index),
      ...aliases.filter(
        alias => groupBy.includes(alias) || RESERVED_ROW_KEYS.includes(alias)
      ),
      ...groupBy.filter(dimension => RESERVED_ROW_KEYS.includes(dimension)),
    ]),
  ];
}

/** `Metric` and `Formula` header rows, in the order the body declares them. */
function describeQuery(
  body: JSONObject
): Array<{ key: 'Metric' | 'Formula'; value: string }> {
  const rows: Array<{ key: 'Metric' | 'Formula'; value: string }> = [];
  if (isObject(body.metrics)) {
    for (const [alias, definition] of Object.entries(body.metrics)) {
      if (!isObject(definition)) continue;
      const { metric, aggregation, filter, per, normalize } = definition;
      // `per` and `normalize` change what the value means, so name them too.
      const name = [
        metric,
        aggregation,
        per === 'second' ? 'per second' : undefined,
        normalize === 'percent' ? 'as percent' : undefined,
      ]
        .filter((part): part is string => typeof part === 'string')
        .join(' ');
      rows.push({
        key: 'Metric',
        value: `${alias} = ${name}${typeof filter === 'string' && filter ? `, ${filter}` : ''}`,
      });
    }
  }
  if (isObject(body.formulas)) {
    for (const [alias, expression] of Object.entries(body.formulas)) {
      if (typeof expression === 'string') {
        rows.push({ key: 'Formula', value: `${alias} = ${expression}` });
      }
    }
  }
  return rows;
}

/**
 * Each metric's aggregation and `per`/`normalize` modifiers, for formatting
 * when the API omits its meta.
 */
function metricOutputMeta(
  body: JSONObject
): Record<string, DataQueryOutputMeta> {
  if (!isObject(body.metrics)) return {};
  return Object.fromEntries(
    Object.entries(body.metrics).flatMap(([alias, definition]) => {
      if (!isObject(definition) || typeof definition.aggregation !== 'string') {
        return [];
      }
      const meta: DataQueryOutputMeta = {
        kind: 'metric',
        aggregation: definition.aggregation,
        ...(definition.per === 'second' ? { per: 'second' } : {}),
        ...(definition.normalize === 'percent' ? { normalize: 'percent' } : {}),
      };
      return [[alias, meta]];
    })
  );
}

/**
 * Runs a `/metrics/v1` query body, which supports multiple metrics and
 * formulas. The body is sent as-is; `scope` and `timeRange` are filled from
 * the linked project, `--project`/`--all`, and `--since`/`--until` only when
 * the body leaves them out.
 */
export default async function rawQuery(
  client: Client,
  telemetry: MetricsTelemetryClient
): Promise<number> {
  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      client.argv.slice(2),
      getFlagsSpecification(metricsCommand.options)
    );
  } catch (err) {
    telemetry.trackCliError('INVALID_ARGUMENTS');
    printError(err, client);
    return 2;
  }
  const flags = parsedArgs.flags;

  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    telemetry.trackCliError('INVALID_OUTPUT_FORMAT');
    output.error(formatResult.error);
    return 2;
  }
  const jsonOutput = formatResult.jsonOutput;

  const data = flags['--data']!;
  const since = flags['--since'];
  const until = flags['--until'];
  const project = flags['--project'];
  const all = flags['--all'];
  telemetry.trackCliOptionData(data);
  telemetry.trackCliOptionSince(since);
  telemetry.trackCliOptionUntil(until);
  telemetry.trackCliOptionProject(project);
  telemetry.trackCliFlagAll(all);
  telemetry.trackCliOptionFormat(flags['--format']);

  const usageError = (code: string, message: string) => {
    handleValidationError(
      { valid: false, code, message },
      jsonOutput,
      client,
      telemetry
    );
    return 2;
  };

  const positional = parsedArgs.args.slice(1);
  const metricArg = positional[0] === 'query' ? positional[1] : positional[0];
  if (metricArg) {
    return usageError(
      'MUTUAL_EXCLUSIVITY',
      `Can't use a metric argument with --data. Put "${metricArg}" in the query's "metrics" instead.`
    );
  }
  const conflicting = QUERY_SHAPE_FLAGS.filter(
    flag => flags[flag] !== undefined
  );
  if (conflicting.length > 0) {
    return usageError(
      'MUTUAL_EXCLUSIVITY',
      `Can't use ${conflicting.join(', ')} with --data. Put the equivalent fields in the query instead.`
    );
  }
  const mutualResult = validateAllProjectMutualExclusivity(all, project);
  if (!mutualResult.valid) {
    return usageError(mutualResult.code, mutualResult.message);
  }

  // `-` reads stdin; anything else is the query itself.
  if (data.startsWith('@')) {
    return usageError(
      'INVALID_ARGUMENTS',
      `Invalid --data value. ${STDIN_HINT}`
    );
  }
  let body: JSONObject;
  try {
    body = await parseJsonObjectFlag(
      client,
      '--data',
      data === '-' ? '@-' : data
    );
  } catch (err) {
    return usageError(
      'INVALID_ARGUMENTS',
      `${err instanceof Error ? err.message : String(err)} ${STDIN_HINT}`
    );
  }

  const clashes = findRowNameClashes(body);
  if (clashes.length > 0) {
    return usageError(
      'INVALID_ARGUMENTS',
      `Rename ${clashes.map(name => `"${name}"`).join(', ')} in the query. Output aliases and groupBy dimensions share each result row, so every name must be unique and can't be "timestamp" or "isRemainder".`
    );
  }

  // `--scope` (or `--team`) picks the team, which the query's `scope.ownerId`
  // also sets. A linked project or VERCEL_ORG_ID isn't an explicit choice, so
  // the query's scope wins over those.
  const teamFlag =
    flags['--scope'] !== undefined
      ? '--scope'
      : flags['--team'] !== undefined
        ? '--team'
        : undefined;
  const scopeFlag = project ? '--project' : all ? '--all' : teamFlag;
  if (body.scope !== undefined && scopeFlag) {
    return usageError(
      'MUTUAL_EXCLUSIVITY',
      `Can't use ${scopeFlag} when the query sets "scope".`
    );
  }
  if (body.timeRange !== undefined && (since || until)) {
    return usageError(
      'MUTUAL_EXCLUSIVITY',
      `Can't use ${since ? '--since' : '--until'} when the query sets "timeRange".`
    );
  }

  let accountId: string;
  let scope: Scope;
  let teamName: string | undefined;
  let projectName: string | undefined;
  let scopeProjectIds: string[] | undefined;
  if (body.scope === undefined) {
    const scopeResult = await resolveQueryScope(client, telemetry, {
      project,
      all,
      jsonOutput,
    });
    if (typeof scopeResult === 'number') {
      return scopeResult;
    }
    ({ scope, accountId, teamName, projectName } = scopeResult);
    body.scope = {
      ownerId: scope.ownerId,
      ...(scope.type === 'project' ? { projectIds: scope.projectIds } : {}),
    };
  } else {
    const bodyScope = isObject(body.scope) ? body.scope : undefined;
    const ownerId = bodyScope?.ownerId;
    if (typeof ownerId !== 'string' || ownerId.length === 0) {
      return usageError(
        'INVALID_ARGUMENTS',
        'The query\'s "scope" needs an "ownerId". Leave "scope" out to use the linked project, --project, or --all.'
      );
    }
    accountId = ownerId;
    const projectIds = stringList(bodyScope?.projectIds);
    scope =
      projectIds.length === 1
        ? { type: 'project', ownerId, projectIds: [projectIds[0]] }
        : { type: 'owner', ownerId };
    if (projectIds.length > 1) {
      scopeProjectIds = projectIds;
    }
  }

  const bucketSeconds =
    typeof body.bucketSeconds === 'number' &&
    Number.isInteger(body.bucketSeconds) &&
    body.bucketSeconds > 0
      ? body.bucketSeconds
      : undefined;

  if (body.timeRange === undefined) {
    let startTime: Date;
    let endTime: Date;
    try {
      ({ startTime, endTime } = resolveTimeRange(since, until));
    } catch (err) {
      return usageError(
        'INVALID_TIME',
        err instanceof Error ? err.message : String(err)
      );
    }
    // The API checks timestamp precision before aligning buckets. Round flag
    // bounds to whole buckets, or whole seconds for a totals-only query.
    ({ startTime, endTime } = alignTimeRangeToStep(
      startTime,
      endTime,
      (bucketSeconds ?? 1) * 1_000
    ));
    body.timeRange = {
      start: startTime.toISOString(),
      end: endTime.toISOString(),
    };
  }

  if (!jsonOutput) {
    output.spinner('Querying metrics...');
  }
  let response: DataQueryResponse;
  try {
    response = await client.fetch<DataQueryResponse>(
      OBSERVABILITY_METRICS_PATH,
      {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
        accountId,
        bailOn429: true,
      }
    );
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

  if (jsonOutput) {
    client.stdout.write(formatDataQueryJson(body, response));
    return 0;
  }

  const timeRange =
    response.meta?.effectiveTimeRange ??
    (isObject(body.timeRange) ? body.timeRange : {});
  if (scope.type === 'project' && !projectName) {
    projectName = response.meta?.projects?.find(
      ({ id }) => id === scope.projectIds[0]
    )?.name;
  }
  // A query-supplied scope names the team by ID; show its slug like the flag
  // path does. The header falls back to the ID if the lookup fails.
  if (!teamName && accountId.startsWith('team_')) {
    try {
      teamName = (await getTeamByIdOrSlug(client, accountId)).slug;
    } catch {
      teamName = undefined;
    }
  }
  const text = formatDataQueryText(response, {
    definitions: describeQuery(body),
    filter: typeof body.filter === 'string' ? body.filter : undefined,
    outputs: stringList(body.outputs),
    groupBy: stringList(body.groupBy),
    fallbackOutputMeta: metricOutputMeta(body),
    bucketSeconds,
    scope,
    projectName,
    projectIds: scopeProjectIds,
    teamName,
    periodStart: String(timeRange.start ?? ''),
    periodEnd: String(timeRange.end ?? ''),
  });
  client.stdout.write(text.stdout);
  if (text.empty) {
    output.print('No data found for this period.\n');
  }
  return 0;
}
