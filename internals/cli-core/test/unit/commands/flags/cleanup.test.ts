import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/util/sleep', () => ({ default: async () => {} }));

import type { Request } from 'express';
import flags from '../../../../src/commands/flags';
import {
  removeProjectLink,
  setupUnitFixture,
} from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { useFlags } from '../../../mocks/flags';
import type {
  Flag,
  FlagCleanup,
  FlagCleanupRun,
} from '../../../../src/util/flags/types';

const DAY_MS = 24 * 60 * 60 * 1000;

function createFlag(overrides: Partial<Flag> = {}): Flag {
  return {
    id: 'flag_abc123',
    slug: 'my-feature',
    kind: 'boolean',
    state: 'active',
    variants: [
      { id: 'off', value: false, label: 'Off' },
      { id: 'on', value: true, label: 'On' },
    ],
    environments: {
      production: {
        active: true,
        fallthrough: { type: 'variant', variantId: 'on' },
        pausedOutcome: { type: 'variant', variantId: 'off' },
        rules: [],
      },
    },
    createdAt: Date.now() - 30 * DAY_MS,
    updatedAt: Date.now() - 10 * DAY_MS,
    createdBy: 'user_123',
    projectId: 'vercel-flags-test',
    ownerId: 'team_dummy',
    revision: 1,
    seed: 1,
    typeName: 'flag',
    ...overrides,
  };
}

function readyCleanup(overrides: Partial<FlagCleanup> = {}): FlagCleanup {
  return {
    ready: true,
    checks: [
      { id: 'intent', status: 'passed', message: 'Not marked as permanent' },
      {
        id: 'configuration',
        status: 'passed',
        message: 'Production configuration has been stable at On for 3 days',
      },
      {
        id: 'deployment',
        status: 'passed',
        message: 'Latest production deployment includes this flag',
      },
      {
        id: 'evaluations',
        status: 'passed',
        message:
          'All production evaluations in the last 3 days returned one value',
      },
    ],
    replacement: {
      source: 'production',
      variantId: 'on',
      label: 'On',
      value: true,
    },
    recommendations: [
      {
        action: 'remove_from_code',
        message:
          'Remove the flag from code, replacing each evaluation with the replacement value.',
        steps: ['Find every reference to the flag key "my-feature".'],
      },
      {
        action: 'start_agent_cleanup',
        message:
          'Or have Vercel Agent remove the flag from code and open a draft pull request.',
      },
    ],
    run: null,
    ...overrides,
  };
}

function notReadyCleanup(): FlagCleanup {
  const cleanup = readyCleanup();
  return {
    ...cleanup,
    ready: false,
    checks: cleanup.checks.map(check =>
      check.id === 'evaluations'
        ? {
            ...check,
            status: 'warning',
            message:
              'Production evaluations returned multiple values in the last 3 days',
          }
        : check
    ),
    recommendations: [
      {
        action: 'review',
        checkId: 'evaluations',
        message: 'Review which values production evaluations returned.',
      },
      {
        action: 'start_agent_cleanup',
        message:
          'Have Vercel Agent review the flag, remove it from code, and open a draft pull request.',
        requiresConfirmation: true,
      },
    ],
  };
}

const openedRun: FlagCleanupRun = {
  id: 'run_1',
  status: 'completed',
  createdAt: 1,
  result: {
    status: 'opened',
    pullRequestUrl: 'https://github.com/acme/web/pull/1',
    reason: 'Removed the flag',
  },
};

const startedRun: FlagCleanupRun = {
  id: 'run_123',
  status: 'running',
  createdAt: 1,
  result: null,
};

function useFlagCleanup({
  cleanup = readyCleanup(),
  enabled = true,
  startStatus = 202,
  onStart,
  runs = [],
  finished,
  startedRun: started = startedRun,
}: {
  cleanup?: FlagCleanup;
  enabled?: boolean;
  startStatus?: number;
  onStart?: (flagId: string, req: Request) => void;
  /** Runs the run endpoint returns, one per poll; the last one repeats. */
  runs?: FlagCleanupRun[];
  /** The checklist once the run endpoint returned a finished run. */
  finished?: FlagCleanup;
  startedRun?: FlagCleanupRun;
} = {}) {
  let polls = 0;
  let runFinished = false;
  const path = '/v1/projects/:projectId/feature-flags/flags/:flagId/cleanup';
  client.scenario.get(path, (_req, res) => {
    if (!enabled) {
      res.status(404).json({ error: { code: 'not_found' } });
      return;
    }
    res.json(runFinished && finished ? finished : cleanup);
  });
  client.scenario.get(`${path}/run`, (_req, res) => {
    const run = runs[Math.min(polls++, runs.length - 1)] ?? null;
    runFinished = run !== null && run.status !== 'running';
    res.json({ run });
  });
  client.scenario.post(path, (req, res) => {
    onStart?.(req.params.flagId, req);
    if (startStatus !== 202) {
      res
        .status(startStatus)
        .json({ error: { code: 'forbidden', message: 'Not allowed' } });
      return;
    }
    res.status(202).json({ run: started });
  });
  return { getPolls: () => polls };
}

