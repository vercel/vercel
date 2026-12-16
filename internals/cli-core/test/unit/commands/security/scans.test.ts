import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { ensureDir, outputFile, pathExists } from 'fs-extra';
import { client } from '../../../mocks/client';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { gitStarts, started } from '../../../helpers/child-process-starts';
import { useUser } from '../../../mocks/user';
import { useTeams } from '../../../mocks/team';
import security from '../../../../src/commands/security';
import sleep from '../../../../src/util/sleep';
import { printCommandHelp } from '../../../../src/commands/print-command-help';
import type { SecurityScan } from '../../../../src/commands/security/types';

// A preparing scan is read every 5 seconds; the tests don't wait for it.
vi.mock('../../../../src/util/sleep', () => ({
  default: vi.fn(() => Promise.resolve()),
}));

vi.mock('node:child_process', async importOriginal => {
  const { recordStarts } = await import(
    '../../../helpers/child-process-starts'
  );
  return recordStarts(await importOriginal());
});

const API_PATH = '/api/omniagent';
const SCANS_PATH = `${API_PATH}/v1/security-scans`;
const DEEP_SCAN_PATH = `${API_PATH}/security-reviews/deep-scan`;
const SCAN_ID = '01K6A000000000000000000009';
/** The Security Review API of the mock server, set before each test. */
let API_URL: string;

function useTeamScope() {
  useUser();
  useTeams('team_dummy');
  client.config.currentTeam = 'team_dummy';
}

function buildScan(overrides: Partial<SecurityScan> = {}): SecurityScan {
  return {
    scanId: SCAN_ID,
    type: 'deep',
    status: 'awaiting_start',
    error: null,
    createdAt: 1_000,
    completedAt: null,
    durationMs: null,
    startedBy: 'user_1',
    repository: null,
    branchRef: null,
    plannedReviewCount: 42,
    finishedReviewCount: 0,
    estimatedUsd: '16.80',
    billedUsd: null,
    model: 'openai/gpt-6.1-sol',
    skipCache: false,
    projects: [{ id: 'prj_web', name: 'web-app' }],
    findingCount: 0,
    findingsBySeverity: { critical: 0, high: 0, medium: 0, low: 0 },
    ...overrides,
  };
}

/** Serves the project `web-app`, connected to GitHub unless `link` says otherwise. */
function useWebProject(
  link: unknown = { type: 'github', org: 'acme', repo: 'app', repoId: 42 }
) {
  client.scenario.get('/v9/projects/:idOrName', (req, res) => {
    if (['web-app', 'prj_web'].includes(req.params.idOrName)) {
      res.json({
        id: 'prj_web',
        name: 'web-app',
        accountId: 'team_dummy',
        ...(link ? { link } : {}),
      });
    } else {
      res.status(404).json({ error: { code: 'not_found' } });
    }
  });
}

/**
 * Answers a project's list of scans that have not started with `unstarted`,
 * and each read of one scan with the next of `reads`, repeating the last. A
 * number is an HTTP error status, and `undefined` a team that has no such
 * scan. Records the queries of both.
 */
function useScans(
  unstarted: SecurityScan[],
  ...reads: (SecurityScan | number | undefined)[]
) {
  const lists: Record<string, string>[] = [];
  const queries: Record<string, string>[] = [];
  client.scenario.get(SCANS_PATH, (req, res) => {
    const query = req.query as Record<string, string>;
    if (query.scanId === undefined) {
      lists.push(query);
      res.json({ scans: unstarted, nextCursor: null });
      return;
    }
    queries.push(query);
    const read = reads[Math.min(queries.length, reads.length) - 1];
    if (typeof read === 'number') {
      res.status(read).json({ error: 'Not found' });
    } else {
      res.json({ scans: read ? [read] : [], nextCursor: null });
    }
  });
  return { lists, queries };
}

/** Answers each read of one scan, as `useScans` does, and records each query. */
function useScan(...reads: (SecurityScan | number | undefined)[]) {
  return useScans([], ...reads).queries;
}

/** Links the directory to the project `web-app` of the team. */
async function useLinkedWebProject(orgId = 'team_dummy') {
  await outputFile(
    join(client.cwd, '.vercel', 'project.json'),
    JSON.stringify({ projectId: 'prj_web', orgId })
  );
}

/**
 * Links the directory to `web-app` in the team `linked-team`, which isn't the
 * team the command runs in.
 */
async function useLinkedProjectOfAnotherTeam() {
  client.scenario.get('/teams/team_linked', (_req, res) => {
    res.json({ id: 'team_linked', slug: 'linked-team', name: 'Linked Team' });
  });
  await useLinkedWebProject('team_linked');
}

/** The query that lists the scans of `web-app` that have not started. */
const UNSTARTED_QUERY = {
  teamId: 'team_dummy',
  projectId: 'prj_web',
  type: 'deep',
  status: 'preparing,awaiting_start',
  limit: '20',
};

/**
 * Records each request to prepare (`''`), start (`'/start'`) or cancel
 * (`'/cancel'`) a deep scan, answering with `status`: the accepted scan (or
 * `body`) for a 202, otherwise `body` as the error.
 */
function useDeepScan(
  action: '' | '/start' | '/cancel',
  status = 202,
  body?: unknown
) {
  const requests: { query: unknown; body: unknown }[] = [];
  client.scenario.post(`${DEEP_SCAN_PATH}${action}`, (req, res) => {
    requests.push({ query: req.query, body: req.body });
    res
      .status(status)
      .json(
        status === 202
          ? (body ?? { accepted: true, ...(action ? {} : { scanId: SCAN_ID }) })
          : { error: body ?? 'Not found' }
      );
  });
  return requests;
}

function jsonError() {
  return JSON.parse(client.stderr.getFullOutput());
}

/**
 * What a scan's record holds that only `inspect` may show: who started it,
 * where its code is, and what it found. The names differ from those the tests
 * pass on the command line.
 */
const PRIVATE_DETAILS = {
  startedBy: 'user_private',
  repository: 'acme/private-app',
  branchRef: 'private-branch',
  projects: [{ id: 'prj_private', name: 'private-project' }],
  findingCount: 7,
  findingsBySeverity: { critical: 7, high: 0, medium: 0, low: 0 },
} satisfies Partial<SecurityScan>;

/** An error document names the scan and its status, and nothing else of its record. */
function expectNoScanDetails(document: string) {
  for (const detail of [
    'user_private',
    'acme/private-app',
    'private-branch',
    'private-project',
    'prj_private',
    'startedBy',
    'findingCount',
    'findingsBySeverity',
  ]) {
    expect(document).not.toContain(detail);
  }
}

