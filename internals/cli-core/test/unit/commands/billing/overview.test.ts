import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import billing from '../../../../src/commands/billing';
import {
  billingCommand,
  overviewSubcommand,
} from '../../../../src/commands/billing/command';
import type { Invoice } from '../../../../src/commands/billing/invoices-api';
import { help, resolveHelpTarget } from '../../../../src/commands/help';
import { client } from '../../../mocks/client';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';

const OCT_1 = Date.parse('2026-10-01T00:00:00.000Z');
const NOV_1 = Date.parse('2026-11-01T00:00:00.000Z');

function invoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: 'inv_overdue',
    invoiceNumber: 'ACME-0001',
    status: 'open',
    currency: 'usd',
    createdAt: '2026-09-01T00:00:00.000Z',
    issuedAt: '2026-09-01T00:00:00.000Z',
    dueDate: '2026-09-15T00:00:00.000Z',
    statusTransitions: { paidAt: null },
    subtotal: '20.00',
    tax: null,
    total: '20.00',
    amountDue: '20.00',
    amountPaid: '0.00',
    amountRemaining: '20.00',
    prePaymentCreditAmount: '0.00',
    postPaymentCreditAmount: '0.00',
    paymentAttempt: null,
    lineItems: [],
    pdfDownloadUrl: null,
    hostedUrl: null,
    ...overrides,
  };
}

const INVOICE_DETAILS = {
  email: 'invoices@acme.com',
  name: 'Acme Inc.',
  address: {
    line1: '340 S Lemon Ave',
    line2: '',
    city: 'Walnut',
    state: 'CA',
    postalCode: '91789',
    country: 'US',
  },
  tax: { type: 'us_ein', id: '12-3456789' },
  purchaseOrder: 'PO-1234',
  language: 'en',
};

/** Sets the team's `billing`, which the API sends on every team. */
function useBilling(billing: Record<string, unknown>) {
  const [team] = useTeams('team_dummy') as Array<Record<string, unknown>>;
  team.billing = {
    status: 'active',
    period: { start: Date.parse('2026-10-17T00:00:00.000Z'), end: 0 },
    trial: null,
    ...billing,
  };
}

function mockInvoices(pages: Invoice[][] = [[]]) {
  const queries: Record<string, unknown>[] = [];
  client.scenario.get('/v1/invoices', (req, res) => {
    queries.push(req.query);
    const index = req.query.cursor ? Number(req.query.cursor) : 0;
    const hasMore = index < pages.length - 1;
    res.json({
      data: pages[index],
      hasMore,
      nextCursor: hasMore ? String(index + 1) : null,
    });
  });
  return queries;
}

function mockInvoicesError(status: number) {
  client.scenario.get('/v1/invoices', (_req, res) => {
    res
      .status(status)
      .json({ error: { code: 'forbidden', message: 'Remote error detail' } });
  });
}

function run(...args: string[]) {
  client.setArgv('billing', 'overview', ...args);
  return billing(client);
}

const stdout = () => client.stdout.getFullOutput();
const stderr = () => client.stderr.getFullOutput();

