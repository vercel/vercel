import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import purchaseDomain, {
  isPurchasedSince,
  PURCHASE_TIMING,
} from '../../../../src/util/domains/purchase-domain';
import {
  DomainChargeOutcomeUnknown,
  DomainOrderPending,
  DomainPurchaseInProgress,
  DomainPurchaseRefundFailed,
  DomainPurchaseRefunded,
  UnexpectedDomainPurchaseError,
} from '../../../../src/util/errors-ts';
import {
  ORDER_READ_TIMING,
  chargeRequestCause,
  orderOutcomeCause,
  pollForOrder,
} from '../../../../src/util/domains/get-order';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';

const CONTACT = {
  firstName: 'Jane',
  lastName: 'Doe',
  email: 'jane@example.com',
  phone: '+11122233344',
  address1: '1 Main St',
  city: 'Austin',
  state: 'TX',
  zip: '78701',
  country: 'US',
};

const DEFAULT_TIMING = { ...PURCHASE_TIMING };
const DEFAULT_READ_TIMING = { ...ORDER_READ_TIMING };

/** The values recorded for a telemetry key, in order. */
function telemetryValues(key: string) {
  return client.telemetryEventStore.readonlyEvents
    .filter(event => event.key === key)
    .map(event => event.value);
}

/** Buys example.com, waiting at most `waitMs` (short, for tests). */
function buyExample(
  opts: Parameters<typeof purchaseDomain>[6] = {}
): ReturnType<typeof purchaseDomain> {
  return purchaseDomain(client, 'example.com', 20, 1, true, CONTACT, {
    waitMs: 1200,
    ...opts,
  });
}

/** Answers `/v5/domains/example.com` as bought now, or as not on the team. */
function useTeamDomain(bought: boolean) {
  client.scenario.get('/v5/domains/example.com', (_req, res) => {
    if (bought) {
      res.json({
        domain: { id: 'dom_1', name: 'example.com', boughtAt: Date.now() },
      });
    } else {
      res.status(404).json({ error: { code: 'not_found' } });
    }
  });
}

