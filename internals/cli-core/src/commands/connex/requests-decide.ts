import chalk from 'chalk';
import output from '../../output-manager';
import type Client from '../../util/client';
import { sanitizeForTerminal } from '../../util/connex/sanitize';
import { printError } from '../../util/error';
import getUser from '../../util/get-user';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { parseArguments } from '../../util/get-args';
import { validateJsonOutput } from '../../util/output-format';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { packageName } from '../../util/pkg-name';
import {
  RequestsApproveTelemetryClient,
  RequestsRejectTelemetryClient,
  RequestsWithdrawTelemetryClient,
} from '../../util/telemetry/commands/connex/requests';
import {
  requestsApproveSubcommand,
  requestsRejectSubcommand,
  requestsWithdrawSubcommand,
} from './command';
import {
  type ConnectorRequest,
  type ConnectorRequestDetailResponse,
  type ConnectorRequestMutationResponse,
  connectorRequestPath,
  formatStatus,
  inspectCommand,
  isConnectorRequestId,
  normalizeRequestId,
  MAX_REVIEW_REASON_LENGTH,
  printInvalidRequestId,
  printRequestError,
  resolveRevision,
  SELF_REVIEW_MESSAGE,
  writeJson,
  selectRequestTeam,
} from './requests-shared';

type Action = 'approve' | 'reject' | 'withdraw';

const ACTIONS = {
  approve: {
    command: requestsApproveSubcommand,
    Telemetry: RequestsApproveTelemetryClient,
    outcome: 'approved',
    spinner: 'Approving connector request…',
    done: 'Approved connector request',
  },
  reject: {
    command: requestsRejectSubcommand,
    Telemetry: RequestsRejectTelemetryClient,
    outcome: 'rejected',
    spinner: 'Rejecting connector request…',
    done: 'Rejected connector request',
  },
  withdraw: {
    command: requestsWithdrawSubcommand,
    Telemetry: RequestsWithdrawTelemetryClient,
    outcome: 'withdrawn',
    spinner: 'Withdrawing connector request…',
    done: 'Withdrew connector request',
  },
} as const;

/** The statuses each action accepts, as the API enforces them. */
const ALLOWED: Record<Action, readonly string[]> = {
  approve: ['pending'],
  reject: ['pending', 'approved'],
  withdraw: ['pending'],
};

const NOT_ALLOWED: Record<Action, string> = {
  approve: 'Only pending requests can be approved',
  reject: 'Only pending or approved requests can be rejected',
  withdraw: 'Only pending requests can be withdrawn',
};

/** Statuses an action leaves a request in; acting again is a no-op. */
const ALREADY: Record<Action, string> = {
  approve: 'approved',
  reject: 'rejected',
  withdraw: 'withdrawn',
};

export function requestsApprove(client: Client, argv: string[]) {
  return decide(client, argv, 'approve');
}

export function requestsReject(client: Client, argv: string[]) {
  return decide(client, argv, 'reject');
}

export function requestsWithdraw(client: Client, argv: string[]) {
  return decide(client, argv, 'withdraw');
}

