import chalk from 'chalk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import {
  readJsonResult,
  readJsonError,
} from '../../../helpers/read-json-output';
import { defaultProject, useProject } from '../../../mocks/project';
import promote from '../../../../src/commands/promote';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { useDeployment } from '../../../mocks/deployment';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import sleep from '../../../../src/util/sleep';
import { introspectToken } from '../../../../src/util/introspect-token';
import type { Deployment, LastAliasRequest } from '@vercel-internals/types';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

const introspectTokenMock = vi.mocked(introspectToken);

vi.setConfig({ testTimeout: 60000 });

const projectName = 'vercel-promote';

describe('promote', () => {
  describe('[deployment id/url]', () => {
    describe('telemetry', () => {
      it('tracks usage', async () => {
        const { cwd, previousDeployment } = initPromoteTest();
        client.cwd = cwd;
        client.setArgv(
          'rollback',
          previousDeployment.id,
          '--timeout',
          '0',
          '--yes'
        );
        const exitCode = await promote(client);
        expect(exitCode, 'exit code for "promote"').toEqual(0);

        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: 'flag:yes',
            value: 'TRUE',
          },
          {
            key: 'option:timeout',
            value: '[TIME]',
          },
          {
            key: 'argument:urlOrDeploymentId',
            value: '[REDACTED]',
          },
        ]);
      });
    });

    it('should error if timeout is invalid', async () => {
      const { cwd } = initPromoteTest();
      client.cwd = cwd;
      client.setArgv('promote', '--yes', '--timeout', 'foo');
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput('Error: Invalid timeout "foo"');
      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(1);
    });

    it('should error if invalid deployment ID', async () => {
      const { cwd } = initPromoteTest();
      client.cwd = cwd;
      client.setArgv('promote', '????', '--yes');
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput(
        'Error: The provided argument "????" is not a valid deployment ID or URL'
      );
      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(1);
    });

    it('should error if deployment not found', async () => {
      const { cwd } = initPromoteTest();
      client.cwd = cwd;
      client.setArgv('promote', 'foo', '--yes');
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput('Fetching deployment "foo" in ');
      await expect(client.stderr).toOutput(
        'Error: Error: Can\'t find the deployment "foo" under the context'
      );

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(1);
    });

    it('should show status when not promoting', async () => {
      const { cwd } = initPromoteTest();
      client.cwd = cwd;
      client.setArgv('promote', '--yes');
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput(
        'Checking promotion status of vercel-promote'
      );
      await expect(client.stderr).toOutput(
        'No deployment promotion in progress'
      );

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'flag:yes', value: 'TRUE' },
        {
          key: 'subcommand:status',
          value: 'status',
        },
      ]);
    });

    it('should promote by deployment id', async () => {
      const { cwd, previousDeployment } = initPromoteTest();
      client.cwd = cwd;
      client.setArgv('promote', previousDeployment.id, '--yes');
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput(
        `Fetching deployment "${previousDeployment.id}" in ${previousDeployment.creator?.username}`
      );
      await expect(client.stderr).toOutput('Promote in progress');
      await expect(client.stderr).toOutput(
        `Success! ${chalk.bold(projectName)} was promoted to ${
          previousDeployment.url
        } (${previousDeployment.id})`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(0);
    });

    it('should promote by deployment url', async () => {
      const { cwd, previousDeployment } = initPromoteTest();
      client.cwd = cwd;
      client.setArgv('promote', previousDeployment.url, '--yes');
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput(
        `Fetching deployment "${previousDeployment.url}" in ${previousDeployment.creator?.username}`
      );
      await expect(client.stderr).toOutput('Promote in progress');
      await expect(client.stderr).toOutput(
        `Success! ${chalk.bold(projectName)} was promoted to ${
          previousDeployment.url
        } (${previousDeployment.id})`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(0);
    });

    it('should fail to promote a preview deployment when user says no', async () => {
      const { cwd, previousDeployment } = initPromoteTest({
        deploymentTarget: null,
      });
      client.cwd = cwd;
      client.setArgv('promote', previousDeployment.url);
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput(
        `Fetching deployment "${previousDeployment.url}" in ${previousDeployment.creator?.username}`
      );
      await expect(client.stderr).toOutput(
        '? This deployment is not a production deployment and cannot be directly \n' +
          'promoted. A new deployment will be built using your production environment. Are \n' +
          'you sure you want to continue? (y/N)'
      );

      // say "no" to the prompt
      client.stdin.write('n\n');

      await expect(client.stderr).toOutput('Error: Canceled');

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(0);
    });

    it('should promote a preview deployment when user says yes', async () => {
      const inspectorUrl = `https://vercel.com/user/${projectName}/abcdefghijlmo`;

      const { cwd, previousDeployment } = initPromoteTest({
        deploymentTarget: null,
      });
      let createWasCalled = false;

      client.scenario.post('/v13/deployments', (req, res) => {
        createWasCalled = true;
        expect(req.body).toMatchObject({
          deploymentId: previousDeployment.id,
          name: projectName,
          target: 'production',
          meta: {
            action: 'promote',
          },
        });
        res.json({
          id: 'some-id',
          inspectorUrl,
        });
      });

      client.cwd = cwd;
      client.setArgv('promote', previousDeployment.url);
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput(
        `Fetching deployment "${previousDeployment.url}" in ${previousDeployment.creator?.username}`
      );
      await expect(client.stderr).toOutput(
        '? This deployment is not a production deployment and cannot be directly \n' +
          'promoted. A new deployment will be built using your production environment. Are \n' +
          'you sure you want to continue? (y/N)'
      );

      // say "yes" to the prompt
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput(
        `Successfully created new deployment of ${projectName} at ${inspectorUrl}`
      );
      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(0);
      expect(createWasCalled).toBe(true);
    });

    it('should promote a preview deployment with --yes', async () => {
      const inspectorUrl = `https://vercel.com/user/${projectName}/abcdefghijlmo`;

      let createWasCalled = false;
      const { cwd, previousDeployment } = initPromoteTest({
        deploymentTarget: null,
      });

      client.scenario.post('/v13/deployments', (req, res) => {
        createWasCalled = true;
        expect(req.body).toMatchObject({
          deploymentId: previousDeployment.id,
          name: projectName,
          target: 'production',
          meta: {
            action: 'promote',
          },
        });
        res.json({
          id: 'some-id',
          inspectorUrl,
        });
      });

      client.cwd = cwd;
      client.setArgv('promote', previousDeployment.url, '--yes');
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput(
        `Successfully created new deployment of ${projectName} at ${inspectorUrl}`
      );
      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(0);
      expect(createWasCalled).toBe(true);
    });

    it('should get status while promoting', async () => {
      const { cwd, previousDeployment, project } = initPromoteTest({
        promotePollCount: 10,
      });
      client.cwd = cwd;

      // start the promote
      client.setArgv('promote', previousDeployment.id, '--yes');
      promote(client);

      // need to wait for the promote request to be accepted
      await sleep(300);

      // get the status
      client.setArgv('promote', '--yes');
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput(
        `Checking promotion status of ${project.name}`
      );
      await expect(client.stderr).toOutput(
        `Success! ${chalk.bold(projectName)} was promoted to ${
          previousDeployment.url
        } (${previousDeployment.id})`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(0);
    });

    it('should error if promote request fails', async () => {
      const { cwd, previousDeployment } = initPromoteTest({
        promotePollCount: 10,
        promoteStatusCode: 500,
      });
      client.cwd = cwd;
      client.setArgv('promote', previousDeployment.id, '--yes');
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput(
        `Fetching deployment "${previousDeployment.id}" in ${previousDeployment.creator?.username}`
      );

      await expect(client.stderr).toOutput('Response Error (500)');

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(1);
    });

    it('should error if promote fails (no aliases)', async () => {
      const { cwd, previousDeployment } = initPromoteTest({
        promoteJobStatus: 'failed',
      });
      client.cwd = cwd;
      client.setArgv('promote', previousDeployment.id, '--yes');
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput(
        `Fetching deployment "${previousDeployment.id}" in ${previousDeployment.creator?.username}`
      );
      await expect(client.stderr).toOutput('Promote in progress');
      await expect(client.stderr).toOutput(
        `Error: Failed to remap all aliases to the requested deployment ${previousDeployment.url} (${previousDeployment.id})`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(1);
    });

    it('should error if promote fails (with aliases)', async () => {
      const { cwd, previousDeployment } = initPromoteTest({
        promoteAliases: [
          {
            alias: { alias: 'foo', deploymentId: 'foo_123' },
            status: 'completed',
          },
          {
            alias: { alias: 'bar', deploymentId: 'bar_123' },
            status: 'failed',
          },
        ],
        promoteJobStatus: 'failed',
      });
      client.cwd = cwd;
      client.setArgv('promote', previousDeployment.id, '--yes');
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput(
        `Fetching deployment "${previousDeployment.id}" in ${previousDeployment.creator?.username}`
      );
      await expect(client.stderr).toOutput('Promote in progress');
      await expect(client.stderr).toOutput(
        `Error: Failed to remap all aliases to the requested deployment ${previousDeployment.url} (${previousDeployment.id})`
      );
      await expect(client.stderr).toOutput(
        `  ${chalk.green('completed')}    foo (foo_123)`
      );
      await expect(client.stderr).toOutput(
        `  ${chalk.red('failed')}       bar (bar_123)`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(1);
    });

    it('should error if deployment times out', async () => {
      const { cwd, previousDeployment } = initPromoteTest({
        promotePollCount: 10,
      });
      client.cwd = cwd;
      client.setArgv(
        'promote',
        previousDeployment.id,
        '--yes',
        '--timeout',
        '1'
      );
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput(
        `Fetching deployment "${previousDeployment.id}" in ${previousDeployment.creator?.username}`
      );
      await expect(client.stderr).toOutput('Promote in progress');
      await expect(client.stderr).toOutput(
        `The promotion exceeded its deadline - rerun ${chalk.bold(
          `vercel promote ${previousDeployment.id}`
        )} to try again`,
        10000
      );

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(1);
    });

    it('should immediately exit after requesting promote', async () => {
      const { cwd, previousDeployment } = initPromoteTest();
      client.cwd = cwd;
      client.setArgv(
        'promote',
        previousDeployment.id,
        '--yes',
        '--timeout',
        '0'
      );
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput(
        `Fetching deployment "${previousDeployment.id}" in ${previousDeployment.creator?.username}`
      );
      await expect(client.stderr).toOutput(
        `Successfully requested promote of ${chalk.bold(projectName)} to ${
          previousDeployment.url
        } (${previousDeployment.id})`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(0);
    });

    it('should error if deployment belongs to different team', async () => {
      const { cwd, previousDeployment } = initPromoteTest();
      client.cwd = cwd;
      previousDeployment.team = {
        id: 'abc',
        name: 'abc',
        slug: 'abc',
      };
      client.setArgv('promote', previousDeployment.id, '--yes');
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput(
        `Fetching deployment "${previousDeployment.id}" in ${previousDeployment.creator?.username}`
      );
      await expect(client.stderr).toOutput(
        'Error: Deployment belongs to a different team'
      );

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(1);
    });
  });

  describe('--json', () => {
    it('returns the promoted deployment', async () => {
      const { cwd, previousDeployment } = initPromoteTest();
      client.cwd = cwd;
      client.setArgv('promote', previousDeployment.id, '--json');
      const exitCode = await promote(client);

      expect(exitCode).toEqual(0);
      expect(readJsonResult(client)).toEqual({
        deployment: {
          id: previousDeployment.id,
          url: previousDeployment.url,
          name: previousDeployment.name,
          projectId: previousDeployment.projectId ?? null,
          target: previousDeployment.target ?? null,
          readyState: previousDeployment.readyState,
          inspectorUrl: previousDeployment.inspectorUrl ?? null,
        },
        outcome: 'promoted',
        next: [
          {
            command: `vercel inspect ${previousDeployment.id}`,
            argv: ['vercel', 'inspect', previousDeployment.id],
            when: 'Inspect the deployment',
          },
        ],
      });
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'flag:json', value: 'TRUE' },
        { key: 'argument:urlOrDeploymentId', value: '[REDACTED]' },
      ]);
    });

    it('reports a timeout', async () => {
      const { cwd, previousDeployment } = initPromoteTest({
        promotePollCount: 10,
      });
      client.cwd = cwd;
      client.setArgv(
        'promote',
        previousDeployment.id,
        '--timeout',
        '1',
        '--json'
      );

      expect(await promote(client)).toEqual(1);
      expect(readJsonError(client)).toMatchObject({
        status: 'error',
        reason: 'timeout',
        data: { promotion: { toDeploymentId: previousDeployment.id } },
      });
    });

    it('waits for its own promotion instead of reporting an earlier one', async () => {
      // The request is accepted, but the project still shows an earlier
      // promotion of another deployment.
      client.scenario.post(
        '/:version/projects/:project/promote/:id',
        (_req, res) => {
          res.statusCode = 201;
          res.end();
        }
      );
      const { cwd, project, previousDeployment, currentDeployment } =
        initPromoteTest();
      project.lastAliasRequest = {
        fromDeploymentId: previousDeployment.id,
        jobStatus: 'succeeded',
        requestedAt: Date.now(),
        toDeploymentId: currentDeployment.id,
        type: 'promote',
      };
      client.cwd = cwd;
      client.setArgv(
        'promote',
        previousDeployment.id,
        '--timeout',
        '1s',
        '--json'
      );

      expect(await promote(client)).toEqual(1);
      expect(readJsonError(client)).toMatchObject({ reason: 'timeout' });
    });

    it('stops at --timeout while a Rolling Release has no active stage', async () => {
      const { cwd, project, previousDeployment } = initPromoteTest();
      project.rollingRelease = {
        enabled: true,
        advancementType: 'manual-approval',
      };
      let checks = 0;
      client.scenario.get(
        '/v1/projects/:project/rolling-release',
        (_req, res) => {
          checks++;
          res.json({ rollingRelease: { activeStage: null } });
        }
      );
      client.cwd = cwd;
      client.setArgv(
        'promote',
        previousDeployment.id,
        '--timeout',
        '1s',
        '--json'
      );

      expect(await promote(client)).toEqual(1);
      expect(readJsonError(client)).toMatchObject({ reason: 'timeout' });
      // Checks pause between polls instead of spinning.
      expect(checks).toBeLessThan(10);
    });

    it('needs --yes to promote a preview deployment, without prompting', async () => {
      const { cwd, previousDeployment } = initPromoteTest({
        deploymentTarget: null,
      });
      let createWasCalled = false;
      client.scenario.post('/v13/deployments', (_req, res) => {
        createWasCalled = true;
        res.json({ id: 'some-id' });
      });
      client.cwd = cwd;
      client.setArgv('promote', previousDeployment.id, '--json');
      const exitCode = await promote(client);

      expect(exitCode).toEqual(1);
      expect(createWasCalled).toBe(false);
      expect(readJsonError(client)).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        next: [
          {
            command: `vercel promote ${previousDeployment.id} --json --yes`,
          },
        ],
      });
    });

    it('returns the state of the last promotion for status', async () => {
      const { cwd } = initPromoteTest();
      client.cwd = cwd;
      client.setArgv('promote', 'status', '--json');
      const exitCode = await promote(client);

      expect(exitCode).toEqual(0);
      expect(readJsonResult(client)).toEqual({ promotion: null });
    });
  });

  // An app token from an OIDC policy with deploy-level permissions can read
  // and promote deployments but is refused `/teams/:id`. The team comes from
  // the token instead, as it does for `vercel deploy`.
  describe('with an app token that cannot read its team', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      introspectTokenMock.mockReset();
    });

    it('promotes a production deployment', async () => {
      const { cwd, previousDeployment, team } = initPromoteTest({
        appToken: true,
      });
      client.cwd = cwd;
      client.setArgv('promote', previousDeployment.id, '--yes');
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput(
        `Fetching deployment "${previousDeployment.id}" in ${team.slug}`
      );
      await expect(client.stderr).toOutput('Promote in progress');
      await expect(client.stderr).toOutput(
        `Success! ${chalk.bold(projectName)} was promoted to ${
          previousDeployment.url
        } (${previousDeployment.id})`
      );

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(0);
      expect(client.config.currentTeam).toEqual(team.id);
    });

    it('builds a preview deployment for production with --yes', async () => {
      const inspectorUrl = `https://vercel.com/app/${projectName}/abcdefghijlmo`;
      const { cwd, previousDeployment } = initPromoteTest({
        appToken: true,
        deploymentTarget: null,
      });
      let createWasCalled = false;
      client.scenario.post('/v13/deployments', (req, res) => {
        createWasCalled = true;
        expect(req.body).toMatchObject({
          deploymentId: previousDeployment.id,
          target: 'production',
          meta: { action: 'promote' },
        });
        res.json({ id: 'some-id', inspectorUrl });
      });

      client.cwd = cwd;
      client.setArgv('promote', previousDeployment.url, '--yes');
      const exitCodePromise = promote(client);

      await expect(client.stderr).toOutput(
        `Successfully created new deployment of ${projectName} at ${inspectorUrl}`
      );
      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "promote"').toEqual(0);
      expect(createWasCalled).toBe(true);
    });

    it('reports the promotion status', async () => {
      const { cwd } = initPromoteTest({ appToken: true });
      client.cwd = cwd;
      client.setArgv('promote', 'status', '--json');
      const exitCode = await promote(client);

      expect(exitCode).toEqual(0);
      expect(readJsonResult(client)).toEqual({ promotion: null });
    });
  });
});

