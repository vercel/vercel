import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import buy from '../../../../src/commands/buy';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import { takeCliError } from '../../../../src/util/telemetry/cli-error';

vi.mock('open', () => ({ default: vi.fn().mockResolvedValue(undefined) }));

function setupTeam() {
  useUser();
  const team = useTeam();
  client.config.currentTeam = team.id;
  return team;
}

function useBuyError(status: number, code: string) {
  client.scenario.post('/v1/billing/buy', (_req, res) => {
    res.status(status).json({ error: { code, message: 'Failed' } });
  });
}

// A failed run whose command records no code is sent as `UNCLASSIFIED_ERROR`.
describe('buy error codes', () => {
  beforeEach(() => {
    takeCliError();
  });

  it('records a 402 from any purchase step as payment_failed', async () => {
    setupTeam();
    useBuyError(402, 'purchase_create_failed');
    client.setArgv('buy', 'pro', '--yes');

    expect(await buy(client)).toBe(1);
    expect(takeCliError()).toMatchObject({
      code: 'payment_failed',
      status: 402,
    });
  });

  it('records the API code of other purchase errors', async () => {
    setupTeam();
    useBuyError(400, 'already_on_plan');
    client.setArgv('buy', 'pro', '--yes');

    expect(await buy(client)).toBe(1);
    expect(takeCliError()).toMatchObject({
      code: 'already_on_plan',
      status: 400,
    });
  });

  it('records the API code for buy credits', async () => {
    setupTeam();
    useBuyError(400, 'missing_stripe_customer');
    client.setArgv('buy', 'credits', 'v0', '10', '--yes');

    expect(await buy(client)).toBe(1);
    expect(takeCliError()).toMatchObject({ code: 'missing_stripe_customer' });
  });

  it('records confirmation_required when buy pro stops without a terminal', async () => {
    setupTeam();
    client.setArgv('buy', 'pro');
    (client.stdin as any).isTTY = false;

    expect(await buy(client)).toBe(1);
    expect(takeCliError()).toMatchObject({ code: 'confirmation_required' });
  });

  it('records the API code of an Observability Plus error', async () => {
    setupTeam();
    client.scenario.get(
      '/v1/observability/manage/configuration',
      (_req, res) => {
        res.json({ observabilityPlus: { enabled: false, subscribed: false } });
      }
    );
    client.scenario.patch(
      '/v1/observability/manage/configuration',
      (_req, res) => {
        res.status(403).json({ error: { code: 'forbidden', message: 'No' } });
      }
    );
    client.setArgv('buy', 'addon', 'observability-plus', '--yes');

    expect(await buy(client)).toBe(1);
    expect(takeCliError()).toMatchObject({ code: 'forbidden', status: 403 });
  });

  it('records plan_upgrade_required for Observability Plus on Hobby', async () => {
    const team = setupTeam();
    (team as any).billing = { plan: 'hobby' };
    client.setArgv('buy', 'addon', 'observability-plus', '--yes');

    expect(await buy(client)).toBe(1);
    expect(takeCliError()).toMatchObject({ code: 'plan_upgrade_required' });
  });

  it('records invalid_arguments for a bad credits amount', async () => {
    setupTeam();
    client.setArgv('buy', 'credits', 'v0', '1.5', '--yes');

    expect(await buy(client)).toBe(2);
    expect(takeCliError()).toMatchObject({ code: 'invalid_arguments' });
  });

  it('records missing_arguments when the add-on name is missing', async () => {
    setupTeam();
    client.setArgv('buy', 'addon');

    expect(await buy(client)).toBe(2);
    expect(takeCliError()).toMatchObject({ code: 'missing_arguments' });
  });

  it('records confirmation_required when buy credits stops without a terminal', async () => {
    setupTeam();
    client.setArgv('buy', 'credits', 'v0', '10');
    (client.stdin as any).isTTY = false;

    expect(await buy(client)).toBe(1);
    expect(takeCliError()).toMatchObject({ code: 'confirmation_required' });
  });
});
