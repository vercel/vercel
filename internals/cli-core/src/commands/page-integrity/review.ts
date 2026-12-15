import chalk from 'chalk';
import type Client from '../../util/client';
import output from '../../output-manager';
import { buildCommandWithGlobalFlags } from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { canPrompt } from '../../util/can-prompt';
import { isPromptCanceledError } from '../../util/input/prompt-cancellation';
import { isAPIError } from '../../util/errors-ts';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { truncateEnd } from '../../util/output/truncate';
import {
  findPageIntegrityResource,
  reviewPageIntegrityResource,
} from '../../util/page-integrity/api';
import { row } from '../../util/page-integrity/detail';
import { getPageIntegrityEnabledState } from '../../util/page-integrity/format';
import type {
  PageIntegrityApprovalScope,
  PageIntegrityConfig,
  PageIntegrityHeaderResource,
  PageIntegrityResource,
  PageIntegrityReview,
  PageIntegrityReviewDecision,
  PageIntegrityReviewResult,
} from '../../util/page-integrity/types';
import type { PageIntegrityResource as Collection } from '../../util/telemetry/commands/page-integrity';
import { quoteShellArg } from '../../util/pagination';
import { collectionSubcommand, MAX_JUSTIFICATION_LENGTH } from './command';
import {
  isPriorityProjectRefusal,
  kinds,
  pageIntegrityActionRequired,
  pageIntegrityApiError,
  pageIntegrityError,
  pageIntegrityPriorityRequired,
  type PageIntegrityProject,
  pageIntegrityResourceNotFound,
  pageIntegrityUnknownOutcome,
  parseResourceArgument,
  pinnedProjectCommand,
  printStdoutIdentifier,
  resolvePageIntegrityContext,
  singular,
  telemetryFor,
  type TypedNames,
} from './shared';

interface ReviewFlags {
  '--message'?: string;
  '--hash'?: string;
  '--production'?: boolean;
  '--no-production'?: boolean;
  '--project'?: string;
  '--json'?: boolean;
}

/** The words for each decision, and the status it leaves a resource in. */
const decisions = {
  approve: {
    verb: 'approve',
    Verb: 'Approve',
    gerund: 'approving',
    Gerund: 'Approving',
    status: 'approved',
    receipt: 'Approved',
    // The status of a header value this decision would change with --hash.
    reverses: 'rejected',
  },
  reject: {
    verb: 'reject',
    Verb: 'Reject',
    gerund: 'rejecting',
    Gerund: 'Rejecting',
    status: 'rejected',
    receipt: 'Rejected',
    reverses: 'approved',
  },
} as const;

/** What one run acts on, for the messages and suggested commands. */
interface Invocation {
  client: Client;
  json: boolean;
  collection: Collection;
  decision: PageIntegrityReviewDecision;
  /** `script`, `header`, or `connection`. */
  noun: string;
  /** The resource as the user typed it, safe to print. */
  id: string;
  flags: ReviewFlags;
  /**
   * Whether the terminal asks for the justification. It shows a header's value
   * first, so only then can the command pick the one value that needs review.
   */
  asks: boolean;
  /**
   * The project, once it's resolved. From then on, suggested commands name it
   * and its team.
   */
  project?: PageIntegrityProject;
}

const MAX_LISTED_VALUES = 5;
const MAX_VALUE_WIDTH = 60;

const environments: Record<PageIntegrityApprovalScope, string> = {
  all: 'All',
  preview: 'Non-production only',
};

/** `vercel page-integrity <scripts|headers|connections> approve <resource>`. */
export function approve(
  client: Client,
  json: boolean,
  collection: Collection,
  typed: TypedNames
): Promise<number> {
  return review(client, json, collection, typed, 'approve');
}

/** `vercel page-integrity <scripts|headers|connections> reject <resource>`. */
export function reject(
  client: Client,
  json: boolean,
  collection: Collection,
  typed: TypedNames
): Promise<number> {
  return review(client, json, collection, typed, 'reject');
}

/**
 * Approves or rejects one resource. A script or a connection is reviewed as
 * a whole. A header is reviewed one value at a time.
 */
