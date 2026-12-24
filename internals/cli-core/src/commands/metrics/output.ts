import stripAnsi from 'strip-ansi';
import type Client from '../../util/client';
import output from '../../output-manager';
import { clientObservabilityPlanRecovery } from '../../util/metrics/plan-gate';
import {
  getErrorRecovery,
  type ErrorRecovery,
} from '../../util/error-recovery';
import { buildCommandWithGlobalFlags } from '../../util/agent-output';
import {
  getApiIssues,
  type ApiIssue,
} from '../../util/observability/api-issues';
import { remoteText } from '../../util/output/remote-text';
import {
  agentErrorMetadata,
  trackAgentError,
} from '../../util/telemetry/agent-error';
import type {
  DataQueryOutputMeta,
  DataQueryResponse,
  DataQueryRow,
  QueryMetadata,
  MetricsQueryResponse,
} from './types';
import {
  withWarnings,
  type DeprecatedOptionWarning,
} from '../../util/renamed-option';

export function getRollupColumnName(
  metric: string,
  aggregation: string
): string {
  // Aggregations can carry a field (e.g. `unique/visitor_id`); the API
  // flattens both dots and slashes to underscores in column names.
  return `${metric}_${aggregation}`.replace(/[./]/g, '_');
}

export function getResolvedOrderMetadata(
  query: Pick<QueryMetadata, 'orderBy' | 'orderDirection'>,
  response: Pick<MetricsQueryResponse, 'orderBy' | 'orderDirection'>
): Pick<QueryMetadata, 'orderBy' | 'orderDirection'> {
  const orderBy = query.orderBy ?? (response.orderBy ? 'count' : undefined);
  const orderDirection = response.orderDirection ?? query.orderDirection;

  return {
    ...(orderBy ? { orderBy } : {}),
    ...(orderDirection ? { orderDirection } : {}),
  };
}

/** `queryId` and public `meta` shared by flag and `--data` JSON. */
export interface QueryJsonDetails {
  queryId: string | null;
  meta: PublicQueryMeta;
}

export function formatQueryJson(
  query: QueryMetadata,
  response: MetricsQueryResponse,
  warnings: ReadonlyArray<DeprecatedOptionWarning | undefined> = [],
  details?: QueryJsonDetails
): string {
  const orderMetadata = getResolvedOrderMetadata(query, response);
  const queryWithResponseMetadata: QueryMetadata = {
    ...query,
    ...orderMetadata,
  };

  return JSON.stringify(
    withWarnings(
      {
        query: queryWithResponseMetadata,
        summary: response.summary ?? [],
        data: response.data ?? [],
        ...orderMetadata,
        ...details,
      },
      warnings
    ),
    null,
    2
  );
}

/**
 * Output metadata fields that describe what a value means. Everything else the
 * API attaches (source tables, derivation filters, read statistics) is an
 * implementation detail that changes with source migrations.
 */
const PUBLIC_OUTPUT_FIELDS = [
  'kind',
  'metric',
  'aggregation',
  'unit',
  'per',
  'normalize',
  'dependsOn',
] as const;

export type PublicQueryMeta = NonNullable<DataQueryResponse['meta']>;

/**
 * Builds `meta` from an allowlist, so fields the API adds later are not
 * exposed until the CLI opts into them. `outputColumns` renames output
 * aliases to the row columns that carry them (the flag query's `value`
 * alias becomes its `<metric>_<aggregation>` column); other aliases drop.
 */
export function toPublicQueryMeta(
  meta: DataQueryResponse['meta'],
  outputColumns?: Readonly<Record<string, string>>
): PublicQueryMeta {
  const outputs = Object.entries(meta?.outputs ?? {}).flatMap(
    ([alias, output]) => {
      const column = outputColumns ? outputColumns[alias] : alias;
      if (!column) return [];
      const picked: DataQueryOutputMeta = {};
      for (const field of PUBLIC_OUTPUT_FIELDS) {
        if (output[field] !== undefined) {
          Object.assign(picked, { [field]: output[field] });
        }
      }
      return [[column, picked] as const];
    }
  );
  return {
    ...(outputs.length > 0 ? { outputs: Object.fromEntries(outputs) } : {}),
    ...(meta?.projects ? { projects: meta.projects } : {}),
    ...(meta?.excludedIntervals
      ? { excludedIntervals: meta.excludedIntervals }
      : {}),
    ...(meta?.effectiveTimeRange
      ? { effectiveTimeRange: meta.effectiveTimeRange }
      : {}),
  };
}

/**
 * One flat row, as the flag query prints: `timestamp`, the dimensions, the
 * remainder marker, then one column per output alias.
 */
function toFlatRow(row: DataQueryRow): Record<string, unknown> {
  return {
    ...(row.timestamp ? { timestamp: row.timestamp } : {}),
    ...row.dimensions,
    ...(row.isRemainder ? { isRemainder: true } : {}),
    ...row.values,
  };
}

/**
 * The `--data` JSON result in the flag query's layout, so both forms of
 * `vercel metrics --json` can be read the same way.
 */
export function formatDataQueryJson(
  query: Record<string, unknown>,
  response: DataQueryResponse
): string {
  return JSON.stringify(
    {
      query,
      summary: (response.summary ?? []).map(toFlatRow),
      data: (response.series ?? []).map(toFlatRow),
      queryId: response.queryId ?? null,
      meta: toPublicQueryMeta(response.meta),
    },
    null,
    2
  );
}

