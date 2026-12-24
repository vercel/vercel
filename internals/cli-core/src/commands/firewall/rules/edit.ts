import chalk from 'chalk';
import type Client from '../../../util/client';
import type { Project } from '@vercel-internals/types';
import output from '../../../output-manager';
import { rulesEditSubcommand } from '../command';
import {
  withGlobalFlags,
  parseSubcommandArgs,
  confirmAction,
  detectExistingDraft,
  offerAutoPublish,
  resolveRule,
  printActionImpactWarning,
  resolveFirewallScope,
  failPriorityProjectGate,
  mapFirewallApiError,
  failFirewall,
  getRulePayload,
} from '../shared';
import listFirewallConfigs from '../../../util/firewall/list-firewall-configs';
import patchFirewallDraft from '../../../util/firewall/patch-firewall-draft';
import type { FirewallScope } from '../../../util/firewall/scope';
import { projectScope } from '../../../util/firewall/scope';
import generateFirewallRule from '../../../util/firewall/generate-firewall-rule';
import { parseConditionFlags } from '../../../util/firewall/parse-conditions';
import {
  VALID_ACTIONS,
  VALID_DURATIONS,
  type FirewallActionType,
} from '../../../util/firewall/condition-types';
import { buildActionFromFlags } from '../../../util/firewall/build-action';
import {
  RESPONSE_CONDITIONS_REMOVED_WITH_RATE_LIMIT,
  RESPONSE_CONDITION_GIVEN_TWICE,
  addResponseConditionsToGroups,
  getUnevenResponseConditionsWarning,
  hasResponseCondition,
  parseResponseConditionFlags,
  setResponseConditions,
  splitSharedResponseConditions,
  validateResponseConditions,
} from '../../../util/firewall/response-conditions';
import {
  formatRuleExpanded,
  formatActionDisplay,
} from '../../../util/firewall/format';
import type { FirewallRule } from '../../../util/firewall/types';
import { runInteractiveEditLoop } from './edit-interactive';
import { readOnOffOption } from '../../../util/on-off-option';
import { editManagedBotRule } from './edit-managed-bot';
import {
  formatManagedBotAction,
  getManagedBotRules,
  resolveManagedBotRuleId,
} from '../../../util/firewall/managed-bot-rules';
import stamp from '../../../util/output/stamp';
import { outputAgentError } from '../../../util/agent-output';
import { AGENT_REASON } from '../../../util/agent-output-constants';

