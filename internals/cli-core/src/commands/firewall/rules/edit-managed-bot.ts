import chalk from 'chalk';
import type Client from '../../../util/client';
import output from '../../../output-manager';
import { AGENT_REASON } from '../../../util/agent-output-constants';
import {
  confirmAction,
  detectExistingDraft,
  failFirewall,
  failFirewallApi,
  failPriorityProjectGate,
  mapFirewallApiError,
  offerAutoPublish,
  withGlobalFlags,
} from '../shared';
import patchFirewallDraft from '../../../util/firewall/patch-firewall-draft';
import getScope from '../../../util/get-scope';
import {
  buildManagedBotPatch,
  aiBotsEnableWarning,
  formatManagedBotAction,
  getManagedBotRule,
  managedBotActions,
  managedBotTrafficWarning,
  parseManagedBotAction,
  type ManagedBotRuleId,
} from '../../../util/firewall/managed-bot-rules';
import { formatManagedBotRuleDetail } from '../../../util/firewall/format';
import type { FirewallConfigResponse } from '../../../util/firewall/types';
import type { FirewallScope } from '../../../util/firewall/scope';
import stamp from '../../../util/output/stamp';
import {
  getAiBotsCategories,
  getAiBotsCategoryActionAfterEdit,
  getAiBotsCategoryActionForEdit,
  type AiBotsCategory,
  type AiBotsCategoryAction,
} from '../../../util/firewall/ai-bots';
import getManagedRulesets from '../../../util/firewall/get-managed-rulesets';
import { FirewallTelemetryClient } from '../../../util/telemetry/commands/firewall';

const UNSUPPORTED_FLAGS = [
  '--ai',
  '--data',
  '--json',
  '--condition',
  '--name',
  '--description',
  '--duration',
  '--enable',
  '--no-enable',
  '--enabled',
  '--disabled',
  '--rate-limit-algo',
  '--rate-limit-window',
  '--rate-limit-requests',
  '--rate-limit-keys',
  '--rate-limit-action',
  '--rate-limit-response-condition',
  '--no-rate-limit-response-condition',
  '--redirect-url',
  '--redirect-permanent',
  '--or',
] as const;

