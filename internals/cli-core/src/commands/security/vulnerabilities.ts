import chalk from 'chalk';
import type Client from '../../util/client';
import output from '../../output-manager';
import formatTable from '../../util/format-table';
import formatDate from '../../util/format-date';
import getSubcommand from '../../util/get-subcommand';
import getUser from '../../util/get-user';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import { canPromptOnTerminal } from '../../util/can-prompt';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { ProjectNotFound, isAPIError } from '../../util/errors-ts';
import {
  getTeamMemberByIdentifier,
  getTeamMembersByIds,
  teamMemberLabel,
  type TeamMember,
} from '../../util/teams/get-team-member';
import { withGlobalFlags } from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { parseListLimit, printNextPageHint } from '../../util/pagination';
import { formatAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { truncateEnd } from '../../util/output/truncate';
import {
  SecurityVulnerabilitiesAssignTelemetryClient,
  SecurityVulnerabilitiesDismissTelemetryClient,
  SecurityVulnerabilitiesInspectTelemetryClient,
  SecurityVulnerabilitiesListTelemetryClient,
  SecurityVulnerabilitiesReopenTelemetryClient,
  SecurityVulnerabilitiesTelemetryClient,
  SecurityVulnerabilitiesUnassignTelemetryClient,
} from '../../util/telemetry/commands/security/vulnerabilities';
import { getCommandAliases } from '..';
import {
  vulnerabilitiesAssignSubcommand,
  vulnerabilitiesDismissSubcommand,
  vulnerabilitiesInspectSubcommand,
  vulnerabilitiesListSubcommand,
  vulnerabilitiesReopenSubcommand,
  vulnerabilitiesUnassignSubcommand,
} from './command';
import {
  REPOSITORY_PATTERN,
  SCAN_PATTERN,
  fail as reportFailure,
  failRequest as reportFailedRequest,
  getContext as getTeamContext,
  getSecurityReviewApiUrl,
  parseCommand as parseSecurityCommand,
  printJson,
  suggest,
  usageError as reportUsageError,
  type Context,
  type Failure,
  type NextStep,
  type Reporting,
} from './shared';
import type {
  SecurityVulnerabilitiesResponse,
  SecurityVulnerability,
  SecurityVulnerabilityChange,
  SecurityVulnerabilityTarget,
} from './types';

const STATUSES = ['open', 'closed', 'dismissed'];
const SEVERITIES = ['critical', 'high', 'medium', 'low'];
const DISMISSAL_REASONS = ['false-positive', 'accepted-risk'] as const;
const STATUS_CHANGE_ROLES =
  "Changing a vulnerability's status requires the Owner, Member, Developer, or Security role.";
const ASSIGN_ROLES =
  'Assigning a vulnerability requires the Owner, Member, Developer, or Security role.';
type DismissalReason = (typeof DISMISSAL_REASONS)[number];
/** What `--assignee` takes: a username, an email, a user ID, or `me`. */
const ASSIGNEE_PATTERN = /^\S{1,255}$/;
const ASSIGNEE_ERROR =
  '--assignee must be a username, email, or user ID, or me.';
/** `<project>/<number>`, or `<owner>/<repo>/<number>` for a repository's own vulnerability. */
const REFERENCE_PATTERN = /^(?:([\w.-]+)\/)?([\w.-]+)\/([1-9]\d*)$/;
/** A vulnerability ID: the API's `findingId`, a ULID. */
const ID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/i;

const COMMAND_CONFIG = {
  list: getCommandAliases(vulnerabilitiesListSubcommand),
  inspect: getCommandAliases(vulnerabilitiesInspectSubcommand),
  dismiss: getCommandAliases(vulnerabilitiesDismissSubcommand),
  reopen: getCommandAliases(vulnerabilitiesReopenSubcommand),
  assign: getCommandAliases(vulnerabilitiesAssignSubcommand),
  unassign: getCommandAliases(vulnerabilitiesUnassignSubcommand),
};

interface Found {
  vulnerability: SecurityVulnerability;
  names: Map<string, string>;
}

/** A team member a vulnerability is assigned to: their user ID, and the name to show for them. */
interface Assignee {
  uid: string;
  label: string;
}

export default async function vulnerabilities(client: Client, argv: string[]) {
  const { subcommand, args, subcommandOriginal } = getSubcommand(
    argv,
    COMMAND_CONFIG
  );
  const telemetry = new SecurityVulnerabilitiesTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  switch (subcommand) {
    case 'inspect':
      telemetry.trackCliSubcommandInspect(subcommandOriginal);
      return inspect(client, args);
    case 'dismiss':
      telemetry.trackCliSubcommandDismiss(subcommandOriginal);
      return dismiss(client, args);
    case 'reopen':
      telemetry.trackCliSubcommandReopen(subcommandOriginal);
      return reopen(client, args);
    case 'assign':
      telemetry.trackCliSubcommandAssign(subcommandOriginal);
      return assign(client, args);
    case 'unassign':
      telemetry.trackCliSubcommandUnassign(subcommandOriginal);
      return unassign(client, args);
    default:
      telemetry.trackCliSubcommandList(subcommandOriginal);
      return list(client, args);
  }
}

async function list(client: Client, argv: string[]) {
  const parsedArgs = parseCommand(client, argv, () =>
    parseArguments(
      argv,
      getFlagsSpecification(vulnerabilitiesListSubcommand.options)
    )
  );
  if (typeof parsedArgs === 'number') return parsedArgs;
  const { args, flags: opts } = parsedArgs;
  const json = Boolean(opts['--json']);
  const project = opts['--project'];
  const repository = opts['--repository'];
  const environment = opts['--environment'];
  const gitBranch = opts['--git-branch'];
  const scan = opts['--scan'];
  const assignee = opts['--assignee'];
  const unassigned = Boolean(opts['--unassigned']);
  const status = opts['--status'] ?? 'open';
  const severity = opts['--severity'];
  const query = opts['--query']?.trim();
  let limit: number;
  try {
    limit = parseListLimit(opts['--limit']);
  } catch (error) {
    return usageError(client, json, (error as Error).message);
  }
  const invalid =
    (args.length > 0 &&
      `List takes no arguments. To show one vulnerability, run ${suggest(client, 'security vulnerabilities inspect <vulnerability>')}.`) ||
    (repository !== undefined &&
      !REPOSITORY_PATTERN.test(repository) &&
      '--repository must be <owner>/<repo>.') ||
    (scan !== undefined &&
      !SCAN_PATTERN.test(scan) &&
      '--scan must be a scan ID.') ||
    (assignee !== undefined &&
      !ASSIGNEE_PATTERN.test(assignee) &&
      ASSIGNEE_ERROR) ||
    (assignee !== undefined &&
      unassigned &&
      "--assignee can't be combined with --unassigned.") ||
    (status !== 'all' &&
      !isCommaListOf(status, STATUSES) &&
      `--status must be all or a comma-separated list of: ${STATUSES.join(', ')}.`) ||
    (severity !== undefined &&
      !isCommaListOf(severity, SEVERITIES) &&
      `--severity must be a comma-separated list of: ${SEVERITIES.join(', ')}.`) ||
    (query !== undefined &&
      (query.length === 0 || query.length > 200) &&
      '--query must be 1 to 200 characters.');
  if (invalid) return usageError(client, json, invalid);

  const telemetry = new SecurityVulnerabilitiesListTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliOptionProject(project);
  telemetry.trackCliOptionRepository(repository);
  telemetry.trackCliOptionEnvironment(environment);
  telemetry.trackCliOptionGitBranch(gitBranch);
  telemetry.trackCliOptionScan(scan);
  telemetry.trackCliOptionAssignee(assignee);
  telemetry.trackCliFlagUnassigned(opts['--unassigned']);
  telemetry.trackCliOptionStatus(opts['--status']);
  telemetry.trackCliOptionSeverity(severity);
  telemetry.trackCliOptionQuery(query);
  telemetry.trackCliOptionLimit(opts['--limit']);
  telemetry.trackCliOptionNext(opts['--next']);
  telemetry.trackCliFlagJson(opts['--json']);

  const ctx = await getContext(client, json);
  if (typeof ctx === 'number') return ctx;
  try {
    const found = project
      ? await getProjectByNameOrId(client, project, ctx.team.id)
      : undefined;
    if (found instanceof ProjectNotFound) {
      return fail(client, json, {
        reason: AGENT_REASON.PROJECT_NOT_FOUND,
        message: `Couldn't find project ${project} in ${ctx.contextName}.`,
      });
    }
    const member = assignee
      ? await findAssignee(client, ctx, assignee, [
          {
            command: withGlobalFlags(
              client,
              'security vulnerabilities list --assignee me'
            ),
            when: 'List the vulnerabilities assigned to you',
          },
          {
            command: withGlobalFlags(
              client,
              'security vulnerabilities list --unassigned'
            ),
            when: 'List the vulnerabilities with no assignee',
          },
        ])
      : undefined;
    if (typeof member === 'number') return member;
    if (!json) output.spinner('Fetching vulnerabilities…');
    const page = await fetchVulnerabilities(client, {
      teamId: ctx.team.id,
      projectId: found?.id,
      repository,
      environment,
      branchRef: gitBranch,
      scanId: scan,
      assignee: unassigned ? 'unassigned' : member?.uid,
      status: status === 'all' ? undefined : status,
      severity,
      search: query,
      limit: String(limit),
      cursor: opts['--next'],
    });
    output.stopSpinner();

    if (json) {
      // Long text fields stay out of the list; `inspect` returns them.
      return printJson(client, {
        vulnerabilities: page.findings.map(
          ({ description, fix, ...rest }) => rest
        ),
        repositories: page.repositories,
        pagination: { next: page.nextCursor },
      });
    }

    const showStatus = status === 'all' || status.includes(',');
    const noun = showStatus ? 'vulnerabilities' : `${status} vulnerabilities`;
    if (page.findings.length === 0) {
      const filters = [
        project,
        repository,
        environment,
        gitBranch,
        scan,
        assignee,
        unassigned,
        severity,
        query,
      ];
      output.print(
        filters.some(Boolean)
          ? `  No ${noun} match these filters.\n`
          : `  No ${noun} in ${ctx.contextName}.\n`
      );
      return 0;
    }

    const names = await targetNames(
      client,
      ctx.team.id,
      page.repositories,
      page.findings.map(v => v.target)
    );
    const tty = Boolean(client.stdout.isTTY);
    const headers = [
      'Vulnerability',
      'Severity',
      ...(showStatus ? ['Status'] : []),
      'Title',
      'Environment',
      'Branch',
    ];
    const rows = page.findings.map(v =>
      [
        toReference(names, v),
        v.severity,
        ...(showStatus ? [v.status] : []),
        tty ? truncateEnd(v.title, 40) : v.title,
        v.environment ?? '',
        v.branchRef ?? '',
      ].map(remoteText)
    );
    client.stdout.write(
      tty
        ? `${formatTable(
            headers,
            headers.map(() => 'l' as const),
            [{ rows }]
          ).replace(/^/gm, '  ')}\n`
        : `${[headers, ...rows].map(row => row.join('\t')).join('\n')}\n`
    );
    printNextPageHint(client, page.nextCursor);
    return 0;
  } catch (error) {
    return failRequest(client, ctx, error, 'list vulnerabilities');
  }
}

async function inspect(client: Client, argv: string[]) {
  const parsedArgs = parseCommand(client, argv, () =>
    parseArguments(
      argv,
      getFlagsSpecification(vulnerabilitiesInspectSubcommand.options)
    )
  );
  if (typeof parsedArgs === 'number') return parsedArgs;
  const { args, flags: opts } = parsedArgs;
  const json = Boolean(opts['--json']);
  const [reference] = args;
  const invalid = referenceError(args);
  if (invalid) return usageError(client, json, invalid);

  const telemetry = new SecurityVulnerabilitiesInspectTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentVulnerability(reference);
  telemetry.trackCliFlagJson(opts['--json']);

  const ctx = await getContext(client, json);
  if (typeof ctx === 'number') return ctx;
  try {
    const found = await findVulnerability(client, ctx, reference);
    if (typeof found === 'number') return found;
    const { vulnerability: v, names } = found;
    if (json) return printJson(client, { vulnerability: v });

    const assignee = v.assignee
      ? await assigneeLabel(client, ctx.team.id, v.assignee)
      : null;
    const rows: [string, string | null][] = [
      ['Vulnerability', toReference(names, v)],
      ['Severity', v.severity],
      [
        'Status',
        v.dismissalReason ? `${v.status} (${v.dismissalReason})` : v.status,
      ],
      ['Message', v.dismissalDescription],
      ['Assignee', assignee],
      ['Class', v.vulnerabilityClass],
      ['Environment', v.environment],
      ['Branch', v.branchRef],
      ['Found In', formatChange(v.foundIn)],
      ['Closed In', formatChange(v.resolvedIn)],
      ['Related', v.relatedFindings.map(r => toReference(names, r)).join(', ')],
      ['Created', formatDate(v.createdAt)],
      [
        'Deployment',
        v.firstSeenDeploymentUrl && `https://${v.firstSeenDeploymentUrl}`,
      ],
      ['Dashboard', dashboardUrl(ctx, v.findingId)],
      ['Vulnerability ID', v.findingId],
    ];
    const details = rows
      .filter((row): row is [string, string] => Boolean(row[1]))
      .map(([label, value]) =>
        formatAlignedLabel(label, remoteText(value), {
          labelWidth: 'Vulnerability ID '.length,
        })
      );
    const sections = [
      ['Summary', v.summary],
      ['Description', v.description],
      ['Fix', v.fix],
    ].map(
      ([label, text]) =>
        `\n  ${label}\n${remoteLines(text).replace(/^(?=.)/gm, '  ')}`
    );
    client.stdout.write(
      `  ${remoteText(v.title)}\n\n${details.join('\n')}\n${sections.join('\n')}\n`
    );
    return 0;
  } catch (error) {
    return failRequest(
      client,
      ctx,
      error,
      `inspect vulnerability ${reference}`
    );
  }
}

async function dismiss(client: Client, argv: string[]) {
  const parsedArgs = parseCommand(client, argv, () =>
    parseArguments(
      argv,
      getFlagsSpecification(vulnerabilitiesDismissSubcommand.options)
    )
  );
  if (typeof parsedArgs === 'number') return parsedArgs;
  const { args, flags: opts } = parsedArgs;
  const json = Boolean(opts['--json']);
  const [reference] = args;
  const reason = opts['--reason'];
  const message = opts['--message']?.trim();
  const invalid =
    referenceError(args) ||
    (reason !== undefined &&
      !isDismissalReason(reason) &&
      `--reason must be one of: ${DISMISSAL_REASONS.join(', ')}.`) ||
    (message !== undefined &&
      (message.length === 0 || message.length > 500) &&
      '--message must be 1 to 500 characters.');
  if (invalid) return usageError(client, json, invalid);
  if (reason === undefined && (json || !canPromptOnTerminal(client))) {
    return fail(client, json, {
      reason: AGENT_REASON.MISSING_ARGUMENTS,
      message: "Can't dismiss without a reason in non-interactive mode.",
      next: {
        command: withGlobalFlags(
          client,
          `security vulnerabilities dismiss ${reference} --reason <false-positive|accepted-risk>`
        ),
        when: 'Pass the reason with --reason',
      },
      actionRequired: true,
    });
  }

  const telemetry = new SecurityVulnerabilitiesDismissTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentVulnerability(reference);
  telemetry.trackCliOptionReason(reason);
  telemetry.trackCliOptionMessage(message);
  telemetry.trackCliFlagJson(opts['--json']);

  const ctx = await getContext(client, json);
  if (typeof ctx === 'number') return ctx;
  try {
    const found = await findVulnerability(client, ctx, reference);
    if (typeof found === 'number') return found;
    const { vulnerability: v, names } = found;
    if (v.status === 'dismissed') {
      const changes =
        (reason !== undefined && reason !== v.dismissalReason) ||
        (message !== undefined && message !== v.dismissalDescription);
      if (changes) {
        return fail(client, json, {
          reason: AGENT_REASON.CONFLICT,
          message: `Can't dismiss vulnerability ${toReference(names, v)}. It's already dismissed as ${v.dismissalReason}.`,
          next: {
            command: withGlobalFlags(
              client,
              `security vulnerabilities reopen ${reference}`
            ),
            when: 'Reopen it, then dismiss it with the new reason or message',
          },
        });
      }
      return setStatus(client, ctx, found, 'dismissed', {
        status: 'dismissed',
      });
    }
    const dismissalReason =
      reason && isDismissalReason(reason)
        ? reason
        : await client.input.select<DismissalReason>({
            message: 'Why is it dismissed?',
            choices: [
              { name: 'False positive', value: 'false-positive' },
              { name: 'Accepted risk', value: 'accepted-risk' },
            ],
          });
    let dismissalDescription = message ?? null;
    if (reason === undefined && message === undefined) {
      const answer = await client.input.text({
        message: 'Message? (optional, press Enter to skip)',
        validate: value =>
          value.trim().length <= 500 || 'Use at most 500 characters.',
      });
      dismissalDescription = answer.trim() || null;
    }
    return await setStatus(client, ctx, found, 'dismissed', {
      status: 'dismissed',
      dismissalReason,
      dismissalDescription,
    });
  } catch (error) {
    return failRequest(
      client,
      ctx,
      error,
      `dismiss vulnerability ${reference}`,
      STATUS_CHANGE_ROLES
    );
  }
}

async function reopen(client: Client, argv: string[]) {
  const parsedArgs = parseCommand(client, argv, () =>
    parseArguments(
      argv,
      getFlagsSpecification(vulnerabilitiesReopenSubcommand.options)
    )
  );
  if (typeof parsedArgs === 'number') return parsedArgs;
  const { args, flags: opts } = parsedArgs;
  const json = Boolean(opts['--json']);
  const [reference] = args;
  const invalid = referenceError(args);
  if (invalid) return usageError(client, json, invalid);

  const telemetry = new SecurityVulnerabilitiesReopenTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentVulnerability(reference);
  telemetry.trackCliFlagJson(opts['--json']);

  const ctx = await getContext(client, json);
  if (typeof ctx === 'number') return ctx;
  try {
    const found = await findVulnerability(client, ctx, reference);
    if (typeof found === 'number') return found;
    return await setStatus(client, ctx, found, 'reopened', { status: 'open' });
  } catch (error) {
    return failRequest(
      client,
      ctx,
      error,
      `reopen vulnerability ${reference}`,
      STATUS_CHANGE_ROLES
    );
  }
}

async function assign(client: Client, argv: string[]) {
  const parsedArgs = parseCommand(client, argv, () =>
    parseArguments(
      argv,
      getFlagsSpecification(vulnerabilitiesAssignSubcommand.options)
    )
  );
  if (typeof parsedArgs === 'number') return parsedArgs;
  const { args, flags: opts } = parsedArgs;
  const json = Boolean(opts['--json']);
  const [reference] = args;
  const assignee = opts['--assignee'];
  const invalid =
    referenceError(args) ||
    (assignee !== undefined &&
      !ASSIGNEE_PATTERN.test(assignee) &&
      ASSIGNEE_ERROR);
  if (invalid) return usageError(client, json, invalid);
  if (assignee === undefined) {
    return fail(client, json, {
      reason: AGENT_REASON.MISSING_ARGUMENTS,
      message: `Can't assign vulnerability ${reference} without an assignee.`,
      next: {
        command: withGlobalFlags(
          client,
          `security vulnerabilities assign ${reference} --assignee <USER>`
        ),
        when: 'Pass the team member with --assignee',
      },
      actionRequired: true,
    });
  }

  const telemetry = new SecurityVulnerabilitiesAssignTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentVulnerability(reference);
  telemetry.trackCliOptionAssignee(assignee);
  telemetry.trackCliFlagJson(opts['--json']);

  const ctx = await getContext(client, json);
  if (typeof ctx === 'number') return ctx;
  try {
    const found = await findVulnerability(client, ctx, reference);
    if (typeof found === 'number') return found;
    const member = await findAssignee(client, ctx, assignee, [
      {
        command: withGlobalFlags(
          client,
          `security vulnerabilities assign ${reference} --assignee me`
        ),
        when: 'Assign it to yourself',
      },
    ]);
    if (typeof member === 'number') return member;
    return await setAssignee(client, ctx, found, member);
  } catch (error) {
    return failRequest(
      client,
      ctx,
      error,
      `assign vulnerability ${reference}`,
      ASSIGN_ROLES
    );
  }
}

async function unassign(client: Client, argv: string[]) {
  const parsedArgs = parseCommand(client, argv, () =>
    parseArguments(
      argv,
      getFlagsSpecification(vulnerabilitiesUnassignSubcommand.options)
    )
  );
  if (typeof parsedArgs === 'number') return parsedArgs;
  const { args, flags: opts } = parsedArgs;
  const json = Boolean(opts['--json']);
  const [reference] = args;
  const invalid = referenceError(args);
  if (invalid) return usageError(client, json, invalid);

  const telemetry = new SecurityVulnerabilitiesUnassignTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentVulnerability(reference);
  telemetry.trackCliFlagJson(opts['--json']);

  const ctx = await getContext(client, json);
  if (typeof ctx === 'number') return ctx;
  try {
    const found = await findVulnerability(client, ctx, reference);
    if (typeof found === 'number') return found;
    return await setAssignee(client, ctx, found, null);
  } catch (error) {
    return failRequest(
      client,
      ctx,
      error,
      `unassign vulnerability ${reference}`,
      ASSIGN_ROLES
    );
  }
}

/** Assigns the vulnerability to `assignee`, or to nobody when it is null. */
async function setAssignee(
  client: Client,
  ctx: Context,
  { vulnerability, names }: Found,
  assignee: Assignee | null
) {
  const uid = assignee?.uid ?? null;
  const unchanged = (vulnerability.assignee ?? null) === uid;
  const reference = toReference(names, vulnerability);
  if (!unchanged) {
    const url = new URL(
      `${getFindingsUrl()}/${encodeURIComponent(vulnerability.findingId)}/assignee`
    );
    url.searchParams.set('teamId', ctx.team.id);
    if (!ctx.json) output.spinner('Updating vulnerability…');
    try {
      await client.fetch(url.href, { method: 'POST', body: { assignee: uid } });
    } catch (error) {
      // Only this request's failures say something about the assignment:
      // the lookups before it report their own.
      const refused = assignmentRefusal(client, ctx, error, {
        reference,
        findingId: vulnerability.findingId,
        assign: Boolean(assignee),
      });
      if (!refused) throw error;
      output.debug(error);
      return fail(client, ctx.json, refused);
    }
    output.stopSpinner();
  }
  if (ctx.json) {
    return printJson(client, {
      vulnerability: { ...vulnerability, assignee: uid },
      outcome: unchanged ? 'unchanged' : assignee ? 'assigned' : 'unassigned',
    });
  }
  const to = assignee ? ` to ${remoteText(assignee.label)}` : '';
  output.print(
    unchanged
      ? `  ${reference} is already ${assignee ? `assigned${to}` : 'unassigned'}.\n`
      : `${chalk.green('✓')} ${assignee ? 'Assigned' : 'Unassigned'} ${reference}${to}\n`
  );
  if (!client.stdout.isTTY || client.nonInteractive) {
    client.stdout.write(`${reference}\n`);
  }
  return 0;
}

/**
 * Why Security Review refused the assignee request itself, when the response
 * says: the member can't be assigned, or the login can't be used for it.
 */
function assignmentRefusal(
  client: Client,
  ctx: Context,
  error: unknown,
  {
    reference,
    findingId,
    assign,
  }: { reference: string; findingId: string; assign: boolean }
): Failure | undefined {
  const status = isAPIError(error) ? error.status : undefined;
  if (status === 400 && assign) {
    return {
      reason: AGENT_REASON.INVALID_REQUEST,
      message: `Can't assign vulnerability ${reference}. Only confirmed members of ${ctx.contextName} can be assigned a vulnerability.`,
    };
  }
  // Security Review takes a DPoP login on some of its routes only, and the
  // user's role has nothing to do with it.
  if (status === 401 && client.authConfig.dpop) {
    const verb = assign ? 'assign' : 'unassign';
    return {
      reason: AGENT_REASON.NOT_AUTHORIZED,
      message: `Can't ${verb} vulnerability ${reference} with a DPoP login.`,
      detail:
        "Security Review doesn't accept one for assigning or unassigning vulnerabilities.",
      url: {
        href: dashboardUrl(ctx, findingId),
        when: `${assign ? 'Assign' : 'Unassign'} it in the dashboard`,
      },
    };
  }
  return undefined;
}

/**
 * Finds the team member `--assignee` names: `me` is the signed-in user,
 * anything else a username, email, or user ID. `withoutLookup` are the
 * commands that need no lookup, for a user who can't read the team's members.
 */
async function findAssignee(
  client: Client,
  ctx: Context,
  identifier: string,
  withoutLookup: NextStep[]
): Promise<Assignee | number> {
  if (identifier === 'me') {
    const user = await getUser(client);
    return { uid: user.id, label: user.username || user.email || user.id };
  }
  let member: TeamMember | null;
  try {
    member = await getTeamMemberByIdentifier(client, ctx.team.id, identifier);
  } catch (error) {
    // The lookup failed, not the command's own request: say so, and never
    // with what that request's failure would mean.
    const status = isAPIError(error) ? error.status : undefined;
    if (status === 401 || status === 429) {
      return failRequest(
        client,
        ctx,
        error,
        `look up team member ${identifier}`
      );
    }
    output.debug(error);
    return fail(
      client,
      ctx.json,
      status === 403
        ? {
            reason: AGENT_REASON.PERMISSION_DENIED,
            message: `Couldn't find team member ${identifier}. You can't look up team members in ${ctx.contextName}.`,
            next: withoutLookup,
          }
        : {
            reason: AGENT_REASON.API_ERROR,
            message: `Failed to look up team member ${identifier}.`,
          }
    );
  }
  if (!member) {
    return fail(client, ctx.json, {
      reason: AGENT_REASON.NOT_FOUND,
      message: `Couldn't find team member ${identifier} in ${ctx.contextName}.`,
      next: {
        command: withGlobalFlags(client, 'teams members list'),
        when: 'List the team members',
      },
    });
  }
  return { uid: member.uid, label: teamMemberLabel(member) };
}

/** Names an assignee, by their user ID when they left the team or the lookup fails. */
async function assigneeLabel(client: Client, teamId: string, uid: string) {
  const members = await getTeamMembersByIds(client, teamId, [uid]).catch(
    error => {
      output.debug(`Couldn't look up the assignee: ${error}`);
      return undefined;
    }
  );
  const member = members?.get(uid);
  return member ? teamMemberLabel(member) : uid;
}

async function setStatus(
  client: Client,
  ctx: Context,
  { vulnerability, names }: Found,
  verb: 'dismissed' | 'reopened',
  body: { status: SecurityVulnerability['status'] } & Record<
    string,
    string | null
  >
) {
  const outcome = vulnerability.status === body.status ? 'unchanged' : verb;
  const finding =
    outcome === 'unchanged'
      ? vulnerability
      : await postStatus(client, ctx, vulnerability.findingId, body);
  const reference = toReference(names, vulnerability);
  if (ctx.json) {
    return printJson(client, { vulnerability: finding, outcome });
  }
  output.print(
    outcome === 'unchanged'
      ? `  ${reference} is already ${body.status}.\n`
      : `${chalk.green('✓')} ${verb === 'dismissed' ? 'Dismissed' : 'Reopened'} ${reference}\n`
  );
  if (!client.stdout.isTTY || client.nonInteractive) {
    client.stdout.write(`${reference}\n`);
  }
  return 0;
}

async function postStatus(
  client: Client,
  ctx: Context,
  findingId: string,
  body: Record<string, string | null>
) {
  const url = new URL(
    `${getFindingsUrl()}/${encodeURIComponent(findingId)}/status`
  );
  url.searchParams.set('teamId', ctx.team.id);
  if (!ctx.json) output.spinner('Updating vulnerability…');
  const { finding } = await client.fetch<{ finding: unknown }>(url.href, {
    method: 'POST',
    body,
  });
  output.stopSpinner();
  return finding;
}

/** Finds the vulnerability a reference or ID names, in any status, with the names of its targets. */
async function findVulnerability(
  client: Client,
  ctx: Context,
  reference: string
): Promise<Found | number> {
  const [, owner, name, number] = REFERENCE_PATTERN.exec(reference) ?? [];
  let query: Record<string, string> = { findingId: reference.toUpperCase() };
  if (number && owner) {
    // Page through every target's vulnerability with that number and match the repository client-side.
    // TODO: Pass the API's `repository` filter here instead (follow-up to the --repository list flag).
    query = { number };
  } else if (number) {
    const project = await getProjectByNameOrId(client, name, ctx.team.id);
    if (project instanceof ProjectNotFound) {
      return notFound(client, ctx, reference);
    }
    query = { projectId: project.id, number };
  }

  if (!ctx.json) output.spinner('Fetching vulnerability…');
  let cursor: string | undefined;
  do {
    const page = await fetchVulnerabilities(client, {
      teamId: ctx.team.id,
      ...query,
      limit: '100',
      cursor,
    });
    const repositoryId = page.repositories.find(
      r => r.name.toLowerCase() === `${owner}/${name}`.toLowerCase()
    )?.id;
    const vulnerability = owner
      ? page.findings.find(v => v.target.id === repositoryId)
      : page.findings[0];
    if (vulnerability) {
      output.stopSpinner();
      const names = await targetNames(client, ctx.team.id, page.repositories, [
        vulnerability.target,
        ...vulnerability.relatedFindings.map(r => r.target),
      ]);
      return { vulnerability, names };
    }
    cursor = owner ? (page.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return notFound(client, ctx, reference);
}

/** Names targets: repositories from the page, projects by looking them up, falling back to the ID. */
async function targetNames(
  client: Client,
  teamId: string,
  repositories: SecurityVulnerabilitiesResponse['repositories'],
  targets: SecurityVulnerabilityTarget[]
) {
  const names = new Map(repositories.map(({ id, name }) => [id, name]));
  const projectIds = new Set(
    targets.filter(t => t.kind === 'project').map(t => t.id)
  );
  await Promise.all(
    [...projectIds].map(async id => {
      const project = await getProjectByNameOrId(client, id, teamId).catch(
        () => undefined
      );
      names.set(
        id,
        project && !(project instanceof ProjectNotFound) ? project.name : id
      );
    })
  );
  return names;
}

function dashboardUrl(ctx: Context, findingId: string) {
  return `https://vercel.com/${ctx.team.slug}/~/security/vulnerabilities/${findingId}`;
}

function toReference(
  names: Map<string, string>,
  { target, number }: { target: SecurityVulnerabilityTarget; number: number }
) {
  return `${names.get(target.id) ?? target.id}/${number}`;
}

/** Multi-line remote text made safe line by line, keeping its line breaks. */
function remoteLines(text: string) {
  return text.split(/\r?\n/).map(remoteText).join('\n');
}

function formatChange(change: SecurityVulnerabilityChange | null) {
  if (!change) return null;
  const pr = change.pullRequestNumber ? ` (#${change.pullRequestNumber})` : '';
  return `${change.repository}@${change.commitSha.slice(0, 7)}${pr}`;
}

function referenceError(args: string[]) {
  const [reference] = args;
  return (
    (args.length !== 1 ||
      (!REFERENCE_PATTERN.test(reference) && !ID_PATTERN.test(reference))) &&
    'Pass one vulnerability: <project>/<number>, <owner>/<repo>/<number> for a repository, or its 26-character ID.'
  );
}

function isCommaListOf(value: string, allowed: string[]) {
  return value.split(',').every(item => allowed.includes(item));
}

function isDismissalReason(value: string): value is DismissalReason {
  return (DISMISSAL_REASONS as readonly string[]).includes(value);
}

function getFindingsUrl() {
  return (
    process.env.VERCEL_SECURITY_FINDINGS_API_URL ||
    `${getSecurityReviewApiUrl()}/v1/security-findings`
  );
}

function fetchVulnerabilities(
  client: Client,
  query: Record<string, string | undefined>
) {
  const url = new URL(getFindingsUrl());
  for (const [key, value] of Object.entries(query)) {
    if (value) url.searchParams.set(key, value);
  }
  return client.fetch<SecurityVulnerabilitiesResponse>(url.href);
}

/**
 * These commands report a failure of any non-interactive run as a JSON error
 * document, with or without `--json`. Callers may read it, so changing that is
 * a contract change of its own.
 */
const REPORTING: Reporting = { jsonWhenNonInteractive: true };

function fail(client: Client, json: boolean, failure: Failure) {
  return reportFailure(client, json, failure, REPORTING);
}

function usageError(client: Client, json: boolean, message: string) {
  return reportUsageError(client, json, message, REPORTING);
}

function parseCommand<T>(client: Client, argv: string[], parse: () => T) {
  return parseSecurityCommand(client, argv, parse, REPORTING);
}

function getContext(client: Client, json: boolean) {
  return getTeamContext(client, json, 'vulnerabilities', REPORTING);
}

function notFound(client: Client, ctx: Context, reference: string) {
  return fail(client, ctx.json, {
    reason: AGENT_REASON.NOT_FOUND,
    message: `Couldn't find vulnerability ${reference} in ${ctx.contextName}.`,
    next: {
      command: withGlobalFlags(
        client,
        'security vulnerabilities list --status all'
      ),
      when: 'List vulnerabilities in every status',
    },
  });
}

function failRequest(
  client: Client,
  ctx: Context,
  error: unknown,
  action: string,
  requiredRoles?: string
) {
  return reportFailedRequest(client, ctx, error, action, {
    requiredRoles,
    conflict: "Closed vulnerabilities can't be dismissed or reopened.",
    ...REPORTING,
  });
}
