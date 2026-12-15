import { readFileSync } from 'fs';
import { resolve } from 'path';
import type { JSONObject } from '@vercel-internals/types';
import type Client from '../../util/client';
import { isJSONObject } from '../../util/client';
import {
  buildCommandWithGlobalFlags,
  outputAgentError,
} from '../../util/agent-output';
import {
  AGENT_REASON,
  getExitCodeForReason,
} from '../../util/agent-output-constants';
import { getExitCodeForErrorCode } from '../../util/command-validation';
import { readStdinToEnd } from '../../util/kms/parse-json-input';
import {
  getRenamedOption,
  withWarnings,
  type DeprecatedOptionWarning,
} from '../../util/renamed-option';
import output from '../../output-manager';
import type { AlertsScope } from '../alerts/resolve-alerts-scope';
import type {
  AlertRuleIssue,
  AlertRuleEnvelope,
  MonitorsApi,
  PublicAlertRule,
  PublicAlertRuleType,
} from './types';

export const MONITORS_API: MonitorsApi = {
  basePath: '/alerts/v3/monitors',
  itemKey: 'monitor',
  listKey: 'monitors',
  typesKey: 'monitorTypes',
  idKey: 'monitorId',
};

export const ALERT_RULES_API: MonitorsApi = {
  basePath: '/alerts/v3/alert-rules',
  itemKey: 'rule',
  listKey: 'rules',
  typesKey: 'ruleTypes',
  idKey: 'ruleId',
};

interface RulesCollectionOptions {
  cursor?: string;
  limit?: number;
  projectId?: string;
  type?: PublicAlertRuleType;
}

export function rulesCollectionPath(
  api: MonitorsApi,
  teamId: string,
  options: RulesCollectionOptions = {}
): string {
  const query = new URLSearchParams({ teamId });
  if (options.limit !== undefined) query.set('limit', String(options.limit));
  if (options.cursor) query.set('cursor', options.cursor);
  if (options.projectId) query.set('projectId', options.projectId);
  if (options.type) query.set('type', options.type);
  return `${api.basePath}?${query.toString()}`;
}

export function rulesItemPath(
  api: MonitorsApi,
  teamId: string,
  ruleId: string
): string {
  const query = new URLSearchParams({ teamId });
  return `${api.basePath}/${encodeURIComponent(ruleId)}?${query.toString()}`;
}

export function ruleNotificationsPath(
  api: MonitorsApi,
  teamId: string,
  ruleId: string
): string {
  const query = new URLSearchParams({ teamId });
  return `${api.basePath}/${encodeURIComponent(ruleId)}/notifications?${query.toString()}`;
}

export function rulesNotificationsPath(
  api: MonitorsApi,
  teamId: string,
  options: { limit?: number; cursor?: string } = {}
): string {
  const query = new URLSearchParams({ teamId });
  if (options.limit !== undefined) query.set('limit', String(options.limit));
  if (options.cursor) query.set('cursor', options.cursor);
  return `${api.basePath}/notifications?${query.toString()}`;
}

export function rulesNotificationLinksPath(
  api: MonitorsApi,
  teamId: string,
  ruleId: string
): string {
  const query = new URLSearchParams({ teamId });
  return `${api.basePath}/${encodeURIComponent(ruleId)}/notifications/links?${query.toString()}`;
}

export function rulesSchemaPath(
  api: MonitorsApi,
  teamId: string,
  type?: PublicAlertRuleType
): string {
  const query = new URLSearchParams({ teamId });
  if (type) query.set('type', type);
  return `${api.basePath}/schema?${query.toString()}`;
}

export async function fetchRule(
  client: Client,
  api: MonitorsApi,
  scope: AlertsScope,
  ruleId: string
): Promise<PublicAlertRule> {
  const response = await client.fetch<AlertRuleEnvelope>(
    rulesItemPath(api, scope.teamId, ruleId)
  );
  return response[api.itemKey];
}

function getIssues(error: { issues?: unknown }): AlertRuleIssue[] {
  if (!Array.isArray(error.issues)) return [];
  return error.issues.filter(
    (issue): issue is AlertRuleIssue =>
      isJSONObject(issue) &&
      typeof issue.path === 'string' &&
      typeof issue.message === 'string'
  );
}

