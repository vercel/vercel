import { expect, it, vi } from 'vitest';
import retry from 'async-retry';
import Client from '../../../../src/util/client';
import { client } from '../../../mocks/client';
import { fetchBillingPlans } from '../../../../src/util/integration/fetch-billing-plans';
import type {
  Integration,
  IntegrationProduct,
} from '../../../../src/util/integration/types';

it('retries a transient billing-plan read and returns the available plans', async () => {
  client.config.currentTeam = 'team_templates';
  let requests = 0;
  const plans = [{ id: 'plan_free', name: 'Free' }];
  client.scenario.get(
    '/v1/integrations/integration/integration/products/product/plans',
    (req, res) => {
      requests++;
      expect(req.query.metadata).toBe('{"region":"iad1"}');
      if (requests === 1) {
        res.status(503).json({ error: { code: 'unavailable' } });
        return;
      }
      res.json({ plans });
    }
  );
  // Exercise the production fetch policy; MockClient normally forces zero retries.
  const fetch = vi
    .spyOn(client, 'fetch')
    .mockImplementation(Client.prototype.fetch.bind(client));
  const backoff = vi
    .spyOn(client, 'retry')
    .mockImplementation((fn, options) =>
      retry(fn, { retries: options?.retries ?? 3, minTimeout: 1, factor: 1 })
    );
  try {
    await expect(
      fetchBillingPlans(
        client,
        { id: 'integration' } as Integration,
        { id: 'product' } as IntegrationProduct,
        { region: 'iad1' }
      )
    ).resolves.toEqual({ plans });
    expect(requests).toBe(2);
  } finally {
    fetch.mockRestore();
    backoff.mockRestore();
  }
});
