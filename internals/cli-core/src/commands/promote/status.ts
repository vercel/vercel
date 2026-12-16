import chalk from 'chalk';
import type Client from '../../util/client';
import type {
  Deployment,
  LastAliasRequest,
  PaginationOptions,
  Project,
} from '@vercel-internals/types';
import elapsed from '../../util/output/elapsed';
import formatDate from '../../util/format-date';
import getDeployment from '../../util/get-deployment';
import { packageName } from '../../util/pkg-name';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import { getContextName } from '../../util/get-scope';
import ms from 'ms';
import { ProjectNotFound } from '../../util/errors-ts';
import renderAliasStatus from '../../util/alias/render-alias-status';
import sleep from '../../util/sleep';
import output from '../../output-manager';
import requestRollingRelease from '../rolling-release/request-rolling-release';
import { deploymentJson } from '../../util/deploy/deployment-json';
import {
  jsonNextStep,
  writeJsonFailure,
  writeJsonResult,
} from '../../util/json-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';

interface DeploymentAlias {
  alias: {
    alias: string;
    deploymentId: string;
  };
  id: string;
  status: 'completed' | 'in-progress' | 'pending' | 'failed';
}

interface AliasesResponse {
  aliases: DeploymentAlias[];
  pagination: PaginationOptions;
}

/**
 * Continuously checks a deployment status until it has succeeded, failed, or
 * taken longer than the timeout (default 3 minutes).
 *
 * @param {Client} client - The Vercel client instance
 * @param {string} [contextName] - The scope name; if not specified, it will be
 * extracted from the `client`
 * @param {Deployment} [deployment] - Info about the deployment which is used
 * to display different output following a promotion request
 * @param {Project} project - Project info instance
 * @param {string} [timeout] - Milliseconds to poll for succeeded/failed state
 * @param {boolean} [json] - Write the result as a `--json` document: the
 * promotion for `promote <deployment>`, or its state for `promote status`
 * @returns {Promise<number>} Resolves an exit code; 0 on success
 */
