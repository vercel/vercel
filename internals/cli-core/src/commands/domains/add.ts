import chalk from 'chalk';

import * as ERRORS from '../../util/errors-ts';
import { isAPIError } from '../../util/errors-ts';
import type Client from '../../util/client';
import { getContextName } from '../../util/get-scope';
import stamp from '../../util/output/stamp';
import { getCommandName } from '../../util/pkg-name';
import addDomainToTeam from '../../util/domains/add-domain';
import { isPublicSuffix } from '../../util/domains/is-public-suffix';
import isRootDomain from '../../util/is-root-domain';
import { getDomainConfig } from '../../util/domains/get-domain-config';
import { addDomainToProject } from '../../util/projects/add-domain-to-project';
import {
  getProjectDomain,
  getProjectDomainByName,
} from '../../util/projects/get-project-domain';
import { moveProjectDomain } from '../../util/projects/move-project-domain';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import { describeApiError } from '../../util/describe-api-error';
import { remoteText } from '../../util/output/remote-text';
import {
  canPromptForApproval,
  requireApproval,
  type ApprovalFlags,
} from '../../util/approval';
import output from '../../output-manager';
import { DomainsAddTelemetryClient } from '../../util/telemetry/commands/domains/add';
import { addSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { errorToString } from '@vercel/error-utils';
import { quoteArg } from '../../util/flags/quote-arg';
import { parse as parseDomain } from 'tldts';
import {
  DEFAULT_REDIRECT_STATUS_CODE,
  isRedirectStatusCode,
  setProjectDomainRedirect,
  type RedirectStatusCode,
} from '../../util/projects/set-project-domain-redirect';
import {
  openUrlInBrowserCommand,
  outputActionRequired,
  outputAgentError,
  outputAgentSuccess,
  shouldEmitNonInteractiveCommandError,
  withGlobalFlags,
  writeAgentError,
} from '../../util/agent-output';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { AGENT_REASON } from '../../util/agent-output-constants';
import {
  jsonNextStep,
  runWithJsonOutput,
  writeJsonResult,
  type JsonNextStep,
  type JsonWarning,
} from '../../util/json-output';

const VERCEL_DOMAINS_DASHBOARD = 'https://vercel.com/dashboard/domains';

/**
 * The redirect asked for. `statusCode` is unset without
 * `--redirect-status-code`: a domain that already redirects keeps its code,
 * and a new redirect gets the default.
 */
type Redirect = { target: string; statusCode?: RedirectStatusCode };

function usageError(client: Client, message: string): number {
  outputAgentError(
    client,
    { status: 'error', reason: 'invalid_arguments', message },
    2
  );
  output.error(message);
  return 2;
}

/** A lowercase domain name, such as example.com, with no scheme or path. */
function isDomainName(value: string): boolean {
  const parsed = parseDomain(value);
  return (
    /^[a-z0-9.-]+$/.test(value) &&
    Boolean(parsed.domain) &&
    parsed.hostname === value
  );
}

/**
 * Reads `--redirect` and `--redirect-status-code`. Returns the redirect
 * (`undefined` without `--redirect`) or a usage error message. Nothing is
 * sent before these pass.
 */
function readRedirect(
  flags: { '--redirect'?: string; '--redirect-status-code'?: number },
  domainName: string,
  projectName: string | undefined
): Redirect | undefined | string {
  const rawTarget = flags['--redirect'];
  const statusCode = flags['--redirect-status-code'];
  if (rawTarget === undefined) {
    return statusCode === undefined
      ? undefined
      : '--redirect-status-code needs --redirect.';
  }
  if (!projectName) {
    return `--redirect needs a project: domains add ${domainName} <project> --redirect ${rawTarget}.`;
  }
  const target = rawTarget.trim().toLowerCase();
  if (!isDomainName(target)) {
    return 'Invalid --redirect. Use a domain on the project, such as example.com, without https:// or a path.';
  }
  if (target === domainName.toLowerCase()) {
    return "A domain can't redirect to itself. Pass the domain to send requests to with --redirect.";
  }
  if (statusCode !== undefined && !isRedirectStatusCode(statusCode)) {
    return 'Invalid --redirect-status-code. Use 301, 302, 307, or 308.';
  }
  return { target, statusCode };
}

/**
 * What `--redirect` did: the sentence to append to the result, the redirect
 * the domain now has, and whether this run changed it.
 */
type AppliedRedirect = {
  summary: string;
  target: string;
  statusCode: RedirectStatusCode;
  changed: boolean;
};

/** The `--json` domain fields for a redirect, mirroring the API's. */
function redirectJsonFields(applied: AppliedRedirect | undefined) {
  return applied
    ? { redirect: applied.target, redirectStatusCode: applied.statusCode }
    : {};
}

/** `example.com (308)`, or the target alone without a valid code. */
function formatRedirect(target: string, code: number | null | undefined) {
  return code ? `${target} (${code})` : target;
}

/**
 * Points a domain that's on the project at `redirect`, keeping its git branch
 * and custom environment, and its current status code unless one was passed.
 * `added` says whether this run added the domain. Returns what it did (see
 * `AppliedRedirect`), or an exit code when it fails.
 */
async function applyRedirect(
  client: Client,
  domainName: string,
  projectName: string,
  redirect: Redirect,
  added: boolean
): Promise<AppliedRedirect | number> {
  output.spinner(`Redirecting ${domainName} to ${redirect.target}`);
  let current: Awaited<ReturnType<typeof getProjectDomain>> | Error;
  try {
    current = await getProjectDomain(client, projectName, domainName);
  } catch (err: unknown) {
    current = err instanceof Error ? err : new Error(errorToString(err));
  }

  let statusCode: RedirectStatusCode = DEFAULT_REDIRECT_STATUS_CODE;
  let result: Awaited<ReturnType<typeof setProjectDomainRedirect>> | Error =
    current;
  if (!(current instanceof Error)) {
    const currentCode = current.redirectStatusCode;
    statusCode =
      redirect.statusCode ??
      (current.redirect && currentCode && isRedirectStatusCode(currentCode)
        ? currentCode
        : DEFAULT_REDIRECT_STATUS_CODE);
    if (
      current.redirect === redirect.target &&
      current.redirectStatusCode === statusCode
    ) {
      output.stopSpinner();
      return {
        summary: ` It already redirects to ${formatRedirect(redirect.target, statusCode)}.`,
        target: redirect.target,
        statusCode,
        changed: false,
      };
    }
    try {
      result = await setProjectDomainRedirect(
        client,
        projectName,
        current,
        redirect.target,
        statusCode
      );
    } catch (err: unknown) {
      result = err instanceof Error ? err : new Error(errorToString(err));
    }
  }
  output.stopSpinner();

  if (!(current instanceof Error) && !(result instanceof Error)) {
    return {
      summary: current.redirect
        ? ` Changed its redirect from ${formatRedirect(current.redirect, current.redirectStatusCode)} to ${formatRedirect(redirect.target, statusCode)}.`
        : ` Redirects to ${formatRedirect(redirect.target, statusCode)}.`,
      target: redirect.target,
      statusCode,
      changed: true,
    };
  }

  // Only the API's own explanation says why (the target isn't on the
  // project, a redirect chain, a permission); its codes don't tell them apart.
  const failure = result as Error;
  const apiError = isAPIError(failure) ? failure : undefined;
  const cause = apiError?.code
    ? ` The API returned an error (${apiError.code}).`
    : '';
  const message = added
    ? `Added ${domainName} to project ${projectName}, but couldn't redirect it to ${redirect.target}.${cause}`
    : `Couldn't redirect ${domainName} to ${redirect.target}.${cause}`;
  // Rerunning is safe: the domain is on the project, so only the redirect is
  // sent again. It keeps the caller's --redirect-status-code, if any.
  const rerun = withGlobalFlags(
    client,
    `domains add ${quoteArg(domainName)} ${quoteArg(projectName)} --redirect ${quoteArg(redirect.target)}${
      redirect.statusCode
        ? ` --redirect-status-code ${redirect.statusCode}`
        : ''
    }`
  );
  outputAgentError(
    client,
    {
      status: 'error',
      reason: AGENT_REASON.REDIRECT_FAILED,
      message,
      ...(apiError?.serverMessage && {
        data: { apiMessage: apiError.serverMessage },
      }),
      next: [
        {
          command: withGlobalFlags(
            client,
            `domains add ${quoteArg(redirect.target)} ${quoteArg(projectName)}`
          ),
          when: `if ${redirect.target} isn't on the project yet: a domain can only redirect to a domain on the same project`,
        },
        {
          command: rerun,
          when: 'to set the redirect again; safe to repeat',
        },
      ],
    },
    1
  );
  output.error(message);
  if (apiError?.serverMessage) output.log(apiError.serverMessage);
  return 1;
}

/**
 * Extra next[] entries when add fails—often user doesn't own the domain yet
 * (domains add is for domains you already own / control via DNS).
 */
function nextCommandsForDomainsAddFailure(
  client: Client,
  domainName: string,
  projectName: string,
  err: Error
): Array<{ command: string; when?: string }> {
  const next: Array<{ command: string; when?: string }> = [
    {
      command: withGlobalFlags(client, `domains inspect ${domainName}`),
      when: 'to inspect domain configuration and ownership',
    },
  ];
  const apiErr = err as Error & { code?: string };
  const code = typeof apiErr.code === 'string' ? apiErr.code : '';
  const msg = err.message.toLowerCase();
  const status = isAPIError(err) ? err.status : undefined;

  const looksLikeOwnershipOrPurchaseIssue =
    code === 'not_domain_owner' ||
    code === 'invalid_domain' ||
    code === 'domain_not_found' ||
    (status === 403 &&
      (msg.includes('not authorized') || msg.includes('forbidden'))) ||
    msg.includes('not verified') ||
    msg.includes('do not own') ||
    msg.includes('not the owner');

  // Conflict on another project—force/inspect already covered elsewhere; still hint buy if wrong domain
  const aliasConflict =
    code === 'ALIAS_DOMAIN_EXIST' ||
    status === 409 ||
    msg.includes('already assigned') ||
    msg.includes('already in use');

  if (looksLikeOwnershipOrPurchaseIssue || aliasConflict) {
    next.push({
      command: withGlobalFlags(client, `domains buy ${domainName}`),
      when: 'to buy the domain; it returns the price and needed details, and charges nothing until a person approves the price',
    });
    next.push({
      command: withGlobalFlags(client, 'domains transfer-in'),
      when: 'to transfer a domain you already own from another registrar into Vercel',
    });
    next.push({
      command: openUrlInBrowserCommand(VERCEL_DOMAINS_DASHBOARD),
      when: 'to open the Domains dashboard in your browser',
    });
  }

  // Only suggest `--force` when we have a target project to move the domain
  // onto; without one the command would be malformed (`domains add <domain>
  // --force`).
  if (aliasConflict && !looksLikeOwnershipOrPurchaseIssue && projectName) {
    next.push({
      command: withGlobalFlags(
        client,
        `domains add ${domainName} ${projectName} --force`
      ),
      when: 'to move it from another project in this team, once a person approves the move',
    });
  }

  return next;
}

/**
 * Suggested follow-ups after a successful `domains add`, surfaced to agents in
 * the non-interactive success payload's next[].
 */
function nextCommandsForDomainsAddSuccess(
  client: Client,
  domainName: string,
  projectName?: string
): Array<{ command: string; when?: string }> {
  if (!projectName) {
    return [
      {
        command: withGlobalFlags(client, `domains add ${domainName} <project>`),
        when: 'to attach this domain to a project',
      },
      {
        command: withGlobalFlags(client, `domains inspect ${domainName}`),
        when: 'to inspect domain configuration and ownership',
      },
    ];
  }

  return [
    {
      command: withGlobalFlags(client, `domains verify ${domainName}`),
      when: 'to check DNS configuration and see the records you need to set',
    },
    {
      command: withGlobalFlags(client, `domains inspect ${domainName}`),
      when: 'to inspect domain configuration and ownership',
    },
  ];
}

/**
 * Prints how the domain gets traffic. Returns the warnings, for `--json`,
 * which prints nothing.
 */
async function printDomainConfiguration(
  client: Client,
  domainName: string
): Promise<JsonWarning[]> {
  if (isPublicSuffix(domainName)) {
    output.log(
      'The domain will automatically get assigned to your latest production deployment.'
    );
    return [];
  }

  const domainConfig = await getDomainConfig(client, domainName);

  if (!(domainConfig instanceof Error) && domainConfig.misconfigured) {
    output.warn(
      `This domain is not configured properly. Run ${getCommandName(
        `domains verify ${domainName}`
      )} to see how to configure it.`
    );
    return [
      {
        reason: 'domain_misconfigured',
        message: `This domain is not configured properly. Run vercel domains verify ${domainName} to see how to configure it.`,
      },
    ];
  }
  output.log(
    'The domain will automatically get assigned to your latest production deployment.'
  );
  return [];
}

/** The `--json` `next` of a domain added to a project. */
function domainAddedNext(client: Client, domainName: string): JsonNextStep[] {
  return [
    jsonNextStep(
      client,
      ['domains', 'verify', domainName],
      'Check the DNS configuration and the records to set'
    ),
    jsonNextStep(
      client,
      ['domains', 'inspect', domainName],
      'Inspect the domain'
    ),
  ];
}

/** A domain that `--force` moved from another project. */
/** A project's name, or `undefined` when the lookup fails. */
async function lookUpProjectName(
  client: Client,
  projectId: string
): Promise<string | undefined> {
  try {
    const project = await getProjectByNameOrId(client, projectId);
    return project instanceof Error ? undefined : project.name;
  } catch {
    return undefined;
  }
}

interface MovedDomain {
  previousProjectId: string;
  /** The previous project as shown: its name when known, else its ID. */
  previous: string;
  /** For the `--json` result. */
  warnings: JsonWarning[];
}

/**
 * `--force`: moves the domain from the project it's on to `projectName` in one
 * request, once approved. The API checks the move before it writes, so when
 * it's refused nothing changed and the domain still serves from its project.
 * Returns the move, an exit code once a failure is reported, or `undefined`
 * when the domain isn't on a project in this team, so the add's own error
 * applies.
 */
async function moveFromOtherProject(
  client: Client,
  domainName: string,
  projectName: string,
  contextName: string,
  conflictProject: { id?: string; name?: string } | undefined,
  flags: ApprovalFlags,
  json: boolean
): Promise<MovedDomain | number | undefined> {
  const current = await getProjectDomainByName(client, domainName);
  const currentDomain = current instanceof Error ? undefined : current;
  const previousProjectId = conflictProject?.id ?? currentDomain?.projectId;
  if (!previousProjectId) {
    return undefined;
  }
  // The conflict usually names only the project ID. Show its name when the
  // lookup finds it, since the approval and the receipt name it.
  const previousName =
    conflictProject?.name ??
    (await lookUpProjectName(client, previousProjectId));
  const previous = remoteText(previousName ?? previousProjectId);
  const move = `${domainName} to project ${projectName}`;

  // The API moves a redirect only with the domain it redirects to.
  if (currentDomain?.redirect) {
    const target = isDomainName(currentDomain.redirect)
      ? currentDomain.redirect
      : undefined;
    return reportMoveFailure(client, {
      reason: AGENT_REASON.CONFLICT,
      message: `Can't move ${move}. It redirects to ${target ?? 'another domain'}.`,
      previousProjectId,
      recovery: {
        label: 'Move the domain it redirects to instead',
        args: ['domains', 'add', target ?? '<DOMAIN>', projectName, '--force'],
        when: target
          ? undefined
          : 'Replace <DOMAIN> with the domain it redirects to',
      },
    });
  }

  const destination = await getProjectByNameOrId(client, projectName);
  if (destination instanceof Error) {
    return reportMoveFailure(client, {
      reason: AGENT_REASON.PROJECT_NOT_FOUND,
      message: `Couldn't find project ${projectName} in ${contextName}.`,
      previousProjectId,
    });
  }

  const warnings: JsonWarning[] = [];
  // Scripts have always moved the domain without a terminal or an approval.
  // Keep that working until the next major, with a warning. Agents never take
  // this path: they need the approval below.
  if (
    !client.isAgent &&
    !canPromptForApproval(client) &&
    flags['--confirm-name'] === undefined
  ) {
    const message = `Moving a domain from another project without a terminal will need --confirm-name in a future major version. Add --confirm-name ${domainName} to keep this working.`;
    if (json) {
      warnings.push({ reason: AGENT_REASON.DEPRECATED, message });
    } else {
      output.warning(message);
    }
  } else {
    const approval = await requireApproval(
      client,
      addSubcommand.consequence,
      {
        kind: 'change',
        action: 'move',
        preposition: 'the',
        noun: 'domain',
        target: domainName,
        team: contextName,
        effects: [
          `Moves ${domainName} from project ${previous} to project ${projectName}.`,
          `Domains on ${previous} that redirect to it move with it.`,
          ...(currentDomain?.gitBranch
            ? [`Clears its Git branch ${remoteText(currentDomain.gitBranch)}.`]
            : []),
        ],
      },
      flags
    );
    if (!approval.approved) {
      return approval.exitCode;
    }
    warnings.push(...approval.warnings);
  }

  let result: Awaited<ReturnType<typeof moveProjectDomain>> | Error;
  try {
    result = await moveProjectDomain(
      client,
      previousProjectId,
      domainName,
      destination.id
    );
  } catch (err: unknown) {
    result = err instanceof Error ? err : new Error(errorToString(err));
  }
  if (!(result instanceof Error)) {
    return { previousProjectId, previous, warnings };
  }

  const described = describeApiError(result, {
    action: 'move',
    target: move,
    notFoundTarget: domainName,
    mutation: true,
  });
  const deploymentFailed =
    isAPIError(result) && result.code === 'latest_production_deployment_error';
  const unknown = described.reason === AGENT_REASON.UNKNOWN_OUTCOME;
  return reportMoveFailure(client, {
    reason: deploymentFailed ? AGENT_REASON.CONFLICT : described.reason,
    message: deploymentFailed
      ? `Can't move ${move}. Its latest production deployment failed.`
      : described.message,
    previousProjectId,
    remoteMessage:
      isAPIError(result) && result.serverMessage
        ? remoteText(result.serverMessage)
        : undefined,
    unknown,
    data: described.data,
    recovery: unknown
      ? {
          label: 'Check which project the domain is on',
          args: ['domains', 'inspect', domainName],
        }
      : deploymentFailed
        ? {
            label: `Deploy ${projectName} to production, then run`,
            args: ['domains', 'add', domainName, projectName, '--force'],
          }
        : undefined,
  });
}

/**
 * Reports a `--force` move that didn't happen, or may not have: the error, the
 * API's message as a detail row, and the recovery. Returns exit code 1.
 */
function reportMoveFailure(
  client: Client,
  failure: {
    reason: string;
    message: string;
    previousProjectId: string;
    remoteMessage?: string;
    /** The request may have moved the domain. */
    unknown?: boolean;
    data?: Record<string, unknown>;
    recovery?: { label: string; args: string[]; when?: string };
  }
): number {
  output.stopSpinner();
  const next = failure.recovery
    ? [jsonNextStep(client, failure.recovery.args, failure.recovery.when)]
    : [];
  if (shouldEmitNonInteractiveCommandError(client)) {
    writeAgentError(client, {
      status: 'error',
      reason: failure.reason,
      message: failure.message,
      retryable: false,
      data: {
        ...failure.data,
        remote: failure.unknown ? 'unknown' : 'none',
        previousProjectId: failure.previousProjectId,
        ...(failure.remoteMessage && { remoteMessage: failure.remoteMessage }),
      },
      ...(next.length > 0 && { next }),
    });
    return 1;
  }
  output.fatal(failure.message);
  if (failure.remoteMessage) {
    output.print(`  Vercel API: ${failure.remoteMessage}\n`);
  }
  if (!failure.unknown) {
    output.print('  Nothing was changed.\n');
  }
  if (failure.recovery) {
    output.print(`\n  ${failure.recovery.label}:\n    ${next[0].command}\n`);
  }
  return 1;
}

export default async function add(client: Client, argv: string[]) {
  if (argv.includes('--json')) {
    return runWithJsonOutput(client, () => addDomain(client, argv, true));
  }
  return addDomain(client, argv, false);
}

async function addDomain(client: Client, argv: string[], json: boolean) {
  const telemetry = new DomainsAddTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(addSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'invalid_arguments',
          message: error instanceof Error ? error.message : String(error),
        },
        2
      );
    }
    printError(error);
    return 2;
  }
  const { args, flags: opts } = parsedArgs;

  const force = opts['--force'];
  telemetry.trackCliFlagForce(force);
  telemetry.trackCliOptionConfirmName(opts['--confirm-name']);
  telemetry.trackCliFlagJson(opts['--json']);
  // Scope the mutation to the linked project's team (like `domains ls`) so a
  // stale ambient team can't be targeted.
  const contextName = await getContextName(client, {
    resolveLocalScope: true,
  });

  if (args.length < 1 || args.length > 2) {
    if (client.nonInteractive) {
      const cmd = withGlobalFlags(client, 'domains add <domain> [project]');
      outputActionRequired(
        client,
        {
          status: 'action_required',
          reason: 'missing_arguments',
          action: 'missing_arguments',
          message: `Run: ${cmd}`,
          next: [
            {
              command: cmd,
              when: 'to add a domain to your team, or pass a project name to assign it to a project',
            },
          ],
        },
        2
      );
    }
    output.error(
      `${getCommandName(
        'domains add <domain> [project]'
      )} expects one or two arguments.`
    );
    return 2;
  }

  const domainName = String(args[0]);
  const projectName = args.length === 2 ? String(args[1]) : undefined;
  telemetry.trackCliArgumentDomain(domainName);
  telemetry.trackCliArgumentProject(args[1]);
  telemetry.trackCliOptionRedirect(opts['--redirect']);
  telemetry.trackCliOptionRedirectStatusCode(opts['--redirect-status-code']);

  const redirect = readRedirect(opts, domainName, projectName);
  if (typeof redirect === 'string') {
    return usageError(client, redirect);
  }
  // What --redirect did, appended to the result.
  let redirectSummary = '';
  let appliedRedirect: AppliedRedirect | undefined;

  if (!projectName) {
    if (!isPublicSuffix(domainName) && !isRootDomain(domainName)) {
      const cmd = withGlobalFlags(
        client,
        `domains add ${domainName} <project>`
      );
      const message = `Only apex domains can be added without a project. To add the subdomain ${domainName}, pass a project: ${cmd}`;
      if (client.nonInteractive) {
        outputActionRequired(
          client,
          {
            status: 'action_required',
            reason: 'project_required_for_subdomain',
            action: 'add_with_project',
            message,
            next: [
              {
                command: cmd,
                when: 'to add this subdomain to a specific project',
              },
            ],
          },
          1
        );
      }
      output.error(message);
      return 1;
    }

    const addStamp = stamp();
    let addResult: Awaited<ReturnType<typeof addDomainToTeam>>;
    try {
      addResult = await addDomainToTeam(client, domainName, contextName);
    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error(String(err));
      if (client.nonInteractive) {
        const status = isAPIError(error) ? error.status : undefined;
        const apiErr = error as Error & { code?: string };
        const code = typeof apiErr.code === 'string' ? apiErr.code : '';
        const msg = error.message.toLowerCase();
        let reason =
          status === 403
            ? 'forbidden'
            : status === 404
              ? 'not_found'
              : status === 409 || msg.includes('already')
                ? 'alias_conflict'
                : 'domain_add_failed';
        if (
          code === 'not_domain_owner' ||
          (status === 403 && msg.includes('not authorized'))
        ) {
          reason = 'domain_not_owned';
        }
        let message = errorToString(error);
        if (
          reason === 'domain_not_owned' ||
          code === 'invalid_domain' ||
          msg.includes('not authorized to use')
        ) {
          message +=
            " domains add is for domains you already own or control via DNS. If you have not purchased the domain yet, run 'domains buy' to get its price, and buy it only after the user approves that price; use 'domains transfer-in' to move an existing registration to Vercel.";
        }
        outputAgentError(
          client,
          {
            status: 'error',
            reason,
            message,
            next: nextCommandsForDomainsAddFailure(
              client,
              domainName,
              '',
              error
            ),
          },
          1
        );
      }
      output.prettyError(error);
      return 1;
    }

    if (addResult instanceof ERRORS.InvalidDomain) {
      if (client.nonInteractive) {
        outputAgentError(
          client,
          {
            status: 'error',
            reason: 'invalid_domain',
            message: errorToString(addResult),
          },
          1
        );
      }
      output.prettyError(addResult);
      return 1;
    }

    if (addResult instanceof ERRORS.DomainAlreadyExists) {
      if (client.nonInteractive) {
        outputAgentError(
          client,
          {
            status: 'error',
            reason: 'domain_already_exists',
            message: errorToString(addResult),
          },
          1
        );
      }
      output.prettyError(addResult);
      return 1;
    }

    if (json) {
      return writeJsonResult(client, {
        domain: { id: addResult.id, name: addResult.name, project: null },
        outcome: 'added',
        next: [
          jsonNextStep(
            client,
            ['domains', 'add', domainName, '<PROJECT>'],
            'Attach it to a project, replacing <PROJECT>'
          ),
          jsonNextStep(
            client,
            ['domains', 'inspect', domainName],
            'Inspect the domain'
          ),
        ],
      });
    }

    if (client.nonInteractive) {
      outputAgentSuccess(
        client,
        {
          status: 'success',
          reason: 'domain_added',
          message: `Domain ${domainName} added to ${contextName}.`,
          next: nextCommandsForDomainsAddSuccess(client, domainName),
        },
        0
      );
    }

    output.success(
      `Domain ${chalk.bold(domainName)} added to ${chalk.bold(
        contextName
      )}. ${addStamp()}`
    );

    return 0;
  }

  const addStamp = stamp();

  // Set when --force moved the domain from another project.
  let moved: MovedDomain | undefined;
  const aliasTarget = await addDomainToProject(client, projectName, domainName);

  if (aliasTarget instanceof Error) {
    if (
      aliasTarget instanceof ERRORS.APIError &&
      aliasTarget.code === 'ALIAS_DOMAIN_EXIST'
    ) {
      const conflictProject = aliasTarget.project as
        | { id?: string; name?: string }
        | undefined;

      // The domain may already be assigned to the project the user requested.
      // The API does not always include the conflicting project in the error
      // body, so confirm by querying the project's domains directly. In either
      // case, treat it as an idempotent success rather than an "assigned to
      // another project" error.
      let alreadyOnRequestedProject = Boolean(
        conflictProject &&
          (conflictProject.id === projectName ||
            conflictProject.name === projectName)
      );

      if (!alreadyOnRequestedProject) {
        const existing = await getProjectDomain(
          client,
          projectName,
          domainName
        );
        alreadyOnRequestedProject = !(existing instanceof Error);
      }

      if (alreadyOnRequestedProject) {
        if (redirect) {
          const applied = await applyRedirect(
            client,
            domainName,
            projectName,
            redirect,
            false
          );
          if (typeof applied === 'number') return applied;
          appliedRedirect = applied;
          redirectSummary = applied.summary;
        }
        if (json) {
          // Make no-ops explicit: the domain is already there, and only a
          // changed redirect makes this run an update.
          return writeJsonResult(client, {
            domain: {
              id: null,
              name: domainName,
              project: projectName,
              ...redirectJsonFields(appliedRedirect),
            },
            outcome: appliedRedirect?.changed ? 'updated' : 'unchanged',
            next: domainAddedNext(client, domainName),
          });
        }
        if (client.nonInteractive) {
          outputAgentSuccess(
            client,
            {
              status: 'success',
              reason: 'domain_already_assigned',
              message: `Domain ${domainName} is already assigned to project ${projectName}.${redirectSummary}`,
              next: nextCommandsForDomainsAddSuccess(
                client,
                domainName,
                projectName
              ),
            },
            0
          );
        }
        output.log(
          `Domain ${chalk.bold(domainName)} is already assigned to project ${chalk.bold(
            projectName
          )}.${redirectSummary} ${addStamp()}`
        );
        await printDomainConfiguration(client, domainName);
        return 0;
      }

      if (force) {
        const result = await moveFromOtherProject(
          client,
          domainName,
          projectName,
          contextName,
          conflictProject,
          opts,
          json
        );
        if (typeof result === 'number') return result;
        moved = result;
      }
    }

    if (aliasTarget instanceof Error && !moved) {
      if (client.nonInteractive) {
        const status = isAPIError(aliasTarget) ? aliasTarget.status : undefined;
        const apiErr = aliasTarget as Error & { code?: string };
        const code = typeof apiErr.code === 'string' ? apiErr.code : '';
        const msg = aliasTarget.message.toLowerCase();
        let reason =
          status === 403
            ? 'forbidden'
            : status === 404
              ? 'not_found'
              : status === 409 || msg.includes('already')
                ? 'alias_conflict'
                : 'domain_add_failed';
        if (
          code === 'not_domain_owner' ||
          (status === 403 && msg.includes('not authorized'))
        ) {
          reason = 'domain_not_owned';
        }
        let message = errorToString(aliasTarget);
        if (
          reason === 'domain_not_owned' ||
          code === 'invalid_domain' ||
          msg.includes('not authorized to use')
        ) {
          message +=
            " domains add is for domains you already own or control via DNS. If you have not purchased the domain yet, run 'domains buy' to get its price, and buy it only after the user approves that price; use 'domains transfer-in' to move an existing registration to Vercel.";
        }
        outputAgentError(
          client,
          {
            status: 'error',
            reason,
            message,
            next: nextCommandsForDomainsAddFailure(
              client,
              domainName,
              projectName,
              aliasTarget
            ),
          },
          1
        );
      }
      output.prettyError(aliasTarget);
      return 1;
    }
  }

  if (redirect) {
    const applied = await applyRedirect(
      client,
      domainName,
      projectName,
      redirect,
      true
    );
    if (typeof applied === 'number') return applied;
    appliedRedirect = applied;
    redirectSummary = applied.summary;
  }

  if (json) {
    const warnings = await printDomainConfiguration(client, domainName);
    return writeJsonResult(client, {
      domain: {
        id: null,
        name: domainName,
        project: projectName,
        ...redirectJsonFields(appliedRedirect),
      },
      outcome: 'added',
      // Set when --force took the domain from another project.
      previousProjectId: moved?.previousProjectId ?? null,
      ...(warnings.length > 0 || moved?.warnings.length
        ? { warnings: [...(moved?.warnings ?? []), ...warnings] }
        : {}),
      next: domainAddedNext(client, domainName),
    });
  }

  if (client.nonInteractive) {
    outputAgentSuccess(
      client,
      {
        status: 'success',
        reason: 'domain_added',
        message: `Domain ${domainName} added to project ${projectName}.${redirectSummary}`,
        next: nextCommandsForDomainsAddSuccess(client, domainName, projectName),
      },
      0
    );
  }

  // We can cast the information because we've just added the domain and it should be there
  output.success(
    `Domain ${chalk.bold(domainName)} added to project ${chalk.bold(
      projectName
    )}.${redirectSummary} ${addStamp()}`
  );
  if (moved) printAlignedLabel('Previous', moved.previous);

  await printDomainConfiguration(client, domainName);
  return 0;
}
