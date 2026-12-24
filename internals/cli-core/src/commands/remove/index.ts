import chalk from 'chalk';
import ms from 'ms';
import plural from 'pluralize';
import Sema from 'async-sema';
import { remoteText } from '../../util/output/remote-text';
import getAliases from '../../util/alias/get-aliases';
import elapsed from '../../util/output/elapsed';
import { normalizeURL } from '../../util/url';
import { getContextName } from '../../util/get-scope';
import { isValidName } from '../../util/is-valid-name';
import removeProject from '../../util/projects/remove-project';
import getProjectByIdOrName from '../../util/projects/get-project-by-id-or-name';
import getDeployment from '../../util/get-deployment';
import getDeploymentsByProjectId from '../../util/deploy/get-deployments-by-project-id';
import { getCommandName } from '../../util/pkg-name';
import { parseArguments } from '../../util/get-args';
import { printError } from '../../util/error';
import type Client from '../../util/client';
import type { Alias, Deployment, Project } from '@vercel-internals/types';
import { NowError } from '../../util/now-error';
import { help } from '../help';
import { removeCommand } from './command';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { RemoveTelemetryClient } from '../../util/telemetry/commands/remove';
import output from '../../output-manager';
import { RateLimitGate, removeDeployment } from './remove-deployment';
import { requireApproval } from '../../util/approval';

type DeploymentWithAliases = Deployment & {
  aliases: Alias[];
};

// The API allows `REMOVE_RATE_LIMIT` deployment removals per team in each
// `REMOVE_RATE_LIMIT_WINDOW_MINUTES` window.
const REMOVE_RATE_LIMIT = 200;
const REMOVE_RATE_LIMIT_WINDOW_MINUTES = 10;
// Bounded so a large batch waits for free slots instead of sending every
// request at once and burning each one's retry budget on the same window.
const REMOVE_CONCURRENCY = 10;
const LOOKUP_CONCURRENCY = 10;
const RETENTION_DOCS_URL = 'https://vercel.com/docs/deployment-retention';

