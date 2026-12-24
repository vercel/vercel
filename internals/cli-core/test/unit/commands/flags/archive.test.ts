import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import flags from '../../../../src/commands/flags';
import {
  quoteArg,
  quoteWindowsArg,
} from '../../../../src/util/flags/quote-arg';
import {
  setupTmpDir,
  setupUnitFixture,
} from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { type MockFlagRejection, useFlags } from '../../../mocks/flags';
import type { Flag, UpdateFlagRequest } from '../../../../src/util/flags/types';

const quote = (value: string) =>
  process.platform === 'win32' ? quoteWindowsArg(value) : quoteArg(value);

// Helper to create fresh flag data for each test
function createTestFlags(): Flag[] {
  return [
    {
      id: 'flag_abc123',
      slug: 'my-feature',
      description: 'My awesome feature flag',
      kind: 'boolean',
      state: 'active',
      variants: [
        { id: 'off', value: false, label: 'Off' },
        { id: 'on', value: true, label: 'On' },
      ],
      environments: {
        production: {
          active: true,
          fallthrough: { type: 'variant', variantId: 'off' },
          pausedOutcome: { type: 'variant', variantId: 'off' },
          rules: [],
        },
        preview: {
          active: true,
          fallthrough: { type: 'variant', variantId: 'on' },
          pausedOutcome: { type: 'variant', variantId: 'off' },
          rules: [],
        },
        development: {
          active: true,
          fallthrough: { type: 'variant', variantId: 'on' },
          pausedOutcome: { type: 'variant', variantId: 'off' },
          rules: [],
        },
      },
      createdAt: Date.now() - 86400000,
      updatedAt: Date.now() - 3600000,
      createdBy: 'user_123',
      projectId: 'vercel-flags-test',
      ownerId: 'team_dummy',
      revision: 1,
      seed: 12345,
      typeName: 'flag',
    },
    {
      id: 'flag_def456',
      slug: 'another-feature',
      description: 'Another feature flag',
      kind: 'string',
      state: 'active',
      variants: [
        { id: 'default', value: 'control', label: 'Control' },
        { id: 'variant-a', value: 'variant-a', label: 'Variant A' },
      ],
      environments: {
        production: {
          active: true,
          fallthrough: { type: 'variant', variantId: 'default' },
          pausedOutcome: { type: 'variant', variantId: 'default' },
          rules: [],
        },
        preview: {
          active: true,
          fallthrough: { type: 'variant', variantId: 'default' },
          pausedOutcome: { type: 'variant', variantId: 'default' },
          rules: [],
        },
        development: {
          active: true,
          fallthrough: { type: 'variant', variantId: 'default' },
          pausedOutcome: { type: 'variant', variantId: 'default' },
          rules: [],
        },
      },
      createdAt: Date.now() - 172800000,
      updatedAt: Date.now() - 7200000,
      createdBy: 'user_123',
      projectId: 'vercel-flags-test',
      ownerId: 'team_dummy',
      revision: 2,
      seed: 67890,
      typeName: 'flag',
    },
  ];
}

