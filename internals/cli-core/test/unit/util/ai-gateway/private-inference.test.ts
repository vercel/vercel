import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import Client, { type FetchOptions } from '../../../../src/util/client';
import {
  createPrivateModel,
  createPrivateProvider,
  deletePrivateModel,
  deletePrivateProvider,
  getPrivateModel,
  getPrivateProvider,
  isSafeBaseUrl,
  isValidPrivateSlug,
  listPrivateModels,
  listPrivateProviders,
  listUpstreamModels,
  maskedApiKey,
  planModelSlugs,
  slugFromApiModel,
  updatePrivateModel,
  updatePrivateProvider,
  withGatewayModelId,
  type PrivateModel,
  type PrivateProvider,
} from '../../../../src/util/ai-gateway/private-inference';

const provider = {
  providerSlug: 'my.provider',
  displayName: 'My provider',
  baseUrl: 'https://llm.example.com/v1',
} as PrivateProvider;
const model = {
  privateModelSlug: 'llama-3',
  apiModelId: 'meta/llama-3',
} as PrivateModel;
const providerInput = {
  ...provider,
  compat: 'anthropic' as const,
  credentials: 'sk-test-fake',
  zeroDataRetention: true,
};
const modelInput = {
  privateModelSlug: 'llama-3',
  privateProviderSlug: 'my.provider',
  apiModelId: 'meta/llama-3',
  displayName: 'Llama 3',
};
const upstream = { models: [{ id: 'gpt-x', contextWindow: 8192 }] };
const P = '/ai-gateway/private-providers';
const M = '/ai-gateway/private-models';

const requests: {
  request: string;
  call: () => Promise<unknown>;
  query?: Record<string, string>;
  body?: unknown;
  reply?: unknown;
  result?: unknown;
}[] = [
  {
    request: `GET ${P}`,
    call: () => listPrivateProviders(client),
    reply: { privateProviders: [provider] },
    result: [provider],
  },
  {
    request: `GET ${P}/get`,
    query: { providerSlug: 'a b&c' },
    call: () => getPrivateProvider(client, 'a b&c'),
    reply: provider,
  },
  {
    request: `POST ${P}`,
    call: () => createPrivateProvider(client, providerInput),
    body: providerInput,
    reply: provider,
  },
  {
    request: `PATCH ${P}`,
    query: { providerSlug: 'p/1' },
    call: () => updatePrivateProvider(client, 'p/1', { status: 'inactive' }),
    body: { status: 'inactive' },
    reply: provider,
  },
  {
    request: `DELETE ${P}`,
    query: { providerSlug: 'p/1' },
    call: () => deletePrivateProvider(client, 'p/1'),
  },
  {
    request: `POST ${P}/upstream-models`,
    call: () => listUpstreamModels(client, 'my.provider'),
    body: { providerSlug: 'my.provider' },
    reply: { ...upstream, truncated: true },
  },
  {
    request: `GET ${M}`,
    call: () => listPrivateModels(client),
    reply: { privateModels: [model] },
    result: [model],
  },
  {
    request: `GET ${M}/get`,
    query: { privateModelSlug: 'x/y?z' },
    call: () => getPrivateModel(client, 'x/y?z'),
    reply: model,
  },
  {
    request: `POST ${M}`,
    call: () => createPrivateModel(client, modelInput),
    body: modelInput,
    reply: model,
  },
  {
    request: `PATCH ${M}`,
    query: { privateModelSlug: 'm#1' },
    call: () => updatePrivateModel(client, 'm#1', { status: 'inactive' }),
    body: { status: 'inactive' },
    reply: model,
  },
  {
    request: `DELETE ${M}`,
    query: { privateModelSlug: 'm#1' },
    call: () => deletePrivateModel(client, 'm#1'),
  },
];