export default async function remove(client: Client) {
  const telemetryClient = new RemoveTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs = null;

  const flagsSpecification = getFlagsSpecification(removeCommand.options);

  // Parse CLI args
  try {
    parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }

  if (parsedArgs.flags['--help']) {
    telemetryClient.trackCliFlagHelp('remove');
    output.print(
      help(removeCommand, {
        stream: client.stderr,
        columns: client.stderr.columns,
      })
    );
    return 0;
  }

  const ids = parsedArgs.args.slice(1);
  const hard = parsedArgs.flags['--hard'];
  const safe = parsedArgs.flags['--safe'];
  telemetryClient.trackCliArgumentNameOrDeploymentId(ids);
  telemetryClient.trackCliFlagSafe(safe);
  telemetryClient.trackCliFlagHard(hard);
  telemetryClient.trackCliOptionConfirmName(parsedArgs.flags['--confirm-name']);
  telemetryClient.trackCliFlagYes(parsedArgs.flags['--yes']);

  const { success, error, log } = output;

  if (ids.length < 1) {
    error(`${getCommandName('rm')} expects at least one argument`);
    output.print(
      help(removeCommand, {
        stream: client.stderr,
        columns: client.stderr.columns,
      })
    );
    return 2;
  }

  const invalidName = ids.find(name => !isValidName(name));

  if (invalidName) {
    error(
      `The provided argument "${invalidName}" is not a valid deployment or project`
    );
    return 2;
  }

  const contextName = await getContextName(client);

  output.spinner(
    `Fetching deployment(s) ${ids
      .map(id => `"${id}"`)
      .join(' ')} in ${chalk.bold(contextName)}`
  );

  let aliases: Alias[][];
  let projects: Project[];
  let deployments: DeploymentWithAliases[];
  let matchedIds: string[];
  const findStart = Date.now();
  const lookupSema = new Sema(LOOKUP_CONCURRENCY);
  const lookup = async <T>(fn: () => Promise<T>): Promise<T> => {
    await lookupSema.acquire();
    try {
      return await fn();
    } finally {
      lookupSema.release();
    }
  };

  try {
    const searchFilter = (d: Deployment) =>
      ids.some(
        id =>
          d &&
          !(d instanceof NowError) &&
          (d.id === id || d.name === id || d.url === normalizeURL(id))
      );

    const [deploymentList, projectList] = await Promise.all<any>([
      Promise.all(
        ids.map(async idOrHost => {
          if (!contextName) {
            throw new Error('Context name is not defined');
          }
          return lookup(() =>
            getDeployment(client, contextName, idOrHost)
          ).catch(err => err);
        })
      ),
      Promise.all(
        ids.map(async idOrName =>
          lookup(() => getProjectByIdOrName(client, idOrName))
        )
      ),
    ]);

    deployments = deploymentList.filter((d: any) => searchFilter(d));

    projects = projectList.filter((d: any) => searchFilter(d));

    // The arguments that matched something: what the approval names.
    matchedIds = ids.filter(
      (id, i) =>
        deployments.includes(deploymentList[i]) ||
        projects.includes(projectList[i])
    );

    // When `--safe` is set we want to replace all projects
    // with deployments to verify the aliases
    if (safe) {
      const projectDeployments = await Promise.all(
        projects.map(project => {
          return lookup(() =>
            getDeploymentsByProjectId(client, project.id, {
              max: 201,
              continue: true,
            })
          );
        })
      );

      // only process the first 201 projects
      const to = Math.min(projectDeployments.length, 201);
      for (let i = 0; i < to; i++) {
        for (const pDepl of projectDeployments[i]) {
          const depl = pDepl as DeploymentWithAliases;
          depl.aliases = [];
          deployments.push(depl);
        }
      }

      projects = [];
    } else {
      // Remove all deployments that are included in the projects
      deployments = deployments.filter(
        d => !projects.some(p => p.name === d.name)
      );
    }

    aliases = await Promise.all(
      deployments.map(async depl => {
        const { aliases } = await lookup(() => getAliases(client, depl.id));
        return aliases;
      })
    );
  } finally {
    output.stopSpinner();
  }

  deployments = deployments.filter((match, i) => {
    if (safe && aliases[i].length > 0) {
      return false;
    }

    match.aliases = aliases[i];
    return true;
  });

  if (deployments.length === 0 && projects.length === 0) {
    const safeUnaliased = parsedArgs.flags['--safe'] ? 'unaliased' : 'any';
    const stylizedIds = ids.map(id => chalk.bold(`"${id}"`)).join(', ');
    const commandName = getCommandName('projects ls');
    log(
      `Could not find ${safeUnaliased} deployments or projects matching ${stylizedIds}. Run ${commandName} to list.`
    );
    return 1;
  }

  log(
    `Found ${deploymentsAndProjects(deployments, projects)} for removal in ` +
      `${chalk.bold(contextName)} ${elapsed(Date.now() - findStart)}`
  );

  let retentionHintShown = false;
  const showRetentionHint = () => {
    if (retentionHintShown) {
      return;
    }
    retentionHintShown = true;
    output.log(
      `To delete old deployments automatically, set a deployment retention policy: ${RETENTION_DOCS_URL}`
    );
  };

  if (deployments.length > REMOVE_RATE_LIMIT) {
    const minutes =
      (Math.ceil(deployments.length / REMOVE_RATE_LIMIT) - 1) *
      REMOVE_RATE_LIMIT_WINDOW_MINUTES;
    output.warning(
      `Vercel removes up to ${REMOVE_RATE_LIMIT} deployments every ${REMOVE_RATE_LIMIT_WINDOW_MINUTES} minutes per team, so removing ${deployments.length} deployments will take at least ${minutes} minutes.`
    );
    showRetentionHint();
  }

  // Every deployment, alias, and project it deletes is an effect, so a person
  // approving an agent's run sees the same list as the terminal preview.
  const approval = await requireApproval(
    client,
    removeCommand.consequence,
    {
      kind: 'delete',
      noun: deploymentsAndProjects(deployments, projects),
      // One name for each argument, however many times it was given.
      target: [...new Set(matchedIds)],
      team: contextName,
      effects: [
        ...deployments.flatMap(depl => [
          `Deletes deployment ${depl.id} (https://${depl.url}).`,
          ...depl.aliases.map(
            ({ alias }) =>
              `Removes the alias https://${alias} from ${depl.url}.`
          ),
        ]),
        ...projects.map(
          project =>
            `Deletes project ${project.name} and all of its deployments and aliases.`
        ),
      ],
    },
    parsedArgs.flags,
    {
      // What people and scripts got before: no JSON, and exit 1 when the
      // answer isn't yes, at a terminal or piped.
      legacy: {
        stopExitCode: 1,
        stopStatus: false,
        declineExitCode: 1,
        pipedAnswer: true,
        pipedDeclineExitCode: 1,
      },
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  const start = Date.now();
  const total = deployments.length + projects.length;
  const label = deploymentsAndProjects(deployments, projects);
  // Report every 10% so non-TTY output gets a bounded number of lines.
  const progressStep = Math.max(1, Math.ceil(total / 10));
  let done = 0;
  let finished = false;

  const showProgress = () => {
    if (!finished) {
      output.spinner(`Removing ${label}… ${done} of ${total} done`);
    }
  };

  // Removals share one rate limit, so the gate announces each pause once.
  const gate = new RateLimitGate(waitMs => {
    if (finished) {
      return;
    }
    const seconds = Math.max(1, Math.ceil(waitMs / 1000));
    output.warning(
      `Vercel API rate limit reached. Continuing automatically in ${ms(seconds * 1000, { long: true })}…`
    );
    showRetentionHint();
    showProgress();
  });

  const sema = new Sema(REMOVE_CONCURRENCY);
  const failures: { name: string; error: unknown }[] = [];
  const removedDeployments: DeploymentWithAliases[] = [];
  const removedProjects: Project[] = [];
  // Every removal settles on its own, so one failure never leaves the rest
  // running unreported in the background.
  const withSlot = async (name: string, fn: () => Promise<unknown>) => {
    await sema.acquire();
    try {
      await fn();
      return true;
    } catch (error: unknown) {
      failures.push({ name, error });
      return false;
    } finally {
      sema.release();
      done++;
      if (done % progressStep === 0 && done < total) {
        showProgress();
      }
    }
  };

  showProgress();
  try {
    await Promise.all([
      ...deployments.map(async depl => {
        if (
          await withSlot(depl.url, () =>
            removeDeployment(client, depl.id, { hard: Boolean(hard), gate })
          )
        ) {
          removedDeployments.push(depl);
        }
      }),
      ...projects.map(async project => {
        if (
          await withSlot(project.name, () => removeProject(client, project.id))
        ) {
          removedProjects.push(project);
        }
      }),
    ]);
  } finally {
    finished = true;
    output.stopSpinner();
  }

  if (removedDeployments.length > 0 || removedProjects.length > 0) {
    success(
      `Removed ${deploymentsAndProjects(removedDeployments, removedProjects)} ` +
        `${elapsed(Date.now() - start)}`
    );

    removedDeployments.forEach(depl => {
      // consider changing to `output.log`
      output.print(`${chalk.gray('-')} ${chalk.bold(depl.url)}\n`);
    });

    removedProjects.forEach((project: Project) => {
      // consider changing to `output.log`
      output.print(`${chalk.gray('-')} ${chalk.bold(project.name)}\n`);
    });
  }

  if (failures.length > 0) {
    error(`Failed to remove ${failures.length} of ${total}:`);
    for (const failure of failures) {
      const reason =
        failure.error instanceof Error
          ? failure.error.message
          : String(failure.error);
      output.print(
        `${chalk.gray('-')} ${chalk.bold(failure.name)}: ${remoteText(reason)}\n`
      );
    }
    return 1;
  }

  return 0;
}

function deploymentsAndProjects(
  deployments: DeploymentWithAliases[],
  projects: Project[],
  conjunction = 'and'
) {
  if (!projects || projects.length === 0) {
    return `${plural('deployment', deployments.length, true)}`;
  }

  if (!deployments || deployments.length === 0) {
    return `${plural('project', projects.length, true)}`;
  }

  return (
    `${plural('deployment', deployments.length, true)} ` +
    `${conjunction} ${plural('project', projects.length, true)}`
  );
}