export default async function edit(client: Client, argv: string[]) {
  const parsed = await parseSubcommandArgs(
    argv,
    rulesEditSubcommand,
    client,
    'rules update'
  );
  if (typeof parsed === 'number') return parsed;

  let identifier = parsed.args[0] as string | undefined;
  const category = parsed.flags['--category'];
  if (category !== undefined) {
    if (
      parsed.flags['--team-level'] ||
      (identifier && resolveManagedBotRuleId(identifier) !== 'ai-bots')
    ) {
      return failFirewall(client, {
        message:
          '--category is only supported for the project-level AI Bots ruleset.',
        reason: AGENT_REASON.INVALID_ARGUMENTS,
      });
    }
  }

  const scope = await resolveFirewallScope(client, parsed.flags);
  if (typeof scope === 'number') return scope;

  // Resolve the rule
  output.spinner(`Fetching rules for ${chalk.bold(scope.displayName)}`);

  const { active, draft } = await listFirewallConfigs(client, scope);

  const config = draft ?? active;
  const currentRules = draft?.rules || active?.rules || [];
  const managedRules =
    scope.type === 'project' ? getManagedBotRules(config) : [];

  // If no identifier provided, let interactive users pick from a list
  if (!identifier) {
    output.stopSpinner();

    if (client.nonInteractive || !client.stdin.isTTY) {
      output.error(
        `Missing required argument: <name-or-id>. Run ${chalk.cyan(withGlobalFlags(client, 'firewall rules list', scope))} to see all rules.`
      );
      return 2;
    }

    if (currentRules.length === 0 && managedRules.length === 0) {
      output.error(
        'No custom rules configured. Create one first with `vercel firewall rules add`.'
      );
      return 1;
    }

    const selectedId = await client.input.select({
      message: 'Select a rule to update:',
      choices: [
        ...managedRules
          .filter(r => category === undefined || r.id === 'ai-bots')
          .map(r => ({
            value: r.id,
            name: r.action
              ? `${r.name} — ${formatManagedBotAction(r.action)} (${r.id})`
              : `${r.name} (${r.id})`,
          })),
        ...(category === undefined ? currentRules : []).map(r => ({
          value: r.id,
          name: `${r.name} [${r.active ? 'Enabled' : 'Disabled'}] — ${formatActionDisplay(r.action)}`,
        })),
      ],
    });

    const selectedManaged = resolveManagedBotRuleId(selectedId);
    if (selectedManaged) {
      return editManagedBotRule(client, {
        id: selectedManaged,
        flags: parsed.flags,
        scope,
        config,
      });
    }

    const selected = currentRules.find(r => r.id === selectedId);
    if (!selected) {
      output.error('No rule selected');
      return 1;
    }
    // Keep the id the picker already disambiguated. A name would fall
    // through to `resolveManagedBotRuleId` and reroute a custom rule named
    // "AI Bots" (or another reserved alias) onto the managed setting.
    identifier = selected.id;
  }

  const managedId =
    scope.type === 'project' ? resolveManagedBotRuleId(identifier) : undefined;
  if (managedId) {
    output.stopSpinner();
    return editManagedBotRule(client, {
      id: managedId,
      flags: parsed.flags,
      scope,
      config,
    });
  }

  const matches = resolveRule(currentRules, identifier);

  if (matches.length === 0) {
    output.error(
      `No rule found for "${identifier}". Run ${chalk.cyan(withGlobalFlags(client, 'firewall rules list', scope))} to view all rules.`
    );
    return 1;
  }

  let originalRule = matches[0];

  if (matches.length > 1) {
    output.stopSpinner();
    if (client.nonInteractive || !client.stdin.isTTY) {
      output.error(
        `Multiple rules match "${identifier}". Specify the full rule ID to disambiguate.`
      );
      return 1;
    }

    const selectedId = await client.input.select({
      message: `Multiple rules match "${identifier}". Select one:`,
      choices: matches.map(r => ({
        value: r.id,
        name: `${r.name} [${r.active ? 'Enabled' : 'Disabled'}] (${r.id})`,
      })),
    });

    const selected = matches.find(r => r.id === selectedId);
    if (!selected) {
      output.error('No rule selected');
      return 1;
    }
    originalRule = selected;
  }

  output.stopSpinner();

  // Mode dispatch
  const aiPrompt = parsed.flags['--ai'] as string | undefined;
  const jsonInput = getRulePayload(parsed.flags);
  if (typeof jsonInput === 'number') return jsonInput;
  const conditionFlags = parsed.flags['--condition'] as string[] | undefined;

  // Mutual exclusivity
  const modeCount = [aiPrompt, jsonInput, conditionFlags].filter(
    Boolean
  ).length;
  if (modeCount > 1) {
    output.error(
      'Cannot use --ai, --data, and --condition together. Use only one mode.'
    );
    return 1;
  }

  const removeResponseConditions = Boolean(
    parsed.flags['--no-rate-limit-response-condition']
  );
  if (
    (parsed.flags['--rate-limit-response-condition'] ||
      removeResponseConditions) &&
    (aiPrompt || jsonInput)
  ) {
    return failFirewall(client, {
      message:
        '--rate-limit-response-condition and --no-rate-limit-response-condition cannot be used with --ai or --data.',
    });
  }
  if (
    parsed.flags['--rate-limit-response-condition'] &&
    removeResponseConditions
  ) {
    return failFirewall(client, {
      message:
        'Use either --rate-limit-response-condition or --no-rate-limit-response-condition, not both.',
    });
  }

  // AI mode — blocked for agents/non-interactive (AI output requires human review)
  if (aiPrompt) {
    // AI generation is project-only (its endpoint requires a project)
    if (scope.type === 'team') {
      output.error(
        'AI mode is not available with --team-level. Use --data or option-based editing instead.'
      );
      return 1;
    }

    if (client.nonInteractive || !client.stdin.isTTY) {
      if (client.nonInteractive) {
        outputAgentError(client, {
          status: 'error',
          reason: 'ai_not_available',
          message:
            'AI mode is not available in non-interactive mode. AI-generated changes require human review. Use --data or option-based editing instead.',
          next: [
            {
              command: withGlobalFlags(
                client,
                `firewall rules update "${identifier}" --action challenge --yes`
              ),
              when: 'edit with options',
            },
            {
              command: withGlobalFlags(
                client,
                `firewall rules update "${identifier}" --data '{"name":"...","conditionGroup":[...],"action":{...}}' --yes`
              ),
              when: 'edit with JSON',
            },
          ],
        });
      }
      output.error(
        'AI mode is not available in non-interactive mode. Use --data or option-based editing instead.'
      );
      return 1;
    }

    return handleAIEdit(
      client,
      {
        id: scope.projectId,
        name: scope.displayName,
        tier: scope.tier,
      },
      scope.teamId,
      originalRule,
      {
        prompt: aiPrompt,
        skipPrompts: !!parsed.flags['--yes'],
      }
    );
  }

  // JSON mode
  if (jsonInput) {
    return handleJsonEdit(client, parsed, originalRule, jsonInput, scope);
  }

  // Flag overrides
  const hasEditFlags =
    conditionFlags ||
    parsed.flags['--action'] ||
    parsed.flags['--name'] ||
    parsed.flags['--description'] !== undefined ||
    parsed.flags['--duration'] ||
    parsed.flags['--enable'] ||
    parsed.flags['--no-enable'] ||
    parsed.flags['--enabled'] ||
    parsed.flags['--disabled'] ||
    parsed.flags['--rate-limit-algo'] ||
    parsed.flags['--rate-limit-window'] ||
    parsed.flags['--rate-limit-requests'] ||
    parsed.flags['--rate-limit-keys'] ||
    parsed.flags['--rate-limit-action'] ||
    parsed.flags['--rate-limit-response-condition'] ||
    parsed.flags['--no-rate-limit-response-condition'] ||
    parsed.flags['--redirect-url'] ||
    parsed.flags['--redirect-permanent'];

  if (hasEditFlags) {
    return handleFlagEdit(client, parsed, originalRule, argv, scope);
  }

  // Interactive mode
  if (client.stdin.isTTY && !client.nonInteractive) {
    // Show current rule
    output.print(`\n${chalk.bold('Current rule:')}\n`);
    output.print(`${formatRuleExpanded(originalRule)}\n\n`);

    const mode = await client.input.select({
      message: 'How would you like to update this rule?',
      choices: [
        // AI generation is project-only (its endpoint requires a project)
        ...(scope.type === 'project'
          ? [{ value: 'ai', name: 'Describe changes (AI-powered)' }]
          : []),
        { value: 'manual', name: 'Edit manually (field by field)' },
      ],
    });

    if (mode === 'ai' && scope.type === 'project') {
      return handleAIEdit(
        client,
        {
          id: scope.projectId,
          name: scope.displayName,
          tier: scope.tier,
        },
        scope.teamId,
        originalRule,
        {
          skipPrompts: false,
        }
      );
    }

    // Manual edit
    const modified = await runInteractiveEditLoop(client, originalRule, scope);
    if (!modified) {
      output.log('Canceled');
      return 0;
    }

    // Check for changes
    if (JSON.stringify(modified) === JSON.stringify(originalRule)) {
      output.log('No changes detected.');
      return 0;
    }

    return saveEdit(client, scope, originalRule, modified, parsed, {
      skipConfirm: true,
    });
  }

  // Non-interactive with no flags
  if (client.nonInteractive) {
    outputAgentError(client, {
      status: 'error',
      reason: 'missing_flags',
      message:
        'No edit options provided. Use --data, --condition, --action, --name, etc.',
      next: [
        {
          command: withGlobalFlags(
            client,
            `firewall rules update "${identifier}" --action challenge --yes`
          ),
          when: 'edit with options',
        },
        {
          command: withGlobalFlags(
            client,
            `firewall rules update "${identifier}" --data '{"name":"...","conditionGroup":[...],"action":{"mitigate":{"action":"deny"}}}' --yes`
          ),
          when: 'edit with JSON',
        },
      ],
    });
  }
  output.error(
    'Interactive mode is not available. Use --data or option-based editing.'
  );
  return 2;
}

