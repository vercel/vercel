import type { JSONObject } from '@vercel-internals/types';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import output from '../../output-manager';
import { validateJsonOutput } from '../../util/output-format';
import { isAPIError } from '../../util/errors-ts';
import {
  withWarnings,
  type DeprecatedOptionWarning,
} from '../../util/renamed-option';
import type { MonitorsTelemetryClient } from '../../util/telemetry/commands/monitors';
import { monitorsAddSubcommand } from './command';
import { printRuleMutationReceipt } from './format';
import {
  resolveRulesProject,
  resolveRulesTeam,
  type AlertsScope,
} from './parse-scope';
import type {
  AlertRuleEnvelope,
  MonitorsApi,
  PublicAlertRuleType,
} from './types';
import {
  emitRulesArgParseError,
  getBodyType,
  handleRulesApiError,
  outputRulesError,
  resolveRuleBodyInput,
  rulesCollectionPath,
} from './util';
import { trackCreatedId } from '../../util/telemetry/created-id';

interface AddFlags {
  '--project'?: string;
  '--all'?: boolean;
  '--file'?: string;
  '--data'?: string;
  '--body'?: string;
  '--format'?: string;
  '--json'?: boolean;
}

function applyScopeFlag(
  client: Client,
  body: JSONObject,
  type: PublicAlertRuleType,
  scope: AlertsScope,
  flags: AddFlags,
  jsonOutput: boolean,
  warnings: ReadonlyArray<DeprecatedOptionWarning | undefined>
): number | undefined {
  if (Object.hasOwn(body, 'ruleScope')) {
    if (flags['--project'] || flags['--all']) {
      return outputRulesError(
        client,
        jsonOutput,
        'SCOPE_CONFLICT',
        'Specify monitor scope either in the body or with --project/--all, not both.',
        { warnings }
      );
    }
    return undefined;
  }

  if (flags['--project']) {
    body.ruleScope =
      type === 'custom'
        ? { type: 'project', projectId: scope.projectId! }
        : { type: 'include', projectIds: [scope.projectId!] };
    return undefined;
  }

  if (flags['--all']) {
    if (type === 'custom') {
      return outputRulesError(
        client,
        jsonOutput,
        'INVALID_SCOPE',
        'Custom monitors must target one project. Use --project <name-or-id>.',
        { warnings }
      );
    }
    body.ruleScope = { type: 'all' };
    return undefined;
  }

  return outputRulesError(
    client,
    jsonOutput,
    'MISSING_SCOPE',
    'Missing monitor scope. Add ruleScope to the body, or pass --project or --all.',
    { warnings }
  );
}

async function resolveCreateScope(
  client: Client,
  flags: AddFlags,
  jsonOutput: boolean,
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
        'monitors add'
      )
    : resolveRulesTeam(client, jsonOutput);
}

export default async function add(
  client: Client,
  argv: string[],
  api: MonitorsApi,
  telemetry?: MonitorsTelemetryClient
): Promise<number> {
  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(monitorsAddSubcommand.options)
    );
  } catch (error) {
    emitRulesArgParseError(
      client,
      error,
      'monitors add --project <name-or-id> --file <path>'
    );
    printError(error);
    return 2;
  }

  const flags = parsedArgs.flags as AddFlags;
  telemetry?.trackCliFlagAll(flags['--all']);
  telemetry?.trackCliFlagJson(flags['--json']);
  telemetry?.trackCliOptionFile(flags['--file']);
  telemetry?.trackCliOptionData(flags['--data']);
  telemetry?.trackCliOptionBody(flags['--body']);

  const format = validateJsonOutput(flags);
  if (!format.valid) {
    return outputRulesError(client, false, 'INVALID_ARGUMENTS', format.error);
  }

  const resolvedInput = await resolveRuleBodyInput(
    client,
    parsedArgs.flags,
    format.jsonOutput,
    {
      required: true,
      missingMessage:
        'Missing required option: --file <PATH> or --data <JSON>.',
    }
  );
  if (typeof resolvedInput === 'number') return resolvedInput;
  const { body, warnings } = resolvedInput;

  const type = getBodyType(body);
  if (!type) {
    return outputRulesError(
      client,
      format.jsonOutput,
      'INVALID_RULE_TYPE',
      'Create body must set a supported monitor type.',
      { warnings }
    );
  }

  if (
    Object.hasOwn(body, 'ruleScope') &&
    (flags['--project'] || flags['--all'])
  ) {
    return outputRulesError(
      client,
      format.jsonOutput,
      'SCOPE_CONFLICT',
      'Specify monitor scope either in the body or with --project/--all, not both.',
      { warnings }
    );
  }

  if (type === 'custom' && flags['--all']) {
    return outputRulesError(
      client,
      format.jsonOutput,
      'INVALID_SCOPE',
      'Custom monitors must target one project. Use --project <name-or-id>.',
      { warnings }
    );
  }

  const scope = await resolveCreateScope(
    client,
    flags,
    format.jsonOutput,
    warnings
  );
  if (typeof scope === 'number') return scope;

  const scopeError = applyScopeFlag(
    client,
    body,
    type,
    scope,
    flags,
    format.jsonOutput,
    warnings
  );
  if (scopeError !== undefined) return scopeError;

  output.spinner('Creating monitor…');
  try {
    const response = await client.fetch<AlertRuleEnvelope>(
      rulesCollectionPath(api, scope.teamId),
      { method: 'POST', body }
    );
    trackCreatedId(client, 'monitor', response[api.itemKey]?.id);
    if (format.jsonOutput) {
      client.stdout.write(
        `${JSON.stringify(withWarnings(response, warnings), null, 2)}\n`
      );
    } else {
      printRuleMutationReceipt('Created', response[api.itemKey], client.argv);
    }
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
