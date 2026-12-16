// Helpers for response conditions on firewall rules.
//
// A response condition (`response_code`, `response_header`) matches on what
// the application returned instead of on the incoming request. A rate limit
// rule that has one only counts the requests whose response matched, for
// example five 401s from `/login` instead of five requests to `/login`.

import { isResponseConditionType } from './condition-types';
import { parseConditionFlag } from './parse-conditions';
import type {
  FirewallCondition,
  FirewallConditionGroup,
  FirewallRuleAction,
} from './types';

/**
 * Whether a condition group has at least one response condition.
 */
export function hasResponseCondition(group: FirewallConditionGroup): boolean {
  return group.conditions.some(c => isResponseConditionType(c.type));
}

/** Why a rule's response conditions were refused, and what to change. */
export interface ResponseConditionError {
  message: string;
  hint: string;
}

/**
 * Check what the API requires of a rule that uses response conditions.
 * Returns null if the rule has none or meets the requirements, or the error
 * to report if it doesn't.
 *
 * The API enforces all three requirements itself. They are repeated here so
 * the mistake is reported before a request is sent, with a message that says
 * what to change.
 *
 * - The action must be `rate_limit`. A response condition only decides which
 *   requests count toward a limit, so it has no meaning for an action that
 *   applies to every match.
 * - The algorithm must be `fixed_window`. The proxy adds to the counter once
 *   the response is known, and checks it without adding to it on the next
 *   matching request. The API only allows that with fixed window.
 * - A group with a response condition needs a request condition too. Alone,
 *   it would match every request and run the rate limit check on all of the
 *   project's traffic.
 */
export function validateResponseConditions(
  conditionGroups: FirewallConditionGroup[],
  action: FirewallRuleAction
): ResponseConditionError | null {
  const responseGroups = conditionGroups.filter(hasResponseCondition);
  if (responseGroups.length === 0) return null;

  const mitigate = action.mitigate;
  if (mitigate?.action !== 'rate_limit') {
    return {
      message:
        'Response conditions (response_code, response_header) are only supported with the rate_limit action.',
      hint: 'Use the rate_limit action (--action rate_limit), or remove the response conditions.',
    };
  }
  if (mitigate.rateLimit?.algo !== 'fixed_window') {
    return {
      message:
        'Response conditions (response_code, response_header) require the fixed_window rate limit algorithm.',
      hint: 'Use the fixed_window algorithm (--rate-limit-algo fixed_window), or remove the response conditions.',
    };
  }
  const lacksRequestCondition = responseGroups.some(group =>
    group.conditions.every(c => isResponseConditionType(c.type))
  );
  if (lacksRequestCondition) {
    return {
      message:
        'A condition group with a response condition also needs a request condition, such as path.',
      hint: 'Add a request condition to the same group, for example {"type":"path","op":"pre","value":"/"}.',
    };
  }
  return null;
}

/**
 * Add the same response conditions to every condition group, so the rule
 * counts the same responses no matter which group a request matched. This is
 * how the dashboard stores them.
 *
 * Groups are joined by OR and the API stores response conditions per group.
 * Adding them to one group only would leave the other groups counting every
 * request they match.
 */
export function addResponseConditionsToGroups(
  conditionGroups: FirewallConditionGroup[],
  responseConditions: FirewallCondition[]
): FirewallConditionGroup[] {
  return conditionGroups.map(group => ({
    ...group,
    conditions: [...group.conditions, ...responseConditions],
  }));
}

/**
 * Whether two lists hold the same conditions.
 *
 * The order of the lists doesn't matter, and `401` and `"401"` count as the
 * same value. Two groups of one rule can differ in both ways without meaning
 * anything different: the API keeps whatever order and value type it was
 * sent, and the dashboard sends status codes as strings.
 */
