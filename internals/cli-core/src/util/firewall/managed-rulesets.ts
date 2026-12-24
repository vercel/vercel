import {
  AI_BOTS_CATEGORY_ACTIONS,
  aiBotsGroupAction,
  getAiBotsCategories,
  getAiBotsCategoryAction,
  hasAiBotsCategories,
} from './ai-bots';
import type {
  ManagedRuleGroupOption,
  ManagedRulesetCatalog,
} from './get-managed-rulesets';
import {
  getBotProtectionConfig,
  managedBotRuleName,
  resolveManagedBotRuleId,
} from './managed-bot-rules';
import type {
  FirewallConfigPatch,
  FirewallConfigResponse,
  ManagedRuleAction,
  ManagedRuleConfig,
} from './types';

/**
 * The WAF managed rulesets. Most act per rule group; Bot Protection, and AI Bots
 * without categories, have one action for the whole ruleset.
 *
 * `firewall rules update` also edits Bot Protection and AI Bots, as managed
 * bot rules. All of them are project-level; the team-level config has none.
 */
export type ManagedRulesetId =
  | 'owasp'
  | 'bot-protection'
  | 'ai-bots'
  | 'traffic-sources'
  | 'vercel-ruleset';

export type ManagedRuleGroupAction = ManagedRuleAction | 'off';

export interface ManagedRuleGroupState {
  /** The `--group` value: the API key with hyphens, like `--category`. */
  id: string;
  /** The key the API uses in `ruleGroups` and patches. */
  ruleGroupId: string;
  name: string;
  action: ManagedRuleGroupAction;
}

export interface ManagedRulesetState {
  id: ManagedRulesetId;
  name: string;
  enabled: boolean;
  /** Bot Protection and AI Bots' own action, sent on enable. Absent once AI Bots has saved categories, since the API refuses one then. */
  action?: ManagedRuleAction;
  /** The actions a rule group, or a ruleset without groups, accepts besides `off`. */
  actions: readonly ManagedRuleAction[];
  groups: ManagedRuleGroupState[];
}

// Bot rulesets last, so `list --json` keeps the indexes it had before them.
export const MANAGED_RULESET_IDS = [
  'owasp',
  'traffic-sources',
  'vercel-ruleset',
  'bot-protection',
  'ai-bots',
] as const satisfies readonly ManagedRulesetId[];

/** The key the API uses in `managedRules`, the catalog, and patches. */
const API_IDS: Record<ManagedRulesetId, string> = {
  owasp: 'owasp',
  'bot-protection': 'bot_protection',
  'ai-bots': 'ai_bots',
  'traffic-sources': 'traffic_sources',
  'vercel-ruleset': 'vercel_ruleset',
};

const NAMES: Record<ManagedRulesetId, string> = {
  owasp: 'OWASP Core Ruleset',
  'bot-protection': managedBotRuleName('bot-protection'),
  'ai-bots': managedBotRuleName('ai-bots'),
  'traffic-sources': 'Traffic Sources',
  'vercel-ruleset': 'Vercel Ruleset',
};

/** Used when the catalog omits a bot ruleset's actions. */
const BOT_RULESET_ACTIONS: Record<
  'bot-protection' | 'ai-bots',
  readonly ManagedRuleAction[]
> = {
  'bot-protection': ['log', 'challenge'],
  'ai-bots': ['log', 'deny'],
};

const ALIASES: Record<string, ManagedRulesetId> = {
  owasp: 'owasp',
  crs: 'owasp',
  'traffic-sources': 'traffic-sources',
  traffic_sources: 'traffic-sources',
  'vercel-ruleset': 'vercel-ruleset',
  vercel_ruleset: 'vercel-ruleset',
};

/**
 * OWASP's groups and defaults, as the API seeds them. Used when the catalog
 * omits OWASP's groups, which older API versions did.
 */
const OWASP_GROUPS: Record<string, ManagedRuleGroupOption> = {
  gen: { name: 'Generic Attack', active: true },
  java: { name: 'Java Attack', active: false },
  lfi: { name: 'Local File Inclusion Attack', active: false },
  ma: { name: 'Multipart Attack', active: false },
  php: { name: 'PHP Attack', active: false },
  rce: { name: 'Remote Execution Attack', active: true },
  rfi: { name: 'Remote File Inclusion Attack', active: false },
  sd: { name: 'Scanner Detection', active: false },
  sf: { name: 'Session Fixation Attack', active: false },
  sqli: { name: 'SQL Injection Attack', active: true },
  xss: { name: 'XSS Attack', active: true },
};