// --- AI Edit ---

async function handleAIEdit(
  client: Client,
  project: Pick<Project, 'id' | 'name' | 'tier'>,
  teamId: string | undefined,
  originalRule: FirewallRule,
  opts: { prompt?: string; skipPrompts?: boolean }
): Promise<number> {
  let prompt = opts.prompt;
  if (!prompt) {
    if (!client.stdin.isTTY || client.nonInteractive) {
      output.error('--ai requires a description.');
      return 1;
    }
    prompt = await client.input.text({
      message: 'Describe the changes you want:',
      validate: (val: string) =>
        val.trim() ? true : 'Please describe the changes.',
    });
  }

  let currentRule: FirewallRule = JSON.parse(JSON.stringify(originalRule));

  for (;;) {
    output.spinner('Generating changes with AI...');

    try {
      const response = await generateFirewallRule(
        client,
        project.id,
        { prompt, currentRule },
        { teamId }
      );

      output.stopSpinner();

      if (response.error) {
        if (client.stdin.isTTY && !client.nonInteractive && !opts.skipPrompts) {
          const retryChoice = await client.input.select({
            message: `AI could not update the rule: ${response.error}`,
            choices: [
              {
                value: 'retry',
                name: 'Try again with a different description',
              },
              { value: 'cancel', name: 'Cancel' },
            ],
          });
          if (retryChoice === 'cancel') {
            output.log('Canceled');
            return 0;
          }
          prompt = await client.input.text({
            message: 'Describe the changes you want:',
            validate: (val: string) =>
              val.trim() ? true : 'Please describe the changes.',
          });
          continue;
        }
        output.error(`AI could not update the rule: ${response.error}`);
        return 1;
      }

      if (!response.rule) {
        if (client.stdin.isTTY && !client.nonInteractive && !opts.skipPrompts) {
          const retryChoice = await client.input.select({
            message: 'AI did not return a rule.',
            choices: [
              {
                value: 'retry',
                name: 'Try again with a different description',
              },
              { value: 'cancel', name: 'Cancel' },
            ],
          });
          if (retryChoice === 'cancel') {
            output.log('Canceled');
            return 0;
          }
          prompt = await client.input.text({
            message: 'Describe the changes you want:',
            validate: (val: string) =>
              val.trim() ? true : 'Please describe the changes.',
          });
          continue;
        }
        output.error('AI did not return a rule.');
        return 1;
      }

      currentRule = { ...response.rule, id: originalRule.id };
      break;
    } catch (e: unknown) {
      output.stopSpinner();
      const error = e as { message?: string };
      if (!client.stdin.isTTY || client.nonInteractive) {
        output.error(error.message || 'Failed to generate changes');
        return 1;
      }

      const retryChoice = await client.input.select({
        message: `Generation failed: ${error.message || 'Unknown error'}`,
        choices: [
          { value: 'retry', name: 'Try again' },
          { value: 'cancel', name: 'Cancel' },
        ],
      });
      if (retryChoice === 'cancel') {
        output.log('Canceled');
        return 0;
      }
    }
  }

  // Show preview
  output.print(`\n${formatRuleExpanded(currentRule)}\n\n`);

  // Auto-save with --yes
  if (opts.skipPrompts) {
    return saveEdit(
      client,
      projectScope(project, teamId),
      originalRule,
      currentRule,
      {
        flags: { '--yes': true },
      }
    );
  }

  // Review menu
  for (;;) {
    let choice: string;
    try {
      choice = await client.input.select({
        message: 'What would you like to do?',
        choices: [
          { value: 'save', name: 'Save changes' },
          { value: 'edit-ai', name: 'Edit with AI (describe more changes)' },
          { value: 'edit-manual', name: 'Edit manually (field by field)' },
          { value: 'discard', name: 'Discard' },
        ],
      });
    } catch {
      return 1;
    }

    if (choice === 'save') {
      return saveEdit(
        client,
        projectScope(project, teamId),
        originalRule,
        currentRule,
        {
          flags: {},
        },
        { skipConfirm: true }
      );
    }

    if (choice === 'edit-ai') {
      prompt = await client.input.text({
        message: 'Describe the changes you want:',
        validate: (val: string) =>
          val.trim() ? true : 'Please describe the changes.',
      });

      output.spinner('Regenerating...');

      try {
        const response = await generateFirewallRule(
          client,
          project.id,
          { prompt, currentRule },
          { teamId }
        );

        output.stopSpinner();

        if (response.error || !response.rule) {
          output.error(
            `AI could not update the rule: ${response.error || 'No rule returned'}`
          );
          continue;
        }

        currentRule = { ...response.rule, id: originalRule.id };
        output.print(`\n${formatRuleExpanded(currentRule)}\n\n`);
        continue;
      } catch (e: unknown) {
        output.stopSpinner();
        const error = e as { message?: string };
        output.error(error.message || 'Failed to regenerate');
        continue;
      }
    }

    if (choice === 'edit-manual') {
      const modified = await runInteractiveEditLoop(
        client,
        currentRule,
        projectScope(project, teamId)
      );
      if (!modified) {
        continue; // Back to review menu
      }
      currentRule = modified;
      output.print(`\n${formatRuleExpanded(currentRule)}\n\n`);
      continue;
    }

    if (choice === 'discard') {
      output.log('Discarded');
      return 0;
    }
  }
}

