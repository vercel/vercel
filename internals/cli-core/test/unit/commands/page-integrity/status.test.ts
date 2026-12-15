import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { help, type Command } from '../../../../src/commands/help';
import pageIntegrity from '../../../../src/commands/page-integrity';
import { pageIntegrityCommand } from '../../../../src/commands/page-integrity/command';
import * as pageIntegrityApi from '../../../../src/util/page-integrity/api';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

const base = '/v1/security/page-integrity';
const target = { teamId: 'team_dummy', projectId: 'schedules-test-project' };
const path = { match: 'equals', value: '/checkout' };
const warning = {
  type: 'strict_dynamic_detected',
  reason: 'strict_dynamic',
  directive: 'script-src',
  observationCount: 3,
  firstSeen: 1_700_000_000_000,
  lastSeen: 1_700_000_100_000,
  samplePath: '/checkout',
  sampleDeploymentId: 'dpl_123',
};

type Result = { code: number | void; stdout: string; stderr: string };
let config: Record<string, unknown>;
let pending: Record<string, number>;
let resourceQueries: Record<string, unknown>[];
let resourcesStatus: number;

async function run(...args: string[]): Promise<Result> {
  const stdoutStart = client.stdout.getFullOutput().length;
  const stderrStart = client.stderr.getFullOutput().length;
  client.setArgv('page-integrity', ...args);
  const code = await pageIntegrity(client);
  return {
    code,
    stdout: stripVTControlCharacters(
      client.stdout.getFullOutput().slice(stdoutStart)
    ),
    stderr: stripVTControlCharacters(
      client.stderr.getFullOutput().slice(stderrStart)
    ),
  };
}

