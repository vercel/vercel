import type Client from '../client';

export const AUTO_ROUTER_MODEL_ID = 'vercel/auto';
export const ROUTER_MODEL_PREFIX = 'router/';
export const MAX_AUTO_ROUTERS = 350;

export function namedAutoRoutersEnabled(): boolean {
  return process.env.__VERCEL_FF_AI_GATEWAY_NAMED_AUTO_ROUTERS === '1';
}

export type AutoRouterMember = {
  slug: string;
  intelligence: number;
  effort?: string;
};

export interface AutoRouterConfig {
  models: AutoRouterMember[];
  decisionModel: string;
  preference: string;
  tierDescriptions: string[] | null;
}

export interface AutoRouterDefault extends AutoRouterConfig {
  version: number;
  providerOnly: string[];
}

export interface AutoRouter extends AutoRouterConfig {
  slug: string;
  defaultVersion: number;
  createdAt: number;
  updatedAt: number;
  createdBy: string | null;
  updatedBy: string | null;
}

export type AutoRouterInput = {
  models?: AutoRouterMember[];
  decisionModel?: string;
  preference?: string;
  tierDescriptions?: string[] | null;
};

export type AutoRouterTarget =
  | { kind: 'default' }
  | { kind: 'router'; slug: string };

export const AUTO_ROUTER_TIERS = [
  { id: 'light', label: 'Light', min: 0, max: 0.3 },
  { id: 'standard', label: 'Standard', min: 0.3, max: 0.6 },
  { id: 'advanced', label: 'Advanced', min: 0.6, max: 0.85 },
  { id: 'frontier', label: 'Frontier', min: 0.85, max: 1 },
] as const;

export const RESERVED_AUTO_ROUTER_NAMES =
  'auto, create, vercel and names starting with vercel- are reserved. Choose another name.';

export function isReservedAutoRouterSlug(slug: string): boolean {
  const lower = slug.toLowerCase();
  return RESERVED_SLUGS.includes(lower) || lower.startsWith('vercel-');
}

export function parseAutoRouterTarget(
  arg: string | undefined
): AutoRouterTarget | undefined {
  if (arg === undefined) return undefined;
  if (arg.toLowerCase() === AUTO_ROUTER_MODEL_ID) return { kind: 'default' };
  const slug = arg.startsWith(ROUTER_MODEL_PREFIX)
    ? arg.slice(ROUTER_MODEL_PREFIX.length)
    : arg;
  return SLUG.test(slug) && !DOT_SEGMENT.test(slug)
    ? { kind: 'router', slug: slug.toLowerCase() }
    : undefined;
}

export function routerModelId(slug: string): string {
  return `${ROUTER_MODEL_PREFIX}${slug}`;
}

export function tierLabel(intelligence: number): string {
  return (
    AUTO_ROUTER_TIERS.find(tier => intelligence <= tier.max)?.label ??
    'Frontier'
  );
}

export function formatIntelligence(intelligence: number): string {
  return `${Math.round(intelligence * 10000) / 100}/100`;
}

export function formatPreference(preference: string): string {
  return preference.charAt(0).toUpperCase() + preference.slice(1);
}

export function providerFamilies(providers: readonly string[]): string[] {
  return [
    ...new Set(
      providers.map(provider => VARIANT.exec(provider)?.[1] ?? provider)
    ),
  ];
}

export async function getAutoRouterDefault(
  client: Client
): Promise<AutoRouterDefault> {
  return (await getAutoRouterDefaults(client)).defaults;
}

export async function getAutoRouterDefaults(client: Client): Promise<{
  defaults: AutoRouterDefault;
  builtInTierDescriptions?: string[];
}> {
  const res = await client.fetch<{
    default: AutoRouterDefault;
    builtInTierDescriptions?: unknown;
  }>('/ai-gateway/auto-router', { method: 'GET' });
  const builtIn = res.builtInTierDescriptions;
  return {
    defaults: res.default,
    ...(Array.isArray(builtIn) &&
      builtIn.length === AUTO_ROUTER_TIERS.length &&
      builtIn.every(
        entry => typeof entry === 'string' && entry.trim() !== ''
      ) && { builtInTierDescriptions: builtIn }),
  };
}

export async function listAutoRouters(client: Client): Promise<AutoRouter[]> {
  const res = await client.fetch<{ routers?: AutoRouter[] }>(ROUTERS_PATH, {
    method: 'GET',
  });
  return res.routers ?? [];
}

export async function getAutoRouter(
  client: Client,
  slug: string
): Promise<AutoRouter> {
  return client.fetch<AutoRouter>(
    `${ROUTERS_PATH}/${encodeURIComponent(slug)}`,
    { method: 'GET', redactUrl: true }
  );
}

export async function createAutoRouter(
  client: Client,
  slug: string,
  input: AutoRouterInput
): Promise<AutoRouter> {
  return client.fetch<AutoRouter>(ROUTERS_PATH, {
    method: 'POST',
    body: { slug, ...input },
    retry: NO_RETRIES,
  });
}

export async function updateAutoRouter(
  client: Client,
  slug: string,
  input: AutoRouterInput
): Promise<AutoRouter> {
  return client.fetch<AutoRouter>(
    `${ROUTERS_PATH}/${encodeURIComponent(slug)}`,
    { method: 'PATCH', body: input, retry: NO_RETRIES, redactUrl: true }
  );
}

export async function deleteAutoRouter(
  client: Client,
  slug: string
): Promise<void> {
  await client.fetch(`${ROUTERS_PATH}/${encodeURIComponent(slug)}`, {
    method: 'DELETE',
    retry: NO_RETRIES,
    redactUrl: true,
  });
}

const NO_RETRIES = { retries: 0 };
const ROUTERS_PATH = '/ai-gateway/auto-router/routers';
const SLUG = /^[a-z0-9_.-]{1,64}$/i;
const DOT_SEGMENT = /^\.{1,2}$/;
const RESERVED_SLUGS: readonly string[] = ['auto', 'create', 'vercel'];
const VARIANT = /^([a-z0-9]+)[A-Z]/;