async function review(
  client: Client,
  json: boolean,
  collection: Collection,
  typed: TypedNames,
  decision: PageIntegrityReviewDecision
): Promise<number> {
  const noun = singular[collection];
  const words = decisions[decision];
  const help = `vercel page-integrity ${collection} ${decision} --help`;
  const usageError = (message: string) =>
    pageIntegrityError(
      client,
      json,
      {
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message,
        next: [{ command: help }],
      },
      2
    );

  const parsed = parseResourceArgument(client, json, collection, {
    spec: getFlagsSpecification(
      collectionSubcommand(collection, decision).options
    ),
    help,
  });
  if (typeof parsed === 'number') return parsed;
  const flags = parsed.flags as ReviewFlags;
  if (flags['--production'] && flags['--no-production']) {
    return usageError("Can't use --production with --no-production.");
  }
  const hash = flags['--hash']?.trim();
  if (hash === '') return usageError("--hash can't be empty.");
  const message = flags['--message']?.trim();
  if (message !== undefined) {
    const problem = justificationProblem(message);
    if (problem) return usageError(`--message ${problem}`);
  }

  const telemetry = telemetryFor(client, collection, typed);
  if (decision === 'approve') {
    telemetry.trackCliSubcommandApprove(typed.action);
  } else {
    telemetry.trackCliSubcommandReject(typed.action);
  }
  telemetry.trackCliOptionMessage(flags['--message']);
  telemetry.trackCliOptionHash(flags['--hash']);
  telemetry.trackCliFlagProduction(flags['--production']);
  telemetry.trackCliFlagNoProduction(flags['--no-production']);
  telemetry.trackCliFlagJson(flags['--json']);
  telemetry.trackCliOptionProject(flags['--project']);

  const run: Invocation = {
    client,
    json,
    collection,
    decision,
    noun,
    id: remoteText(parsed.id),
    flags,
    asks: message === undefined && canPrompt(client),
  };

  // The dashboard records a justification with every decision, and only a
  // terminal can ask for one. Without the prompt, a header value needs --hash
  // too, so name both before any request.
  if (message === undefined && !run.asks) {
    const needsHash = collection === 'headers' && hash === undefined;
    return pageIntegrityActionRequired(
      client,
      json,
      {
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        message: `Can't ${decision} ${noun} ${run.id} without a justification in non-interactive mode. Pass --message${needsHash ? ' and --hash' : ''}.`,
        next: [
          {
            command: reviewCommand(run, {
              hash: hash ?? (needsHash ? '<HASH>' : undefined),
            }),
            when: needsHash
              ? `${words.Verb} with a justification. Replace <HASH> with the hash that headers inspect prints for the value`
              : `${words.Verb} with a justification`,
          },
        ],
      },
      2
    );
  }

  const failureMessage = `Couldn't ${decision} ${noun} ${run.id}.`;
  const context = await resolvePageIntegrityContext(client, {
    json,
    project: flags['--project'],
    helpCommand: help,
    failureMessage,
    progress: `Finding ${noun} ${run.id}…`,
  });
  if (typeof context === 'number') return context;
  const { project, config } = context;
  run.project = project;

  let resource: PageIntegrityResource | null;
  try {
    resource = await findPageIntegrityResource(client, {
      ...project.target,
      kind: kinds[collection],
      id: parsed.id,
    });
  } catch (error) {
    // The inventory is the first request the API holds to a Priority project.
    if (isPriorityProjectRefusal(error)) {
      return pageIntegrityPriorityRequired(client, json, project);
    }
    return pageIntegrityApiError(client, json, failureMessage, error);
  } finally {
    output.stopSpinner();
  }
  if (!resource) {
    return pageIntegrityResourceNotFound(client, json, {
      collection,
      id: run.id,
      displayName: project.displayName,
      command: template => suggestedCommand(run, template),
    });
  }

  const plan =
    resource.kind === 'header'
      ? planHeaderReview(run, project, resource, hash)
      : planUrlReview(run, project, resource);
  if (typeof plan === 'number') return plan;

  // The team and project the decision goes to, shown before it's sent. They
  // can come from the directory's link or the selected team, not the command.
  if (!json) output.print(`${row('Project', project.displayName)}\n`);
  let justification = message;
  if (justification === undefined) {
    // What the answer applies to. A header's value wasn't in the command.
    if (plan.value !== undefined) {
      output.print(`${row('Value', formatValue(plan.value))}\n`);
    }
    let answer: string;
    try {
      answer = await client.input.text({
        message: 'Justification?',
        validate: (value: string) => {
          const problem = justificationProblem(value.trim());
          return problem ? `The justification ${problem}` : true;
        },
      });
    } catch (error) {
      if (!isPromptCanceledError(error)) throw error;
      // Nothing was sent. cli-ux: a canceled prompt exits 130.
      output.log('Canceled');
      return 130;
    }
    justification = answer.trim();
  }

  if (!json) {
    output.print('\n');
    output.spinner(`${words.Gerund} ${noun}…`);
  }
  let result: PageIntegrityReviewResult;
  try {
    result = await reviewPageIntegrityResource(
      client,
      project.target,
      decision,
      { ...plan.request, justification }
    );
  } catch (error) {
    output.stopSpinner();
    return reviewError(run, project, failureMessage, error);
  }
  output.stopSpinner();

  const scope =
    decision === 'reject' || plan.request.kind === 'header'
      ? undefined
      : (result.approvalScope ?? plan.request.scope ?? 'all');
  const warning = reviewWarning(run, resource, config, {
    narrowedToNonProduction:
      plan.previousScope === 'all' && scope === 'preview',
  });

  if (json) {
    client.stdout.write(
      `${JSON.stringify({
        [noun]:
          plan.request.kind === 'header'
            ? headerJson({
                id: result.id,
                status: result.status,
                hash: result.hash ?? plan.request.hash,
                value: plan.value ?? null,
                justification: result.justification ?? justification,
                modifiedBy: result.modifiedBy,
              })
            : urlJson({ ...result, kind: plan.request.kind }),
        outcome: words.status,
        ...(warning && {
          warnings: [{ reason: warning.reason, message: warning.message }],
        }),
        next: [inspectNext(run), ...(warning?.next ? [warning.next] : [])],
      })}\n`
    );
    return 0;
  }
  printAlignedLabel(words.receipt, remoteText(resource.id), { gutter: '✓' });
  if (scope) output.print(`${row('Environments', environments[scope])}\n`);
  if (plan.request.kind === 'header') {
    output.print(`${row('Value', formatValue(plan.value ?? null))}\n`);
    output.print(`${row('Hash', remoteText(plan.request.hash))}\n`);
  }
  output.print(
    `${row('Justification', `"${remoteText(result.justification ?? justification)}"`)}\n`
  );
  if (warning) {
    output.warning(warning.message);
    if (warning.next) {
      output.print(`\n  ${warning.next.when}:\n    ${warning.next.command}\n`);
    }
  }
  printStdoutIdentifier(client, remoteText(resource.id));
  return 0;
}