export default async function promoteStatus({
  client,
  contextName,
  deployment,
  project,
  timeout = '3m',
  json = false,
}: {
  client: Client;
  contextName?: string;
  deployment?: Deployment;
  project: Project;
  timeout?: string;
  json?: boolean;
}): Promise<number> {
  const recentThreshold = Date.now() - ms('3m');
  const promoteTimeout = Date.now() + ms(timeout);
  let counter = 0;
  let spinnerMessage = deployment
    ? 'Promote in progress'
    : `Checking promotion status of ${project.name}`;

  if (!contextName) {
    contextName = await getContextName(client, {
      allowOwnerLookupFallback: true,
    });
  }

  try {
    output.spinner(`${spinnerMessage}…`);

    // continuously loop until the promotion has explicitly succeeded, failed,
    // or timed out
    for (;;) {
      const projectCheck = await getProjectByNameOrId(
        client,
        project.id,
        project.accountId,
        true
      );
      if (projectCheck instanceof ProjectNotFound) {
        throw projectCheck;
      }

      if (projectCheck.rollingRelease) {
        output.log(`Rolling Releases enabled …`);
        const rr = await requestRollingRelease({
          client,
          projectId: project.id,
          teamId: project.accountId,
        });
        if (rr.activeStage) {
          output.stopSpinner();
          output.log(
            `Rolling Release serving traffic at initial percentage ${rr.activeStage.targetPercentage}`
          );
          if (json) {
            const rollingRelease = {
              targetPercentage: rr.activeStage.targetPercentage,
            };
            return writeJsonResult(
              client,
              deployment
                ? {
                    deployment: deploymentJson(deployment),
                    outcome: 'started',
                    rollingRelease,
                    next: [
                      jsonNextStep(
                        client,
                        ['rolling-release', 'inspect'],
                        'Follow the Rolling Release'
                      ),
                    ],
                  }
                : {
                    promotion: projectCheck.lastAliasRequest ?? null,
                    rollingRelease,
                  }
            );
          }
          return 0;
        }
        // Wait for the first stage like any other pending promotion: pause
        // between checks and stop at --timeout.
        if (Date.now() >= promoteTimeout) {
          return reportTimeout({
            client,
            json,
            project,
            toDeploymentId:
              deployment?.id ??
              projectCheck.lastAliasRequest?.toDeploymentId ??
              '<DEPLOYMENT>',
            promotion: projectCheck.lastAliasRequest ?? null,
          });
        }
        await sleep(250);
        continue;
      }

      const {
        jobStatus,
        requestedAt,
        toDeploymentId,
        type,
      }: Partial<LastAliasRequest> = projectCheck.lastAliasRequest ?? {};

      if (
        !jobStatus ||
        (jobStatus !== 'in-progress' && jobStatus !== 'pending')
      ) {
        output.stopSpinner();
        output.log(`${spinnerMessage}…`);
      }

      if (
        !jobStatus ||
        !requestedAt ||
        !toDeploymentId ||
        requestedAt < recentThreshold
      ) {
        output.log('No deployment promotion in progress');
        if (json) {
          // After a request, the promotion isn't visible yet.
          return deployment
            ? writePromoteAccepted(client, deployment, project)
            : writeJsonResult(client, { promotion: null });
        }
        return 0;
      }

      // Right after the request, the latest alias request can still be an
      // earlier one for another deployment. Wait for this one instead of
      // reporting that one's result as this promotion's.
      if (json && deployment && toDeploymentId !== deployment.id) {
        if (Date.now() >= promoteTimeout) {
          return reportTimeout({
            client,
            json,
            project,
            toDeploymentId: deployment.id,
            promotion: projectCheck.lastAliasRequest ?? null,
          });
        }
        await sleep(250);
        continue;
      }

      if (jobStatus === 'skipped' && type === 'promote') {
        output.log('Promote deployment was skipped');
        if (json) {
          return writeJsonResult(
            client,
            deployment
              ? { deployment: deploymentJson(deployment), outcome: 'unchanged' }
              : { promotion: projectCheck.lastAliasRequest }
          );
        }
        return 0;
      }

      if (jobStatus === 'succeeded') {
        if (json) {
          return writeJsonResult(
            client,
            deployment
              ? {
                  deployment: deploymentJson(deployment),
                  outcome: 'promoted',
                  next: [
                    jsonNextStep(
                      client,
                      ['inspect', deployment.id],
                      'Inspect the deployment'
                    ),
                  ],
                }
              : { promotion: projectCheck.lastAliasRequest }
          );
        }
        return await renderJobSucceeded({
          client,
          contextName,
          performingPromote: !!deployment,
          requestedAt,
          project,
          toDeploymentId,
        });
      }

      if (jobStatus === 'failed') {
        return await renderJobFailed({
          client,
          contextName,
          deployment,
          project,
          toDeploymentId,
          json,
        });
      }

      // lastly, if we're not pending/in-progress, then we don't know what
      // the status is, so bail
      if (jobStatus !== 'pending' && jobStatus !== 'in-progress') {
        output.log(`Unknown promote deployment status "${jobStatus}"`);
        if (json) {
          return writeJsonFailure(client, {
            status: AGENT_STATUS.ERROR,
            reason: AGENT_REASON.API_ERROR,
            message: `Unknown promote deployment status "${jobStatus}".`,
            data: { promotion: projectCheck.lastAliasRequest },
          });
        }
        return 1;
      }

      // check if we have been running for too long
      if (requestedAt < recentThreshold || Date.now() >= promoteTimeout) {
        return reportTimeout({
          client,
          json,
          project,
          toDeploymentId,
          promotion: projectCheck.lastAliasRequest ?? null,
        });
      }

      // if we've done our first poll and not rolling back, then print the
      // requested at date/time
      if (counter++ === 0 && !deployment) {
        spinnerMessage += ` requested at ${formatDate(requestedAt)}`;
      }
      output.spinner(`${spinnerMessage}…`);

      await sleep(250);
    }
  } finally {
    output.stopSpinner();
  }
}

