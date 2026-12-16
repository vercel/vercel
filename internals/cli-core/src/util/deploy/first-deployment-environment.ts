import type { Org, Project } from '@vercel-internals/types';
import type Client from '../client';
import output from '../../output-manager';
import { writeActionRequired } from '../agent-output';
import { AGENT_REASON } from '../agent-output-constants';

/*
 * The API assigns a project's first deployment to Production, whatever
 * environment the request names (unless the team has preview-first
 * deployments, which the CLI can't see). A deploy that asked for Preview or a
 * custom environment must not become Production and take the production alias
 * silently, so deploy stops before anything happens and offers `--prod`.
 *
 * Remove this once the API honors an explicit Preview on a first deployment.
 */

/**
 * Deploy shows this before a deploy without an environment creates a project.
 * The API assigns the project's first deployment to Production.
 */
export const FIRST_DEPLOYMENT_PRODUCTION_NOTICE =
  'This is the project\u2019s first deployment, so it will go to production.';

/** Whether `target` is an environment a first deployment can't go to. */
export function isNonProductionTarget(
  target: string | undefined
): target is string {
  return Boolean(target) && target !== 'production';
}

/** Whether the project has any deployment. */
export async function hasDeployment(
  client: Client,
  org: Org,
  projectId: string
): Promise<boolean> {
  const { deployments } = await client.fetch<{ deployments: unknown[] }>(
    `/v6/deployments?projectId=${encodeURIComponent(projectId)}&limit=1`,
    { accountId: org.id }
  );
  return deployments.length > 0;
}

/**
 * Whether an existing project already has a deployment. A failed lookup
 * counts as deployed, so it never blocks a deploy.
 *
 * `listedDeployments` skips the lookup when non-empty. Pass it only from a
 * project the API returned: a link built from `.vercel/project.json` copies
 * that file's fields, so a planted list there would bypass the check.
 */
export async function hasEarlierDeployment(
  client: Client,
  org: Org,
  projectId: string,
  listedDeployments?: Project['latestDeployments']
): Promise<boolean> {
  if (listedDeployments?.length) {
    return true;
  }
  try {
    return await hasDeployment(client, org, projectId);
  } catch (err) {
    output.debug(`Couldn't check the project for earlier deployments: ${err}`);
    return true;
  }
}

/**
 * Prints why a first deployment can't go to `target`, with the same deploy
 * using `--prod`, and returns the exit code. Nothing has been created or
 * uploaded at this point.
 */
export function refuseFirstDeployment(
  client: Client,
  {
    target,
    newProject,
    prodCommand,
    prepareCommands = [],
  }: {
    target: string;
    /** The deploy would create the project. */
    newProject: boolean;
    /** The same deploy with `--prod` in place of the environment. */
    prodCommand: { command: string; note?: string };
    /**
     * For `--prebuilt`: the steps that make a Production build first, since
     * output built for another environment can't be deployed to Production.
     */
    prepareCommands?: Array<{ command: string; action: string }>;
  }
): number {
  const environment = target === 'preview' ? 'Preview' : target;
  const cause = newProject
    ? 'This deploy would create a new project'
    : 'This project has no deployments yet';
  const recovery = prepareCommands.length
    ? 'pull its Production settings, build again with --prod, then retry with --prod'
    : 'retry with --prod';
  const message = `Can't create a ${environment} deployment. ${cause}, and a project's first deployment is assigned to Production. To deploy to Production, ${recovery}. Later deployments can use --environment ${target}.`;
  const note = prodCommand.note ? `; ${prodCommand.note}` : '';
  const steps = prepareCommands.length
    ? [
        ...prepareCommands,
        {
          command: prodCommand.command,
          action: `deploy the build to Production${note}`,
        },
      ]
    : [
        {
          command: prodCommand.command,
          action: `deploy to Production instead${note}`,
        },
      ];
  if (client.nonInteractive) {
    writeActionRequired(client, {
      status: 'action_required',
      reason: AGENT_REASON.FIRST_DEPLOYMENT_PRODUCTION,
      message,
      userActionRequired: true,
      hint: 'Ask the user before deploying to Production.',
      next: steps.map((step, i) => ({
        command: step.command,
        when:
          i === 0
            ? `Only after the user approves: ${step.action}`
            : `Then ${step.action}`,
      })),
    });
  }
  output.error(
    `${message}\n\n${steps.map((step, i) => `${i === 0 ? 'To' : 'Then'} ${step.action}:\n  ${step.command}`).join('\n')}`
  );
  return 1;
}
