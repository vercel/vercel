import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { getVercelOidcToken } from '@vercel/oidc';
import {
  unstable_getAffinityHeaders,
  unstable_getAffinityId,
} from '../../src/affinity';
import { SYMBOL_FOR_REQ_CONTEXT } from '../../src/get-context';

vi.mock('@vercel/oidc', () => ({ getVercelOidcToken: vi.fn() }));

afterEach(() => {
  delete globalThis[SYMBOL_FOR_REQ_CONTEXT];
  vi.resetAllMocks();
});

describe('unstable_getAffinityId', () => {
  test('reads the current invocation each time', () => {
    let affinityId = 'room:123';
    globalThis[SYMBOL_FOR_REQ_CONTEXT] = {
      get: () => ({ headers: { 'x-vercel-affinity-id': affinityId } }),
    };

    expect(unstable_getAffinityId()).toBe('room:123');
    affinityId = 'room:456';
    expect(unstable_getAffinityId()).toBe('room:456');
  });

  test('returns undefined when the header or request context is unavailable', () => {
    expect(unstable_getAffinityId()).toBeUndefined();
    globalThis[SYMBOL_FOR_REQ_CONTEXT] = { get: () => ({}) };
    expect(unstable_getAffinityId()).toBeUndefined();
    globalThis[SYMBOL_FOR_REQ_CONTEXT] = { get: () => ({ headers: {} }) };
    expect(unstable_getAffinityId()).toBeUndefined();
  });
});

describe('unstable_getAffinityHeaders', () => {
  beforeEach(() => {
    vi.mocked(getVercelOidcToken).mockResolvedValue('project-token');
  });

  test.each([
    undefined,
    false,
  ])('returns only the affinity header when oidc is %s', async oidc => {
    vi.mocked(getVercelOidcToken).mockRejectedValueOnce(
      new Error('OIDC token unavailable')
    );

    await expect(
      unstable_getAffinityHeaders({ affinityId: 'room:123', oidc })
    ).resolves.toEqual({
      'x-vercel-affinity-id': 'room:123',
    });
    expect(getVercelOidcToken).not.toHaveBeenCalled();
  });

  test('includes the current OIDC token on each explicitly enabled call', async () => {
    vi.mocked(getVercelOidcToken)
      .mockResolvedValueOnce('first-token')
      .mockResolvedValueOnce('second-token');

    await expect(
      unstable_getAffinityHeaders({ affinityId: 'room:123', oidc: true })
    ).resolves.toEqual({
      'x-vercel-affinity-id': 'room:123',
      'x-vercel-trusted-oidc-idp-token': 'first-token',
    });
    await expect(
      unstable_getAffinityHeaders({ affinityId: 'room:456', oidc: true })
    ).resolves.toEqual({
      'x-vercel-affinity-id': 'room:456',
      'x-vercel-trusted-oidc-idp-token': 'second-token',
    });
  });

  test('accepts the maximum affinity ID length', async () => {
    const affinityId = 'a'.repeat(256);
    await expect(unstable_getAffinityHeaders({ affinityId })).resolves.toEqual({
      'x-vercel-affinity-id': affinityId,
    });
  });

  test.each([
    '',
    'room 123',
    'room\n123',
    'room:123\n',
    'room:☃',
    'a'.repeat(257),
  ])('rejects invalid affinity ID %j before acquiring a token', async affinityId => {
    await expect(
      unstable_getAffinityHeaders({ affinityId, oidc: true })
    ).rejects.toThrow(TypeError);
    expect(getVercelOidcToken).not.toHaveBeenCalled();
  });

  test('propagates errors when OIDC is explicitly enabled', async () => {
    const error = new Error('OIDC token unavailable');
    vi.mocked(getVercelOidcToken).mockRejectedValueOnce(error);

    await expect(
      unstable_getAffinityHeaders({ affinityId: 'room:123', oidc: true })
    ).rejects.toBe(error);
  });
});
