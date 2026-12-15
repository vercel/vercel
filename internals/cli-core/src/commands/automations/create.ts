import { randomUUID } from 'node:crypto';
import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { createSubcommand } from './command';
import { createAutomation, handleAutomationsApiError } from './api';
import { formatPermissionsLines, printAutomationReceipt } from './format';
import {
  fail,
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

export default async function createCommand(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(client, argv, createSubcommand.options, [
    'create',
  ]);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  if (args.length > 0) {
    return usageError(
      client,
      json,
      'vercel automations create takes no positional arguments. Pass --script <FILE>.',
      ['create']
    );
  }

  const scriptSource = flags['--script'];
  if (!scriptSource) {
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        message: "Can't create an automation without --script <FILE>.",
        next: [
          step(
            client,
            ['create', '--script', '<FILE>'],
            'Provide the automation script file or - for stdin'
          ),
        ],
      },
      2
    );
  }

  const configSource = flags['--config'];
  if (scriptSource === '-' && configSource === '-') {
    return usageError(
      client,
      json,
      "Can't read both --script and --config from stdin (-).",
      ['create']
    );
  }

  let scriptContent: string;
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

  let configValues: Record<string, unknown> | undefined;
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
    configValues = configResult.value;
  }

  const team = await resolveAutomationsTeam(client, json, [
    'create',
    '--script',
    scriptSource,
  ]);
  if (typeof team === 'number') return team;

  const status = flags['--no-enable'] ? 'disabled' : 'enabled';
  const idempotencyKey = randomUUID();

  progress(client, json, 'Creating automation…');
  let automation;
  try {
    automation = await createAutomation(
      client,
      team.teamId,
      {
        script: scriptContent,
        ...(configValues !== undefined ? { configValues } : {}),
        status,
      },
      idempotencyKey
    );
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: 'create automation',
      isMutation: true,
      idempotencyKey,
      recoveryStep: step(
        client,
        ['list'],
        'List team automations to check whether it was created'
      ),
    });
  }
  output.stopSpinner();

  const nextSteps = [
    ...(automation.planTemplate.approval === 'pending'
      ? [
          step(
            client,
            ['approve', automation.id],
            'Approve standing permissions so future triggers can run'
          ),
        ]
      : []),
    step(client, ['inspect', automation.id], 'Inspect the new automation'),
  ];

  if (json) {
    return printJson(client, {
      automation,
      teamId: team.teamId,
      outcome: 'created',
      next: nextSteps,
    });
  }

  printAutomationReceipt('Created', automation.name, [
    ['Automation ID', automation.id],
    ['Status', automation.status],
    ['Approval', automation.planTemplate.approval],
  ]);

  const perms = formatPermissionsLines(
    automation.planTemplate.requestedPermissions
  );
  if (perms.length > 0) {
    output.print('\n  Requested Permissions:\n');
    for (const line of perms) {
      output.print(`    ${line}\n`);
    }
  }

  if (automation.planTemplate.approval === 'pending') {
    printHumanNextSteps([nextSteps[0]]);
  }

  printStdoutIdentifier(client, automation.id);
  return 0;
}
