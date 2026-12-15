import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  configUpdateFrom,
  countPendingPageIntegrityResources,
  findPageIntegrityResource,
  reviewPageIntegrityResource,
  updatePageIntegrityConfig,
} from '../../../../src/util/page-integrity/api';
import type { PageIntegrityConfig } from '../../../../src/util/page-integrity/types';
import { client } from '../../../mocks/client';

const target = { teamId: 'team_dummy', projectId: 'prj_dummy' };
type Query = Record<string, string>;

let queries: Query[];
let pages: Array<{ items: Array<{ id: string }>; next: string | null }>;

describe('findPageIntegrityResource', () => {
  beforeEach(() => {
    client.reset();
    queries = [];
    pages = [];
    client.scenario.get('/v1/security/page-integrity/resources', (req, res) => {
      queries.push({ ...req.query } as Query);
      const page = pages[queries.length - 1] ?? { items: [], next: null };
      res.json({ items: page.items, pagination: { next: page.next } });
    });
  });

  it('returns the exact match among substring matches', async () => {
    pages = [
      {
        items: [
          { id: 'https://cdn.example.com/a.js?v=2' },
          { id: 'https://cdn.example.com/a.js' },
        ],
        next: null,
      },
    ];
    const found = await findPageIntegrityResource(client, {
      ...target,
      kind: 'script',
      id: 'https://cdn.example.com/a.js',
    });
    expect(found).toEqual({ id: 'https://cdn.example.com/a.js' });
    expect(queries).toEqual([
      {
        ...target,
        kind: 'script',
        limit: '200',
        q: 'https://cdn.example.com/a.js',
      },
    ]);
  });

  it('pages until it finds the match', async () => {
    pages = [
      { items: [{ id: 'https://example.com/api/v2' }], next: 'cursor_2' },
      { items: [{ id: 'https://example.com/api' }], next: 'cursor_3' },
    ];
    const found = await findPageIntegrityResource(client, {
      ...target,
      kind: 'connectSrc',
      id: 'https://example.com/api',
    });
    expect(found).toEqual({ id: 'https://example.com/api' });
    expect(queries.map(query => query.cursor)).toEqual([undefined, 'cursor_2']);
  });

  it('returns null after the last page without a match', async () => {
    pages = [
      { items: [{ id: 'content-security-policy-report-only' }], next: null },
    ];
    const found = await findPageIntegrityResource(client, {
      ...target,
      kind: 'header',
      id: 'content-security-policy',
    });
    expect(found).toBeNull();
    expect(queries).toHaveLength(1);
  });

  it('matches header names case-insensitively', async () => {
    pages = [{ items: [{ id: 'x-frame-options' }], next: null }];
    const found = await findPageIntegrityResource(client, {
      ...target,
      kind: 'header',
      id: 'X-Frame-Options',
    });
    expect(found).toEqual({ id: 'x-frame-options' });
  });

  it('matches script URLs case-sensitively', async () => {
    pages = [{ items: [{ id: 'https://cdn.example.com/App.js' }], next: null }];
    const found = await findPageIntegrityResource(client, {
      ...target,
      kind: 'script',
      id: 'https://cdn.example.com/app.js',
    });
    expect(found).toBeNull();
  });

  it('sends at most 256 characters of a long ID as the query', async () => {
    const id = `https://cdn.example.com/${'a'.repeat(300)}.js`;
    pages = [{ items: [{ id }], next: null }];
    const found = await findPageIntegrityResource(client, {
      ...target,
      kind: 'script',
      id,
    });
    expect(found).toEqual({ id });
    expect(queries[0].q).toBe(id.slice(0, 256));
  });

  it('does not split an emoji at the query limit', async () => {
    const id = `https://cdn.example.com/${'a'.repeat(231)}😀.js`;
    pages = [{ items: [{ id }], next: null }];
    await findPageIntegrityResource(client, { ...target, kind: 'script', id });
    expect(queries[0].q).toBe(id.slice(0, 257));
  });

  it('includes every status', async () => {
    await findPageIntegrityResource(client, {
      ...target,
      kind: 'script',
      id: 'https://cdn.example.com/a.js',
    });
    expect(queries[0]).not.toHaveProperty('status');
  });
});