export function formatErrorJson(
  code: string,
  message: string,
  allowedValues?: string[],
  recovery: ErrorRecovery & {
    next?: Array<{ command: string; when?: string }>;
    cliVersion?: string;
    invocationId?: string;
    issues?: ApiIssue[];
  } = {}
): string {
  const error: { code: string; message: string; allowedValues?: string[] } = {
    code,
    message,
  };
  if (allowedValues && allowedValues.length > 0) {
    error.allowedValues = allowedValues;
  }
  return JSON.stringify({ error: { ...error, ...recovery } }, null, 2);
}

/** Errors list at most this many issues; `--json` carries all of them. */
const MAX_HUMAN_ISSUES = 5;

function projectSelectorFromArgv(argv: string[]): string | undefined {
  const args = argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--project=')) {
      return arg.slice('--project='.length);
    }
    if (arg === '--project' && i + 1 < args.length) {
      return args[i + 1];
    }
  }
}

/** True when the hint is only the command `next` already prints. */
function hintRestatesCommand(
  hint: string,
  steps: Array<{ command: string }> | undefined
): boolean {
  if (!steps?.length) return false;
  const plain = stripAnsi(hint).replace(/`/g, '').trim();
  return steps.some(step => {
    const command = step.command.trim();
    return command === plain || command.startsWith(`${plain} `);
  });
}

export function handleApiError(
  err: {
    status: number;
    code?: string;
    serverMessage?: string;
    allowedValues?: string[];
    retryAfterMs?: number | 'never';
    action?: string;
    resource?: string;
    meta?: { reason?: string };
    issues?: unknown;
  },
  jsonOutput: boolean,
  client: Client,
  overrides: Partial<Record<number, { code?: string; message: string }>> = {},
  target: { scope?: string; projectName?: string } = {}
): number {
  let code: string;
  let message: string;

  const override = overrides[err.status];
  if (override) {
    code = override.code || err.code || 'BAD_REQUEST';
    message = override.message;
  } else {
    switch (err.status) {
      case 402:
        code = err.code || 'PAYMENT_REQUIRED';
        message =
          err.serverMessage ||
          'This feature requires an Observability Plus subscription.';
        break;
      case 429:
        code = err.code || 'RATE_LIMITED';
        message =
          err.serverMessage ||
          'You have reached the metrics query rate limit. Please wait and try again. If you need a higher limit, request one from your Vercel account team.';
        break;
      case 403:
        code = 'FORBIDDEN';
        message =
          err.serverMessage && err.serverMessage !== 'Response Error'
            ? err.serverMessage
            : 'You do not have permission to query metrics for this project/team.';
        break;
      case 500:
        code = 'INTERNAL_ERROR';
        message = 'An internal error occurred. Please try again later.';
        break;
      case 504:
        code = 'TIMEOUT';
        message =
          'The query timed out. Try a shorter time range or fewer groups.';
        break;
      case 400:
        code = err.code || 'BAD_REQUEST';
        message = err.serverMessage || `API error (${err.status})`;
        break;
      default:
        code = err.code || 'BAD_REQUEST';
        message = err.serverMessage || `API error (${err.status})`;
    }
  }

  const billing =
    err.status === 402
      ? clientObservabilityPlanRecovery(
          client,
          err,
          message,
          target.projectName ?? projectSelectorFromArgv(client.argv),
          target.scope
        )
      : undefined;
  // The shared hint names the same commands unscoped; use the one that
  // matches `next` so a person is not told to buy on another team.
  const recovery: ErrorRecovery = {
    ...getErrorRecovery({ ...err, serverMessage: message }, client),
    ...(billing && { hint: billing.hint }),
  };
  const next = billing?.command
    ? [
        {
          command: buildCommandWithGlobalFlags(
            client.argv.filter(
              arg => !/^(?:--yes|--force|-y)(?:=|$)/.test(arg)
            ),
            billing.command,
            undefined,
            {
              excludeFlags: billing.excludeFlags,
              preserveProject: billing.preserveProject,
            }
          ),
          when: billing.when,
        },
      ]
    : undefined;
  if (recovery.hint && hintRestatesCommand(recovery.hint, next)) {
    delete recovery.hint;
  }
  // A validation error's message is generic; the reasons are in `issues`.
  const issues = getApiIssues(err);
  const details = {
    ...recovery,
    ...(next && { next }),
    ...(issues.length > 0 && { issues }),
    ...agentErrorMetadata(client),
  };
  trackAgentError(client, {
    reason:
      err.status === 403
        ? 'forbidden'
        : err.status === 402
          ? 'payment_required'
          : err.status === 429
            ? 'rate_limited'
            : code,
    ...recovery,
  });
  if (jsonOutput || client.nonInteractive) {
    client.stdout.write(
      formatErrorJson(code, message, err.allowedValues, details)
    );
  } else {
    // Issue rows go through `fatal()`, which indents continuation lines;
    // `print()` drops leading spaces when color is disabled.
    const issueRows = issues
      .slice(0, MAX_HUMAN_ISSUES)
      .map(issue => remoteText(issue.message));
    if (issues.length > MAX_HUMAN_ISSUES) {
      issueRows.push(`and ${issues.length - MAX_HUMAN_ISSUES} more`);
    }
    output.fatal([message, ...issueRows].join('\n'));
    if (recovery.hint) output.print(`  ${recovery.hint}\n`);
    for (const step of next ?? []) output.print(`  ${step.command}\n`);
    if (err.allowedValues && err.allowedValues.length > 0) {
      output.print(`\nAvailable values: ${err.allowedValues.join(', ')}\n`);
    }
  }
  return 1;
}