describe('billing overview', () => {
  beforeEach(() => {
    client.reset();
    client.cwd = setupTmpDir();
    useUser();
    client.config.currentTeam = 'team_dummy';
  });

  afterEach(() => vi.restoreAllMocks());

  it('shows the plan, monthly billing cycle, balance due, and overdue invoices', async () => {
    useBilling({
      plan: 'pro',
      subscriptions: [
        {
          period: { start: 0, end: Date.parse('2027-01-01T00:00:00.000Z') },
          frequency: { interval: 'year', intervalCount: 1 },
        },
        {
          period: { start: OCT_1, end: NOV_1 },
          frequency: { interval: 'month', intervalCount: 1 },
        },
      ],
    });
    const queries = mockInvoices([
      [
        invoice({ amountRemaining: '20.10' }),
        invoice({
          id: 'inv_due_later',
          status: 'open',
          dueDate: '2099-01-01T00:00:00.000Z',
          amountRemaining: '15.20',
        }),
      ],
    ]);

    expect(await run()).toBe(0);
    expect(queries).toEqual([
      { teamId: 'team_dummy', status: ['open', 'uncollectible'], limit: '50' },
    ]);
    expect(stdout()).toMatch(/Plan\s+Pro\n/);
    expect(stdout()).toMatch(/Status\s+Active\n/);
    expect(stdout()).toMatch(/Billing Cycle\s+2026-10-01 to 2026-11-01\n/);
    expect(stdout()).toMatch(/Balance Due\s+\$35\.30\n/);
    expect(stdout()).toMatch(/Overdue\s+\$20\.10 \(1 invoice\)\n/);
    expect(stderr()).toContain('See unpaid invoices:');
    expect(stderr()).toContain(
      'vercel billing invoices list --status open --status uncollectible'
    );
  });

  it('returns the plan and balance as JSON', async () => {
    useBilling({
      plan: 'pro',
      period: { start: OCT_1, end: NOV_1 },
    });
    mockInvoices([
      [
        invoice({ amountRemaining: '20.00' }),
        invoice({ id: 'inv_second', amountRemaining: '0.30' }),
      ],
    ]);

    expect(await run('--json')).toBe(0);
    expect(JSON.parse(stdout())).toEqual({
      billing: {
        plan: 'pro',
        status: 'active',
        period: { start: OCT_1, end: NOV_1 },
        trial: null,
        balance: {
          currency: 'usd',
          due: '20.30',
          overdue: '20.30',
          overdueInvoiceCount: 2,
        },
      },
    });
    expect(stderr()).toBe('');
  });

  it('shows the invoice details in their own block', async () => {
    useBilling({ plan: 'pro', ...INVOICE_DETAILS });
    mockInvoices();

    expect(await run()).toBe(0);
    expect(stdout()).toMatch(
      /Overdue\s+None\n\n {2}Invoice Email\s+invoices@acme\.com\n/
    );
    expect(stdout()).toMatch(/Company Name\s+Acme Inc\.\n/);
    expect(stdout()).toMatch(
      /Billing Address\s+340 S Lemon Ave, Walnut, CA 91789, US\n/
    );
    expect(stdout()).toMatch(/Tax ID\s+12-3456789 \(us_ein\)\n/);
    expect(stdout()).toMatch(/Purchase Order\s+PO-1234\n/);
    expect(stdout()).toMatch(/Invoice Language en\n/);
    expect(stdout()).toMatch(/\n {2}Invoice Email {4}invoices@acme\.com\n/);
    expect(stdout()).toMatch(/^ {2}Plan {12}Pro\n/);
    expect(stderr()).toMatch(/^ {2}Team {12}\S/m);
  });

  it('shows only the invoice details that are set', async () => {
    useBilling({ plan: 'pro', email: 'invoices@acme.com', tax: null });
    mockInvoices();

    expect(await run()).toBe(0);
    expect(stdout()).toMatch(/Invoice Email\s+invoices@acme\.com\n$/);
    expect(stdout()).not.toMatch(/Company Name|Billing Address|Tax ID|Not set/);
  });

  it('leaves out the invoice details block when none are set', async () => {
    useBilling({ plan: 'pro' });
    mockInvoices();

    expect(await run()).toBe(0);
    expect(stdout()).toMatch(/Overdue\s+None\n$/);
  });

  it('shows a partial address without empty parts', async () => {
    useBilling({
      plan: 'pro',
      address: { line1: '', city: 'Berlin', state: '', country: 'DE' },
    });
    mockInvoices();

    expect(await run()).toBe(0);
    expect(stdout()).toMatch(/Billing Address\s+Berlin, DE\n$/);
  });

  it('leaves out invoice details that are only whitespace or invisible characters', async () => {
    useBilling({
      plan: 'pro',
      name: '\u200b',
      purchaseOrder: '\n',
      language: 'en\n',
      address: {
        line1: '340 S Lemon Ave',
        line2: '\u200b',
        city: ' ',
        state: 'CA',
        postalCode: '\u0007',
      },
    });
    mockInvoices();

    expect(await run()).toBe(0);
    expect(stdout()).not.toMatch(/Company Name|Purchase Order/);
    expect(stdout()).toMatch(/Billing Address\s+340 S Lemon Ave, CA\n/);
    expect(stdout()).toMatch(/Invoice Language en\n$/);
  });

  it('prints long and Unicode invoice details intact on one line', async () => {
    useBilling({
      plan: 'pro',
      name: 'Société Générale 株式会社',
      address: {
        line1:
          'Rue de la Société Générale 12, Bâtiment B, 3e étage, Bureau 301',
        city: '東京都千代田区',
        postalCode: '100-0001',
        country: 'JP',
      },
    });
    mockInvoices();

    expect(await run()).toBe(0);
    expect(stdout()).toContain(
      '  Company Name     Société Générale 株式会社\n'
    );
    expect(stdout()).toContain(
      '  Billing Address  Rue de la Société Générale 12, Bâtiment B, 3e étage, Bureau 301, 東京都千代田区, 100-0001, JP\n'
    );
  });

  it('leaves out an address with every part empty', async () => {
    useBilling({ plan: 'pro', address: { line1: '', country: '' } });
    mockInvoices();

    expect(await run()).toBe(0);
    expect(stdout()).not.toContain('Billing Address');
    expect(stdout()).toMatch(/Overdue\s+None\n$/);
  });

  it('shows the invoice details with the invoice access warning', async () => {
    useBilling({ plan: 'pro', ...INVOICE_DETAILS });
    mockInvoicesError(404);

    expect(await run()).toBe(0);
    expect(stdout()).toMatch(/Plan\s+Pro\n/);
    expect(stdout()).not.toContain('Balance Due');
    expect(stdout()).toMatch(/\n\n {2}Invoice Email\s+invoices@acme\.com\n/);
    expect(stderr()).toContain('Ask a team owner for access to invoices');
  });

  it('shows the invoice details on a personal account', async () => {
    client.reset();
    client.cwd = setupTmpDir();
    useUser({
      billing: {
        plan: 'pro',
        status: 'active',
        email: 'ann@example.com',
        name: 'Ann Example',
      },
    } as unknown as Parameters<typeof useUser>[0]);
    mockInvoices();

    expect(await run()).toBe(0);
    expect(stderr()).toMatch(/User\s+/);
    expect(stdout()).toMatch(/Invoice Email\s+ann@example\.com\n/);
    expect(stdout()).toMatch(/Company Name\s+Ann Example\n/);
  });

  it('leaves out JSON invoice details the API omits and keeps the ones it reports empty', async () => {
    useBilling({ plan: 'pro', email: null, tax: null });
    mockInvoicesError(404);

    expect(await run('--json')).toBe(0);
    const { billing: result } = JSON.parse(stdout());
    expect(result.email).toBeNull();
    expect(result.tax).toBeNull();
    for (const key of ['name', 'address', 'purchaseOrder', 'language']) {
      expect(result).not.toHaveProperty(key);
    }
    expect(result.balance).toBeNull();
  });

  it('returns the invoice details as JSON', async () => {
    useBilling({ plan: 'pro', ...INVOICE_DETAILS });
    mockInvoices();

    expect(await run('--json')).toBe(0);
    expect(JSON.parse(stdout()).billing).toMatchObject(INVOICE_DETAILS);
  });

  it('sanitizes remote text in the invoice details', async () => {
    useBilling({ plan: 'pro', name: '\u001b[31mAcme\u001b[0m\nInc.' });
    mockInvoices();

    expect(await run()).toBe(0);
    expect(stdout()).toContain('Acme\\nInc.');
    expect(stdout()).not.toContain('\u001b[31m');
  });

  it('sums every page of unpaid invoices', async () => {
    useBilling({ plan: 'pro' });
    const queries = mockInvoices([
      [invoice({ amountRemaining: '1.00' })],
      [invoice({ id: 'inv_next', amountRemaining: '2.00' })],
    ]);

    expect(await run('--json')).toBe(0);
    expect(queries.map(query => query.cursor)).toEqual([undefined, '1']);
    expect(JSON.parse(stdout()).billing.balance).toMatchObject({
      due: '3.00',
      overdueInvoiceCount: 2,
    });
  });

  it('ignores paid and fully paid invoices the API returns to Enterprise teams', async () => {
    useBilling({ plan: 'enterprise' });
    mockInvoices([
      [
        invoice({ id: 'inv_paid', status: 'paid', amountRemaining: '0.00' }),
        invoice({ id: 'inv_settled', amountRemaining: '0.00' }),
        invoice({
          id: 'inv_no_due_date',
          dueDate: null,
          amountRemaining: '5.00',
        }),
        invoice({ amountRemaining: '7.00' }),
      ],
    ]);

    expect(await run('--json')).toBe(0);
    expect(JSON.parse(stdout()).billing.balance).toEqual({
      currency: 'usd',
      due: '12.00',
      overdue: '7.00',
      overdueInvoiceCount: 1,
    });
  });

  it('shows no balance and points at the upcoming invoice when nothing is unpaid', async () => {
    useBilling({ plan: 'enterprise', period: { start: OCT_1, end: NOV_1 } });
    mockInvoices();

    expect(await run()).toBe(0);
    expect(stdout()).toMatch(/Plan\s+Enterprise\n/);
    expect(stdout()).toMatch(/Billing Cycle\s+2026-10-01 to 2026-11-01\n/);
    expect(stdout()).toMatch(/Balance Due\s+\$0\.00\n/);
    expect(stdout()).toMatch(/Overdue\s+None\n/);
    expect(stderr()).toContain('See the upcoming invoice estimate:');
    expect(stderr()).toContain('vercel billing invoices upcoming');
  });

  it.each([
    ['hobby', 'hobby', undefined],
    ['flex Pro', 'pro', 'flex'],
  ])('hides the billing cycle on %s, like the dashboard', async (_name, plan, planIteration) => {
    useBilling({ plan, planIteration, period: { start: OCT_1, end: NOV_1 } });
    mockInvoices();

    expect(await run('--json')).toBe(0);
    expect(JSON.parse(stdout()).billing.period).toBeNull();
  });

  it('omits the status row when the API sends no status', async () => {
    useBilling({ plan: 'pro', status: undefined });
    mockInvoices();

    expect(await run()).toBe(0);
    expect(stdout()).toMatch(/Plan\s+Pro\n/);
    expect(stdout()).not.toContain('Status');
  });

  it('returns a null status as JSON when the API sends none', async () => {
    useBilling({ plan: 'pro', status: undefined });
    mockInvoices();

    expect(await run('--json')).toBe(0);
    expect(JSON.parse(stdout()).billing.status).toBeNull();
  });

  it('reads a personal account without suggesting team-only commands', async () => {
    // `beforeEach` mocks a user without billing, and the first mock wins.
    client.reset();
    client.cwd = setupTmpDir();
    useUser({
      billing: { plan: 'pro', status: 'active' },
    } as unknown as Parameters<typeof useUser>[0]);
    const queries = mockInvoices();

    expect(await run()).toBe(0);
    expect(queries).toEqual([
      { status: ['open', 'uncollectible'], limit: '50' },
    ]);
    expect(stderr()).toMatch(/User\s+/);
    expect(stdout()).toMatch(/Plan\s+Pro\n/);
    expect(stderr()).not.toContain('vercel billing invoices upcoming');
  });

  it('shows the balance without plan rows when the account has no billing', async () => {
    client.reset();
    client.cwd = setupTmpDir();
    useUser({ billing: null } as unknown as Parameters<typeof useUser>[0]);
    mockInvoices([[invoice({ amountRemaining: '4.00' })]]);

    expect(await run()).toBe(0);
    expect(stdout()).not.toMatch(/Plan|Status|Billing Cycle/);
    expect(stdout()).toMatch(/Balance Due\s+\$4\.00\n/);
    expect(stderr()).not.toContain('vercel billing invoices upcoming');
  });

  it('returns null plan fields as JSON when the account has no billing', async () => {
    client.reset();
    client.cwd = setupTmpDir();
    useUser({ billing: null } as unknown as Parameters<typeof useUser>[0]);
    mockInvoices();

    expect(await run('--json')).toBe(0);
    expect(JSON.parse(stdout())).toEqual({
      billing: {
        plan: null,
        status: null,
        period: null,
        trial: null,
        balance: {
          currency: 'usd',
          due: '0.00',
          overdue: '0.00',
          overdueInvoiceCount: 0,
        },
      },
    });
  });

  it.each([
    'expired',
    'canceled',
  ])('does not suggest invoices upcoming for a %s Pro team', async status => {
    useBilling({ plan: 'pro', status });
    mockInvoices();

    expect(await run()).toBe(0);
    expect(stdout()).toMatch(/Balance Due\s+\$0\.00\n/);
    expect(stderr()).not.toContain('vercel billing invoices upcoming');
  });

  it('writes nothing to stdout when no rows apply', async () => {
    client.reset();
    client.cwd = setupTmpDir();
    useUser({ billing: null } as unknown as Parameters<typeof useUser>[0]);
    mockInvoicesError(403);

    expect(await run()).toBe(0);
    expect(stdout()).toBe('');
    expect(stderr()).toContain("Can't show the balance due");
  });

  it('suggests nothing after a Hobby team with no balance', async () => {
    useBilling({ plan: 'hobby' });
    mockInvoices();

    expect(await run()).toBe(0);
    expect(stdout()).not.toContain('Billing Cycle');
    expect(stderr()).not.toContain('vercel billing invoices');
  });

  it('shows when a trial ends', async () => {
    useBilling({
      plan: 'pro',
      status: 'trialing',
      trial: { start: OCT_1, end: Date.parse('2026-11-14T00:00:00.000Z') },
    });
    mockInvoices();

    expect(await run()).toBe(0);
    expect(stdout()).toMatch(/Status\s+Trial, ends 2026-11-14\n/);
  });

  it.each([
    403, 404,
  ])('shows the plan with a warning when invoices answer %s', async status => {
    useBilling({ plan: 'pro', period: { start: OCT_1, end: NOV_1 } });
    mockInvoicesError(status);

    expect(await run()).toBe(0);
    expect(stdout()).toMatch(/Plan\s+Pro\n/);
    expect(stdout()).not.toMatch(/Balance Due|Overdue/);
    expect(stderr()).toContain(
      "Can't show the balance due or overdue invoices for"
    );
    expect(stderr()).toContain('Ask a team owner for access to invoices.');
    expect(stderr()).not.toContain('Remote error detail');
  });

  it('strips control characters from the account name in the warning', async () => {
    client.reset();
    client.cwd = setupTmpDir();
    useUser({ username: 'ann\u202e\u0007' });
    mockInvoicesError(403);

    expect(await run('--json')).toBe(0);

    expect(JSON.parse(stdout()).warnings[0].message).toBe(
      "Can't show the balance due or overdue invoices for ann. Ask a team owner for access to invoices."
    );
  });

  it('stops paging when the API repeats a cursor', async () => {
    useBilling({ plan: 'pro' });
    const queries: Record<string, unknown>[] = [];
    client.scenario.get('/v1/invoices', (req, res) => {
      queries.push(req.query);
      res.json({ data: [invoice()], hasMore: true, nextCursor: 'same' });
    });

    expect(await run('--json')).toBe(1);

    expect(queries).toHaveLength(2);
    expect(stdout()).toBe('');
    expect(JSON.parse(stderr())).toMatchObject({
      reason: 'api_error',
      message:
        'Failed to read invoices. The Vercel API returned the same page twice.',
      next: [{ command: 'vercel billing overview', when: 'Run it again' }],
    });
  });

  it('reports missing invoice access as a JSON warning, not an error', async () => {
    useBilling({ plan: 'pro' });
    mockInvoicesError(404);

    expect(await run('--json')).toBe(0);
    const result = JSON.parse(stdout());
    expect(result.billing.balance).toBeNull();
    expect(result.warnings).toEqual([
      {
        reason: 'permission_denied',
        message: expect.stringContaining('Ask a team owner for access'),
      },
    ]);
    expect(stderr()).toBe('');
  });

  it('fails on other invoice errors', async () => {
    useBilling({ plan: 'pro' });
    mockInvoicesError(500);

    expect(await run('--json')).toBe(1);
    expect(stdout()).toBe('');
    expect(JSON.parse(stderr())).toMatchObject({
      status: 'error',
      reason: 'api_error',
    });
  });

  it.each([
    ['inv_123'],
    ['--status', 'open'],
    ['--limit', '1'],
  ])('rejects unsupported input before requests: %s', async (...args) => {
    const fetch = vi.spyOn(client, 'fetch');
    expect(await run(...args, '--json')).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(stdout()).toBe('');
    expect(JSON.parse(stderr()).reason).toBe('invalid_arguments');
  });

  it('points an unexpected argument at the overview help', async () => {
    expect(await run('inv_123', '--json')).toBe(2);
    expect(JSON.parse(stderr())).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
      message: 'Unexpected argument "inv_123" for vercel billing overview.',
      next: [
        { command: 'vercel billing overview --help', when: 'See the usage' },
      ],
    });
  });

  it('records the overview subcommand with options before it', async () => {
    useBilling({ plan: 'pro' });
    mockInvoices();
    client.setArgv('billing', '--json', 'overview');

    expect(await billing(client)).toBe(0);
    expect(JSON.parse(stdout()).billing.plan).toBe('pro');
    expect(client.telemetryEventStore.readonlyEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'subcommand:overview',
          value: 'overview',
        }),
        expect.objectContaining({ key: 'flag:json', value: 'TRUE' }),
      ])
    );
  });

  it("keeps invoices as the billing router's default", async () => {
    useBilling({ plan: 'pro' });
    mockInvoices();
    client.setArgv('billing', '--json');

    expect(await billing(client)).toBe(0);
    expect(JSON.parse(stdout())).toEqual({
      invoices: [],
      pagination: { next: null },
    });
  });

  it('registers offline help', () => {
    const fetch = vi.spyOn(client, 'fetch');
    expect(
      resolveHelpTarget(billingCommand, ['overview', '--help']).command
    ).toBe(overviewSubcommand);
    const text = help(overviewSubcommand, {
      stream: { isTTY: false },
      columns: 80,
    });
    expect(text).toContain('vercel billing overview');
    expect(
      help(billingCommand, { stream: { isTTY: false }, columns: 80 })
    ).toMatch(/^\s+overview\s/m);
    expect(
      text
        .split('\n')
        .map(line => line.trimEnd())
        .join('\n')
    ).toMatchSnapshot();
    expect(fetch).not.toHaveBeenCalled();
  });
});