/** Reports a promotion that didn't finish within `--timeout`. */
function reportTimeout({
  client,
  json,
  project,
  toDeploymentId,
  promotion,
}: {
  client: Client;
  json: boolean;
  project: Project;
  toDeploymentId: string;
  promotion: LastAliasRequest | null;
}): number {
  output.log(
    `The promotion exceeded its deadline - rerun ${chalk.bold(
      `${packageName} promote ${toDeploymentId}`
    )} to try again`
  );
  if (json) {
    return writeJsonFailure(client, {
      status: AGENT_STATUS.ERROR,
      reason: AGENT_REASON.TIMEOUT,
      message: `Can't confirm whether the promotion to ${toDeploymentId} finished. It didn't finish within --timeout.`,
      next: [
        jsonNextStep(
          client,
          ['promote', 'status', project.name],
          'Check whether it finished'
        ),
      ],
      data: { promotion },
    });
  }
  return 1;
}

/** The `--json` result of a promote that was requested but hasn't finished. */
export function writePromoteAccepted(
  client: Client,
  deployment: Deployment,
  project: Pick<Project, 'name'>
): number {
  return writeJsonResult(client, {
    deployment: deploymentJson(deployment),
    outcome: 'accepted',
    next: [
      jsonNextStep(
        client,
        ['promote', 'status', project.name],
        'Check whether the promotion finished'
      ),
    ],
  });
}

async function renderJobFailed({
  client,
  contextName,
  deployment,
  project,
  toDeploymentId,
  json,
}: {
  client: Client;
  contextName: string;
  deployment?: Deployment;
  project: Project;
  toDeploymentId: string;
  json: boolean;
}) {
  const failedAliases: DeploymentAlias[] = [];
  try {
    const name = (
      deployment || (await getDeployment(client, contextName, toDeploymentId))
    )?.url;
    output.error(
      `Failed to remap all aliases to the requested deployment ${name} (${toDeploymentId})`
    );
  } catch (_e) {
    output.error(
      `Failed to remap all aliases to the requested deployment ${toDeploymentId}`
    );
  }

  // aliases are paginated, so continuously loop until all of them have been
  // fetched
  let nextTimestamp: number | undefined;
  for (;;) {
    let url = `/v9/projects/${project.id}/promote/aliases?failedOnly=true&limit=20`;
    if (nextTimestamp) {
      url += `&until=${nextTimestamp}`;
    }

    const { aliases, pagination } = await client.fetch<AliasesResponse>(url);
    failedAliases.push(...aliases);

    for (const { alias, status } of aliases) {
      output.log(
        `  ${renderAliasStatus(status).padEnd(11)}  ${alias.alias} (${
          alias.deploymentId
        })`
      );
    }

    if (pagination?.next) {
      nextTimestamp = pagination.next;
    } else {
      break;
    }
  }

  if (json) {
    return writeJsonFailure(client, {
      status: AGENT_STATUS.ERROR,
      reason: AGENT_REASON.API_ERROR,
      message: `Failed to remap all aliases to the requested deployment ${toDeploymentId}.`,
      data: {
        deployment: deployment ? deploymentJson(deployment) : null,
        aliases: failedAliases,
      },
    });
  }
  return 1;
}

async function renderJobSucceeded({
  client,
  contextName,
  performingPromote,
  project,
  requestedAt,
  toDeploymentId,
}: {
  client: Client;
  contextName: string;
  performingPromote: boolean;
  project: Project;
  requestedAt: number;
  toDeploymentId: string;
}) {
  // attempt to get the new deployment url
  let deploymentInfo = '';
  try {
    const deployment = await getDeployment(client, contextName, toDeploymentId);
    deploymentInfo = `${chalk.bold(deployment.url)} (${toDeploymentId})`;
  } catch (err: unknown) {
    output.debug(
      `Failed to get deployment url for ${toDeploymentId}: ${
        err?.toString() || err
      }`
    );
    deploymentInfo = chalk.bold(toDeploymentId);
  }

  const duration = performingPromote ? elapsed(Date.now() - requestedAt) : '';
  output.log(
    `Success! ${chalk.bold(
      project.name
    )} was promoted to ${deploymentInfo} ${duration}`
  );
  return 0;
}
