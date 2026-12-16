import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import automations from '../../../../src/commands/automations';
import {
  plansApproveCommand,
  plansRunCommand,
} from '../../../../src/commands/automations/plans';
import { client } from '../../../mocks/client';
import { useTeam } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

function makePlan(overrides: Record<string, unknown> = {}) {
  return {
    id: 'plan_01J9FIX',
    kind: 'proposed',
    title: 'Rollback deployment dpl_broken to dpl_prev',
    automationId: 'auto_platform_anomaly_investigation',
    runId: 'run_01J9ABC',
    approval: 'pending',
    execution: 'not_started',
    requestedPermissions: {
      vercel: { scopes: ['read-write:deployments'] },
    },
    missingPermissions: {
      vercel: { scopes: ['read-write:deployments'] },
    },
    approvers: [],
    steps: [
      {
        id: 'rollback',
        title: 'Roll back production deployment',
        status: 'not_started',
      },
    ],
    links: {
      dashboard: 'https://vercel.com/acme/~/agent/plans/plan_01J9FIX',
    },
    ...overrides,
  };
}

let stdoutOffset = 0;
let stderrOffset = 0;

function resetOffsets() {
  stdoutOffset = client.stdout.getFullOutput().length;
  stderrOffset = client.stderr.getFullOutput().length;
}

function run(...args: string[]) {
  resetOffsets();
  client.setArgv('automations', ...args);
  return automations(client);
}

function stdoutJson() {
  return JSON.parse(client.stdout.getFullOutput().slice(stdoutOffset));
}

function stderrJson() {
  const lines = client.stderr
    .getFullOutput()
    .slice(stderrOffset)
    .trim()
    .split('\n')
    .filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
}

