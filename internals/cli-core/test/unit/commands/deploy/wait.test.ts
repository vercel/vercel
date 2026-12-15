import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The wait between two reads costs no real time: it moves the fake clock.
vi.mock('../../../../src/util/sleep', () => ({
  default: async (ms: number) => {
    vi.setSystemTime(Date.now() + ms);
  },
}));

import deploy from '../../../../src/commands/deploy';
import output from '../../../../src/output-manager';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { createTeam, useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

const CREATED = 1_700_000_000_000;
const ID = 'dpl_wait';
const HOST = 'wait-abc123.vercel.app';

const queued = {
  id: ID,
  url: HOST,
  name: 'wait',
  target: null,
  alias: [],
  inspectorUrl: 'https://vercel.com/acme/wait/wait',
  creator: { uid: 'user_dummy' },
  readyState: 'QUEUED',
  createdAt: CREATED,
  buildingAt: CREATED,
};
const building = {
  ...queued,
  readyState: 'BUILDING',
  buildingAt: CREATED + 4_000,
};
const ready = { ...building, readyState: 'READY', ready: CREATED + 30_000 };
const aliased = { ...ready, aliasAssigned: true };

/** A deployment that changes state as the fake clock moves. */
function timeline() {
  const elapsed = Date.now() - CREATED;
  if (elapsed < 4_000) return queued;
  if (elapsed < 30_000) return building;
  return elapsed < 40_000 ? ready : aliased;
}

/** Serves the deployment by its ID and its URL. Returns the count of reads. */
function useDeployment(read: () => object) {
  let reads = 0;
  for (const key of [ID, HOST]) {
    client.scenario.get(`/v13/deployments/${key}`, (_req, res) => {
      reads++;
      res.json(read());
    });
  }
  return () => reads;
}

/** The stage lines of stderr. */
const stageLines = () =>
  client.stderr
    .getFullOutput()
    .split('\n')
    .filter(line => /^(Uploading|Queued|Building|Aliasing)…/.test(line));

/** The error document of a `--json` run: the last line of stderr. */
const errorDocument = () =>
  JSON.parse(client.stderr.getFullOutput().trim().split('\n').at(-1) ?? '');

describe('deploy wait', () => {
  let exit: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: CREATED });
    // `outputAgentError` ends the process after it writes the document.
    exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
    vi.spyOn(client, 'fetch');
    useUser();
    useTeams('team_dummy');
    createTeam('team_acme', 'acme');
    client.config.currentTeam = 'team_dummy';
  });

  afterEach(() => {
    output.initialize({ hideSpinners: false });
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('prints each stage one time, the summary and the deployment URL', async () => {
    useDeployment(timeline);
    // The entry point hides the spinners for a detected agent.
    output.initialize({ hideSpinners: true });
    client.setArgv('deploy', 'wait', ID);

    expect(await deploy(client)).toBe(0);

    // The command reads at 0s, 2s, 5s, 9.5s, 16.25s, 26.25s, 36.25s and
    // 46.25s. It sees the build from 5s to 36.25s.
    expect(stageLines()).toEqual([
      'Queued…',
      'Building…',
      'Aliasing… (building 31.3s)',
    ]);
    expect(client.stderr.getFullOutput()).toContain('Ready in 46s');
    expect(client.stdout.getFullOutput()).toBe(`https://${HOST}\n`);
    // It only reads.
    const methods = vi
      .mocked(client.fetch)
      .mock.calls.map(([, options]) => options?.method ?? 'GET');
    expect(methods.length).toBeGreaterThan(0);
    expect(methods.filter(method => method !== 'GET')).toEqual([]);
  });

  it('writes the result with the stages for --json, and no stage line', async () => {
    useDeployment(timeline);
    client.setArgv('deploy', 'wait', ID, '--json');

    expect(await deploy(client)).toBe(0);

    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      // The fields of the `vercel deploy` result.
      deployment: {
        id: ID,
        url: `https://${HOST}`,
        productionUrl: null,
        inspectorUrl: queued.inspectorUrl,
        readyState: 'READY',
        target: null,
        environment: 'preview',
        deploymentApiUrl: `${client.apiUrl}/v13/deployments/${ID}`,
        // No project to read the protection from.
        deploymentProtection: null,
      },
      outcome: 'deployed',
      // The queue and the build from the times of the API. The aliasing
      // from the clock of the command: 36.25s to 46.25s.
      stages: [
        { name: 'queued', durationMs: 4_000 },
        { name: 'building', durationMs: 26_000 },
        { name: 'aliasing', durationMs: 10_000 },
      ],
    });
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('gives the production URL, the alias warning and the protection for --json', async () => {
    const aliasWarning = { code: 'alias_warning', message: 'Check the domain' };
    useDeployment(() => ({
      ...aliased,
      target: 'production',
      alias: ['wait.example.com'],
      aliasWarning,
      projectId: 'protected',
    }));
    client.scenario.get('/v9/projects/protected', (_req, res) => {
      res.json({
        ...defaultProject,
        id: 'protected',
        name: 'protected',
        ssoProtection: { deploymentType: 'all' },
      });
    });
    client.setArgv('deploy', 'wait', ID, '--json');

    expect(await deploy(client)).toBe(0);

    expect(JSON.parse(client.stdout.getFullOutput()).deployment).toMatchObject({
      productionUrl: 'https://wait.example.com',
      environment: 'production',
      aliasWarning,
      deploymentProtection: ['vercel_authentication'],
    });
  });

  it.each([
    ['a deployment ID', ID, 'team_dummy'],
    ['a deployment URL', `https://${HOST}/some/path`, 'team_dummy'],
    // The team of a dashboard URL is the scope of the read.
    ['an Inspect URL', 'https://vercel.com/acme/wait/wait', 'team_acme'],
  ])('reads a ready deployment one time from %s', async (_name, input, team) => {
    const reads = useDeployment(() => aliased);
    client.setArgv('deploy', 'wait', input);

    expect(await deploy(client)).toBe(0);

    expect(reads()).toBe(1);
    expect(client.config.currentTeam).toBe(team);
    expect(stageLines()).toEqual([]);
    expect(client.stderr.getFullOutput()).toContain('Ready in');
    expect(client.stdout.getFullOutput()).toBe(`https://${HOST}\n`);
  });

  it.each([
    ['ERROR', {}, 'build_failed', 'failed', ' --logs'],
    ['CANCELED', {}, 'deployment_canceled', 'was canceled', ''],
    ['BLOCKED', {}, 'deployment_blocked', 'is blocked', ''],
    [
      'READY',
      { checksConclusion: 'failed' },
      'checks_failed',
      'did not pass its checks',
      '',
    ],
    [
      'READY',
      { checks: { 'deployment-alias': { state: 'failed' } } },
      'checks_failed',
      'did not pass its checks',
      '',
    ],
    // `vercel deploy` also fails for this state.
    [
      'READY',
      { aliasError: { code: 'alias_in_use', message: 'In use' } },
      'alias_error',
      'is ready, but its aliases were not assigned',
      '',
    ],
  ])('reports a deployment that is %s %o to an agent', async (readyState, more, reason, verb, logs) => {
    useDeployment(() => ({ ...building, readyState, ...more }));
    client.nonInteractive = true;
    client.setArgv('deploy', 'wait', ID);

    expect(await deploy(client)).toBe(1);

    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason,
      message: `Deployment ${ID} ${verb}.`,
      // Only a deployment that failed in the build has build logs.
      next: [{ command: `vercel inspect ${ID}${logs}` }],
    });
    expect(stageLines()).toEqual([]);
  });

  it('ends at READY for a project with Rolling Releases, as `vercel deploy` does', async () => {
    // The release assigns the aliases later, so they never come in this wait.
    const reads = useDeployment(() => ({ ...ready, projectId: 'rolling' }));
    useProject({
      ...defaultProject,
      id: 'rolling',
      name: 'rolling',
      rollingRelease: { enabled: true, advancementType: 'automatic' },
    });
    client.setArgv('deploy', 'wait', ID);

    expect(await deploy(client)).toBe(0);

    expect(reads()).toBe(1);
    expect(client.stdout.getFullOutput()).toBe(`https://${HOST}\n`);
  });

  it('stops at --timeout and gives the command that waits again', async () => {
    useDeployment(() => building);
    client.setArgv('deploy', 'wait', ID, '--timeout', '30s');

    expect(await deploy(client)).toBe(1);

    const stderr = client.stderr.getFullOutput();
    expect(stageLines()).toEqual(['Building…']);
    expect(stderr).toContain(
      `Waiting for deployment ${ID} timed out after 30s. The deployment may still be running.`
    );
    expect(stderr).toContain(`vercel deploy wait ${ID}`);
    // The deployment did not fail.
    expect(stderr).not.toMatch(/fail/i);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('writes one timeout error document for --json', async () => {
    useDeployment(() => building);
    // The URL selects its team. The next command has the ID and that team,
    // and no text of the argument.
    const url = 'https://vercel.com/acme/wait/wait?x=&calc';
    client.setArgv('deploy', 'wait', url, '--timeout', '30s', '--json');

    expect(await deploy(client)).toBe(1);

    expect(exit).toHaveBeenCalledWith(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput().trim().split('\n')).toHaveLength(1);
    expect(errorDocument()).toMatchObject({
      status: 'error',
      reason: 'timeout',
      message: expect.stringContaining('timed out after 30s'),
      next: [{ command: `vercel deploy wait ${ID} --scope acme` }],
    });
  });

  it('prints an error of the API as it is, not as a failed deployment', async () => {
    let reads = 0;
    client.scenario.get(`/v13/deployments/${ID}`, (_req, res) => {
      if (reads++ === 0) {
        res.json(queued);
      } else {
        res.status(403).json({ error: { code: 'forbidden', message: 'No' } });
      }
    });
    client.setArgv('deploy', 'wait', ID);

    expect(await deploy(client)).toBe(1);

    const stderr = client.stderr.getFullOutput();
    expect(stageLines()).toEqual(['Queued…']);
    expect(stderr).toContain(`You don't have access to the deployment ${ID}`);
    expect(stderr).not.toMatch(/failed|timed out/);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    [
      'no deployment',
      ['deploy', 'wait'],
      ['takes one deployment ID or URL', 'vercel deploy ./wait'],
    ],
    [
      'a --timeout that is not a duration',
      ['deploy', 'wait', ID, '--timeout', 'soon'],
      ['Invalid --timeout "soon"'],
    ],
  ])('exits 2 before a request for %s', async (_name, argv, expected) => {
    client.setArgv(...argv);

    expect(await deploy(client)).toBe(2);

    for (const text of expected) {
      expect(client.stderr.getFullOutput()).toContain(text);
    }
    expect(client.fetch).not.toHaveBeenCalled();
  });
});