// --- JSON Edit ---

async function handleJsonEdit(
  client: Client,
  parsed: { args: string[]; flags: Record<string, unknown> },
  originalRule: FirewallRule,
  jsonStr: string,
  scope: FirewallScope
): Promise<number> {
  let ruleData: Record<string, unknown>;
  try {
    ruleData = JSON.parse(jsonStr);
  } catch {
    output.error('Invalid JSON. Please provide a valid JSON object.');
    return 2;
  }

  // Validate required fields
  if (!ruleData.name || typeof ruleData.name !== 'string') {
    output.error('JSON must include a "name" field (string).');
    return 1;
  }
  if (!ruleData.conditionGroup || !Array.isArray(ruleData.conditionGroup)) {
    output.error('JSON must include a "conditionGroup" field (array).');
    return 1;
  }
  if (!ruleData.action || typeof ruleData.action !== 'object') {
    output.error('JSON must include an "action" field (object).');
    return 1;
  }
  if ((ruleData.name as string).length > 160) {
    output.error('Rule name must be 160 characters or less.');
    return 1;
  }
  if (ruleData.description !== undefined && ruleData.description !== null) {
    if (typeof ruleData.description !== 'string') {
      output.error('JSON "description" field must be a string.');
      return 2;
    }
    if (ruleData.description.length > 256) {
      output.error('Rule description must be 256 characters or less.');
      return 1;
    }
  }
  // Validate action structure
  const actionObj = ruleData.action as Record<string, unknown>;
  if (!actionObj.mitigate || typeof actionObj.mitigate !== 'object') {
    output.error(
      'action must have a "mitigate" field. Example: { "mitigate": { "action": "deny" } }'
    );
    return 1;
  }
  const mitigateObj = actionObj.mitigate as Record<string, unknown>;
  if (!mitigateObj.action || typeof mitigateObj.action !== 'string') {
    output.error(
      'action.mitigate must have an "action" field (string). Valid: deny, challenge, rate_limit, log, redirect.'
    );
    return 1;
  }

  const modified: FirewallRule = {
    id: originalRule.id,
    name: ruleData.name as string,
    description: ruleData.description as string | undefined,
    active:
      ruleData.active !== undefined
        ? ruleData.active !== false
        : originalRule.active !== false,
    conditionGroup: ruleData.conditionGroup as FirewallRule['conditionGroup'],
    action: ruleData.action as FirewallRule['action'],
  };

  return saveEdit(client, scope, originalRule, modified, parsed);
}

