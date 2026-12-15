import type Client from '../client';
import output from '../../output-manager';
import { AGENT_REASON } from '../agent-output-constants';
import { canPromptOnTerminal } from '../can-prompt';
import { writeJsonResult } from '../json-output';
import { formatAlignedLabel } from '../output/print-aligned-label';
import { remoteText } from '../output/remote-text';
import { namedAutoRoutersEnabled, routerModelId } from './auto-routers';
import { isReasoningEffort } from './auto-routers-write';
import {
  ROUTER_CAPABILITIES,
  formatSelector,
  memberSlug,
  type CustomRouter,
  type CustomRouterMember,
} from './custom-routers';
import {
  aiGatewayStep,
  type Failure,
  printSteps,
} from './private-inference-output';

export const MAX_ROUTER_MEMBERS = 50;

export function parseMembers(
  values: readonly string[]
): { models: CustomRouterMember[] } | { failure: Failure } {
  const models: CustomRouterMember[] = [];
  for (const value of values) {
    if (value.includes('=')) {
      return {
        failure: {
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          message: `Can't read --model ${value}.`,
          issues: [
            {
              field: 'model',
              message: `Custom router members take no score. Use MODEL or MODEL:EFFORT, like openai/gpt-6.1-sol:high.${namedAutoRoutersEnabled() ? ' Scores are for auto routers (vercel ai-gateway routers auto create).' : ''}`,
            },
          ],
        },
      };
    }
    const at = value.lastIndexOf(':');
    const effort = at > 0 ? value.slice(at + 1) : undefined;
    models.push(
      effort !== undefined && isReasoningEffort(effort)
        ? { slug: value.slice(0, at), effort }
        : value
    );
  }
  return { models };
}

export function validateCustomRouterSettings(
  action: string,
  settings: {
    models?: readonly CustomRouterMember[];
    selector?: string;
    displayName?: string;
    description?: string;
    has?: readonly string[];
  }
): Failure | undefined {
  const issues: Array<{ field: string; message: string }> = [];
  const { models, selector, displayName, description, has } = settings;
  if (selector === 'intelligence') {
    issues.push({
      field: 'selector',
      message: namedAutoRoutersEnabled()
        ? "Custom routers can't use the intelligence selector. Create an auto router with vercel ai-gateway routers auto create."
        : "Custom routers can't use the intelligence selector. Use declared, cost, ttft or tps, or call vercel/auto.",
    });
  } else if (selector !== undefined && !SELECTORS.includes(selector)) {
    issues.push({
      field: 'selector',
      message: 'Use declared, cost, ttft or tps.',
    });
  }
  if (models !== undefined && models.length > MAX_ROUTER_MEMBERS) {
    issues.push({
      field: 'model',
      message: `A custom router takes up to ${MAX_ROUTER_MEMBERS} members, got ${models.length}.`,
    });
  }
  if (models !== undefined && models.length === 0) {
    issues.push({
      field: 'model',
      message: 'A custom router needs at least 1 member.',
    });
  }
  if (models?.some(member => memberSlug(member).trim() === '')) {
    issues.push({ field: 'model', message: 'Give each --model a value.' });
  }
  const seen = new Set<string>();
  for (const member of models ?? []) {
    const effort = typeof member === 'string' ? undefined : member.effort;
    const key = `${memberSlug(member)}:${effort ?? ''}`;
    if (seen.has(key)) {
      issues.push({
        field: 'model',
        message: `${memberSlug(member)}${effort ? ` at ${effort} effort` : ''} is listed more than once.`,
      });
    }
    seen.add(key);
  }
  for (const [field, value] of [
    ['display-name', displayName],
    ['description', description],
  ] as const) {
    if (value !== undefined && value.trim() === '') {
      issues.push({
        field,
        message: `Give --${field} a value, or leave it out.`,
      });
    }
  }
  const unknown = (has ?? []).filter(
    value => !(ROUTER_CAPABILITIES as readonly string[]).includes(value)
  );
  if (unknown.length > 0) {
    issues.push({
      field: 'has',
      message: `${unknown.join(', ')} ${unknown.length === 1 ? "isn't a capability" : "aren't capabilities"}. Use implicit-caching, reasoning, structured-output, tool-use or vision.`,
    });
  }
  if (issues.length === 0) return undefined;
  return {
    reason: AGENT_REASON.INVALID_ARGUMENTS,
    message: `Can't ${action}. ${issues.length === 1 ? '1 setting is' : `${issues.length} settings are`} invalid.`,
    issues,
  };
}

export function capabilitiesInput(
  values: readonly string[] | undefined
): string[] | undefined {
  const picked = ROUTER_CAPABILITIES.filter(capability =>
    values?.includes(capability)
  );
  return picked.length > 0 ? picked : undefined;
}

export function selectorInput(
  selector: string | undefined
): string | null | undefined {
  return selector === 'declared' ? null : selector;
}

export function printCustomRouterResult(
  client: Client,
  json: boolean,
  outcome: 'created' | 'updated',
  router: CustomRouter
): number {
  output.stopSpinner();
  const modelId = routerModelId(router.virtualModelSlug);
  const step = aiGatewayStep(
    client,
    ['routers', 'custom', 'inspect', router.virtualModelSlug],
    'Inspect it'
  );
  if (json) {
    const customRouter = { modelId, ...router };
    return writeJsonResult(client, { outcome, customRouter, next: [step] });
  }
  const verb = outcome === 'created' ? 'Created' : 'Updated';
  const members = (router.models ?? []).map(member =>
    remoteText(memberSlug(member))
  );
  output.print(`${formatAlignedLabel(verb, modelId, { gutter: '✓' })}\n`);
  output.print(
    `${formatAlignedLabel('Selector', formatSelector(router.selector && remoteText(router.selector)))}\n`
  );
  output.print(`${formatAlignedLabel('Members', members.join(', '))}\n`);
  printSteps(client, [step]);
  if (!client.stdout.isTTY || !canPromptOnTerminal(client)) {
    client.stdout.write(`${modelId}\n`);
  }
  return 0;
}

const SELECTORS: readonly string[] = ['declared', 'cost', 'ttft', 'tps'];
