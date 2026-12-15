import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import billing from '../../../../src/commands/billing';
import type { Invoice } from '../../../../src/commands/billing/invoices-api';
import { client } from '../../../mocks/client';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';

const { link, rm } = vi.hoisted(() => ({ link: vi.fn(), rm: vi.fn() }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  link.mockImplementation(actual.link);
  rm.mockImplementation(actual.rm);
  return { ...actual, link, rm };
});

const invoiceId = 'inv_c3RyaXBlOmluXzFQeTJ4S0dJcGRLRlVtUFk';
const PDF = Buffer.from('%PDF-1.7 invoice');

function invoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: invoiceId,
    invoiceNumber: 'ACME-0001',
    status: 'paid',
    currency: 'usd',
    createdAt: '2026-09-01T00:00:00.000Z',
    issuedAt: '2026-09-01T00:00:00.000Z',
    dueDate: '2026-09-15T00:00:00.000Z',
    statusTransitions: { paidAt: '2026-09-02T00:00:00.000Z' },
    subtotal: '20.00',
    tax: '1.60',
    total: '21.60',
    amountDue: '21.60',
    amountPaid: '21.60',
    amountRemaining: '0.00',
    prePaymentCreditAmount: '0.00',
    postPaymentCreditAmount: '0.00',
    paymentAttempt: null,
    lineItems: [
      {
        title: 'Pro Plan',
        description: 'Pro Plan (Sep 2026)',
        quantity: 1,
        amount: '20.00',
        periodStart: '2026-09-01T00:00:00.000Z',
        periodEnd: '2026-10-01T00:00:00.000Z',
      },
    ],
    pdfDownloadUrl: `${client.apiUrl}/files/invoice.pdf`,
    hostedUrl: null,
    ...overrides,
  };
}

/** Serves `/v1/invoices` and records each request's query. */
function mockInvoices(...pages: Invoice[][]) {
  const queries: Record<string, unknown>[] = [];
  client.scenario.get('/v1/invoices', (req, res) => {
    queries.push(req.query);
    const index = Number(req.query.cursor ?? 0);
    const hasMore = index + 1 < pages.length;
    res.json({
      data: pages[index].slice(0, Number(req.query.limit)),
      hasMore,
      nextCursor: hasMore ? String(index + 1) : null,
    });
  });
  return queries;
}

function mockInvoice(value: Invoice | number = invoice()) {
  client.scenario.get('/v1/invoices/:invoiceId', (_req, res) => {
    if (typeof value === 'number') {
      res.status(value).json({ error: { code: 'not_found' } });
    } else {
      res.json(value);
    }
  });
}

function run(...args: string[]) {
  client.setArgv('billing', 'invoices', ...args);
  return billing(client);
}

const stdout = () => client.stdout.getFullOutput();
const stderr = () => client.stderr.getFullOutput();

function jsonError() {
  expect(stdout()).toBe('');
  expect(stderr().trim().split('\n')).toHaveLength(1);
  return JSON.parse(stderr());
}