describe('security scans', () => {
  /** How many listeners `SIGINT` has before a command runs. */
  let listeners: number;

  beforeEach(() => {
    started.length = 0;
    listeners = process.listenerCount('SIGINT');
    client.reset();
    // A directory that no project is linked to, unless a test links one.
    client.cwd = setupTmpDir();
    vi.mocked(sleep).mockClear();
    API_URL = new URL(API_PATH, client.apiUrl).href;
    process.env.__VERCEL_SECURITY_REVIEW_API_URL = API_URL;
  });

  afterEach(() => {
    delete process.env.__VERCEL_SECURITY_REVIEW_API_URL;
    vi.unstubAllEnvs();
  });

  describe('prepare', () => {
    it("prepares a deep scan of a project's code on the model the API picks, and waits for its plan", async () => {
      useTeamScope();
      useWebProject();
      const requests = useDeepScan('');
      const queries = useScan(buildScan({ status: 'preparing' }), buildScan());
      client.setArgv('security', 'scans', 'prepare', '--project', 'web-app');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(requests).toEqual([
        {
          query: { teamId: 'team_dummy' },
          body: {
            projectId: 'prj_web',
            skipCache: false,
          },
        },
      ]);
      expect(queries).toEqual([
        { teamId: 'team_dummy', scanId: SCAN_ID, limit: '1' },
        { teamId: 'team_dummy', scanId: SCAN_ID, limit: '1' },
      ]);
      // One wait between the two reads, at the interval the dashboard reads at.
      expect(vi.mocked(sleep).mock.calls).toEqual([[5000]]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(`✓ ${'Prepared'.padEnd(16)}${SCAN_ID}\n`);
      expect(stderr).toMatch(/Status\s+Awaiting start\n/);
      expect(stderr).toMatch(/Project\s+web-app\n/);
      expect(stderr).toMatch(/Repository\s+acme\/app\n/);
      // The model is the API's to pick, and the receipt doesn't name it.
      expect(stderr).not.toMatch(/Model\s/);
      expect(stderr).toMatch(/Cache\s+Used\n/);
      expect(stderr).toMatch(/Reviews\s+42\n/);
      expect(stderr).toMatch(/Estimated Cost\s+\$16\.80\n/);
      expect(stderr).toMatch(
        new RegExp(
          `Dashboard\\s+https://vercel\\.com/.+/~/security/scans/${SCAN_ID}\\n`
        )
      );
      expect(stderr).not.toContain('Vulnerabilities');
      expect(stderr).toContain(
        'Start the scan within 30 minutes. Its reviews are billed as Security Review usage:'
      );
      expect(stderr).toContain(`security scans start ${SCAN_ID}`);
      expect(client.stdout.getFullOutput()).toEqual('');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:scans', value: 'scans' },
        { key: 'subcommand:prepare', value: 'prepare' },
        { key: 'option:project', value: '[REDACTED]' },
      ]);
    });

    it('prepares a deep scan of a whole repository with every option, and prints the scan ID to a non-TTY stdout', async () => {
      useTeamScope();
      const requests = useDeepScan('');
      useScan(
        buildScan({
          repository: 'acme/app',
          projects: [],
          skipCache: true,
        })
      );
      client.stdout.isTTY = false;
      client.setArgv(
        'security',
        'scan',
        'prepare',
        '--repository',
        'acme/app',
        '--skip-cache',
        '--timeout',
        '30s'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(requests.map(request => request.body)).toEqual([
        {
          repository: { owner: 'acme', repo: 'app' },
          skipCache: true,
        },
      ]);
      expect(client.stdout.getFullOutput()).toEqual(`${SCAN_ID}\n`);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toMatch(/Repository\s+acme\/app\n/);
      expect(stderr).toMatch(/Cache\s+Skipped\n/);
      expect(stderr).not.toMatch(/Project\s/);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:scans', value: 'scan' },
        { key: 'subcommand:prepare', value: 'prepare' },
        { key: 'option:repository', value: '[REDACTED]' },
        { key: 'flag:skip-cache', value: 'TRUE' },
        { key: 'option:timeout', value: '[TIME]' },
      ]);
    });

    it('returns the scan, its outcome, and the start and inspect commands as JSON', async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('');
      useScan(buildScan());
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.outcome).toEqual('prepared');
      expect(json.scan).toMatchObject({
        scanId: SCAN_ID,
        status: 'awaiting_start',
        plannedReviewCount: 42,
        estimatedUsd: '16.80',
        // The scan is passed through as the API returns it.
        model: 'openai/gpt-6.1-sol',
      });
      // What to run next is a line to print and the same command as argv.
      expect(json.next).toEqual([
        {
          command: `vercel security scans start ${SCAN_ID}`,
          argv: ['vercel', 'security', 'scans', 'start', SCAN_ID],
          when: expect.stringContaining('Start the scan within 30 minutes'),
        },
        {
          command: `vercel security scans inspect ${SCAN_ID}`,
          argv: ['vercel', 'security', 'scans', 'inspect', SCAN_ID],
          when: 'See the scan',
        },
      ]);
      expect(json).not.toHaveProperty('warnings');
      expect(client.stderr.getFullOutput()).toEqual('');
    });

    it("doesn't wait for the plan with --no-wait", async () => {
      useTeamScope();
      useWebProject();
      const requests = useDeepScan('');
      const queries = useScan(buildScan({ status: 'preparing' }));
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        '--no-wait',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(requests).toHaveLength(1);
      expect(queries).toHaveLength(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json).toMatchObject({
        scan: { scanId: SCAN_ID },
        outcome: 'accepted',
      });
      expect(json.next[0].command).toContain(
        `security scans inspect ${SCAN_ID}`
      );
    });

    it('says a scan that is still preparing was accepted, without a success mark', async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('');
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        '--no-wait'
      );

      expect(await security(client)).toEqual(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        `Deep scan ${SCAN_ID} of project web-app accepted.`
      );
      expect(stderr).not.toContain('✓');
      expect(stderr).toContain(`security scans inspect ${SCAN_ID}`);
    });

    it('stops waiting at --timeout with the scan ID, and the scan keeps preparing', async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('');
      useScan(buildScan({ status: 'preparing', ...PRIVATE_DETAILS }));
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        '--timeout',
        '1ms',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(client.stdout.getFullOutput()).toEqual('');
      const error = jsonError();
      expect(error).toMatchObject({
        status: 'error',
        reason: 'timeout',
        retryable: false,
      });
      expect(error.data).toEqual({
        scanId: SCAN_ID,
        scanStatus: 'preparing',
        remote: 'may_continue',
      });
      expectNoScanDetails(client.stderr.getFullOutput());
      expect(error.message).toContain('Waiting timed out after 1ms');
      expect(error.next[0].command).toContain(
        `security scans inspect ${SCAN_ID}`
      );
    });

    it.each([
      [[], 130],
      [['--json'], 130],
    ] as const)('stops waiting on Ctrl+C with the scan ID, and leaves the scan preparing (%j)', async (format, code) => {
      useTeamScope();
      useWebProject();
      useDeepScan('');
      useScan(buildScan({ status: 'preparing', ...PRIVATE_DETAILS }));
      // The signal arrives between two reads of the scan.
      vi.mocked(sleep).mockImplementationOnce(async () => {
        process.emit('SIGINT');
      });
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        ...format
      );

      expect(await security(client)).toEqual(code);
      expect(client.stdout.getFullOutput()).toEqual('');
      const stderr = client.stderr.getFullOutput();
      expectNoScanDetails(stderr);
      if (format.length === 0) {
        expect(stderr).toContain(
          `Stopped waiting. Deep scan ${SCAN_ID} may still be preparing.`
        );
        expect(stderr).toContain(`security scans inspect ${SCAN_ID}`);
        // Nothing canceled the scan, and nothing failed.
        expect(stderr).not.toContain('Canceled');
        expect(stderr).not.toContain('Error');
      } else {
        expect(jsonError()).toMatchObject({
          status: 'error',
          reason: 'canceled',
          data: {
            scanId: SCAN_ID,
            scanStatus: 'preparing',
            remote: 'may_continue',
          },
          next: [{ argv: ['vercel', 'security', 'scans', 'inspect', SCAN_ID] }],
        });
      }
      // The command no longer listens for the signal.
      expect(process.listenerCount('SIGINT')).toEqual(listeners);
    });

    it('drops the read in flight on Ctrl+C, so nothing keeps the command alive', async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('');
      let dropped = () => {};
      const aborted = new Promise<void>(resolve => {
        dropped = resolve;
      });
      // The read never answers, so only the command can end the request.
      client.scenario.get(SCANS_PATH, (_req, res) => {
        res.on('close', dropped);
        process.emit('SIGINT');
      });
      client.setArgv('security', 'scans', 'prepare', '--project', 'web-app');

      expect(await security(client)).toEqual(130);
      await aborted;
      expect(client.stderr.getFullOutput()).toContain(
        `Stopped waiting. Deep scan ${SCAN_ID} may still be preparing.`
      );
      // A read left open ends only when the wait's 5 minutes run out.
    }, 10_000);

    it('keeps waiting for a scan that is not readable yet, or whose read fails for now', async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('');
      const queries = useScan(
        undefined,
        500,
        buildScan({ status: 'preparing' }),
        buildScan()
      );
      client.setArgv('security', 'scans', 'prepare', '--project', 'web-app');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(queries).toHaveLength(4);
      expect(client.stderr.getFullOutput()).toContain(
        `✓ ${'Prepared'.padEnd(16)}${SCAN_ID}\n`
      );
    });

    it('never waits past the time that --timeout leaves', async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('');
      useScan(buildScan({ status: 'preparing' }), buildScan());
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        '--timeout',
        '2s'
      );

      expect(await security(client)).toEqual(0);
      const [[waited]] = vi.mocked(sleep).mock.calls;
      expect(waited).toBeGreaterThan(0);
      expect(waited).toBeLessThanOrEqual(2000);
    });

    it('fails when the scan is canceled while it prepares, since it has no plan to start', async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('');
      useScan(buildScan({ status: 'preparing' }), undefined);
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(client.stdout.getFullOutput()).toEqual('');
      expect(jsonError()).toMatchObject({
        reason: 'not_found',
        data: { scanId: SCAN_ID, remote: 'finished' },
      });
    });

    it("doesn't call a scan prepared when it ends without a plan", async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('');
      useScan(buildScan({ status: 'canceled' }));
      client.stdout.isTTY = false;
      client.setArgv('security', 'scans', 'prepare', '--project', 'web-app');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(client.stdout.getFullOutput()).toEqual('');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        `Can't prepare a deep scan of project web-app. Scan ${SCAN_ID} was canceled.`
      );
      expect(stderr).not.toContain('✓');
    });

    it('keeps the scan ID when reading the plan is refused', async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('');
      const queries = useScan(403);
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(queries).toHaveLength(1);
      const error = jsonError();
      expect(error).toMatchObject({
        reason: 'api_error',
        data: { scanId: SCAN_ID, remote: 'may_continue' },
      });
      expect(error.next[0].command).toContain(
        `security scans inspect ${SCAN_ID}`
      );
    });

    it.each([
      [{ accepted: true }],
      [{ accepted: true, scanId: 'rm -rf "$HOME"' }],
    ])("can't confirm a scan from an answer that names none (%j)", async answer => {
      useTeamScope();
      useWebProject();
      useDeepScan('', 202, answer);
      const queries = useScan(buildScan());
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(queries).toHaveLength(0);
      expect(client.stdout.getFullOutput()).toEqual('');
      const error = jsonError();
      expect(error).toMatchObject({
        reason: 'unknown_outcome',
        retryable: false,
      });
      expect(JSON.stringify(error)).not.toContain('rm -rf');
    });

    it('reports a rate limit without sending the request again', async () => {
      useTeamScope();
      useWebProject();
      const requests = useDeepScan('', 429);
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(requests).toHaveLength(1);
      expect(jsonError()).toMatchObject({ reason: 'rate_limited' });
    });

    it('says the team already has the maximum number of active deep scans', async () => {
      useTeamScope();
      useWebProject();
      const requests = useDeepScan('', 429, {
        code: 'deep_scan_active_limit_reached',
        message: 'This team already has the maximum number of active scans.',
      });
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(requests).toHaveLength(1);
      const error = jsonError();
      expect(error).toMatchObject({
        reason: 'plan_limit',
        retryable: false,
        data: { remote: 'none' },
      });
      expect(error.message).toContain(
        "Can't prepare a deep scan of project web-app."
      );
      expect(error.message).toContain(
        'already has the maximum number of active deep scans.'
      );
      expect(error.data.url).toMatch(/\/~\/security\/scans$/);
    });

    it('says when there is nothing to review, and offers --skip-cache instead of the start', async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('');
      useScan(buildScan({ plannedReviewCount: 0, estimatedUsd: '0.00' }));
      client.setArgv('security', 'scans', 'prepare', '--project', 'web-app');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Nothing to review in project web-app.');
      expect(stderr).not.toContain('✓');
      expect(stderr).not.toContain('security scans start');
      expect(stderr).toContain(
        'security scans prepare --project web-app --skip-cache'
      );
    });

    it("doesn't blame an earlier scan for nothing to review with --skip-cache", async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('');
      useScan(buildScan({ plannedReviewCount: 0, skipCache: true }));
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        '--skip-cache'
      );

      expect(await security(client)).toEqual(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        'Nothing to review in project web-app. It has no files that scans review.'
      );
      expect(stderr).not.toContain('An earlier deep scan');
    });

    it('offers only the inspect command when there is nothing to review with --skip-cache', async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('');
      useScan(buildScan({ plannedReviewCount: 0, skipCache: true }));
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        '--skip-cache',
        '--json'
      );

      expect(await security(client)).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.outcome).toEqual('prepared');
      expect(json.next.map((step: { argv: string[] }) => step.argv[3])).toEqual(
        ['inspect']
      );
    });

    it('fails when the plan could not be made, with what Security Review said', async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('');
      useScan(
        buildScan({
          status: 'failed',
          error: 'The scan could not read\u001b[2J the repository.',
        })
      );
      client.setArgv('security', 'scans', 'prepare', '--project', 'web-app');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        'Failed to prepare a deep scan of project web-app.'
      );
      expect(stderr).toContain(
        'Security Review: The scan could not read the repository.'
      );
      expect(stderr).not.toContain('\u001b[2J');
      expect(stderr).toContain(`security scans inspect ${SCAN_ID}`);
      expect(client.stdout.getFullOutput()).toEqual('');
    });

    it.each([
      [
        { status: 'failed', error: 'The scan could not read the repository.' },
        'api_error',
        { remoteMessage: 'The scan could not read the repository.' },
      ],
      [{ status: 'canceled' }, 'conflict', {}],
    ] as [
      Partial<SecurityScan>,
      string,
      object,
    ][])('reports a scan that ends without a plan (%j) by its ID and status, without its record', async (overrides, reason, extra) => {
      useTeamScope();
      useWebProject();
      useDeepScan('');
      useScan(buildScan({ ...PRIVATE_DETAILS, ...overrides }));
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(client.stdout.getFullOutput()).toEqual('');
      const error = jsonError();
      expect(error.reason).toEqual(reason);
      expect(error.data).toEqual({
        scanId: SCAN_ID,
        scanStatus: overrides.status,
        remote: 'finished',
        ...extra,
      });
      expectNoScanDetails(client.stderr.getFullOutput());
    });

    it.each([
      [['prepare']],
      [[]],
    ])('prepares a deep scan of the linked project without --project (%j)', async command => {
      useTeamScope();
      useWebProject();
      await useLinkedWebProject();
      const requests = useDeepScan('');
      useScan(buildScan());
      client.setArgv('security', 'scans', ...command);

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(requests).toEqual([
        {
          query: { teamId: 'team_dummy' },
          body: {
            projectId: 'prj_web',
            skipCache: false,
          },
        },
      ]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(`✓ ${'Prepared'.padEnd(16)}${SCAN_ID}\n`);
      expect(stderr).toMatch(/Project\s+web-app\n/);
      expect(stderr).toMatch(/Repository\s+acme\/app\n/);
      expect(stderr).toContain(`security scans start ${SCAN_ID}`);
      // The command runs in the project's team, so the next one does too.
      expect(stderr).not.toContain('--scope');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:scans', value: 'scans' },
        {
          key: 'subcommand:prepare',
          value: command.length ? 'prepare' : 'default',
        },
      ]);
    });

    it('takes the options of prepare without the command, as JSON with nothing else on stderr', async () => {
      useTeamScope();
      useWebProject();
      await useLinkedWebProject();
      const requests = useDeepScan('');
      useScan(buildScan({ skipCache: true }));
      client.setArgv('security', 'scan', '--skip-cache', '--json');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(requests.map(request => request.body)).toEqual([
        {
          projectId: 'prj_web',
          skipCache: true,
        },
      ]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        outcome: 'prepared',
        scan: { scanId: SCAN_ID },
      });
      expect(client.stderr.getFullOutput()).toEqual('');
    });

    it('suggests --skip-cache for the linked project without naming it', async () => {
      useTeamScope();
      useWebProject();
      await useLinkedWebProject();
      useDeepScan('');
      useScan(buildScan({ plannedReviewCount: 0 }));
      client.setArgv('security', 'scans');

      expect(await security(client)).toEqual(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Nothing to review in project web-app.');
      expect(stderr).toContain('security scans prepare --skip-cache');
    });

    it.each([
      [[]],
      [['--scope', 'other-team']],
    ])("names the linked project's team in the start command when the command runs in another team (%j)", async scope => {
      useTeamScope();
      useWebProject();
      await useLinkedProjectOfAnotherTeam();
      const requests = useDeepScan('');
      const queries = useScan(buildScan());
      client.setArgv('security', 'scans', ...scope);

      expect(await security(client)).toEqual(0);
      // The scan is prepared and read in the project's team.
      expect(requests.map(request => request.query)).toEqual([
        { teamId: 'team_linked' },
      ]);
      expect(queries[0]).toMatchObject({ teamId: 'team_linked' });
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        `security scans start ${SCAN_ID} --scope linked-team`
      );
      expect(stderr).not.toContain('other-team');
    });

    it("names the linked project's team in the inspect command of an accepted scan, as JSON", async () => {
      useTeamScope();
      useWebProject();
      await useLinkedProjectOfAnotherTeam();
      useDeepScan('');
      client.setArgv('security', 'scans', '--no-wait', '--json');

      expect(await security(client)).toEqual(0);
      const { next } = JSON.parse(client.stdout.getFullOutput());
      expect(next[0].command).toContain(
        `security scans inspect ${SCAN_ID} --scope linked-team`
      );
    });

    it('finds the linked project without running a JS/TS config of the checkout', async () => {
      useTeamScope();
      useWebProject();
      // The directory is a service of a repository whose config is `vercel.ts`.
      const root = client.cwd;
      const marker = join(root, 'config-ran');
      await ensureDir(join(root, '.git'));
      await outputFile(
        join(root, 'vercel.ts'),
        `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(marker)}, '');
export default { experimentalServices: { web: { entrypoint: 'web' } } };
`
      );
      await ensureDir(join(root, 'web'));
      client.cwd = join(root, 'web');
      await useLinkedWebProject();
      const requests = useDeepScan('');
      useScan(buildScan());
      client.setArgv('security', 'scans');

      expect(await security(client)).toEqual(0);
      expect(requests).toHaveLength(1);
      expect(await pathExists(marker)).toEqual(false);
    });

    it('starts no Git process when discovering a link in an unlinked checkout', async () => {
      useTeamScope();
      await ensureDir(join(client.cwd, '.git'));
      client.setArgv('security', 'scans', '--json');

      expect(await security(client)).toEqual(2);
      expect(gitStarts()).toEqual([]);
      expect(jsonError()).toMatchObject({ reason: 'missing_arguments' });
    });

    it('fails when the linked project is not connected to a GitHub repository', async () => {
      useTeamScope();
      useWebProject(null);
      await useLinkedWebProject();
      const requests = useDeepScan('');
      client.setArgv('security', 'scans');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(requests).toHaveLength(0);
      expect(client.stderr.getFullOutput()).toContain(
        "Can't prepare a deep scan of project web-app. It isn't connected to a GitHub repository."
      );
    });

    it('requires a project or a repository when the directory is linked to none', async () => {
      useTeamScope();
      const requests = useDeepScan('');
      client.setArgv('security', 'scans', 'prepare', '--json');

      const exitCode = await security(client);

      expect(exitCode).toEqual(2);
      expect(requests).toHaveLength(0);
      const error = jsonError();
      expect(error).toMatchObject({
        status: 'action_required',
        reason: 'missing_arguments',
        message:
          "Can't prepare a deep scan without a project or a repository. This directory isn't linked to a project.",
      });
      expect(error.next[0].command).toContain(
        'security scans prepare --project <PROJECT>'
      );
    });

    it.each([
      [
        ['--project', 'web-app', '--repository', 'acme/app'],
        "Can't use --project with --repository.",
      ],
      [['--repository', 'acme'], '--repository must be <owner>/<repo>.'],
      [
        ['--project', 'web-app', '--timeout', '10s', '--no-wait'],
        "Can't use --timeout with --no-wait.",
      ],
      [
        ['--project', 'web-app', '--timeout', '60'],
        'Invalid --timeout "60". Use a duration with a unit, such as 30s or 2m.',
      ],
      [
        ['web-app'],
        'Prepare takes no arguments. Pass the project to scan with --project, or a whole GitHub repository with --repository.',
      ],
    ])('rejects %j before any request', async (args, message) => {
      useTeamScope();
      const requests = useDeepScan('');
      client.setArgv('security', 'scans', 'prepare', ...args, '--json');

      const exitCode = await security(client);

      expect(exitCode).toEqual(2);
      expect(requests).toHaveLength(0);
      expect(client.stdout.getFullOutput()).toEqual('');
      expect(jsonError()).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message,
      });
    });

    it('rejects an unknown option as a usage error', async () => {
      useTeamScope();
      const requests = useDeepScan('');
      client.setArgv('security', 'scans', 'prepare', '--branch', 'main');

      expect(await security(client)).toEqual(2);
      expect(requests).toHaveLength(0);
    });

    it('reports every problem with the options at once, and points to help', async () => {
      useTeamScope();
      const requests = useDeepScan('');
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        '--repository',
        'app',
        '--timeout',
        '60'
      );

      expect(await security(client)).toEqual(2);
      expect(requests).toHaveLength(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain("Can't use --project with --repository.");
      expect(stderr).toContain('--repository must be <owner>/<repo>.');
      expect(stderr).toContain('Invalid --timeout "60".');
      expect(stderr).toContain('See all options:');
      expect(stderr).toContain('vercel security scans prepare --help');
    });

    it('lists every problem in the JSON error document', async () => {
      useTeamScope();
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--repository',
        'app',
        '--timeout',
        '60',
        '--json'
      );

      expect(await security(client)).toEqual(2);
      const error = jsonError();
      expect(error.message).toEqual('--repository must be <owner>/<repo>.');
      expect(error.data.issues).toEqual([
        '--repository must be <owner>/<repo>.',
        expect.stringContaining('Invalid --timeout "60".'),
      ]);
      expect(error.next[0].argv).toEqual([
        'vercel',
        'security',
        'scans',
        'prepare',
        '--help',
      ]);
    });

    it.each([
      ['web-app', 1],
      ['prj_web', 0],
    ])('rejects --project %s when VERCEL_PROJECT_ID names another project', async (project, lookups) => {
      useTeamScope();
      let projectRequests = 0;
      client.scenario.get('/v9/projects/:idOrName', (_req, res) => {
        projectRequests++;
        res.json({ id: 'prj_web', name: 'web-app', accountId: 'team_dummy' });
      });
      const requests = useDeepScan('');
      vi.stubEnv('VERCEL_PROJECT_ID', 'prj_pinned');
      client.setArgv('security', 'scans', 'prepare', '--project', project);

      expect(await security(client)).toEqual(2);
      // An ID is compared before any request, and a name once it is found.
      expect(projectRequests).toEqual(lookups);
      expect(requests).toHaveLength(0);
      expect(client.stderr.getFullOutput()).toContain(
        `Can't use --project with VERCEL_PROJECT_ID. --project is "${project}" and VERCEL_PROJECT_ID is "prj_pinned". Remove one of them.`
      );
    });

    it("fails when the project doesn't exist, without preparing a scan", async () => {
      useTeamScope();
      useWebProject();
      const requests = useDeepScan('');
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'missing',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(requests).toHaveLength(0);
      expect(jsonError()).toMatchObject({
        reason: 'project_not_found',
        message: expect.stringContaining("Couldn't find project missing in"),
      });
    });

    it.each([
      [undefined],
      [{ type: 'gitlab', org: 'acme', repo: 'app' }],
    ])('fails when the project is not connected to a GitHub repository (link: %j)', async link => {
      useTeamScope();
      useWebProject(link ?? null);
      const requests = useDeepScan('');
      client.setArgv('security', 'scans', 'prepare', '--project', 'web-app');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(requests).toHaveLength(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "Can't prepare a deep scan of project web-app. It isn't connected to a GitHub repository."
      );
      expect(stderr).toContain('/web-app/settings/git');
    });

    it('names who can prepare deep scans when the request is denied', async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('', 403);
      client.setArgv('security', 'scans', 'prepare', '--project', 'web-app');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "You can't prepare a deep scan of project web-app in"
      );
      expect(stderr).toContain(
        'Only team owners and members can prepare deep scans.'
      );
    });

    it("says what to check when a repository can't be scanned", async () => {
      useTeamScope();
      useDeepScan('', 404);
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--repository',
        'acme/app',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      const error = jsonError();
      expect(error.reason).toEqual('not_found');
      expect(error.message).toContain(
        "Couldn't prepare a deep scan of repository acme/app in"
      );
      expect(error.message).toContain(
        'the Vercel GitHub App can read the repository'
      );
    });

    it('says when a deep scan of the same project is already running', async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('', 409, 'A deep scan of the same target is already running');
      client.setArgv('security', 'scans', 'prepare', '--project', 'web-app');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "Can't prepare a deep scan of project web-app. A deep scan of it is already running."
      );
      expect(stderr).toMatch(/https:\/\/vercel\.com\/.+\/~\/security\/scans\n/);
    });

    it("sends the request once, and can't confirm the outcome of a server error", async () => {
      useTeamScope();
      useWebProject();
      const requests = useDeepScan('', 500);
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(requests).toHaveLength(1);
      expect(jsonError()).toMatchObject({
        reason: 'unknown_outcome',
        retryable: false,
        data: { remote: 'unknown' },
      });
    });

    it('keeps the receipt and prints the scan ID on stdout without a terminal to prompt on', async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('');
      useScan(buildScan());
      client.nonInteractive = true;
      client.setArgv('security', 'scans', 'prepare', '--project', 'web-app');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(client.stdout.getFullOutput()).toEqual(`${SCAN_ID}\n`);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(`✓ ${'Prepared'.padEnd(16)}${SCAN_ID}\n`);
      expect(stderr).toContain(`security scans start ${SCAN_ID}`);
    });

    it('reports a failure in human copy without a terminal to prompt on, unless --json asks for a document', async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('', 409, 'A deep scan of the same target is already running');
      client.nonInteractive = true;
      client.setArgv('security', 'scans', 'prepare', '--project', 'web-app');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(client.stdout.getFullOutput()).toEqual('');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "Can't prepare a deep scan of project web-app. A deep scan of it is already running."
      );
      expect(stderr).not.toContain('"status"');
    });

    it('requires a team', async () => {
      useUser();
      const requests = useDeepScan('');
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        '--json'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(requests).toHaveLength(0);
      expect(jsonError()).toMatchObject({
        reason: 'missing_scope',
        message: 'Security Review scans belong to a team.',
      });
    });
  });

  describe('start', () => {
    it('starts a prepared deep scan and says how to follow it', async () => {
      useTeamScope();
      const queries = useScan(
        buildScan({ repository: 'acme/app' }),
        buildScan({
          repository: 'acme/app',
          status: 'running',
          billedUsd: '1.25',
        })
      );
      const requests = useDeepScan('/start');
      client.setArgv('security', 'scans', 'start', SCAN_ID);

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      // Read before the start to check it can start, and after it for the result.
      expect(queries).toEqual([
        { teamId: 'team_dummy', scanId: SCAN_ID, limit: '1' },
        { teamId: 'team_dummy', scanId: SCAN_ID, limit: '1' },
      ]);
      expect(requests).toEqual([
        { query: { teamId: 'team_dummy' }, body: { scanId: SCAN_ID } },
      ]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(`✓ ${'Started'.padEnd(16)}${SCAN_ID}\n`);
      expect(stderr).toMatch(/Cost\s+\$1\.25\n/);
      expect(stderr).not.toContain('Estimated Cost');
      expect(stderr).toMatch(/Status\s+Running\n/);
      expect(stderr).toMatch(/Reviews\s+0 of 42 finished\n/);
      expect(stderr).toContain(`security scans inspect ${SCAN_ID}`);
      expect(client.stdout.getFullOutput()).toEqual('');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:scans', value: 'scans' },
        { key: 'subcommand:start', value: 'start' },
        { key: 'argument:scan', value: '[REDACTED]' },
      ]);
    });

    it('returns the scan as it is after the start, and the started outcome, as JSON', async () => {
      useTeamScope();
      useScan(buildScan(), buildScan({ status: 'running' }));
      useDeepScan('/start');
      client.setArgv('security', 'scans', 'start', SCAN_ID, '--json');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.outcome).toEqual('started');
      expect(json.scan).toMatchObject({ scanId: SCAN_ID, status: 'running' });
      expect(json.next[0].command).toContain(
        `security scans inspect ${SCAN_ID}`
      );
      expect(client.stderr.getFullOutput()).toEqual('');
    });

    it("doesn't call a scan started while it still awaits its start", async () => {
      useTeamScope();
      useScan(buildScan());
      const requests = useDeepScan('/start');
      client.setArgv('security', 'scans', 'start', SCAN_ID);

      expect(await security(client)).toEqual(0);
      expect(requests).toHaveLength(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        `Start of scan ${SCAN_ID} accepted. It isn't running yet.`
      );
      expect(stderr).not.toContain('✓');
      expect(stderr).not.toContain('Started');
      expect(stderr).toContain(`security scans inspect ${SCAN_ID}`);
    });

    it.each([
      ['still awaits its start', buildScan(), { status: 'awaiting_start' }],
      ['cannot be read again', 500, { scanId: SCAN_ID }],
    ] as const)('reports the start as accepted when the scan %s', async (_, read, scan) => {
      useTeamScope();
      useScan(buildScan(), read);
      const requests = useDeepScan('/start');
      client.setArgv('security', 'scans', 'start', SCAN_ID, '--json');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(requests).toHaveLength(1);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.outcome).toEqual('accepted');
      expect(json.scan).toMatchObject(scan);
      expect(json.next[0].argv).toEqual([
        'vercel',
        'security',
        'scans',
        'inspect',
        SCAN_ID,
      ]);
      expect(client.stderr.getFullOutput()).toEqual('');
    });

    it('reports a running scan as unchanged without a request', async () => {
      useTeamScope();
      useScan(buildScan({ status: 'running' }));
      const requests = useDeepScan('/start');
      client.stdout.isTTY = false;
      client.setArgv('security', 'scans', 'start', SCAN_ID);

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(requests).toHaveLength(0);
      expect(client.stderr.getFullOutput()).toContain(
        `Scan ${SCAN_ID} is already running.`
      );
      expect(client.stdout.getFullOutput()).toEqual(`${SCAN_ID}\n`);
    });

    it('gives the inspect command with an unchanged scan as JSON', async () => {
      useTeamScope();
      useScan(buildScan({ status: 'running' }));
      client.setArgv('security', 'scans', 'start', SCAN_ID, '--json');

      expect(await security(client)).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.outcome).toEqual('unchanged');
      expect(json.next[0].argv).toEqual([
        'vercel',
        'security',
        'scans',
        'inspect',
        SCAN_ID,
      ]);
    });

    it.each([
      [{ status: 'preparing' }, "Its plan isn't ready yet."],
      [{ plannedReviewCount: 0 }, 'It has nothing to review.'],
      [{ status: 'completed' }, 'It already completed.'],
      [{ status: 'canceled' }, 'It was canceled.'],
      [
        { type: 'diff', status: 'completed' },
        "It's a diff scan, which runs when a change is pushed.",
      ],
    ] as [
      Partial<SecurityScan>,
      string,
    ][])("doesn't start a scan that is %j", async (overrides, cause) => {
      useTeamScope();
      useScan(buildScan({ ...PRIVATE_DETAILS, ...overrides }));
      const requests = useDeepScan('/start');
      client.setArgv('security', 'scans', 'start', SCAN_ID, '--json');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(requests).toHaveLength(0);
      const error = jsonError();
      expect(error).toMatchObject({
        reason: 'conflict',
        message: `Can't start scan ${SCAN_ID}. ${cause}`,
      });
      // The scan's record is one `inspect` away, not in the error.
      expect(error.data).toEqual({
        scanId: SCAN_ID,
        scanStatus: overrides.status ?? 'awaiting_start',
        remote: 'none',
      });
      expect(error.next[0].command).toContain(
        `security scans inspect ${SCAN_ID}`
      );
      expectNoScanDetails(client.stderr.getFullOutput());
    });

    it('fails when the team has no such scan, since a plan nobody starts expires', async () => {
      useTeamScope();
      useScan(undefined);
      const requests = useDeepScan('/start');
      client.setArgv('security', 'scans', 'start', SCAN_ID);

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(requests).toHaveLength(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(`Couldn't find scan ${SCAN_ID} in`);
      expect(stderr).toContain('expires after 30 minutes');
    });

    it('sends a team without usage-based billing to its billing settings', async () => {
      useTeamScope();
      useScan(buildScan());
      useDeepScan('/start', 402, {
        code: 'security_review_billing_enrollment_required',
        message:
          'Enable Vercel Agent usage billing before starting a deep scan.',
      });
      client.setArgv('security', 'scans', 'start', SCAN_ID, '--json');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      const error = jsonError();
      expect(error).toMatchObject({
        status: 'action_required',
        reason: 'payment_required',
        userActionRequired: true,
        data: { scanId: SCAN_ID, remote: 'none' },
      });
      expect(error.message).toContain(
        "Vercel Agent usage-based billing isn't enabled for"
      );
      expect(error.data.url).toMatch(
        /^https:\/\/vercel\.com\/.+\/~\/settings\/billing$/
      );
      expect(error.next[0].command).toContain(
        `security scans start ${SCAN_ID}`
      );
    });

    it('says a plan that can no longer be started expired or was overtaken', async () => {
      useTeamScope();
      useScan(buildScan());
      useDeepScan('/start', 409, 'The scan cannot be started');
      client.setArgv('security', 'scans', 'start', SCAN_ID);

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        `Can't start scan ${SCAN_ID}. It no longer awaits its start, or another deep scan of the same project or repository started since it was prepared.`
      );
    });

    it('says the scan did not start when billing could not be verified', async () => {
      useTeamScope();
      useScan(buildScan());
      const requests = useDeepScan('/start', 503, {
        code: 'security_review_billing_status_unavailable',
        message: 'Could not verify Vercel Agent usage billing. Try again.',
      });
      client.setArgv('security', 'scans', 'start', SCAN_ID, '--json');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(requests).toHaveLength(1);
      expect(jsonError()).toMatchObject({
        reason: 'api_error',
        retryable: true,
        data: { scanId: SCAN_ID, remote: 'none' },
      });
    });

    it("sends the request once, and can't confirm the outcome of a server error", async () => {
      useTeamScope();
      useScan(buildScan());
      const requests = useDeepScan('/start', 500);
      client.setArgv('security', 'scans', 'start', SCAN_ID, '--json');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(requests).toHaveLength(1);
      const error = jsonError();
      expect(error).toMatchObject({
        reason: 'unknown_outcome',
        retryable: false,
        data: { scanId: SCAN_ID, remote: 'unknown' },
      });
      expect(error.next[0].command).toContain(
        `security scans inspect ${SCAN_ID}`
      );
    });

    it('names who can start deep scans when the start is denied', async () => {
      useTeamScope();
      useScan(buildScan());
      useDeepScan('/start', 403);
      client.setArgv('security', 'scans', 'start', SCAN_ID);

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      const stderr = client.stderr.getFullOutput();
      // Members can prepare a scan, and only owners can start one.
      expect(stderr).toContain('Only team owners can start deep scans.');
      expect(stderr).not.toContain('members');
    });

    describe('without a scan ID', () => {
      const OTHER_ID = '01K6A000000000000000000010';

      it('finds the scan prepared for the linked project, shows it, and starts it once confirmed', async () => {
        useTeamScope();
        useWebProject();
        await useLinkedWebProject();
        const { lists } = useScans(
          [buildScan()],
          buildScan({ status: 'running' })
        );
        const prepares = useDeepScan('');
        const starts = useDeepScan('/start');
        vi.stubEnv('CI', '');
        client.setArgv('security', 'scan', 'start');

        const exitCodePromise = security(client);
        await expect(client.stderr).toOutput(`Start scan ${SCAN_ID}?`);
        // Nothing starts before the answer.
        expect(starts).toHaveLength(0);
        client.stdin.write('y\n');

        expect(await exitCodePromise).toEqual(0);
        expect(lists).toEqual([UNSTARTED_QUERY]);
        expect(prepares).toHaveLength(0);
        expect(starts).toEqual([
          { query: { teamId: 'team_dummy' }, body: { scanId: SCAN_ID } },
        ]);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain('Found a prepared scan of project web-app');
        expect(stderr).toContain(`  ${'Scan ID'.padEnd(16)}${SCAN_ID}\n`);
        expect(stderr).toMatch(/Repository\s+acme\/app\n/);
        expect(stderr).toMatch(/Reviews\s+42\n/);
        expect(stderr).toMatch(/Estimated Cost\s+\$16\.80\n/);
        // What starting costs is said before the question.
        expect(stderr.indexOf('bills its reviews')).toBeLessThan(
          stderr.indexOf('Start scan')
        );
        expect(stderr).toContain(`✓ ${'Started'.padEnd(16)}${SCAN_ID}\n`);
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          { key: 'subcommand:scans', value: 'scan' },
          { key: 'subcommand:start', value: 'start' },
        ]);
      });

      it("starts the scan in the linked project's team, and names it in the inspect command, when the command runs in another team", async () => {
        useTeamScope();
        useWebProject();
        await useLinkedProjectOfAnotherTeam();
        const { lists } = useScans(
          [buildScan()],
          buildScan({ status: 'running' })
        );
        const starts = useDeepScan('/start');
        vi.stubEnv('CI', '');
        client.setArgv('security', 'scans', 'start');

        const exitCodePromise = security(client);
        await expect(client.stderr).toOutput(`Start scan ${SCAN_ID}?`);
        client.stdin.write('y\n');

        expect(await exitCodePromise).toEqual(0);
        expect(lists).toEqual([{ ...UNSTARTED_QUERY, teamId: 'team_linked' }]);
        expect(starts).toEqual([
          { query: { teamId: 'team_linked' }, body: { scanId: SCAN_ID } },
        ]);
        expect(client.stderr.getFullOutput()).toContain(
          `security scans inspect ${SCAN_ID} --scope linked-team`
        );
      });

      it("doesn't start the scan when the answer is no", async () => {
        useTeamScope();
        useWebProject();
        await useLinkedWebProject();
        useScans([buildScan()]);
        const starts = useDeepScan('/start');
        vi.stubEnv('CI', '');
        client.setArgv('security', 'scans', 'start');

        const exitCodePromise = security(client);
        await expect(client.stderr).toOutput(`Start scan ${SCAN_ID}?`);
        client.stdin.write('n\n');

        expect(await exitCodePromise).toEqual(130);
        expect(starts).toHaveLength(0);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          `Canceled. Scan ${SCAN_ID} wasn't started, and stays prepared until it expires.`
        );
        expect(stderr).not.toContain('✓');
      });

      it('prepares a scan when none is prepared, then asks before it starts it', async () => {
        useTeamScope();
        useWebProject();
        await useLinkedWebProject();
        // A scan of the whole repository names no project: it isn't this project's.
        const { lists } = useScans(
          [buildScan({ scanId: OTHER_ID, projects: [] })],
          buildScan({ status: 'preparing' }),
          buildScan(),
          buildScan({ status: 'running' })
        );
        const prepares = useDeepScan('');
        const starts = useDeepScan('/start');
        vi.stubEnv('CI', '');
        client.setArgv('security', 'scans', 'start');

        const exitCodePromise = security(client);
        await expect(client.stderr).toOutput(`Start scan ${SCAN_ID}?`);
        expect(starts).toHaveLength(0);
        client.stdin.write('y\n');

        expect(await exitCodePromise).toEqual(0);
        expect(lists).toEqual([UNSTARTED_QUERY]);
        expect(prepares.map(request => request.body)).toEqual([
          {
            projectId: 'prj_web',
            skipCache: false,
          },
        ]);
        expect(starts.map(request => request.body)).toEqual([
          { scanId: SCAN_ID },
        ]);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          'No scan of project web-app is prepared. Preparing one.'
        );
        expect(stderr).toContain(`✓ ${'Prepared'.padEnd(16)}${SCAN_ID}\n`);
        expect(stderr).toMatch(/Estimated Cost\s+\$16\.80\n/);
        expect(stderr).toContain(`✓ ${'Started'.padEnd(16)}${SCAN_ID}\n`);
      });

      it('waits for a scan that is still preparing instead of preparing another', async () => {
        useTeamScope();
        useWebProject();
        await useLinkedWebProject();
        useScans(
          [buildScan({ status: 'preparing', plannedReviewCount: null })],
          buildScan(),
          buildScan({ status: 'running' })
        );
        const prepares = useDeepScan('');
        const starts = useDeepScan('/start');
        vi.stubEnv('CI', '');
        client.setArgv('security', 'scans', 'start');

        const exitCodePromise = security(client);
        await expect(client.stderr).toOutput(`Start scan ${SCAN_ID}?`);
        client.stdin.write('y\n');

        expect(await exitCodePromise).toEqual(0);
        expect(prepares).toHaveLength(0);
        expect(starts.map(request => request.body)).toEqual([
          { scanId: SCAN_ID },
        ]);
      });

      it('asks nothing when the scan it prepares has nothing to review', async () => {
        useTeamScope();
        useWebProject();
        await useLinkedWebProject();
        useScans([], buildScan({ plannedReviewCount: 0 }));
        useDeepScan('');
        const starts = useDeepScan('/start');
        vi.stubEnv('CI', '');
        client.setArgv('security', 'scans', 'start');

        const exitCode = await security(client);

        expect(exitCode).toEqual(0);
        expect(starts).toHaveLength(0);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain('Nothing to review in project web-app.');
        expect(stderr).toContain('security scans prepare --skip-cache');
        expect(stderr).not.toContain('Start scan');
      });

      it("ignores a prepared scan whose ID doesn't read as one, and prepares another", async () => {
        useTeamScope();
        useWebProject();
        await useLinkedWebProject();
        // The ID would go into a question and the commands this prints.
        useScans(
          [buildScan({ scanId: 'scan; rm -rf ~' })],
          buildScan({ plannedReviewCount: 0 })
        );
        const prepares = useDeepScan('');
        vi.stubEnv('CI', '');
        client.setArgv('security', 'scans', 'start');

        expect(await security(client)).toEqual(0);
        expect(prepares).toHaveLength(1);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain('No scan of project web-app is prepared.');
        expect(stderr).not.toContain('rm -rf');
      });

      it('waits for the plan no longer than --timeout', async () => {
        useTeamScope();
        useWebProject();
        await useLinkedWebProject();
        useScans(
          [buildScan({ status: 'preparing' })],
          buildScan({ status: 'preparing' })
        );
        const starts = useDeepScan('/start');
        vi.stubEnv('CI', '');
        client.setArgv('security', 'scans', 'start', '--timeout', '1ms');

        expect(await security(client)).toEqual(1);
        expect(starts).toHaveLength(0);
        expect(client.stderr.getFullOutput()).toContain(
          'Waiting timed out after 1ms'
        );
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          { key: 'subcommand:scans', value: 'scans' },
          { key: 'subcommand:start', value: 'start' },
          { key: 'option:timeout', value: '[TIME]' },
        ]);
      });

      it('asks which scan to start when several are prepared, and starts the one chosen', async () => {
        useTeamScope();
        useWebProject();
        await useLinkedWebProject();
        useScans(
          [
            buildScan(),
            buildScan({
              scanId: OTHER_ID,
              estimatedUsd: '33.60',
              skipCache: true,
            }),
          ],
          buildScan({ scanId: OTHER_ID, status: 'running' })
        );
        const starts = useDeepScan('/start');
        vi.stubEnv('CI', '');
        client.setArgv('security', 'scans', 'start');

        const exitCodePromise = security(client);
        await expect(client.stderr).toOutput('Which scan?');
        client.stdin.write('\x1B[B');
        client.stdin.write('\r');

        expect(await exitCodePromise).toEqual(0);
        expect(starts.map(request => request.body)).toEqual([
          { scanId: OTHER_ID },
        ]);
        const stderr = client.stderr.getFullOutput();
        // Each choice shows what tells the scans apart, on one line.
        expect(stderr).toContain(`${OTHER_ID}  $33.60  cache skipped`);
        // The choice names the scan, so nothing else is asked.
        expect(stderr).not.toContain('Start scan');
      });

      it('finds the scan prepared for the project that --project names', async () => {
        useTeamScope();
        useWebProject();
        const { lists } = useScans([buildScan()]);
        const starts = useDeepScan('/start');
        vi.stubEnv('CI', '');
        client.setArgv('security', 'scans', 'start', '--project', 'web-app');

        const exitCodePromise = security(client);
        await expect(client.stderr).toOutput(`Start scan ${SCAN_ID}?`);
        client.stdin.write('y\n');

        expect(await exitCodePromise).toEqual(0);
        expect(lists).toEqual([UNSTARTED_QUERY]);
        expect(starts).toHaveLength(1);
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          { key: 'subcommand:scans', value: 'scans' },
          { key: 'subcommand:start', value: 'start' },
          { key: 'option:project', value: '[REDACTED]' },
        ]);
      });

      it('needs a scan ID or a project when the directory is linked to none', async () => {
        useTeamScope();
        const { lists } = useScans([buildScan()]);
        vi.stubEnv('CI', '');
        client.setArgv('security', 'scans', 'start');

        const exitCode = await security(client);

        expect(exitCode).toEqual(2);
        expect(lists).toHaveLength(0);
        expect(client.stderr.getFullOutput()).toContain(
          "Can't start a scan without its ID or a project. This directory isn't linked to a project."
        );
      });

      it('needs the scan ID with --json, and makes no request', async () => {
        useTeamScope();
        useWebProject();
        await useLinkedWebProject();
        const { lists, queries } = useScans([buildScan()]);
        const starts = useDeepScan('/start');
        client.setArgv('security', 'scans', 'start', '--json');

        const exitCode = await security(client);

        expect(exitCode).toEqual(2);
        expect(lists).toHaveLength(0);
        expect(queries).toHaveLength(0);
        expect(starts).toHaveLength(0);
        expect(client.stdout.getFullOutput()).toEqual('');
        const error = jsonError();
        expect(error).toMatchObject({
          status: 'action_required',
          reason: 'missing_arguments',
          message: "Can't start a scan without its ID in non-interactive mode.",
        });
        expect(error.next[0].command).toContain('security scans start <SCAN>');
      });

      it("needs the scan ID without a terminal to ask on, and doesn't prompt", async () => {
        useTeamScope();
        useWebProject();
        await useLinkedWebProject();
        const { lists } = useScans([buildScan()]);
        const starts = useDeepScan('/start');
        client.stderr.isTTY = false;
        vi.stubEnv('CI', '');
        client.setArgv('security', 'scans', 'start');

        const exitCode = await security(client);

        expect(exitCode).toEqual(2);
        expect(lists).toHaveLength(0);
        expect(starts).toHaveLength(0);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          "Can't start a scan without its ID in non-interactive mode."
        );
        expect(stderr).not.toContain('Start scan');
      });
    });

    it.each([
      [['not a scan']],
      [[SCAN_ID, 'extra']],
      [[SCAN_ID, '--project', 'web-app']],
      [[SCAN_ID, '--timeout', '30s']],
      [['--timeout', '30']],
    ])('rejects %j before any request', async args => {
      useTeamScope();
      const queries = useScan(buildScan());
      const requests = useDeepScan('/start');
      client.setArgv('security', 'scans', 'start', ...args, '--json');

      const exitCode = await security(client);

      expect(exitCode).toEqual(2);
      expect(queries).toHaveLength(0);
      expect(requests).toHaveLength(0);
      expect(jsonError()).toMatchObject({ reason: 'invalid_arguments' });
    });
  });

  describe('inspect', () => {
    it('shows a running scan with its progress and the vulnerabilities it found', async () => {
      useTeamScope();
      const queries = useScan(
        buildScan({
          status: 'running',
          repository: 'acme/app',
          branchRef: 'main',
          finishedReviewCount: 12,
          findingCount: 3,
          findingsBySeverity: { critical: 1, high: 2, medium: 0, low: 0 },
          projects: [{ id: 'prj_web', name: 'web\u001b[2J-app' }],
        })
      );
      client.setArgv('security', 'scans', 'inspect', SCAN_ID);

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      expect(queries).toEqual([
        { teamId: 'team_dummy', scanId: SCAN_ID, limit: '1' },
      ]);
      const stdout = client.stdout.getFullOutput();
      expect(stdout).toContain(`  ${'Scan ID'.padEnd(16)}${SCAN_ID}\n`);
      expect(stdout).toMatch(/Status\s+Running\n/);
      expect(stdout).toMatch(/Type\s+Deep scan\n/);
      expect(stdout).toMatch(/Project\s+web-app\n/);
      expect(stdout).not.toContain('\u001b[2J');
      expect(stdout).toMatch(/Branch\s+main\n/);
      expect(stdout).toMatch(/Reviews\s+12 of 42 finished\n/);
      expect(stdout).toMatch(/Vulnerabilities\s+3 \(1 critical, 2 high\)\n/);
      expect(client.stderr.getFullOutput()).not.toContain(
        'security scans start'
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:scans', value: 'scans' },
        { key: 'subcommand:inspect', value: 'inspect' },
        { key: 'argument:scan', value: '[REDACTED]' },
      ]);
    });

    it("shows a completed diff scan's type, cost, and that it found no vulnerabilities", async () => {
      useTeamScope();
      useScan(buildScan({ type: 'diff', status: 'completed', billedUsd: '0' }));
      client.setArgv('security', 'scans', 'inspect', SCAN_ID);

      expect(await security(client)).toEqual(0);
      const stdout = client.stdout.getFullOutput();
      expect(stdout).toMatch(/Type\s+Diff scan\n/);
      expect(stdout).toMatch(/Cost\s+\$0\.00\n/);
      expect(stdout).toMatch(/Vulnerabilities\s+None\n/);
      expect(stdout).not.toContain('Estimated Cost');
    });

    it("doesn't say a scan that didn't complete found no vulnerabilities", async () => {
      useTeamScope();
      useScan(buildScan({ status: 'failed' }));
      client.setArgv('security', 'scans', 'inspect', SCAN_ID);

      expect(await security(client)).toEqual(0);
      const stdout = client.stdout.getFullOutput();
      expect(stdout).not.toContain('Vulnerabilities');
      expect(stdout).not.toContain('Cost');
    });

    it('shows the vulnerabilities a canceled scan found before it ended', async () => {
      useTeamScope();
      useScan(
        buildScan({
          status: 'canceled',
          findingCount: 2,
          findingsBySeverity: { critical: 1, high: 1, medium: 0, low: 0 },
        })
      );
      client.setArgv('security', 'scans', 'inspect', SCAN_ID);

      expect(await security(client)).toEqual(0);
      expect(client.stdout.getFullOutput()).toMatch(
        /Vulnerabilities\s+2 \(1 critical, 1 high\)\n/
      );
    });

    it('gives the start command for a scan that awaits its start', async () => {
      useTeamScope();
      useScan(buildScan());
      client.setArgv('security', 'scans', 'inspect', SCAN_ID);

      expect(await security(client)).toEqual(0);
      expect(client.stdout.getFullOutput()).toMatch(
        /Estimated Cost\s+\$16\.80\n/
      );
      expect(client.stderr.getFullOutput()).toContain(
        `security scans start ${SCAN_ID}`
      );
    });

    it('returns the scan as JSON, with the start command while it awaits its start', async () => {
      useTeamScope();
      useScan(buildScan());
      client.setArgv('security', 'scans', 'inspect', SCAN_ID, '--json');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.scan).toEqual(buildScan());
      expect(json.next[0].command).toContain(`security scans start ${SCAN_ID}`);
      expect(client.stderr.getFullOutput()).toEqual('');
    });

    it('points to the vulnerabilities a scan found, in any status', async () => {
      useTeamScope();
      useScan(buildScan({ status: 'completed', findingCount: 3 }));
      client.setArgv('security', 'scans', 'inspect', SCAN_ID);

      expect(await security(client)).toEqual(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('List the vulnerabilities this scan found');
      expect(stderr).toContain(
        `security vulnerabilities list --scan ${SCAN_ID} --status all`
      );
      expect(stderr).not.toContain('`');
    });

    it('returns the findings command as JSON when the scan found vulnerabilities', async () => {
      useTeamScope();
      useScan(buildScan({ status: 'completed', findingCount: 2 }));
      client.setArgv('security', 'scans', 'inspect', SCAN_ID, '--json');

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.next).toEqual([
        expect.objectContaining({
          when: 'List the vulnerabilities this scan found',
        }),
      ]);
      expect(json.next[0].command).toContain(
        `security vulnerabilities list --scan ${SCAN_ID} --status all`
      );
      expect(client.stderr.getFullOutput()).toEqual('');
    });

    it("doesn't point to findings when a scan found none", async () => {
      useTeamScope();
      useScan(buildScan({ status: 'completed' }));
      client.setArgv('security', 'scans', 'inspect', SCAN_ID);

      expect(await security(client)).toEqual(0);
      expect(client.stderr.getFullOutput()).not.toContain(
        'security vulnerabilities list'
      );
    });

    it("doesn't return a findings command as JSON when a scan found none", async () => {
      useTeamScope();
      useScan(buildScan({ status: 'completed' }));
      client.setArgv('security', 'scans', 'inspect', SCAN_ID, '--json');

      expect(await security(client)).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json).not.toHaveProperty('next');
    });

    it('names the scan team in the findings command when the command runs in another team', async () => {
      useTeamScope();
      useScan(buildScan({ status: 'completed', findingCount: 1 }));
      client.setArgv(
        'security',
        'scans',
        'inspect',
        SCAN_ID,
        '--scope',
        'other-team'
      );

      expect(await security(client)).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        `security vulnerabilities list --scan ${SCAN_ID} --status all --scope other-team`
      );
    });

    it('fails when the team has no such scan', async () => {
      useTeamScope();
      useScan(undefined);
      client.setArgv('security', 'scans', 'inspect', SCAN_ID, '--json');

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(client.stdout.getFullOutput()).toEqual('');
      expect(jsonError()).toMatchObject({ reason: 'not_found' });
    });

    it("says when Security Review isn't enabled for the team", async () => {
      useTeamScope();
      client.scenario.get(SCANS_PATH, (_req, res) => {
        res.status(404).json({ error: 'Not found' });
      });
      client.setArgv('security', 'scans', 'inspect', SCAN_ID);

      const exitCode = await security(client);

      expect(exitCode).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        "Security Review isn't enabled for"
      );
    });
  });

  describe('cancel', () => {
    it('cancels a prepared scan, which deletes it, without asking', async () => {
      useTeamScope();
      const queries = useScan(buildScan());
      const requests = useDeepScan('/cancel');
      client.setArgv('security', 'scans', 'cancel', SCAN_ID);

      expect(await security(client)).toEqual(0);
      expect(requests).toEqual([
        { query: { teamId: 'team_dummy' }, body: { scanId: SCAN_ID } },
      ]);
      // The scan is gone, so it isn't read again.
      expect(queries).toHaveLength(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(`✓ ${'Canceled'.padEnd(16)}${SCAN_ID}\n`);
      expect(stderr).toContain(
        "It hadn't started, so it was deleted. Nothing was billed."
      );
      // Nothing is left to inspect.
      expect(stderr).not.toContain('security scans inspect');
      expect(client.stdout.getFullOutput()).toEqual('');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:scans', value: 'scans' },
        { key: 'subcommand:cancel', value: 'cancel' },
        { key: 'argument:scan', value: '[REDACTED]' },
      ]);
    });

    it('cancels a running scan, and says what stays and what is billed', async () => {
      useTeamScope();
      useScan(buildScan({ status: 'running' }));
      const requests = useDeepScan('/cancel');
      client.stdout.isTTY = false;
      client.setArgv('security', 'scan', 'cancel', SCAN_ID);

      expect(await security(client)).toEqual(0);
      expect(requests).toHaveLength(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(`✓ ${'Canceled'.padEnd(16)}${SCAN_ID}\n`);
      expect(stderr).toContain(
        'It stops before its next review. The reviews it already ran are billed, and the vulnerabilities it found stay.'
      );
      expect(stderr).toContain(`security scans inspect ${SCAN_ID}`);
      expect(client.stdout.getFullOutput()).toEqual(`${SCAN_ID}\n`);
    });

    it.each([
      [
        'a running scan as it is afterwards, with the inspect command',
        [buildScan({ status: 'running' }), buildScan({ status: 'canceled' })],
        { scanId: SCAN_ID, status: 'canceled' },
        ['inspect'],
      ],
      [
        'a prepared scan by its ID alone, since it is deleted',
        [buildScan()],
        { scanId: SCAN_ID },
        [],
      ],
    ] as const)('returns %s, as JSON', async (_, reads, scan, next) => {
      useTeamScope();
      useScan(...reads);
      useDeepScan('/cancel');
      client.setArgv('security', 'scans', 'cancel', SCAN_ID, '--json');

      expect(await security(client)).toEqual(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.outcome).toEqual('canceled');
      expect(json.scan).toEqual(expect.objectContaining(scan));
      expect(
        (json.next ?? []).map((step: { argv: string[] }) => step.argv[3])
      ).toEqual(next);
      expect(client.stderr.getFullOutput()).toEqual('');
    });

    it('reports a canceled scan as unchanged without a request', async () => {
      useTeamScope();
      useScan(buildScan({ status: 'canceled' }));
      const requests = useDeepScan('/cancel');
      client.setArgv('security', 'scans', 'cancel', SCAN_ID);

      expect(await security(client)).toEqual(0);
      expect(requests).toHaveLength(0);
      expect(client.stderr.getFullOutput()).toContain(
        `Scan ${SCAN_ID} is already canceled.`
      );
    });

    it.each([
      [{ status: 'completed' }, 'It already completed.'],
      [{ status: 'failed' }, 'It already failed.'],
      [
        { type: 'diff', status: 'running' },
        "It's a diff scan, which can't be canceled.",
      ],
    ] as [
      Partial<SecurityScan>,
      string,
    ][])("doesn't cancel a scan that is %j", async (overrides, cause) => {
      useTeamScope();
      useScan(buildScan({ ...PRIVATE_DETAILS, ...overrides }));
      const requests = useDeepScan('/cancel');
      client.setArgv('security', 'scans', 'cancel', SCAN_ID, '--json');

      expect(await security(client)).toEqual(1);
      expect(requests).toHaveLength(0);
      const error = jsonError();
      expect(error).toMatchObject({
        reason: 'conflict',
        message: `Can't cancel scan ${SCAN_ID}. ${cause}`,
      });
      expect(error.data).toEqual({
        scanId: SCAN_ID,
        scanStatus: overrides.status,
        remote: 'none',
      });
      expectNoScanDetails(client.stderr.getFullOutput());
    });

    it('fails when the team has no such scan', async () => {
      useTeamScope();
      useScan(undefined);
      const requests = useDeepScan('/cancel');
      client.setArgv('security', 'scans', 'cancel', SCAN_ID);

      expect(await security(client)).toEqual(1);
      expect(requests).toHaveLength(0);
      expect(client.stderr.getFullOutput()).toContain(
        `Couldn't find scan ${SCAN_ID} in`
      );
    });

    it('names who can cancel deep scans when the cancel is denied', async () => {
      useTeamScope();
      useScan(buildScan({ status: 'running' }));
      useDeepScan('/cancel', 403);
      client.setArgv('security', 'scans', 'cancel', SCAN_ID);

      expect(await security(client)).toEqual(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(`You can't cancel scan ${SCAN_ID} in`);
      expect(stderr).toContain(
        "Only team owners can cancel a deep scan that has started. Team owners and members can cancel one that hasn't."
      );
    });

    it('says a scan the API no longer cancels ended or expired', async () => {
      useTeamScope();
      useScan(buildScan());
      useDeepScan('/cancel', 409, 'The scan cannot be canceled');
      client.setArgv('security', 'scans', 'cancel', SCAN_ID, '--json');

      expect(await security(client)).toEqual(1);
      expect(jsonError()).toMatchObject({
        reason: 'conflict',
        message: `Can't cancel scan ${SCAN_ID}. It already ended, or it expired before it started.`,
        data: { scanId: SCAN_ID, remote: 'none' },
      });
    });

    it("sends the request once, and can't confirm the outcome of a server error", async () => {
      useTeamScope();
      useScan(buildScan({ status: 'running' }));
      const requests = useDeepScan('/cancel', 500);
      client.setArgv('security', 'scans', 'cancel', SCAN_ID, '--json');

      expect(await security(client)).toEqual(1);
      expect(requests).toHaveLength(1);
      const error = jsonError();
      expect(error).toMatchObject({
        reason: 'unknown_outcome',
        retryable: false,
        data: { scanId: SCAN_ID, remote: 'unknown' },
      });
      expect(error.next[0].argv).toEqual([
        'vercel',
        'security',
        'scans',
        'inspect',
        SCAN_ID,
      ]);
    });

    it.each([
      [[]],
      [['not a scan']],
      [[SCAN_ID, 'extra']],
    ])('rejects %j before any request', async args => {
      useTeamScope();
      const queries = useScan(buildScan());
      const requests = useDeepScan('/cancel');
      client.setArgv('security', 'scans', 'cancel', ...args, '--json');

      expect(await security(client)).toEqual(2);
      expect(queries).toHaveLength(0);
      expect(requests).toHaveLength(0);
      expect(jsonError()).toMatchObject({ reason: 'invalid_arguments' });
    });
  });

  describe('--debug', () => {
    /** The request lines of `--debug` output, such as `#2 → GET https://…`. */
    function requestLines() {
      return client.stderr
        .getFullOutput()
        .split('\n')
        .filter(line => line.includes(' → '));
    }

    /**
     * The request lines of the Security Review API. Resolving the team makes
     * requests of its own, as every team command does, and those name the team.
     */
    function securityReviewLines() {
      return requestLines().filter(line => line.includes(API_PATH));
    }

    it('logs a prepare without the team, the scan, or the project in its request URLs', async () => {
      useTeamScope();
      useWebProject();
      useDeepScan('');
      useScan(buildScan());
      client.setArgv(
        'security',
        'scans',
        'prepare',
        '--project',
        'web-app',
        '--json',
        '--debug'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      const lines = requestLines().join('\n');
      // Each request is still logged, by its path.
      expect(lines).toContain(`POST ${API_URL}/security-reviews/deep-scan\n`);
      expect(lines).toMatch(
        new RegExp(`GET ${API_URL}/v1/security-scans(\\n|$)`)
      );
      // The Security Review requests carry the team and the scan in their
      // query, and the project lookup carries the project in its path.
      expect(securityReviewLines().join('\n')).not.toContain('?');
      expect(lines).not.toContain(SCAN_ID);
      expect(lines).not.toContain('web-app');
      // The result on stdout is whole.
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        outcome: 'prepared',
        scan: { scanId: SCAN_ID, projects: [{ name: 'web-app' }] },
      });
    });

    it.each([
      'start',
      'inspect',
    ])('logs %s without the team or the scan in its request URLs', async command => {
      useTeamScope();
      useScan(buildScan());
      useDeepScan('/start');
      client.setArgv(
        'security',
        'scans',
        command,
        SCAN_ID,
        '--json',
        '--debug'
      );

      const exitCode = await security(client);

      expect(exitCode).toEqual(0);
      const lines = requestLines().join('\n');
      expect(lines).toContain(`GET ${API_URL}/v1/security-scans`);
      expect(securityReviewLines().join('\n')).not.toContain('?');
      expect(lines).not.toContain(SCAN_ID);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        scan: { scanId: SCAN_ID },
      });
    });
  });

  it('rejects a command the group does not have', async () => {
    useTeamScope();
    client.setArgv('security', 'scans', 'list', '--json');

    const exitCode = await security(client);

    expect(exitCode).toEqual(2);
    expect(jsonError()).toMatchObject({
      reason: 'unknown_command',
      message: 'Unknown command list for vercel security scans.',
    });
  });

  it('answers --help for the group and its commands from the metadata', () => {
    expect(printCommandHelp(client, 'security', ['scans', '--help'])).toEqual(
      0
    );
    const groupHelp = client.stdout.getFullOutput();
    for (const verb of ['prepare', 'start', 'inspect', 'cancel']) {
      expect(groupHelp).toContain(verb);
    }
    // The command the group runs without one is marked.
    expect(groupHelp).toMatch(/prepare.*\(default\)/);

    client.reset();
    expect(
      printCommandHelp(client, 'security', ['scans', 'prepare', '--help'])
    ).toEqual(0);
    const prepareHelp = client.stdout.getFullOutput();
    for (const option of [
      '--project',
      '--repository',
      '--skip-cache',
      '--no-wait',
      '--timeout',
      '--json',
    ]) {
      expect(prepareHelp).toContain(option);
    }
    // The model is the API's to pick.
    expect(prepareHelp).not.toContain('--model');
    expect(prepareHelp).toContain('(default: linked project)');
  });
});
