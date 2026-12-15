import type Client from '../../util/client';
import output from '../../output-manager';
import { remoteText } from '../../util/output/remote-text';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { globalCommandOptions } from '../../util/arg-common';
import { effectsDigest, requireApproval } from '../../util/approval';
import type { JsonWarning } from '../../util/json-output';
import { updateSubcommand } from './command';
import {
  getAutomationById,
  handleAutomationsApiError,
  updateAutomation,
} from './api';
import { printAutomationReceipt } from './format';
import {
  emitWarnings,
  fail,
  parseSetConfigValues,
  parseSubcommand,
  printHumanNextSteps,
  printJson,
  printStdoutIdentifier,
  progress,
  readJsonObjectInput,
  readTextInput,
  resolveAutomationsTeam,
  step,
  usageError,
} from './shared';
import { readAutomationArg, resolveAutomationOrFail } from './target';

const SET_PLACEHOLDER = '<SETTING>';

const UPDATE_VALUE_OPTIONS = new Set<string>(
  [...globalCommandOptions, ...updateSubcommand.options].flatMap(option => {
    if (option.type === Boolean) return [];
    const names = [`--${option.name}`];
    if (option.shorthand) names.push(`-${option.shorthand}`);
    return names;
  })
);

function redactSetArgsForApproval(argv: string[]): {
  argv: string[];
  redacted: boolean;
} {
  const result = argv.slice(0, 2);
  let redacted = false;
  let afterDoubleDash = false;

  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (afterDoubleDash) {
      result.push(arg);
      continue;
    }
    if (arg === '--') {
      afterDoubleDash = true;
      result.push(arg);
      continue;
    }
    if (arg === '--set') {
      result.push('--set');
      if (i + 1 < argv.length) {
        result.push(SET_PLACEHOLDER);
        i++;
        redacted = true;
      }
      continue;
    }
    if (arg.startsWith('--set=')) {
      result.push(`--set=${SET_PLACEHOLDER}`);
      redacted = true;
      continue;
    }
    result.push(arg);
    if (
      !arg.includes('=') &&
      UPDATE_VALUE_OPTIONS.has(arg) &&
      i + 1 < argv.length
    ) {
      result.push(argv[++i]);
    }
  }

  return { argv: result, redacted };
}

