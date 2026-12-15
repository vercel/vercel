import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

// Deploy and alias only buy with a terminal, and the module reads it on load,
// so it's set before anything is imported.
const savedIsTTY = vi.hoisted(() => {
  const saved = process.stdout.isTTY;
  process.stdout.isTTY = true;
  return saved;
});

import purchaseDomainIfAvailable from '../../../../src/util/domains/purchase-domain-if-available';
import purchaseDomain from '../../../../src/util/domains/purchase-domain';
import { DomainOrderPending } from '../../../../src/util/errors-ts';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';

vi.mock(
  '../../../../src/util/domains/purchase-domain',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('../../../../src/util/domains/purchase-domain')
    >()),
    default: vi.fn(),
  })
);

vi.mock('../../../../src/util/domains/collect-contact-information', () => ({
  default: vi.fn(async () => ({
    firstName: 'Jane',
    lastName: 'Doe',
    email: 'jane@example.com',
    phone: '+11122233344',
    address1: '1 Main St',
    city: 'Austin',
    state: 'TX',
    zip: '78701',
    country: 'US',
  })),
}));

describe('purchaseDomainIfAvailable', () => {
  beforeEach(() => {
    useUser();
    client.scenario.get(
      '/v1/registrar/domains/example.com/availability',
      (_req, res) => {
        res.json({ available: true });
      }
    );
    client.scenario.get(
      '/v1/registrar/domains/example.com/price',
      (_req, res) => {
        res.json({ purchasePrice: 20, renewalPrice: 27, years: 1 });
      }
    );
    vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
  });

  afterEach(() => {
    vi.mocked(purchaseDomain).mockReset();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    process.stdout.isTTY = savedIsTTY;
  });

  it("prints the order ID at once, and names the run's team in the check command", async () => {
    vi.mocked(purchaseDomain).mockImplementationOnce(
      async (_c, _n, _p, _y, _a, _ci, opts) => {
        opts?.onOrderAccepted?.('order_9');
        return { status: 'pending', orderId: 'order_9', lastStatus: null };
      }
    );
    client.setArgv('deploy', '--scope', 'acme');

    const result = await purchaseDomainIfAvailable(
      client,
      'example.com',
      'acme'
    );

    expect(client.stderr.getFullOutput()).toContain('Order order_9 accepted.');
    expect(result).toBeInstanceOf(DomainOrderPending);
    // Without --scope, the order would be read from another team and look
    // missing, which reads as "buy again".
    expect((result as DomainOrderPending).message).toContain(
      'api /v1/registrar/orders/order_9 --scope acme'
    );
  });

  it('returns an order that failed because an earlier one bought the domain', async () => {
    vi.mocked(purchaseDomain).mockResolvedValueOnce({
      status: 'already_owned',
      orderId: 'order_2',
      orderOutcome: 'refunded',
    });

    expect(
      await purchaseDomainIfAvailable(client, 'example.com', 'acme')
    ).toEqual({
      status: 'already_owned',
      orderId: 'order_2',
      orderOutcome: 'refunded',
    });
  });
});