/** What to send, minus the justification, and what it replaces. */
interface Plan {
  request:
    | Omit<Extract<PageIntegrityReview, { kind: 'header' }>, 'justification'>
    | Omit<Exclude<PageIntegrityReview, { kind: 'header' }>, 'justification'>;
  /** The header value being reviewed. `null` is an absent header. */
  value?: string | null;
  /** The environments a script or connection is approved for now. */
  previousScope?: PageIntegrityApprovalScope;
}

/**
 * Plans the review of a script or connection. One that already has the
 * decision is left alone, so running the command again doesn't add a second
 * entry to its review history. An approval also compares the environments.
 */
function planUrlReview(
  run: Invocation,
  project: PageIntegrityProject,
  resource: Exclude<PageIntegrityResource, { kind: 'header' }>
): Plan | number {
  const { client, json, noun, flags, decision } = run;
  const id = remoteText(resource.id);
  const current =
    resource.status === 'approved'
      ? (resource.approvalScope ?? 'all')
      : undefined;

  if (decision === 'reject') {
    if (resource.status !== 'rejected') {
      return { request: { kind: resource.kind, id: resource.id } };
    }
    if (json) return unchanged(run, urlJson(resource));
    output.print(`${row('Project', project.displayName)}\n\n`);
    output.print(`  ${id} is already rejected.\n`);
    printStdoutIdentifier(client, id);
    return 0;
  }

  const requested: PageIntegrityApprovalScope | undefined = flags[
    '--production'
  ]
    ? 'all'
    : flags['--no-production']
      ? 'preview'
      : undefined;
  if (!current || (requested && requested !== current)) {
    return {
      request: { kind: resource.kind, id: resource.id, scope: requested },
      previousScope: current,
    };
  }

  if (json) {
    return unchanged(run, urlJson({ ...resource, approvalScope: current }));
  }
  output.print(`${row('Project', project.displayName)}\n\n`);
  output.print(
    current === 'all'
      ? `  ${id} is already approved for all environments.\n`
      : `  ${id} is already approved for non-production environments only.${requested ? '' : ` Pass --production to approve this ${noun} for all environments.`}\n`
  );
  printStdoutIdentifier(client, id);
  return 0;
}

