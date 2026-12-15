import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import billing from '../../../../src/commands/billing';
import {
  billingCommand,
  invoicesSubcommand,
  invoicesUpcomingSubcommand,
} from '../../../../src/commands/billing/command';
import type { UpcomingInvoice } from '../../../../src/commands/billing/invoices-api';
import { help, resolveHelpTarget } from '../../../../src/commands/help';
import { client } from '../../../mocks/client';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';

function estimate(overrides: Partial<UpcomingInvoice> = {}): UpcomingInvoice {
  return {
    invoiceNumber: 'draft',
    status: 'draft',
    currency: 'USD',
    createdAt: '2026-10-01T00:00:00.000Z',
    issuedAt: '2026-11-01T00:00:00.000Z',
    dueDate: '2026-11-01T00:00:00.000Z',
    statusTransitions: { paidAt: null },
    subtotal: '20.00',
    tax: '1.60',
    total: '21.60',
    amountDue: '21.60',
    amountPaid: '0.00',
    amountRemaining: '21.60',
    prePaymentCreditAmount: '0.00',
    postPaymentCreditAmount: '0.00',
    paymentAttempt: null,
    lineItems: [
      {
        title: 'Pro Plan',
        description: 'Monthly Pro Plan',
        quantity: 1,
        amount: '20.00',
        periodStart: '2026-10-01T00:00:00.000Z',
        periodEnd: '2026-11-01T00:00:00.000Z',
      },
    ],
    pdfDownloadUrl: null,
    hostedUrl: null,
    ...overrides,
  };
}

function mockUpcoming(data: UpcomingInvoice[] = [estimate()]) {
  const queries: Record<string, unknown>[] = [];
  client.scenario.get('/v1/invoices/upcoming', (req, res) => {
    queries.push(req.query);
    res.json({ data });
  });
  return queries;
}

function mockError(status: number, code: string) {
  client.scenario.get('/v1/invoices/upcoming', (_req, res) => {
    res
      .status(status)
      .json({ error: { code, message: 'Remote error detail' } });
  });
}

function run(...args: string[]) {
  client.setArgv('billing', 'invoices', 'upcoming', ...args);
  return billing(client);
}

const stdout = () => client.stdout.getFullOutput();
const stderr = () => client.stderr.getFullOutput();

