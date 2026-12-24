import { describe, expect, it, vi } from 'vitest';
import {
  hasEarlierDeployment,
  isNonProductionTarget,
} from '../../../../src/util/deploy/first-deployment-environment';

const org = { id: 'team_123', slug: 'acme', type: 'team' } as any;

function fakeClient(fetch: () => Promise<unknown>): any {
  return { fetch: vi.fn(fetch) };
}

describe('isNonProductionTarget', () => {
  it('is true only for an explicit environment other than Production', () => {
    expect(isNonProductionTarget('preview')).toBe(true);
    expect(isNonProductionTarget('staging')).toBe(true);
    expect(isNonProductionTarget('production')).toBe(false);
    expect(isNonProductionTarget(undefined)).toBe(false);
  });
});

describe('hasEarlierDeployment', () => {
  it('uses listed deployments without a lookup', async () => {
    const client = fakeClient(async () => ({ deployments: [] }));

    await expect(
      hasEarlierDeployment(client, org, 'prj_123', [{ id: 'dpl_1' }])
    ).resolves.toBe(true);
    expect(client.fetch).not.toHaveBeenCalled();
  });

  it('looks up one deployment when the project has none listed', async () => {
    const client = fakeClient(async () => ({ deployments: [] }));

    await expect(hasEarlierDeployment(client, org, 'prj_123')).resolves.toBe(
      false
    );
    expect(client.fetch).toHaveBeenCalledWith(
      '/v6/deployments?projectId=prj_123&limit=1',
      { accountId: 'team_123' }
    );
  });

  it('counts a failed lookup as deployed, so it never blocks', async () => {
    const client = fakeClient(async () => {
      throw new Error('offline');
    });

    await expect(hasEarlierDeployment(client, org, 'prj_123')).resolves.toBe(
      true
    );
  });
});