describe('flags archive', () => {
  let testFlags: Flag[];
  let updateRequests: UpdateFlagRequest[];
  let rejectUpdate: MockFlagRejection | undefined;
  let postedBody: Record<string, unknown> | undefined;
  let postedQuery: Record<string, unknown> | undefined;
  let evaluationRequests: number;
  let evaluationsResponse:
    | { status: number }
    | { stalled: true }
    | { summary: Record<string, unknown>[] };

  beforeEach(() => {
    testFlags = createTestFlags();
    updateRequests = [];
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-flags-test',
      name: 'vercel-flags-test',
      accountId: 'team_dummy',
    });
    rejectUpdate = undefined;
    useFlags(testFlags, undefined, undefined, undefined, request => {
      updateRequests.push(request);
      return rejectUpdate;
    });
    const cwd = setupUnitFixture('commands/flags/vercel-flags-test');
    client.cwd = cwd;
    postedBody = undefined;
    postedQuery = undefined;
    evaluationRequests = 0;
    evaluationsResponse = { summary: [] };
    client.scenario.post('/metrics/v1', (req, res) => {
      evaluationRequests++;
      postedBody = req.body as Record<string, unknown>;
      postedQuery = req.query;
      if ('stalled' in evaluationsResponse) {
        return;
      }
      if ('status' in evaluationsResponse) {
        res.status(evaluationsResponse.status).json({
          error: { code: 'forbidden', message: 'Forbidden' },
        });
        return;
      }
      res.json({
        summary: evaluationsResponse.summary,
        queryId: 'query_test',
        meta: {
          sources: [],
          statistics: {
            elapsedMs: 1,
            databaseElapsedMs: 1,
            rowsRead: 1,
            bytesRead: 10,
          },
        },
      });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes the recovery as JSON when an experiment needs the flag in non-interactive mode', async () => {
    rejectUpdate = {
      status: 409,
      error: {
        code: 'experiment_owned_flag',
        message:
          'Flag "my-feature" can only be archived after experiment "exp_checkout" is completed',
      },
    };
    testFlags[0].experiment = {
      id: 'exp_checkout',
      base: { type: 'entity', kind: 'user', attribute: 'id' },
      weights: { off: 50, on: 50 },
      controlVariantId: 'off',
    };
    client.nonInteractive = true;
    try {
      client.setArgv('flags', 'archive', 'my-feature', '--yes');

      expect(await flags(client)).toEqual(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'conflict',
        message:
          "Can't archive flag my-feature. Experiment exp_checkout uses it.",
        hint: expect.stringContaining(
          'vercel experiments inspect exp_checkout'
        ),
        retryable: false,
        userActionRequired: true,
        data: {
          remoteMessage:
            'Flag "my-feature" can only be archived after experiment "exp_checkout" is completed',
        },
        next: [
          {
            command: expect.stringContaining(
              'vercel experiments inspect exp_checkout'
            ),
          },
        ],
      });
    } finally {
      client.nonInteractive = false;
    }
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'flags';
      const subcommand = 'archive';

      client.setArgv(command, subcommand, '--help');
      const exitCodePromise = flags(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('last 3 days');
      expect(stderr).not.toContain('last 7 days');

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: `${command}:${subcommand}`,
        },
      ]);
    });
  });

  it('tracks `archive` subcommand', async () => {
    client.setArgv('flags', 'archive', testFlags[0].slug, '--yes');
    const exitCode = await flags(client);
    expect(exitCode).toEqual(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:archive',
        value: 'archive',
      },
      {
        key: 'argument:flag',
        value: '[REDACTED]',
      },
      {
        key: 'flag:yes',
        value: 'TRUE',
      },
      { key: 'approval', value: 'destructive:yes' },
    ]);
  });

  it.each([
    ['--message', 'Removed from code'],
    ['--message=Removed from code'],
    ['--message', '  Removed from code  '],
  ])('archives with a custom message: %j', async (...messageArgs) => {
    client.stdin.isTTY = false;
    client.setArgv(
      'flags',
      'archive',
      testFlags[0].slug,
      '--yes',
      ...messageArgs
    );

    expect(await flags(client)).toBe(0);
    expect(updateRequests).toEqual([
      { state: 'archived', message: 'Removed from code' },
    ]);
    expect(testFlags[0].state).toBe('archived');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:archive', value: 'archive' },
      { key: 'argument:flag', value: '[REDACTED]' },
      { key: 'flag:yes', value: 'TRUE' },
      { key: 'option:message', value: '[REDACTED]' },
      { key: 'approval', value: 'destructive:yes' },
    ]);
  });

  it.each([
    [],
    ['--message', ''],
    ['--message', '   '],
  ])('uses the default message for omitted or blank input: %j', async (...messageArgs) => {
    client.stdin.isTTY = false;
    client.setArgv(
      'flags',
      'archive',
      testFlags[0].slug,
      '--yes',
      ...messageArgs
    );

    expect(await flags(client)).toBe(0);
    expect(updateRequests).toEqual([
      { state: 'archived', message: 'Archived via CLI' },
    ]);
  });

  it('keeps the custom message after interactive confirmation', async () => {
    client.stdin.isTTY = true;
    client.setArgv(
      'flags',
      'archive',
      testFlags[0].slug,
      '--message',
      'Removed from code'
    );
    const exitCodePromise = flags(client);

    await expect(client.stderr).toOutput(
      `Archive feature flag ${testFlags[0].slug}?`
    );
    expect(updateRequests).toEqual([]);
    client.stdin.write('y\n');

    expect(await exitCodePromise).toBe(0);
    expect(updateRequests).toEqual([
      { state: 'archived', message: 'Removed from code' },
    ]);
  });

  it('rejects --message without a value before making requests', async () => {
    const fetch = vi.spyOn(client, 'fetch');
    try {
      client.setArgv(
        'flags',
        'archive',
        testFlags[0].slug,
        '--yes',
        '--message'
      );

      expect(await flags(client)).toBe(2);
      expect(fetch).not.toHaveBeenCalled();
      expect(updateRequests).toEqual([]);
    } finally {
      fetch.mockRestore();
    }
  });

  it('does not treat --message as consent in non-interactive mode', async () => {
    (client.stdin as any).isTTY = false;
    client.setArgv(
      'flags',
      'archive',
      testFlags[0].slug,
      '--message',
      'Removed from code'
    );

    const exitCode = await flags(client);

    // Exit 2, as before. The error now names the flag and the approval.
    expect(exitCode).toEqual(2);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      "Can't archive feature flag my-feature without approval."
    );
    expect(stderr).toContain('--confirm-name my-feature');
    expect(updateRequests).toEqual([]);
  });

  it('errors without flag argument', async () => {
    client.setArgv('flags', 'archive');
    const exitCode = await flags(client);
    expect(exitCode).toEqual(2);
  });

  it('errors when flag is not found', async () => {
    client.setArgv('flags', 'archive', 'nonexistent-flag', '--yes');
    const exitCode = await flags(client);
    expect(exitCode).toEqual(1);
    expect(client.stderr.getFullOutput()).toContain('Flag not found');
  });

  it('warns when flag is already archived', async () => {
    testFlags[0].state = 'archived';

    client.setArgv(
      'flags',
      'archive',
      testFlags[0].slug,
      '--yes',
      '--message',
      'Removed from code'
    );
    const exitCode = await flags(client);
    expect(exitCode).toEqual(0);
    expect(client.stderr.getFullOutput()).toContain('already archived');
    expect(updateRequests).toEqual([]);
  });

  describe('recent evaluations check', () => {
    it.each([
      {
        now: '2026-10-19T12:34:56.789Z',
        startTime: '2026-10-16T12:34:56.000Z',
        endTime: '2026-10-19T12:34:56.000Z',
      },
      {
        now: '2026-10-19T12:34:00.000Z',
        startTime: '2026-10-16T12:34:00.000Z',
        endTime: '2026-10-19T12:34:00.000Z',
      },
    ])('queries a whole-second summary of the last 3 days at $now', async ({
      now,
      startTime,
      endTime,
    }) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(now));
      client.setArgv('flags', 'archive', testFlags[0].slug, '--yes');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);

      expect(postedQuery).toEqual({ teamId: 'team_dummy' });
      expect(postedBody).toEqual({
        scope: {
          ownerId: 'team_dummy',
          projectIds: ['vercel-flags-test'],
        },
        timeRange: { start: startTime, end: endTime },
        metrics: {
          value: { metric: 'vercel.flags.evaluation', aggregation: 'sum' },
        },
        outputs: ['value'],
        filter: `flagKey:${JSON.stringify(testFlags[0].slug)}`,
      });
    });

    it('reports when no evaluations were found', async () => {
      client.setArgv('flags', 'archive', testFlags[0].slug, '--yes');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        `No evaluations reported for ${testFlags[0].slug} in the last 3 days`
      );
      expect(client.stderr.getFullOutput()).toContain('has been archived');
    });

    it('warns and still archives with --yes when the flag was evaluated', async () => {
      evaluationsResponse = {
        summary: [{ dimensions: {}, values: { value: 1234 } }],
      };

      client.setArgv('flags', 'archive', testFlags[0].slug, '--yes');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        `${testFlags[0].slug} reported 1,234 evaluations in the last 3 days`
      );
      expect(stderr).toContain('Remove the flag from your code and deploy');
      expect(stderr).toContain('has been archived');
    });

    it('asks to archive anyway when the flag was evaluated', async () => {
      evaluationsResponse = {
        summary: [{ dimensions: {}, values: { value: 1 } }],
      };
      client.stdin.isTTY = true;

      client.setArgv('flags', 'archive', testFlags[0].slug);
      const exitCodePromise = flags(client);

      await expect(client.stderr).toOutput(
        `${testFlags[0].slug} reported 1 evaluation in the last 3 days`
      );
      await expect(client.stderr).toOutput(
        `Archive feature flag ${testFlags[0].slug}?`
      );
      client.stdin.write('n\n');

      await expect(client.stderr).toOutput('Canceled. Nothing was changed.');
      expect(await exitCodePromise).toEqual(0);
      // The preview says it once; the standalone warning is for runs without one.
      expect(
        client.stderr.getFullOutput().split('reported 1 evaluation')
      ).toHaveLength(2);
    });

    describe('approval', () => {
      /** The JSON an agent gets on stdout when it's stopped. */
      const stopped = () => JSON.parse(client.stdout.getFullOutput());

      it('keeps --yes working for scripts, with a deprecation warning', async () => {
        client.stdin.isTTY = false;
        client.setArgv('flags', 'archive', 'my-feature', '--yes');

        expect(await flags(client)).toEqual(0);
        expect(testFlags[0].state).toBe('archived');
        expect(client.stderr.getFullOutput()).toContain(
          '--yes is deprecated for this command. Use --confirm-name my-feature.'
        );
      });

      it.each([
        [[]],
        [['--yes']],
      ])('stops an agent passing %j, with the evaluations in the preview', async extra => {
        evaluationsResponse = {
          summary: [{ dimensions: {}, values: { value: 1234 } }],
        };
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv('flags', 'archive', 'my-feature', ...extra);

        expect(await flags(client)).toEqual(2);
        expect(testFlags[0].state).toBe('active');
        expect(updateRequests).toEqual([]);
        expect(stopped()).toMatchObject({
          status: 'action_required',
          reason: 'confirmation_required',
          userActionRequired: true,
          data: {
            consequence: 'destructive',
            kind: 'archive',
            noun: 'feature flag',
            target: 'my-feature',
            effects: [
              expect.stringContaining(
                'Archives feature flag my-feature in project'
              ),
              'my-feature reported 1,234 evaluations in the last 3 days. Archived flags evaluate to the default value in code. Remove the flag from your code and deploy before archiving.',
            ],
          },
          next: [
            {
              command:
                'vercel flags archive my-feature --confirm-name my-feature',
            },
          ],
        });
      });

      it('archives for an agent with --confirm-name', async () => {
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'flags',
          'archive',
          'my-feature',
          '--confirm-name',
          'my-feature'
        );

        expect(await flags(client)).toEqual(0);
        expect(testFlags[0].state).toBe('archived');
      });

      it('archives nothing when --confirm-name names another flag', async () => {
        client.setArgv(
          'flags',
          'archive',
          'my-feature',
          '--confirm-name',
          'other-feature'
        );

        expect(await flags(client)).toEqual(2);
        expect(testFlags[0].state).toBe('active');
        expect(client.stderr.getFullOutput()).toContain(
          '--confirm-name is "other-feature", not the feature flag slug "my-feature". Nothing was changed.'
        );
      });
    });

    it.each([
      403, 429, 503,
    ])('continues archiving when metrics returns %i', async status => {
      evaluationsResponse = { status };

      client.setArgv('flags', 'archive', testFlags[0].slug, '--yes');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        `Could not check recent evaluations for ${testFlags[0].slug}`
      );
      expect(stderr).toContain('has been archived');
      expect(evaluationRequests).toBe(1);
    });

    it('continues archiving after the metrics deadline', async () => {
      evaluationsResponse = { stalled: true };
      client.setArgv('flags', 'archive', testFlags[0].slug, '--yes');

      expect(await flags(client)).toBe(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        `Could not check recent evaluations for ${testFlags[0].slug}`
      );
      expect(stderr).not.toContain('No evaluations reported');
      expect(stderr).toContain('has been archived');
      expect(evaluationRequests).toBe(1);
      expect(testFlags[0].state).toBe('archived');
    }, 10_000);

    it('preserves targeting and quotes paths in the recovery command', async () => {
      evaluationsResponse = { status: 403 };
      useProject({
        ...defaultProject,
        id: 'other-project',
        name: 'other-project',
        accountId: 'team_dummy',
      });
      client.cwd = setupTmpDir('flags project');
      client.setArgv(
        'flags',
        'archive',
        testFlags[0].slug,
        '--project',
        'other-project',
        '--scope',
        'team_dummy',
        '--cwd',
        client.cwd,
        '--token',
        'test-secret-token',
        '--yes'
      );

      expect(await flags(client)).toBe(0);
      expect(postedBody).toMatchObject({
        scope: { ownerId: 'team_dummy', projectIds: ['other-project'] },
      });
      const recovery = client.stderr
        .getFullOutput()
        .split('\n')
        .find(line => line.includes('Could not check recent evaluations'));
      expect(recovery).toContain(
        `vercel flags evaluations ${testFlags[0].slug} --since 3d --scope team_dummy --cwd '${client.cwd}' --project other-project`
      );
      expect(recovery).not.toContain('--yes');
      expect(recovery).not.toContain('--token');
      expect(recovery).not.toContain('test-secret-token');
    });
  });

  it.each([
    ['--token', 'secret-token'],
    ['--token=secret-token'],
    ['-t', 'secret-token'],
  ])('preserves the JSON archive recovery without auth %j', async (...auth) => {
    client.stdin.isTTY = true;
    const args = [
      'flags',
      'archive',
      testFlags[0].slug,
      '--project',
      'vercel-flags-test',
      '--scope',
      'team_dummy',
      '--cwd',
      client.cwd,
      '--message',
      'Removed from code',
      '--json',
    ];
    client.setArgv(...args, ...auth, '--');

    expect(await flags(client)).toEqual(2);
    const stderr = client.stderr.getFullOutput();
    const result = JSON.parse(stderr);
    expect(result).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
      userActionRequired: true,
    });
    expect(result.next[0].argv).toEqual([
      'vercel',
      ...args,
      '--confirm-name',
      testFlags[0].slug,
      '--',
    ]);
    expect(result.next[0].command).toBe(
      `vercel flags archive ${testFlags[0].slug} --project vercel-flags-test --scope team_dummy --cwd ${quote(client.cwd)} --message ${quote('Removed from code')} --json --confirm-name ${testFlags[0].slug} --`
    );
    expect(stderr).not.toContain('secret-token');
    expect(client.stdout.getFullOutput()).toBe('');
    expect(testFlags[0].state).toBe('active');
  });
});
