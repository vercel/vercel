import ms from 'ms';
import chalk from 'chalk';
import table from '../../util/output/table';
import {
  getCommandName,
  getCommandNamePlain,
  packageName,
} from '../../util/pkg-name';
import { ProjectListTelemetryClient } from '../../util/telemetry/commands/project/list';
import output from '../../output-manager';
import { validateJsonOutput } from '../../util/output-format';
import { listSubcommand } from './command';
import { reportIncompleteList, reportListFailure } from './list-failure';
import {
  getTypedOptionName,
  parseArguments,
  takeCommand,
} from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { getContextName } from '../../util/get-scope';
import {
  getPaginationOpts,
  InvalidNextError,
} from '../../util/get-pagination-opts';
import {
  getCommandFromArgv,
  getNextPageCommand,
  printNextPageCommand,
} from '../../util/pagination';
import { remoteText } from '../../util/output/remote-text';
import {
  IncompleteProjectListError,
  listAllProjects,
  PROJECTS_PAGE_LIMIT,
  PROJECTS_SEARCH_LIMIT,
  type ProjectsPage,
} from '../../util/projects/list-all-projects';
import {
  listPausedProjects,
  PAUSED_PROJECTS_INCOMPLETE,
} from '../../util/projects/list-paused-projects';
import { buildCommandWithGlobalFlags } from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import {
  getRenamedOption,
  renameOptionInArgs,
  reportRenamedOptionError,
  type DeprecatedOptionWarning,
} from '../../util/renamed-option';
import type Client from '../../util/client';
import type { Project } from '@vercel-internals/types';

// Constants
const TABLE_HEADERS = [
  'Project Name',
  'Latest Production URL',
  'Updated',
  'Node Version',
  'Status',
];
const DEFAULT_PROJECTS_LIMIT = 20;
/** Says that a search with `--all` reached the most projects it can return. */
const SEARCH_INCOMPLETE = `Some projects may be missing. A search returns at most ${PROJECTS_SEARCH_LIMIT} projects. Use a narrower --query.`;
// A cell with no value in the tab-separated table.
const ABSENT_CELL = '-';

export default async function list(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetryClient = new ProjectListTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(listSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }
  const { args, flags: opts } = parsedArgs;

  if (args.length !== 0) {
    output.error(
      `Invalid number of arguments. Usage: ${chalk.cyan(
        `${getCommandName('project ls')}`
      )}`
    );
    return 2;
  }

  const formatResult = validateJsonOutput(opts);
  const query = getRenamedOption(opts, '--query', '--filter', {
    json: formatResult.valid && formatResult.jsonOutput,
    typedName: getTypedOptionName(argv, flagsSpecification, '--filter'),
  });
  if ('error' in query) {
    return reportRenamedOptionError(client, query.error, {
      json: formatResult.valid && formatResult.jsonOutput,
    });
  }

  // `--all` reads every page, so it takes no page size and no cursor.
  const allConflicts = opts['--all']
    ? [
        opts['--next'] !== undefined && '--next',
        opts['--limit'] !== undefined && '--limit',
      ].filter(Boolean)
    : [];
  if (allConflicts.length > 0) {
    return reportListFailure(
      client,
      formatResult.valid && formatResult.jsonOutput,
      {
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: `Can't use --all with ${allConflicts.join(' or ')}. --all shows every page.`,
        next: {
          command: getCommandNamePlain('project list --help'),
          argv: [packageName, 'project', 'list', '--help'],
          when: 'See all options',
        },
      }
    );
  }

  const start = Date.now();

  const contextName = await getContextName(client, {
    resolveLocalScope: true,
    allowOwnerLookupFallback: true,
  });
  output.spinner(`Fetching projects in ${chalk.bold(contextName)}`);

  // Process flags and build URL
  const flags = processFlags(opts, telemetryClient, query.value);
  if ('error' in flags) {
    output.stopSpinner();
    output.error(flags.error);
    return flags.exitCode;
  }
  const invocation = getInvocation(client, flagsSpecification);
  let fetched: Awaited<ReturnType<typeof fetchProjects>>;
  try {
    fetched = await fetchProjects(client, flags);
  } catch (error) {
    if (!(error instanceof IncompleteProjectListError)) {
      throw error;
    }
    return reportIncompleteList(
      client,
      flags.json,
      invocation,
      error,
      flags.paused ? 'paused project' : 'project'
    );
  }
  const { projects: projectList, pagination, incomplete } = fetched;
  const searchIncomplete =
    flags.filter !== undefined &&
    (fetched.searched ?? 0) >= PROJECTS_SEARCH_LIMIT;

  output.stopSpinner();

  const elapsed = ms(Date.now() - start);

  if (flags.json) {
    outputJson(client, projectList, {
      pagination,
      contextName,
      elapsed,
      deprecated: flags.deprecated,
      incomplete,
      searchIncomplete,
      deprecation: query.warning,
    });
  } else {
    outputTable(client, projectList, {
      contextName,
      elapsed,
      deprecated: flags.deprecated,
      paused: flags.paused,
      argv: invocation,
      pagination,
    });
    if (incomplete) {
      output.warning(PAUSED_PROJECTS_INCOMPLETE);
    }
    if (searchIncomplete) {
      output.warning(SEARCH_INCOMPLETE);
    }
    // `resume --all` takes every paused project, so offer it only when no
    // other filter narrowed the list.
    if (
      flags.paused &&
      projectList.length > 0 &&
      !flags.filter &&
      !flags.deprecated
    ) {
      output.print(
        `\n  Resume them all:\n    ${buildCommandWithGlobalFlags(
          client.argv,
          'project resume --all'
        )}\n`
      );
    }
  }

  return 0;
}

