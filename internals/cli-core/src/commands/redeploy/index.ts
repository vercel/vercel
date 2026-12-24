import chalk from 'chalk';
import { checkDeploymentStatus } from '@vercel/client';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { getCommandName } from '../../util/pkg-name';
import { getDeploymentByIdOrURL } from '../../util/deploy/get-deployment-by-id-or-url';
import { getContextName } from '../../util/get-scope';
import { printError } from '../../util/error';
import { isErrnoException } from '@vercel/error-utils';
import Now from '../../util';
import { printDeploymentStatus } from '../../util/deploy/print-deployment-status';
import stamp from '../../util/output/stamp';
import renderLink from '../../util/output/link';
import ua from '../../util/ua';
import { getFetchDispatcher } from '../../util/fetch';
import { warnRetryAfterWait } from '../../util/rate-limit-retry';
import type { VercelClientOptions } from '@vercel/client';
import { help } from '../help';
import { redeployCommand } from './command';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { applyDeprecatedTargetFlag } from '../../util/parse-target';
import output from '../../output-manager';
import { RedeployTelemetryClient } from '../../util/telemetry/commands/redeploy';
import type {
  CustomEnvironment,
  Deployment,
  Project,
  ProjectRollingRelease,
} from '@vercel-internals/types';
import {
  getCustomEnvironments,
  pickCustomEnvironment,
} from '../../util/target/get-custom-environments';
import type { ProjectNotFound } from '../../util/errors-ts';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import { errorToString } from '@vercel/error-utils';
import { isDeploying } from '../../util/deploy/is-deploying';
import { deploymentJson } from '../../util/deploy/deployment-json';
import {
  BLOCKED_DEPLOYMENT_REASON,
  getBlockedDeploymentDetails,
  getBlockedDeploymentMessage,
  getBlockKind,
  isBlockedDeployment,
  printBlockedDeployment,
} from '../../util/deploy/blocked-deployment';
import {
  jsonNextStep,
  runWithJsonOutput,
  writeJsonFailure,
  writeJsonResult,
  writeJsonUsageError,
  type JsonWarning,
} from '../../util/json-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import {
  askToApproveCommitAuthor,
  getCommitAuthorApproval,
  APPROVE_COMMIT_AUTHOR_QUERY,
  printCommitAuthorApprovalReceipt,
} from '../../util/deploy/commit-author-approval';
import { trackCreatedId } from '../../util/telemetry/created-id';

/**
 * `vc redeploy` command
 * @param {Client} client
 * @returns {Promise<number>} Resolves an exit code; 0 on success
 */
export default async function redeploy(client: Client): Promise<number> {
  if (client.argv.includes('--json')) {
    return runWithJsonOutput(client, () => redeployDeployment(client, true));
  }
  return redeployDeployment(client, false);
}