export default async function updateCommand(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(client, argv, updateSubcommand.options, [
    'update',
  ]);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  const target = readAutomationArg(client, json, args, 'update');
  if (typeof target === 'number') return target;

  const scriptSource = flags['--script'];
  const configSource = flags['--config'];
  const setEntries = flags['--set'] as string[] | undefined;

  if (configSource !== undefined && setEntries && setEntries.length > 0) {
    return usageError(
      client,
      json,
      "Can't use --config and --set together. Use --config to replace all config values or --set to update individual keys.",
      ['update']
    );
  }

  if (
    scriptSource === undefined &&
    configSource === undefined &&
    (!setEntries || setEntries.length === 0)
  ) {
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        message:
          'Specify at least one change: --script <FILE>, --config <FILE>, or --set <KEY=VALUE>.',
        next: [step(client, ['update', '--help'], 'See update options')],
      },
      2
    );
  }

  if (scriptSource === '-' && configSource === '-') {
    return usageError(
      client,
      json,
      "Can't read both --script and --config from stdin (-).",
      ['update']
    );
  }

  let scriptContent: string | undefined;
  if (scriptSource !== undefined) {
    try {
      scriptContent = await readTextInput(client, scriptSource);
    } catch (err) {
      return fail(
        client,
        json,
        {
          reason: AGENT_REASON.FILE_NOT_FOUND,
          message: `Couldn't read script from "${scriptSource}": ${err instanceof Error ? err.message : String(err)}`,
        },
        2
      );
    }
  }

  let fullConfigReplacement: Record<string, unknown> | undefined;
  if (configSource !== undefined) {
    const configResult = await readJsonObjectInput(
      client,
      configSource,
      'Config'
    );
    if (!configResult.ok) {
      return fail(
        client,
        json,
        {
          reason: AGENT_REASON.INVALID_INPUT,
          message: configResult.message,
        },
        2
      );
    }
    fullConfigReplacement = configResult.value;
  }

  const team = await resolveAutomationsTeam(client, json, ['update', target]);
  if (typeof team === 'number') return team;

  const existing = await resolveAutomationOrFail(
    client,
    team.teamId,
    json,
    target,
    `update automation ${target}`
  );
  if (typeof existing === 'number') return existing;

  // Enforce server-declared capabilities before mutating
  if (
    scriptContent !== undefined &&
    !existing.capabilities.replaceScript.allowed
  ) {
    const cap = existing.capabilities.replaceScript;
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.OPERATION_NOT_ALLOWED,
        message: `Can't replace the script for automation "${existing.name}".`,
        detail: cap.reason,
        data: {
          ...(cap.reason ? { reason: cap.reason } : {}),
          ...(cap.link ? { link: cap.link } : {}),
        },
      },
      1
    );
  }

  const hasConfigChange =
    fullConfigReplacement !== undefined ||
    (setEntries !== undefined && setEntries.length > 0);
  if (hasConfigChange && !existing.capabilities.setConfig.allowed) {
    const cap = existing.capabilities.setConfig;
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.OPERATION_NOT_ALLOWED,
        message: `Can't update configuration for automation "${existing.name}".`,
        detail: cap.reason,
        data: {
          ...(cap.reason ? { reason: cap.reason } : {}),
          ...(cap.link ? { link: cap.link } : {}),
        },
      },
      1
    );
  }

  let nextConfigValues: Record<string, unknown> | undefined =
    fullConfigReplacement;
  let parsedSetPatch: Record<string, unknown> | undefined;
  if (setEntries && setEntries.length > 0) {
    const parsedSet = parseSetConfigValues(setEntries, existing.config.schema);
    if (!parsedSet.ok) {
      return fail(
        client,
        json,
        {
          reason: AGENT_REASON.INVALID_INPUT,
          message: parsedSet.message,
        },
        2
      );
    }
    parsedSetPatch = parsedSet.patch;
    nextConfigValues = {
      ...existing.config.values,
      ...parsedSetPatch,
    };
  }

  const warnings: JsonWarning[] = [];

  // Replacing a script requires confirmation when it ends dashboard visual
  // form editing (`replaceScript.warning`) or resets standing permissions on
  // an enabled automation (where new triggers will fail until re-approved).
  const dashboardFormWarning =
    scriptContent !== undefined
      ? existing.capabilities.replaceScript.warning
      : undefined;
  const resetsLiveApprovals =
    scriptContent !== undefined &&
    existing.status === 'enabled' &&
    existing.planTemplate.approval === 'approved';

  let currentAutomation = existing;
  if (dashboardFormWarning || resetsLiveApprovals) {
    const safeName = remoteText(existing.name);
    const safeId = remoteText(existing.id);
    const redactedApproval = redactSetArgsForApproval(client.argv);
    const effects = [
      `Replaces the script for automation "${safeName}" (${safeId}).`,
      ...(dashboardFormWarning
        ? ['Replacing this script ends visual form editing in the dashboard.']
        : []),
      ...(resetsLiveApprovals
        ? [
            'Resets standing permissions to pending; new triggers will fail until re-approved.',
          ]
        : [
            'Replacing the script creates new pending permissions requiring re-approval.',
          ]),
    ];
    const approval = await requireApproval(
      client,
      updateSubcommand.consequence,
      {
        kind: 'change',
        action: dashboardFormWarning
          ? 'replace dashboard-form script'
          : 'replace script on enabled automation',
        noun: 'automation',
        label: 'Automation',
        identifier: 'ID',
        target: existing.id,
        team: async () => remoteText(await team.getTeamName()),
        summary: dashboardFormWarning
          ? `Replace the script for automation ${safeId}, ending visual form editing in the dashboard.`
          : `Replace the script for enabled automation ${safeId}; standing permissions will reset to pending until re-approved.`,
        digest: effectsDigest({
          automationId: existing.id,
          name: existing.name,
          ...(dashboardFormWarning ? { warning: dashboardFormWarning } : {}),
          ...(resetsLiveApprovals
            ? {
                status: existing.status,
                approval: existing.planTemplate.approval,
                scriptDigest: existing.planTemplate.scriptDigest,
              }
            : {}),
          script: scriptContent,
          configValues: nextConfigValues,
        }),
        effects,
      },
      flags,
      redactedApproval.redacted
        ? {
            argv: redactedApproval.argv,
            placeholders: [SET_PLACEHOLDER],
            note: `Replace each ${SET_PLACEHOLDER} with the key=value pair.`,
          }
        : undefined
    );
    if (!approval.approved) {
      return approval.exitCode;
    }
    warnings.push(...approval.warnings);
    if (dashboardFormWarning) {
      warnings.push({
        reason: AGENT_REASON.DASHBOARD_FORM_REPLACED,
        message:
          'Replacing this script ends visual form editing in the dashboard.',
      });
    }

    if (approval.prompted) {
      try {
        currentAutomation = await getAutomationById(
          client,
          team.teamId,
          existing.id
        );
      } catch (err) {
        return handleAutomationsApiError(client, json, err, {
          action: `refresh automation ${existing.name}`,
          targetId: existing.id,
          resourceKind: 'automation',
        });
      }
      if (!currentAutomation.capabilities.replaceScript.allowed) {
        const cap = currentAutomation.capabilities.replaceScript;
        return fail(
          client,
          json,
          {
            reason: AGENT_REASON.OPERATION_NOT_ALLOWED,
            message: `Can't replace the script for automation "${currentAutomation.name}".`,
            detail: cap.reason,
            data: {
              ...(cap.reason ? { reason: cap.reason } : {}),
              ...(cap.link ? { link: cap.link } : {}),
            },
          },
          1
        );
      }
      if (parsedSetPatch !== undefined) {
        nextConfigValues = {
          ...currentAutomation.config.values,
          ...parsedSetPatch,
        };
      }
    }
  }

  const ifMatch = currentAutomation.etag ?? currentAutomation.revision;
  progress(
    client,
    json,
    `Updating automation ${remoteText(currentAutomation.name)}…`
  );
  let updated;
  try {
    updated = await updateAutomation(
      client,
      team.teamId,
      currentAutomation.id,
      {
        ...(scriptContent !== undefined ? { script: scriptContent } : {}),
        ...(nextConfigValues !== undefined
          ? { configValues: nextConfigValues }
          : {}),
      },
      ifMatch ? { ifMatch } : undefined
    );
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: `update automation ${currentAutomation.name}`,
      isMutation: true,
      targetId: currentAutomation.id,
      resourceKind: 'automation',
      recoveryStep: step(
        client,
        ['inspect', currentAutomation.id],
        'Inspect the automation to check its current state'
      ),
    });
  }
  output.stopSpinner();

  if (
    updated.status === 'enabled' &&
    updated.planTemplate.approval === 'pending' &&
    (currentAutomation.planTemplate.approval !== 'pending' ||
      scriptContent !== undefined)
  ) {
    warnings.push({
      reason: AGENT_REASON.PLAN_APPROVAL_PENDING,
      message: `Standing permissions for "${remoteText(updated.name)}" are now pending approval. New triggers will fail until approved.`,
    });
  }

  emitWarnings(json, warnings);

  const nextSteps = [
    ...(updated.planTemplate.approval === 'pending'
      ? [
          step(
            client,
            ['approve', updated.id],
            'Approve updated standing permissions'
          ),
        ]
      : []),
    step(client, ['inspect', updated.id], 'Inspect the updated automation'),
  ];

  if (json) {
    return printJson(client, {
      automation: updated,
      teamId: team.teamId,
      outcome: 'updated',
      ...(warnings.length > 0 ? { warnings } : {}),
      next: nextSteps,
    });
  }

  printAutomationReceipt('Updated', updated.name, [
    ['Automation ID', updated.id],
    ['Status', updated.status],
    ['Approval', updated.planTemplate.approval],
  ]);
  if (updated.planTemplate.approval === 'pending') {
    printHumanNextSteps([nextSteps[0]]);
  }
  printStdoutIdentifier(client, updated.id);
  return 0;
}
