import ms from 'ms';
import chalk from 'chalk';
import title from 'title';
import table from '../../util/output/table';
import { parseArguments } from '../../util/get-args';
import { printError } from '../../util/error';
import elapsed from '../../util/output/elapsed';
import toHost from '../../util/to-host';
import parseMeta from '../../util/parse-meta';
import parsePolicy from '../../util/parse-policy';
import { isValidName } from '../../util/is-valid-name';
import getCommandFlags from '../../util/get-command-flags';
import { getCommandName, getCommandNamePlain } from '../../util/pkg-name';
import type Client from '../../util/client';
import { getContextName } from '../../util/get-scope';
import { ProjectNotFound } from '../../util/errors-ts';
import { isErrnoException } from '@vercel/error-utils';
import { help } from '../help';
import { listCommand } from './command';
import {
  type DeploymentsPage,
  getLinkedProjectWithDeployments,
  type EarlyDeployments,
  type LinkedDeployments,
  requestDeployments,
} from './linked-deployments';
import parseTarget, { warnDeprecatedProdFlag } from '../../util/parse-target';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getDeployment from '../../util/get-deployment';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import { isForbiddenLookup } from '../../util/projects/link';
import { getAppTokenTeam } from '../../util/app';
import { formatProject } from '../../util/projects/format-project';
import { formatEnvironment } from '../../util/target/format-environment';
import { ListTelemetryClient } from '../../util/telemetry/commands/list';
import { exitWithNonInteractiveError } from '../../util/agent-output';
import { validateLsArgs } from '../../util/validate-ls-args';
import { validateJsonOutput } from '../../util/output-format';
import { AGENT_REASON } from '../../util/agent-output-constants';
import {
  type DeprecatedOptionWarning,
  withWarnings,
} from '../../util/renamed-option';
import {
  getPaginationOpts,
  InvalidNextError,
} from '../../util/get-pagination-opts';
import { printNextPageCommand } from '../../util/pagination';
import type {
  Deployment,
  PaginationOptions,
  Project,
} from '@vercel-internals/types';
import output from '../../output-manager';

function toDate(timestamp: number): string {
  const date = new Date(timestamp);
  const options: Intl.DateTimeFormatOptions = {
    year: '2-digit',
    month: '2-digit',
    day: '2-digit',
  };

  // The locale 'en-US' ensures the format is MM/DD/YY
  return date.toLocaleDateString('en-US', options);
}