describe('flags cleanup', () => {
  let project: typeof defaultProject;
  let flag: Flag;

  beforeEach(() => {
    useUser();
    useTeams('team_dummy');
    project = {
      ...defaultProject,
      id: 'vercel-flags-test',
      name: 'vercel-flags-test',
      accountId: 'team_dummy',
    };
    useProject(project);
    client.cwd = setupUnitFixture('commands/flags/vercel-flags-test');
    flag = createFlag();
    useFlags([flag]);
  });

  describe('checks', () => {
    it('includes the flag description and the connected repository in JSON', async () => {
      project.link = {
        type: 'github',
        org: 'acme',
        repo: 'web',
        repoId: 1,
        gitCredentialId: 'cred_1',
        productionBranch: 'main',
        sourceless: false,
        createdAt: 1,
        updatedAt: 1,
      };
      flag.description = 'Permanent flag: do not remove';
      useFlagCleanup();

      client.setArgv('flags', 'cleanup', 'my-feature', '--json');
      await expect(flags(client)).resolves.toBe(0);

      const result = JSON.parse(client.stdout.getFullOutput());
      expect(result.flag.description).toBe('Permanent flag: do not remove');
      expect(result.project.repository).toEqual({
        provider: 'github',
        name: 'acme/web',
        productionBranch: 'main',
      });
    });

    it.each([
      [
        'GitLab',
        {
          type: 'gitlab',
          projectUrl: 'https://gitlab.com/acme/platform/web',
          productionBranch: 'main',
        },
        'acme/platform/web',
      ],
      [
        'Bitbucket',
        { type: 'bitbucket', owner: 'acme', slug: 'web' },
        'acme/web',
      ],
    ])('names a %s repository in JSON', async (_provider, link, name) => {
      project.link = link as unknown as typeof project.link;
      useFlagCleanup();

      client.setArgv('flags', 'cleanup', 'my-feature', '--json');
      await expect(flags(client)).resolves.toBe(0);

      const result = JSON.parse(client.stdout.getFullOutput());
      expect(result.project.repository).toMatchObject({
        provider: link.type,
        name,
      });
    });

    it('prints the API checks with CLI commands as JSON', async () => {
      useFlagCleanup();

      client.setArgv('flags', 'cleanup', 'my-feature', '--json');
      await expect(flags(client)).resolves.toBe(0);

      const result = JSON.parse(client.stdout.getFullOutput());
      expect(result).toMatchObject({
        flag: {
          id: 'flag_abc123',
          slug: 'my-feature',
          state: 'active',
          description: null,
          url: expect.stringMatching(
            /^https:\/\/vercel\.com\/[^/]+\/vercel-flags-test\/flag\/my-feature$/
          ),
        },
        project: { id: 'vercel-flags-test', repository: null },
        ready: true,
        replacement: { source: 'production', variantId: 'on' },
        run: null,
      });
      expect(result.checks).toHaveLength(4);
      expect(result.recommendations[0]).toMatchObject({
        action: 'remove_from_code',
        command: null,
        when: null,
      });
      expect(result.next).toEqual([
        { command: 'vercel flags cleanup my-feature --vercel-agent' },
      ]);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:cleanup', value: 'cleanup' },
        { key: 'argument:flag', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
      ]);
    });

    it('preserves --project in suggested commands', async () => {
      useFlagCleanup();

      client.setArgv(
        'flags',
        'cleanup',
        'my-feature',
        '--project',
        'vercel-flags-test',
        '--json'
      );
      await expect(flags(client)).resolves.toBe(0);

      const result = JSON.parse(client.stdout.getFullOutput());
      expect(result.next[0].command).toContain('--project vercel-flags-test');
    });

    it('prints a human checklist with next steps', async () => {
      useFlagCleanup({ cleanup: notReadyCleanup() });
      (client.stdin as any).isTTY = false;

      client.setArgv('flags', 'cleanup', 'my-feature');
      await expect(flags(client)).resolves.toBe(0);

      expect(client.stdout.getFullOutput()).toContain(
        'Production evaluations returned multiple values in the last 3 days'
      );
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Cleanup checks for my-feature');
      expect(stderr).toContain('Not ready for cleanup: 1 check did not pass.');
      expect(stderr).toContain('Production serves true (On).');
      expect(stderr).toContain(
        'vercel flags evaluations my-feature --since 3d --group-by variant'
      );
      expect(stderr).toContain(
        'vercel flags cleanup my-feature --vercel-agent'
      );
      expect(stderr).toContain(
        'Only after a human confirms cleanup despite the checks that did not pass'
      );
    });

    it('fails when flag cleanup is not enabled for the team', async () => {
      useFlagCleanup({ enabled: false });

      client.setArgv('flags', 'cleanup', 'my-feature');
      await expect(flags(client)).resolves.toBe(1);

      expect(client.stderr.getFullOutput()).toContain(
        "Flag cleanup isn't available for this team yet."
      );
    });

    it('requires a flag argument', async () => {
      client.setArgv('flags', 'cleanup');
      await expect(flags(client)).resolves.toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        'Missing required argument: flag.'
      );
    });

    it('requires a linked project', async () => {
      removeProjectLink(client.cwd);
      client.setArgv('flags', 'cleanup', 'my-feature');
      await expect(flags(client)).resolves.toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        "Your codebase isn't linked to a project on Vercel."
      );
    });
  });

  describe('--vercel-agent', () => {
    it('starts a Vercel Agent cleanup after the checks', async () => {
      let startedFor: string | undefined;
      let startRequest: Request | undefined;
      useFlagCleanup({
        onStart: (flagId, req) => {
          startedFor = flagId;
          startRequest = req;
        },
      });

      client.setArgv(
        'flags',
        'cleanup',
        'my-feature',
        '--vercel-agent',
        '--json'
      );
      await expect(flags(client)).resolves.toBe(0);

      expect(startedFor).toBe('flag_abc123');
      expect(startRequest?.headers['content-type']).toMatch(
        /^application\/json/
      );
      expect(startRequest?.query.force).toBeUndefined();
      const result = JSON.parse(client.stdout.getFullOutput());
      expect(result).toMatchObject({
        outcome: 'started',
        run: { id: 'run_123', status: 'running' },
      });
      expect(result.next).toEqual([
        { command: 'vercel flags cleanup my-feature' },
      ]);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:cleanup', value: 'cleanup' },
        { key: 'argument:flag', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
        { key: 'flag:vercel-agent', value: 'TRUE' },
      ]);
    });

    it('prints the started run without claiming completion', async () => {
      useFlagCleanup();

      client.setArgv('flags', 'cleanup', 'my-feature', '--vercel-agent');
      await expect(flags(client)).resolves.toBe(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Started Vercel Agent cleanup.');
      expect(stderr).toContain('run_123');
      expect(stderr).toContain('Vercel Agent cleanup is running.');
      expect(stderr).not.toContain('✓');
      expect(stderr).not.toContain('--vercel-agent');
    });

    it('loads the pending steps of the started run after the POST without steps', async () => {
      useFlagCleanup({
        runs: [
          {
            ...startedRun,
            phase: 'queued',
            automationId: 'auto_1',
            steps: [
              {
                id: 'check',
                title: 'Check the flag in code',
                status: 'pending',
              },
              {
                id: 'remove',
                title: 'Open the pull request',
                status: 'pending',
              },
            ],
          },
        ],
      });

      client.setArgv('flags', 'cleanup', 'my-feature', '--vercel-agent');
      await expect(flags(client)).resolves.toBe(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Started Vercel Agent cleanup.');
      expect(stderr).toContain('○ Check the flag in code');
      expect(stderr).toContain('○ Open the pull request');
      expect(stderr).toContain(
        'Run vercel flags cleanup my-feature --wait to follow it.'
      );
      expect(stderr).not.toContain('draft');
      expect(stderr).not.toContain('View');
      expect(stderr).not.toContain('/agent/automations/');
    });

    it('keeps the targeting flags in the command that follows the run', async () => {
      useFlagCleanup();

      client.setArgv(
        'flags',
        'cleanup',
        'my-feature',
        '--vercel-agent',
        '--project',
        'vercel-flags-test'
      );
      await expect(flags(client)).resolves.toBe(0);

      expect(client.stderr.getFullOutput()).toContain(
        'vercel flags cleanup my-feature --wait --project vercel-flags-test'
      );
    });

    it('keeps the started run when its steps cannot be loaded', async () => {
      useFlagCleanup({ runs: [{ ...startedRun, id: 'run_other' }] });

      client.setArgv('flags', 'cleanup', 'my-feature', '--vercel-agent');
      await expect(flags(client)).resolves.toBe(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('run_123');
      expect(stderr).not.toContain('○');
    });

    it('passes the steps and the automation id through --json', async () => {
      const run: FlagCleanupRun = {
        ...startedRun,
        phase: 'queued',
        automationId: 'auto_1',
        steps: [
          { id: 'check', title: 'Check the flag in code', status: 'pending' },
        ],
      };
      useFlagCleanup({ runs: [run] });

      client.setArgv(
        'flags',
        'cleanup',
        'my-feature',
        '--vercel-agent',
        '--json'
      );
      await expect(flags(client)).resolves.toBe(0);

      expect(JSON.parse(client.stdout.getFullOutput()).run).toEqual(run);
    });

    it('refuses to start a second run while one is running', async () => {
      let started = false;
      useFlagCleanup({
        cleanup: readyCleanup({ run: startedRun }),
        onStart: () => {
          started = true;
        },
      });

      client.setArgv('flags', 'cleanup', 'my-feature', '--vercel-agent');
      await expect(flags(client)).resolves.toBe(1);

      expect(started).toBe(false);
      expect(client.stderr.getFullOutput()).toContain(
        'A Vercel Agent cleanup is already running for this flag.'
      );
    });

    it('returns 1 when the cleanup cannot start', async () => {
      useFlagCleanup({ startStatus: 403 });

      client.setArgv('flags', 'cleanup', 'my-feature', '--vercel-agent');
      await expect(flags(client)).resolves.toBe(1);
    });

    it('forces a new run after a completed one without a pull request', async () => {
      let force: unknown;
      useFlagCleanup({
        cleanup: readyCleanup({
          run: {
            id: 'run_1',
            status: 'completed',
            createdAt: 1,
            result: { status: 'skipped', pullRequestUrl: null, reason: 'None' },
          },
        }),
        onStart: (_flagId, req) => {
          force = req.query.force;
        },
      });

      client.setArgv(
        'flags',
        'cleanup',
        'my-feature',
        '--vercel-agent',
        '--json'
      );
      await expect(flags(client)).resolves.toBe(0);

      expect(force).toBe('true');
    });
  });

  describe('--wait', () => {
    const finishedCleanup = readyCleanup({
      run: openedRun,
      recommendations: [
        {
          action: 'review',
          message:
            'Review and merge the pull request Vercel Agent opened to remove the flag from code.',
        },
        {
          action: 'archive',
          message:
            'After the pull request is merged and deployed to production, archive the flag.',
        },
      ],
    });

    it('waits for the started run and reports its pull request', async () => {
      const { getPolls } = useFlagCleanup({
        runs: [startedRun, { ...openedRun, id: 'run_123' }],
        finished: finishedCleanup,
      });

      client.setArgv(
        'flags',
        'cleanup',
        'my-feature',
        '--vercel-agent',
        '--wait',
        '--json'
      );
      await expect(flags(client)).resolves.toBe(0);

      expect(getPolls()).toBe(2);
      const result = JSON.parse(client.stdout.getFullOutput());
      expect(result.outcome).toBe('started');
      expect(result.run.result.pullRequestUrl).toBe(
        'https://github.com/acme/web/pull/1'
      );
      expect(result.next).toEqual([
        {
          command: 'vercel flags archive my-feature',
          when: 'After the pull request is merged and deployed to production',
        },
      ]);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:cleanup', value: 'cleanup' },
        { key: 'argument:flag', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
        { key: 'flag:vercel-agent', value: 'TRUE' },
        { key: 'flag:wait', value: 'TRUE' },
      ]);
    });

    it('waits for a run that is already running', async () => {
      useFlagCleanup({
        cleanup: readyCleanup({ run: startedRun }),
        runs: [{ ...openedRun, id: 'run_123' }],
        finished: finishedCleanup,
      });

      client.setArgv('flags', 'cleanup', 'my-feature', '--wait');
      await expect(flags(client)).resolves.toBe(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Opened https://github.com/acme/web/pull/1');
      expect(stderr).toContain('vercel flags archive my-feature');
      expect(stderr).not.toContain('Started Vercel Agent cleanup');
    });

    it('exits 1 when the run fails', async () => {
      const failedRun: FlagCleanupRun = { ...startedRun, status: 'failed' };
      useFlagCleanup({
        runs: [failedRun],
        finished: readyCleanup({ run: failedRun }),
      });

      client.setArgv(
        'flags',
        'cleanup',
        'my-feature',
        '--vercel-agent',
        '--wait',
        '--json'
      );
      await expect(flags(client)).resolves.toBe(1);

      expect(JSON.parse(client.stdout.getFullOutput()).run.status).toBe(
        'failed'
      );
    });

    it('lists the finished steps and the pull request', async () => {
      const run: FlagCleanupRun = {
        ...openedRun,
        id: 'run_123',
        steps: [
          {
            id: 'check',
            title: 'Check the flag in code',
            status: 'completed',
            startedAt: 0,
            completedAt: 72_000,
          },
          {
            id: 'remove',
            title: 'Open the pull request',
            status: 'completed',
            startedAt: 72_000,
            completedAt: 100_000,
          },
        ],
      };
      useFlagCleanup({
        runs: [startedRun, run],
        finished: readyCleanup({ run }),
      });

      client.setArgv(
        'flags',
        'cleanup',
        'my-feature',
        '--vercel-agent',
        '--wait'
      );
      await expect(flags(client)).resolves.toBe(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('✓ Check the flag in code (1m 12s)');
      expect(stderr).toContain('✓ Open the pull request');
      expect(stderr).toContain('Opened https://github.com/acme/web/pull/1');
    });

    it('shows only the failed step and one retry command', async () => {
      const run: FlagCleanupRun = {
        id: 'run_123',
        status: 'failed',
        createdAt: 1,
        result: { status: 'failed', pullRequestUrl: null, reason: 'Boom' },
        steps: [
          { id: 'check', title: 'Check the flag in code', status: 'completed' },
          { id: 'remove', title: 'Open the pull request', status: 'failed' },
          { id: 'other', title: 'Archive the branch', status: 'skipped' },
        ],
      };
      const { steps: _steps, ...withoutSteps } = run;
      useFlagCleanup({
        runs: [startedRun, run],
        finished: readyCleanup({ run: withoutSteps }),
      });

      client.setArgv(
        'flags',
        'cleanup',
        'my-feature',
        '--vercel-agent',
        '--wait',
        '--project',
        'vercel-flags-test'
      );
      await expect(flags(client)).resolves.toBe(1);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('✗ Open the pull request failed');
      expect(stderr).not.toContain('Check the flag in code');
      expect(stderr).not.toContain('Archive the branch');
      expect(stderr).not.toContain('Boom');
      expect(stderr).toContain(
        'vercel flags cleanup my-feature --vercel-agent --project vercel-flags-test'
      );
      expect(stderr.match(/to try again/g)).toHaveLength(1);
    });

    it('keeps the polled steps of a failed run in --json', async () => {
      const run: FlagCleanupRun = {
        id: 'run_123',
        status: 'failed',
        createdAt: 1,
        phase: 'failed',
        result: null,
        steps: [
          { id: 'remove', title: 'Open the pull request', status: 'failed' },
        ],
      };
      const { steps: _steps, ...withoutSteps } = run;
      useFlagCleanup({
        runs: [startedRun, run],
        finished: readyCleanup({ run: withoutSteps }),
      });

      client.setArgv(
        'flags',
        'cleanup',
        'my-feature',
        '--vercel-agent',
        '--wait',
        '--json'
      );
      await expect(flags(client)).resolves.toBe(1);

      expect(JSON.parse(client.stdout.getFullOutput()).run).toEqual(run);
    });

    it('prints a generic failure when no step failed', async () => {
      const run: FlagCleanupRun = {
        id: 'run_123',
        status: 'failed',
        createdAt: 1,
        result: null,
        steps: [
          { id: 'check', title: 'Check the flag in code', status: 'completed' },
        ],
      };
      useFlagCleanup({ cleanup: readyCleanup({ run, recommendations: [] }) });

      client.setArgv('flags', 'cleanup', 'my-feature');
      await expect(flags(client)).resolves.toBe(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Vercel Agent cleanup failed.');
      expect(stderr).not.toContain('Check the flag in code');
      expect(stderr).toContain(
        'vercel flags cleanup my-feature --vercel-agent'
      );
    });

    it('falls back to the plain output without steps', async () => {
      useFlagCleanup({
        runs: [startedRun, { ...openedRun, id: 'run_123' }],
        finished: finishedCleanup,
      });

      client.setArgv(
        'flags',
        'cleanup',
        'my-feature',
        '--vercel-agent',
        '--wait'
      );
      await expect(flags(client)).resolves.toBe(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).not.toContain('✓ Check');
      expect(stderr).toContain('Opened https://github.com/acme/web/pull/1');
    });

    it('exits 1 when --timeout is reached first', async () => {
      useFlagCleanup({ runs: [startedRun] });

      client.setArgv(
        'flags',
        'cleanup',
        'my-feature',
        '--vercel-agent',
        '--wait',
        '--timeout',
        '1ms'
      );
      await expect(flags(client)).resolves.toBe(1);

      expect(client.stderr.getFullOutput()).toContain(
        'Vercel Agent cleanup is still running.'
      );
    });

    it('does not poll without a running run', async () => {
      const { getPolls } = useFlagCleanup();

      client.setArgv('flags', 'cleanup', 'my-feature', '--wait', '--json');
      await expect(flags(client)).resolves.toBe(0);

      expect(getPolls()).toBe(0);
    });

    it('exits 1 when the latest run already failed', async () => {
      const failedRun: FlagCleanupRun = { ...startedRun, status: 'failed' };
      const { getPolls } = useFlagCleanup({
        cleanup: readyCleanup({ run: failedRun }),
      });

      client.setArgv('flags', 'cleanup', 'my-feature', '--wait', '--json');
      await expect(flags(client)).resolves.toBe(1);

      expect(getPolls()).toBe(0);
    });

    it('requires --wait for --timeout', async () => {
      useFlagCleanup();

      client.setArgv('flags', 'cleanup', 'my-feature', '--timeout', '5m');
      await expect(flags(client)).resolves.toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        '--timeout requires --wait.'
      );
    });
  });

  describe('--vercel-agent after an opened pull request', () => {
    let startRequest: Request | undefined;

    beforeEach(() => {
      vi.stubEnv('CI', '');
      startRequest = undefined;
      useFlagCleanup({
        cleanup: readyCleanup({
          run: openedRun,
          recommendations: [
            {
              action: 'review',
              message:
                'Review and merge the pull request Vercel Agent opened to remove the flag from code.',
            },
            {
              action: 'archive',
              message:
                'After the pull request is merged and deployed to production, archive the flag.',
            },
          ],
        }),
        onStart: (_flagId, req) => {
          startRequest = req;
        },
      });
    });

    it('returns the existing run and the retry command in JSON', async () => {
      client.setArgv(
        'flags',
        'cleanup',
        'my-feature',
        '--vercel-agent',
        '--json'
      );
      await expect(flags(client)).resolves.toBe(0);

      expect(startRequest).toBeUndefined();
      const result = JSON.parse(client.stdout.getFullOutput());
      expect(result.outcome).toBe('unchanged');
      expect(result.run).toMatchObject({ id: 'run_1' });
      expect(result.next).toEqual([
        {
          command: 'vercel flags archive my-feature',
          when: 'After the pull request is merged and deployed to production',
        },
        {
          command: 'vercel flags cleanup my-feature --vercel-agent --force',
          when: 'Only if the existing pull request should be replaced',
        },
      ]);
    });

    it('starts a new run with --force', async () => {
      client.setArgv(
        'flags',
        'cleanup',
        'my-feature',
        '--vercel-agent',
        '--force',
        '--json'
      );
      await expect(flags(client)).resolves.toBe(0);

      expect(startRequest?.query.force).toBe('true');
      expect(JSON.parse(client.stdout.getFullOutput()).outcome).toBe('started');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:cleanup', value: 'cleanup' },
        { key: 'argument:flag', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
        { key: 'flag:vercel-agent', value: 'TRUE' },
        { key: 'flag:force', value: 'TRUE' },
      ]);
    });

    it('starts a new run after confirming', async () => {
      client.setArgv('flags', 'cleanup', 'my-feature', '--vercel-agent');
      const exitCode = flags(client);
      await expect(client.stderr).toOutput('Start a new cleanup?');
      client.stdin.write('y\n');
      await expect(exitCode).resolves.toBe(0);

      expect(startRequest?.query.force).toBe('true');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Opened https://github.com/acme/web/pull/1');
      expect(stderr).toContain('Started Vercel Agent cleanup');
    });

    it('keeps the existing pull request when declined', async () => {
      client.setArgv('flags', 'cleanup', 'my-feature', '--vercel-agent');
      const exitCode = flags(client);
      await expect(client.stderr).toOutput('Start a new cleanup?');
      client.stdin.write('\n');
      await expect(exitCode).resolves.toBe(0);

      expect(startRequest).toBeUndefined();
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Review and merge the pull request');
      expect(stderr).toContain('vercel flags archive my-feature');
      expect(stderr).toContain(
        'vercel flags cleanup my-feature --vercel-agent --force'
      );
      expect(stderr).not.toContain('Started Vercel Agent cleanup');
    });
  });

  describe('progress while waiting', () => {
    const running = (
      phase: FlagCleanupRun['phase'],
      completed: string[] = []
    ): FlagCleanupRun => ({
      ...startedRun,
      phase,
      steps: [
        {
          id: 'check',
          title: 'Check the flag in code',
          status: completed.includes('check') ? 'completed' : 'running',
        },
        {
          id: 'remove',
          title: 'Open the pull request',
          status: completed.includes('check') ? 'running' : 'pending',
        },
      ],
    });
    const done: FlagCleanupRun = {
      ...openedRun,
      id: 'run_123',
      phase: 'pull_request_open',
      steps: [
        { id: 'check', title: 'Check the flag in code', status: 'completed' },
        { id: 'remove', title: 'Open the pull request', status: 'completed' },
      ],
    };
    const runs = [
      running('checking'),
      running('checking'),
      running('checking'),
      running('removing', ['check']),
      running('removing', ['check']),
      done,
    ];
    const argv = ['flags', 'cleanup', 'my-feature', '--vercel-agent', '--wait'];

    it('prints one line per phase change outside a terminal', async () => {
      client.stderr.isTTY = false;
      useFlagCleanup({ runs, finished: readyCleanup({ run: done }) });

      client.setArgv(...argv);
      await expect(flags(client)).resolves.toBe(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr.match(/Vercel Agent cleanup: checking/g)).toHaveLength(1);
      expect(stderr.match(/Vercel Agent cleanup: removing/g)).toHaveLength(1);
      expect(stderr.match(/Completed: Check the flag in code/g)).toHaveLength(
        1
      );
      expect(stderr).toContain('Completed: Open the pull request');
      expect(stderr).not.toContain('✓');
      expect(stderr).not.toContain('Pending:');
    });

    it('prints each completed step once on a terminal', async () => {
      client.stderr.isTTY = true;
      useFlagCleanup({ runs, finished: readyCleanup({ run: done }) });

      client.setArgv(...argv);
      await expect(flags(client)).resolves.toBe(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr.match(/✓ Check the flag in code/g)).toHaveLength(1);
      expect(stderr.match(/✓ Open the pull request/g)).toHaveLength(1);
      expect(stderr).not.toContain('Vercel Agent cleanup: checking');
    });

    it('prints plain progress for a detected agent', async () => {
      client.stderr.isTTY = true;
      client.isAgent = true;
      client.nonInteractive = true;
      useFlagCleanup({ runs, finished: readyCleanup({ run: done }) });

      client.setArgv(...argv);
      await expect(flags(client)).resolves.toBe(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr.match(/Vercel Agent cleanup: checking/g)).toHaveLength(1);
      expect(stderr).toContain('Completed: Check the flag in code');
      expect(stderr).not.toContain('✓');
    });

    it('prints no progress with --json', async () => {
      useFlagCleanup({ runs, finished: readyCleanup({ run: done }) });

      client.setArgv(...argv, '--json');
      await expect(flags(client)).resolves.toBe(0);

      expect(client.stderr.getFullOutput()).not.toContain(
        'Vercel Agent cleanup:'
      );
      expect(client.stderr.getFullOutput()).not.toContain('Completed:');
      expect(JSON.parse(client.stdout.getFullOutput()).run).toEqual(done);
    });
  });

  describe('run outcomes', () => {
    const base: FlagCleanupRun = {
      id: 'run_1',
      status: 'completed',
      createdAt: 1,
      result: {
        status: 'opened',
        pullRequestUrl: 'https://github.com/acme/web/pull/1',
        reason: 'Removed the flag',
      },
    };

    async function printRun(run: FlagCleanupRun, ...extra: string[]) {
      useFlagCleanup({ cleanup: readyCleanup({ run, recommendations: [] }) });
      client.setArgv('flags', 'cleanup', 'my-feature', ...extra);
      await expect(flags(client)).resolves.toBe(0);
      return client.stderr.getFullOutput();
    }

    it('shows an open pull request', async () => {
      const stderr = await printRun({ ...base, phase: 'pull_request_open' });
      expect(stderr).toContain('Opened https://github.com/acme/web/pull/1');
    });

    it('shows a merged pull request', async () => {
      const stderr = await printRun({ ...base, phase: 'pull_request_merged' });
      expect(stderr).toContain('Merged https://github.com/acme/web/pull/1');
      expect(stderr).not.toContain('Opened');
    });

    it('suggests archiving the flag once it is removed from code', async () => {
      const stderr = await printRun(
        { ...base, phase: 'removed' },
        '--project',
        'vercel-flags-test'
      );
      expect(stderr).toContain('flag removed from code');
      expect(stderr).toContain(
        'vercel flags archive my-feature --project vercel-flags-test'
      );
    });

    it('shows a blocked run without a pull request', async () => {
      const stderr = await printRun({
        ...base,
        phase: 'blocked',
        result: { status: 'blocked', pullRequestUrl: null, reason: 'No repo' },
      });
      expect(stderr).toContain('Cleanup blocked, no pull request opened');
      expect(stderr).not.toContain('Opened');
      expect(stderr).not.toContain('Merged');
    });

    it('shows a failed phase as a failure', async () => {
      const stderr = await printRun({
        ...base,
        status: 'failed',
        phase: 'failed',
        result: null,
      });
      expect(stderr).toContain('Vercel Agent cleanup failed.');
      expect(stderr).not.toContain('Opened');
    });

    it('lists skipped steps', async () => {
      const stderr = await printRun({
        ...base,
        steps: [
          { id: 'a', title: 'Check the flag in code', status: 'skipped' },
        ],
      });
      expect(stderr).toContain('- Check the flag in code (skipped)');
    });

    it('spells out the step status without color or glyphs', async () => {
      client.stderr.isTTY = false;
      const stderr = await printRun({
        ...base,
        steps: [
          { id: 'a', title: 'First', status: 'completed' },
          { id: 'b', title: 'Second', status: 'running' },
          { id: 'c', title: 'Third', status: 'pending' },
          { id: 'd', title: 'Fourth', status: 'skipped' },
        ],
      });
      expect(stderr).toContain('Completed: First');
      expect(stderr).toContain('Running: Second');
      expect(stderr).toContain('Pending: Third');
      expect(stderr).toContain('Skipped: Fourth');
    });

    it('falls back to the legacy output without a phase', async () => {
      const stderr = await printRun(base);
      expect(stderr).toContain('Opened https://github.com/acme/web/pull/1');
    });

    it('handles null steps', async () => {
      const stderr = await printRun({ ...base, steps: null });
      expect(stderr).toContain('Opened https://github.com/acme/web/pull/1');
      expect(stderr).not.toContain('Completed:');
    });
  });

  describe('interactive choice', () => {
    beforeEach(() => {
      vi.stubEnv('CI', '');
    });

    it('shows the manual steps when cleaning up manually', async () => {
      let started = false;
      useFlagCleanup({
        onStart: () => {
          started = true;
        },
      });

      client.setArgv('flags', 'cleanup', 'my-feature');
      const exitCode = flags(client);
      await expect(client.stderr).toOutput(
        'How do you want to clean up my-feature?'
      );
      client.stdin.write('\n');
      await expect(exitCode).resolves.toBe(0);

      expect(started).toBe(false);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Remove the flag from code');
      expect(stderr).not.toContain('--vercel-agent');
    });

    it('starts Vercel Agent when chosen', async () => {
      let started = false;
      useFlagCleanup({
        onStart: () => {
          started = true;
        },
      });

      client.setArgv('flags', 'cleanup', 'my-feature');
      const exitCode = flags(client);
      await expect(client.stderr).toOutput(
        'How do you want to clean up my-feature?'
      );
      client.events.keypress('down');
      client.stdin.write('\n');
      await expect(exitCode).resolves.toBe(0);

      expect(started).toBe(true);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Started Vercel Agent cleanup');
      expect(stderr).toContain('vercel flags cleanup my-feature');
      expect(stderr).not.toContain('Remove the flag from code');
    });

    it('does not ask when the API recommends no Vercel Agent cleanup', async () => {
      useFlagCleanup({
        cleanup: readyCleanup({
          recommendations: [
            {
              action: 'archive',
              message: 'The flag looks removed from code already.',
            },
          ],
        }),
      });

      client.setArgv('flags', 'cleanup', 'my-feature');
      await expect(flags(client)).resolves.toBe(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).not.toContain('How do you want to clean up');
      expect(stderr).toContain('vercel flags archive my-feature');
    });
  });

  it('prints help that explains the checks and the JSON output', async () => {
    client.setArgv('flags', 'cleanup', '--help');
    await expect(flags(client)).resolves.toBe(0);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('remove_from_code');
    expect(stderr).toContain('--vercel-agent');
  });
});