describe('countPendingPageIntegrityResources', () => {
  it('reads the pending total for each kind', async () => {
    client.reset();
    const countQueries: Record<string, string>[] = [];
    const totals: Record<string, number> = {
      script: 4,
      header: 1,
      connectSrc: 7,
    };
    client.scenario.get('/v1/security/page-integrity/resources', (req, res) => {
      countQueries.push({ ...req.query } as Record<string, string>);
      res.json({
        items: [],
        pagination: { next: null, total: totals[req.query.kind as string] },
      });
    });
    expect(await countPendingPageIntegrityResources(client, target)).toEqual({
      scripts: 4,
      headers: 1,
      connections: 7,
    });
    expect(countQueries.map(query => query.kind).sort()).toEqual([
      'connectSrc',
      'header',
      'script',
    ]);
    for (const query of countQueries) {
      expect(query).toMatchObject({ status: 'pending', limit: '1' });
    }
  });
});

describe('updatePageIntegrityConfig', () => {
  it('PUTs the whole config and returns what the API saved', async () => {
    client.reset();
    let request: { query: unknown; body: unknown } | undefined;
    const saved = { enabled: true, mode: 'report-only', enabledForPaths: [] };
    client.scenario.put('/v1/security/page-integrity/config', (req, res) => {
      request = { query: { ...req.query }, body: req.body };
      res.json(saved);
    });
    const update = {
      enabled: true,
      mode: 'report-only' as const,
      enabledForPaths: [{ match: 'equals', value: '/cart' }],
      enforcementScope: 'all' as const,
      enforcePercentage: 0,
      newResourceBlockingPolicy: 'allow' as const,
      allowUnsafeScriptSrcKeywords: false,
      omitScriptNonce: false,
    };
    expect(await updatePageIntegrityConfig(client, target, update)).toEqual(
      saved
    );
    expect(request).toEqual({ query: target, body: update });
  });

  // The mock client never retries, so this checks the option the real one reads.
  it('turns off automatic retries for the write', async () => {
    client.reset();
    const fetch = vi.spyOn(client, 'fetch').mockResolvedValue({});
    await updatePageIntegrityConfig(client, target, {
      enabled: false,
      mode: 'report-only',
      enabledForPaths: [],
      enforcementScope: 'all',
      enforcePercentage: 0,
      newResourceBlockingPolicy: 'allow',
      allowUnsafeScriptSrcKeywords: false,
      omitScriptNonce: false,
    });
    expect(fetch.mock.calls[0][1]).toMatchObject({ retry: { retries: 0 } });
    fetch.mockRestore();
  });
});

describe('reviewPageIntegrityResource', () => {
  const review = {
    kind: 'header' as const,
    id: 'content-security-policy',
    hash: 'sha256:9c6bbc2e',
    justification: 'Allow Stripe',
  };

  it.each([
    ['approve', 'approved'],
    ['reject', 'rejected'],
  ] as const)('posts to the %s endpoint for the project and returns the result', async (decision, status) => {
    client.reset();
    const result = { ...review, status, modifiedBy: 'user_jane' };
    let request: unknown;
    client.scenario.post(
      `/v1/security/page-integrity/resources/${decision}`,
      (req, res) => {
        request = { query: { ...req.query }, body: req.body };
        res.json(result);
      }
    );
    expect(
      await reviewPageIntegrityResource(client, target, decision, review)
    ).toEqual(result);
    expect(request).toEqual({ query: target, body: review });
  });

  // The mock client never retries, so this checks the option the real one reads.
  it('turns off automatic retries, which would record the decision twice', async () => {
    client.reset();
    const fetch = vi.spyOn(client, 'fetch').mockResolvedValue({});
    await reviewPageIntegrityResource(client, target, 'reject', review);
    expect(fetch.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      retry: { retries: 0 },
    });
    fetch.mockRestore();
  });
});

describe('configUpdateFrom', () => {
  // GET returns more than PUT accepts, and PUT rejects unknown fields.
  const stored = {
    enabled: true,
    mode: 'enforce',
    enforcementScope: 'preview',
    enforcePercentage: 50,
    enabledForPaths: [{ match: 'equals', value: '/cart' }],
    newResourceBlockingPolicy: 'block',
    allowUnsafeScriptSrcKeywords: true,
    omitScriptNonce: true,
    notifications: { enabled: true, autosubscribeOwners: false },
    enforcementWarnings: [],
    computedScriptSrc: "'self'",
    updatedAt: 1,
  } as PageIntegrityConfig;

  it('keeps the stored settings, applies the changes, and drops what PUT rejects', () => {
    expect(
      configUpdateFrom(stored, { enabled: false, enforcePercentage: 0 })
    ).toEqual({
      enabled: false,
      mode: 'enforce',
      enforcementScope: 'preview',
      enforcePercentage: 0,
      enabledForPaths: [{ match: 'equals', value: '/cart' }],
      newResourceBlockingPolicy: 'block',
      allowUnsafeScriptSrcKeywords: true,
      omitScriptNonce: true,
    });
  });
});
