import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import {
  createCiGitRepo,
  createCiInvocation,
  createCiInvocationDetail,
} from '../../../mocks/ci';
import ci from '../../../../src/commands/ci';
import * as ciApi from '../../../../src/util/ci/api';
import * as ciWait from '../../../../src/commands/ci/wait';
import { printRunView } from '../../../../src/commands/ci/render';
import { toRunView } from '../../../../src/util/ci/run-view';

const RUN_PATH = '/v3/vercel-ci/invocations/:invocationId';

function writeEvents(res: Response, events: unknown[]) {
  res.setHeader('content-type', 'application/stream+json');
  for (const event of events) {
    res.write(`${JSON.stringify(event)}\n`);
  }
  res.end();
}

const failedRun = () =>
  createCiInvocationDetail({
    invocation: { source: { type: 'vercel-ci' }, status: 'failed' },
    taskConclusion: { result: 'failed', reason: 'command_failed' },
  });

describe('ci inspect', () => {
  let sha: string;

  beforeEach(() => {
    useUser();
    const repo = createCiGitRepo();
    client.cwd = repo.cwd;
    sha = repo.sha;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows the jobs and tasks of a run by ID', async () => {
    let requestedId: string | undefined;
    let runQuery: Record<string, unknown> = {};
    client.scenario.get(RUN_PATH, (req, res) => {
      requestedId = req.params.invocationId;
      runQuery = req.query;
      res.json(failedRun());
    });

    client.setArgv('ci', 'inspect', 'abc123');
    const exitCode = await ci(client);

    expect(exitCode).toBe(0);
    expect(requestedId).toBe('invo1_abc123');
    expect(runQuery).toEqual({});
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('Vercel CI run abc123');
    expect(stderr).toContain('vercel/next.js');
    expect(stderr).toContain('turbo run build test');
    expect(stderr).toMatch(/web#test\s+failed\s+1m\s+command_failed/);
    expect(stderr).not.toContain('invo1_');
    expect(stderr).not.toContain('tskd1_');
    expect(stderr).toContain('ci logs abc123 --failed --attempt 1');
    expect(stderr).toContain('ci rerun abc123');
  });

  it('uses the latest attempt of a run given by ID in one request', async () => {
    const attempts: unknown[] = [];
    client.scenario.get(RUN_PATH, (req, res) => {
      attempts.push(req.query.attempt);
      res.json(createCiInvocationDetail({ invocation: { attempt: 3 } }));
    });

    client.setArgv('ci', 'inspect', 'abc123');
    const exitCode = await ci(client);

    expect(exitCode).toBe(0);
    expect(attempts).toEqual([undefined]);
    expect(client.stderr.getFullOutput()).toMatch(/Attempt\s+3/);
  });

  it('inspects the run for the current commit', async () => {
    let listQuery: Record<string, unknown> = {};
    client.scenario.get('/v3/vercel-ci/invocations', (req, res) => {
      listQuery = req.query;
      res.json({
        invocations: [createCiInvocation({ id: 'invo1_head', commitSha: sha })],
        pagination: {},
      });
    });
    let requestedId: string | undefined;
    client.scenario.get(RUN_PATH, (req, res) => {
      requestedId = req.params.invocationId;
      res.json(createCiInvocationDetail());
    });

    client.setArgv('ci', 'inspect');
    const exitCode = await ci(client);

    expect(exitCode).toBe(0);
    expect(listQuery).toMatchObject({
      branchName: 'main',
      snapshot: sha,
      limit: '1',
    });
    expect(requestedId).toBe('invo1_head');
  });

  it('explains when the current commit has no run', async () => {
    client.scenario.get('/v3/vercel-ci/invocations', (_req, res) => {
      res.json({ invocations: [], pagination: {} });
    });

    client.setArgv('ci', 'inspect');
    const exitCode = await ci(client);

    expect(exitCode).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      `No Vercel CI run found for ${sha.slice(0, 7)} on main.`
    );
  });

  it('preserves literal global context in no-run recovery without leaking credentials', async () => {
    client.scenario.get('/v3/vercel-ci/invocations', (_req, res) => {
      res.json({ invocations: [], pagination: {} });
    });
    client.nonInteractive = true;
    client.setArgv(
      'ci',
      'inspect',
      '--cwd',
      '/tmp/repo $(unsafe)',
      '--team',
      "a 'quoted' team",
      '--token',
      'secret-context-token'
    );

    expect(await ci(client)).toBe(1);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.reason).toBe('ci_run_not_found');
    expect(payload.next[0].command).toContain("--cwd '/tmp/repo $(unsafe)'");
    expect(payload.next[0].command).toContain(
      "--team 'a '\\''quoted'\\'' team'"
    );
    expect(client.stdout.getFullOutput()).not.toContain('secret-context-token');
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('reports unknown flags as JSON in non-interactive mode before fetching', async () => {
    const fetchSpy = vi.spyOn(client, 'fetch').mockClear();
    client.nonInteractive = true;
    client.setArgv('ci', 'inspect', '--non-interactive', '--unknown-flag');

    expect(await ci(client)).toBe(2);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
      message: expect.stringContaining('--unknown-flag'),
    });
    expect(client.stderr.getFullOutput()).toBe('');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    false,
    true,
  ])('gives detached HEAD a run-ID recovery without an invalid list request (non-interactive: %s)', async nonInteractive => {
    execFileSync('git', ['checkout', '-q', '--detach'], { cwd: client.cwd });
    const fetchSpy = vi.spyOn(client, 'fetch').mockClear();
    client.nonInteractive = nonInteractive;
    client.setArgv('ci', 'inspect', '--cwd', '/tmp/a b', '--team', 'acme');

    expect(await ci(client)).toBe(1);
    const command = nonInteractive
      ? JSON.parse(client.stdout.getFullOutput()).next[0].command
      : client.stderr.getFullOutput();
    expect(command).toContain('ci ls --all-branches');
    expect(command.match(/ci ls --all-branches/g)).toHaveLength(1);
    expect(command).toContain("--cwd '/tmp/a b'");
    expect(command).toContain('--team acme');
    expect(
      client.stdout.getFullOutput() + client.stderr.getFullOutput()
    ).toContain('pass a run ID');
    expect(
      fetchSpy.mock.calls.filter(([url]) => url.includes('/vercel-ci/'))
    ).toEqual([]);
    if (nonInteractive) expect(client.stderr.getFullOutput()).toBe('');
  });

  it('accepts an explicit run ID while HEAD is detached', async () => {
    execFileSync('git', ['checkout', '-q', '--detach'], { cwd: client.cwd });
    const list = vi.spyOn(ciApi, 'listCiInvocations');
    client.scenario.get(RUN_PATH, (_req, res) => res.json(failedRun()));
    client.setArgv('ci', 'inspect', 'abc123');

    expect(await ci(client)).toBe(0);
    expect(list).not.toHaveBeenCalled();
  });

  it('rejects an invalid run ID', async () => {
    client.setArgv('ci', 'inspect', '../abc');
    const exitCode = await ci(client);

    expect(exitCode).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Run IDs contain only letters and numbers.'
    );
  });

  it('prints the run as JSON without internal IDs', async () => {
    client.scenario.get(RUN_PATH, (_req, res) => {
      res.json(failedRun());
    });

    client.setArgv('ci', 'inspect', 'abc123', '--format', 'json');
    const exitCode = await ci(client);

    expect(exitCode).toBe(0);
    const stdout = client.stdout.getFullOutput();
    const json = JSON.parse(stdout);
    expect(json.run).toMatchObject({ id: 'abc123', status: 'failed' });
    expect(json.jobs).toEqual([
      expect.objectContaining({
        name: 'turbo run build test',
        kind: 'turbo',
        status: 'running',
        tasks: [
          expect.objectContaining({
            name: 'web#test',
            status: 'failed',
            reason: 'command_failed',
            durationMs: 62_000,
          }),
        ],
      }),
    ]);
    expect(stdout).not.toMatch(/invo1_|jobd1_|tskd1_/);
  });

  it('explains an active run before jobs are created', async () => {
    client.scenario.get(RUN_PATH, (_req, res) => {
      res.json(
        createCiInvocationDetail({
          running: true,
          invocation: { setup: { status: 'running' }, jobs: [] },
        })
      );
    });

    client.setArgv('ci', 'inspect', 'abc123');
    const exitCode = await ci(client);

    expect(exitCode).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      'Jobs have not been created yet. The run is still setting up.'
    );
    expect(client.stderr.getFullOutput()).toContain(
      'ci inspect abc123 --wait --attempt 1'
    );
  });

  it('explains an active run whose scheduled jobs are not visible yet', async () => {
    client.scenario.get(RUN_PATH, (_req, res) => {
      res.json(
        createCiInvocationDetail({ running: true, invocation: { jobs: [] } })
      );
    });
    client.nonInteractive = true;

    client.setArgv('ci', 'inspect', 'abc123');
    const exitCode = await ci(client);

    expect(exitCode).toBe(0);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload).toMatchObject({
      status: 'ok',
      message:
        'Jobs were scheduled but are not visible yet. Try again shortly or wait for this attempt.',
      run: { id: 'abc123', status: 'running', attempt: 1 },
      jobs: [],
    });
    expect(payload.next[0].command).toContain(
      'ci inspect abc123 --wait --attempt 1'
    );
  });

  it('shows why a run was skipped', async () => {
    client.scenario.get(RUN_PATH, (_req, res) => {
      res.json(
        createCiInvocationDetail({
          invocation: {
            status: 'skipped',
            reason: 'no_affected_packages',
            jobs: [],
          },
        })
      );
    });

    client.setArgv('ci', 'inspect', 'abc123');
    const exitCode = await ci(client);

    expect(exitCode).toBe(0);
    expect(client.stderr.getFullOutput()).toMatch(
      /Reason\s+no_affected_packages/
    );
  });

  it('explains a run that failed during setup', async () => {
    client.scenario.get(RUN_PATH, (_req, res) => {
      res.json(
        createCiInvocationDetail({
          invocation: {
            status: 'failed',
            setup: { status: 'failed' },
            jobs: [],
          },
        })
      );
    });

    client.setArgv('ci', 'inspect', 'abc123', '--format', 'json');
    const exitCode = await ci(client);

    expect(exitCode).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).run).toMatchObject({
      status: 'failed',
      reason: 'setup_failed',
    });
    expect(client.stderr.getFullOutput()).not.toContain('Setup failed');
  });

  it('requests a specific attempt', async () => {
    let query: Record<string, unknown> = {};
    client.scenario.get(RUN_PATH, (req, res) => {
      query = req.query;
      res.json(createCiInvocationDetail());
    });

    client.setArgv('ci', 'inspect', 'abc123', '--attempt', '2');
    const exitCode = await ci(client);

    expect(exitCode).toBe(0);
    expect(query.attempt).toBe('2');
  });

  it('suggests waiting for a run that is still running', async () => {
    client.scenario.get(RUN_PATH, (_req, res) => {
      res.json(createCiInvocationDetail({ running: true }));
    });

    client.setArgv('ci', 'inspect', 'abc123');
    const exitCode = await ci(client);

    expect(exitCode).toBe(0);
    expect(client.stderr.getFullOutput()).toContain('ci inspect abc123 --wait');
  });

  describe('--wait', () => {
    function useStreamingRun(streams: unknown[][]) {
      let streamCount = 0;
      client.scenario.get(RUN_PATH, (req, res) => {
        if (req.query.follow === '1') {
          writeEvents(res, streams[streamCount++] ?? []);
          return;
        }
        res.json(createCiInvocationDetail({ running: true }));
      });
      return () => streamCount;
    }

    it('streams until the run finishes and exits with 1 when it failed', async () => {
      const running = createCiInvocationDetail({ running: true });
      useStreamingRun([
        [
          { type: 'invocation', ...running },
          { type: 'invocation', ...failedRun() },
          { type: 'end', reason: 'completed' },
        ],
      ]);

      client.setArgv('ci', 'inspect', 'abc123', '--wait');
      const exitCode = await ci(client);

      expect(exitCode).toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Press Ctrl+C to stop waiting');
      expect(stderr).toMatch(/Status\s+failed/);
      expect(stderr).toContain('ci logs abc123 --failed --attempt 1');
      expect(stderr).toContain('ci rerun abc123');
    });

    it('exits with 0 when the run succeeds', async () => {
      useStreamingRun([
        [
          { type: 'invocation', ...createCiInvocationDetail() },
          { type: 'end', reason: 'completed' },
        ],
      ]);

      client.setArgv('ci', 'inspect', 'abc123', '--wait');
      const exitCode = await ci(client);

      expect(exitCode).toBe(0);
    });

    it('reconnects when the stream times out', async () => {
      const streamCount = useStreamingRun([
        [
          {
            type: 'invocation',
            ...createCiInvocationDetail({ running: true }),
          },
          { type: 'end', reason: 'timeout' },
        ],
        [
          { type: 'invocation', ...createCiInvocationDetail() },
          { type: 'end', reason: 'completed' },
        ],
      ]);

      client.setArgv('ci', 'inspect', 'abc123', '--wait', '--format', 'json');
      const exitCode = await ci(client);

      expect(exitCode).toBe(0);
      expect(streamCount()).toBe(2);
      const json: { run: { status: string } } = JSON.parse(
        client.stdout.getFullOutput()
      );
      expect(json.run).toMatchObject({ status: 'succeeded' });
    });

    it('returns immediately for a finished run', async () => {
      let streamCount = 0;
      client.scenario.get(RUN_PATH, (req, res) => {
        if (req.query.follow === '1') {
          streamCount++;
          writeEvents(res, []);
          return;
        }
        res.json(createCiInvocationDetail());
      });

      client.setArgv('ci', 'inspect', 'abc123', '--wait');
      const exitCode = await ci(client);

      expect(exitCode).toBe(0);
      expect(streamCount).toBe(0);
      expect(client.stderr.getFullOutput()).not.toContain('Press Ctrl+C');
      expect(client.stderr.getFullOutput()).not.toContain('Waiting for');
    });
  });

  it('prints an agent payload in non-interactive mode', async () => {
    client.scenario.get(RUN_PATH, (_req, res) => {
      res.json(createCiInvocationDetail({ running: true }));
    });
    client.nonInteractive = true;

    client.setArgv('ci', 'inspect', 'abc123');
    const exitCode = await ci(client);

    expect(exitCode).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'ok',
      message: 'The Vercel CI run running.',
      run: { id: 'abc123', status: 'running' },
      next: [expect.objectContaining({ when: 'Wait for this run to finish' })],
    });
  });

  it.each([
    'queued',
    'running',
    'succeeded',
    'failed',
    'skipped',
    'canceled',
  ] as const)('includes a status message in successful non-interactive inspections (%s)', async status => {
    const tree = createCiInvocationDetail({
      invocation: { status: status === 'queued' ? 'pending' : status },
    });
    client.scenario.get(RUN_PATH, (_req, res) => res.json(tree));
    client.nonInteractive = true;
    client.setArgv('ci', 'inspect', 'abc123');

    expect(await ci(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'ok',
      message: `The Vercel CI run ${status}.`,
      run: { id: 'abc123', status },
    });
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it.each([
    undefined,
    'deployment',
    'unknown',
  ])('suggests logs only for an unsupported rerun source (source: %s)', async source => {
    const tree = failedRun();
    tree.source = source ? { type: source } : undefined;
    client.scenario.get(RUN_PATH, (_req, res) => res.json(tree));
    client.nonInteractive = true;
    client.setArgv('ci', 'inspect', 'abc123');

    expect(await ci(client)).toBe(0);
    const stdout = client.stdout.getFullOutput();
    const payload = JSON.parse(stdout);
    expect(payload.next).toEqual([
      {
        command: expect.stringContaining('ci logs abc123 --failed --attempt 1'),
        when: 'Show logs for the failed tasks',
      },
    ]);
    expect(stdout).not.toContain('ci rerun');
    expect(payload.run).not.toHaveProperty('source');
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('preserves attempt and safe global context in suggested wait commands without leaking tokens', async () => {
    const tree = createCiInvocationDetail({
      running: true,
      invocation: { attempt: 2 },
    });
    client.scenario.get(RUN_PATH, (_req, res) => res.json(tree));
    client.nonInteractive = true;
    client.setArgv(
      'ci',
      'inspect',
      'abc123',
      '--attempt',
      '2',
      '--cwd',
      '/tmp/a b',
      '--team',
      'acme',
      '--non-interactive',
      '--token',
      'secret-token'
    );

    expect(await ci(client)).toBe(0);
    const { next } = JSON.parse(client.stdout.getFullOutput());
    expect(next).toHaveLength(1);
    expect(next[0].command).toContain('ci inspect abc123 --wait --attempt 2');
    for (const step of next) {
      expect(step.command).toContain("--cwd '/tmp/a b'");
      expect(step.command).toContain('--team acme');
      expect(step.command).toContain('--non-interactive');
      expect(step.command).not.toContain('secret-token');
      expect(step.command).not.toContain('--token');
    }
  });

  it('preserves attempt and safe global context in suggested logs and rerun commands without leaking tokens', async () => {
    const tree = failedRun();
    tree.attempt = 2;
    client.scenario.get(RUN_PATH, (_req, res) => res.json(tree));
    client.nonInteractive = true;
    client.setArgv(
      'ci',
      'inspect',
      'abc123',
      '--attempt',
      '2',
      '--cwd',
      '/tmp/a b',
      '--team',
      'acme',
      '--non-interactive',
      '--token',
      'secret-token'
    );

    expect(await ci(client)).toBe(0);
    const { next } = JSON.parse(client.stdout.getFullOutput());
    expect(next).toHaveLength(2);
    expect(client.stderr.getFullOutput()).toBe('');
    expect(next[0].command).toContain('ci logs abc123 --failed --attempt 2');
    expect(next[1].command).toContain('ci rerun abc123');
    expect(next[1].command).not.toContain('--attempt');
    for (const step of next) {
      expect(step.command).toContain("--cwd '/tmp/a b'");
      expect(step.command).toContain('--team acme');
      expect(step.command).toContain('--non-interactive');
      expect(step.command).not.toContain('secret-token');
      expect(step.command).not.toContain('--token');
    }
  });

  it('pins suggested waiting to the inspected attempt', async () => {
    client.scenario.get(RUN_PATH, (_req, res) =>
      res.json(
        createCiInvocationDetail({ running: true, invocation: { attempt: 2 } })
      )
    );
    client.nonInteractive = true;
    client.setArgv('ci', 'inspect', 'abc123', '--attempt', '2');

    expect(await ci(client)).toBe(0);
    const { next } = JSON.parse(client.stdout.getFullOutput());
    expect(next[0].command).toContain('ci inspect abc123 --wait --attempt 2');
    expect(next).toHaveLength(1);
  });

  it('reports a failed non-interactive wait as an error with recovery commands', async () => {
    client.scenario.get(RUN_PATH, (_req, res) => res.json(failedRun()));
    client.nonInteractive = true;
    client.setArgv('ci', 'inspect', 'abc123', '--wait');

    expect(await ci(client)).toBe(1);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'ci_run_failed',
      message: 'The Vercel CI run failed.',
      run: { status: 'failed' },
      next: [
        {
          command: expect.stringContaining(
            'ci logs abc123 --failed --attempt 1'
          ),
          when: 'Show logs for the failed tasks',
        },
        {
          command: expect.stringContaining('ci rerun abc123'),
          when: 'Start a new attempt of this run',
        },
      ],
    });
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('reports a canceled --wait as an error, like a failed one', async () => {
    client.scenario.get(RUN_PATH, (_req, res) =>
      res.json(
        createCiInvocationDetail({
          invocation: { source: { type: 'vercel-ci' }, status: 'canceled' },
        })
      )
    );
    client.nonInteractive = true;
    client.setArgv('ci', 'inspect', 'abc123', '--wait');

    expect(await ci(client)).toBe(1);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'ci_run_canceled',
      message: 'The Vercel CI run canceled.',
      run: { status: 'canceled' },
    });
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('exits 0 for a canceled run inspected without --wait', async () => {
    client.scenario.get(RUN_PATH, (_req, res) =>
      res.json(createCiInvocationDetail({ invocation: { status: 'canceled' } }))
    );
    client.nonInteractive = true;
    client.setArgv('ci', 'inspect', 'abc123');

    expect(await ci(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'ok',
      run: { status: 'canceled' },
    });
  });

  it.each([
    false,
    true,
  ])('treats skipped --wait as an intentional no-op (non-interactive: %s)', async nonInteractive => {
    client.scenario.get(RUN_PATH, (_req, res) =>
      res.json(
        createCiInvocationDetail({
          invocation: { status: 'skipped', reason: 'no_affected_packages' },
        })
      )
    );
    client.nonInteractive = nonInteractive;
    client.setArgv('ci', 'inspect', 'abc123', '--wait');

    expect(await ci(client)).toBe(0);
    if (nonInteractive) {
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'ok',
        message: 'The Vercel CI run skipped.',
        run: { status: 'skipped', reason: 'no_affected_packages' },
        next: [],
      });
    } else {
      expect(client.stderr.getFullOutput()).toMatch(/Status\s+skipped/);
      expect(client.stderr.getFullOutput()).not.toContain('Waiting for');
    }
  });

  it.each([
    'ci_wait_timeout',
    'ci_wait_interrupted',
  ] as const)('offers inspection after %s', async reason => {
    client.scenario.get(RUN_PATH, (_req, res) =>
      res.json(
        createCiInvocationDetail({ running: true, invocation: { attempt: 2 } })
      )
    );
    vi.spyOn(ciWait, 'waitForRun').mockRejectedValueOnce(
      new ciWait.CiWaitError(reason)
    );
    client.nonInteractive = true;
    client.setArgv(
      'ci',
      'inspect',
      'abc123',
      '--wait',
      '--attempt',
      '2',
      '--team',
      'acme'
    );

    expect(await ci(client)).toBe(1);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload).toMatchObject({
      status: 'error',
      reason,
      message: expect.stringContaining('may still be running'),
      next: [
        {
          when: 'Check the status of this attempt',
          command: expect.stringContaining('ci inspect abc123 --attempt 2'),
        },
      ],
    });
    expect(payload.next[0].command).toContain('--team acme');
    expect(payload.next[0].command).not.toContain('--wait');
    expect(payload.next[0].command).not.toContain('rerun');
  });

  it('prints one recovery command after a terminal wait failure', async () => {
    client.scenario.get(RUN_PATH, (_req, res) =>
      res.json(
        createCiInvocationDetail({ running: true, invocation: { attempt: 2 } })
      )
    );
    vi.spyOn(ciWait, 'waitForRun').mockRejectedValueOnce(
      new ciWait.CiWaitError('ci_wait_timeout')
    );
    client.setArgv('ci', 'inspect', 'abc123', '--wait', '--attempt', '2');

    expect(await ci(client)).toBe(1);
    expect(
      client.stderr
        .getFullOutput()
        .match(/vercel ci inspect abc123 --attempt 2/g)
    ).toHaveLength(1);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  describe.each([
    ['--json'],
    ['--format', 'json'],
  ])('explicit JSON wait errors (%s)', (...selector) => {
    it.each([
      'ci_wait_timeout',
      'ci_wait_interrupted',
    ] as const)('prints a structured %s error without human output', async reason => {
      client.scenario.get(RUN_PATH, (_req, res) =>
        res.json(
          createCiInvocationDetail({
            running: true,
            invocation: { attempt: 2 },
          })
        )
      );
      const error = new ciWait.CiWaitError(reason);
      vi.spyOn(ciWait, 'waitForRun').mockRejectedValueOnce(error);
      client.nonInteractive = false;
      client.setArgv(
        'ci',
        'inspect',
        'abc123',
        '--wait',
        '--attempt',
        '2',
        ...selector
      );

      expect(await ci(client)).toBe(1);
      expect(client.nonInteractive).toBe(false);
      const stdout = client.stdout.getFullOutput();
      expect(JSON.parse(stdout)).toEqual({
        status: 'error',
        reason,
        message: error.message,
        next: [
          {
            command: expect.stringContaining('ci inspect abc123 --attempt 2'),
            when: 'Check the status of this attempt',
          },
        ],
      });
      expect(stdout).not.toContain('\u001b');
      expect(client.stderr.getFullOutput()).toBe('');
    });
  });

  it('escapes all remote terminal metadata while preserving raw JSON data', async () => {
    const dirty = '\u001b[31mremote\u001b[0m\n\r\t\u0000\u0085';
    const tree = failedRun();
    tree.ref = `refs/heads/${dirty}`;
    tree.commitSha = '\nabc\rd';
    tree.status = 'skipped';
    tree.reason = dirty;
    tree.repository = { owner: dirty, name: dirty };
    const [job] = tree.jobs!;
    job.name = dirty;
    job.tasks![0].name = dirty;
    job.tasks![0].reason = dirty;
    const view = toRunView(tree);
    printRunView(view, '0ms');
    const stderr = client.stderr.getFullOutput();
    expect(stderr).not.toContain(dirty);
    expect(stderr).not.toContain('\u001b[31m');
    expect(stderr).not.toMatch(/[\r\t\u0000\u0085]/);
    expect(stderr).toContain('remote\\n\\r\\t\\u0000\\u0085');
    expect(stderr).toContain('\\nabc\\rd');

    client.scenario.get(RUN_PATH, (_req, res) => res.json(tree));
    client.setArgv('ci', 'inspect', 'abc123', '--format', 'json');
    expect(await ci(client)).toBe(0);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.run.branch).toBe(dirty);
    expect(payload.run.reason).toBe(dirty);
    expect(payload.jobs[0].name).toBe(dirty);
    expect(payload.jobs[0].tasks[0].reason).toBe(dirty);
  });

  describe('bounded stream waiting', () => {
    const target = { invocationId: 'invo1_abc123', accountId: 'team_dummy' };
    const running = () =>
      createCiInvocationDetail({ running: true, invocation: { attempt: 2 } });

    it.each([
      false,
      true,
    ])('backs off and bounds clean closes (run received: %s)', async sendRun => {
      vi.useFakeTimers();
      const stream = vi
        .spyOn(ciApi, 'streamCiInvocation')
        .mockImplementation(async function* () {
          if (sendRun) yield { type: 'invocation', ...running() };
        });
      const result = ciWait.waitForRun(client, target, running(), true);
      const assertion = expect(result).rejects.toMatchObject({
        reason: 'ci_wait_interrupted',
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(stream).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1999);
      expect(stream).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(stream).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(2000);
      await assertion;
      expect(stream).toHaveBeenCalledTimes(3);
      expect(vi.getTimerCount()).toBe(0);
      expect(stream.mock.calls[0][2]).toMatchObject({
        attempt: 2,
        accountId: 'team_dummy',
      });
      expect(stream.mock.calls[0][2].signal!.aborted).toBe(true);
    });

    it('backs off thrown failures and stops after 3 interrupted sessions', async () => {
      vi.useFakeTimers();
      const stream = vi
        .spyOn(ciApi, 'streamCiInvocation')
        .mockImplementation(async function* () {
          yield { type: 'invocation', ...running() };
          throw new Error('connection lost');
        });
      const result = ciWait.waitForRun(client, target, running(), true);
      const assertion = expect(result).rejects.toMatchObject({
        reason: 'ci_wait_interrupted',
      });
      await vi.advanceTimersByTimeAsync(4000);
      await assertion;
      expect(stream).toHaveBeenCalledTimes(3);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('bounds repeated protocol timeouts with a 10-minute overall deadline', async () => {
      vi.useFakeTimers();
      const stream = vi
        .spyOn(ciApi, 'streamCiInvocation')
        .mockImplementation(async function* () {
          yield { type: 'invocation', ...running() };
          yield { type: 'end', reason: 'timeout' };
        });
      const result = ciWait.waitForRun(client, target, running(), true);
      const assertion = expect(result).rejects.toMatchObject({
        reason: 'ci_wait_timeout',
      });
      await vi.advanceTimersByTimeAsync(599999);
      expect(stream).toHaveBeenCalledTimes(300);
      await vi.advanceTimersByTimeAsync(1);
      await assertion;
      expect(stream.mock.calls[0][2].signal!.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('aborts a stalled stream at the overall deadline', async () => {
      vi.useFakeTimers();
      const stream = vi
        .spyOn(ciApi, 'streamCiInvocation')
        .mockImplementation(async function* (_client, _id, options) {
          await new Promise<void>(resolve =>
            options.signal!.addEventListener('abort', () => resolve(), {
              once: true,
            })
          );
        });
      const result = ciWait.waitForRun(client, target, running(), true);
      const assertion = expect(result).rejects.toMatchObject({
        reason: 'ci_wait_timeout',
      });
      await vi.advanceTimersByTimeAsync(600000);
      await assertion;
      expect(stream).toHaveBeenCalledTimes(1);
      expect(stream.mock.calls[0][2].signal!.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('finishes on a terminal run even without an end event', async () => {
      vi.useFakeTimers();
      const terminal = failedRun();
      terminal.attempt = running().attempt;
      vi.spyOn(ciApi, 'streamCiInvocation').mockImplementation(
        async function* () {
          yield { type: 'invocation', ...terminal };
        }
      );
      expect(await ciWait.waitForRun(client, target, running(), true)).toEqual(
        terminal
      );
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it('reports a missing run', async () => {
    client.scenario.get(RUN_PATH, (_req, res) => {
      res.status(404).json({ error: { code: 'not_found', message: 'No' } });
    });

    client.setArgv('ci', 'inspect', 'abc123');
    const exitCode = await ci(client);

    expect(exitCode).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      "Couldn't find that Vercel CI run for this team."
    );
  });
});
