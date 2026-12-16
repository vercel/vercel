import type { ManagedRuleAction, ManagedRuleConfig } from './types';

/** An AI Bots rule group, such as `ai_crawlers`, shown as `ai-crawlers`. */
export interface AiBotsCategory {
  id: string;
  ruleGroupId: string;
  name: string;
}

export type AiBotsCategoryAction = 'allow' | ManagedRuleAction;

export interface AiBotsCategoryDetail extends AiBotsCategory {
  action: AiBotsCategoryAction;
}

/** `managed-rulesets` names a category's Allow `off`. */
export function aiBotsGroupAction(
  action: AiBotsCategoryAction
): ManagedRuleAction | 'off' {
  return action === 'allow' ? 'off' : action;
}

/** The actions `rules update ai-bots --category` can set. */
export const AI_BOTS_CATEGORY_ACTIONS = ['allow', 'log', 'deny'] as const;

/**
 * Categories from the managed rules catalog plus any saved in the config. The
 * catalog only lists them for teams that have categories enabled.
 */
export function getAiBotsCategories(
  ruleset?: ManagedRuleConfig,
  catalogGroups?: Record<string, { name?: string }>
): AiBotsCategory[] {
  const ruleGroupIds = new Set([
    ...Object.keys(catalogGroups ?? {}),
    ...Object.keys(ruleset?.ruleGroups ?? {}),
  ]);
  return [...ruleGroupIds].sort().map(ruleGroupId => ({
    id: ruleGroupId.replace(/_/g, '-'),
    ruleGroupId,
    name: catalogGroups?.[ruleGroupId]?.name ?? formatCategoryName(ruleGroupId),
  }));
}

// `ai_crawlers` → "AI Crawlers", for output that doesn't fetch the catalog.
function formatCategoryName(ruleGroupId: string): string {
  return ruleGroupId
    .split('_')
    .map(word => (word === 'ai' ? 'AI' : word[0].toUpperCase() + word.slice(1)))
    .join(' ');
}

/** A category without its own config uses the ruleset action, like the API. */
export function getAiBotsCategoryAction(
  ruleset: ManagedRuleConfig | undefined,
  ruleGroupId: string
): AiBotsCategoryAction {
  if (!ruleset?.active) return 'allow';
  const group = ruleset.ruleGroups?.[ruleGroupId];
  if (group?.active === false) return 'allow';
  return group?.action ?? ruleset.action ?? 'log';
}

/**
 * What a category does once an edit to another category is published. The
 * edit turns AI Bots on and keeps its saved action, which the proxy runs for a
 * category without its own.
 */
export function getAiBotsCategoryActionAfterEdit(
  ruleset: ManagedRuleConfig | undefined,
  ruleGroupId: string
): AiBotsCategoryAction {
  return getAiBotsCategoryAction({ ...ruleset, active: true }, ruleGroupId);
}

/**
 * For an edit's no-op check. While AI Bots is off a saved action still counts,
 * so Allow can clear it. An unsaved category is Allow, so Allow stays a no-op:
 * any category edit turns the whole ruleset on.
 */
export function getAiBotsCategoryActionForEdit(
  ruleset: ManagedRuleConfig | undefined,
  ruleGroupId: string
): AiBotsCategoryAction {
  return ruleset?.ruleGroups?.[ruleGroupId]
    ? getAiBotsCategoryActionAfterEdit(ruleset, ruleGroupId)
    : getAiBotsCategoryAction(ruleset, ruleGroupId);
}

export function hasAiBotsCategories(ruleset?: ManagedRuleConfig): boolean {
  return Object.keys(ruleset?.ruleGroups ?? {}).length > 0;
}

/** The saved categories with their actions, or `undefined` if there are none. */
export function getAiBotsCategoryDetails(
  ruleset?: ManagedRuleConfig
): AiBotsCategoryDetail[] | undefined {
  if (!hasAiBotsCategories(ruleset)) return undefined;
  return getAiBotsCategories(ruleset).map(category => ({
    ...category,
    action: getAiBotsCategoryAction(ruleset, category.ruleGroupId),
  }));
}

/**
 * `firewall status --json`. With categories there is no single ruleset
 * action, so `action` is `null` and each category carries its own.
 */
export function aiBotsJsonStatus(ruleset?: ManagedRuleConfig) {
  const categories = getAiBotsCategoryDetails(ruleset);
  return {
    enabled: ruleset?.active ?? false,
    action: categories ? null : (ruleset?.action ?? null),
    ...(categories ? { categories } : {}),
  };
}