/**
 * Picks the value of a header to review: the one `--hash` names or, when the
 * terminal shows it and asks for the justification, the only one that needs
 * review. Otherwise a value that appeared after anyone last looked would be
 * decided unseen, so the command stops and gives the hash to pass.
 */
function planHeaderReview(
  run: Invocation,
  project: PageIntegrityProject,
  header: PageIntegrityHeaderResource,
  hash: string | undefined
): Plan | number {
  const { client, json, decision } = run;
  const words = decisions[decision];
  const name = remoteText(header.headerName);
  const requestFor = (value: { hash: string; value: string | null }): Plan => ({
    request: { kind: 'header', id: header.id, hash: value.hash },
    value: value.value,
  });

  if (hash !== undefined) {
    const decided = header[words.status].find(value => value.hash === hash);
    if (decided) {
      if (json) {
        return unchanged(
          run,
          headerJson({
            id: header.id,
            status: words.status,
            hash,
            value: decided.value,
            justification: latestJustification(decided),
            modifiedBy: decided.modifiedBy,
          })
        );
      }
      output.print(`${row('Project', project.displayName)}\n\n`);
      output.print(`  This value of ${name} is already ${words.status}.\n`);
      printStdoutIdentifier(client, remoteText(header.id));
      return 0;
    }
    const value = [...header.pending, ...header[words.reverses]].find(
      value => value.hash === hash
    );
    if (value) return requestFor(value);
    return pageIntegrityError(
      client,
      json,
      {
        reason: AGENT_REASON.NOT_FOUND,
        message: `Couldn't find a value of header ${name} with hash ${remoteText(hash)} in ${project.displayName}.`,
        next: [inspectNext(run, "See the header's values")],
      },
      1
    );
  }

  if (header.pending.length === 1 && run.asks) {
    return requestFor(header.pending[0]);
  }

  if (header.pending.length === 0) {
    if (json) return unchanged(run, headerJson({ id: header.id }));
    output.print(`${row('Project', project.displayName)}\n\n`);
    output.print(
      `  ${name} has no values that need review.${header[words.reverses].length > 0 ? ` Pass --hash to ${decision} ${words.reverses === 'approved' ? 'an approved' : 'a rejected'} value.` : ''}\n`
    );
    printStdoutIdentifier(client, remoteText(header.id));
    return 0;
  }

  // Each value is its own decision, named by --hash. With one value the
  // command can give its hash, once it matches the hash grammar.
  const count = header.pending.length;
  const only =
    count === 1 && HASH.test(header.pending[0].hash)
      ? header.pending[0].hash
      : undefined;
  const error = {
    reason: AGENT_REASON.MISSING_ARGUMENTS,
    message: `Can't ${decision} header ${name} without --hash. ${count === 1 ? '1 value needs' : `${count} values need`} review.`,
    data: {
      values: header.pending.map(({ hash, value }) => ({ hash, value })),
    },
    next: [
      {
        command: reviewCommand(run, { hash: only ?? '<HASH>' }),
        when: only
          ? `${decisions[decision].Verb} this value, after checking it in data.values`
          : 'Choose a value with --hash',
      },
    ],
  };
  const values = header.pending
    .slice(0, MAX_LISTED_VALUES)
    .map(
      value =>
        `${remoteText(value.hash)}  ${formatValue(value.value, MAX_VALUE_WIDTH)}`
    );
  if (count > MAX_LISTED_VALUES) {
    // cli-ux: a list cut off at 5 ends with the command that shows all of it.
    values.push(
      `and ${count - MAX_LISTED_VALUES} more`,
      chalk.cyan(inspectNext(run).command)
    );
  }
  return pageIntegrityActionRequired(client, json, error, 2, values);
}

