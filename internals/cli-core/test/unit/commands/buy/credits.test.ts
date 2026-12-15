import open from 'open';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { client } from '../../../mocks/client';
import buy from '../../../../src/commands/buy';
import { useUser } from '../../../mocks/user';
import { createTeam, useTeam } from '../../../mocks/team';
import { quoteWindowsArg } from '../../../../src/util/flags/quote-arg';
import { quoteShellArg } from '../../../../src/util/pagination';

vi.mock('open', () => {
  return {
    default: vi.fn().mockResolvedValue(undefined),
  };
});

const openMock = vi.mocked(open);

function useBuyEndpoint(handler?: (req: any, res: any) => void) {
  client.scenario.post('/v1/billing/buy', (req, res) => {
    if (handler) {
      handler(req, res);
    } else {
      res.json({
        purchaseIntent: {
          id: 'pi_test_123',
          status: 'succeeded',
        },
      });
    }
  });
}

function setupTeam() {
  useUser();
  const team = useTeam();
  client.config.currentTeam = team.id;
  return team;
}

describe('buy credits', () => {
  beforeEach(() => {
    openMock.mockClear();
  });

  describe('validation', () => {
    it('errors when credit type is missing', async () => {
      client.setArgv('buy', 'credits');
      const exitCode = await buy(client);
      expect(exitCode).toBe(2);
      await expect(client.stderr).toOutput('Missing credit type');
    });

    it('errors when credit type is invalid', async () => {
      client.setArgv('buy', 'credits', 'invalid', '100');
      const exitCode = await buy(client);
      expect(exitCode).toBe(1);
      await expect(client.stderr).toOutput('Invalid credit type "invalid"');
    });

    it('errors when amount is missing', async () => {
      client.setArgv('buy', 'credits', 'v0');
      const exitCode = await buy(client);
      expect(exitCode).toBe(2);
      await expect(client.stderr).toOutput('Missing amount');
    });

    it('errors when amount is not a number', async () => {
      client.setArgv('buy', 'credits', 'v0', 'abc');
      const exitCode = await buy(client);
      expect(exitCode).toBe(2);
      await expect(client.stderr).toOutput('Invalid amount "abc"');
    });

    it('errors when amount has trailing garbage', async () => {
      client.setArgv('buy', 'credits', 'v0', '50abc');
      const exitCode = await buy(client);
      expect(exitCode).toBe(2);
      await expect(client.stderr).toOutput('Invalid amount "50abc"');
    });

    it('errors when amount is zero', async () => {
      client.setArgv('buy', 'credits', 'v0', '0');
      const exitCode = await buy(client);
      expect(exitCode).toBe(2);
      await expect(client.stderr).toOutput('positive amount');
    });

    it('errors when amount is negative', async () => {
      // Negative numbers are parsed as flags by the arg parser,
      // so this results in an "unknown option" error
      client.setArgv('buy', 'credits', 'v0', '-10');
      const exitCode = await buy(client);
      expect(exitCode).toBe(2);
      await expect(client.stderr).toOutput('unknown or unexpected option');
    });

    it('errors when amount exceeds $1,000', async () => {
      setupTeam();
      client.setArgv('buy', 'credits', 'v0', '1001');
      const exitCode = await buy(client);
      expect(exitCode).toBe(1);
      await expect(client.stderr).toOutput('cannot exceed');
    });

    it('errors when amount is a decimal', async () => {
      client.setArgv('buy', 'credits', 'v0', '50.5');
      const exitCode = await buy(client);
      expect(exitCode).toBe(2);
      await expect(client.stderr).toOutput('Invalid amount "50.5"');
    });
  });

  describe('approval', () => {
    it('purchases with --amount matching the price', async () => {
      setupTeam();
      let purchases = 0;
      useBuyEndpoint((_req, res) => {
        purchases++;
        res.json({
          purchaseIntent: { id: 'pi_test_123', status: 'succeeded' },
        });
      });
      client.setArgv('buy', 'credits', 'v0', '100', '--amount', '100.00');
      const exitCode = await buy(client);
      expect(exitCode).toBe(0);
      expect(purchases).toBe(1);
      expect(client.stderr.getFullOutput()).not.toContain('Buy $100');
    });

    it('still purchases with --yes, with a deprecation warning', async () => {
      setupTeam();
      useBuyEndpoint();
      client.setArgv('buy', 'credits', 'v0', '100', '--yes');
      const exitCode = await buy(client);
      expect(exitCode).toBe(0);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --amount 100.00.'
      );
    });

    it('charges nothing when --amount does not match the price', async () => {
      setupTeam();
      let purchases = 0;
      useBuyEndpoint((_req, res) => {
        purchases++;
        res.json({});
      });
      client.setArgv('buy', 'credits', 'v0', '100', '--amount', '90');
      const exitCode = await buy(client);
      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        "Can't buy $100 of v0 credits. It costs $100.00, not $90.00. Nothing was charged."
      );
      expect(purchases).toBe(0);
    });

    it('rejects an --amount that is not a price', async () => {
      setupTeam();
      useBuyEndpoint();
      client.setArgv('buy', 'credits', 'v0', '100', '--amount', 'lots');
      expect(await buy(client)).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        'Invalid --amount "lots"'
      );
    });

    it('stops a script without a terminal and says what it costs', async () => {
      const team = setupTeam();
      let purchases = 0;
      useBuyEndpoint((_req, res) => {
        purchases++;
        res.json({});
      });
      client.setArgv('buy', 'credits', 'v0', '100');
      (client.stdin as any).isTTY = false;

      // Scripts keep the exit code they had before.
      const exitCode = await buy(client);
      expect(exitCode).toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "Can't buy $100 of v0 credits without approval."
      );
      expect(stderr).toContain(
        `Charges $100.00 to ${team.slug} now, one time.`
      );
      expect(stderr).toContain('vercel buy credits v0 100 --amount 100.00');
      expect(purchases).toBe(0);
    });

    it('stops an agent, even with --yes, and charges nothing', async () => {
      const team = setupTeam();
      let purchases = 0;
      useBuyEndpoint((_req, res) => {
        purchases++;
        res.json({});
      });
      client.isAgent = true;
      client.nonInteractive = true;
      (client.stdin as any).isTTY = false;
      client.setArgv('buy', 'credits', 'v0', '100', '--yes');

      expect(await buy(client)).toBe(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        status: 'action_required',
        reason: 'confirmation_required',
        action: 'confirmation_required',
        message: "Can't buy $100 of v0 credits without approval.",
        userActionRequired: true,
        hint: "Show the user what this does (data.effects) and run next[] only after they approve. --yes doesn't approve this command.",
        data: {
          consequence: 'purchase',
          item: '$100 of v0 credits',
          team: team.slug,
          amount: 100,
          currency: 'USD',
          renews: null,
          effects: [`Charges $100.00 to ${team.slug} now, one time.`],
        },
        next: [
          {
            command: 'vercel buy credits v0 100 --amount 100.00',
            when: `Only after a human approves: Charges $100.00 to ${team.slug} now, one time.`,
          },
        ],
      });
      expect(purchases).toBe(0);
    });

    it('stops a script with --non-interactive without writing JSON, as before', async () => {
      setupTeam();
      useBuyEndpoint();
      client.nonInteractive = true;
      client.setArgv('buy', 'credits', 'v0', '100', '--non-interactive');

      expect(await buy(client)).toBe(1);
      expect(client.stdout.getFullOutput()).toBe('');
      expect(client.stderr.getFullOutput()).toContain(
        "Can't buy $100 of v0 credits without approval."
      );
    });

    it('puts the --yes deprecation in the JSON warnings', async () => {
      setupTeam();
      useBuyEndpoint();
      client.setArgv('buy', 'credits', 'v0', '100', '--yes', '--json');

      expect(await buy(client)).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput()).warnings).toEqual([
        {
          reason: 'deprecated',
          message: '--yes is deprecated for this command. Use --amount 100.00.',
        },
      ]);
      expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
    });

    it('names the team in the --yes warning when --amount would need it', async () => {
      useUser();
      const team = useTeam();
      createTeam();
      client.config.currentTeam = team.id;
      useBuyEndpoint();
      client.setArgv('buy', 'credits', 'v0', '100', '--yes');

      expect(await buy(client)).toBe(0);
      // Mock team names are random, so they may need quoting, which Windows may not be able to do.
      const scope =
        process.platform === 'win32'
          ? (quoteWindowsArg(team.slug) ?? '<VALUE>')
          : quoteShellArg(team.slug);
      expect(client.stderr.getFullOutput()).toContain(
        `--yes is deprecated for this command. Use --amount 100.00 --scope ${scope}.`
      );
    });

    it('stops an agent whose team is not named', async () => {
      useUser();
      const team = useTeam();
      createTeam();
      client.config.currentTeam = team.id;
      let purchases = 0;
      useBuyEndpoint((_req, res) => {
        purchases++;
        res.json({});
      });
      client.isAgent = true;
      client.nonInteractive = true;
      (client.stdin as any).isTTY = false;
      client.setArgv('buy', 'credits', 'v0', '100', '--amount', '100');

      expect(await buy(client)).toBe(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.reason).toBe('missing_scope');
      expect(payload.next[0].command).toBe(
        'vercel buy credits v0 100 --amount 100.00 --scope <TEAM>'
      );
      expect(purchases).toBe(0);
    });

    it('purchases for an agent with the approved amount', async () => {
      setupTeam();
      let purchases = 0;
      useBuyEndpoint((_req, res) => {
        purchases++;
        res.json({
          purchaseIntent: { id: 'pi_test_123', status: 'succeeded' },
        });
      });
      client.isAgent = true;
      client.nonInteractive = true;
      (client.stdin as any).isTTY = false;
      client.setArgv('buy', 'credits', 'v0', '100', '--amount', '100');

      expect(await buy(client)).toBe(0);
      expect(purchases).toBe(1);
    });
  });

  describe('confirmation prompt', () => {
    it('aborts when user declines', async () => {
      const team = setupTeam();
      useBuyEndpoint();
      client.setArgv('buy', 'credits', 'v0', '100');

      const exitCodePromise = buy(client);
      await expect(client.stderr).toOutput(
        `Buy $100 of v0 credits for ${team.slug}?`
      );
      client.stdin.write('n\n');

      expect(await exitCodePromise).toBe(0);
      await expect(client.stderr).toOutput('Canceled. Nothing was changed.');
    });

    it('proceeds when user confirms', async () => {
      const team = setupTeam();
      useBuyEndpoint();
      client.setArgv('buy', 'credits', 'v0', '100');

      const exitCodePromise = buy(client);
      await expect(client.stderr).toOutput(
        `Buy $100 of v0 credits for ${team.slug}?`
      );
      expect(client.stderr.getFullOutput()).toContain(
        `Charges $100.00 to ${team.slug} now, one time.`
      );
      client.stdin.write('y\n');

      expect(await exitCodePromise).toBe(0);
    });
  });

  describe('other terminal modes', () => {
    it('still asks with --json on a terminal', async () => {
      const team = setupTeam();
      useBuyEndpoint();
      client.setArgv('buy', 'credits', 'v0', '100', '--json');

      const exitCodePromise = buy(client);
      await expect(client.stderr).toOutput(
        `Buy $100 of v0 credits for ${team.slug}?`
      );
      client.stdin.write('y\n');

      expect(await exitCodePromise).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        amount: 100,
      });
    });

    it('still asks in CI on a terminal', async () => {
      const team = setupTeam();
      useBuyEndpoint();
      process.env.CI = '1';
      try {
        client.setArgv('buy', 'credits', 'v0', '100');
        const exitCodePromise = buy(client);
        await expect(client.stderr).toOutput(
          `Buy $100 of v0 credits for ${team.slug}?`
        );
        client.stdin.write('n\n');
        expect(await exitCodePromise).toBe(0);
      } finally {
        delete process.env.CI;
      }
    });

    it("doesn't take an agent's --yes when it asks for prompts on a terminal", async () => {
      const team = setupTeam();
      let purchases = 0;
      useBuyEndpoint((_req, res) => {
        purchases++;
        res.json({
          purchaseIntent: { id: 'pi_test_123', status: 'succeeded' },
        });
      });
      client.isAgent = true;
      client.setArgv(
        'buy',
        'credits',
        'v0',
        '100',
        '--yes',
        '--non-interactive=false'
      );

      const exitCodePromise = buy(client);
      await expect(client.stderr).toOutput(
        `Buy $100 of v0 credits for ${team.slug}?`
      );
      client.stdin.write('n\n');
      expect(await exitCodePromise).toBe(130);
      expect(purchases).toBe(0);
    });
  });

  describe('API errors', () => {
    it('handles missing_stripe_customer error', async () => {
      const team = setupTeam();
      client.scenario.post('/v1/billing/buy', (_req, res) => {
        res.status(400).json({
          error: {
            code: 'missing_stripe_customer',
            message: 'No payment method',
          },
        });
      });
      client.setArgv('buy', 'credits', 'v0', '100', '--yes');
      const exitCode = await buy(client);
      expect(exitCode).toBe(1);
      await expect(client.stderr).toOutput('payment method');
      expect(openMock).toHaveBeenCalledWith(
        `https://vercel.com/${team.slug}/~/settings/billing`
      );
    });

    it('handles invalid_v0_subscription error', async () => {
      setupTeam();
      client.scenario.post('/v1/billing/buy', (_req, res) => {
        res.status(400).json({
          error: {
            code: 'invalid_v0_subscription',
            message: 'Team must have a paid v0 plan to purchase v0 credits',
          },
        });
      });
      client.setArgv('buy', 'credits', 'v0', '100', '--yes');
      const exitCode = await buy(client);
      expect(exitCode).toBe(1);
      await expect(client.stderr).toOutput(
        'Your team must have a paid v0 plan to purchase v0 credits. Upgrade at https://v0.app/pricing'
      );
      const stderrOutput = client.stderr.getFullOutput();
      expect(stderrOutput).not.toContain('An unexpected error occurred');
    });

    it('handles payment_failed error', async () => {
      const team = setupTeam();
      client.scenario.post('/v1/billing/buy', (_req, res) => {
        res.status(402).json({
          error: {
            code: 'payment_failed',
            message: 'Payment failed',
          },
        });
      });
      client.setArgv('buy', 'credits', 'v0', '100', '--yes');
      const exitCode = await buy(client);
      expect(exitCode).toBe(1);
      await expect(client.stderr).toOutput('Payment failed');
      expect(openMock).toHaveBeenCalledWith(
        `https://vercel.com/${team.slug}/~/settings/billing`
      );
    });
  });

  describe('--format=json', () => {
    it('outputs JSON on success', async () => {
      setupTeam();
      useBuyEndpoint();
      client.setArgv('buy', 'credits', 'v0', '100', '--yes', '--format=json');
      const exitCode = await buy(client);
      expect(exitCode).toBe(0);

      const stdoutOutput = client.stdout.getFullOutput();
      const parsed = JSON.parse(stdoutOutput);
      expect(parsed.creditType).toBe('v0');
      expect(parsed.amount).toBe(100);
      expect(parsed.purchaseIntent.id).toBe('pi_test_123');
    });
  });

  describe('--help', () => {
    it('shows help and returns 2', async () => {
      client.setArgv('buy', 'credits', '--help');
      const exitCode = await buy(client);
      expect(exitCode).toBe(0);
    });

    it('tracks telemetry', async () => {
      client.setArgv('buy', 'credits', '--help');
      await buy(client);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: 'buy:credits',
        },
      ]);
    });
  });

  describe('telemetry', () => {
    it('tracks credits subcommand', async () => {
      setupTeam();
      useBuyEndpoint();
      client.setArgv('buy', 'credits', 'v0', '100', '--yes');
      await buy(client);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:credits',
          value: 'credits',
        },
        {
          key: 'approval',
          value: 'purchase:yes',
        },
        { key: 'output:purchase-intent-id', value: 'pi_test_123' },
      ]);
    });
  });
});
