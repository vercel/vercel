import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import Client, { type FetchOptions } from '../../../../src/util/client';
import { PaginationError } from '../../../../src/util/pagination';
import {
  fetchGatewayPages,
  getGatewayRequest,
  getGatewaySession,
  listGatewayRequests,
  listGatewaySessions,
  type GatewayPage,
  type GatewayRequest,
  type GatewaySession,
} from '../../../../src/util/ai-gateway/logs';

const request = { generationId: 'gen_01KA', httpStatus: 200 } as GatewayRequest;
const session = { clientSessionId: 'sess-1', requests: 3 } as GatewaySession;
const window = {
  since: '2026-11-15T18:00:00.000Z',
  until: '2026-11-15T19:00:00.000Z',
};
const R = '/ai-gateway/requests';
const S = '/ai-gateway/sessions';

const calls: {
  request: string;
  call: () => Promise<unknown>;
  query: Record<string, string>;
  reply: unknown;
  result?: unknown;
}[] = [
  {
    request: `GET ${R}/list`,
    call: () =>
      listGatewayRequests(client, {
        ...window,
        order: 'asc',
        limit: 50,
        cursor: 'c1',
        aiModel: ['openai/gpt-5', 'anthropic/claude-opus-4'],
        codingAgent: [],
        httpStatus: ['429', '5xx'],
        credentialOwnerId: ['usr_a', 'usr_b'],
        clientSessionId: 'a,b&c',
      }),
    query: {
      ...window,
      order: 'asc',
      limit: '50',
      cursor: 'c1',
      aiModel: 'openai/gpt-5,anthropic/claude-opus-4',
      httpStatus: '429,5xx',
      credentialOwnerId: 'usr_a,usr_b',
      clientSessionId: 'a,b&c',
    },
    reply: { requests: [request], nextCursor: 'c2' },
  },
  {
    request: `GET ${R}/get`,
    call: () => getGatewayRequest(client, 'gen_01KA'),
    query: { generationId: 'gen_01KA' },
    reply: { request },
    result: request,
  },
  {
    request: `GET ${S}/list`,
    call: () =>
      listGatewaySessions(client, { ...window, keyId: ['key_1', 'key_2'] }),
    query: { ...window, keyId: 'key_1,key_2' },
    reply: { sessions: [session], nextCursor: null },
  },
  {
    request: `GET ${S}/get`,
    call: () => getGatewaySession(client, { clientSessionId: 'a b,c' }),
    query: { clientSessionId: 'a b,c' },
    reply: { session },
    result: session,
  },
];

describe('gateway requests and sessions api client', () => {
  let teamId: string;

  beforeEach(() => {
    useUser();
    teamId = useTeam().id;
    client.config.currentTeam = teamId;
  });

  it.each(calls)('$request', async testCase => {
    const { request, call, query, reply } = testCase;
    const seen: { method?: string; query?: object } = {};
    client.scenario.get(request.split(' ')[1], (req, res) => {
      Object.assign(seen, { method: req.method, query: req.query });
      res.json(reply);
    });

    const expected = 'result' in testCase ? testCase.result : reply;
    await expect(call()).resolves.toEqual(expected);
    expect(seen).toEqual({ method: 'GET', query: { ...query, teamId } });
  });

  it('treats missing list keys as an empty last page', async () => {
    client.scenario.get(`${R}/list`, (_req, res) => res.json({}));
    client.scenario.get(`${S}/list`, (_req, res) => res.json({}));

    const requests = await listGatewayRequests(client);
    expect(requests).toEqual({ requests: [], nextCursor: null });
    const sessions = await listGatewaySessions(client);
    expect(sessions).toEqual({ sessions: [], nextCursor: null });
  });

  it.each([
    [400, 'invalid_cursor'],
    [503, 'logs_unavailable'],
  ])('propagates a %i with its code %s', async (status, code) => {
    client.scenario.get(`${R}/list`, (_req, res) => {
      res.set('Retry-After', '1');
      res.status(status).json({ error: { code, message: 'Remote message' } });
    });

    await expect(listGatewayRequests(client)).rejects.toMatchObject({
      status,
      code,
      serverMessage: 'Remote message',
    });
  });

  it.each([
    [`${S}/list`, () => listGatewaySessions(client)],
    [`${S}/get`, () => getGatewaySession(client, { clientSessionId: 's' })],
  ])('sends a failed GET %s once, with the real retries', async (path, call) => {
    const fetch = vi.spyOn(client, 'fetch');
    fetch.mockImplementation((url: string, opts?: FetchOptions) =>
      Client.prototype.fetch.call(client, url, opts)
    );
    let sent = 0;
    client.scenario.get(path, (_req, res) => {
      sent++;
      res.set('Retry-After', '30');
      res.status(503).json({ error: { code: 'logs_unavailable' } });
    });

    await expect(call()).rejects.toMatchObject({ code: 'logs_unavailable' });
    expect(sent).toBe(1);
    fetch.mockRestore();
  });

  it('leaves requests on the default retry', async () => {
    const fetch = vi.spyOn(client, 'fetch').mockResolvedValue({});
    await listGatewayRequests(client);
    await getGatewayRequest(client, 'gen_01KA');
    const retries = fetch.mock.calls.map(([, opts]) => opts?.retry);
    expect(retries).toEqual([undefined, undefined]);
    fetch.mockRestore();
  });
});

describe('fetchGatewayPages', () => {
  const all = Array.from({ length: 250 }, (_, i) => i);
  const boom = new Error('boom');

  function pager(seen: object[], failAt?: number) {
    return async (page: { limit: number; cursor?: string }) => {
      seen.push(page);
      const start = Number(page.cursor ?? 0);
      if (start === failAt) {
        throw boom;
      }
      const end = start + page.limit;
      const nextCursor = end < all.length ? String(end) : null;
      return { rows: all.slice(start, end), nextCursor };
    };
  }

  it('asks for at most 100 rows a page and stops at the limit', async () => {
    const seen: object[] = [];
    const page = await fetchGatewayPages({ limit: 220 }, pager(seen));

    expect(page).toEqual({ rows: all.slice(0, 220), nextCursor: '220' });
    expect(seen).toEqual([
      { limit: 100 },
      { limit: 100, cursor: '100' },
      { limit: 20, cursor: '200' },
    ]);
  });

  it('starts from a cursor and returns null after the last page', async () => {
    const seen: object[] = [];
    const options = { limit: 1000, cursor: '100' };
    const page = await fetchGatewayPages(options, pager(seen));

    expect(page).toEqual({ rows: all.slice(100), nextCursor: null });
    expect(seen).toEqual([
      { limit: 100, cursor: '100' },
      { limit: 100, cursor: '200' },
    ]);
  });

  it('rejects with the error of a failed page and keeps the rows before it and the cursor after them', async () => {
    const fetched: GatewayPage<number> = { rows: [], nextCursor: null };
    const options = { limit: 250, cursor: '50', fetched };
    await expect(fetchGatewayPages(options, pager([], 150))).rejects.toBe(boom);
    expect(fetched).toEqual({ rows: all.slice(50, 150), nextCursor: '150' });
  });

  it('stops when the api returns a cursor again, with no cursor after its rows', async () => {
    const again = async () => ({ rows: [1], nextCursor: 'same' });
    const fetched: GatewayPage<number> = { rows: [], nextCursor: null };
    const paging = fetchGatewayPages({ limit: 150, fetched }, again);
    await expect(paging).rejects.toThrow(PaginationError);
    expect(fetched).toEqual({ rows: [1, 1], nextCursor: null });
  });
});
