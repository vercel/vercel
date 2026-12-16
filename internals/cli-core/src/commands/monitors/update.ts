import type { JSONObject } from '@vercel-internals/types';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import output from '../../output-manager';
import { validateJsonOutput } from '../../util/output-format';
import { isAPIError } from '../../util/errors-ts';
import { packageName } from '../../util/pkg-name';
import {
  withWarnings,
  type DeprecatedOptionWarning,
} from '../../util/renamed-option';
import type { MonitorsTelemetryClient } from '../../util/telemetry/commands/monitors';
import { monitorsUpdateSubcommand } from './command';
import { printRuleMutationReceipt } from './format';
import {
  resolveRulesProject,
  resolveRulesTeam,
  type AlertsScope,
} from './parse-scope';
import type {
  AlertRuleEnvelope,
  MonitorsApi,
  PublicAlertRule,
  PublicAlertRuleType,
} from './types';
import {
  emitRulesArgParseError,
  fetchRule,
  handleRulesApiError,
  outputRulesError,
  resolveRuleBodyInput,
  rulesItemPath,
} from './util';

interface UpdateFlags {
  '--project'?: string;
  '--all'?: boolean;
  '--file'?: string;
  '--data'?: string;
  '--body'?: string;
  '--format'?: string;
  '--json'?: boolean;
}

function sameScope(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function scopeForRule(
  client: Client,
  type: PublicAlertRuleType,
  scope: AlertsScope,
  flags: UpdateFlags,
  jsonOutput: boolean,
  warnings: ReadonlyArray<DeprecatedOptionWarning | undefined>
): JSONObject | number {
  if (flags['--project']) {
    return type === 'custom'
      ? { type: 'project', projectId: scope.projectId! }
      : { type: 'include', projectIds: [scope.projectId!] };
  }
  if (type === 'custom') {
    return outputRulesError(
      client,
      jsonOutput,
      'INVALID_SCOPE',
      'Custom monitors must target one project. Use --project <name-or-id>.',
      { warnings }
    );
  }
  return { type: 'all' };
}

async function resolveUpdateScope(
  client: Client,
  flags: UpdateFlags,
  jsonOutput: boolean,
  ruleId: string,
  warnings: ReadonlyArray<DeprecatedOptionWarning | undefined>
): Promise<AlertsScope | number> {
  if (flags['--project'] && flags['--all']) {
    return outputRulesError(
      client,
      jsonOutput,
      'MUTUAL_EXCLUSIVITY',
      'Cannot specify both --all and --project. Use one or the other.',
      { warnings }
    );
  }
  return flags['--project']
    ? resolveRulesProject(
        client,
        flags['--project'],
        jsonOutput,
        `monitors update ${ruleId}`
      )
    : resolveRulesTeam(client, jsonOutput);
}

function writeRuleResult(
  client: Client,
  api: MonitorsApi,
  jsonOutput: boolean,
  action: 'Updated' | 'Unchanged',
  rule: PublicAlertRule,
  warnings: ReadonlyArray<DeprecatedOptionWarning | undefined>
): void {
  if (jsonOutput) {
    client.stdout.write(
      `${JSON.stringify(
        withWarnings({ [api.itemKey]: rule }, warnings),
        null,
        2
      )}\n`
    );
  } else {
    printRuleMutationReceipt(action, rule, client.argv);
  }
}

export default async function update(
  client: Client,
  argv: string[],
  api: MonitorsApi,
  telemetry?: MonitorsTelemetryClient
): Promise<number> {
  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(monitorsUpdateSubcommand.options)
    );
  } catch (error) {
    emitRulesArgParseError(
      client,
      error,
      'monitors update <monitor-id> --project <name-or-id>'
    );
    printError(error);
    return 2;
  }

  const flags = parsedArgs.flags as UpdateFlags;
  telemetry?.trackCliFlagAll(flags['--all']);
  telemetry?.trackCliFlagJson(flags['--json']);
  telemetry?.trackCliOptionFile(flags['--file']);
  telemetry?.trackCliOptionData(flags['--data']);
  telemetry?.trackCliOptionBody(flags['--body']);

  const format = validateJsonOutput(flags);
  if (!format.valid) {
    return outputRulesError(client, false, 'INVALID_ARGUMENTS', format.error);
  }

  const ruleId = parsedArgs.args[0];
  if (!ruleId) {
    return outputRulesError(
      client,
      format.jsonOutput,
      'MISSING_ARGUMENTS',
      `Missing monitor ID. Example: ${packageName} monitors update <monitor-id> --file <path>`
    );
  }

  const hasScopeFlag = Boolean(flags['--project'] || flags['--all']);
  const resolvedInput = await resolveRuleBodyInput(
    client,
    parsedArgs.flags,
    format.jsonOutput,
    { required: false }
  );
  if (typeof resolvedInput === 'number') return resolvedInput;
  const { warnings } = resolvedInput;

  if (resolvedInput.body === undefined && !hasScopeFlag) {
    return outputRulesError(
      client,
      format.jsonOutput,
      'MISSING_ARGUMENTS',
      'Provide --file <PATH>, --data <JSON>, --project <name-or-id>, or --all.'
    );
  }

  const body = resolvedInput.body ?? ({} as JSONObject);

  if (
    Object.hasOwn(body, 'type') &&
    body.type !== 'built-in' &&
    body.type !== 'custom'
  ) {
    return outputRulesError(
      client,
      format.jsonOutput,
      'INVALID_RULE_TYPE',
      'When provided, update body type must be a supported monitor type.',
      { warnings }
    );
  }
  if (hasScopeFlag && Object.hasOwn(body, 'ruleScope')) {
    return outputRulesError(
      client,
      format.jsonOutput,
      'SCOPE_CONFLICT',
      'Specify monitor scope either in the body or with --project/--all, not both.',
      { warnings }
    );
  }

  const scope = await resolveUpdateScope(
    client,
    flags,
    format.jsonOutput,
    ruleId,
    warnings
  );
  if (typeof scope === 'number') return scope;

  try {
    let existing: PublicAlertRule | undefined;
    if (hasScopeFlag) {
      output.spinner('Fetching monitor…');
      existing = await fetchRule(client, api, scope, ruleId);
      const desiredScope = scopeForRule(
        client,
        existing.type,
        scope,
        flags,
        format.jsonOutput,
        warnings
      );
      if (typeof desiredScope === 'number') return desiredScope;

      if (!sameScope(existing.ruleScope, desiredScope)) {
        body.ruleScope = desiredScope;
      } else if (Object.keys(body).length === 0) {
        output.stopSpinner();
        writeRuleResult(
          client,
          api,
          format.jsonOutput,
          'Unchanged',
          existing,
          warnings
        );
        return 0;
      }
    }

    output.spinner('Updating monitor…');
    const response = await client.fetch<AlertRuleEnvelope>(
      rulesItemPath(api, scope.teamId, ruleId),
      { method: 'PATCH', body }
    );
    writeRuleResult(
      client,
      api,
      format.jsonOutput,
      'Updated',
      response[api.itemKey],
      warnings
    );
    return 0;
  } catch (error) {
    if (isAPIError(error)) {
      return handleRulesApiError(client, error, format.jsonOutput, warnings);
    }
    throw error;
  } finally {
    output.stopSpinner();
  }
}
