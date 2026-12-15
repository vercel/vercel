import type Client from '../client';

/** Known values for prompts, labels and help; the API validates. */
export const CONNECTION_TYPES = [
  'openai',
  'openai-responses',
  'open-responses',
  'anthropic',
] as const;

export type ConnectionType = (typeof CONNECTION_TYPES)[number];

export const DEFAULT_CONNECTION_TYPE: ConnectionType = 'openai';

export type PrivateResourceStatus = 'active' | 'inactive';

/** Known values for prompts, labels and help; the API validates. */
export const MODEL_TYPES = [
  'language',
  'embedding',
  'image',
  'reranking',
  'video',
  'speech',
  'transcription',
  'realtime',
  'evaluation',
  'decision',
] as const;

export type ModelType = (typeof MODEL_TYPES)[number];

/** Known capability values for prompts, labels and help; the API validates. */
export const MODEL_CAPABILITIES = [
  'audio-input',
  'explicit-caching',
  'file-input',
  'image-generation',
  'implicit-caching',
  'music',
  'reasoning',
  'sound-effects',
  'structured-output',
  'tool-use',
  'video-generation',
  'vision',
  'web-search',
  'websocket-realtime',
] as const;

export type ModelCapability = (typeof MODEL_CAPABILITIES)[number];

export function isKnownModelCapability(
  value: string
): value is ModelCapability {
  return (MODEL_CAPABILITIES as readonly string[]).includes(value);
}

export const PRIVATE_MODEL_PREFIX = 'private/';

export type PrivateProvider = {
  ownerId: string;
  providerSlug: string;
  credentialId: string;
  displayName: string;
  iconUrl?: string;
  baseUrl: string;
  compat: ConnectionType;
  zeroDataRetention: boolean;
  status: PrivateResourceStatus;
  deleted: boolean;
  lastFourChars?: string;
  updatedBy?: string;
  createdAt: number;
  updatedAt: number;
};

export type PrivateModelProvider = {
  providerSlug: string;
  baseUrl: string;
  compat: ConnectionType;
  zeroDataRetention: boolean;
  status: PrivateResourceStatus;
  deleted: boolean;
};

export type PrivateModel = {
  ownerId: string;
  privateModelSlug: string;
  privateProviderSlug: string;
  apiModelId: string;
  displayName: string;
  description?: string;
  status: PrivateResourceStatus;
  type?: ModelType;
  contextWindow?: number;
  maxTokens?: number;
  tags?: string[];
  capabilities?: string[];
  modelClass?: number;
  deleted: boolean;
  updatedBy?: string;
  createdAt: number;
  updatedAt: number;
  provider?: PrivateModelProvider | null;
};

export type UpstreamModel = {
  id: string;
  displayName?: string;
  ownedBy?: string;
  contextWindow?: number;
  maxTokens?: number;
};

export type UpstreamModels = {
  models: UpstreamModel[];
  truncated: boolean;
};

export type CreatePrivateProviderInput = {
  providerSlug: string;
  displayName: string;
  baseUrl: string;
  compat?: ConnectionType;
  credentials: string;
  iconUrl?: string;
  zeroDataRetention?: boolean;
  status?: PrivateResourceStatus;
};

export type UpdatePrivateProviderInput = Partial<
  Omit<CreatePrivateProviderInput, 'providerSlug'>
>;

export type CreatePrivateModelInput = {
  privateModelSlug: string;
  privateProviderSlug: string;
  apiModelId: string;
  displayName: string;
  type?: ModelType;
  description?: string;
  contextWindow?: number;
  maxTokens?: number;
  tags?: string[];
  capabilities?: string[];
  status?: PrivateResourceStatus;
};

export type UpdatePrivateModelInput = Partial<
  Omit<CreatePrivateModelInput, 'privateModelSlug'>
>;

const PROVIDERS_PATH = '/ai-gateway/private-providers';
const MODELS_PATH = '/ai-gateway/private-models';
// No endpoint here documents idempotency, so mutations (and discovery, whose
// upstream errors aren't transient) never retry.
const NO_RETRIES = { retries: 0 };

// ownerId is never sent: the api derives it from the caller's credentials.
function providerQuery(providerSlug: string): string {
  return `?providerSlug=${encodeURIComponent(providerSlug)}`;
}

function modelQuery(privateModelSlug: string): string {
  return `?privateModelSlug=${encodeURIComponent(privateModelSlug)}`;
}

export async function listPrivateProviders(
  client: Client
): Promise<PrivateProvider[]> {
  const res = await client.fetch<{ privateProviders?: PrivateProvider[] }>(
    PROVIDERS_PATH,
    { method: 'GET' }
  );
  return res.privateProviders ?? [];
}

export async function getPrivateProvider(
  client: Client,
  providerSlug: string
): Promise<PrivateProvider> {
  return client.fetch<PrivateProvider>(
    `${PROVIDERS_PATH}/get${providerQuery(providerSlug)}`,
    { method: 'GET' }
  );
}