async function redeployDeployment(
  client: Client,
  json: boolean
): Promise<number> {
  let parsedArgs = null;

  const flagsSpecification = getFlagsSpecification(redeployCommand.options);

  // Parse CLI args
  try {
    parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification);
  } catch (error) {
    if (json) {
      return writeJsonUsageError(client, error);
    }
    printError(error);
    return 2;
  }

  const telemetry = new RedeployTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  if (parsedArgs.flags['--help']) {
    telemetry.trackCliFlagHelp('redeploy');
    output.print(
      help(redeployCommand, {
        stream: client.stderr,
        columns: client.stderr.columns,
      })
    );
    return 0;
  }

  const deployIdOrUrl = parsedArgs.args[1];
  if (!deployIdOrUrl) {
    output.error(
      `Missing required deployment id or url: ${getCommandName(
        `redeploy <deployment>`
      )}`
    );
    return 1;
  }

  telemetry.trackCliArgumentDeployment(deployIdOrUrl);
  telemetry.trackCliFlagNoWait(parsedArgs.flags['--no-wait']);
  telemetry.trackCliOptionTarget(parsedArgs.flags['--target']);
  telemetry.trackCliOptionEnvironment(parsedArgs.flags['--environment']);
  telemetry.trackCliFlagApproveCommitAuthor(
    parsedArgs.flags['--approve-commit-author']
  );
  telemetry.trackCliFlagJson(parsedArgs.flags['--json']);

  if (!applyDeprecatedTargetFlag(client, parsedArgs.flags)) {
    return 2;
  }

  const contextName = await getContextName(client, {
    allowOwnerLookupFallback: true,
  });
  const noWait = !!parsedArgs.flags['--no-wait'];
  const approveCommitAuthor = !!parsedArgs.flags['--approve-commit-author'];
  const targetArgument = parsedArgs.flags['--environment'];
  const warnings: JsonWarning[] = [];

  try {
    const fromDeployment = await getDeploymentByIdOrURL({
      client,
      contextName,
      deployIdOrUrl,
    });

    let target: 'production' | 'staging' | string | null | undefined;
    let customEnvironmentSlugOrId: string | undefined;

    if (!targetArgument) {
      target = fromDeployment.target ?? undefined;
      customEnvironmentSlugOrId = fromDeployment.customEnvironment?.id;
    } else if (
      targetArgument === 'staging' ||
      targetArgument === 'production'
    ) {
      target = targetArgument;
    } else if (targetArgument === 'preview') {
      target = undefined;
    } else if (targetArgument) {
      // custom environment
      customEnvironmentSlugOrId = targetArgument;
      target = undefined;
    } else {
      target = fromDeployment.target;
    }

    let customEnvironment: CustomEnvironment | undefined;
    if (fromDeployment?.projectId && customEnvironmentSlugOrId) {
      const customEnvironments = await getCustomEnvironments(
        client,
        fromDeployment.projectId
      );
      customEnvironment = pickCustomEnvironment(
        customEnvironments,
        customEnvironmentSlugOrId
      );
    }

    if (customEnvironmentSlugOrId && !customEnvironment) {
      output.error(
        `The provided argument "${targetArgument}" is not a valid target environment.`
      );
      return 2;
    }

    if (
      fromDeployment.prebuilt &&
      fromDeployment.manualProvisioning === undefined
    ) {
      output.warning(
        [
          `Deployment ${fromDeployment.id} is a prebuilt deployment. Redeploying reuses its prebuilt output, so it is not rebuilt from source and will not use the latest environment variables or project settings.`,
          `To use the latest settings, create a new deployment instead: run ${getCommandName(
            'pull'
          )}, ${getCommandName('build')}, and ${getCommandName(
            'deploy --prebuilt'
          )} with the same ${chalk.bold('--environment')} option (for example ${chalk.bold('--environment production')}).`,
          `Learn More: ${renderLink('https://vercel.com/docs/cli/deploy#prebuilt')}`,
        ].join('\n')
      );
      warnings.push({
        reason: 'prebuilt_output_reused',
        message: `Deployment ${fromDeployment.id} is a prebuilt deployment. Redeploying reuses its prebuilt output, so it is not rebuilt from source and will not use the latest environment variables or project settings.`,
      });
    }

    const deployStamp = stamp();
    output.spinner(`Redeploying project ${fromDeployment.id}`, 0);

    const createRedeployment = (approve: boolean) =>
      client.fetch<any>(
        `/v13/deployments?forceNew=1${approve ? `&${APPROVE_COMMIT_AUTHOR_QUERY}` : ''}`,
        {
          body: {
            deploymentId: fromDeployment.id,
            meta: {
              action: 'redeploy',
            },
            name: fromDeployment.name,
            target,
            customEnvironmentSlugOrId,
          },
          method: 'POST',
        }
      );

    // The first request never carries the approval, even with
    // --approve-commit-author: only the API's refusal says whether a seat
    // changes and for whom, so the receipt can name exactly what happened.
    let deployment: any;
    try {
      deployment = await createRedeployment(false);
      if (approveCommitAuthor) {
        telemetry.trackCommitAuthorApproval('not_required');
      }
    } catch (err: unknown) {
      const approval = getCommitAuthorApproval(err);
      if (!approval) {
        throw err;
      }
      // The API created nothing, so sending the request once more with the
      // approval can't create a second deployment.
      output.stopSpinner();
      const teamSlug = fromDeployment.team?.slug;
      if (!approveCommitAuthor) {
        const answer = await askToApproveCommitAuthor(client, {
          approval,
          deploymentId: fromDeployment.id,
          teamSlug,
          rerunArgs: [
            'redeploy',
            fromDeployment.id,
            ...(noWait ? ['--no-wait'] : []),
            ...(targetArgument ? ['--environment', targetArgument] : []),
            ...(json ? ['--json'] : []),
          ],
          json,
        });
        if (answer !== 'approved') {
          telemetry.trackCommitAuthorApproval(
            answer === 130 ? 'declined' : 'needs_approval',
            approval
          );
          return answer;
        }
      }
      output.spinner(`Redeploying project ${fromDeployment.id}`, 0);
      try {
        deployment = await createRedeployment(true);
      } catch (approvedErr: unknown) {
        telemetry.trackCommitAuthorApproval('failed', approval);
        throw approvedErr;
      }
      telemetry.trackCommitAuthorApproval('added', approval);
      output.stopSpinner();
      printCommitAuthorApprovalReceipt(client, approval, teamSlug);
    }
    trackCreatedId(client, 'deployment', deployment?.id);

    output.stopSpinner();

    const previewUrl = `https://${deployment.url}`;
    let isProdDeployment: boolean = target === 'production';

    if (customEnvironmentSlugOrId && customEnvironment) {
      isProdDeployment = customEnvironment.type === 'production';
    }

    printAlignedLabel('Inspect', chalk.cyan(deployment.inspectorUrl));

    // A blocked deployment never serves its URL, so report the block before
    // the URL reaches the Preview row or stdout (`URL=$(vercel redeploy …)`).
    if (isBlockedDeployment(deployment)) {
      return reportBlockedRedeploy(
        client,
        deployment,
        json,
        fromDeployment.team?.slug
      );
    }

    // The ▲ gutter belongs on the Aliased row, which only prints when we
    // wait for alias assignment — with --no-wait it falls back to Production.
    printAlignedLabel(
      isProdDeployment ? 'Production' : 'Preview',
      chalk.cyan(previewUrl),
      isProdDeployment && noWait ? { gutter: '▲' } : {}
    );

    if (!json && !client.stdout.isTTY) {
      client.stdout.write(`https://${deployment.url}`);
    }

    if (!noWait) {
      output.spinner(
        deployment.readyState === 'QUEUED' ? 'Queued…' : 'Building…',
        0
      );
      let project: Project | ProjectNotFound | undefined;
      let rollingRelease: ProjectRollingRelease | undefined;

      if (deployment.projectId && deployment.projectId != '') {
        project = await getProjectByNameOrId(client, deployment.projectId);
        rollingRelease = (project as Project)?.rollingRelease;
      }
      if (
        deployment.readyState === 'READY' &&
        deployment.aliasAssigned &&
        !rollingRelease
      ) {
        output.spinner('Completing…', 0);

        // The status polling loop is skipped, so render the Aliased row
        // (and its ▲ gutter) here instead of in the alias-assigned handler.
        if (
          deployment.target === 'production' &&
          deployment.alias &&
          deployment.alias.length > 0
        ) {
          output.stopSpinner();
          const primaryDomain = deployment.alias[0];
          const prodUrl = `https://${primaryDomain}`;
          printAlignedLabel('Aliased', chalk.cyan(prodUrl), { gutter: '▲' });
        }
      } else {
        try {
          const clientOptions: VercelClientOptions = {
            dispatcher: getFetchDispatcher(),
            apiUrl: client.apiUrl,
            debug: output.debugEnabled,
            path: '', // unused by checkDeploymentStatus()
            teamId: fromDeployment.team?.id,
            token: client.authConfig.token!,
            getAuthHeaders: client.getAuthHeaders,
            userAgent: ua,
            noRetry: client.noRetry,
            onRetryAfterWait: warnRetryAfterWait,
          };

          for await (const event of checkDeploymentStatus(
            deployment,
            clientOptions
          )) {
            if (event.type === 'building') {
              output.spinner('Building…', 0);
            } else if (event.type === 'ready' && rollingRelease) {
              output.spinner('Releasing…', 0);
              output.stopSpinner();
              deployment = event.payload;
              break;
            } else if (
              event.type === 'ready' &&
              ((event.payload as any).checksState
                ? (event.payload as any).checksState === 'completed'
                : true)
            ) {
              output.spinner('Completing…', 0);
            } else if (event.type === 'checks-running') {
              output.spinner('Running Checks…', 0);
            } else if (
              event.type === 'alias-assigned' ||
              event.type === 'checks-conclusion-failed'
            ) {
              output.stopSpinner();

              if (
                event.type === 'alias-assigned' &&
                !Array.isArray(event.payload) &&
                event.payload.target === 'production' &&
                event.payload.alias &&
                event.payload.alias.length > 0
              ) {
                const primaryDomain = event.payload.alias[0];
                const prodUrl = `https://${primaryDomain}`;
                printAlignedLabel('Aliased', chalk.cyan(prodUrl), {
                  gutter: '▲',
                });
              }

              deployment = event.payload;
              break;
            } else if (event.type === 'canceled') {
              output.stopSpinner();
              output.print('The deployment has been canceled.\n');
              if (json) {
                return writeJsonFailure(client, {
                  status: AGENT_STATUS.ERROR,
                  reason: 'deployment_canceled',
                  message: 'The deployment has been canceled.',
                  data: { deployment: deploymentJson(deployment) },
                });
              }
              return 1;
            } else if (event.type === 'blocked') {
              // A blocked deployment never builds. It's reported below.
              output.stopSpinner();
              deployment = event.payload;
              break;
            } else if (event.type === 'error') {
              output.stopSpinner();

              const now = new Now({
                client,
                currentTeam: fromDeployment.team?.id,
              });
              const error = await now.handleDeploymentError(event.payload, {
                env: {},
              });
              throw error;
            }
          }
        } catch (err: unknown) {
          if (json) {
            const isStatusUnavailable =
              err instanceof Error &&
              'code' in err &&
              err.code === 'deployment_status_unavailable';
            return writeJsonFailure(client, {
              status: AGENT_STATUS.ERROR,
              reason: isStatusUnavailable
                ? AGENT_REASON.UNKNOWN_OUTCOME
                : 'deploy_failed',
              ...(isStatusUnavailable && { retryable: false }),
              message: errorToString(err),
              next: [
                jsonNextStep(
                  client,
                  isStatusUnavailable
                    ? ['inspect', deployment.id]
                    : ['inspect', deployment.id, '--logs'],
                  isStatusUnavailable
                    ? 'Check deployment status'
                    : 'Print the build logs'
                ),
              ],
              data: {
                deployment: deploymentJson(deployment),
                ...(isStatusUnavailable && {
                  deploymentId: deployment.id,
                  remote: 'may_continue',
                }),
              },
            });
          }
          output.prettyError(err);
          process.exit(1);
        }
      }
    }

    if (isBlockedDeployment(deployment)) {
      return reportBlockedRedeploy(
        client,
        deployment,
        json,
        fromDeployment.team?.slug
      );
    }

    if (json) {
      return writeRedeployResult(client, deployment, noWait, warnings);
    }

    return printDeploymentStatus(
      client,
      deployment,
      deployStamp,
      noWait,
      false
    );
  } catch (err: unknown) {
    if (json) {
      // `runWithJsonOutput` turns it into the error document.
      throw err;
    }
    output.prettyError(err);
    if (isErrnoException(err) && err.code === 'ERR_INVALID_TEAM') {
      output.error(
        `Use ${chalk.bold('vc switch')} to change your current team`
      );
    }
    return 1;
  }
}