describe('page-integrity status', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('VERCEL_ORG_ID', undefined);
    vi.stubEnv('VERCEL_PROJECT_ID', undefined);
    client.stdout.isTTY = true;
    config = {
      enabled: true,
      mode: 'enforce',
      enforcementScope: 'preview',
      enforcePercentage: 50,
      enabledForPaths: [path, path, path],
      newResourceBlockingPolicy: 'allow',
      notifications: {
        enabled: true,
        autosubscribeOwners: true,
        userPreferences: [],
      },
      enforcementWarnings: [warning],
    };
    pending = { script: 4, header: 1, connectSrc: 7 };
    resourceQueries = [];
    resourcesStatus = 200;
    useUser();
    useTeams(target.teamId);
    useProject({
      ...defaultProject,
      id: target.projectId,
      name: 'schedules-test',
      accountId: target.teamId,
    });
    client.cwd = setupUnitFixture('commands/schedules');
    client.scenario.get(`${base}/config`, (_req, res) => {
      res.json(config);
    });
    client.scenario.get(`${base}/resources`, (req, res) => {
      resourceQueries.push({ ...req.query });
      res.status(resourcesStatus).json({
        items: [],
        pagination: { next: null, total: pending[req.query.kind as string] },
      });
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('shows the status bar, pending counts, warning, and next step', async () => {
    const result = await run('status');
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`  Monitoring      3 paths
  Blocking        50% non-production
  New Resources   Allowed until reviewed
  Notifications   Enabled

  Needs Review
  Scripts         4
  Headers         1
  Connections     7
`);
    expect(result.stderr).toMatch(/Project {9}.+\/schedules-test\n/);
    expect(result.stderr).toContain(
      "! Some pages send 'strict-dynamic' in script-src, so browsers ignore approved hosts there. Remove it from your Content-Security-Policy.\n"
    );
    expect(result.stderr).toContain(
      '  Review pending scripts:\n    vercel page-integrity scripts list --status pending\n'
    );
  });

  it('shows progress while it fetches, except with --json', async () => {
    const human = await run('status');
    expect(human.stderr).toContain('Fetching Page Integrity status…');
    const json = await run('status', '--json');
    expect(json.stderr).not.toContain('Fetching Page Integrity status');
  });

  it('runs status when no command is given', async () => {
    const bare = await run();
    const explicit = await run('status');
    expect(bare.code).toBe(0);
    expect(bare.stdout).toBe(explicit.stdout);
    expect(bare.stderr).toBe(explicit.stderr);
  });

  it('runs status when only flags are given', async () => {
    const result = await run('-p', 'schedules-test', '--json');
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).needsReview).toEqual({
      scripts: 4,
      headers: 1,
      connections: 7,
    });
  });

  it('points to the first kind with pending items', async () => {
    pending = { script: 0, header: 2, connectSrc: 1 };
    const result = await run('status');
    expect(result.stderr).toContain(
      'Review pending connections:\n    vercel page-integrity connections list --status pending'
    );
  });

  it('skips the next step when nothing needs review', async () => {
    pending = { script: 0, header: 0, connectSrc: 0 };
    const result = await run('status');
    expect(result.stderr).not.toContain('Review');
  });

  it('skips the counts when Page Integrity is turned off', async () => {
    config = { ...config, enabled: false };
    const result = await run('status');
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`  Monitoring      Disabled
  Blocking        Disabled
  New Resources   Allowed (blocking is disabled)
  Notifications   Disabled
`);
    expect(result.stderr).not.toContain('strict-dynamic');
    expect(resourceQueries).toEqual([]);
  });

  it('prints status as JSON', async () => {
    const result = await run('status', '--json');
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      configuration: {
        monitoring: { enabled: true, paths: [path, path, path] },
        blocking: { enabled: true, percentage: 50, scope: 'preview' },
      },
      newResourceBlockingPolicy: 'allow',
      notifications: { enabled: true },
      needsReview: { scripts: 4, headers: 1, connections: 7 },
      enforcementWarnings: [warning],
      warnings: [
        {
          reason: 'strict_dynamic',
          message: expect.stringMatching(/^Some pages send 'strict-dynamic'/),
        },
      ],
    });
  });

  it('rejects positional arguments', async () => {
    const result = await run('status', 'extra', '--json');
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      reason: 'invalid_arguments',
      next: [{ command: 'vercel page-integrity status --help' }],
    });
  });

  it('still shows the status when the counts fail', async () => {
    resourcesStatus = 429;
    const human = await run('status');
    expect(human.code).toBe(0);
    expect(human.stdout).toContain('  Notifications   Enabled\n');
    expect(human.stdout).not.toContain('Needs Review');
    expect(human.stderr).toContain(
      "! Couldn't load how many resources need review. Run the command again to retry.\n"
    );
    expect(human.stderr).not.toContain('Review pending');

    const json = JSON.parse((await run('status', '--json')).stdout);
    expect(json.needsReview).toBeNull();
    expect(json.warnings[0]).toEqual({
      reason: 'incomplete_results',
      message:
        "Couldn't load how many resources need review. Run the command again to retry.",
    });
  });

  it('still shows the status when the counts hit a network error', async () => {
    const reset = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'ECONNRESET' },
    });
    vi.spyOn(
      pageIntegrityApi,
      'countPendingPageIntegrityResources'
    ).mockRejectedValue(reset);

    const human = await run('status');
    expect(human.code).toBe(0);
    expect(human.stdout).toContain('  Monitoring      3 paths\n');
    expect(human.stdout).not.toContain('Needs Review');
    expect(human.stderr).toContain(
      "! Couldn't load how many resources need review."
    );

    const json = JSON.parse((await run('status', '--json')).stdout);
    expect(json.configuration.monitoring.enabled).toBe(true);
    expect(json.needsReview).toBeNull();
    expect(json.warnings[0].reason).toBe('incomplete_results');
  });

  it('still shows the status when the counts fail for any other reason', async () => {
    vi.spyOn(
      pageIntegrityApi,
      'countPendingPageIntegrityResources'
    ).mockRejectedValue(new Error('pagination is undefined'));
    const result = await run('status');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('  Monitoring      3 paths\n');
    expect(result.stderr).toContain(
      "! Couldn't load how many resources need review."
    );
  });

  it('is the default command in help', () => {
    const command: Command = pageIntegrityCommand;
    const rendered = help(command, { columns: 120, stream: { isTTY: false } });
    expect(rendered).toMatch(
      /status +Show monitoring, blocking, and what needs review \(default\)/
    );
  });

  it('records which form of the command ran', async () => {
    client.telemetryEventStore.reset();
    await run();
    await run('status');
    expect(
      client.telemetryEventStore.readonlyEvents
        .filter(event => event.key === 'subcommand:status')
        .map(event => event.value)
    ).toEqual(['default', 'status']);
  });
});