export function resolveManagedRulesetId(
  identifier: string | undefined
): ManagedRulesetId | undefined {
  if (!identifier) return undefined;
  const id = ALIASES[identifier.trim().toLowerCase()];
  if (id) return id;
  // The bot rules' aliases, such as `managed_bot_protection` from traffic.
  const botRule = resolveManagedBotRuleId(identifier);
  return botRule === 'bot-id' ? undefined : botRule;
}

/** A ruleset with one action for itself rather than per rule group. */
export type WholeRuleset = ManagedRulesetState & {
  id: 'bot-protection' | 'ai-bots';
  action: ManagedRuleAction;
};

export function isWholeRuleset(
  ruleset: ManagedRulesetState
): ruleset is WholeRuleset {
  return (
    ruleset.groups.length === 0 &&
    ruleset.action !== undefined &&
    (ruleset.id === 'bot-protection' || ruleset.id === 'ai-bots')
  );
}

export function managedRulesetName(id: ManagedRulesetId): string {
  return NAMES[id];
}

/** A rule group's name in a diff, which has no catalog. OWASP's are known. */
export function managedRuleGroupName(rulesetKey: string, groupId: string) {
  return (rulesetKey === 'owasp' && OWASP_GROUPS[groupId]?.name) || groupId;
}

/**
 * `traffic_source_tor` -> `traffic-source-tor`. Also normalizes a typed
 * `--group`, so either spelling matches.
 */
export function managedRuleGroupArg(groupId: string): string {
  return groupId.trim().toLowerCase().replace(/_/g, '-');
}

export function formatManagedRuleGroupAction(
  action: ManagedRuleGroupAction
): string {
  return action.charAt(0).toUpperCase() + action.slice(1);
}

function groupOptions(
  id: ManagedRulesetId,
  catalog: ManagedRulesetCatalog
): Record<string, ManagedRuleGroupOption> {
  const fromCatalog = catalog[API_IDS[id]]?.ruleGroups;
  if (fromCatalog && Object.keys(fromCatalog).length > 0) return fromCatalog;
  return id === 'owasp' ? OWASP_GROUPS : {};
}

/**
 * Each ruleset the team can use, with every rule group's effective action.
 * A ruleset behind a team flag the team lacks is left out, as the dashboard
 * leaves it out.
 *
 * Overrides live in `managedRules[id].ruleGroups`, falling back to the
 * catalog's defaults. OWASP also keeps its groups on the config's `crs`, which
 * the edge overlays with `ruleGroups` (`{ ...crs, ...ruleGroups }`), so a
 * `ruleGroups` entry wins.
 */
export function getManagedRulesetStates(
  config: FirewallConfigResponse | null | undefined,
  catalog: ManagedRulesetCatalog
): ManagedRulesetState[] {
  return MANAGED_RULESET_IDS.flatMap(id => {
    if (id === 'bot-protection' || id === 'ai-bots') {
      return [getBotRulesetState(id, config, catalog)];
    }
    const option = catalog[API_IDS[id]];
    if (!option) return [];
    const saved = config?.managedRules?.[API_IDS[id]];
    const groups = Object.entries(groupOptions(id, catalog)).map(
      ([groupId, group]): ManagedRuleGroupState => {
        const override =
          saved?.ruleGroups?.[groupId] ??
          (id === 'owasp' ? config?.crs?.[groupId] : undefined);
        const active = override?.active ?? group.active ?? false;
        const action =
          override?.action ??
          (id === 'owasp' ? undefined : saved?.action) ??
          group.defaultAction ??
          option.defaultAction ??
          'log';
        return {
          id: managedRuleGroupArg(groupId),
          ruleGroupId: groupId,
          name: group.name ?? groupId,
          action: active ? action : 'off',
        };
      }
    );
    return [
      {
        id,
        name: NAMES[id],
        // The catalog's `active` is a static default, not this project's
        // state. The API treats a ruleset with no saved entry as off.
        enabled: saved?.active ?? false,
        actions: option.actions ?? ['log', 'deny'],
        groups,
      },
    ];
  });
}