export async function createPrivateProvider(
  client: Client,
  input: CreatePrivateProviderInput
): Promise<PrivateProvider> {
  return client.fetch<PrivateProvider>(PROVIDERS_PATH, {
    method: 'POST',
    body: input,
    retry: NO_RETRIES,
  });
}

export async function updatePrivateProvider(
  client: Client,
  providerSlug: string,
  input: UpdatePrivateProviderInput
): Promise<PrivateProvider> {
  return client.fetch<PrivateProvider>(
    `${PROVIDERS_PATH}${providerQuery(providerSlug)}`,
    { method: 'PATCH', body: input, retry: NO_RETRIES }
  );
}

export async function deletePrivateProvider(
  client: Client,
  providerSlug: string
): Promise<void> {
  await client.fetch(`${PROVIDERS_PATH}${providerQuery(providerSlug)}`, {
    method: 'DELETE',
    retry: NO_RETRIES,
  });
}

export async function listUpstreamModels(
  client: Client,
  providerSlug: string
): Promise<UpstreamModels> {
  const res = await client.fetch<Partial<UpstreamModels>>(
    `${PROVIDERS_PATH}/upstream-models`,
    { method: 'POST', body: { providerSlug }, retry: NO_RETRIES }
  );
  return { models: res.models ?? [], truncated: res.truncated === true };
}

export async function listPrivateModels(
  client: Client
): Promise<PrivateModel[]> {
  const res = await client.fetch<{ privateModels?: PrivateModel[] }>(
    MODELS_PATH,
    { method: 'GET' }
  );
  return res.privateModels ?? [];
}

export async function getPrivateModel(
  client: Client,
  privateModelSlug: string
): Promise<PrivateModel> {
  return client.fetch<PrivateModel>(
    `${MODELS_PATH}/get${modelQuery(privateModelSlug)}`,
    { method: 'GET' }
  );
}

export async function createPrivateModel(
  client: Client,
  input: CreatePrivateModelInput
): Promise<PrivateModel> {
  return client.fetch<PrivateModel>(MODELS_PATH, {
    method: 'POST',
    body: input,
    retry: NO_RETRIES,
  });
}

export async function updatePrivateModel(
  client: Client,
  privateModelSlug: string,
  input: UpdatePrivateModelInput
): Promise<PrivateModel> {
  return client.fetch<PrivateModel>(
    `${MODELS_PATH}${modelQuery(privateModelSlug)}`,
    { method: 'PATCH', body: input, retry: NO_RETRIES }
  );
}

export async function deletePrivateModel(
  client: Client,
  privateModelSlug: string
): Promise<void> {
  await client.fetch(`${MODELS_PATH}${modelQuery(privateModelSlug)}`, {
    method: 'DELETE',
    retry: NO_RETRIES,
  });
}

export function gatewayModelId(privateModelSlug: string): string {
  return `${PRIVATE_MODEL_PREFIX}${privateModelSlug}`;
}

export function withGatewayModelId<T extends { privateModelSlug: string }>(
  model: T
): T & { gatewayModelId: string } {
  const { pricing: _pricing, ...rest } = model as T & { pricing?: unknown };
  return {
    ...rest,
    gatewayModelId: gatewayModelId(model.privateModelSlug),
  } as T & { gatewayModelId: string };
}

const MAX_SLUG_LENGTH = 64;

export function isValidPrivateSlug(value: string): boolean {
  return /^[a-zA-Z0-9_.-]{1,64}$/.test(value);
}

export function isSafeBaseUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    return false;
  }
  return !url.port || url.port === '443';
}

// Slug rules match the dashboard's discover flow so both surfaces pick the
// same slug for the same upstream model.
function trimSlugEdges(value: string): string {
  return value.replace(/^[-.]+|[-.]+$/g, '');
}

export function slugFromApiModel(apiModelId: string): string {
  const slug = trimSlugEdges(apiModelId.replace(/[^a-zA-Z0-9_.-]+/g, '-'));
  return trimSlugEdges(slug.slice(0, MAX_SLUG_LENGTH)) || 'model';
}

function uniqueSlug(base: string, takenLower: ReadonlySet<string>): string {
  if (!takenLower.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const stem = base.slice(0, MAX_SLUG_LENGTH - suffix.length);
    const candidate = `${stem.replace(/[-.]+$/, '') || 'model'}${suffix}`;
    if (!takenLower.has(candidate.toLowerCase())) return candidate;
  }
}

/**
 * Slugs keyed by api model id, unique against `existingSlugs` and each other,
 * ignoring case as the API's keys do.
 */
export function planModelSlugs(
  apiModelIds: readonly string[],
  existingSlugs: Iterable<string>
): Map<string, string> {
  const taken = new Set(Array.from(existingSlugs, slug => slug.toLowerCase()));
  const plan = new Map<string, string>();
  for (const apiModelId of apiModelIds) {
    const slug = uniqueSlug(slugFromApiModel(apiModelId), taken);
    taken.add(slug.toLowerCase());
    plan.set(apiModelId, slug);
  }
  return plan;
}

export function maskedApiKey(lastFourChars: string | undefined): string {
  return `••••${lastFourChars ?? ''}`;
}