export function outputRulesError(
  client: Client,
  jsonOutput: boolean,
  code: string,
  message: string,
  options: {
    reason?: string;
    hint?: string;
    issues?: AlertRuleIssue[];
    warnings?: ReadonlyArray<DeprecatedOptionWarning | undefined>;
  } = {}
): number {
  const issues = options.issues ?? [];
  const issueSummary = issues
    .slice(0, 5)
    .map(issue => `${issue.path || 'body'}: ${issue.message}`)
    .join('; ');

  // Without a reason, the error code says whether the input was the problem.
  const exitCode =
    options.reason !== undefined
      ? getExitCodeForReason(options.reason)
      : getExitCodeForErrorCode(code);
  outputAgentError(
    client,
    {
      status: 'error',
      reason: options.reason ?? AGENT_REASON.INVALID_ARGUMENTS,
      message,
      hint: options.hint ?? (issueSummary || undefined),
    },
    exitCode
  );

  if (jsonOutput) {
    client.stdout.write(
      `${JSON.stringify(
        withWarnings(
          { error: { code, message, ...(issues.length ? { issues } : {}) } },
          options.warnings ?? []
        ),
        null,
        2
      )}\n`
    );
  } else {
    output.fatal(
      [
        message,
        ...issues.map(issue => `  ${issue.path}: ${issue.message}`),
      ].join('\n')
    );
  }
  return exitCode;
}

export function handleRulesApiError(
  client: Client,
  err: {
    status: number;
    code?: string;
    serverMessage?: string;
    issues?: unknown;
  },
  jsonOutput: boolean,
  warnings?: ReadonlyArray<DeprecatedOptionWarning | undefined>
): number {
  const message =
    err.status === 401
      ? 'You do not have access to monitors in this team. Ensure your role can manage Alert Rules, or pass --token and --scope.'
      : err.status === 403
        ? err.serverMessage ||
          'You do not have permission to manage monitors in this team.'
        : err.status >= 500
          ? `The monitors endpoint failed (${err.status}). Re-run with --debug and share the x-vercel-id from the failed request.`
          : err.serverMessage || `API error (${err.status}).`;

  return outputRulesError(
    client,
    jsonOutput,
    err.code || 'API_ERROR',
    message,
    {
      reason:
        err.status === 401
          ? 'not_authorized'
          : err.status === 403
            ? 'forbidden'
            : err.status === 404
              ? AGENT_REASON.NOT_FOUND
              : err.status === 429
                ? 'rate_limited'
                : AGENT_REASON.API_ERROR,
      issues: getIssues(err),
      warnings,
      hint:
        err.status === 401 || err.status === 403
          ? 'Confirm the team with `vercel whoami`; use --scope <team-slug> if the monitor belongs to another team.'
          : undefined,
    }
  );
}

const LEGACY_BODY_FIELDS = ['alertTypes', 'customAlert', 'queryJsonString'];

function parseRuleBodyJson(
  client: Client,
  raw: string,
  jsonOutput: boolean,
  source: '--file' | '--data' | '--body' | 'stdin',
  warnings?: ReadonlyArray<DeprecatedOptionWarning | undefined>
): JSONObject | number {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return outputRulesError(
      client,
      jsonOutput,
      'INVALID_ARGUMENTS',
      source === 'stdin'
        ? 'Invalid JSON from stdin.'
        : source === '--data'
          ? 'Invalid JSON in --data.'
          : `Invalid JSON in ${source} file.`,
      { warnings }
    );
  }

  if (!isJSONObject(parsed)) {
    return outputRulesError(
      client,
      jsonOutput,
      'INVALID_ARGUMENTS',
      source === 'stdin'
        ? 'Stdin input must be a JSON object.'
        : source === '--data'
          ? 'The --data value must be a JSON object.'
          : `The ${source} file must contain a JSON object.`,
      { warnings }
    );
  }

  if (LEGACY_BODY_FIELDS.some(field => Object.hasOwn(parsed, field))) {
    return outputRulesError(
      client,
      jsonOutput,
      'LEGACY_ALERT_RULE_BODY',
      'This body uses the previous alert-rules shape. Rewrite it using the current schema.',
      {
        hint: 'Run `vercel monitors schema --type built-in` for examples.',
        warnings,
      }
    );
  }

  return parsed;
}

async function readRuleBodyFromFile(
  client: Client,
  filePath: string,
  jsonOutput: boolean,
  source: '--file' | '--body',
  warnings?: ReadonlyArray<DeprecatedOptionWarning | undefined>
): Promise<JSONObject | number> {
  if (filePath === '-') {
    const raw = await readStdinToEnd(client.stdin);
    if (!raw.trim()) {
      return outputRulesError(
        client,
        jsonOutput,
        'INVALID_ARGUMENTS',
        `No JSON received on stdin for ${source} -.`,
        { warnings }
      );
    }
    return parseRuleBodyJson(client, raw, jsonOutput, 'stdin', warnings);
  }

  let raw: string;
  try {
    raw = readFileSync(resolve(client.cwd, filePath), 'utf8');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return outputRulesError(
      client,
      jsonOutput,
      'INVALID_ARGUMENTS',
      `Could not read ${source} path "${filePath}": ${detail}`,
      { warnings }
    );
  }

  if (!raw.trim()) {
    return outputRulesError(
      client,
      jsonOutput,
      'INVALID_ARGUMENTS',
      `The ${source} path is empty: ${filePath}`,
      { warnings }
    );
  }

  return parseRuleBodyJson(client, raw, jsonOutput, source, warnings);
}