describe('private inference api client', () => {
  let teamId: string;

  beforeEach(() => {
    useUser();
    teamId = useTeam().id;
    client.config.currentTeam = teamId;
  });

  it.each(requests)('$request', async testCase => {
    const { request, call, query, body = {}, reply } = testCase;
    const [method, path] = request.split(' ');
    const seen: { method?: string; query?: object; body?: unknown } = {};
    const route = method.toLowerCase() as 'get' | 'post' | 'patch' | 'delete';
    client.scenario[route](path, (req, res) => {
      Object.assign(seen, { method: req.method, query: req.query });
      seen.body = req.body;
      if (reply === undefined) res.status(204).end();
      else res.json(reply);
    });

    const expected = 'result' in testCase ? testCase.result : reply;
    await expect(call()).resolves.toEqual(expected);
    expect(seen.method).toBe(method);
    expect(seen.query).toEqual({ ...query, teamId });
    expect(seen.body).toEqual(body);
    expect(seen.query).not.toHaveProperty('ownerId');
    expect(seen.body).not.toHaveProperty('ownerId');
  });

  it('treats a missing list key as empty', async () => {
    client.scenario.get(P, (_req, res) => res.json({}));
    client.scenario.get(M, (_req, res) => res.json({}));

    await expect(listPrivateProviders(client)).resolves.toEqual([]);
    await expect(listPrivateModels(client)).resolves.toEqual([]);
  });

  it('propagates api errors with their code', async () => {
    client.scenario.get(`${M}/get`, (_req, res) => {
      res.status(404).json({
        error: { code: 'private_model_not_found', message: 'Not found' },
      });
    });

    await expect(getPrivateModel(client, 'nope')).rejects.toMatchObject({
      status: 404,
      code: 'private_model_not_found',
    });
  });

  describe('with the real client retries', () => {
    // The mock client turns retries off unless a request sets them.
    beforeEach(() => {
      vi.spyOn(client, 'fetch').mockImplementation(
        (url: string, opts?: FetchOptions) =>
          Client.prototype.fetch.call(client, url, opts)
      );
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each([
      ['post', P, () => createPrivateProvider(client, providerInput)],
      ['patch', P, () => updatePrivateProvider(client, 'p', {})],
      ['delete', P, () => deletePrivateProvider(client, 'p')],
      ['post', `${P}/upstream-models`, () => listUpstreamModels(client, 'p')],
      ['post', M, () => createPrivateModel(client, modelInput)],
      ['patch', M, () => updatePrivateModel(client, 'm', {})],
      ['delete', M, () => deletePrivateModel(client, 'm')],
    ] as const)('a 500 on %s %s is sent once', async (method, path, call) => {
      let requests = 0;
      client.scenario[method](path, (_req, res) => {
        requests++;
        res.status(500).json({ error: { code: 'boom', message: 'Boom' } });
      });

      await expect(call()).rejects.toMatchObject({ status: 500, code: 'boom' });
      expect(requests).toBe(1);
    });
  });
});

describe('private inference helpers', () => {
  it('adds the private/ gateway model id', () => {
    expect(withGatewayModelId(model)).toEqual({
      ...model,
      gatewayModelId: 'private/llama-3',
    });
  });

  it('leaves pricing out of the model', () => {
    const priced = { ...model, pricing: [{ unitAmount: '0.20' }] };
    expect(withGatewayModelId(priced)).toStrictEqual({
      ...model,
      gatewayModelId: 'private/llama-3',
    });
  });

  it.each([
    ['a', true],
    ['My_model.v2-beta', true],
    ['a'.repeat(64), true],
    ['', false],
    ['a'.repeat(65), false],
    ['meta/llama', false],
  ])('isValidPrivateSlug(%j) is %s', (value, expected) => {
    expect(isValidPrivateSlug(value)).toBe(expected);
  });

  it.each([
    ['https://llm.example.com/v1', true],
    ['https://llm.example.com:443/v1', true],
    ['http://llm.example.com', false],
    ['https://user@llm.example.com', false],
    ['https://user:pass@llm.example.com', false],
    ['https://llm.example.com:8443', false],
    ['llm.example.com', false],
    ['', false],
  ])('isSafeBaseUrl(%j) is %s', (value, expected) => {
    expect(isSafeBaseUrl(value)).toBe(expected);
  });

  it.each([
    ['gpt-4o_mini.v2', 'gpt-4o_mini.v2'],
    ['meta/llama 3:70b', 'meta-llama-3-70b'],
    ['a//@@b', 'a-b'],
    ['/models/llama/', 'models-llama'],
    ['..-model-..', 'model'],
    ['a'.repeat(70), 'a'.repeat(64)],
    [`${'a'.repeat(63)}-bbb`, 'a'.repeat(63)],
    ['', 'model'],
    ['///', 'model'],
  ])('slugFromApiModel(%j) is %j', (value, expected) => {
    expect(slugFromApiModel(value)).toBe(expected);
  });

  it('plans slugs keyed by api model id, suffixing collisions', () => {
    const plan = planModelSlugs(
      ['gpt-4o', 'meta/llama', 'meta:llama', 'meta llama'],
      ['meta-llama']
    );
    expect(plan).toEqual(
      new Map([
        ['gpt-4o', 'gpt-4o'],
        ['meta/llama', 'meta-llama-2'],
        ['meta:llama', 'meta-llama-3'],
        ['meta llama', 'meta-llama-4'],
      ])
    );
  });

  it('suffixes slugs that differ from existing ones only in case', () => {
    const plan = planModelSlugs(['gpt-4o', 'Llama-3'], ['GPT-4o', 'LLAMA-3']);
    expect(plan).toEqual(
      new Map([
        ['gpt-4o', 'gpt-4o-2'],
        ['Llama-3', 'Llama-3-2'],
      ])
    );
  });

  it('suffixes slugs that differ from earlier planned ones only in case', () => {
    const plan = planModelSlugs(['Qwen', 'qwen', 'QWEN'], ['qwen-2']);
    expect([...plan.values()]).toEqual(['Qwen', 'qwen-3', 'QWEN-4']);
  });

  it('shortens the stem so suffixed slugs stay within 64 characters', () => {
    const long = 'a'.repeat(64);
    const dotted = `${'b'.repeat(61)}.cd`;
    const plan = planModelSlugs([long, `${long}/x`, dotted], [long, dotted]);
    expect([...plan.values()]).toEqual([
      `${'a'.repeat(62)}-2`,
      `${'a'.repeat(62)}-3`,
      `${'b'.repeat(61)}-2`,
    ]);
  });

  it('masks api keys to their last four characters', () => {
    expect(maskedApiKey('abcd')).toBe('••••abcd');
    expect(maskedApiKey(undefined)).toBe('••••');
  });
});