export async function editManagedBotRule(
  client: Client,
  opts: {
    id: ManagedBotRuleId;
    flags: Record<string, unknown>;
    scope: FirewallScope;
    config: FirewallConfigResponse | null | undefined;
  }
): Promise<number> {
  const used = UNSUPPORTED_FLAGS.filter(flag => {
    const value = opts.flags[flag];
    return Array.isArray(value) ? value.length > 0 : Boolean(value);
  });
  if (used.length > 0) {
    const command = `firewall rules update ${opts.id} --action <action>`;
    return failFirewall(client, {
      message: `Can't use ${used.join(', ')} on managed bot rules. Use --action.`,
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      fix: {
        command,
        hint: `Use ${chalk.cyan(withGlobalFlags(client, command, opts.scope))} to change it.`,
        when: 'edit with --action',
      },
    });
  }

  // Teams with AI Bots categories edit each category instead of the ruleset.
  const ruleset = opts.config?.managedRules?.ai_bots;
  const rawCategory = opts.flags['--category'] as string | undefined;
  let categories: AiBotsCategory[] = [];
  if (opts.id === 'ai-bots') {
    categories = getAiBotsCategories(ruleset);
    try {
      const catalog = await getManagedRulesets(client, opts.scope);
      categories = getAiBotsCategories(ruleset, catalog.ai_bots?.ruleGroups);
    } catch (error) {
      // Categories saved in the config are enough to edit them.
      if (categories.length === 0) {
        return failFirewallApi(client, error, {
          fallback: 'Failed to read the AI Bots catalog',
          permissionAction: 'read managed firewall rulesets',
          projectName: opts.scope.displayName,
          nextCommand: 'firewall rules inspect ai-bots',
          timeoutJob: 'AI Bots catalog',
        });
      }
    }
    new FirewallTelemetryClient({
      opts: { store: client.telemetryEventStore },
    }).trackCliOptionCategory(rawCategory, categories);
  }
  let category = categories.find(item => item.id === rawCategory);
  if (rawCategory !== undefined && !category) {
    return failFirewall(client, {
      message:
        categories.length > 0
          ? `Invalid category "${rawCategory}" for AI Bots. Use ${categories.map(item => item.id).join(', ')}.`
          : 'AI Bots categories are not available for this project. Use firewall rules update ai-bots --action <action> to edit the ruleset.',
      reason: AGENT_REASON.INVALID_ARGUMENTS,
    });
  }

  const current = getManagedBotRule(opts.config, opts.id);
  let rawAction = opts.flags['--action'] as string | undefined;
  const needsCategory = categories.length > 0 && !category;
  const prompting = !rawAction || needsCategory;
  if (prompting) {
    if (client.nonInteractive || !client.stdin.isTTY) {
      const command =
        categories.length > 0
          ? `firewall rules update ${opts.id} --category ${category?.id ?? '<category>'} --action <action>`
          : `firewall rules update ${opts.id} --action <action>`;
      return failFirewall(client, {
        message: `Specify ${needsCategory ? `--category (${categories.map(item => item.id).join(', ')}) and --action` : '--action'} for ${current.name}. Run ${chalk.cyan(withGlobalFlags(client, `firewall rules inspect ${opts.id}`, opts.scope))} to see the current value.`,
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        fix: {
          command,
          hint: `Use ${chalk.cyan(withGlobalFlags(client, command, opts.scope))}.`,
          when: needsCategory ? 'set --category and --action' : 'set --action',
        },
      });
    }
    output.print(`\n${formatManagedBotRuleDetail(current)}\n\n`);
  }
  if (needsCategory) {
    category = await client.input.select<AiBotsCategory>({
      message: 'Category?',
      choices: categories.map(item => ({
        value: item,
        // The action the edit compares against: Allow for an unsaved category
        // while AI Bots is off, or its saved action, which an edit keeps.
        name: `${item.name} — ${formatManagedBotAction(getAiBotsCategoryActionForEdit(ruleset, item.ruleGroupId))}${ruleset?.active ? '' : ' (AI Bots is off)'}`,
      })),
    });
  }
  if (!rawAction) {
    rawAction = await client.input.select({
      message: 'Action?',
      choices: managedBotActions(opts.id, category).map(action => ({
        value: action,
        name: formatManagedBotAction(action),
      })),
    });
  }

  const parsedAction = parseManagedBotAction(opts.id, rawAction, category);
  if ('error' in parsedAction) {
    const command = `firewall rules update ${opts.id}${category ? ` --category ${category.id}` : ''} --action <action>`;
    return failFirewall(client, {
      message: parsedAction.error,
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      fix: {
        command,
        hint: `Use ${chalk.cyan(withGlobalFlags(client, command, opts.scope))}.`,
        when: 'set a valid --action',
      },
    });
  }

  const name = category?.name ?? current.name;
  const currentAction = category
    ? getAiBotsCategoryActionForEdit(ruleset, category.ruleGroupId)
    : current.action;
  // A category edit that turns AI Bots on is a change even when the saved
  // action matches, since publishing it starts enforcing.
  const turnsOn = Boolean(
    category && !ruleset?.active && parsedAction.action !== 'allow'
  );
  if (parsedAction.action === currentAction && !turnsOn) {
    output.log(
      `No changes detected. ${name} is already ${formatManagedBotAction(parsedAction.action)}.`
    );
    return 0;
  }

  if (opts.id === 'bot-id' && parsedAction.action === 'deep-analysis') {
    try {
      const { team } = await getScope(client);
      if (team?.billing?.plan === 'hobby') {
        return failFirewall(client, {
          message: 'BotID Deep Analysis is not available on the Hobby plan.',
          reason: AGENT_REASON.PLAN_UPGRADE_REQUIRED,
        });
      }
    } catch {
      // If we can't read the plan, the API will reject Hobby.
    }
  }

  const warning = [
    managedBotTrafficWarning(opts.id, parsedAction.action, category?.name),
    category && aiBotsEnableWarning(ruleset, categories, category),
  ]
    .filter(Boolean)
    .join(' ');

  // Flag path has not shown the resolved rule yet. Interactive already
  // printed the current detail before the prompts, so reprinting Rule/ID here
  // would restate them, unless the edit turns AI Bots on and changes the
  // other categories too.
  if (!prompting || (category && !ruleset?.active)) {
    const preview = category
      ? {
          ...current,
          action: null,
          categories: categories.map(item => ({
            ...item,
            action:
              item.id === category.id
                ? (parsedAction.action as AiBotsCategoryAction)
                : getAiBotsCategoryActionAfterEdit(ruleset, item.ruleGroupId),
          })),
        }
      : { ...current, action: parsedAction.action };
    output.print(`\n${formatManagedBotRuleDetail(preview)}\n\n`);
  }

  // --yes skips the prompt that would show the warning.
  if (warning && opts.flags['--yes']) output.warning(warning);
  const confirmed = await confirmAction(
    client,
    opts.flags['--yes'] as boolean,
    `Save ${name} → ${formatManagedBotAction(parsedAction.action)}?`,
    warning || undefined
  );
  if (!confirmed) {
    output.log('Canceled');
    return 0;
  }

  const editStamp = stamp();
  output.spinner('Staging changes');

  try {
    const hadExistingDraft = await detectExistingDraft(client, opts.scope);

    await patchFirewallDraft(
      client,
      opts.scope,
      buildManagedBotPatch(opts.id, parsedAction.action, category)
    );

    output.log(
      `${chalk.cyan('Success!')} ${name} updated to ${chalk.bold(formatManagedBotAction(parsedAction.action))} and staged ${chalk.gray(editStamp())}`
    );

    if (opts.id === 'bot-id' && parsedAction.action === 'deep-analysis') {
      output.print(
        `\n  ${chalk.dim('Install the BotID SDK in your app:')} ${chalk.cyan('npm i botid')}\n`
      );
    }

    return await offerAutoPublish(client, opts.scope, hadExistingDraft, {
      skipPrompts: opts.flags['--yes'] as boolean,
    });
  } catch (e: unknown) {
    output.stopSpinner();
    const priority = failPriorityProjectGate(client, e, opts.scope);
    if (priority !== null) return priority;
    const command = `firewall rules update ${opts.id}${category ? ` --category ${category.id}` : ''} --action ${parsedAction.action}`;
    return failFirewall(client, {
      message: mapFirewallApiError(
        e,
        opts.scope,
        'Failed to stage bot rule changes'
      ),
      nextCommand: command,
      reason: AGENT_REASON.API_ERROR,
    });
  }
}