// --- Flag Edit ---

function extractConditionFlags(argv: string[]): string[] {
  const result: string[] = [];
  let i = 0;
  while (i < argv.length) {
    if (argv[i] === '--or') {
      result.push('--or');
      i++;
    } else if (argv[i] === '--condition' && i + 1 < argv.length) {
      result.push(argv[i + 1]);
      i += 2;
    } else if (argv[i].startsWith('--condition=')) {
      result.push(argv[i].slice('--condition='.length));
      i++;
    } else {
      i++;
    }
  }
  return result;
}

async function handleFlagEdit(
  client: Client,
  parsed: { args: string[]; flags: Record<string, unknown> },
  originalRule: FirewallRule,
  rawArgv: string[],
  scope: FirewallScope
): Promise<number> {
  // Clone the original rule
  const modified: FirewallRule = JSON.parse(JSON.stringify(originalRule));

  // Apply flag overrides
  const newName = parsed.flags['--name'] as string | undefined;
  if (newName) {
    if (newName.length > 160) {
      output.error('Rule name must be 160 characters or less.');
      return 1;
    }
    modified.name = newName;
  }

  if (parsed.flags['--description'] !== undefined) {
    const desc = parsed.flags['--description'] as string;
    if (desc.length > 256) {
      output.error('Description must be 256 characters or less.');
      return 1;
    }
    modified.description = desc === '' ? undefined : desc;
  }

  const enable = readOnOffOption(client, parsed.flags, {
    on: '--enable',
    off: '--no-enable',
    oldOn: '--enabled',
    oldOff: '--disabled',
  });
  if ('error' in enable) {
    output.error(enable.error);
    return 2;
  }
  if (enable.value !== undefined) {
    modified.active = enable.value;
  }

  // Condition replacement
  const conditionFlags = parsed.flags['--condition'] as string[] | undefined;
  if (conditionFlags) {
    const interleaved = extractConditionFlags(rawArgv);
    if (interleaved.length === 0) {
      output.error('At least one --condition is required.');
      return 2;
    }
    const condResult = parseConditionFlags(interleaved);
    if (typeof condResult === 'string') {
      output.error(condResult);
      return 1;
    }
    modified.conditionGroup = condResult.groups;
  }

  // Without --condition this replaces the response conditions the rule has.
  const responseConditionFlags = parsed.flags[
    '--rate-limit-response-condition'
  ] as string[] | undefined;
  if (responseConditionFlags) {
    const responseConditions = parseResponseConditionFlags(
      responseConditionFlags
    );
    if (typeof responseConditions === 'string') {
      return failFirewall(client, { message: responseConditions });
    }
    if (conditionFlags && modified.conditionGroup.some(hasResponseCondition)) {
      return failFirewall(client, { message: RESPONSE_CONDITION_GIVEN_TWICE });
    }
    modified.conditionGroup = setResponseConditions(
      modified.conditionGroup,
      responseConditions
    );
  }

  const removeResponseConditions = Boolean(
    parsed.flags['--no-rate-limit-response-condition']
  );
  if (removeResponseConditions) {
    if (conditionFlags && modified.conditionGroup.some(hasResponseCondition)) {
      return failFirewall(client, {
        message:
          '--no-rate-limit-response-condition cannot be combined with a response condition in --condition.',
      });
    }
    modified.conditionGroup = setResponseConditions(
      modified.conditionGroup,
      []
    );
  }

  // Action override
  const actionType = parsed.flags['--action'] as string | undefined;
  if (actionType) {
    if (!VALID_ACTIONS.includes(actionType as FirewallActionType)) {
      output.error(
        `Invalid action "${actionType}". Valid actions: ${VALID_ACTIONS.join(', ')}`
      );
      return 1;
    }
    const actionResult = buildActionFromFlags(parsed.flags, actionType);
    if (typeof actionResult === 'string') {
      output.error(actionResult);
      return 1;
    }
    modified.action = actionResult;
    // Response conditions can't outlive the rate limit they count against, so
    // the ones the rule already had go when the action becomes anything else.
    // Ones given in this command are left for the check in saveEdit to refuse.
    if (
      actionType !== 'rate_limit' &&
      !conditionFlags &&
      !responseConditionFlags &&
      modified.conditionGroup.some(hasResponseCondition)
    ) {
      modified.conditionGroup = setResponseConditions(
        modified.conditionGroup,
        []
      );
      output.log(RESPONSE_CONDITIONS_REMOVED_WITH_RATE_LIMIT);
    }
  } else {
    // Duration-only change (preserve existing action)
    const duration = parsed.flags['--duration'] as string | undefined;
    if (duration) {
      if (
        !VALID_DURATIONS.includes(duration as (typeof VALID_DURATIONS)[number])
      ) {
        output.error(
          `Invalid duration "${duration}". Valid durations: ${VALID_DURATIONS.join(', ')}`
        );
        return 1;
      }
      if (modified.action.mitigate) {
        modified.action.mitigate.actionDuration = duration;
      }
    }
  }

  // Response conditions are a setting of the rate limit, like its window, so
  // replacing the request conditions keeps them. They are only kept when every
  // group of the rule had the same ones, since otherwise there is no single
  // set to keep, and only while the rule is still a rate limit.
  if (
    conditionFlags &&
    !responseConditionFlags &&
    !removeResponseConditions &&
    modified.action.mitigate?.action === 'rate_limit' &&
    !modified.conditionGroup.some(hasResponseCondition)
  ) {
    const previous = splitSharedResponseConditions(originalRule.conditionGroup);
    if (previous) {
      modified.conditionGroup = addResponseConditionsToGroups(
        modified.conditionGroup,
        previous.responseConditions
      );
    }
  }

  // Check for changes
  if (JSON.stringify(modified) === JSON.stringify(originalRule)) {
    output.log('No changes detected.');
    return 0;
  }

  return saveEdit(client, scope, originalRule, modified, parsed);
}

