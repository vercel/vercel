import type Client from '../client';
import { AGENT_REASON } from '../agent-output-constants';
import { isAPIError } from '../errors-ts';
import {
  aiGatewayStep,
  reportFailure,
  type NextStep,
} from './private-inference-output';
import {
  AUTO_ROUTER_MODEL_ID,
  routerModelId,
  type AutoRouter,
} from './auto-routers';

export function autoRoutersStep(
  client: Client,
  args: string[],
  when: string
): NextStep {
  return aiGatewayStep(client, ['routers', 'auto', ...args], when);
}

export function autoRoutersReadForbidden(team: string) {
  return {
    message: `Your role on ${team} can't read auto routers.`,
    recovery: 'Ask a team owner for a role that can, such as Developer.',
  };
}

export function withModelId(router: AutoRouter) {
  return { modelId: routerModelId(router.slug), ...router };
}

export function isAutoRoutersNotEnabled(err: unknown): boolean {
  return (
    isAPIError(err) &&
    err.status === 403 &&
    err.code === 'auto_routers_not_enabled'
  );
}

export function reportAutoRoutersNotEnabled(
  client: Client,
  json: boolean,
  blocked: { action: string; team: string }
): number {
  return reportFailure(client, json, {
    reason: AGENT_REASON.AUTO_ROUTERS_NOT_ENABLED,
    message: `Can't ${blocked.action}. Team auto routers aren't enabled for ${blocked.team}.`,
    next: [
      autoRoutersStep(
        client,
        ['inspect', AUTO_ROUTER_MODEL_ID],
        `Inspect ${AUTO_ROUTER_MODEL_ID} instead`
      ),
    ],
  });
}