/** On every plan, so listed even when the catalog omits them. AI Bots categories are its rule groups. */
function getBotRulesetState(
  id: 'bot-protection' | 'ai-bots',
  config: FirewallConfigResponse | null | undefined,
  catalog: ManagedRulesetCatalog
): ManagedRulesetState {
  const option = catalog[API_IDS[id]] ?? {};
  const saved: ManagedRuleConfig | undefined =
    id === 'bot-protection'
      ? getBotProtectionConfig(config?.managedRules)
      : config?.managedRules?.ai_bots;
  const enabled = saved?.active ?? false;
  const groups =
    id === 'ai-bots'
      ? getAiBotsCategories(saved, option.ruleGroups).map(
          (category): ManagedRuleGroupState => {
            // As if on, so an off ruleset shows what it runs once turned on.
            const action = getAiBotsCategoryAction(
              { ...saved, active: true },
              category.ruleGroupId
            );
            return { ...category, action: aiBotsGroupAction(action) };
          }
        )
      : [];
  const actions =
    groups.length > 0
      ? AI_BOTS_CATEGORY_ACTIONS.filter(action => action !== 'allow')
      : (option.actions ?? BOT_RULESET_ACTIONS[id]);
  // The saved action as it is, even one the dashboard doesn't offer, since it
  // still runs. Without one the proxy runs the ruleset default.
  const action = saved?.action ?? option.defaultAction ?? 'log';
  return {
    id,
    name: NAMES[id],
    enabled,
    // The API checks saved categories, not the catalog, before refusing one.
    action: id === 'ai-bots' && hasAiBotsCategories(saved) ? undefined : action,
    actions,
    groups,
  };
}

/**
 * The groups a ruleset runs once it is switched on or off. Every switch
 * resets OWASP's `crs` to the catalog defaults but leaves `ruleGroups`, which
 * the edge applies on top, so OWASP comes back as its defaults plus the
 * `ruleGroups` overrides. Other rulesets keep their groups.
 */
export function groupsAfterToggle(
  ruleset: ManagedRulesetState,
  catalog: ManagedRulesetCatalog,
  config: FirewallConfigResponse | null | undefined
): ManagedRuleGroupState[] {
  if (ruleset.id !== 'owasp') return ruleset.groups;
  return getManagedRulesetStates(
    config ? { ...config, crs: undefined } : config,
    catalog
  ).find(state => state.id === 'owasp')!.groups;
}

/**
 * OWASP groups whose current action lives only in `crs`, which a switch
 * resets. Groups set through a rule group update are also saved in
 * `ruleGroups` and survive it.
 */
export function groupsLostOnToggle(
  ruleset: ManagedRulesetState,
  catalog: ManagedRulesetCatalog,
  config: FirewallConfigResponse | null | undefined
): ManagedRuleGroupState[] {
  if (ruleset.id !== 'owasp') return [];
  const after = new Map(
    groupsAfterToggle(ruleset, catalog, config).map(group => [
      group.id,
      group.action,
    ])
  );
  return ruleset.groups.filter(group => after.get(group.id) !== group.action);
}

export function buildManagedRulesetTogglePatch(
  ruleset: ManagedRulesetState,
  active: boolean
): FirewallConfigPatch {
  return {
    action: 'managedRules.update',
    id: API_IDS[ruleset.id],
    value:
      active && ruleset.action
        ? { active, action: ruleset.action }
        : { active },
  };
}

/**
 * Turning a group off sends `active: false` alone. OWASP then stores `log` as
 * the group's action; the others keep the action they had.
 */
export function buildManagedRuleGroupPatch(
  id: ManagedRulesetId,
  group: ManagedRuleGroupState,
  action: ManagedRuleGroupAction
): FirewallConfigPatch {
  return {
    action: 'managedRuleGroup.update',
    id: API_IDS[id],
    value: {
      [group.ruleGroupId]:
        action === 'off' ? { active: false } : { active: true, action },
    },
  };
}

/** AI Bots also takes the dashboard's `allow` for `off`. */
export function parseManagedRuleGroupAction(
  ruleset: ManagedRulesetState,
  raw: string
): { action: ManagedRuleGroupAction } | { error: string } {
  const allowed: readonly ManagedRuleGroupAction[] = [
    ...ruleset.actions,
    'off',
  ];
  const action = raw.trim().toLowerCase() as ManagedRuleGroupAction;
  if (allowed.includes(action)) return { action };
  if (ruleset.id === 'ai-bots' && action === ('allow' as string)) {
    return { action: 'off' };
  }
  return {
    error: `Invalid action "${raw}" for ${ruleset.name}. Use ${allowed.join(', ')}.`,
  };
}

/** A different action for the hint lines, so the suggestion is never a no-op. */
export function suggestedGroupAction(
  group: ManagedRuleGroupState
): ManagedRuleGroupAction {
  return group.action === 'deny' ? 'log' : 'deny';
}

export function suggestedRulesetAction(
  ruleset: WholeRuleset
): ManagedRuleAction {
  return (
    ruleset.actions.find(action => action !== ruleset.action) ?? ruleset.action
  );
}

export function managedRulesetJson(ruleset: ManagedRulesetState) {
  return {
    id: ruleset.id,
    name: ruleset.name,
    enabled: ruleset.enabled,
    action: isWholeRuleset(ruleset) ? ruleset.action : null,
    actions: [...ruleset.actions, 'off'],
    groups: ruleset.groups,
  };
}
