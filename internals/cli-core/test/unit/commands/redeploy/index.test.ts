import { afterEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import {
  readJsonResult,
  readJsonError,
} from '../../../helpers/read-json-output';
import { defaultProject, useProject } from '../../../mocks/project';
import redeploy from '../../../../src/commands/redeploy';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { useDeployment } from '../../../mocks/deployment';
import { useTeam, useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import type { Deployment } from '@vercel-internals/types';

describe('redeploy', () => {
  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'redeploy';

      client.setArgv(command, '--help');
      const exitCodePromise = redeploy(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: command,
        },
      ]);
    });
  });

  describe('[url|deploymentId]', () => {
    it('tracks redacted deploymentId|deploymentName', async () => {
      const { fromDeployment, toDeployment } = initRedeployTest();
      toDeployment.readyState = 'QUEUED';
      client.setArgv('rollback', fromDeployment.id);

      const exitCodePromise = redeploy(client);

      toDeployment.readyState = 'READY';
      await expect(exitCodePromise).resolves.toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:urlOrDeploymentId',
          value: '[REDACTED]',
        },
        { key: 'output:deployment-id', value: toDeployment.id },
      ]);
    });

    describe('--no-wait', () => {
      it('tracks use of --no-wait', async () => {
        const { fromDeployment, toDeployment } = initRedeployTest();
        toDeployment.readyState = 'QUEUED';
        client.setArgv('rollback', fromDeployment.id, '--no-wait');

        const exitCodePromise = redeploy(client);

        await expect(exitCodePromise).resolves.toEqual(0);
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: 'argument:urlOrDeploymentId',
            value: '[REDACTED]',
          },
          {
            key: 'flag:no-wait',
            value: 'TRUE',
          },
          { key: 'output:deployment-id', value: toDeployment.id },
        ]);
      });
    });
  });

  it('should error if missing deployment url', async () => {
    client.setArgv('redeploy');
    const exitCodePromise = redeploy(client);

    await expect(client.stderr).toOutput(
      'Missing required deployment id or url:'
    );
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "redeploy"').toEqual(1);
    expect(client.stderr.getFullOutput()).toContain(
      '`vercel redeploy <deployment>`'
    );
  });

  it('should error if deployment not found', async () => {
    initRedeployTest();
    client.setArgv('redeploy', 'foo');
    const exitCodePromise = redeploy(client);

    await expect(client.stderr).toOutput('Fetching deployment "foo" in ');
    await expect(client.stderr).toOutput(
      'Error: Can\'t find the deployment "foo" under the context'
    );
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "redeploy"').toEqual(1);
  });

  it('should error if deployment belongs to another team', async () => {
    const { fromDeployment } = initRedeployTest();
    fromDeployment.team = {
      id: 'abc',
      name: 'abc',
      slug: 'abc',
    };
    client.setArgv('rollback', fromDeployment.id);
    const exitCodePromise = redeploy(client);

    await expect(client.stderr).toOutput(
      `Fetching deployment "${fromDeployment.id}" in ${fromDeployment.creator?.username}`
    );
    await expect(client.stderr).toOutput(
      'Error: Deployment belongs to a different team'
    );

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "redeploy"').toEqual(1);
  });

  it('should redeploy an existing deployment', async () => {
    const { fromDeployment } = initRedeployTest();
    client.setArgv('rollback', fromDeployment.id);

    const exitCodePromise = redeploy(client);
    await expect(client.stderr).toOutput(
      `Fetching deployment "${fromDeployment.id}" in ${fromDeployment.creator?.username}`
    );
    await expect(client.stderr).toOutput('Production      https');

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "redeploy"').toEqual(0);
  });

  it('should redeploy and not wait for completion', async () => {
    const { fromDeployment, toDeployment } = initRedeployTest();
    toDeployment.readyState = 'QUEUED';
    client.setArgv('rollback', fromDeployment.id, '--no-wait');

    const exitCodePromise = redeploy(client);
    await expect(client.stderr).toOutput(
      `Fetching deployment "${fromDeployment.id}" in ${fromDeployment.creator?.username}`
    );
    await expect(client.stderr).toOutput(
      'Note: Deployment is still processing'
    );

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "redeploy"').toEqual(0);

    // The Aliased row never prints with --no-wait, so the ▲ gutter falls
    // back to the Production row.
    const stderrOutput = client.stderr.getFullOutput();
    expect(stderrOutput).toContain('▲ Production');
  });

  it('should display the ▲ Aliased row when the deployment is already ready and aliased', async () => {
    const { fromDeployment, toDeployment } = initRedeployTest();
    // already READY + aliasAssigned: the status polling loop is skipped
    toDeployment.alias = ['my-app.vercel.app'];
    client.setArgv('redeploy', fromDeployment.id);

    const exitCodePromise = redeploy(client);
    await expect(client.stderr).toOutput(
      'Aliased         https://my-app.vercel.app'
    );

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "redeploy"').toEqual(0);

    const stderrOutput = client.stderr.getFullOutput();
    expect(stderrOutput).not.toContain('▲ Production');
    expect(stderrOutput).toContain('▲ Aliased');
  });

  it('should display the ▲ gutter only on the Aliased row when waiting for aliases', async () => {
    const { fromDeployment, toDeployment } = initRedeployTest();
    toDeployment.readyState = 'BUILDING';
    toDeployment.aliasAssigned = false;
    client.setArgv('redeploy', fromDeployment.id);

    const exitCodePromise = redeploy(client);
    await expect(client.stderr).toOutput('Production      https');

    // let the status poller observe the alias assignment
    toDeployment.readyState = 'READY';
    toDeployment.aliasAssigned = true;
    toDeployment.alias = ['my-app.vercel.app'];

    await expect(client.stderr).toOutput(
      'Aliased         https://my-app.vercel.app'
    );

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "redeploy"').toEqual(0);

    const stderrOutput = client.stderr.getFullOutput();
    expect(stderrOutput).not.toContain('▲ Production');
    expect(stderrOutput).toContain('▲ Aliased');
  });

  describe('prebuilt deployments', () => {
    const prebuiltWarning = 'is a prebuilt deployment. Redeploying reuses';

    async function runRedeploy(
      configure: (deployment: Deployment) => void = () => {}
    ) {
      const { fromDeployment, toDeployment, postRequests } = initRedeployTest();
      configure(fromDeployment);
      client.stdout.isTTY = false;
      client.setArgv('redeploy', fromDeployment.id);

      const exitCode = await redeploy(client);

      return {
        exitCode,
        fromDeployment,
        toDeployment,
        postRequests,
        stderr: client.stderr.getFullOutput(),
        stdout: client.stdout.getFullOutput(),
      };
    }

    it('warns once and still redeploys a prebuilt deployment', async () => {
      const result = await runRedeploy(deployment => {
        deployment.prebuilt = true;
      });

      expect(result.exitCode, 'exit code for "redeploy"').toEqual(0);
      expect(result.stderr.split(prebuiltWarning)).toHaveLength(2);
      expect(result.stderr).toContain(
        `Deployment ${result.fromDeployment.id} is a prebuilt deployment.`
      );
      expect(result.stderr).toContain('create a new deployment instead');
      expect(result.stderr).toContain('vercel deploy --prebuilt');
      expect(result.stderr).toContain('(for example --environment production)');
      expect(result.stderr).toContain(
        'Learn More: https://vercel.com/docs/cli/deploy#prebuilt'
      );
      expect(result.stderr.indexOf(prebuiltWarning)).toBeLessThan(
        result.stderr.indexOf('Production      https')
      );
      expect(result.postRequests).toEqual([
        {
          query: { forceNew: '1' },
          body: {
            deploymentId: result.fromDeployment.id,
            meta: { action: 'redeploy' },
            name: result.fromDeployment.name,
            target: 'production',
          },
        },
      ]);
      expect(result.stdout).toEqual(`https://${result.toDeployment.url}`);
    });

    it('does not warn for a non-prebuilt deployment', async () => {
      const result = await runRedeploy();

      expect(result.exitCode, 'exit code for "redeploy"').toEqual(0);
      expect(result.stderr).not.toContain(prebuiltWarning);
      expect(result.postRequests).toHaveLength(1);
      expect(result.stdout).toEqual(`https://${result.toDeployment.url}`);
    });

    it('does not warn for a prebuilt deployment with manual provisioning', async () => {
      const result = await runRedeploy(deployment => {
        deployment.prebuilt = true;
        deployment.manualProvisioning = { state: 'COMPLETE' };
      });

      expect(result.exitCode, 'exit code for "redeploy"').toEqual(0);
      expect(result.stderr).not.toContain(prebuiltWarning);
      expect(result.postRequests).toHaveLength(1);
      expect(result.stdout).toEqual(`https://${result.toDeployment.url}`);
    });
  });

  describe('--environment', () => {
    it.each([
      ['--environment', 'production'],
      ['-e', 'production'],
    ])('should redeploy to the environment given with %s', async flag => {
      const { fromDeployment, toDeployment } = initRedeployTest({
        fromTarget: undefined,
        toTarget: 'production',
      });
      client.setArgv('redeploy', fromDeployment.id, flag, 'production');

      const exitCodePromise = redeploy(client);
      await expect(client.stderr).toOutput('Production      https');

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "redeploy"').toEqual(0);
      expect(client.stderr.getFullOutput()).not.toContain('deprecated');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:urlOrDeploymentId', value: '[REDACTED]' },
        { key: 'option:environment', value: 'production' },
        { key: 'output:deployment-id', value: toDeployment.id },
      ]);
    });

    it('should keep --target working with a deprecation warning', async () => {
      const { fromDeployment } = initRedeployTest({
        fromTarget: undefined,
        toTarget: 'production',
      });
      client.setArgv('redeploy', fromDeployment.id, '--target', 'production');

      const exitCodePromise = redeploy(client);
      await expect(client.stderr).toOutput(
        '--target is deprecated. Use --environment.'
      );
      await expect(client.stderr).toOutput('Production      https');
      expect(await exitCodePromise).toEqual(0);
    });

    it('should reject --target together with --environment', async () => {
      const { fromDeployment } = initRedeployTest({
        fromTarget: undefined,
        toTarget: 'production',
      });
      client.setArgv(
        'redeploy',
        fromDeployment.id,
        '--target',
        'production',
        '--environment',
        'preview'
      );

      expect(await redeploy(client)).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain(
        "Can't use --target with --environment. Use --environment."
      );
    });
  });

  describe('--target', () => {
    it('should redeploy from preview to production', async () => {
      const { fromDeployment } = initRedeployTest({
        fromTarget: undefined,
        toTarget: 'production',
      });
      client.setArgv('redeploy', fromDeployment.id, '--target', 'production');

      const exitCodePromise = redeploy(client);
      await expect(client.stderr).toOutput(
        `Fetching deployment "${fromDeployment.id}" in ${fromDeployment.creator?.username}`
      );
      await expect(client.stderr).toOutput('Production      https');

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "redeploy"').toEqual(0);
    });

    it('should redeploy production to staging', async () => {
      const { fromDeployment } = initRedeployTest({
        fromTarget: 'production',
        toTarget: 'staging',
      });
      client.setArgv('redeploy', fromDeployment.id, '--target', 'staging');

      const exitCodePromise = redeploy(client);
      await expect(client.stderr).toOutput(
        `Fetching deployment "${fromDeployment.id}" in ${fromDeployment.creator?.username}`
      );
      await expect(client.stderr).toOutput('Preview         https');

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "redeploy"').toEqual(0);
    });

    it('should redeploy production to preview', async () => {
      const { fromDeployment } = initRedeployTest({
        fromTarget: 'production',
        toTarget: undefined,
      });
      client.setArgv('redeploy', fromDeployment.id, '--target', 'preview');

      const exitCodePromise = redeploy(client);
      await expect(client.stderr).toOutput(
        `Fetching deployment "${fromDeployment.id}" in ${fromDeployment.creator?.username}`
      );
      await expect(client.stderr).toOutput('Preview         https');

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "redeploy"').toEqual(0);
    });

    it('should redeploy to custom target', async () => {
      const { fromDeployment } = initRedeployTest({
        fromTarget: 'production',
        toTarget: undefined,
      });
      client.setArgv('redeploy', fromDeployment.id, '--target', 'custom');

      const exitCodePromise = redeploy(client);
      await expect(client.stderr).toOutput(
        `Fetching deployment "${fromDeployment.id}" in ${fromDeployment.creator?.username}`
      );
      await expect(client.stderr).toOutput('Preview         https');

      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "redeploy"').toEqual(0);
    });

    it('should error if target environment is not found', async () => {
      const invalidCustomEnvironment = 'custom-but-404';
      const { fromDeployment } = initRedeployTest({
        fromTarget: 'production',
        toTarget: undefined,
      });
      client.setArgv(
        'redeploy',
        fromDeployment.id,
        '--target',
        invalidCustomEnvironment
      );
      const exitCodePromise = redeploy(client);

      await expect(client.stderr).toOutput(
        `The provided argument "${invalidCustomEnvironment}" is not a valid target environment.`
      );
      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "redeploy"').toEqual(2);
    });
  });
  describe('commit author approval', () => {
    const approvalError = {
      code: 'commit_author_approval_required',
      message: 'The commit author must be approved before redeploying.',
      action: 'approve_access_request',
      commitAuthor: {
        username: 'octo',
        gitLogin: 'octocat',
        gitProvider: 'github',
      },
      role: 'DEVELOPER',
      billable: true,
    };
    const membersUrl = 'https://vercel.com/acme/~/settings/members';

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    /** A redeploy in the team `acme`, so the copy can name it. */
    function initApprovalTest(
      error: Record<string, unknown> = approvalError,
      options: { approvedRequestError?: Record<string, unknown> } = {}
    ) {
      const test = initRedeployTest({
        commitAuthorApprovalError: error,
        ...options,
      });
      const team = useTeam('team_approval');
      client.config.currentTeam = team.id;
      test.fromDeployment.team = { id: team.id, slug: 'acme', name: 'Acme' };
      return test;
    }

    /** A terminal on stdin and stderr, outside CI. */
    function useTerminal() {
      vi.stubEnv('CI', '');
      client.stdin.isTTY = true;
      client.stderr.isTTY = true;
    }

    const approvalQueries = (postRequests: { query: unknown }[]) =>
      postRequests.map(
        request => (request.query as Record<string, string>).approveCommitAuthor
      );

    it('sends one request without the approval when nothing is blocked, even with --approve-commit-author', async () => {
      const { fromDeployment, postRequests } = initRedeployTest();
      client.setArgv('redeploy', fromDeployment.id, '--approve-commit-author');

      const exitCode = await redeploy(client);

      expect(exitCode).toEqual(0);
      expect(postRequests).toHaveLength(1);
      expect(postRequests[0].query).toEqual({ forceNew: '1' });
      const stderr = client.stderr.getFullOutput();
      expect(stderr).not.toContain('Added ');
      expect(stderr).not.toContain('Approved ');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:urlOrDeploymentId', value: '[REDACTED]' },
        { key: 'flag:approve-commit-author', value: 'TRUE' },
        { key: 'output:commit-author-approval', value: 'not_required' },
        { key: 'output:deployment-id', value: expect.any(String) },
      ]);
    });

    it('approves without asking with --approve-commit-author and says exactly what changed', async () => {
      const { fromDeployment, toDeployment, postRequests } = initApprovalTest();
      client.isAgent = true;
      client.nonInteractive = true;
      client.stdin.isTTY = false;
      client.stdout.isTTY = false;
      client.setArgv('redeploy', fromDeployment.id, '--approve-commit-author');

      expect(await redeploy(client)).toEqual(0);
      expect(approvalQueries(postRequests)).toEqual([undefined, '1']);
      const stderr = client.stderr.getFullOutput();
      const receipt =
        "Approved GitHub user octocat's request to join acme as a Developer.";
      expect(stderr).toContain(`${receipt}\n`);
      expect(stderr.indexOf(receipt)).toBeLessThan(stderr.indexOf('Inspect'));
      expect(stderr).not.toContain('Vercel user');
      expect(stderr).not.toContain('(y/N)');
      expect(stderr).not.toContain('confirmation_required');
      expect(client.stdout.getFullOutput()).toEqual(
        `https://${toDeployment.url}`
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:urlOrDeploymentId', value: '[REDACTED]' },
        { key: 'flag:approve-commit-author', value: 'TRUE' },
        { key: 'output:commit-author-approval', value: 'added' },
        {
          key: 'output:commit-author-approval-action',
          value: 'approve_access_request',
        },
        { key: 'output:commit-author-approval-billable', value: 'true' },
        { key: 'output:deployment-id', value: toDeployment.id },
      ]);
    });

    it('names a Viewer upgrade as a role change with --approve-commit-author', async () => {
      const { fromDeployment } = initApprovalTest({
        ...approvalError,
        action: 'upgrade_viewer',
      });
      client.stdin.isTTY = false;
      client.setArgv('redeploy', fromDeployment.id, '--approve-commit-author');

      expect(await redeploy(client)).toEqual(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "Changed GitHub user octocat's role on acme to Developer.\n"
      );
      expect(stderr).not.toContain('Added ');
    });

    it('sends no approval without the flag', async () => {
      const { fromDeployment, postRequests } = initRedeployTest();
      client.setArgv('redeploy', fromDeployment.id);

      expect(await redeploy(client)).toEqual(0);
      expect(postRequests[0].query).toEqual({ forceNew: '1' });
    });

    it('asks on a terminal and redeploys once with the approval on yes', async () => {
      useTerminal();
      const { fromDeployment, toDeployment, postRequests } = initApprovalTest();
      client.stdout.isTTY = false;
      client.setArgv('redeploy', fromDeployment.id);

      const exitCodePromise = redeploy(client);
      await expect(client.stderr).toOutput(
        'GitHub user octocat (Vercel user octo) has a pending request to join acme. Approving it adds them as a Developer, which adds a paid seat.'
      );
      await expect(client.stderr).toOutput(
        "? Approve GitHub user octocat (Vercel user octo)'s request to join acme as a"
      );
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput(
        "Approved GitHub user octocat (Vercel user octo)'s request to join acme as a Developer."
      );
      expect(await exitCodePromise).toEqual(0);
      expect(approvalQueries(postRequests)).toEqual([undefined, '1']);
      // `URL=$(vercel redeploy …)` still gets only the URL.
      expect(client.stdout.getFullOutput()).toEqual(
        `https://${toDeployment.url}`
      );
    });

    it.each([
      ['Enter', '\n'],
      ['n', 'n\n'],
    ])('defaults to No on %s, creates nothing, and explains how to approve', async (_label, answer) => {
      useTerminal();
      const { fromDeployment, postRequests } = initApprovalTest();
      client.setArgv('redeploy', fromDeployment.id);

      const exitCodePromise = redeploy(client);
      await expect(client.stderr).toOutput('(y/N)');
      client.stdin.write(answer);

      expect(await exitCodePromise).toEqual(130);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Canceled. No deployment was created.');
      expect(stderr).toContain(
        "To approve the commit author's access request and redeploy, run:"
      );
      expect(stderr).toContain(
        `    vercel redeploy ${fromDeployment.id} --approve-commit-author`
      );
      expect(stderr).toContain(membersUrl);
      expect(stderr).not.toContain('Production      https');
      expect(postRequests).toHaveLength(1);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:urlOrDeploymentId', value: '[REDACTED]' },
        { key: 'output:commit-author-approval', value: 'declined' },
        {
          key: 'output:commit-author-approval-action',
          value: 'approve_access_request',
        },
        { key: 'output:commit-author-approval-billable', value: 'true' },
      ]);
    });

    it('cancels on Escape without approving', async () => {
      useTerminal();
      const { fromDeployment, postRequests } = initApprovalTest();
      client.setArgv('redeploy', fromDeployment.id);

      const exitCodePromise = redeploy(client);
      await expect(client.stderr).toOutput('(y/N)');
      client.stdin.write('\x1b');

      expect(await exitCodePromise).toEqual(130);
      expect(client.stderr.getFullOutput()).toContain(
        'Canceled. No deployment was created.'
      );
      expect(postRequests).toHaveLength(1);
    });

    it('never prompts or approves without a terminal', async () => {
      const { fromDeployment, postRequests } = initApprovalTest();
      client.stdin.isTTY = false;
      client.setArgv('redeploy', fromDeployment.id, '--no-wait');

      const exitCode = await redeploy(client);

      expect(exitCode).toEqual(2);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        `Error: Can't redeploy ${fromDeployment.id} without --approve-commit-author in non-interactive mode.\n`
      );
      expect(stderr).toContain(
        '  GitHub user octocat has a pending request to join acme. Approving it adds them as a Developer, which adds a paid seat.'
      );
      expect(stderr).toContain(
        `    vercel redeploy ${fromDeployment.id} --no-wait --approve-commit-author`
      );
      expect(stderr).toContain(
        "Or approve the access request in the team's Members settings, then redeploy:"
      );
      expect(stderr).toContain(membersUrl);
      expect(stderr).not.toContain('(y/N)');
      expect(stderr).not.toContain('Vercel: ');
      // CI logs name the Git login only, not the Vercel account behind it.
      expect(stderr).not.toContain('Vercel user');
      expect(postRequests).toHaveLength(1);
      expect(client.stdout.getFullOutput()).toEqual('');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:urlOrDeploymentId', value: '[REDACTED]' },
        { key: 'flag:no-wait', value: 'TRUE' },
        { key: 'output:commit-author-approval', value: 'needs_approval' },
        {
          key: 'output:commit-author-approval-action',
          value: 'approve_access_request',
        },
        { key: 'output:commit-author-approval-billable', value: 'true' },
      ]);
    });

    it('never prompts in CI, even on a terminal', async () => {
      useTerminal();
      vi.stubEnv('CI', '1');
      const { fromDeployment, postRequests } = initApprovalTest();
      client.setArgv('redeploy', fromDeployment.id);

      expect(await redeploy(client)).toEqual(2);
      expect(client.stderr.getFullOutput()).not.toContain('(y/N)');
      expect(postRequests).toHaveLength(1);
    });

    it('never prompts or approves for an agent on a terminal', async () => {
      useTerminal();
      const { fromDeployment, postRequests } = initApprovalTest();
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('redeploy', fromDeployment.id);

      expect(await redeploy(client)).toEqual(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        message: `Can't redeploy ${fromDeployment.id} without --approve-commit-author in non-interactive mode.`,
        userActionRequired: true,
        next: [
          {
            command: `vercel redeploy ${fromDeployment.id} --approve-commit-author`,
            when: 'Only after a human approves: add the commit author to the team, which adds a paid seat',
          },
        ],
        data: {
          effects: [
            'GitHub user octocat has a pending request to join acme. Approving it adds them as a Developer, which adds a paid seat.',
          ],
          action: 'approve_access_request',
          teamMembersUrl: membersUrl,
        },
      });
      const document = client.stdout.getFullOutput();
      expect(document).not.toContain('Vercel user');
      expect(document).not.toContain('"username"');
      expect(client.stderr.getFullOutput()).not.toContain('(y/N)');
      expect(postRequests).toHaveLength(1);
    });

    it('keeps global options once in the rerun command', async () => {
      const { fromDeployment } = initApprovalTest();
      client.stdin.isTTY = false;
      client.setArgv(
        'redeploy',
        fromDeployment.id,
        '--environment',
        'preview',
        '--debug'
      );

      expect(await redeploy(client)).toEqual(2);
      const stderr = client.stderr.getFullOutput();
      const rerun = stderr
        .split('\n')
        .find(line => line.startsWith('    vercel redeploy'));
      expect(rerun).toEqual(
        `    vercel redeploy ${fromDeployment.id} --environment preview --approve-commit-author --debug`
      );
    });

    it('returns action_required with --json, without prompting on a terminal', async () => {
      useTerminal();
      const { fromDeployment, postRequests } = initApprovalTest();
      client.setArgv('redeploy', fromDeployment.id, '--json');

      const exitCode = await redeploy(client);

      expect(exitCode).toEqual(2);
      const error = readJsonError(client);
      expect(error).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        message: `Can't redeploy ${fromDeployment.id} without --approve-commit-author in non-interactive mode.`,
        userActionRequired: true,
        next: [
          {
            command: `vercel redeploy ${fromDeployment.id} --json --approve-commit-author`,
            when: 'Only after a human approves: add the commit author to the team, which adds a paid seat',
          },
        ],
        data: {
          effects: [
            'GitHub user octocat has a pending request to join acme. Approving it adds them as a Developer, which adds a paid seat.',
          ],
          action: 'approve_access_request',
          commitAuthor: { gitLogin: 'octocat', gitProvider: 'github' },
          role: 'DEVELOPER',
          remoteMessage: null,
          teamMembersUrl: membersUrl,
        },
      });
      expect(error.data.commitAuthor).not.toHaveProperty('username');
      expect(JSON.stringify(error)).not.toContain('Vercel user');
      expect(client.stderr.getFullOutput()).not.toContain('(y/N)');
      expect(client.stdout.getFullOutput()).toEqual('');
      expect(postRequests).toHaveLength(1);
    });

    it.each([
      [
        'add_member',
        "  GitHub user octocat isn't a member of acme. Adding them as a Developer adds a paid seat.",
        "Or add the commit author in the team's Members settings, then redeploy:",
      ],
      [
        'upgrade_viewer',
        '  GitHub user octocat is a Viewer on acme. Changing their role to Developer adds a paid seat.',
        "Or change the commit author's role in the team's Members settings, then redeploy:",
      ],
    ])('explains the %s action', async (action, effect, members) => {
      const { fromDeployment } = initApprovalTest({ ...approvalError, action });
      client.stdin.isTTY = false;
      client.setArgv('redeploy', fromDeployment.id);

      expect(await redeploy(client)).toEqual(2);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(effect);
      expect(stderr).toContain(members);
      expect(stderr).not.toContain("isn't a team member");
    });

    it.each([
      [
        'missing fields',
        {
          code: 'commit_author_approval_required',
          message: 'Approve the commit author before redeploying.',
        },
      ],
      ['an unknown action', { ...approvalError, action: 'promote_owner' }],
      [
        'a commitAuthor that is not an object',
        { ...approvalError, commitAuthor: 'octocat' },
      ],
    ])('falls back to generic copy and the API message with %s', async (_label, error) => {
      const { fromDeployment, postRequests } = initApprovalTest(error);
      client.stdin.isTTY = false;
      client.setArgv('redeploy', fromDeployment.id);

      expect(await redeploy(client)).toEqual(2);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "  Redeploying adds this deployment's commit author to acme, which may add a paid seat."
      );
      expect(stderr).toContain(`  Vercel: ${error.message}`);
      expect(stderr).toContain(
        'To approve the commit author and redeploy, run:'
      );
      expect(stderr).toContain(
        `vercel redeploy ${fromDeployment.id} --approve-commit-author`
      );
      expect(postRequests).toHaveLength(1);
    });

    it('strips control characters from API values', async () => {
      const { fromDeployment } = initApprovalTest({
        ...approvalError,
        commitAuthor: {
          gitLogin: 'octo\u001b]0;pwned\u0007cat\u001b[2J',
          gitProvider: 'github',
        },
      });
      client.stdin.isTTY = false;
      client.setArgv('redeploy', fromDeployment.id);

      expect(await redeploy(client)).toEqual(2);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).not.toContain('\u001b');
      expect(stderr).not.toContain('pwned');
      expect(stderr).toContain(
        '  GitHub user octocat has a pending request to join acme.'
      );
    });

    it('uses generic copy for an author name that is not a plain login', async () => {
      const { fromDeployment } = initApprovalTest({
        ...approvalError,
        message: 'Approve\u001b[2J the author.',
        commitAuthor: { gitLogin: 'octo cat; rm -rf', gitProvider: 'github' },
      });
      client.stdin.isTTY = false;
      client.setArgv('redeploy', fromDeployment.id);

      expect(await redeploy(client)).toEqual(2);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).not.toContain('octo cat');
      expect(stderr).not.toContain('\u001b');
      expect(stderr).toContain(
        "  Redeploying adds this deployment's commit author to acme, which may add a paid seat."
      );
      expect(stderr).toContain('  Vercel: Approve the author.');
    });

    it('asks a generic question when the structured fields are missing', async () => {
      useTerminal();
      const { fromDeployment, postRequests } = initApprovalTest({
        code: 'commit_author_approval_required',
        message: 'Approve the commit author before redeploying.',
      });
      client.setArgv('redeploy', fromDeployment.id);

      const exitCodePromise = redeploy(client);
      await expect(client.stderr).toOutput(
        '? Approve the commit author and redeploy? This may add a paid seat to acme.'
      );
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput(
        'Approved the commit author on acme.'
      );
      expect(await exitCodePromise).toEqual(0);
      expect(postRequests).toHaveLength(2);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:urlOrDeploymentId', value: '[REDACTED]' },
        { key: 'output:commit-author-approval', value: 'added' },
        { key: 'output:commit-author-approval-action', value: 'unknown' },
        { key: 'output:deployment-id', value: expect.any(String) },
      ]);
    });

    it('reports a failed approved retry without retrying again', async () => {
      useTerminal();
      const { fromDeployment, postRequests } = initApprovalTest(approvalError, {
        approvedRequestError: {
          code: 'auto_approval_disabled',
          message: 'This team cannot auto approve members.',
        },
      });
      client.setArgv('redeploy', fromDeployment.id);

      const exitCodePromise = redeploy(client);
      await expect(client.stderr).toOutput('(y/N)');
      client.stdin.write('y\n');

      expect(await exitCodePromise).toEqual(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('This team cannot auto approve members.');
      expect(stderr).not.toContain('Approved ');
      expect(approvalQueries(postRequests)).toEqual([undefined, '1']);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:urlOrDeploymentId', value: '[REDACTED]' },
        { key: 'output:commit-author-approval', value: 'failed' },
        {
          key: 'output:commit-author-approval-action',
          value: 'approve_access_request',
        },
        { key: 'output:commit-author-approval-billable', value: 'true' },
      ]);
    });

    it('does not ask again when the flag was passed', async () => {
      // The API still refusing despite the approval is an ordinary error.
      const { fromDeployment, postRequests } = initRedeployTest({
        commitAuthorApprovalError: approvalError,
        approvedRequestError: approvalError,
      });
      client.setArgv('redeploy', fromDeployment.id, '--approve-commit-author');

      expect(await redeploy(client)).toEqual(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).not.toContain('(y/N)');
      expect(stderr).not.toContain('Approved ');
      expect(approvalQueries(postRequests)).toEqual([undefined, '1']);
    });
  });

  describe('--json', () => {
    it('returns the new deployment once it is ready', async () => {
      const { fromDeployment, toDeployment } = initRedeployTest();
      client.stdout.isTTY = false;
      client.setArgv('redeploy', fromDeployment.id, '--json');

      const exitCode = await redeploy(client);

      expect(exitCode).toEqual(0);
      expect(readJsonResult(client)).toEqual({
        deployment: {
          id: toDeployment.id,
          url: toDeployment.url,
          name: toDeployment.name,
          projectId: toDeployment.projectId ?? null,
          target: toDeployment.target ?? null,
          readyState: 'READY',
          inspectorUrl: toDeployment.inspectorUrl ?? null,
        },
        outcome: 'redeployed',
        next: [
          {
            command: `vercel inspect ${toDeployment.id}`,
            argv: ['vercel', 'inspect', toDeployment.id],
            when: 'Inspect the deployment',
          },
        ],
      });
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:urlOrDeploymentId', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
        { key: 'output:deployment-id', value: toDeployment.id },
      ]);
    });

    it('reports a blocked deployment without waiting for it', async () => {
      const { fromDeployment, toDeployment } = initRedeployTest();
      Object.assign(toDeployment, {
        readyState: 'BLOCKED',
        readyStateReason: 'The commit author is not a member of the team.',
        errorLink: 'https://vercel.com/docs/errors/team-access-required',
        seatBlock: { blockCode: 'COMMIT_AUTHOR_REQUIRED', isVerified: false },
        aliasAssigned: false,
      });
      client.stdout.isTTY = false;
      client.setArgv('redeploy', fromDeployment.id, '--json');

      const exitCode = await redeploy(client);

      expect(exitCode).toEqual(1);
      const error = readJsonError(client);
      expect(error).toMatchObject({
        status: 'error',
        reason: 'deployment_blocked',
        message: `Can't build deployment ${toDeployment.id}. Vercel couldn't match the commit author to a Vercel account.`,
        userActionRequired: true,
        data: {
          deployment: { id: toDeployment.id, readyState: 'BLOCKED' },
          blocked: {
            readyStateReason: 'The commit author is not a member of the team.',
            errorLink: 'https://vercel.com/docs/errors/team-access-required',
            blockCode: 'COMMIT_AUTHOR_REQUIRED',
          },
        },
      });
      for (const step of error.next) {
        expect(step.command).not.toContain('redeploy');
      }
    });

    it('reports a policy block without suggesting an invite', async () => {
      const { fromDeployment, toDeployment } = initRedeployTest();
      Object.assign(toDeployment, {
        readyState: 'BLOCKED',
        readyStateReason:
          'CLI deployments are not allowed for preview on this project.',
        errorLink:
          'https://vercel.com/docs/deployments/deployment-policy#deployment-sources',
        aliasAssigned: false,
      });
      client.stdout.isTTY = false;
      client.setArgv('redeploy', fromDeployment.id, '--json');

      const exitCode = await redeploy(client);

      expect(exitCode).toEqual(1);
      const error = readJsonError(client);
      expect(error).toMatchObject({
        status: 'error',
        reason: 'deployment_blocked',
        message: `Can't build deployment ${toDeployment.id}. Deployment was blocked.`,
        data: {
          blocked: {
            readyStateReason:
              'CLI deployments are not allowed for preview on this project.',
            blockCode: null,
            teamMembersUrl: null,
          },
        },
      });
      expect(error.next.map((step: { argv: string[] }) => step.argv)).toEqual([
        ['vercel', 'inspect', toDeployment.id],
      ]);
    });

    it('prints a policy block for humans', async () => {
      const { fromDeployment, toDeployment } = initRedeployTest();
      Object.assign(toDeployment, {
        readyState: 'BLOCKED',
        readyStateReason:
          'CLI deployments are not allowed for preview on this project.',
        aliasAssigned: false,
      });
      // Piped stdout (`URL=$(vercel redeploy …)`) normally gets the URL.
      client.stdout.isTTY = false;
      client.setArgv('redeploy', fromDeployment.id);

      const exitCode = await redeploy(client);

      expect(exitCode).toEqual(1);
      // A blocked deployment's URL never serves: no stdout URL, no Preview row.
      expect(client.stdout.getFullOutput()).toEqual('');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).not.toContain(`https://${toDeployment.url}`);
      expect(stderr).toContain(
        `Can't build deployment ${toDeployment.id}. Deployment was blocked.`
      );
      expect(stderr).toContain(
        'CLI deployments are not allowed for preview on this project.'
      );
      expect(stderr).not.toContain('teams invite');
      expect(stderr).not.toContain('Your deployment failed');
    });

    it('reports a missing deployment as an error document', async () => {
      useUser();
      client.setArgv('redeploy', 'dpl_missing', '--json');

      const exitCode = await redeploy(client);

      expect(exitCode).toEqual(1);
      expect(readJsonError(client)).toMatchObject({ status: 'error' });
    });
  });
});