export default async function list(client: Client) {
  const { print, log, error, note, debug, spinner } = output;

  let parsedArgs = null;

  const flagsSpecification = getFlagsSpecification(listCommand.options);

  try {
    parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }

  const telemetry = new ListTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  if (parsedArgs.flags['--help']) {
    telemetry.trackCliFlagHelp('list');
    print(
      help(listCommand, {
        stream: client.stderr,
        columns: client.stderr.columns,
      })
    );
    return 0;
  }

  const validationResult = validateLsArgs({
    commandName: 'ls [app]',
    args: parsedArgs.args,
    maxArgs: 2,
    exitCode: 2,
  });
  if (validationResult !== 0) {
    return validationResult;
  }

  const formatResult = validateJsonOutput(parsedArgs.flags);
  if (!formatResult.valid) {
    error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  telemetry.trackCliFlagAll(parsedArgs.flags['--all']);
  telemetry.trackCliFlagProd(parsedArgs.flags['--prod']);
  telemetry.trackCliFlagYes(parsedArgs.flags['--yes']);
  telemetry.trackCliOptionEnvironment(parsedArgs.flags['--environment']);
  telemetry.trackCliOptionMeta(parsedArgs.flags['--meta']);
  telemetry.trackCliOptionNext(parsedArgs.flags['--next']);
  telemetry.trackCliOptionLimit(parsedArgs.flags['--limit']);
  telemetry.trackCliOptionFormat(parsedArgs.flags['--format']);
  telemetry.trackCliOptionPolicy(parsedArgs.flags['--policy']);
  telemetry.trackCliOptionStatus(parsedArgs.flags['--status']);

  if ('--confirm' in parsedArgs.flags) {
    telemetry.trackCliFlagConfirm(parsedArgs.flags['--confirm']);
  }
  // Listing never asked for confirmation, so `--yes` and its old `--confirm`
  // alias never did anything.
  const yesWarnings: DeprecatedOptionWarning[] = [
    parsedArgs.flags['--yes'] && typedFlag(client.argv, '--yes', '-y'),
    parsedArgs.flags['--confirm'] && typedFlag(client.argv, '--confirm', '-c'),
  ]
    .filter((typed): typed is string => typeof typed === 'string')
    .map(typed => ({
      reason: AGENT_REASON.DEPRECATED,
      message: `${typed} is deprecated for this command and has no effect. Remove it.`,
    }));
  if (!asJson) {
    for (const warning of yesWarnings) {
      output.warning(warning.message);
    }
  }

  const meta = parseMeta(parsedArgs.flags['--meta']);
  const policy = parsePolicy(parsedArgs.flags['--policy']);

  warnDeprecatedProdFlag(client, parsedArgs.flags);
  const target = parseTarget({
    flagName: 'environment',
    flags: parsedArgs.flags,
  });

  const statusFlag = parsedArgs.flags['--status'];
  let status: string | undefined;
  if (statusFlag) {
    // Validate status values
    const validStatuses = [
      'BUILDING',
      'ERROR',
      'INITIALIZING',
      'QUEUED',
      'READY',
      'CANCELED',
      'BLOCKED',
    ];
    const statusValues = statusFlag.split(',').map(s => s.trim().toUpperCase());
    const invalidStatuses = statusValues.filter(
      s => !validStatuses.includes(s)
    );

    if (invalidStatuses.length > 0) {
      error(
        `Invalid status values: ${invalidStatuses.join(', ')}. Valid values are: ${validStatuses.join(', ')}`
      );
      return 1;
    }

    status = statusValues.join(',');
  }

  // Read now so the deployments request for a linked project or `<app>` can go
  // out early, but a bad value is still reported after the project lookup, as
  // before.
  let paginationError: unknown;
  let nextTimestamp: number | undefined;
  let limitFlag: number | undefined;
  try {
    [nextTimestamp, limitFlag] = getPaginationOpts(parsedArgs.flags);
  } catch (err: unknown) {
    paginationError = err;
  }
  const limit = limitFlag ?? 20;

  const getDeploymentsQuery = (projectId?: string) => {
    const query = new URLSearchParams({ limit: String(limit) });
    if (projectId) {
      query.set('projectId', projectId);
    }
    for (const [k, v] of Object.entries(meta)) {
      query.set(`meta-${k}`, v);
    }
    for (const [k, v] of Object.entries(policy)) {
      query.set(`policy-${k}`, v);
    }

    if (nextTimestamp) {
      query.set('until', String(nextTimestamp));
    }

    if (target) {
      query.set('target', target);
    }

    if (status) {
      query.set('state', status);
    }
    return query;
  };

  let project: Project | undefined;
  let pagination: PaginationOptions | undefined;
  let contextName = '';
  let app: string | undefined = parsedArgs.args[1];
  const deployments: Deployment[] = [];
  let singleDeployment = false;
  let earlyDeployments: LinkedDeployments | undefined;
  let earlyApp:
    | { request: EarlyDeployments; team: string | undefined }
    | undefined;
  const allFlag = parsedArgs.flags['--all'];
  let showAllProjects = false;

  // Validate that --all and app argument are not used together
  if (allFlag && app) {
    error('Cannot use --all option with a project argument');
    return 2;
  }

  if (app) {
    if (!isValidName(app)) {
      error(`The provided argument "${app}" is not a valid project name`);
      return 2;
    }
    telemetry.trackCliArgumentApp(app);

    if (app.includes('.')) {
      // `app` looks like a hostname / URL, so fetch the deployment
      // from the API and retrieve the project ID from the deployment
      try {
        contextName = await getContextName(client, {
          allowOwnerLookupFallback: true,
        });
      } catch (err: unknown) {
        if (
          isErrnoException(err) &&
          (err.code === 'NOT_AUTHORIZED' || err.code === 'TEAM_DELETED')
        ) {
          error(err.message);
          return 1;
        }
      }
      if (!contextName) {
        error('No context name found');
        return 1;
      }

      const host = toHost(app);
      const deployment = await getDeployment(client, contextName, host);
      if (!deployment.projectId) {
        error(`Could not find a deployment for "${host}"`);
        return 1;
      }
      app = deployment.projectId;
      note(
        `We suggest using ${getCommandName(
          'inspect <deployment>'
        )} for retrieving details about a single deployment`
      );
      deployments.push(deployment);
      singleDeployment = true;
    }
    // The deployments API takes a project name or ID, so this request goes
    // out alongside the project lookup instead of waiting for it.
    const early =
      !singleDeployment && paginationError === undefined
        ? requestDeployments(client, getDeploymentsQuery(app))
        : undefined;
    let p: Awaited<ReturnType<typeof getProjectByNameOrId>>;
    let forbidden: unknown;
    try {
      p = await getProjectByNameOrId(client, app);
    } catch (err: unknown) {
      if (!isForbiddenLookup(err)) {
        early?.cancel();
        throw err;
      }
      forbidden = err;
      p = new ProjectNotFound(app);
    }
    // The API answers 404 or 403 for a project the token can't read. An app
    // token bound to the team lists its deployments by the name or ID it was
    // given, which the deployments API also takes.
    if (p instanceof ProjectNotFound) {
      const appTeam = await getAppTokenTeam(client);
      const team = client.config.currentTeam;
      if (appTeam && (!team || team === appTeam.id)) {
        p = {
          id: app,
          name: app,
          accountId: appTeam.id,
          createdAt: 0,
          updatedAt: 0,
        };
      } else if (forbidden) {
        early?.cancel();
        throw forbidden;
      }
    }
    if (p instanceof ProjectNotFound) {
      early?.cancel();
      exitWithNonInteractiveError(client, p, 1, {
        variant: 'list',
        projectName: app,
      });
      error(`The provided argument "${app}" is not a valid project name`);
      return 1;
    }
    project = p;
    if (early) {
      // The team both requests went to (a run without one chose it for the
      // first request), so a later change of team discards this one.
      earlyApp = { request: early, team: client.config.currentTeam };
    }
  } else if (allFlag) {
    // Explicit --all flag: show all deployments
    showAllProjects = true;
  } else {
    // No app argument and no --all flag: try to get linked project
    const linked = await getLinkedProjectWithDeployments(
      client,
      paginationError === undefined ? getDeploymentsQuery : undefined
    );
    const { link } = linked;
    earlyDeployments = linked.deployments;
    if (link.status === 'error') {
      return link.exitCode;
    }
    if (link.status === 'linked') {
      project = link.project;
      client.config.currentTeam = link.org.id;
    } else {
      // Not linked - default to showing all deployments
      showAllProjects = true;
    }
  }

  if (!contextName) {
    try {
      contextName = await getContextName(client, {
        allowOwnerLookupFallback: true,
      });
    } catch (err: unknown) {
      if (
        isErrnoException(err) &&
        (err.code === 'NOT_AUTHORIZED' || err.code === 'TEAM_DELETED')
      ) {
        earlyApp?.request.cancel();
        error(err.message);
        return 1;
      }
    }
  }

  if (earlyApp && project) {
    if (client.config.currentTeam === earlyApp.team) {
      earlyDeployments = {
        // Later pages, or a retry of a failed first page, use the project's ID
        // as before.
        pages: earlyApp.request.pages(getDeploymentsQuery(project.id)),
        sentAt: earlyApp.request.sentAt,
      };
    } else {
      earlyApp.request.cancel();
    }
  }

  if (paginationError !== undefined) {
    printError(paginationError);
    return paginationError instanceof InvalidNextError ? 2 : 1;
  }

  const projectSlugLink = project
    ? formatProject(contextName, project.name)
    : null;

  if (!singleDeployment) {
    if (!asJson) {
      spinner(`Fetching deployments in ${chalk.bold(contextName)}`);
    }
    const start = earlyDeployments?.sentAt ?? Date.now();

    debug('Fetching deployments');

    const pages =
      earlyDeployments?.pages ??
      client.fetchPaginated<DeploymentsPage>(
        `/v6/deployments?${getDeploymentsQuery(project?.id)}`
      );
    for await (const chunk of pages) {
      deployments.push(...chunk.deployments);
      pagination = chunk.pagination;
      if (deployments.length >= limit) {
        break;
      }
    }
    deployments.length = Math.min(deployments.length, limit);

    // we don't output the table headers if we have no deployments
    if (!deployments.length) {
      if (asJson) {
        const jsonOutput = withWarnings(
          { deployments: [], pagination, contextName },
          yesWarnings
        );
        client.stdout.write(`${JSON.stringify(jsonOutput, null, 2)}\n`);
      } else {
        log(`No deployments found under ${chalk.bold(contextName)}.`);
      }
      return 0;
    }

    if (!asJson) {
      const deploymentsLabel =
        target === 'production' ? 'Production deployments' : 'Deployments';
      if (showAllProjects) {
        log(
          `${deploymentsLabel} under ${chalk.bold(contextName)} ${elapsed(Date.now() - start)}`
        );
      } else {
        log(
          `${deploymentsLabel} for ${projectSlugLink} ${elapsed(Date.now() - start)}`
        );
      }
    }
  }

  if (asJson) {
    const jsonOutput = {
      contextName,
      deployments: deployments.sort(sortByCreatedAt).map(dep => ({
        id: dep.id,
        url: dep.url,
        name: dep.name,
        state: dep.readyState,
        target: dep.target,
        customEnvironment: dep.customEnvironment
          ? {
              id: dep.customEnvironment.id,
              slug: dep.customEnvironment.slug,
            }
          : undefined,
        createdAt: dep.createdAt,
        buildingAt: dep.buildingAt,
        ready: dep.ready,
        creator: dep.creator
          ? {
              uid: dep.creator.uid,
              username: dep.creator.username,
              type: dep.creator.type,
              name: dep.creator.name,
            }
          : undefined,
        meta: dep.meta,
      })),
      pagination,
    };
    client.stdout.write(
      `${JSON.stringify(withWarnings(jsonOutput, yesWarnings), null, 2)}\n`
    );
    return 0;
  }

  const headers = ['Age', 'Project', 'Deployment', 'Status', 'Environment'];
  const showPolicy = Object.keys(policy).length > 0;
  // Exclude username & duration if we're showing retention policies so that the table fits more comfortably
  if (!showPolicy) headers.push('Duration', 'Username');
  if (showPolicy) headers.push('Proposed Expiration');
  const urls: string[] = [];

  const tablePrint = table(
    [
      headers.map(header => chalk.bold(chalk.cyan(header))),
      ...deployments
        .sort(sortByCreatedAt)
        .map(dep => {
          urls.push(`https://${dep.url}`);
          const proposedExp = dep.proposedExpiration
            ? toDate(Math.min(Date.now(), dep.proposedExpiration))
            : 'No expiration';
          const createdAt = ms(
            Date.now() - (dep?.undeletedAt ?? dep.createdAt)
          );
          const targetName =
            dep.customEnvironment?.slug ||
            (dep.target === 'production' ? 'Production' : 'Preview');
          const targetSlug =
            dep.customEnvironment?.id || dep.target || 'preview';
          return [
            chalk.gray(createdAt),
            formatProject(contextName, dep.name),
            `https://${dep.url}`,
            stateString(dep.readyState || ''),
            formatEnvironment(contextName, dep.name, {
              id: targetSlug,
              slug: targetName,
            }),
            ...(!showPolicy ? [chalk.gray(getDeploymentDuration(dep))] : []),
            ...(!showPolicy ? [chalk.gray(getCreatorName(dep))] : []),
            ...(showPolicy ? [chalk.gray(proposedExp)] : []),
          ];
        })
        .filter(app =>
          // if an app wasn't supplied to filter by,
          // we only want to render one deployment per app
          app === null ? filterUniqueApps() : () => true
        ),
    ],
    { hsep: 5 }
  ).replace(/^/gm, '  ');
  print(`\n${tablePrint}\n\n`);

  if (!client.stdout.isTTY) {
    client.stdout.write(urls.join('\n'));
    client.stdout.write('\n');
  }

  if (pagination?.next) {
    const flags = getCommandFlags(parsedArgs.flags, ['--next']);
    printNextPageCommand(
      getCommandNamePlain(
        `ls${app ? ` ${app}` : ''}${flags} --next ${pagination.next}`
      )
    );
  }

  return 0;
}

export function getCreatorName(dep: Deployment): string {
  const { creator } = dep;
  if (!creator) {
    return '';
  }
  if (!creator.type || creator.type === 'user') {
    return creator.username ?? '';
  }
  return creator.name ?? '';
}

export function getDeploymentDuration(dep: Deployment): string {
  if (!dep || !dep.ready || !dep.buildingAt) {
    return '?';
  }
  const duration = ms(dep.ready - dep.buildingAt);
  if (duration === '0ms') {
    return '--';
  }
  return duration;
}

// renders the state string
export function stateString(s: string) {
  const CIRCLE = '● ';
  // make `s` title case
  const sTitle = title(s);
  switch (s) {
    case 'INITIALIZING':
    case 'BUILDING':
    case 'DEPLOYING':
    case 'ANALYZING':
      return chalk.yellow(CIRCLE) + sTitle;
    case 'ERROR':
    case 'BLOCKED':
      return chalk.red(CIRCLE) + sTitle;
    case 'READY':
      return chalk.green(CIRCLE) + sTitle;
    case 'QUEUED':
      return chalk.white(CIRCLE) + sTitle;
    case 'CANCELED':
      return chalk.gray(sTitle);
    default:
      return chalk.gray('UNKNOWN');
  }
}

// sorts by most recent deployment
function sortByCreatedAt(a: Deployment, b: Deployment) {
  return b.createdAt - a.createdAt;
}

// filters only one deployment per app, so that
// the user doesn't see so many deployments at once.
// this mode can be bypassed by supplying an app name
function filterUniqueApps() {
  const uniqueApps = new Set();
  return function uniqueAppFilter([appName]: [appName: string]) {
    if (uniqueApps.has(appName)) {
      return false;
    }
    uniqueApps.add(appName);
    return true;
  };
}

/** The form of a flag the user typed: its shorthand when only that was used. */
function typedFlag(argv: string[], name: string, shorthand: string): string {
  return argv.includes(shorthand) && !argv.includes(name) ? shorthand : name;
}