// --- Shared save logic ---

async function saveEdit(
  client: Client,
  scope: FirewallScope,
  originalRule: FirewallRule,
  modified: FirewallRule,
  parsed: { flags: Record<string, unknown> },
  opts?: { skipConfirm?: boolean }
): Promise<number> {
  const responseError = validateResponseConditions(
    modified.conditionGroup,
    modified.action
  );
  if (responseError) {
    return failFirewall(client, {
      message: responseError.message,
      fix: { hint: responseError.hint },
    });
  }

  if (!opts?.skipConfirm) {
    // Show preview and confirm (flag-based edits only)
    output.print(`\n${formatRuleExpanded(modified)}\n\n`);
    const unevenWarning = getUnevenResponseConditionsWarning(
      modified.conditionGroup
    );
    if (unevenWarning) {
      output.warn(unevenWarning);
    }

    const confirmed = await confirmAction(
      client,
      parsed.flags['--yes'] as boolean,
      `Save changes to "${modified.name}"?`
    );

    if (!confirmed) {
      output.log('Canceled');
      return 0;
    }
  }

  const editStamp = stamp();
  output.spinner('Staging changes');

  try {
    const hadExistingDraft = await detectExistingDraft(client, scope);

    await patchFirewallDraft(client, scope, {
      action: 'rules.update',
      id: originalRule.id,
      value: {
        name: modified.name,
        description: modified.description,
        active: modified.active,
        conditionGroup: modified.conditionGroup,
        action: modified.action,
      },
    });

    output.log(
      `${chalk.cyan('Success!')} Rule "${chalk.bold(modified.name)}" updated and staged ${chalk.gray(editStamp())}`
    );
    printActionImpactWarning(modified.action);

    return await offerAutoPublish(client, scope, hadExistingDraft, {
      skipPrompts: parsed.flags['--yes'] as boolean,
    });
  } catch (e: unknown) {
    output.stopSpinner();
    const priority = failPriorityProjectGate(client, e, scope);
    if (priority !== null) return priority;
    const msg = mapFirewallApiError(e, scope, 'Failed to stage rule changes');
    if (client.nonInteractive) {
      outputAgentError(client, {
        status: 'error',
        reason: 'api_error',
        message: msg,
        next: [
          {
            command: withGlobalFlags(
              client,
              `firewall rules update ${originalRule.id} --yes`,
              scope
            ),
          },
        ],
      });
      return 1;
    }
    output.error(msg);
    return 1;
  }
}
