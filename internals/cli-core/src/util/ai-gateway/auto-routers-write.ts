import { readFile } from 'node:fs/promises';
import type Client from '../client';
import output from '../../output-manager';
import { AGENT_REASON } from '../agent-output-constants';
import { canPromptOnTerminal } from '../can-prompt';
import { isAPIError } from '../errors-ts';
import { readStdinText } from '../input/read-standard-input';
import { writeJsonResult } from '../json-output';
import { formatAlignedLabel } from '../output/print-aligned-label';
import { remoteText } from '../output/remote-text';
import {
  AUTO_ROUTER_TIERS,
  MAX_AUTO_ROUTERS,
  formatIntelligence,
  formatPreference,
  routerModelId,
  type AutoRouter,
  type AutoRouterMember,
} from './auto-routers';
import {
  autoRoutersReadForbidden,
  autoRoutersStep,
  isAutoRoutersNotEnabled,
  reportAutoRoutersNotEnabled,
  withModelId,
} from './auto-routers-output';
import { MAX_CUSTOM_ROUTERS } from './custom-routers';
import {
  aiGatewayStep,
  type Failure,
  printSteps,
  reportApiError,
  reportFailure,
  teamName,
} from './private-inference-output';
import { getVirtualModel } from './virtual-models';

export const MIN_TARGET_MODELS = 2;
export const MAX_TARGET_MODELS = 4;

export type WriteVerb = 'create' | 'update' | 'delete';

export type RouterGroup = 'auto' | 'custom';

export function parseModelOptions(
  values: readonly string[]
): { models: AutoRouterMember[] } | { failure: Failure } {
  const models: AutoRouterMember[] = [];
  for (const value of values) {
    const match = MEMBER.exec(value);
    const score = match ? Number(match[2]) : Number.NaN;
    if (
      !match ||
      !(score <= 100) ||
      (match[3] !== undefined && !EFFORTS.includes(match[3]))
    ) {
      return {
        failure: {
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          message: `Can't read --model ${value}.`,
          issues: [
            {
              field: 'model',
              message:
                'Use MODEL=SCORE with a score from 0 to 100 and an optional :EFFORT (none, minimal, low, medium, high or xhigh), like openai/gpt-6.1-sol=80:high.',
            },
          ],
        },
      };
    }
    models.push({
      slug: match[1],
      intelligence: score / 100,
      ...(match[3] ? { effort: match[3] } : {}),
    });
  }
  return { models };
}

export function isReasoningEffort(value: string): boolean {
  return EFFORTS.includes(value);
}

export function validateAutoRouterSettings(
  action: string,
  settings: {
    models?: readonly AutoRouterMember[];
    decisionModel?: string;
    preference?: string;
    tierDescriptions?: readonly string[];
  }
): Failure | undefined {
  const issues: Array<{ field: string; message: string }> = [];
  const { models, decisionModel, preference, tierDescriptions } = settings;
  if (
    models !== undefined &&
    (models.length < MIN_TARGET_MODELS || models.length > MAX_TARGET_MODELS)
  ) {
    issues.push({
      field: 'model',
      message: `An auto router needs ${MIN_TARGET_MODELS} to ${MAX_TARGET_MODELS} target models, got ${models.length}.`,
    });
  }
  const seen = new Set<string>();
  for (const member of models ?? []) {
    const key = `${member.slug}:${member.effort ?? ''}`;
    if (seen.has(key)) {
      issues.push({
        field: 'model',
        message: `${member.slug}${member.effort ? ` at ${member.effort} effort` : ''} is listed more than once.`,
      });
    }
    seen.add(key);
  }
  if (decisionModel !== undefined && decisionModel.trim() === '') {
    issues.push({
      field: 'decision-model',
      message: 'Name a decision model, like openai/gpt-6-luna-decisions.',
    });
  }
  if (preference !== undefined && !PREFERENCES.includes(preference)) {
    issues.push({
      field: 'preference',
      message: 'Use balanced, cost or quality.',
    });
  }
  if (tierDescriptions !== undefined) {
    if (tierDescriptions.length !== AUTO_ROUTER_TIERS.length) {
      issues.push({
        field: 'tier-descriptions',
        message: `Use ${AUTO_ROUTER_TIERS.length} descriptions, one each for Light, Standard, Advanced and Frontier. Got ${tierDescriptions.length}.`,
      });
    }
    tierDescriptions.forEach((text, i) => {
      const label = AUTO_ROUTER_TIERS[i]?.label ?? `Tier ${i + 1}`;
      if (text.trim() === '') {
        issues.push({
          field: 'tier-descriptions',
          message: `The ${label} description is empty.`,
        });
      } else if (text.trim().length > MAX_TIER_LENGTH) {
        issues.push({
          field: 'tier-descriptions',
          message: `The ${label} description is over ${MAX_TIER_LENGTH.toLocaleString('en-US')} characters.`,
        });
      }
    });
  }
  if (issues.length === 0) return undefined;
  return {
    reason: AGENT_REASON.INVALID_ARGUMENTS,
    message: `Can't ${action}. ${issues.length === 1 ? '1 setting is' : `${issues.length} settings are`} invalid.`,
    issues,
  };
}

