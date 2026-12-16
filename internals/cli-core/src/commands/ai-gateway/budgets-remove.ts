import type Client from '../../util/client';
import {
  removeBudget,
  budgetHintArgs,
  reportBudgetChangeError,
  parseBudgetMessage,
  parseBudgetScope,
  listScopeBudgetDefaults,
  formatBudgetCap,
} from '../../util/ai-gateway/budgets';
import { removeScopeDefault } from './budgets-scope-default';
import {
  describeApiKeyLookupError,
  findApiKeyByIdOrName,
  updateApiKeyQuota,
} from '../../util/ai-gateway/api-keys';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import { teamName } from '../../util/ai-gateway/private-inference-output';
import { requireApproval } from '../../util/approval';
import { withWarnings } from '../../util/renamed-option';
import { remoteText } from '../../util/output/remote-text';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import {
  getTeamMemberByIdentifier,
  teamMemberLabel,
} from '../../util/teams/get-team-member';
import { ProjectNotFound } from '../../util/errors-ts';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import output from '../../output-manager';
import { AiGatewayBudgetsRemoveTelemetryClient } from '../../util/telemetry/commands/ai-gateway/budgets-remove';
import { budgetsRemoveSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { isAPIError } from '../../util/errors-ts';
import { validateJsonOutput } from '../../util/output-format';

const SCOPE_NOUNS = {
  team: 'The team',
  project: 'The project',
  user: 'The user',
  'api-key': 'The API key',
} as const;

export default async function remove(client: Client, argv: string[]) {
  const telemetry = new AiGatewayBudgetsRemoveTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    budgetsRemoveSubcommand.options
  );
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }
  const { args, flags: opts } = parsedArgs;

  const isDefault = opts['--default'] as boolean | undefined;

  telemetry.trackCliArgumentScope(args[0]);
  telemetry.trackCliArgumentName(args[1]);
  telemetry.trackCliOptionConfirmName(opts['--confirm-name']);
  telemetry.trackCliFlagYes(opts['--yes']);
  telemetry.trackCliOptionMessage(opts['--message']);
  telemetry.trackCliFlagDefault(isDefault);
  telemetry.trackCliOptionFormat(opts['--format']);

  const formatResult = validateJsonOutput(opts);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  const scopeResult = parseBudgetScope(args, { isDefault });
  if ('error' in scopeResult) {
    output.error(scopeResult.error);
    return 2;
  }
  const { scope } = scopeResult;

  const messageResult = parseBudgetMessage(opts['--message']);
  if ('error' in messageResult) {
    output.error(messageResult.error);
    return 2;
  }
  const justification = messageResult.message;

  if (!(await ensureTeam(client))) {
    return 1;
  }

  if (scope.isDefault) {
    return await removeScopeDefault(client, scope.scopeType, {
      consequence: budgetsRemoveSubcommand.consequence,
      flags: opts,
      asJson,
      justification,
    });
  }

  let projectId: string | undefined;
  let userId: string | undefined;
  // The member as typed (often an email), kept out of recovery hints.
  let memberHint: { selector: string; uid: string } | undefined;
  let apiKeyId: string | undefined;
  let targetName: string | undefined;
  // A budget has no name of its own, so `--confirm-name` names what it is on.
  let confirmTarget: { identifier: string; name: string } | undefined;
  if (scope.scopeType === 'project') {
    const resolved = await getProjectByNameOrId(client, scope.name);
    if (resolved instanceof ProjectNotFound) {
      output.error(`Project not found: ${scope.name}`);
      return 1;
    }
    projectId = resolved.id;
    targetName = scope.name;
    confirmTarget = { identifier: 'project name', name: resolved.name };
  } else if (scope.scopeType === 'user') {
    const member = await getTeamMemberByIdentifier(
      client,
      client.config.currentTeam as string,
      scope.name
    );
    if (!member) {
      output.error(`Team member not found: ${scope.name}`);
      return 1;
    }
    userId = member.uid;
    memberHint = { selector: scope.name, uid: member.uid };
    targetName = teamMemberLabel(member);
    // Not the email: it can hold characters a shell runs, such as `&`.
    confirmTarget = { identifier: 'user', name: member.username || member.uid };
  } else if (scope.scopeType === 'api-key') {
    const resolved = await findApiKeyByIdOrName(client, scope.name);
    if ('error' in resolved) {
      output.error(describeApiKeyLookupError(scope.name, resolved));
      return 1;
    }
    apiKeyId = resolved.apiKey.id;
    targetName = resolved.apiKey.name || resolved.apiKey.id;
    // A key's name is free-form text that anyone on the team can set, so the
    // suggested command names the key by its ID instead.
    confirmTarget = { identifier: 'API key ID', name: resolved.apiKey.id };
  }
  confirmTarget ??= {
    identifier: 'team name',
    name: await teamName(client),
  };

  const target =
    scope.scopeType === 'team'
      ? 'the team budget'
      : `the budget for ${remoteText(targetName as string)}`;

  // Say what takes over after removal: the scope's default, or no cap at all.
  // If the lookup fails the fallback state is unknown, so nothing is claimed.
  const defaults = await listScopeBudgetDefaults(client).catch(() => null);
  const fallbackDefault = defaults?.find(
    d => d.scopeType === scope.scopeType && d.active !== false
  );
  const noun = SCOPE_NOUNS[scope.scopeType];
  const fallback = defaults
    ? fallbackDefault
      ? `${noun} falls back to the ${scope.scopeType} default (${formatBudgetCap(
          fallbackDefault.limitAmount,
          fallbackDefault.refreshPeriod
        )}).`
      : `${noun} will have no spend cap.`
    : undefined;

  const approval = await requireApproval(
    client,
    budgetsRemoveSubcommand.consequence,
    {
      kind: 'remove',
      noun: 'budget',
      identifier: confirmTarget.identifier,
      target: confirmTarget.name,
      ...(scope.scopeType !== 'team' && { team: () => teamName(client) }),
      effects: [`Removes ${target}.`, ...(fallback ? [fallback] : [])],
    },
    opts,
    {
      // What people and scripts got before: an error with exit 1 and no JSON
      // without a terminal, and exit 130 when they answer no.
      legacy: { stopExitCode: 1, stopStatus: false, declineExitCode: 130 },
      // A key chosen by its name is named by its ID in the next step too.
      ...(scope.scopeType === 'api-key' &&
        apiKeyId !== scope.name && {
          argv: replaceArg(
            client.argv,
            'api-key',
            scope.name,
            apiKeyId as string
          ),
        }),
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  output.spinner('Removing budget…');

  try {
    if (scope.scopeType === 'api-key') {
      await updateApiKeyQuota(client, apiKeyId as string, {
        archived: true,
        justification,
      });
    } else {
      await removeBudget(client, scope.scopeType, {
        projectId,
        userId,
        justification,
      });
    }
    output.stopSpinner();
    if (asJson) {
      client.stdout.write(
        `${JSON.stringify(
          withWarnings(
            {
              scopeType: scope.scopeType,
              ...(projectId ? { projectId } : {}),
              ...(userId ? { userId } : {}),
              ...(apiKeyId ? { apiKeyId } : {}),
              removed: true,
            },
            approval.warnings
          ),
          null,
          2
        )}\n`
      );
    } else {
      const removedValue =
        scope.scopeType === 'team' ? 'team budget' : `budget for ${targetName}`;
      printAlignedLabel('Removed', removedValue, { gutter: '✓' });
      if (fallbackDefault) {
        printAlignedLabel(
          'Falls back to',
          `${scope.scopeType} default (${formatBudgetCap(
            fallbackDefault.limitAmount,
            fallbackDefault.refreshPeriod
          )})`
        );
      }
      if (justification) {
        printAlignedLabel('Reason', justification);
      }
    }
    return 0;
  } catch (err: unknown) {
    output.stopSpinner();
    if (isAPIError(err)) {
      return reportBudgetChangeError(
        client,
        err,
        'remove',
        budgetHintArgs(client, memberHint)
      );
    }
    throw err;
  }
}

/** `argv` with the first `from` after `after` replaced by `to`. */
function replaceArg(
  argv: string[],
  after: string,
  from: string,
  to: string
): string[] {
  const index = argv.indexOf(from, argv.indexOf(after) + 1);
  if (index === -1) {
    return argv;
  }
  const replaced = [...argv];
  replaced[index] = to;
  return replaced;
}