// A header value's hash, as the API writes it. Any other value stays out of a
// suggested command.
const HASH = /^sha256:[0-9a-f]+$/;

/**
 * A script or connection in a `--json` result. Every outcome has the same
 * fields, with `null` for the unknown ones.
 */
function urlJson(resource: {
  id: string;
  kind: string;
  status: string;
  approvalScope?: PageIntegrityApprovalScope | null;
  justification?: string | null;
  modifiedBy?: string | null;
}) {
  return {
    id: resource.id,
    kind: resource.kind,
    status: resource.status,
    approvalScope:
      resource.status === 'approved' ? (resource.approvalScope ?? 'all') : null,
    justification: resource.justification ?? null,
    modifiedBy: resource.modifiedBy ?? null,
  };
}

/**
 * A header value in a `--json` result. Every outcome has the same fields,
 * with `null` for the unknown ones, such as all of them when no value needs
 * review. `value` is `null` for an absent header too.
 */
function headerJson(header: {
  id: string;
  status?: 'approved' | 'rejected';
  hash?: string;
  value?: string | null;
  justification?: string | null;
  modifiedBy?: string | null;
}) {
  return {
    id: header.id,
    kind: 'header',
    status: header.status ?? null,
    hash: header.hash ?? null,
    value: header.value ?? null,
    justification: header.justification ?? null,
    modifiedBy: header.modifiedBy ?? null,
  };
}

/** The justification of a header value's latest decision. */
function latestJustification(value: {
  decisionHistory?: { justification: string; timestamp: number }[];
}): string | null {
  const latest = value.decisionHistory?.reduce<
    { justification: string; timestamp: number } | undefined
  >(
    (newest, entry) =>
      !newest || entry.timestamp > newest.timestamp ? entry : newest,
    undefined
  );
  return latest?.justification || null;
}

/** The `--json` result for a resource that already had the decision. */
function unchanged(run: Invocation, resource: Record<string, unknown>): number {
  run.client.stdout.write(
    `${JSON.stringify({
      [run.noun]: resource,
      outcome: 'unchanged',
      next: [inspectNext(run)],
    })}\n`
  );
  return 0;
}

/**
 * Maps a failed review request. A 404 means the resource, or the header
 * value, went away after it was found. A 409 is the API refusing: a
 * first-party resource it manages itself, a header with too many values in
 * that status, a connection that a pattern covers, or another connection
 * change in progress.
 */
function reviewError(
  run: Invocation,
  project: PageIntegrityProject,
  failureMessage: string,
  error: unknown
): number {
  const { client, json, collection, noun, id, decision } = run;
  const checkStatus = inspectNext(run, 'Check its status');
  // The decision may have been recorded.
  const unknown = pageIntegrityUnknownOutcome(client, json, {
    subject: `${decisions[decision].gerund} ${noun} ${id}`,
    next: checkStatus,
    error,
  });
  if (unknown !== undefined) return unknown;
  if (isPriorityProjectRefusal(error)) {
    return pageIntegrityPriorityRequired(client, json, project);
  }
  if (!isAPIError(error)) throw error;
  const apiMessage = error.serverMessage || error.message;
  const data = apiMessage ? { apiMessage: remoteText(apiMessage) } : undefined;
  if (error.status === 404) {
    return pageIntegrityResourceNotFound(client, json, {
      collection,
      id,
      displayName: project.displayName,
      data,
      next: checkStatus,
    });
  }
  if (error.status === 409) {
    return pageIntegrityError(
      client,
      json,
      {
        reason: AGENT_REASON.CONFLICT,
        message: `Can't ${decision} ${noun} ${id}.`,
        ...(data && { data }),
        next: [checkStatus],
      },
      1
    );
  }
  if (error.status === 400) {
    return pageIntegrityError(
      client,
      json,
      {
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: failureMessage,
        ...(data && { data }),
      },
      2
    );
  }
  return pageIntegrityApiError(client, json, failureMessage, error);
}