describe('purchaseDomain', () => {
  beforeEach(() => {
    PURCHASE_TIMING.lostOrderReconcileMs = 300;
  });

  afterEach(() => {
    Object.assign(PURCHASE_TIMING, DEFAULT_TIMING);
    Object.assign(ORDER_READ_TIMING, DEFAULT_READ_TIMING);
  });

  it('reports success once the order completes, without looking the domain up', async () => {
    useUser();
    let buys = 0;
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        buys++;
        res.json({ orderId: 'order_1' });
      }
    );
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      res.json({
        orderId: 'order_1',
        domains: [{ domainName: 'example.com', status: 'completed' }],
        status: 'completed',
      });
    });
    // A freshly bought domain may not be found yet; that must not fail the purchase.
    client.scenario.get('/v4/domains/example.com', (_req, res) => {
      res.status(404).json({ error: { code: 'not_found' } });
    });

    const accepted: string[] = [];
    const result = await buyExample({
      onOrderAccepted: id => accepted.push(id),
    });

    expect(result).toEqual({ status: 'completed', orderId: 'order_1' });
    expect(
      client.telemetryEventStore.readonlyEvents
        .filter(event => event.key === 'output:domain-order-id')
        .map(event => event.value)
    ).toEqual(['order_1']);
    expect(buys).toEqual(1);
    // Reported before waiting, so a stopped run still leaves the ID.
    expect(accepted).toEqual(['order_1']);
  });

  it.each([
    {
      name: 'a failed refund',
      item: 'refund-failed',
      status: 'failed',
      expected: DomainPurchaseRefundFailed,
    },
    {
      name: 'a refund',
      item: 'refunded',
      status: 'failed',
      expected: DomainPurchaseRefunded,
    },
    {
      name: 'a failed item as a failure',
      item: 'failed',
      status: 'failed',
      expected: UnexpectedDomainPurchaseError,
    },
  ])('reports $name', async ({ item, status, expected }) => {
    useUser();
    useTeamDomain(false);
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        res.json({ orderId: 'order_1' });
      }
    );
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      res.json({
        orderId: 'order_1',
        domains: [{ domainName: 'example.com', status: item }],
        status,
      });
    });

    const result = await buyExample();

    expect(result).toBeInstanceOf(expected);
  });

  it('keeps waiting while a completed order still has the domain pending', async () => {
    useUser();
    let polls = 0;
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        res.json({ orderId: 'order_1' });
      }
    );
    // The order reads completed before its domain does.
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      polls++;
      res.json({
        orderId: 'order_1',
        domains: [
          {
            domainName: 'example.com',
            status: polls >= 3 ? 'completed' : 'pending',
          },
        ],
        status: 'completed',
      });
    });

    expect(await buyExample({ waitMs: 5000 })).toEqual({
      status: 'completed',
      orderId: 'order_1',
    });
    expect(polls).toEqual(3);
  });

  it('reports a domain still pending at the deadline as pending, not a finished order', async () => {
    useUser();
    useTeamDomain(false);
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        res.json({ orderId: 'order_1' });
      }
    );
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      res.json({
        orderId: 'order_1',
        domains: [{ domainName: 'example.com', status: 'pending' }],
        status: 'completed',
      });
    });

    // A timeout with the order ID; "completed" would read as done.
    expect(await buyExample()).toEqual({
      status: 'pending',
      orderId: 'order_1',
      lastStatus: null,
    });
  });

  it('reports a completed order without the domain as an unknown outcome', async () => {
    useUser();
    useTeamDomain(false);
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        res.json({ orderId: 'order_1' });
      }
    );
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      res.json({ orderId: 'order_1', domains: [], status: 'completed' });
    });

    const result = await buyExample();
    expect(result).toBeInstanceOf(DomainChargeOutcomeUnknown);
    expect((result as DomainChargeOutcomeUnknown).meta.cause).toEqual({
      code: 'order_completed:item_missing',
    });
  });

  it.each([
    'failed',
    'refunded',
  ])('reports a %s duplicate order when an earlier order bought the domain', async item => {
    useUser();
    useTeamDomain(true);
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        res.json({ orderId: 'order_2' });
      }
    );
    client.scenario.get('/v1/registrar/orders/order_2', (_req, res) => {
      res.json({
        orderId: 'order_2',
        domains: [{ domainName: 'example.com', status: item }],
        status: 'failed',
      });
    });

    const result = await buyExample();

    expect(result).toEqual({
      status: 'already_owned',
      orderId: 'order_2',
      orderOutcome: item,
    });
  });

  it.each([
    { name: 'a bought domain', expiresAt: Date.now() + 86400000, owned: true },
    {
      name: 'an expired domain',
      expiresAt: Date.now() - 86400000,
      owned: false,
    },
  ])('counts $name as owned: $owned', async ({ expiresAt, owned }) => {
    useUser();
    client.scenario.get('/v5/domains/example.com', (_req, res) => {
      res.json({
        domain: { name: 'example.com', boughtAt: Date.now() - 1000, expiresAt },
      });
    });

    expect(await isPurchasedSince(client, 'example.com', 0)).toBe(owned);
  });

  it('sends the order once and reports an unknown outcome on a 5xx', async () => {
    useUser();
    useTeamDomain(false);
    let buys = 0;
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        buys++;
        res.status(503).json({ error: { code: 'service_unavailable' } });
      }
    );

    const result = await buyExample();

    expect(result).toBeInstanceOf(DomainChargeOutcomeUnknown);
    expect((result as DomainChargeOutcomeUnknown).meta.cause).toEqual({
      code: 'service_unavailable',
      status: 503,
    });
    expect(buys).toEqual(1);
    expect(telemetryValues('output:domain-id')).toEqual([]);
    expect(telemetryValues('output:domain-order-id')).toEqual([]);
  });

  it('reports success after a 5xx when the domain turns up bought on the team', async () => {
    useUser();
    useTeamDomain(true);
    let buys = 0;
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        buys++;
        res.status(504).json({ error: { code: 'gateway_timeout' } });
      }
    );

    const result = await buyExample();

    expect(result).toEqual({ status: 'completed', orderId: null });
    expect(buys).toEqual(1);
    // The order ID was lost with the response and no API maps the domain
    // back to it, so the bought domain's ID joins the run to the purchase.
    expect(telemetryValues('output:domain-id')).toEqual(['dom_1']);
    expect(telemetryValues('output:domain-order-id')).toEqual([]);
  });

  it('still reports success after a 5xx when the bought domain has no ID', async () => {
    useUser();
    client.scenario.get('/v5/domains/example.com', (_req, res) => {
      res.json({ domain: { name: 'example.com', boughtAt: Date.now() } });
    });
    const accepted: string[] = [];
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        res.status(504).json({ error: { code: 'gateway_timeout' } });
      }
    );

    const result = await buyExample({
      onOrderAccepted: id => accepted.push(id),
    });

    expect(result).toEqual({ status: 'completed', orderId: null });
    expect(accepted).toEqual([]);
    expect(telemetryValues('output:domain-id')).toEqual([]);
    expect(telemetryValues('output:domain-order-id')).toEqual([]);
  });

  it("doesn't count a domain on the team that was never bought", async () => {
    useUser();
    client.scenario.get('/v5/domains/example.com', (_req, res) => {
      res.json({ domain: { name: 'example.com', boughtAt: null } });
    });
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        res.status(503).json({ error: { code: 'service_unavailable' } });
      }
    );

    const result = await buyExample();

    expect(result).toBeInstanceOf(DomainChargeOutcomeUnknown);
  });

  it('waits for a slow order instead of giving up after a few seconds', async () => {
    useUser();
    let polls = 0;
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        res.json({ orderId: 'order_1' });
      }
    );
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      polls++;
      const done = polls >= 3;
      res.json({
        orderId: 'order_1',
        domains: [
          { domainName: 'example.com', status: done ? 'completed' : 'pending' },
        ],
        status: done ? 'completed' : 'purchasing',
      });
    });

    const result = await buyExample({ waitMs: 5000 });

    expect(result).toEqual({ status: 'completed', orderId: 'order_1' });
  });

  it.each([
    { bought: true, expected: { status: 'completed', orderId: 'order_1' } },
    {
      bought: false,
      expected: {
        status: 'pending',
        orderId: 'order_1',
        lastStatus: 'purchasing',
      },
    },
  ])('reconciles an order still purchasing at the deadline (bought: $bought)', async ({
    bought,
    expected,
  }) => {
    useUser();
    useTeamDomain(bought);
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        res.json({ orderId: 'order_1' });
      }
    );
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      res.json({
        orderId: 'order_1',
        domains: [{ domainName: 'example.com', status: 'pending' }],
        status: 'purchasing',
      });
    });

    const result = await buyExample();

    // Still processing: returned with its ID and last status.
    expect(result).toEqual(expected);
  });

  it('returns the accepted order without polling it when waitMs is 0', async () => {
    useUser();
    let polls = 0;
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        res.json({ orderId: 'order_1' });
      }
    );
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      polls++;
      res.json({ orderId: 'order_1', domains: [], status: 'purchasing' });
    });

    const accepted: string[] = [];
    const result = await buyExample({
      waitMs: 0,
      onOrderAccepted: id => accepted.push(id),
    });

    expect(result).toEqual({
      status: 'pending',
      orderId: 'order_1',
      lastStatus: null,
    });
    expect(accepted).toEqual(['order_1']);
    expect(polls).toEqual(0);
  });

  it('counts the buy request toward the wait, and still reads the order once', async () => {
    useUser();
    useTeamDomain(false);
    let polls = 0;
    // The buy request alone takes longer than the whole wait.
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        setTimeout(() => res.json({ orderId: 'order_1' }), 600);
      }
    );
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      polls++;
      res.json({
        orderId: 'order_1',
        domains: [{ domainName: 'example.com', status: 'pending' }],
        status: 'purchasing',
      });
    });

    const started = Date.now();
    const result = await buyExample({ waitMs: 500 });

    expect(result).toEqual({
      status: 'pending',
      orderId: 'order_1',
      lastStatus: 'purchasing',
    });
    expect(polls).toEqual(1);
    // No fresh 500ms wait after the slow request (that would take 1100ms+).
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('keeps waiting through any 404, whatever its code', async () => {
    useUser();
    let polls = 0;
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        res.json({ orderId: 'order_1' });
      }
    );
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      polls++;
      if (polls < 3) {
        res.status(404).json({ error: { code: 'order_not_found' } });
        return;
      }
      res.json({
        orderId: 'order_1',
        domains: [{ domainName: 'example.com', status: 'completed' }],
        status: 'completed',
      });
    });

    expect(await buyExample({ waitMs: 5000 })).toEqual({
      status: 'completed',
      orderId: 'order_1',
    });
    expect(polls).toEqual(3);
  });

  it('reads the order without the client retrying, sleeping out a 429, or outlasting the deadline', async () => {
    // The mock client never retries, so check the options a real one gets.
    useUser();
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      res.json({ orderId: 'order_1', domains: [], status: 'completed' });
    });
    const fetchSpy = vi.spyOn(client, 'fetch');
    try {
      await pollForOrder(client, 'order_1', 1000);
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/v1/registrar/orders/order_1'),
        expect.objectContaining({
          retry: { retries: 0 },
          bailOn429: true,
          signal: expect.any(AbortSignal),
        })
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("doesn't sleep out a long Retry-After past the deadline", async () => {
    useUser();
    let polls = 0;
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      polls++;
      res
        .status(429)
        .set('Retry-After', '60')
        .json({ error: { code: 'rate_limited' } });
    });

    const started = Date.now();
    const poll = await pollForOrder(client, 'order_1', 800);

    // A rate limit is worth waiting out, so it isn't a refused read.
    expect(poll).toEqual({ order: null, lastStatus: null });
    expect(polls).toBeGreaterThanOrEqual(1);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('waits out a short Retry-After before reading again', async () => {
    useUser();
    const readAt: number[] = [];
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      readAt.push(Date.now());
      if (readAt.length === 1) {
        res
          .status(429)
          .set('Retry-After', '1')
          .json({ error: { code: 'rate_limited' } });
        return;
      }
      res.json({
        orderId: 'order_1',
        domains: [{ domainName: 'example.com', status: 'completed' }],
        status: 'completed',
      });
    });

    const poll = await pollForOrder(client, 'order_1', 5000);

    expect(poll.order?.status).toBe('completed');
    // Not the usual 500ms: the Retry-After second.
    expect(readAt[1] - readAt[0]).toBeGreaterThanOrEqual(900);
  });

  it('cuts off a read that hangs at the deadline', async () => {
    ORDER_READ_TIMING.minReadMs = 200;
    useUser();
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      // Answers long after the deadline.
      setTimeout(() => {
        if (!res.headersSent) res.json({ orderId: 'order_1', domains: [] });
      }, 5000);
    });

    const started = Date.now();
    const poll = await pollForOrder(client, 'order_1', 300);

    expect(poll).toEqual({ order: null, lastStatus: null });
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('reads the order once even with no time left', async () => {
    useUser();
    let polls = 0;
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      polls++;
      res.json({ orderId: 'order_1', domains: [], status: 'purchasing' });
    });

    expect(await pollForOrder(client, 'order_1', 0)).toEqual({
      order: null,
      lastStatus: 'purchasing',
    });
    expect(polls).toEqual(1);
  });

  it('stops reading a refused order, and checks the domain for the rest of the wait', async () => {
    useUser();
    let polls = 0;
    let lookups = 0;
    client.scenario.get('/v5/domains/example.com', (_req, res) => {
      lookups++;
      res.status(404).json({ error: { code: 'not_found' } });
    });
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        res.json({ orderId: 'order_1' });
      }
    );
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      polls++;
      res.status(403).json({ error: { code: 'forbidden' } });
    });

    const started = Date.now();
    const result = await buyExample({ waitMs: 1500 });

    expect(result).toEqual({
      status: 'pending',
      orderId: 'order_1',
      lastStatus: null,
      readError: { status: 403, code: 'forbidden' },
    });
    // The same token would be refused again, so the order is read once.
    expect(polls).toEqual(1);
    // The domain is checked more than once, until the wait is used up.
    expect(lookups).toBeGreaterThan(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1400);
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it('reports success when the order read is refused and the domain then turns up bought', async () => {
    useUser();
    let lookups = 0;
    client.scenario.get('/v5/domains/example.com', (_req, res) => {
      lookups++;
      if (lookups < 2) {
        res.status(404).json({ error: { code: 'not_found' } });
        return;
      }
      res.json({
        domain: { id: 'dom_1', name: 'example.com', boughtAt: Date.now() },
      });
    });
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        res.json({ orderId: 'order_1' });
      }
    );
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      res.status(403).json({ error: { code: 'forbidden' } });
    });

    expect(await buyExample({ waitMs: 5000 })).toEqual({
      status: 'completed',
      orderId: 'order_1',
    });
    expect(lookups).toEqual(2);
  });

  it('keeps waiting through order reads it may not see', async () => {
    useUser();
    let polls = 0;
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        res.json({ orderId: 'order_1' });
      }
    );
    // The order isn't readable yet, then it has finished.
    client.scenario.get('/v1/registrar/orders/order_1', (_req, res) => {
      polls++;
      if (polls < 3) {
        res.status(404).json({ error: { code: 'not_found' } });
        return;
      }
      res.json({
        orderId: 'order_1',
        domains: [{ domainName: 'example.com', status: 'completed' }],
        status: 'completed',
      });
    });

    expect(await buyExample({ waitMs: 5000 })).toEqual({
      status: 'completed',
      orderId: 'order_1',
    });
  });

  it('reports a 409 purchase_in_progress as the other order in progress, not as nothing charged', async () => {
    useUser();
    let buys = 0;
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        buys++;
        res.status(409).json({
          error: {
            code: 'purchase_in_progress',
            message: 'A purchase of example.com is already in progress.',
            orderId: 'order_other',
          },
        });
      }
    );
    client.setArgv('domains', 'buy', 'example.com', '--scope', 'acme');

    const result = await buyExample();

    expect(result).toBeInstanceOf(DomainPurchaseInProgress);
    const { meta, message } = result as DomainPurchaseInProgress;
    expect(meta).toEqual({ domain: 'example.com', orderId: 'order_other' });
    expect(message).toContain('This run sent no new order.');
    expect(message).toContain(
      'api /v1/registrar/orders/order_other --scope acme'
    );
    expect(message).not.toContain('Nothing was charged');
    expect(buys).toEqual(1);
  });

  it('fails right away on a rate limit instead of waiting out Retry-After', async () => {
    useUser();
    let buys = 0;
    client.scenario.post(
      '/v1/registrar/domains/example.com/buy',
      (_req, res) => {
        buys++;
        res
          .status(429)
          .set('Retry-After', '60')
          .json({ error: { code: 'rate_limited' } });
      }
    );

    const started = Date.now();
    await expect(buyExample()).rejects.toMatchObject({ status: 429 });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(buys).toEqual(1);
  });

  it('looks the domain up with one bounded request inside a wait', async () => {
    useUser();
    useTeamDomain(true);
    const fetchSpy = vi.spyOn(client, 'fetch');
    try {
      expect(
        await isPurchasedSince(client, 'example.com', 0, { timeoutMs: 1000 })
      ).toBe(true);
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/v5/domains/example.com'),
        expect.objectContaining({
          retry: { retries: 0 },
          signal: expect.any(AbortSignal),
        })
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('names the order and the command to check it when deploy or alias stops waiting', () => {
    const { message } = new DomainOrderPending(
      'example.com',
      'order_9',
      'vercel api /v1/registrar/orders/order_9 --scope acme'
    );

    expect(message).toContain(
      'Order order_9 for example.com is still processing'
    );
    // The check command keeps the run's team.
    expect(message).toContain(
      'vercel api /v1/registrar/orders/order_9 --scope acme'
    );
    expect(message).toContain('charged twice');
  });

  it('names the order in an unknown outcome when there is one', () => {
    expect(
      new DomainChargeOutcomeUnknown(
        'example.com',
        'buy',
        { code: 'order_failed:tld-outage:item_pending' },
        'order_9'
      ).message
    ).toContain('Order order_9 finished without confirming example.com.');
    expect(
      new DomainChargeOutcomeUnknown('example.com', 'buy', {
        code: 'bad_gateway',
        status: 502,
      }).message
    ).not.toContain('Order');
  });
});

describe('chargeRequestCause', () => {
  it.each([
    {
      name: "an API error's code and status",
      err: Object.assign(new Error('Bad gateway'), {
        status: 502,
        code: 'bad_gateway',
        serverMessage: 'Bad gateway',
      }),
      cause: { code: 'bad_gateway', status: 502 },
    },
    {
      name: 'the status of an API error with no code',
      err: Object.assign(new Error('Error'), {
        status: 500,
        serverMessage: '',
      }),
      cause: { code: '500', status: 500 },
    },
    {
      name: "a network error's code",
      err: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
      cause: { code: 'ECONNRESET' },
    },
    {
      name: "a cut-off request's name",
      err: Object.assign(new Error('aborted'), { name: 'AbortError' }),
      cause: { code: 'AbortError' },
    },
    {
      name: 'no_response otherwise',
      err: new Error('?'),
      cause: { code: 'no_response' },
    },
  ])('records $name', ({ err, cause }) => {
    expect(chargeRequestCause(err)).toEqual(cause);
  });
});

describe('orderOutcomeCause', () => {
  it.each([
    {
      order: {
        orderId: 'order_1',
        status: 'failed' as const,
        error: { code: 'tld-outage' as const },
        domains: [{ domainName: 'example.com', status: 'pending' as const }],
      },
      code: 'order_failed:tld-outage:item_pending',
    },
    {
      order: {
        orderId: 'order_1',
        status: 'completed' as const,
        domains: [{ domainName: 'other.com', status: 'completed' as const }],
      },
      code: 'order_completed:item_missing',
    },
  ])('records $code from the order', ({ order, code }) => {
    expect(orderOutcomeCause(order, 'example.com')).toEqual({ code });
  });
});
