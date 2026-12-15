import type Client from '../client';
import { ROUTER_MODEL_PREFIX } from './auto-routers';

export const MAX_CUSTOM_ROUTERS = 50;

export const ROUTER_CAPABILITIES = [
  'implicit-caching',
  'reasoning',
  'structured-output',
  'tool-use',
  'vision',
] as const;

export type CustomRouterMember =
  | string
  | { slug: string; intelligence?: number; effort?: string };

export type CustomRouterInput = {
  models?: CustomRouterMember[];
  selector?: string | null;
  displayName?: string;
  description?: string;
  has?: string[];
  zeroDataRetention?: boolean;
  disallowPromptTraining?: boolean;
};

export type CustomRouter = {
  virtualModelSlug: string;
  kind: string;
  models?: CustomRouterMember[];
  selector?: string | null;
  displayName?: string;
  description?: string;
  has?: string[];
  zeroDataRetention?: boolean;
  disallowPromptTraining?: boolean;
  status?: string;
  deleted?: boolean;
  autoRouterDefaultVersion?: number;
  createdAt: number;
  updatedAt: number;
};

export function parseCustomRouterSlug(
  arg: string | undefined
): string | undefined {
  if (arg === undefined) return undefined;
  const slug = arg.startsWith(ROUTER_MODEL_PREFIX)
    ? arg.slice(ROUTER_MODEL_PREFIX.length)
    : arg;
  return SLUG.test(slug) && !DOT_SEGMENT.test(slug) ? slug : undefined;
}

export function isAutoRouter(router: CustomRouter): boolean {
  return (
    router.selector === 'intelligence' &&
    router.autoRouterDefaultVersion !== undefined
  );
}

export function memberSlug(member: CustomRouterMember): string {
  return typeof member === 'string' ? member : member.slug;
}

export function formatSelector(selector: string | null | undefined): string {
  return SELECTOR_LABELS[selector ?? 'declared'] ?? selector ?? '';
}

export function formatRouterStatus(router: CustomRouter): string {
  if (router.deleted) return 'Archived';
  const status = router.status ?? 'active';
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export async function listCustomRouters(
  client: Client
): Promise<CustomRouter[]> {
  const res = await client.fetch<{ routers?: CustomRouter[] }>(
    '/ai-gateway/routers',
    { method: 'GET' }
  );
  return res.routers ?? [];
}

export async function getVirtualModelConfig(
  client: Client,
  slug: string
): Promise<CustomRouter> {
  return client.fetch<CustomRouter>(
    `/ai-gateway/virtual-model-configs/${encodeURIComponent(slug)}`,
    { method: 'GET', redactUrl: true }
  );
}

export async function createCustomRouter(
  client: Client,
  slug: string,
  input: CustomRouterInput
): Promise<CustomRouter> {
  return client.fetch<CustomRouter>('/ai-gateway/virtual-model-configs', {
    method: 'POST',
    body: { virtualModelSlug: slug, kind: 'router', ...input },
    retry: NO_RETRIES,
  });
}

export async function updateCustomRouter(
  client: Client,
  slug: string,
  input: CustomRouterInput
): Promise<CustomRouter> {
  return client.fetch<CustomRouter>(vmcPath(slug), {
    method: 'PATCH',
    body: input,
    retry: NO_RETRIES,
    redactUrl: true,
  });
}

export async function deleteCustomRouter(
  client: Client,
  slug: string
): Promise<void> {
  await client.fetch(vmcPath(slug), {
    method: 'DELETE',
    retry: NO_RETRIES,
    redactUrl: true,
  });
}

const vmcPath = (slug: string) =>
  `/ai-gateway/virtual-model-configs/${encodeURIComponent(slug)}`;
const NO_RETRIES = { retries: 0 };
const SLUG = /^[a-zA-Z0-9_.-]{1,128}$/;
const DOT_SEGMENT = /^\.{1,2}$/;

const SELECTOR_LABELS: Record<string, string> = {
  declared: 'Declared order',
  cost: 'Cost',
  ttft: 'Time to first token',
  tps: 'Tokens per second',
  intelligence: 'Intelligence',
};