/**
 * The `--json` result of a redeploy: `redeployed` once the new deployment is
 * ready, or `accepted` with `--no-wait` while it still builds. A deployment
 * that didn't become ready is an error, like the human output.
 */
function writeRedeployResult(
  client: Client,
  deployment: Parameters<typeof deploymentJson>[0],
  noWait: boolean,
  warnings: JsonWarning[]
): number {
  const extra = warnings.length > 0 ? { warnings } : {};
  if (noWait && isDeploying(deployment.readyState!)) {
    return writeJsonResult(client, {
      deployment: deploymentJson(deployment),
      outcome: 'accepted',
      ...extra,
      next: [
        jsonNextStep(
          client,
          ['inspect', deployment.id, '--wait'],
          'Wait for the deployment to be ready'
        ),
      ],
    });
  }
  if (deployment.readyState !== 'READY') {
    return writeJsonFailure(client, {
      status: AGENT_STATUS.ERROR,
      reason: 'build_failed',
      message: 'Your deployment failed.',
      next: [
        jsonNextStep(
          client,
          ['inspect', deployment.id, '--logs'],
          'Print the build logs'
        ),
      ],
      data: { deployment: deploymentJson(deployment) },
    });
  }
  return writeJsonResult(client, {
    deployment: deploymentJson(deployment),
    outcome: 'redeployed',
    ...extra,
    next: [
      jsonNextStep(
        client,
        ['inspect', deployment.id],
        'Inspect the deployment'
      ),
    ],
  });
}