/**
 * The dashboard's two warnings for a decision that doesn't do what it looks
 * like: an approval taken out of the production policy while Production
 * blocks what isn't approved, and the rejection of a script from the site's
 * own domain, which the policy allows whatever its status.
 */
function reviewWarning(
  run: Invocation,
  resource: PageIntegrityResource,
  config: PageIntegrityConfig,
  { narrowedToNonProduction }: { narrowedToNonProduction: boolean }
):
  | {
      reason: string;
      message: string;
      /** The command that does what the decision didn't. */
      next?: { command: string; when: string };
    }
  | undefined {
  const { decision, noun } = run;
  // The inventory lists a same-origin script by its path.
  if (
    decision === 'reject' &&
    resource.kind === 'script' &&
    resource.id.startsWith('/')
  ) {
    const condition = JSON.stringify({
      type: 'path',
      op: 'eq',
      value: resource.id,
    });
    return {
      reason: AGENT_REASON.PAGE_INTEGRITY_REJECTION_NOT_ENFORCED,
      message:
        "Rejecting doesn't block this script. Content Security Policy allows every script from your own domain.",
      // The firewall command resolves its own project, so name this one.
      next: {
        command: suggestedCommand(
          run,
          `firewall rules add <NAME> --condition ${quoteShellArg(condition)} --action deny`
        ),
        when: 'Stage a rule named <NAME> that denies its path. It blocks nothing until the firewall draft is published with vercel firewall publish',
      },
    };
  }
  if (!narrowedToNonProduction) return undefined;
  const { blocking } = getPageIntegrityEnabledState(config);
  if (!blocking.enabled || blocking.scope !== 'all') return undefined;
  return {
    reason: AGENT_REASON.PAGE_INTEGRITY_PRODUCTION_BLOCKED,
    message: `Blocking is on in Production, so this ${noun} is now blocked there. Approve it with --production to allow it again.`,
  };
}

/** Returns what's wrong with a justification, to follow the name of its source. */
function justificationProblem(text: string): string | undefined {
  if (!text) return "can't be empty.";
  // The API counts code points.
  if (Array.from(text).length > MAX_JUSTIFICATION_LENGTH) {
    return `can be at most ${MAX_JUSTIFICATION_LENGTH} characters.`;
  }
  return undefined;
}

function formatValue(value: string | null, width?: number): string {
  if (value === null) return '(absent)';
  const text = remoteText(value);
  return width ? truncateEnd(text, width, { omission: '…' }) : text;
}

/**
 * This review with `<TEXT>` for the justification, and `hash` when given.
 * A justification from the command line isn't repeated, since `next` is often
 * logged.
 */
function reviewCommand(
  run: Invocation,
  { hash }: { hash: string | undefined }
): string {
  const { collection, decision, id, flags } = run;
  const parts = [
    `page-integrity ${collection} ${decision} ${quoteShellArg(id)}`,
    ...(hash
      ? [`--hash ${hash === '<HASH>' ? hash : quoteShellArg(hash)}`]
      : []),
    '--message <TEXT>',
    ...(flags['--production'] ? ['--production'] : []),
    ...(flags['--no-production'] ? ['--no-production'] : []),
  ];
  return suggestedCommand(run, parts.join(' '));
}

function inspectNext(
  run: Invocation,
  when = `Inspect the ${run.noun}`
): { command: string; when: string } {
  return {
    command: suggestedCommand(
      run,
      `page-integrity ${run.collection} inspect ${quoteShellArg(run.id)}`
    ),
    when,
  };
}

/**
 * A command to suggest, from its template without `vercel`. Once the project
 * is resolved, the command names it and its team, so it reaches the same
 * project from any directory and whichever team is selected. Before that,
 * which is before any request, it repeats the selectors that were typed.
 */
function suggestedCommand(
  { client, project }: Invocation,
  template: string
): string {
  return project
    ? pinnedProjectCommand(client, project, template)
    : buildCommandWithGlobalFlags(client.argv, template, undefined, {
        preserveProject: true,
      });
}