async function decide(
  client: Client,
  argv: string[],
  action: Action
): Promise<number> {
  const config = ACTIONS[action];
  const telemetry = new config.Telemetry({
    opts: { store: client.telemetryEventStore },
  });

  let args: string[];
  let flags: {
    '--reason'?: string;
    '--revision'?: string;
    '--json'?: boolean;
  };
  try {
    // Withdraw takes no reason, so it parses strictly with its own options.
    ({ args, flags } =
      action === 'withdraw'
        ? parseArguments(
            argv,
            getFlagsSpecification(requestsWithdrawSubcommand.options)
          )
        : parseArguments(argv, getFlagsSpecification(config.command.options)));
  } catch (err) {
    printError(err);
    return 2;
  }
  telemetry.trackCliArgumentRequest(args[0]);
  telemetry.trackCliOptionReason(flags['--reason']);
  telemetry.trackCliOptionRevision(flags['--revision']);
  telemetry.trackCliFlagJson(flags['--json']);

  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }

  const id = args[0];
  if (!id || args.length > 1) {
    output.error(
      `${id ? 'Too many arguments' : 'Missing request ID'}. Usage: ${packageName} connect requests ${action} <request>`
    );
    return 2;
  }
  if (!isConnectorRequestId(id)) {
    printInvalidRequestId(id);
    return 2;
  }
  const requestId = normalizeRequestId(id);

  const reason = flags['--reason']?.trim() || undefined;
  if (reason && reason.length > MAX_REVIEW_REASON_LENGTH) {
    output.error(
      `The reason is too long. Use at most ${MAX_REVIEW_REASON_LENGTH} characters.`
    );
    return 2;
  }

  try {
    await selectRequestTeam(client, 'Select the team that owns this request');
  } catch (err) {
    printError(err, client);
    return 1;
  }

  // Read the request first: it names the revision to act on, and shows what
  // is being acted on.
  output.spinner('Fetching connector request…');
  let detail: ConnectorRequestDetailResponse;
  try {
    detail = await client.fetch<ConnectorRequestDetailResponse>(
      connectorRequestPath(requestId)
    );
  } catch (err) {
    printRequestError(err, client);
    return 1;
  }
  output.stopSpinner();

  const current = detail.draft;
  const safeName = chalk.bold(sanitizeForTerminal(current.name));
  const resolved = resolveRevision(flags['--revision'], current.revision);
  if ('error' in resolved) {
    output.error(resolved.error);
    return resolved.exitCode;
  }
  const { revision } = resolved;

  if (current.status === ALREADY[action]) {
    if (formatResult.jsonOutput) {
      writeJson(client, {
        connectorRequest: { ...current, project: current.project ?? null },
        outcome: 'unchanged',
        next: [nextInspect(current.id)],
      });
    } else {
      output.log(`Connector request ${safeName} is already ${current.status}.`);
    }
    return 0;
  }

  // The API answers a wrong status with the same 409 as a stale revision, so
  // check it here, where the reason can be named.
  if (!ALLOWED[action].includes(current.status)) {
    output.error(
      `${NOT_ALLOWED[action]}; ${safeName} is ${sanitizeForTerminal(current.status)}.`
    );
    return 1;
  }

  const permitted =
    action === 'withdraw'
      ? detail.capabilities.withdraw
      : detail.capabilities.review;
  if (!permitted) {
    output.error(await describeMissingPermission(client, action, current));
    return 1;
  }

  output.spinner(config.spinner);
  let response: ConnectorRequestMutationResponse;
  try {
    response = await client.fetch<ConnectorRequestMutationResponse>(
      connectorRequestPath(
        requestId,
        action === 'withdraw' ? 'withdraw' : 'review'
      ),
      {
        method: 'POST',
        // A repeated decision after a lost response would fail on the
        // changed revision and hide the one that landed.
        retry: { retries: 0 },
        body:
          action === 'withdraw'
            ? { revision }
            : {
                revision,
                decision: action === 'approve' ? 'approved' : 'rejected',
                ...(reason && { reason }),
              },
      }
    );
  } catch (err) {
    printRequestError(err, client);
    return 1;
  }
  output.stopSpinner();

  const request = response.draft;
  if (formatResult.jsonOutput) {
    writeJson(client, {
      connectorRequest: { ...request, project: request.project ?? null },
      outcome: config.outcome,
      next: [nextInspect(request.id)],
    });
    return 0;
  }

  output.success(
    `${config.done} ${chalk.bold(sanitizeForTerminal(request.name))}`
  );
  printAlignedLabel('ID', request.id);
  printAlignedLabel('Status', formatStatus(request.status));
  if (action === 'approve') {
    output.print('\n');
    output.log(
      'Approval creates no connector. Create it from the request in the dashboard.'
    );
  }
  output.print(`  Next step:\n    ${chalk.cyan(inspectCommand(request.id))}\n`);
  return 0;
}

/**
 * Says why the caller can't act. `capabilities.review` is false for a
 * reviewer acting on a request they created or last edited, because every
 * CLI token is an App token, so name that case apart from missing access.
 */
async function describeMissingPermission(
  client: Client,
  action: Action,
  request: ConnectorRequest
): Promise<string> {
  let userId: string | undefined;
  try {
    userId = (await getUser(client)).id;
  } catch {
    // Fall back to the general message.
  }
  if (action === 'withdraw') {
    return userId !== undefined && request.createdBy !== userId
      ? 'Only the person who submitted a request can withdraw it.'
      : "You don't have permission to withdraw this request.";
  }
  if (
    userId !== undefined &&
    (request.createdBy === userId || request.updatedBy === userId)
  ) {
    return SELF_REVIEW_MESSAGE;
  }
  return `You don't have permission to review connector requests for this ${request.project ? 'project' : 'team'}.`;
}

function nextInspect(id: string) {
  return {
    command: inspectCommand(id),
    argv: [packageName, 'connect', 'requests', 'inspect', id],
  };
}