/**
 * Reports a redeploy the API created as `BLOCKED`, for example by a
 * Deployment Policy rule that doesn't allow CLI deployments. It never builds,
 * and redeploying again would be blocked the same way, so `redeploy` is never
 * suggested. Only a team access block suggests an invite.
 */
function reportBlockedRedeploy(
  client: Client,
  deployment: Pick<Deployment, 'id'> &
    Partial<
      Pick<
        Deployment,
        | 'url'
        | 'name'
        | 'target'
        | 'readyState'
        | 'inspectorUrl'
        | 'projectId'
        | 'readyStateReason'
        | 'errorLink'
        | 'seatBlock'
      >
    >,
  json: boolean,
  teamSlug: string | undefined
): number {
  if (json) {
    return writeJsonFailure(client, {
      status: AGENT_STATUS.ERROR,
      reason: BLOCKED_DEPLOYMENT_REASON,
      message: getBlockedDeploymentMessage(deployment),
      userActionRequired: true,
      next: getBlockedRedeployNext(client, deployment),
      data: {
        deployment: deploymentJson(deployment),
        blocked: getBlockedDeploymentDetails(deployment, teamSlug),
      },
    });
  }
  printBlockedDeployment(client, deployment, teamSlug);
  return 1;
}

function getBlockedRedeployNext(
  client: Client,
  deployment: Pick<Deployment, 'id'> & Partial<Pick<Deployment, 'seatBlock'>>
) {
  switch (getBlockKind(deployment)) {
    case 'team_access':
      return [
        jsonNextStep(
          client,
          ['teams', 'invite', '<EMAIL>'],
          'Only after the user approves: invite the commit author to the team'
        ),
      ];
    case 'commit_author':
      return [];
    default:
      return [
        jsonNextStep(
          client,
          ['inspect', deployment.id],
          'See why the deployment was blocked'
        ),
      ];
  }
}