async function readRuleBodyFromData(
  client: Client,
  data: string,
  jsonOutput: boolean
): Promise<JSONObject | number> {
  if (data === '-') {
    const raw = await readStdinToEnd(client.stdin);
    if (!raw.trim()) {
      return outputRulesError(
        client,
        jsonOutput,
        'INVALID_ARGUMENTS',
        'No JSON received on stdin for --data -.'
      );
    }
    return parseRuleBodyJson(client, raw, jsonOutput, '--data');
  }

  if (!data.trim()) {
    return outputRulesError(
      client,
      jsonOutput,
      'INVALID_ARGUMENTS',
      'The --data option requires a non-empty JSON object.'
    );
  }

  if (data.startsWith('@')) {
    return outputRulesError(
      client,
      jsonOutput,
      'INVALID_ARGUMENTS',
      'Invalid JSON in --data. Use --file <PATH> to read from a file.'
    );
  }

  return parseRuleBodyJson(client, data, jsonOutput, '--data');
}

export async function resolveRuleBodyInput(
  client: Client,
  parsedFlags: Readonly<Record<string, unknown>>,
  jsonOutput: boolean,
  options: { required: true; missingMessage: string }
): Promise<
  | {
      body: JSONObject;
      warnings: ReadonlyArray<DeprecatedOptionWarning | undefined>;
    }
  | number
>;
export async function resolveRuleBodyInput(
  client: Client,
  parsedFlags: Readonly<Record<string, unknown>>,
  jsonOutput: boolean,
  options: { required: false }
): Promise<
  | {
      body: JSONObject | undefined;
      warnings: ReadonlyArray<DeprecatedOptionWarning | undefined>;
    }
  | number
>;
export async function resolveRuleBodyInput(
  client: Client,
  parsedFlags: Readonly<Record<string, unknown>>,
  jsonOutput: boolean,
  options: { required: boolean; missingMessage?: string }
): Promise<
  | {
      body: JSONObject | undefined;
      warnings: ReadonlyArray<DeprecatedOptionWarning | undefined>;
    }
  | number
> {
  const hasFile = parsedFlags['--file'] !== undefined;
  const hasBody = parsedFlags['--body'] !== undefined;
  const hasData = parsedFlags['--data'] !== undefined;

  if (hasData && (hasFile || hasBody)) {
    return outputRulesError(
      client,
      jsonOutput,
      'MUTUAL_EXCLUSIVITY',
      hasFile
        ? 'Cannot specify both --file and --data. Use one or the other.'
        : 'Cannot specify both --body and --data. Use --file or --data.'
    );
  }

  const fileOption = getRenamedOption(parsedFlags, '--file', '--body', {
    json: jsonOutput,
  });
  if ('error' in fileOption) {
    return outputRulesError(
      client,
      jsonOutput,
      hasFile && hasBody ? 'MUTUAL_EXCLUSIVITY' : 'INVALID_ARGUMENTS',
      fileOption.error
    );
  }

  const warnings: ReadonlyArray<DeprecatedOptionWarning | undefined> = [
    fileOption.warning,
  ];

  if (fileOption.value === undefined && !hasData) {
    if (options.required) {
      return outputRulesError(
        client,
        jsonOutput,
        'MISSING_ARGUMENTS',
        options.missingMessage ??
          'Missing required option: --file <PATH> or --data <JSON>.'
      );
    }
    return { body: undefined, warnings: [] };
  }

  const body = hasData
    ? await readRuleBodyFromData(
        client,
        parsedFlags['--data'] as string,
        jsonOutput
      )
    : await readRuleBodyFromFile(
        client,
        fileOption.value!,
        jsonOutput,
        hasBody ? '--body' : '--file',
        warnings
      );
  if (typeof body === 'number') return body;

  return { body, warnings };
}

export function getBodyType(body: JSONObject): PublicAlertRuleType | undefined {
  return body.type === 'built-in' || body.type === 'custom'
    ? body.type
    : undefined;
}

export function emitRulesArgParseError(
  client: Client,
  err: unknown,
  recoverWithProjectFlag: string
): void {
  const message = err instanceof Error ? err.message : String(err);
  const projectFlagMissingArg =
    message.includes('--project') && message.includes('requires argument');
  outputAgentError(
    client,
    {
      status: 'error',
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message: projectFlagMissingArg
        ? '`--project` requires a project name or id (for example `--project my-app`).'
        : message,
      next: [
        {
          command: buildCommandWithGlobalFlags(
            client.argv,
            projectFlagMissingArg ? recoverWithProjectFlag : 'monitors --help'
          ),
          when: projectFlagMissingArg
            ? 'Retry with a project name or id'
            : 'See valid `monitors` subcommands',
        },
      ],
    },
    2
  );
}
