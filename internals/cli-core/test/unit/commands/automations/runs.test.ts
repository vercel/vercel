import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import automations from '../../../../src/commands/automations';
import { runsInspectCommand } from '../../../../src/commands/automations/runs';
import { client } from '../../../mocks/client';
import { useTeam } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

function makeRun(overrides: Record<string, unknown> = {}) {
  return {
    id: 'run_01J9ABC',
    automation: { id: 'auto_01J9STALE', name: 'stale-previews' },
    planTemplateId: 'plan_template_01J9',
    scriptDigest: 'sha256:abc123',
    status: 'completed',
    trigger: { type: 'cron', schedule: '0 3 * * *' },
    subjects: [{ type: 'project', id: 'prj_web', name: 'web' }],
    startedAt: '2026-10-01T03:00:00Z',
    completedAt: '2026-10-01T03:00:12Z',
    plan: {
      id: 'plan_exec_01',
      kind: 'execution',
      title: 'stale-previews',
      automationId: 'auto_01J9STALE',
      runId: 'run_01J9ABC',
      approval: 'approved',
      execution: 'completed',
      requestedPermissions: { vercel: { scopes: ['read:deployments'] } },
      missingPermissions: {},
      approvers: [],
      steps: [
        {
          id: 'list-previews',
          title: 'List preview deployments',
          status: 'completed',
          logs: ['Checked 12 previews'],
          toolCalls: [{ id: 'tc_1', name: 'vercelAgent', status: 'completed' }],
        },
        {
          id: 'summarize',
          title: 'Summarize stale deployments',
          status: 'completed',
          logs: ['2 stale previews found'],
        },
      ],
      links: {},
    },
    proposedPlans: [
      {
        id: 'plan_01J9FIX',
        title: 'Delete 2 stale preview deployments',
        approval: 'pending',
        execution: 'not_started',
      },
    ],
    links: {
      dashboard:
        'https://vercel.com/acme/~/agent/automations/auto_01J9STALE/runs/run_01J9ABC',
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

describe('vercel automations runs', () => {
  it('routes bare `automations runs` to team-wide runs list without requiring --automation', async () => {
    let hitTeamWide = false;
    client.scenario.get('/v1/automations/runs', (_req, res) => {
      hitTeamWide = true;
      res.json({
        items: [makeRun()],
        pagination: { next: null },
      });
    });

    expect(await run('runs', '--json')).toBe(0);
    expect(hitTeamWide).toBe(true);
    const doc = stdoutJson();
    expect(doc.teamId).toBe('team_acme');
    expect(doc.runs).toHaveLength(1);
    expect(doc.runs[0].id).toBe('run_01J9ABC');
  });

  it('filters runs by --automation, --status, --trigger, --since, --until, -n/--limit, and --next', async () => {
    client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
      res.json({
        id: 'auto_01J9STALE',
        name: 'stale-previews',
        source: 'api',
        status: 'enabled',
        triggers: [],
        config: { schema: {}, values: {} },
        planTemplate: {
          id: 'pt_1',
          automationId: 'auto_01J9STALE',
          scriptDigest: 'sha256:x',
          approval: 'approved',
          requestedPermissions: {},
          missingPermissions: {},
          approvers: [],
          steps: [],
        },
        capabilities: {
          replaceScript: { allowed: true },
          delete: { allowed: true },
          setConfig: { allowed: true },
          setStatus: { allowed: true },
          runManually: { allowed: true },
        },
        links: {},
      });
    });

    let capturedQuery: Record<string, unknown> | undefined;
    client.scenario.get('/v1/automations/auto_01J9STALE/runs', (req, res) => {
      capturedQuery = req.query;
      res.json({
        items: [
          makeRun({
            status: 'failed',
            trigger: { type: 'event', event: 'deployment.ready' },
            startedAt: '2026-10-01T12:00:00Z',
          }),
        ],
        pagination: { next: 'run_cur_2' },
      });
    });

    expect(
      await run(
        'runs',
        'list',
        '--automation',
        'auto_01J9STALE',
        '--status',
        'failed',
        '--trigger',
        'event',
        '-s',
        '2026-10-01T00:00:00Z',
        '-u',
        '2026-10-02T00:00:00Z',
        '-n',
        '1',
        '--json'
      )
    ).toBe(0);
    expect(capturedQuery).toMatchObject({
      teamId: 'team_acme',
      status: 'failed',
      trigger: 'event',
      limit: '1',
    });
    const doc = stdoutJson();
    expect(doc.runs).toHaveLength(1);
    expect(doc.pagination.next).toBe('run_cur_2');
  });

  it('inspects a bare failed run ID and exits 0 (and supports --step drilldown)', async () => {
    client.scenario.get('/v1/automations/runs/run_01J9FAIL', (_req, res) => {
      res.json(
        makeRun({
          id: 'run_01J9FAIL',
          status: 'failed',
          error: { message: 'Action limit exceeded.', stepId: 'summarize' },
        })
      );
    });

    // Inspecting a failed run MUST exit 0 per RFC
    expect(await run('runs', 'inspect', 'run_01J9FAIL', '--json')).toBe(0);
    const doc = stdoutJson();
    expect(doc.run.status).toBe('failed');
    expect(doc.run.proposedPlans).toHaveLength(1);

    // Drill into a single step
    expect(
      await run(
        'runs',
        'inspect',
        'run_01J9FAIL',
        '--step',
        'list-previews',
        '--json'
      )
    ).toBe(0);
    const stepDoc = stdoutJson();
    expect(stepDoc.step.id).toBe('list-previews');
    expect(stepDoc.step.logs).toEqual(['Checked 12 previews']);
    expect(stepDoc.step.toolCalls[0].name).toBe('vercelAgent');

    // Unknown step ID fails with exit 1
    expect(
      await run('runs', 'inspect', 'run_01J9FAIL', '--step', 'nope', '--json')
    ).toBe(1);
    expect(stderrJson().reason).toBe('not_found');

    // Human-mode inspect writes details to stdout
    expect(await run('runs', 'inspect', 'run_01J9FAIL')).toBe(0);
    const humanOut = client.stdout.getFullOutput().slice(stdoutOffset);
    expect(humanOut).toContain('Automation Run ID');
    expect(humanOut).toContain('run_01J9FAIL');
  });

  it('exits 1 and emits run_failed stderr error document when following a run that finishes failed via `runs inspect --follow`', async () => {
    let calls = 0;
    client.scenario.get('/v1/automations/runs/run_01J9WATCH', (_req, res) => {
      calls++;
      res.json(
        makeRun({
          id: 'run_01J9WATCH',
          status: calls === 1 ? 'running' : 'failed',
          error: calls === 1 ? undefined : { message: 'Step crashed' },
        })
      );
    });

    client.setArgv(
      'automations',
      'runs',
      'inspect',
      'run_01J9WATCH',
      '--follow',
      '--json'
    );
    expect(
      await runsInspectCommand(
        client,
        ['run_01J9WATCH', '--follow', '--json'],
        { pollIntervalMs: 5 }
      )
    ).toBe(1);
    const lines = client.stdout
      .getFullOutput()
      .trim()
      .split('\n')
      .map(l => JSON.parse(l));
    expect(lines[lines.length - 1].type).toBe('failed');
    const err = stderrJson();
    expect(err.reason).toBe('run_failed');
    expect(err.message).toBe('Run run_01J9WATCH failed.');
    expect(err.message).not.toContain('Step crashed');
    expect(err.data.remoteMessage).toBe('Step crashed');
  });

  it('keeps remote run error out of human headline and renders it in a Detail row on `runs inspect --follow`', async () => {
    let calls = 0;
    client.scenario.get('/v1/automations/runs/run_01J9WATCH', (_req, res) => {
      calls++;
      res.json(
        makeRun({
          id: 'run_01J9WATCH',
          status: calls === 1 ? 'running' : 'failed',
          error: calls === 1 ? undefined : { message: 'Step crashed' },
        })
      );
    });

    client.setArgv(
      'automations',
      'runs',
      'inspect',
      'run_01J9WATCH',
      '--follow'
    );
    expect(
      await runsInspectCommand(client, ['run_01J9WATCH', '--follow'], {
        pollIntervalMs: 5,
      })
    ).toBe(1);
    const humanErr = client.stderr.getFullOutput();
    expect(humanErr).toContain('Run run_01J9WATCH failed.');
    expect(humanErr).not.toContain('Run run_01J9WATCH failed. Step crashed');
    expect(humanErr).toMatch(/Detail\s+Step crashed/);
  });

  it('sanitizes terminal control sequences in step IDs, tool statuses, and run IDs during human `runs inspect --follow`', async () => {
    const evilRunId = 'run_\x1b[31mevil\x1b[0m';
    const evilStepId = 'step_\x1b[31minject\x1b[0m';
    const evilToolStatus = 'ok\x1b]0;pwned\x07';

    client.scenario.get('/v1/automations/runs/:runId', (_req, res) => {
      res.json(
        makeRun({
          id: evilRunId,
          status: 'completed',
          plan: {
            id: 'plan_exec_1',
            kind: 'execution',
            title: 'Execution plan',
            approval: 'approved',
            execution: 'completed',
            steps: [
              {
                id: evilStepId,
                title: 'Inspect\x1b[31m previews',
                status: 'completed',
                logs: ['log\x1b[31mline'],
                toolCalls: [
                  {
                    name: 'list\x1b[31m',
                    status: evilToolStatus,
                  },
                ],
              },
            ],
            requestedPermissions: {},
            approvals: [],
          },
        })
      );
    });

    client.setArgv('automations', 'runs', 'inspect', 'run_clean', '--follow');
    expect(
      await runsInspectCommand(client, ['run_clean', '--follow'], {
        pollIntervalMs: 5,
      })
    ).toBe(0);

    const combined =
      client.stderr.getFullOutput().slice(stderrOffset) +
      client.stdout.getFullOutput().slice(stdoutOffset);
    expect(combined).not.toContain('\x1b[31m');
    expect(combined).not.toContain('\x1b]0;');
    expect(combined).not.toContain('pwned');
    expect(combined).toContain('Following run run_evil');
    expect(combined).toContain('step_inject');
    expect(combined).toContain('tool list [ok]');
  });

  it('exits 0 on observational `runs inspect --follow --timeout` without writing a stderr error', async () => {
    client.scenario.get('/v1/automations/runs/run_01J9OBS', (_req, res) => {
      res.json(makeRun({ id: 'run_01J9OBS', status: 'running' }));
    });

    client.setArgv(
      'automations',
      'runs',
      'inspect',
      'run_01J9OBS',
      '--follow',
      '--timeout',
      '20ms',
      '--json'
    );
    expect(
      await runsInspectCommand(
        client,
        ['run_01J9OBS', '--follow', '--timeout', '20ms', '--json'],
        { pollIntervalMs: 5 }
      )
    ).toBe(0);
    const lines = client.stdout
      .getFullOutput()
      .slice(stdoutOffset)
      .trim()
      .split('\n')
      .map(l => JSON.parse(l));
    expect(lines[lines.length - 1].type).toBe('timeout');
    expect(client.stderr.getFullOutput().slice(stderrOffset).trim()).toBe('');
  });

  it('cancels an in-flight run without confirmation prompts (ordinary consequence)', async () => {
    client.isAgent = true;
    client.nonInteractive = true;
    client.scenario.post(
      '/v1/automations/runs/run_01J9ACTIVE/cancel',
      (_req, res) => {
        res.json({
          outcome: 'cancelled',
          run: makeRun({ id: 'run_01J9ACTIVE', status: 'cancelled' }),
        });
      }
    );

    expect(await run('runs', 'cancel', 'run_01J9ACTIVE', '--json')).toBe(0);
    const doc = stdoutJson();
    expect(doc.outcome).toBe('cancelled');
    expect(doc.run.status).toBe('cancelled');
    expect(doc.teamId).toBe('team_acme');
  });
});