// Helper function to process flags and track telemetry
function processFlags(
  opts: Record<string, any>,
  telemetryClient: ProjectListTelemetryClient,
  filter: string | undefined
):
  | {
      all: boolean;
      deprecated: boolean;
      paused: boolean;
      next?: number;
      json: boolean;
      filter?: string;
      limit?: number;
    }
  | { error: string; exitCode: number } {
  const all = opts['--all'] || false;
  const deprecated = opts['--update-required'] || false;
  const paused = opts['--paused'] || false;
  const limit = opts['--limit'];
  const formatResult = validateJsonOutput(opts);
  if (!formatResult.valid) {
    return { error: formatResult.error, exitCode: 1 };
  }
  const json = formatResult.jsonOutput;

  telemetryClient.trackCliFlagAll(all);
  telemetryClient.trackCliFlagUpdateRequired(deprecated);
  telemetryClient.trackCliFlagPaused(paused);
  telemetryClient.trackCliOptionNext(opts['--next']);
  telemetryClient.trackCliOptionLimit(limit);
  telemetryClient.trackCliOptionFormat(opts['--format']);
  telemetryClient.trackCliFlagJson(opts['--json']);
  telemetryClient.trackCliOptionQuery(opts['--query']);
  telemetryClient.trackCliOptionFilter(opts['--filter']);

  let next: number | undefined;
  try {
    [next] = getPaginationOpts(opts);
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      exitCode: error instanceof InvalidNextError ? 2 : 1,
    };
  }

  return { all, deprecated, paused, next, json, filter, limit };
}