type DeploymentAlias = {
  alias: {
    alias: string;
    deploymentId: string;
  };
  status: string;
};

function initPromoteTest({
  promoteAliases = [],
  promoteJobStatus = 'succeeded',
  promotePollCount = 2,
  promoteStatusCode,
  deploymentTarget,
  appToken = false,
}: {
  promoteAliases?: DeploymentAlias[];
  promoteJobStatus?: LastAliasRequest['jobStatus'];
  promotePollCount?: number;
  promoteStatusCode?: number;
  deploymentTarget?: Deployment['target'];
  /**
   * Authenticate with an app token bound to the team, which can't fetch the
   * user or read the team record.
   */
  appToken?: boolean;
} = {}) {
  const cwd = setupUnitFixture('commands/promote/simple-next-site');
  const teams = useTeams('team_dummy', {
    failNoAccess: appToken,
    apiVersion: 1,
  });
  const team = Array.isArray(teams) ? teams[0] : teams.teams[0];
  let user: ReturnType<typeof useUser>;
  if (appToken) {
    client.scenario.get('/v2/user', (_req, res) => {
      res.status(403).json({ error: { message: 'forbidden' } });
    });
    introspectTokenMock.mockResolvedValue({
      active: true,
      client_id: 'app_dummy',
      client_name: 'Dummy App',
      team: { id: team.id, slug: team.slug },
    });
    user = {
      id: 'user_app',
      email: 'app@example.com',
      name: 'App',
      username: 'app',
    };
  } else {
    user = useUser();
  }
  const { project } = useProject({
    ...defaultProject,
    id: projectName,
    name: projectName,
  });

  const currentDeployment = useDeployment({ creator: user, project });
  const previousDeployment = useDeployment({
    creator: user,
    project,
    target: deploymentTarget,
  });
  if (appToken) {
    currentDeployment.team = team;
    previousDeployment.team = team;
  }

  let pollCounter = 0;
  let lastAliasRequest: LastAliasRequest | null = null;

  client.scenario.post(
    '/:version/projects/:project/promote/:id',
    (req, res) => {
      if (promoteStatusCode === 500) {
        res.statusCode = 500;
        res.end('Server error');
        return;
      }

      const { id } = req.params;
      if (previousDeployment.id !== id) {
        res.statusCode = 404;
        res.json({
          error: { code: 'not_found', message: 'Deployment not found', id },
        });
        return;
      }

      lastAliasRequest = {
        fromDeploymentId: currentDeployment.id,
        jobStatus: 'in-progress',
        requestedAt: Date.now(),
        toDeploymentId: id,
        type: 'promote',
      };

      Object.defineProperty(project, 'lastAliasRequest', {
        get(): LastAliasRequest | null {
          if (
            lastAliasRequest &&
            promotePollCount !== undefined &&
            pollCounter++ > promotePollCount
          ) {
            lastAliasRequest.jobStatus = promoteJobStatus;
          }
          return lastAliasRequest;
        },
        set(value: LastAliasRequest | null) {
          lastAliasRequest = value;
        },
      });

      res.statusCode = 201;
      res.end();
    }
  );

  client.scenario.get(
    '/:version/projects/:project/promote/aliases',
    (req, res) => {
      res.json({
        aliases: promoteAliases,
        pagination: null,
      });
    }
  );

  return {
    cwd,
    project,
    team,
    currentDeployment,
    previousDeployment,
  };
}