beforeEach(() => {
  useUser();
  const team = useTeam('team_acme');
  client.config.currentTeam = team.id;
  client.ignoresSavedTeam = false;
  client.isAgent = false;
  client.nonInteractive = false;
  client.jsonMode = undefined;
  stdoutOffset = 0;
  stderrOffset = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('vercel automations plans', () => {
  it('prints help with exit 0 when `plans` is invoked without a subcommand', async () => {
    expect(await run('plans')).toBe(0);
    expect(stripAnsi(client.stdout.getFullOutput())).toContain(
      'vercel automations plans'
    );
  });

  it('lists and inspects proposed Plans (also via `plan` alias)', async () => {
    client.scenario.get('/v1/automations/plans', (req, res) => {
      expect(req.query.status).toBe('pending');
      expect(req.query.runId).toBe('run_01J9ABC');
      res.json({
        items: [makePlan()],
        pagination: { next: null },
      });
    });

    expect(
      await run(
        'plan',
        'ls',
        '--status',
        'pending',
        '--run',
        'run_01J9ABC',
        '--json'
      )
    ).toBe(0);
    const listDoc = stdoutJson();
    expect(listDoc.teamId).toBe('team_acme');
    expect(listDoc.plans).toHaveLength(1);
    expect(listDoc.plans[0].id).toBe('plan_01J9FIX');

    client.scenario.get('/v1/automations/plans/plan_01J9FIX', (_req, res) => {
      res.json(makePlan());
    });
    expect(await run('plans', 'inspect', 'plan_01J9FIX', '--json')).toBe(0);
    expect(stdoutJson().plan.title).toContain('Rollback');

    // Human-mode inspect writes details to stdout
    expect(await run('plans', 'inspect', 'plan_01J9FIX')).toBe(0);
    const humanOut = client.stdout.getFullOutput().slice(stdoutOffset);
    expect(humanOut).toContain('Plan ID');
    expect(humanOut).toContain('plan_01J9FIX');
  });

  it('enforces requireApproval on `plans approve`, supports --no-run and partial approval (exit 0)', async () => {
    client.isAgent = true;
    client.nonInteractive = true;
    client.scenario.get('/v1/automations/plans/plan_01J9FIX', (_req, res) => {
      res.json(makePlan());
    });

    // Rejects --follow combined with --no-run
    expect(
      await run(
        'plans',
        'approve',
        'plan_01J9FIX',
        '--no-run',
        '--follow',
        '--json'
      )
    ).toBe(2);
    expect(stderrJson().reason).toBe('invalid_arguments');

    // Agent --yes blocked with confirmation_required
    expect(
      await run(
        'plans',
        'approve',
        'plan_01J9FIX',
        '--no-run',
        '--yes',
        '--json'
      )
    ).toBe(2);
    const stop = stderrJson();
    expect(stop.reason).toBe('confirmation_required');
    expect(stop.data.effectsDigest).toBeTruthy();

    // Partial approval returns exit 0 with outcome: partial
    let sentRunFlag: boolean | undefined;
    client.scenario.post(
      '/v1/automations/plans/plan_01J9FIX/approve',
      (req, res) => {
        sentRunFlag = req.body.run;
        res.json({
          outcome: 'partial',
          plan: makePlan({
            approval: 'pending',
            missingPermissions: {
              github: {
                repositories: ['acme/web'],
                scopes: ['contents:write'],
              },
            },
          }),
        });
      }
    );

    expect(
      await run(
        'plans',
        'approve',
        'plan_01J9FIX',
        '--no-run',
        '--confirm-name',
        'plan_01J9FIX',
        '--effects-digest',
        stop.data.effectsDigest,
        '--json'
      )
    ).toBe(0);
    expect(sentRunFlag).toBe(false);
    const doc = stdoutJson();
    expect(doc.outcome).toBe('partial');
    expect(doc.plan.missingPermissions.github).toBeTruthy();
  });

  it('auto-starts and follows execution on `plans approve --follow --json` when 100% approved', async () => {
    let getCount = 0;
    client.scenario.get('/v1/automations/plans/plan_01J9FIX', (_req, res) => {
      getCount++;
      if (getCount === 1) {
        res.json(makePlan());
        return;
      }
      res.json(
        makePlan({
          approval: 'approved',
          execution: 'completed',
          steps: [
            {
              id: 'rollback',
              title: 'Roll back production deployment',
              status: 'completed',
              logs: ['Rolled back to dpl_prev'],
            },
          ],
        })
      );
    });
    client.scenario.post(
      '/v1/automations/plans/plan_01J9FIX/approve',
      (req, res) => {
        expect(req.body.run).toBe(true);
        res.json({
          outcome: 'started',
          plan: makePlan({
            approval: 'approved',
            execution: 'running',
            missingPermissions: {},
          }),
        });
      }
    );

    client.setArgv(
      'automations',
      'plans',
      'approve',
      'plan_01J9FIX',
      '--confirm-name',
      'plan_01J9FIX',
      '--follow',
      '--json'
    );
    expect(
      await plansApproveCommand(
        client,
        [
          'plan_01J9FIX',
          '--confirm-name',
          'plan_01J9FIX',
          '--follow',
          '--json',
        ],
        { pollIntervalMs: 5 }
      )
    ).toBe(0);
    const events = client.stdout
      .getFullOutput()
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(events[0].type).toBe('started');
    expect(events[events.length - 1].type).toBe('completed');
  });

  it('follows and exits 1 when `plans approve --follow` returns an already-failed plan without outcome', async () => {
    client.scenario.get('/v1/automations/plans/plan_fast_fail', (_req, res) => {
      res.json(makePlan({ id: 'plan_fast_fail' }));
    });
    client.scenario.post(
      '/v1/automations/plans/plan_fast_fail/approve',
      (_req, res) => {
        res.json({
          plan: makePlan({
            id: 'plan_fast_fail',
            approval: 'approved',
            execution: 'failed',
            missingPermissions: {},
          }),
        });
      }
    );

    client.setArgv(
      'automations',
      'plans',
      'approve',
      'plan_fast_fail',
      '--yes',
      '--follow',
      '--json'
    );
    expect(
      await plansApproveCommand(
        client,
        ['plan_fast_fail', '--yes', '--follow', '--json'],
        { pollIntervalMs: 5 }
      )
    ).toBe(1);
    const err = stderrJson();
    expect(err.reason).toBe('run_failed');
  });

  it('rejects and revokes Plans', async () => {
    let rejectMessage: string | undefined;
    client.scenario.post(
      '/v1/automations/plans/plan_01J9FIX/reject',
      (req, res) => {
        rejectMessage = req.body.message;
        res.json({
          outcome: 'rejected',
          plan: makePlan({
            approval: 'rejected',
            rejection: { message: req.body.message },
          }),
        });
      }
    );

    expect(
      await run(
        'plans',
        'reject',
        'plan_01J9FIX',
        '--message',
        'Not needed',
        '--json'
      )
    ).toBe(0);
    expect(rejectMessage).toBe('Not needed');
    expect(stdoutJson().outcome).toBe('rejected');

    client.scenario.get('/v1/automations/plans/plan_01J9REV', (_req, res) => {
      res.json(makePlan({ id: 'plan_01J9REV', approval: 'approved' }));
    });
    client.scenario.post(
      '/v1/automations/plans/plan_01J9REV/revoke',
      (_req, res) => {
        res.json({
          outcome: 'revoked',
          plan: makePlan({ id: 'plan_01J9REV', approval: 'revoked' }),
        });
      }
    );

    expect(
      await run(
        'plans',
        'revoke',
        'plan_01J9REV',
        '--confirm-name',
        'plan_01J9REV',
        '--json'
      )
    ).toBe(0);
    expect(stdoutJson().outcome).toBe('revoked');
  });

  it('runs an approved Plan and maps plan_not_approved and plan_already_started', async () => {
    client.scenario.post(
      '/v1/automations/plans/plan_pending/run',
      (_req, res) => {
        res.status(409).json({
          error: {
            code: 'plan_not_approved',
            message: 'Plan must be fully approved before running.',
          },
        });
      }
    );
    expect(await run('plans', 'run', 'plan_pending', '--json')).toBe(1);
    expect(stderrJson().reason).toBe('plan_not_approved');

    client.scenario.post(
      '/v1/automations/plans/plan_started/run',
      (_req, res) => {
        res.status(409).json({
          error: {
            code: 'plan_already_started',
            message: 'Plan has already started.',
          },
        });
      }
    );
    expect(await run('plans', 'run', 'plan_started', '--json')).toBe(1);
    expect(stderrJson().reason).toBe('plan_already_started');

    client.scenario.post('/v1/automations/plans/plan_ok/run', (_req, res) => {
      res.json({
        outcome: 'started',
        plan: makePlan({
          id: 'plan_ok',
          approval: 'approved',
          execution: 'running',
        }),
      });
    });
    client.scenario.get('/v1/automations/plans/plan_ok', (_req, res) => {
      res.json(
        makePlan({
          id: 'plan_ok',
          approval: 'approved',
          execution: 'completed',
        })
      );
    });

    client.setArgv(
      'automations',
      'plans',
      'run',
      'plan_ok',
      '--follow',
      '--json'
    );
    expect(
      await plansRunCommand(client, ['plan_ok', '--follow', '--json'], {
        pollIntervalMs: 5,
      })
    ).toBe(0);
    const events = client.stdout
      .getFullOutput()
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(events[events.length - 1].type).toBe('completed');
  });

  it('fails closed on partially unrenderable permissions in plans approve', async () => {
    client.scenario.get('/v1/automations/plans/plan_bad_perm', (_req, res) => {
      res.json(
        makePlan({
          id: 'plan_bad_perm',
          requestedPermissions: {
            vercel: { scopes: ['read-write:deployments'] },
            github: { scopes: [], repositories: ['acme/web'] },
          },
        })
      );
    });
    expect(await run('plans', 'approve', 'plan_bad_perm', '--json')).toBe(1);
    expect(stderrJson().reason).toBe('api_error');
  });

  it('omits check gutter on partial human approval in plans approve', async () => {
    client.scenario.get('/v1/automations/plans/plan_partial', (_req, res) => {
      res.json(makePlan({ id: 'plan_partial' }));
    });
    client.scenario.post(
      '/v1/automations/plans/plan_partial/approve',
      (_req, res) => {
        res.json({
          outcome: 'partial',
          plan: makePlan({
            id: 'plan_partial',
            approval: 'pending',
            missingPermissions: {
              github: {
                repositories: ['acme/web'],
                scopes: ['contents:write'],
              },
            },
          }),
        });
      }
    );
    expect(
      await run(
        'plans',
        'approve',
        'plan_partial',
        '--no-run',
        '--confirm-name',
        'plan_partial'
      )
    ).toBe(0);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('Partial approval');
    expect(stderr).not.toContain('✓ Partial approval');
  });
});