function initRedeployTest({
  fromTarget,
  toTarget,
  commitAuthorApprovalError,
  approvedRequestError,
}: {
  fromTarget?: Deployment['target'];
  toTarget?: Deployment['target'] | undefined;
  /** The API's 400 `error` body while the request lacks the approval. */
  commitAuthorApprovalError?: Record<string, unknown>;
  /** The 400 `error` body when the request sends the approval. */
  approvedRequestError?: Record<string, unknown>;
} = {}) {
  setupUnitFixture('commands/redeploy/simple-static');
  const user = useUser();
  useTeams('team_dummy');
  const { project } = useProject({
    ...defaultProject,
    id: 'vercel-redeploy',
    name: 'vercel-redeploy',
    customEnvironments: [
      {
        slug: 'custom',
        id: 'env_123123',
        type: 'preview',
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  });

  const fromDeployment = useDeployment({ creator: user, target: fromTarget });
  const toDeployment = useDeployment({ creator: user, target: toTarget });

  const postRequests: { query: unknown; body: unknown }[] = [];
  client.scenario.post(`/v13/deployments`, (req, res) => {
    postRequests.push({ query: req.query, body: req.body });
    const approved = req.query.approveCommitAuthor === '1';
    if (commitAuthorApprovalError && !approved) {
      res.status(400).json({ error: commitAuthorApprovalError });
      return;
    }
    if (approvedRequestError && approved) {
      res.status(400).json({ error: approvedRequestError });
      return;
    }
    const { target, customEnvironmentSlugOrId } = req.body;
    if (target !== undefined && typeof target !== 'string') {
      res.status(400).json({
        message: 'Invalid request: `target` should be string',
      });
      return;
    }

    if (
      customEnvironmentSlugOrId !== undefined &&
      typeof customEnvironmentSlugOrId !== 'string'
    ) {
      res.status(400).json({
        message:
          'Invalid request: `customEnvironmentSlugOrId` should be string',
      });
      return;
    }

    if (
      customEnvironmentSlugOrId &&
      !project.customEnvironments?.some(
        ({ slug, id }) =>
          customEnvironmentSlugOrId === slug || customEnvironmentSlugOrId === id
      )
    ) {
      res.status(404).json({
        message: 'Invalid request: Custom Environment not found',
      });
      return;
    }

    res.json(toDeployment);
  });

  client.scenario.get(
    `/projects/:projectNameOrId/custom-environments`,
    (_req, res) => {
      res.json({ environments: project.customEnvironments });
      return;
    }
  );
  client.scenario.get(`/v9/projects/:projectNameOrId`, (_req, res) => {
    res.json(project);
    return;
  });

  return {
    project,
    fromDeployment,
    toDeployment,
    postRequests,
  };
}