export async function readTierDescriptions(
  client: Client,
  value: string | undefined
): Promise<{ tierDescriptions?: string[] } | { failure: Failure }> {
  if (value === undefined) return {};
  const invalid = (message: string) => ({
    failure: {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message: "Can't read --tier-descriptions.",
      issues: [{ field: 'tier-descriptions', message }],
    },
  });
  let text: string;
  if (value === '-') {
    try {
      text = await readStdinText(client.stdin, MAX_TIER_BYTES);
    } catch {
      const message = "Couldn't read the tier descriptions from stdin.";
      return { failure: { reason: AGENT_REASON.STDIN_ERROR, message } };
    }
  } else {
    try {
      text = await readFile(value, 'utf8');
    } catch {
      return {
        failure: {
          reason: AGENT_REASON.FILE_NOT_FOUND,
          message: `Couldn't read ${value}.`,
        },
      };
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (
    !Array.isArray(parsed) ||
    !parsed.every(entry => typeof entry === 'string')
  ) {
    return invalid(
      'Use a JSON array of 4 strings: Light, Standard, Advanced, Frontier.'
    );
  }
  return { tierDescriptions: parsed };
}

export function reportRouterReadError(
  client: Client,
  json: boolean,
  err: unknown,
  target: { group: RouterGroup; verb: WriteVerb; slug: string; team: string }
): number {
  const { group, verb, slug, team } = target;
  const modelId = routerModelId(slug);
  const noun = `${group} router`;
  if (group === 'auto' && isAutoRoutersNotEnabled(err)) {
    return reportAutoRoutersNotEnabled(client, json, {
      action: `${verb} ${modelId}`,
      team,
    });
  }
  if (isAPIError(err) && err.status === 404) {
    return reportFailure(client, json, {
      reason: AGENT_REASON.NOT_FOUND,
      message: `Couldn't find ${noun} ${modelId} in ${team}.`,
      next: [
        aiGatewayStep(client, ['routers', group, 'list'], `List ${noun}s`),
      ],
    });
  }
  if (!isAPIError(err)) {
    return reportFailure(client, json, {
      reason: AGENT_REASON.NETWORK_ERROR,
      message: `Failed to read ${modelId}, so it wasn't ${verb}d. The request failed.`,
    });
  }
  return reportApiError(client, json, err, {
    action: `read ${modelId}, so it wasn't ${verb}d`,
    forbidden:
      group === 'auto'
        ? autoRoutersReadForbidden(team)
        : {
            message: `Your role on ${team} can't read custom routers.`,
            recovery:
              'Ask a team owner for a role that can, such as Developer.',
          },
  });
}

export async function reportRouterWriteError(
  client: Client,
  json: boolean,
  err: unknown,
  target: { group: RouterGroup; verb: WriteVerb; slug: string; team: string }
): Promise<number> {
  const { group, verb, slug, team } = target;
  const modelId = routerModelId(slug);
  const noun = `${group} router`;
  const fail = (failure: Failure) => reportFailure(client, json, failure);
  const step = (args: string[], when: string) =>
    aiGatewayStep(client, ['routers', group, ...args], when);
  const list = step(['list'], `List ${noun}s`);
  if (group === 'auto' && isAutoRoutersNotEnabled(err)) {
    return reportAutoRoutersNotEnabled(client, json, {
      action: `${verb} ${modelId}`,
      team,
    });
  }
  if (!isAPIError(err) || err.status >= 500) {
    return fail({
      reason: AGENT_REASON.UNKNOWN_OUTCOME,
      message: `Can't confirm whether ${modelId} was ${verb}d. ${isAPIError(err) ? 'The API failed to respond.' : 'The request failed.'}`,
      retryable: false,
      next: [step(['inspect', slug], `Check whether it was ${verb}d first`)],
      data: {
        remote: 'unknown',
        httpStatus: isAPIError(err) ? err.status : null,
      },
    });
  }
  const remote = err.serverMessage ? remoteText(err.serverMessage) : '';
  const detail: Failure['detail'] = remote
    ? [['Vercel API', `${remote} (${err.status})`]]
    : [];
  const data = {
    httpStatus: err.status,
    ...(remote && { remoteMessage: remote }),
  };
  if (err.status === 400) {
    return fail({
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message: `Can't ${verb} ${modelId}. The API rejected its settings.`,
      detail,
      data,
      next: [step([verb, '--help'], 'See all options')],
    });
  }
  if (err.status === 404) {
    const message = `Couldn't find ${noun} ${modelId} in ${team}.`;
    return fail({ reason: AGENT_REASON.NOT_FOUND, message, next: [list] });
  }
  if (err.code === 'auto_router_conflict') {
    return fail({
      reason: AGENT_REASON.CONFLICT,
      message: `Can't ${verb} ${modelId}. It changed while the request was in flight.`,
      next: [step(['inspect', slug], 'Inspect it, then try again')],
    });
  }
  if (isRouterNameConflict(err)) {
    return fail({
      reason: AGENT_REASON.CONFLICT,
      message: nameInUse(slug, team),
      detail,
      data,
      next: [list],
    });
  }
  if (err.code === LIMITS[group].code) {
    return fail({
      reason: AGENT_REASON.PLAN_LIMIT,
      message: `Can't create ${modelId}. ${team} has reached its limit of ${LIMITS[group].max} ${noun}s.`,
      next: [{ ...list, when: `Find ${noun}s to delete` }],
    });
  }
  return reportApiError(client, json, err, {
    action: `${verb} ${modelId}`,
    forbidden:
      verb !== 'create'
        ? {
            message: `Only the creator of ${modelId} or a team owner can ${verb} it.`,
            recovery: 'Ask one of them to make the change.',
          }
        : {
            message: `Your role on ${team} can't ${verb} ${noun}s.`,
            recovery: 'Ask a team owner for a role that can, such as Member.',
          },
  });
}

export async function isRouterNameTaken(
  client: Client,
  slug: string
): Promise<boolean> {
  try {
    await getVirtualModel(client, slug);
    return true;
  } catch {
    return false;
  }
}

export function isRouterNameConflict(err: unknown): boolean {
  return isAPIError(err) && err.code === 'virtual_model_config_exists';
}

export function routerNameTakenPrompt(slug: string, team: string): string {
  return `${routerModelId(slug)} is already taken in ${team} by a router or virtual model. Choose another name.`;
}

export async function checkRouterName(
  client: Client,
  json: boolean,
  target: { group: RouterGroup; slug: string }
): Promise<number | undefined> {
  const { group, slug } = target;
  if (!(await isRouterNameTaken(client, slug))) return undefined;
  return reportFailure(client, json, {
    reason: AGENT_REASON.CONFLICT,
    message: nameInUse(slug, await teamName(client)),
    next: [
      aiGatewayStep(
        client,
        ['routers', group, 'list'],
        `List ${group} routers`
      ),
    ],
  });
}

export function printAutoRouterResult(
  client: Client,
  json: boolean,
  outcome: 'created' | 'updated',
  router: AutoRouter
): number {
  output.stopSpinner();
  const autoRouter = withModelId(router);
  const step = autoRoutersStep(client, ['inspect', router.slug], 'Inspect it');
  if (json) {
    return writeJsonResult(client, { outcome, autoRouter, next: [step] });
  }
  const verb = outcome === 'created' ? 'Created' : 'Updated';
  const rows: Array<[string, string]> = [
    [
      'Target Models',
      router.models
        .map(
          member =>
            `${remoteText(member.slug)} ${formatIntelligence(member.intelligence)}${member.effort ? ` ${remoteText(member.effort)}` : ''}`
        )
        .join(', '),
    ],
    ['Decision Model', remoteText(router.decisionModel)],
    ['Preference', formatPreference(remoteText(router.preference))],
  ];
  output.print(
    `${formatAlignedLabel(verb, autoRouter.modelId, { gutter: '✓' })}\n`
  );
  for (const [label, value] of rows) {
    output.print(`${formatAlignedLabel(label, value)}\n`);
  }
  printSteps(client, [step]);
  if (!client.stdout.isTTY || !canPromptOnTerminal(client)) {
    client.stdout.write(`${autoRouter.modelId}\n`);
  }
  return 0;
}

function nameInUse(slug: string, team: string): string {
  return `Can't create ${routerModelId(slug)}. Another router or virtual model in ${team} uses the name ${slug}.`;
}

const LIMITS = {
  auto: { code: 'auto_router_limit_reached', max: MAX_AUTO_ROUTERS },
  custom: { code: 'router_limit_reached', max: MAX_CUSTOM_ROUTERS },
} as const;

const EFFORTS: readonly string[] = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
];
const MAX_TIER_LENGTH = 1000;
const MEMBER = /^([^\s=]+)=(\d{1,3}(?:\.\d+)?)(?::([a-z]+))?$/;
const PREFERENCES: readonly string[] = ['balanced', 'cost', 'quality'];
const MAX_TIER_BYTES = 64 * 1024;
