import { beforeEach, describe, expect, it } from 'vitest';
import queues from '../../../../src/commands/queues';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { useDeployment } from '../../../mocks/deployment';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

const PROJECT_ID = 'queues-test-project';

const subscriptions = [
  {
    path: 'api/queues/orders',
    config: {
      type: 'queue/v2beta',
      topic: 'orders',
      consumer: 'app_Sapi_Squeues_Sorders_Sroute_Dts',
      maxDeliveries: 3,
      retryAfterSeconds: 60,
    },
  },
  {
    path: 'api/queues/audit',
    service: 'audit',
    config: {
      type: 'queue/v2beta',
      topic: 'orders',
      consumer: 'audit_Sorders',
      maxConcurrency: 5,
    },
  },
  {
    path: 'api/queues/emails',
    config: {
      type: 'queue/v2beta',
      topic: 'emails',
      consumer: 'app_Sapi_Squeues_Semails_Sroute_Dts',
    },
  },
];

function useConsumers(
  onRequest?: (query: Record<string, unknown>) => void,
  response: Record<string, unknown> = { subscriptions },
  leader?: string
) {
  const trackQueries: Array<Record<string, unknown>> = [];
  let first: string | undefined;
  client.scenario.get('/v1/queues/track', (req, res) => {
    trackQueries.push(req.query as Record<string, unknown>);
    res.json({
      projectId: PROJECT_ID,
      trackId: 'trk_internal',
      deploymentId: leader ?? first,
      leaderVersion: '1',
      stateRevision: '1',
      rollingRelease: null,
    });
  });
  client.scenario.get('/v1/queues/consumers', (req, res) => {
    first ??= req.query.deploymentId as string;
    onRequest?.(req.query as Record<string, unknown>);
    // The endpoint also returns internal routing fields the CLI must drop.
    res.json({
      projectId: PROJECT_ID,
      target: 'production',
      trackId: 'trk_internal',
      deploymentUrl: 'queues-test.vercel.app',
      ...response,
    });
  });
  return trackQueries;
}