describe('billing invoices upcoming', () => {
  beforeEach(() => {
    client.reset();
    client.cwd = setupTmpDir();
    useUser();
    useTeams('team_dummy');
    client.config.currentTeam = 'team_dummy';
  });

  afterEach(() => vi.restoreAllMocks());

  it('fetches team estimates and shows scheduled dates, amounts, and line items', async () => {
    const queries = mockUpcoming();

    expect(await run()).toBe(0);
    expect(queries).toEqual([{ teamId: 'team_dummy' }]);
    expect(stdout()).toMatch(/Invoice\s+Upcoming/);
    expect(stdout()).toMatch(/Scheduled\s+2026-11-01/);
    expect(stdout()).toMatch(/Estimated Total\s+\$21\.60/);
    expect(stdout()).toMatch(/Tax\s+\$1\.60/);
    expect(stdout()).toMatch(
      /Pro Plan\s+2026-10-01 to 2026-11-01\s+1\s+\$20\.00/
    );
    expect(stdout()).not.toMatch(/Invoice ID|Issued|Paid|Amount Due/);
    expect(stderr()).toContain('Amounts are estimates and may change');
    expect(stderr()).not.toContain('download');
  });

  it('handles Stripe estimates without dates, invoice numbers, or tax', async () => {
    mockUpcoming([
      estimate({
        issuedAt: null,
        dueDate: null,
        invoiceNumber: null,
        tax: null,
      }),
    ]);
    expect(await run()).toBe(0);
    expect(stdout()).toContain('Estimated Total');
    expect(stdout()).not.toMatch(
      /Scheduled|2026-10-01\n|Tax|undefined|Invalid Date/
    );
  });

  it('preserves every estimate and API field in JSON but drops bearer URLs', async () => {
    const value = {
      ...estimate({
        pdfDownloadUrl: 'https://example.com/private-pdf',
        hostedUrl: 'https://example.com/private-invoice',
      }),
      discounts: [{ type: 'amount', amountOff: '5.00' }],
      prePaymentCreditAmount: '5.00',
    };
    mockUpcoming([value, estimate({ total: '0.00' })]);
    expect(await run('--json')).toBe(0);
    const result = JSON.parse(stdout());
    expect(result.pagination).toEqual({ next: null });
    expect(result.invoices).toHaveLength(2);
    expect(result.invoices[0]).toMatchObject({
      total: '21.60',
      discounts: value.discounts,
      prePaymentCreditAmount: '5.00',
    });
    expect(result.invoices[0]).not.toHaveProperty('id');
    expect(result.invoices[0]).not.toHaveProperty('pdfDownloadUrl');
    expect(result.invoices[0]).not.toHaveProperty('hostedUrl');
    expect(result.invoices[1].total).toBe('0.00');
    expect(stdout()).not.toContain('\u001b');
    expect(stderr()).toBe('');
  });

  it('shows every estimate in human output', async () => {
    mockUpcoming([estimate(), estimate({ total: '0.00' })]);
    expect(await run()).toBe(0);
    expect(stdout().match(/Invoice\s+Upcoming/g)).toHaveLength(2);
    expect(stdout()).toMatch(/Estimated Total\s+\$0\.00/);
  });

  it.each([
    false,
    true,
  ])('treats an empty successful response as success (json: %s)', async asJson => {
    mockUpcoming([]);
    expect(await run(...(asJson ? ['--json'] : []))).toBe(0);
    if (asJson) {
      expect(JSON.parse(stdout())).toEqual({
        invoices: [],
        pagination: { next: null },
      });
      expect(stderr()).toBe('');
    } else {
      expect(stdout()).toBe('');
      expect(stderr()).toContain('No upcoming invoices for this team.');
    }
  });

  it('limits human line items and gives a command for the complete JSON result', async () => {
    const lineItems = Array.from({ length: 6 }, (_, i) => ({
      ...estimate().lineItems[0],
      title: `Item ${i + 1}`,
    }));
    mockUpcoming([estimate({ lineItems })]);
    expect(await run('--scope', 'acme')).toBe(0);
    expect(stdout()).toContain('Item 5');
    expect(stdout()).not.toContain('Item 6');
    expect(stderr()).toContain('and 1 more line item.');
    expect(stderr()).toContain(
      'vercel billing invoices upcoming --json --scope acme'
    );
  });

  it('keeps all line items in JSON', async () => {
    const lineItems = Array.from({ length: 6 }, () => estimate().lineItems[0]);
    mockUpcoming([estimate({ lineItems })]);
    expect(await run('--json')).toBe(0);
    expect(JSON.parse(stdout()).invoices[0].lineItems).toHaveLength(6);
  });

  it.each([
    'TTY',
    'redirected stdout',
    'piped stdin',
    'non-interactive',
    'CI',
    'agent',
  ])('reads without prompting in %s mode', async mode => {
    client.stdout.isTTY = mode !== 'redirected stdout';
    client.stdin.isTTY = mode !== 'piped stdin';
    client.nonInteractive = ['non-interactive', 'CI', 'agent'].includes(mode);
    client.isAgent = mode === 'agent';
    const prompt = vi.spyOn(client.input, 'select');
    mockUpcoming();
    expect(await run()).toBe(0);
    expect(prompt).not.toHaveBeenCalled();
    expect(stdout()).toContain('Estimated Total');
  });

  it('sanitizes remote text in human line items', async () => {
    mockUpcoming([
      estimate({
        lineItems: [
          {
            ...estimate().lineItems[0],
            title: '\u001b[31mProduct\u001b[0m\nOther\trow',
          },
        ],
      }),
    ]);
    expect(await run()).toBe(0);
    expect(stdout()).toContain('Product\\nOtherrow');
    expect(stdout()).not.toContain('\u001b');
  });

  it.each([
    [401, 'not_authorized', 'login_required', 'missing or expired'],
    [
      404,
      'no_active_subscriptions',
      'not_found',
      'no active paid subscription',
    ],
    [404, 'not_found', 'permission_denied', "doesn't have access"],
    [403, 'forbidden', 'permission_denied', "doesn't have access"],
    [429, 'rate_limited', 'rate_limited', 'Too many requests'],
    [
      500,
      'internal_server_error',
      'api_error',
      "Couldn't complete the invoices command",
    ],
  ] as const)('reports %s/%s as a failure', async (status, code, reason, message) => {
    mockError(status, code);
    expect(await run('--json')).toBe(1);
    expect(stdout()).toBe('');
    expect(stderr().trim().split('\n')).toHaveLength(1);
    const error = JSON.parse(stderr());
    expect(error).toMatchObject({
      status: 'error',
      reason,
      message: expect.stringContaining(message),
    });
    expect(error.message).not.toContain('Remote error detail');
    if (code !== 'no_active_subscriptions')
      expect(stderr()).not.toContain('no active paid subscription');
  });

  it("keeps the API's message for an unmapped error in JSON data", async () => {
    mockError(500, 'internal_server_error');

    expect(await run('--json')).toBe(1);

    expect(JSON.parse(stderr())).toMatchObject({
      reason: 'api_error',
      message: "Couldn't complete the invoices command.",
      data: { httpStatus: 500, remoteMessage: 'Remote error detail' },
    });
  });

  it('explains a missing subscription in human output with a scoped recovery', async () => {
    mockError(404, 'no_active_subscriptions');
    expect(await run('--scope', 'acme')).toBe(1);
    expect(stdout()).toBe('');
    expect(stderr()).toContain('This team has no active paid subscription.');
    expect(stderr()).toContain('vercel billing invoices list --scope acme');
  });

  it.each([
    'TTY',
    'redirected stdout',
    'piped stdin',
    'non-interactive',
    'CI',
    'agent',
  ])('reports access failures without prompting in %s mode', async mode => {
    client.stdout.isTTY = mode !== 'redirected stdout';
    client.stdin.isTTY = mode !== 'piped stdin';
    client.nonInteractive = ['non-interactive', 'CI', 'agent'].includes(mode);
    client.isAgent = mode === 'agent';
    const prompt = vi.spyOn(client.input, 'select');
    mockError(403, 'forbidden');
    expect(await run()).toBe(1);
    expect(prompt).not.toHaveBeenCalled();
    expect(stdout()).toBe('');
    expect(stderr()).toContain("Your account doesn't have access to them.");
    expect(stderr()).not.toContain('No upcoming invoices');
  });

  it('requires a team before fetching upcoming invoices', async () => {
    client.config.currentTeam = undefined;
    const fetch = vi.spyOn(client, 'fetch');
    expect(await run('--json')).toBe(2);
    expect(
      fetch.mock.calls.some(([url]) => url.startsWith('/v1/invoices'))
    ).toBe(false);
    expect(stdout()).toBe('');
    expect(JSON.parse(stderr())).toMatchObject({
      reason: 'missing_scope',
      next: [{ command: 'vercel billing invoices upcoming --scope <TEAM>' }],
    });
  });

  it.each([
    ['inv_123'],
    ['--status', 'draft'],
    ['--limit', '1'],
    ['--next', 'cursor'],
    ['--output', '-'],
  ])('rejects unsupported input before requests: %s', async (...args) => {
    const fetch = vi.spyOn(client, 'fetch');
    expect(await run(...args, '--json')).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(stdout()).toBe('');
    expect(JSON.parse(stderr()).reason).toBe('invalid_arguments');
  });

  it('accepts the singular group alias and records the upcoming subcommand', async () => {
    mockUpcoming();
    client.setArgv('billing', '--json', 'invoice', 'upcoming');
    expect(await billing(client)).toBe(0);
    expect(JSON.parse(stdout()).invoices).toHaveLength(1);
    expect(client.telemetryEventStore.readonlyEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'subcommand:upcoming',
          value: 'upcoming',
        }),
        expect.objectContaining({ key: 'flag:json', value: 'TRUE' }),
      ])
    );
  });

  it('registers offline help under both group spellings', () => {
    const fetch = vi.spyOn(client, 'fetch');
    for (const group of ['invoices', 'invoice']) {
      expect(
        resolveHelpTarget(billingCommand, [group, 'upcoming', '--help']).command
      ).toBe(invoicesUpcomingSubcommand);
    }
    const text = help(invoicesUpcomingSubcommand, {
      stream: { isTTY: false },
      columns: 80,
    });
    expect(text).toContain('vercel billing invoices upcoming');
    expect(text).toContain('--json');
    expect(
      help(invoicesSubcommand, { stream: { isTTY: false }, columns: 80 })
    ).toContain('upcoming');
    expect(
      text
        .split('\n')
        .map(line => line.trimEnd())
        .join('\n')
    ).toMatchSnapshot();
    expect(fetch).not.toHaveBeenCalled();
  });
});