async function fetchProjects(
  client: Client,
  flags: {
    all: boolean;
    deprecated: boolean;
    paused: boolean;
    next?: number;
    filter?: string;
    limit?: number;
  }
): Promise<{
  projects: Project[];
  pagination: { count: number; next: number | null; prev?: null };
  incomplete?: boolean;
  /** With `--all`: the number of projects that the API returned. */
  searched?: number;
}> {
  if (flags.all) {
    const all = await listAllProjects(until =>
      client.fetch<ProjectsPage>(
        buildProjectsUrl({
          deprecated: flags.deprecated,
          filter: flags.filter,
          limit: PROJECTS_PAGE_LIMIT,
          next: until,
        }),
        { method: 'GET' }
      )
    );
    // The projects API can't filter by `paused`.
    const projects = flags.paused ? all.filter(project => project.paused) : all;
    return {
      projects,
      pagination: { count: projects.length, next: null, prev: null },
      searched: all.length,
    };
  }
  if (flags.paused) {
    const { projects, next, incomplete } = await listPausedProjects(client, {
      limit: flags.limit ?? DEFAULT_PROJECTS_LIMIT,
      until: flags.next,
      search: flags.filter,
      deprecated: flags.deprecated,
    });
    return {
      projects,
      pagination: { count: projects.length, next },
      incomplete,
    };
  }
  return client.fetch(buildProjectsUrl(flags), { method: 'GET' });
}

/**
 * The argv that the commands to run next come from. The router reads `--scope`
 * before this subcommand runs, so `opts` does not have it. The commands teach
 * `--query`, and they name the subcommand: the list is the default
 * subcommand, but an option of the list without `list` is a usage error.
 */
function getInvocation(
  client: Client,
  flagsSpecification: ReturnType<typeof getFlagsSpecification>
): string[] {
  const argv = renameOptionInArgs(
    renameOptionInArgs(client.argv, '--filter', '--query'),
    '-f',
    '--query'
  );
  try {
    const args = argv.slice(2);
    const group = takeCommand(args, flagsSpecification);
    if (
      group.command !== undefined &&
      takeCommand(group.args, flagsSpecification).command === undefined
    ) {
      const afterGroup = 2 + group.index + 1;
      return [...argv.slice(0, afterGroup), 'list', ...argv.slice(afterGroup)];
    }
  } catch {
    // argv that the parser can't read stays as it is.
  }
  return argv;
}

// Helper function to build projects URL
function buildProjectsUrl(flags: {
  deprecated: boolean;
  next?: number;
  filter?: string;
  limit?: number;
}) {
  const query = new URLSearchParams({
    limit: String(flags.limit ?? DEFAULT_PROJECTS_LIMIT),
    // The list never reads `latestDeployments`. The API still fills in
    // `targets`, which the Latest Production URL column comes from.
    latestDeployments: '0',
  });

  if (flags.deprecated) {
    query.set('deprecated', String(flags.deprecated));
  }
  if (flags.next) {
    query.set('until', String(flags.next));
  }
  if (flags.filter) {
    query.set('search', flags.filter);
  }

  return `/v9/projects?${query}`;
}

// Helper function to create project JSON representation
function createProjectJson(project: Project, deprecated: boolean) {
  return {
    name: project.name,
    id: project.id,
    latestProductionUrl: getLatestProdUrl(project),
    updatedAt: project.updatedAt,
    nodeVersion: project.nodeVersion ?? null,
    deprecated: deprecated,
    paused: project.paused ?? false,
  };
}

// Helper function for JSON output
function outputJson(
  client: Client,
  projectList: Project[],
  metadata: {
    pagination: any;
    contextName: string;
    elapsed: string;
    deprecated: boolean;
    incomplete?: boolean;
    searchIncomplete?: boolean;
    deprecation?: DeprecatedOptionWarning;
  }
) {
  const warnings = [
    ...(metadata.deprecation ? [metadata.deprecation] : []),
    ...(metadata.incomplete
      ? [
          {
            reason: AGENT_REASON.INCOMPLETE_RESULTS,
            message: PAUSED_PROJECTS_INCOMPLETE,
          },
        ]
      : []),
    ...(metadata.searchIncomplete
      ? [
          {
            reason: AGENT_REASON.INCOMPLETE_RESULTS,
            message: SEARCH_INCOMPLETE,
          },
        ]
      : []),
  ];
  const jsonOutput = {
    projects: projectList.map(project =>
      createProjectJson(project, metadata.deprecated)
    ),
    pagination: metadata.pagination,
    contextName: metadata.contextName,
    elapsed: metadata.elapsed,
    ...(warnings.length > 0 && { warnings }),
  };
  client.stdout.write(`${JSON.stringify(jsonOutput, null, 2)}\n`);
}