describe('queues list', () => {
  beforeEach(() => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: PROJECT_ID,
      name: 'queues-test',
      accountId: 'team_dummy',
      targets: {
        production: { id: 'dpl_production' },
        env_staging: { id: 'dpl_staging' },
      } as never,
      customEnvironments: [
        {
          id: 'env_staging',
          slug: 'staging',
          type: 'preview',
          createdAt: 0,
          updatedAt: 0,
        },
      ],
    });
    client.cwd = setupUnitFixture('commands/queues');
  });

  it('lists the topics of the production deployment', async () => {
    let query: Record<string, unknown> | undefined;
    useConsumers(q => (query = q));

    client.setArgv('queues', 'list');
    await expect(queues(client)).resolves.toBe(0);

    expect(query).toMatchObject({
      deploymentId: 'dpl_production',
      teamId: 'team_dummy',
      project: PROJECT_ID,
    });
    const stdout = client.stdout.getFullOutput();
    expect(stdout).toContain('Topic');
    expect(stdout).toMatch(/emails\s+1 push\s+api\/queues\/emails/);
    expect(stdout).toMatch(
      /orders\s+2 push\s+api\/queues\/orders, audit: api\/queues\/audit/
    );
    expect(stdout.indexOf('emails')).toBeLessThan(stdout.indexOf('orders'));
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('Production (dpl_production)');
    expect(`${stdout}${stderr}`.toLowerCase()).not.toContain('track');
  });

  it('follows the queue to the deployment that currently serves it', async () => {
    const queries: Array<Record<string, unknown>> = [];
    const trackQueries = useConsumers(
      q => queries.push(q),
      { subscriptions },
      'dpl_live'
    );

    client.setArgv('queues', 'list', '--json');
    await expect(queues(client)).resolves.toBe(0);

    expect(queries.map(q => q.deploymentId)).toEqual([
      'dpl_production',
      'dpl_live',
    ]);
    expect(trackQueries).toEqual([
      { trackId: 'trk_internal', teamId: 'team_dummy', project: PROJECT_ID },
    ]);
    expect(JSON.parse(client.stdout.getFullOutput()).deployment).toEqual({
      id: 'dpl_live',
      pinned: false,
    });
  });

  it('prints JSON without internal routing fields', async () => {
    useConsumers();

    client.setArgv('queues', 'list', '--json');
    await expect(queues(client)).resolves.toBe(0);

    const stdout = client.stdout.getFullOutput();
    expect(stdout.toLowerCase()).not.toContain('track');
    const json = JSON.parse(stdout);
    expect(json).toEqual({
      deployment: { id: 'dpl_production', pinned: false },
      total: 2,
      topics: [
        {
          topic: 'emails',
          consumers: [
            {
              consumer: 'app_Sapi_Squeues_Semails_Sroute_Dts',
              type: 'push',
              path: 'api/queues/emails',
              service: null,
              maxDeliveries: null,
              maxConcurrency: null,
              retryAfterSeconds: null,
              initialDelaySeconds: null,
            },
          ],
        },
        {
          topic: 'orders',
          consumers: [
            expect.objectContaining({
              consumer: 'app_Sapi_Squeues_Sorders_Sroute_Dts',
              maxDeliveries: 3,
              retryAfterSeconds: 60,
            }),
            expect.objectContaining({
              consumer: 'audit_Sorders',
              service: 'audit',
              maxConcurrency: 5,
            }),
          ],
        },
      ],
    });
  });

  it('uses the current deployment of a custom environment', async () => {
    let query: Record<string, unknown> | undefined;
    useConsumers(q => (query = q));

    client.setArgv('queues', 'list', '--environment', 'staging', '--json');
    await expect(queues(client)).resolves.toBe(0);
    expect(query?.deploymentId).toBe('dpl_staging');
  });

  it("uses a Git branch's latest ready preview deployment", async () => {
    let deploymentsQuery: Record<string, unknown> | undefined;
    client.scenario.get('/v6/deployments', (req, res) => {
      deploymentsQuery = req.query as Record<string, unknown>;
      res.json({ deployments: [{ uid: 'dpl_feature' }] });
    });
    let query: Record<string, unknown> | undefined;
    useConsumers(q => (query = q));

    client.setArgv('queues', 'list', '--git-branch', 'feature', '--json');
    await expect(queues(client)).resolves.toBe(0);
    expect(deploymentsQuery).toMatchObject({
      projectId: PROJECT_ID,
      target: 'preview',
      branch: 'feature',
      state: 'READY',
      limit: '1',
    });
    expect(query?.deploymentId).toBe('dpl_feature');
  });

  it('keeps the selected deployment when its shared queue has no current deployment', async () => {
    client.scenario.get('/v6/deployments', (_req, res) => {
      res.json({ deployments: [{ uid: 'dpl_feature' }] });
    });
    client.scenario.get('/v1/queues/track', (_req, res) => {
      res.status(404).json({
        error: { code: 'not_found', message: 'Track not found' },
      });
    });
    const queries: Array<Record<string, unknown>> = [];
    client.scenario.get('/v1/queues/consumers', (req, res) => {
      queries.push(req.query as Record<string, unknown>);
      res.json({ trackId: 'trk_internal', subscriptions });
    });

    client.setArgv('queues', 'list', '--git-branch', 'feature');
    await expect(queues(client)).resolves.toBe(0);
    expect(queries.map(q => q.deploymentId)).toEqual(['dpl_feature']);
    const output = `${client.stdout.getFullOutput()}${client.stderr.getFullOutput()}`;
    expect(output).toContain('Git branch feature (dpl_feature)');
    expect(output.toLowerCase()).not.toContain('track');
  });

  it('fails when a Git branch has no ready preview deployment', async () => {
    client.scenario.get('/v6/deployments', (_req, res) => {
      res.json({ deployments: [] });
    });

    client.setArgv('queues', 'list', '--git-branch', 'missing');
    await expect(queues(client)).resolves.toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      'No ready preview deployment found for Git branch missing.'
    );
  });

  it('lists the topics of a pinned deployment', async () => {
    const deployment = useDeployment({
      creator: {
        id: 'team_dummy',
        email: 'u@example.com',
        name: 'u',
        username: 'u',
      },
      project: { id: PROJECT_ID },
    });
    deployment.team = { id: 'team_dummy', name: 'team', slug: 'team' };
    let query: Record<string, unknown> | undefined;
    const trackQueries = useConsumers(
      q => (query = q),
      { subscriptions },
      'dpl_live'
    );

    client.setArgv(
      'queues',
      'list',
      '--pinned-deployment',
      deployment.id,
      '--json'
    );
    await expect(queues(client)).resolves.toBe(0);
    expect(query?.deploymentId).toBe(deployment.id);
    expect(trackQueries).toEqual([]);
    expect(JSON.parse(client.stdout.getFullOutput()).deployment).toEqual({
      id: deployment.id,
      pinned: true,
    });
  });

  it('rejects a pinned deployment from another project', async () => {
    const deployment = useDeployment({
      creator: {
        id: 'team_dummy',
        email: 'u@example.com',
        name: 'u',
        username: 'u',
      },
      project: { id: 'prj_other' },
    });
    deployment.team = { id: 'team_dummy', name: 'team', slug: 'team' };

    client.setArgv('queues', 'list', '--pinned-deployment', deployment.id);
    await expect(queues(client)).resolves.toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      "doesn't belong to this project"
    );
  });

  it.each([
    [['--environment', 'production', '--git-branch', 'x']],
    [['--git-branch', 'x', '--pinned-deployment', 'dpl_x']],
    [['--environment', 'preview']],
    [['--environment', 'development']],
    [['--limit', '0']],
    [['extra']],
  ])('rejects invalid arguments %j', async args => {
    client.setArgv('queues', 'list', ...args);
    await expect(queues(client)).resolves.toBe(2);
  });

  it('rejects an unknown custom environment', async () => {
    client.setArgv('queues', 'list', '--environment', 'nope');
    await expect(queues(client)).resolves.toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      'Environment nope must be production or a custom environment'
    );
  });

  it('says when no topics are configured', async () => {
    useConsumers(undefined, { subscriptions: [] });

    client.setArgv('queues', 'list');
    await expect(queues(client)).resolves.toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      'No queue topics are configured on this deployment.'
    );
  });

  it('limits the number of topics', async () => {
    useConsumers();

    client.setArgv('queues', 'list', '--limit', '1');
    await expect(queues(client)).resolves.toBe(0);
    expect(client.stdout.getFullOutput()).not.toContain('orders');
    expect(client.stderr.getFullOutput()).toContain(
      'Showing 1 of 2 topics. Use --limit to show more.'
    );
  });

  it('tracks the subcommand and options', async () => {
    useConsumers();

    client.setArgv('queues', 'ls', '--environment', 'staging', '--json');
    await expect(queues(client)).resolves.toBe(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:list', value: 'ls' },
      { key: 'option:environment', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });
});