describe('billing invoices', () => {
  let teamSlug: string;

  beforeEach(() => {
    client.reset();
    client.cwd = setupTmpDir();
    useUser();
    const [team] = useTeams('team_dummy') as Array<{ slug: string }>;
    teamSlug = team.slug;
    client.config.currentTeam = 'team_dummy';
    client.scenario.get('/files/invoice.pdf', (_req, res) => {
      res.type('application/pdf').send(PDF);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects an unknown subcommand', async () => {
    expect(await run('pay')).toBe(2);
    expect(stderr()).toContain('Unknown command pay');
  });

  describe('list', () => {
    it('lists invoices for the current team, newest first', async () => {
      const queries = mockInvoices([
        invoice(),
        invoice({
          id: 'inv_b3Blbg',
          invoiceNumber: 'ACME-0002',
          status: 'open',
          dueDate: '2000-01-01T00:00:00.000Z',
        }),
      ]);

      expect(await run('list')).toBe(0);

      expect(queries).toEqual([{ teamId: 'team_dummy', limit: '20' }]);
      expect(stderr()).toContain(teamSlug);
      expect(stdout()).toContain('Invoice ID');
      expect(stdout()).toContain('ACME-0001');
      expect(stdout()).toContain('$21.60');
      expect(stdout()).toContain('Paid');
      expect(stdout()).toContain('Overdue');
      expect(stdout()).toContain(invoiceId);
    });

    it('runs list by default', async () => {
      mockInvoices([invoice()]);
      expect(await run()).toBe(0);
      expect(stdout()).toContain(invoiceId);
    });

    it('prints summary JSON without line items or invoice URLs', async () => {
      mockInvoices([
        {
          ...invoice({ hostedUrl: 'https://invoice.stripe.com/i/x' }),
          groups: [{ id: 'g' }],
        } as Invoice,
      ]);

      expect(await run('list', '--json')).toBe(0);

      const result = JSON.parse(stdout());
      expect(result.pagination).toEqual({ next: null });
      expect(result.invoices).toHaveLength(1);
      expect(result.invoices[0]).toMatchObject({
        id: invoiceId,
        total: '21.60',
      });
      expect(result.invoices[0]).not.toHaveProperty('pdfDownloadUrl');
      expect(result.invoices[0]).not.toHaveProperty('hostedUrl');
      expect(result.invoices[0]).not.toHaveProperty('lineItems');
      expect(result.invoices[0]).not.toHaveProperty('groups');
      expect(result.invoices[0]).toHaveProperty('paymentAttempt', null);
      expect(stderr()).toBe('');
    });

    it('adds void to the default statuses with --all', async () => {
      const queries = mockInvoices([invoice({ status: 'void' })]);

      expect(await run('list', '--all', '--json')).toBe(0);

      expect(queries[0].status).toEqual([
        'open',
        'paid',
        'uncollectible',
        'void',
      ]);
      expect(JSON.parse(stdout()).invoices[0].status).toBe('void');
    });

    it('rejects --all with --status', async () => {
      const queries = mockInvoices([invoice()]);

      expect(await run('list', '--all', '--status', 'open', '--json')).toBe(2);

      expect(queries).toEqual([]);
      expect(jsonError().message).toContain("Can't use --status with --all.");
    });

    it('sends each --status to the API', async () => {
      const queries = mockInvoices([invoice({ status: 'open' })]);

      expect(await run('list', '--status', 'open', '--status', 'VOID')).toBe(0);

      expect(queries[0].status).toEqual(['open', 'void']);
    });

    it('rejects an unknown --status before any request', async () => {
      const fetch = vi.spyOn(client, 'fetch');

      expect(await run('list', '--status', 'late', '--json')).toBe(2);

      expect(fetch).not.toHaveBeenCalled();
      expect(jsonError()).toMatchObject({
        reason: 'invalid_arguments',
        message:
          '--status must be one of draft, open, paid, uncollectible, void.',
      });
    });

    it('pages internally to reach --limit without fetching extra', async () => {
      const page = (count: number, prefix: string) =>
        Array.from({ length: count }, (_, i) =>
          invoice({ id: `inv_${prefix}${i}` })
        );
      const queries = mockInvoices(page(50, 'a'), page(50, 'b'), page(50, 'c'));

      expect(await run('list', '--limit', '60', '--json')).toBe(0);

      expect(queries.map(query => query.limit)).toEqual(['50', '10']);
      const result = JSON.parse(stdout());
      expect(result.invoices).toHaveLength(60);
      expect(result.pagination.next).toEqual(expect.any(String));
    });

    it('clamps --limit above 100 with a warning', async () => {
      const queries = mockInvoices([invoice()]);

      expect(await run('list', '--limit', '500', '--json')).toBe(0);

      expect(queries[0].limit).toBe('50');
      expect(JSON.parse(stdout()).warnings).toEqual([
        expect.objectContaining({ reason: 'limit_clamped' }),
      ]);
    });

    it('continues from --next with the first page statuses', async () => {
      const queries = mockInvoices(
        [invoice({ status: 'open' })],
        [invoice({ id: 'inv_c2Vjb25k', status: 'open' })]
      );

      expect(
        await run('list', '--status', 'open', '--limit', '1', '--json')
      ).toBe(0);
      const { pagination } = JSON.parse(stdout());
      client.reset();
      useUser();
      useTeams('team_dummy');
      client.config.currentTeam = 'team_dummy';
      client.scenario.get('/v1/invoices', (req, res) => {
        queries.push(req.query);
        res.json({
          data: [invoice({ id: 'inv_c2Vjb25k', status: 'open' })],
          hasMore: false,
          nextCursor: null,
        });
      });

      expect(await run('list', '--limit', '1', '--next', pagination.next)).toBe(
        0
      );

      expect(queries[1]).toEqual({
        teamId: 'team_dummy',
        status: 'open',
        limit: '1',
        cursor: '1',
      });
      expect(stdout()).toContain('inv_c2Vjb25k');
    });

    it('prints the next page command', async () => {
      mockInvoices([invoice()], [invoice({ id: 'inv_c2Vjb25k' })]);

      expect(await run('list', '--limit', '1')).toBe(0);

      expect(stderr()).toMatch(
        /Next page:\n\s+vercel billing invoices list --limit 1 --next \S+/
      );
    });

    it('rejects --all with --next', async () => {
      const fetch = vi.spyOn(client, 'fetch');
      const next = Buffer.from(
        JSON.stringify({ cursor: '1', statuses: [] })
      ).toString('base64url');

      expect(await run('list', '--next', next, '--all')).toBe(2);

      expect(fetch).not.toHaveBeenCalled();
      expect(stderr()).toContain("Can't use --status or --all with --next.");
    });

    it('rejects --status with --next', async () => {
      const fetch = vi.spyOn(client, 'fetch');
      const next = Buffer.from(
        JSON.stringify({ cursor: '1', statuses: [] })
      ).toString('base64url');

      expect(await run('list', '--next', next, '--status', 'paid')).toBe(2);

      expect(fetch).not.toHaveBeenCalled();
      expect(stderr()).toContain("Can't use --status or --all with --next.");
    });

    it('rejects a --next that is not a list cursor', async () => {
      expect(await run('list', '--next', 'nope')).toBe(2);
      expect(stderr()).toContain('--next must be a cursor');
    });

    it('explains an empty list', async () => {
      mockInvoices([]);
      expect(await run('list')).toBe(0);
      expect(stderr()).toContain(`No invoices for ${teamSlug}.`);
    });

    it('explains an empty filtered list', async () => {
      mockInvoices([]);
      expect(await run('list', '--status', 'void')).toBe(0);
      expect(stderr()).toContain('No invoices match this filter.');
    });

    // The API hides invoices behind a 404 when the user can't read them.
    it.each([403, 404])('reports a %i as missing access', async status => {
      client.scenario.get('/v1/invoices', (_req, res) => {
        res.status(status).json({ error: { code: 'not_found' } });
      });

      expect(await run('list', '--json')).toBe(1);

      expect(jsonError()).toMatchObject({
        status: 'error',
        reason: 'permission_denied',
        message: `Can't list invoices for ${teamSlug}. Your account doesn't have access to them.`,
        next: [{ command: 'vercel billing invoices list --scope <TEAM>' }],
      });
    });

    it('stops paging when the API repeats a cursor', async () => {
      const queries: Record<string, unknown>[] = [];
      client.scenario.get('/v1/invoices', (req, res) => {
        queries.push(req.query);
        res.json({ data: [invoice()], hasMore: true, nextCursor: 'same' });
      });

      expect(await run('list', '--limit', '100', '--json')).toBe(1);

      expect(queries.map(query => query.cursor)).toEqual([undefined, 'same']);
      expect(jsonError()).toMatchObject({
        reason: 'api_error',
        message:
          'Failed to read invoices. The Vercel API returned the same page twice.',
        next: [
          {
            command: 'vercel billing invoices list --limit 100',
            when: 'Run it again',
          },
        ],
        data: { rowsFetched: 2, pagination: { next: null } },
      });
    });

    it('shows a repeated cursor as an error with a rerun command', async () => {
      client.scenario.get('/v1/invoices', (_req, res) => {
        res.json({ data: [invoice()], hasMore: true, nextCursor: 'same' });
      });

      expect(await run('list', '--status', 'open')).toBe(1);

      // The glyph is ✗, or x in plain presentation (Windows CI).
      expect(stderr()).toMatch(
        /[✗x] Failed to read invoices\. The Vercel API returned the same page twice\./
      );
      expect(stderr()).toMatch(
        /Run it again:\n\s+`?vercel billing invoices list --status open`?\n/
      );
      expect(stderr()).not.toContain('Error:');
      expect(stdout()).toBe('');
    });

    it('stops paging when the API returns the --next cursor again', async () => {
      const queries: Record<string, unknown>[] = [];
      client.scenario.get('/v1/invoices', (req, res) => {
        queries.push(req.query);
        res.json({ data: [invoice()], hasMore: true, nextCursor: 'same' });
      });
      const next = Buffer.from(
        JSON.stringify({ cursor: 'same', statuses: [] })
      ).toString('base64url');

      expect(await run('list', '--next', next, '--json')).toBe(1);

      expect(queries).toHaveLength(1);
      expect(jsonError()).toMatchObject({
        reason: 'api_error',
        next: [{ command: `vercel billing invoices list --next ${next}` }],
        data: { rowsFetched: 1, pagination: { next } },
      });
    });

    it("keeps the API's message for an unmapped error in JSON data", async () => {
      client.scenario.get('/v1/invoices', (_req, res) => {
        res.status(500).json({
          error: {
            code: 'internal',
            message: 'Invoices are\u0007 unavailable',
          },
        });
      });

      expect(await run('list', '--json')).toBe(1);

      expect(jsonError()).toMatchObject({
        reason: 'api_error',
        message: "Couldn't complete the invoices command.",
        data: { httpStatus: 500, remoteMessage: 'Invoices are unavailable' },
      });
    });

    it('strips control characters from remote names and invoice numbers', async () => {
      client.reset();
      client.cwd = setupTmpDir();
      useUser({ username: 'ann\u202e\u0007' });
      mockInvoices([invoice({ invoiceNumber: 'ACME-\u202e0001\u0007' })]);

      expect(await run('list')).toBe(0);

      expect(stdout()).toContain('ACME-0001');
      expect(stderr()).toMatch(/User\s+ann\n/);
      expect(`${stdout()}${stderr()}`).not.toMatch(/[\u0007\u202e]/);
    });

    it('strips control characters from the account name in messages', async () => {
      client.reset();
      client.cwd = setupTmpDir();
      useUser({ username: 'ann\u202e\u0007' });
      mockInvoices([]);

      expect(await run('list')).toBe(0);
      expect(stderr()).toContain('No invoices for ann.');

      client.reset();
      useUser({ username: 'ann\u202e\u0007' });
      client.scenario.get('/v1/invoices', (_req, res) => {
        res.status(403).json({ error: { code: 'forbidden' } });
      });

      expect(await run('list', '--json')).toBe(1);
      expect(jsonError().message).toBe(
        "Can't list invoices for ann. Your account doesn't have access to them."
      );
    });
  });

  describe('inspect', () => {
    it('shows the invoice and its line items', async () => {
      mockInvoice();

      expect(await run('inspect', invoiceId)).toBe(0);

      const out = stdout();
      expect(out).toMatch(/Invoice\s+ACME-0001/);
      expect(out).toMatch(/Status\s+Paid/);
      expect(out).toMatch(/Paid\s+2026-09-02/);
      expect(out).toMatch(/Tax\s+\$1\.60/);
      expect(out).toMatch(/Total\s+\$21\.60/);
      expect(out).not.toContain('Amount Due');
      expect(out).toMatch(/Pro Plan\s+2026-09-01 to 2026-10-01\s+1\s+\$20\.00/);
      expect(stderr()).toContain(
        `vercel billing invoices download ${invoiceId}`
      );
    });

    it('shows the amount due on an open invoice', async () => {
      mockInvoice(
        invoice({
          status: 'open',
          amountRemaining: '21.60',
          statusTransitions: { paidAt: null },
        })
      );

      expect(await run('inspect', invoiceId)).toBe(0);

      expect(stdout()).toMatch(/Amount Due\s+\$21\.60/);
    });

    it('prints the invoice as JSON', async () => {
      mockInvoice();

      expect(await run('inspect', invoiceId, '--json')).toBe(0);

      const result = JSON.parse(stdout());
      expect(result.invoice).toMatchObject({ id: invoiceId });
      expect(result.invoice).not.toHaveProperty('pdfDownloadUrl');
    });

    it('rejects a value that is not an invoice ID before any request', async () => {
      const fetch = vi.spyOn(client, 'fetch');

      expect(await run('inspect', 'ACME-0001')).toBe(2);

      expect(fetch).not.toHaveBeenCalled();
      expect(stderr()).toContain('Expected one invoice ID');
    });

    it('asks for a missing invoice ID', async () => {
      expect(await run('inspect', '--json')).toBe(2);
      expect(jsonError()).toMatchObject({
        reason: 'missing_arguments',
        next: [{ command: 'vercel billing invoices list' }],
      });
    });

    it('uses one output mode for success and failure with --json=true', async () => {
      mockInvoice(404);

      expect(await run('inspect', invoiceId, '--json=true')).toBe(1);
      expect(stderr()).toContain(`Couldn't find invoice ${invoiceId}`);
      expect(stderr()).not.toContain('"reason"');

      client.reset();
      useUser();
      useTeams('team_dummy');
      client.config.currentTeam = 'team_dummy';
      mockInvoice();

      expect(await run('inspect', invoiceId, '--json=true')).toBe(0);
      expect(stdout()).toMatch(/Invoice ID\s+inv_/);
    });

    it('reports an invoice that does not exist', async () => {
      mockInvoice(404);

      expect(await run('inspect', invoiceId, '--json')).toBe(1);

      expect(jsonError()).toMatchObject({
        reason: 'not_found',
        message: `Couldn't find invoice ${invoiceId} in ${teamSlug}.`,
      });
    });

    it('strips control characters from the invoice number and line items', async () => {
      mockInvoice(
        invoice({
          invoiceNumber: 'ACME-\u202e0001',
          lineItems: [
            {
              ...invoice().lineItems[0],
              title: '',
              description: 'Pro\u0007 Plan\u001b[2J\nSep',
            },
          ],
        })
      );

      expect(await run('inspect', invoiceId)).toBe(0);

      expect(stdout()).toMatch(/Invoice\s+ACME-0001\n/);
      expect(stdout()).toContain('Pro Plan\\nSep');
      expect(stdout()).not.toMatch(/[\u0007\u001b\u202e]/);
    });
  });

  describe('download', () => {
    it('saves the PDF as <INVOICE_NUMBER>.pdf', async () => {
      mockInvoice();

      expect(await run('download', invoiceId)).toBe(0);

      const path = join(client.cwd, 'ACME-0001.pdf');
      expect(readFileSync(path)).toEqual(PDF);
      expect(stderr()).toMatch(/Downloaded\s+ACME-0001\.pdf/);
    });

    it('names the file after the invoice ID when the number is unsafe', async () => {
      mockInvoice(invoice({ invoiceNumber: '../../etc/passwd' }));

      expect(await run('download', invoiceId)).toBe(0);

      expect(existsSync(join(client.cwd, `${invoiceId}.pdf`))).toBe(true);
    });

    it('writes to --output and reports it as JSON', async () => {
      mockInvoice();

      expect(
        await run('download', invoiceId, '--output', 'sept.pdf', '--json')
      ).toBe(0);

      const path = join(client.cwd, 'sept.pdf');
      expect(readFileSync(path)).toEqual(PDF);
      expect(JSON.parse(stdout())).toEqual({
        invoice: { id: invoiceId, invoiceNumber: 'ACME-0001' },
        file: { path, size: PDF.length },
        outcome: 'downloaded',
      });
    });

    it('writes the PDF bytes to stdout with --output -', async () => {
      mockInvoice();
      const write = vi.spyOn(client.stdout, 'write');

      expect(await run('download', invoiceId, '--output', '-')).toBe(0);

      expect(Buffer.from(write.mock.calls[0][0] as Uint8Array)).toEqual(PDF);
    });

    it('refuses to overwrite an existing file', async () => {
      writeFileSync(join(client.cwd, 'ACME-0001.pdf'), 'keep');
      mockInvoice();

      expect(await run('download', invoiceId, '--json')).toBe(1);

      expect(readFileSync(join(client.cwd, 'ACME-0001.pdf'), 'utf8')).toBe(
        'keep'
      );
      expect(jsonError()).toMatchObject({
        reason: 'conflict',
        message: `Can't download invoice ${invoiceId}. ACME-0001.pdf already exists.`,
      });
    });

    it('keeps a file created while the PDF downloads', async () => {
      const path = join(client.cwd, 'ACME-0001.pdf');
      client.scenario.get('/files/race.pdf', (_req, res) => {
        writeFileSync(path, 'keep');
        res.type('application/pdf').send(PDF);
      });
      mockInvoice(
        invoice({ pdfDownloadUrl: `${client.apiUrl}/files/race.pdf` })
      );

      expect(await run('download', invoiceId, '--json')).toBe(1);

      expect(readFileSync(path, 'utf8')).toBe('keep');
      expect(readdirSync(client.cwd)).toEqual(['ACME-0001.pdf']);
      expect(jsonError()).toMatchObject({ reason: 'conflict' });
    });

    it('checks an explicit --output before any request', async () => {
      writeFileSync(join(client.cwd, 'sept.pdf'), 'keep');
      const fetch = vi.spyOn(client, 'fetch');

      expect(await run('download', invoiceId, '--output', 'sept.pdf')).toBe(1);

      expect(fetch).not.toHaveBeenCalled();
      expect(stderr()).toContain('sept.pdf already exists.');
    });

    it('explains an invoice without a PDF', async () => {
      mockInvoice(invoice({ status: 'draft', pdfDownloadUrl: null }));

      expect(await run('download', invoiceId)).toBe(1);

      expect(stderr()).toContain("It has no PDF until it's finalized.");
    });

    it('copies the PDF when the filesystem has no hard links', async () => {
      link.mockRejectedValueOnce(
        Object.assign(new Error('EISDIR'), { code: 'EISDIR' })
      );
      mockInvoice();

      expect(await run('download', invoiceId)).toBe(0);

      expect(readFileSync(join(client.cwd, 'ACME-0001.pdf'))).toEqual(PDF);
      expect(readdirSync(client.cwd)).toEqual(['ACME-0001.pdf']);
    });

    it('succeeds when the temp file cannot be removed', async () => {
      rm.mockRejectedValueOnce(
        Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
      );
      mockInvoice();

      expect(await run('download', invoiceId)).toBe(0);

      expect(readFileSync(join(client.cwd, 'ACME-0001.pdf'))).toEqual(PDF);
    });

    it('creates the --output directory', async () => {
      mockInvoice();

      expect(
        await run('download', invoiceId, '--output', 'invoices/september.pdf')
      ).toBe(0);

      const directory = join(client.cwd, 'invoices');
      expect(readFileSync(join(directory, 'september.pdf'))).toEqual(PDF);
      expect(readdirSync(directory)).toEqual(['september.pdf']);
      expect(stderr()).toMatch(/Downloaded\s+invoices[\\/]september\.pdf/);
    });

    it('names the --output path, not the temp file, when saving fails', async () => {
      writeFileSync(join(client.cwd, 'invoices'), 'not a directory');
      mockInvoice();

      expect(
        await run(
          'download',
          invoiceId,
          '--output',
          'invoices/september.pdf',
          '--json'
        )
      ).toBe(1);

      expect(jsonError()).toMatchObject({
        reason: 'write_failed',
        message: `Failed to save invoice ${invoiceId} to ${join('invoices', 'september.pdf')}. Part of the path is a file, not a directory.`,
        next: [
          {
            command: `vercel billing invoices download ${invoiceId} --output <PATH>`,
          },
        ],
      });
      expect(stderr()).not.toContain('.tmp');
    });

    describe('when the PDF host answers 403', () => {
      beforeEach(() => {
        client.scenario.get('/files/expired.pdf', (_req, res) => {
          res.status(403).send('Forbidden');
        });
        mockInvoice(
          invoice({ pdfDownloadUrl: `${client.apiUrl}/files/expired.pdf` })
        );
      });

      it('reports the HTTP status as JSON data', async () => {
        expect(await run('download', invoiceId, '--json')).toBe(1);

        expect(jsonError()).toMatchObject({
          reason: 'api_error',
          message: `Failed to download the PDF for invoice ${invoiceId}. The file host returned an error.`,
          data: { httpStatus: 403 },
          next: [{ command: `vercel billing invoices download ${invoiceId}` }],
        });
      });

      it('shows the HTTP status as a detail row', async () => {
        expect(await run('download', invoiceId)).toBe(1);

        expect(stderr()).toMatch(/HTTP Status\s+403\n/);
        expect(readdirSync(client.cwd)).toEqual([]);
      });
    });

    it('reports a PDF host it could not reach', async () => {
      const server = createServer().listen(0, '127.0.0.1');
      await once(server, 'listening');
      const { port } = server.address() as AddressInfo;
      await new Promise(resolve => server.close(resolve));
      mockInvoice(
        invoice({ pdfDownloadUrl: `http://127.0.0.1:${port}/invoice.pdf` })
      );

      expect(
        await run('download', invoiceId, '--output', 'sept.pdf', '--json')
      ).toBe(1);

      expect(jsonError()).toMatchObject({
        reason: 'network_error',
        message: `Couldn't reach 127.0.0.1:${port}. The connection was refused.`,
        next: [
          {
            command: `vercel billing invoices download ${invoiceId} --output=sept.pdf`,
          },
        ],
      });
    });

    it('keeps a dash-leading --output runnable in the retry command', async () => {
      client.scenario.get('/files/expired.pdf', (_req, res) => {
        res.status(403).send('Forbidden');
      });
      mockInvoice(
        invoice({ pdfDownloadUrl: `${client.apiUrl}/files/expired.pdf` })
      );

      expect(
        await run('download', invoiceId, '--output=-sept.pdf', '--json')
      ).toBe(1);

      expect(jsonError().next).toEqual([
        expect.objectContaining({
          command: `vercel billing invoices download ${invoiceId} --output=-sept.pdf`,
        }),
      ]);
    });

    it('stops a stalled PDF download after 60 seconds', async () => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      const timeouts = vi
        .spyOn(AbortSignal, 'timeout')
        .mockImplementation(ms =>
          ms === 60_000
            ? AbortSignal.abort(
                Object.assign(new Error('Timed out'), { name: 'TimeoutError' })
              )
            : timeout(ms)
        );
      mockInvoice();

      expect(await run('download', invoiceId, '--json')).toBe(1);

      expect(timeouts).toHaveBeenCalledWith(60_000);
      expect(jsonError()).toMatchObject({
        reason: 'network_error',
        message: `Couldn't reach ${new URL(client.apiUrl).host}. The download took longer than 60 seconds.`,
      });
    });

    it('reports a PDF body that stalls after the host answered', async () => {
      const controller = new AbortController();
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms =>
        ms === 60_000 ? controller.signal : timeout(ms)
      );
      client.scenario.get('/files/stalled.pdf', (_req, res) => {
        res.type('application/pdf');
        res.write(PDF.subarray(0, 4));
        setTimeout(() => {
          controller.abort(
            Object.assign(new Error('Timed out'), { name: 'TimeoutError' })
          );
          setTimeout(() => res.end(), 10);
        }, 50);
      });
      mockInvoice(
        invoice({ pdfDownloadUrl: `${client.apiUrl}/files/stalled.pdf` })
      );

      expect(await run('download', invoiceId, '--json')).toBe(1);

      expect(jsonError()).toMatchObject({
        reason: 'network_error',
        message: `Failed to download the PDF for invoice ${invoiceId}. The download took longer than 60 seconds.`,
      });
      expect(readdirSync(client.cwd)).toEqual([]);
    });

    it('rejects --json with --output -', async () => {
      expect(await run('download', invoiceId, '--output', '-', '--json')).toBe(
        2
      );
      expect(jsonError()).toMatchObject({ reason: 'invalid_arguments' });
    });
  });
});