// Helper function for table output
function outputTable(
  client: Client,
  projectList: Project[],
  options: {
    contextName: string;
    elapsed: string;
    deprecated: boolean;
    paused: boolean;
    argv: string[];
    pagination: { count: number; next: number | null };
  }
) {
  const { contextName, elapsed, deprecated, paused, argv, pagination } =
    options;
  const qualifiers = [
    paused && 'paused',
    deprecated && 'using a deprecated Node.js version',
  ].filter(Boolean);

  output.log(
    `${
      projectList.length > 0 ? 'Projects' : 'No projects'
    } found under ${chalk.bold(contextName)} ${
      qualifiers.length > 0 ? `that are ${qualifiers.join(' and ')}` : '\b'
    } ${chalk.gray(`[${elapsed}]`)}`
  );

  // The table is the answer, so it goes to stdout.
  const tty = Boolean(client.stdout.isTTY);
  if (projectList.length === 0) {
    // A stdout that is not a terminal always gets the header row.
    if (!tty) {
      client.stdout.write(`${formatProjectsTable(projectList, tty)}\n`);
    }
    return;
  }

  // The blank lines around the table are layout: they stay on stderr with the
  // context and the next steps. The line above the table is only for a
  // terminal, which shows the table between them.
  if (tty) {
    output.print('\n');
  }
  client.stdout.write(`${formatProjectsTable(projectList, tty)}\n`);
  output.print('\n');
  printPaginationInstructions(argv, pagination);
}

/**
 * The projects table for stdout. A terminal gets the aligned table. A stdout
 * that is not a terminal gets tab-separated rows with a header, no styling or
 * padding, ISO times, and `-` for a cell with no value, so `grep`, `cut`, and
 * `read` get five cells from every row.
 */
function formatProjectsTable(projectList: Project[], tty: boolean): string {
  if (!tty) {
    return [
      TABLE_HEADERS,
      ...projectList.map(project => [
        project.name,
        getLatestProdUrl(project, ABSENT_CELL),
        new Date(project.updatedAt).toISOString(),
        project.nodeVersion ?? '',
        project.paused ? 'Paused' : '',
      ]),
    ]
      .map(row => row.map(formatTabSeparatedCell).join('\t'))
      .join('\n');
  }

  return table(
    [
      TABLE_HEADERS.map(header => chalk.bold(chalk.cyan(header))),
      ...projectList.flatMap(project => [
        [
          chalk.bold(remoteText(project.name)),
          getLatestProdUrl(project),
          chalk.gray(ms(Date.now() - project.updatedAt)),
          remoteText(project.nodeVersion ?? ''),
          project.paused ? 'Paused' : '',
        ],
      ]),
    ],
    { hsep: 3 }
  ).replace(/^/gm, '  ');
}

/**
 * One cell of a tab-separated row: remote text on one line, a tab shown as
 * `\t` so it can't split the cell, and never empty.
 */
function formatTabSeparatedCell(cell: string): string {
  return remoteText(cell.replace(/\t/g, '\\t')) || ABSENT_CELL;
}

// Helper function to print pagination instructions
function printPaginationInstructions(
  argv: string[],
  pagination: { count: number; next: number | null }
) {
  if (pagination?.next) {
    printNextPageCommand(getNextPageCommand(argv, String(pagination.next)));
    output.print('\n');
    // `--all` can't take `--limit` or `--no-all`.
    printNextPageCommand(
      getCommandFromArgv(
        argv.filter(arg => arg !== '--no-all'),
        ['--all'],
        ['--limit', '-n']
      ).command,
      'All pages'
    );
  }
}

function getLatestProdUrl(project: Project, absent = '--'): string {
  const alias = project.targets?.production?.alias?.[0];
  if (alias) return `https://${alias}`;
  return absent;
}