function isSameConditionSet(
  a: FirewallCondition[],
  b: FirewallCondition[]
): boolean {
  // One string per condition, built from the fields that decide what it matches.
  const normalize = (conditions: FirewallCondition[]) =>
    conditions
      .map(c =>
        JSON.stringify([
          c.type,
          c.key ?? null,
          c.op,
          c.neg === true,
          Array.isArray(c.value)
            ? c.value.map(String).sort()
            : String(c.value ?? ''),
        ])
      )
      .sort();

  const left = normalize(a);
  const right = normalize(b);
  return (
    left.length === right.length &&
    left.every((condition, i) => condition === right[i])
  );
}

/**
 * A rule's condition groups with the response conditions separated out.
 */
export interface SharedResponseConditions {
  /** The groups with only their request conditions left, in the same order. */
  requestGroups: FirewallConditionGroup[];
  /** The response conditions every group carried, as the first group lists them. */
  responseConditions: FirewallCondition[];
}

/**
 * The reverse of `addResponseConditionsToGroups`: the groups with their
 * response conditions taken out, and the response conditions they share.
 * A rule with no response conditions splits into its groups and an empty list.
 *
 * Returns null when the groups don't all carry the same response conditions,
 * which a rule written through the API can do. Such a rule can't be shown as
 * one list without changing what it does, so the caller should leave its
 * conditions in their groups.
 */
export function splitSharedResponseConditions(
  conditionGroups: FirewallConditionGroup[]
): SharedResponseConditions | null {
  const responsePerGroup = conditionGroups.map(group =>
    group.conditions.filter(c => isResponseConditionType(c.type))
  );
  const responseConditions = responsePerGroup[0] ?? [];
  const groupsDiffer = responsePerGroup.some(
    group => !isSameConditionSet(group, responseConditions)
  );
  if (groupsDiffer) {
    return null;
  }

  return {
    requestGroups: conditionGroups.map(group => ({
      ...group,
      conditions: group.conditions.filter(
        c => !isResponseConditionType(c.type)
      ),
    })),
    responseConditions,
  };
}

/**
 * A warning for a rule whose condition groups don't all carry the same
 * response conditions, or null when they do or when the rule has none.
 *
 * The API accepts such a rule, and it can be what the author wants. It is
 * also what a missed repeat after `--or` looks like, and the result is a
 * group that counts every request it matches.
 */
export function getUnevenResponseConditionsWarning(
  conditionGroups: FirewallConditionGroup[]
): string | null {
  if (!conditionGroups.some(hasResponseCondition)) return null;
  if (splitSharedResponseConditions(conditionGroups) !== null) return null;
  return 'The condition groups do not have the same response conditions. A group without any counts every request it matches. To count the same responses in every group, use --rate-limit-response-condition.';
}

/**
 * Parse `--rate-limit-response-condition` values. Each is one response
 * condition as JSON, in the same shape `--condition` takes.
 * Returns the conditions, or an error message string.
 */
export function parseResponseConditionFlags(
  flags: string[]
): FirewallCondition[] | string {
  const conditions: FirewallCondition[] = [];
  for (const flag of flags) {
    const condition = parseConditionFlag(flag);
    if (typeof condition === 'string') return condition;
    if (!isResponseConditionType(condition.type)) {
      return `--rate-limit-response-condition takes a response condition (response_code or response_header), got "${condition.type}". Use --condition for request conditions.`;
    }
    conditions.push(condition);
  }
  return conditions;
}

/**
 * Replace the response conditions of every group with the ones given, so the
 * whole rule counts the same responses.
 */
export function setResponseConditions(
  conditionGroups: FirewallConditionGroup[],
  responseConditions: FirewallCondition[]
): FirewallConditionGroup[] {
  const requestGroups = conditionGroups.map(group => ({
    ...group,
    conditions: group.conditions.filter(c => !isResponseConditionType(c.type)),
  }));
  return addResponseConditionsToGroups(requestGroups, responseConditions);
}

export const RESPONSE_CONDITION_GIVEN_TWICE =
  'Response conditions were given in both --condition and --rate-limit-response-condition. Use --rate-limit-response-condition to count the same responses in every group, or --condition to set them group by group.';

export const RESPONSE_CONDITIONS_REMOVED_WITH_RATE_LIMIT =
  'Removed the response conditions, which only apply to a rate limit.';
