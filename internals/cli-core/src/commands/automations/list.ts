import type Client from '../../util/client';
import output from '../../output-manager';
import { remoteText } from '../../util/output/remote-text';
import { listSubcommand } from './command';
import { handleAutomationsApiError, listAutomationsFiltered } from './api';
import { printAutomationsTable } from './format';
import {
  emitWarnings,
  parseLimit,
  parseSubcommand,
  printHumanNextSteps,
  printJson,
  progress,
  resolveAutomationsTeam,
  step,
  usageError,
} from './shared';
import type { ApprovalStatus, AutomationStatus } from './types';

const VALID_STATUSES = new Set<AutomationStatus>(['enabled', 'disabled']);
const VALID_APPROVALS = new Set<ApprovalStatus>([
  'pending',
  'approved',
  'rejected',
  'revoked',
]);

export default async function listCommand(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(client, argv, listSubcommand.options, [
    'list',
  ]);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  if (args.length > 0) {
    return usageError(
      client,
      json,
      'vercel automations list takes no positional arguments.',
      ['list']
    );
  }

  const rawStatus = flags['--status'];
  if (
    rawStatus !== undefined &&
    !VALID_STATUSES.has(rawStatus as AutomationStatus)
  ) {
    return usageError(
      client,
      json,
      `Invalid --status "${rawStatus}". Use enabled or disabled.`,
      ['list']
    );
  }

  const rawApproval = flags['--approval'];
  if (
    rawApproval !== undefined &&
    !VALID_APPROVALS.has(rawApproval as ApprovalStatus)
  ) {
    return usageError(
      client,
      json,
      `Invalid --approval "${rawApproval}". Use pending, approved, rejected, or revoked.`,
      ['list']
    );
  }

  const parsedLimit = parseLimit(client, json, flags['--limit'], ['list']);
  if (typeof parsedLimit === 'number') return parsedLimit;
  const { limit, warnings } = parsedLimit;

  const team = await resolveAutomationsTeam(client, json, ['list']);
  if (typeof team === 'number') return team;

  progress(client, json, 'Fetching automations…');
  let page;
  try {
    page = await listAutomationsFiltered(client, team.teamId, {
      status: rawStatus as AutomationStatus | undefined,
      approval: rawApproval as ApprovalStatus | undefined,
      limit,
      cursor: flags['--next'],
    });
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: 'list automations',
    });
  }
  output.stopSpinner();
  emitWarnings(json, warnings);

  const nextArgs = ['list'];
  if (rawStatus) nextArgs.push('--status', rawStatus);
  if (rawApproval) nextArgs.push('--approval', rawApproval);
  if (flags['--limit'] !== undefined) nextArgs.push('--limit', String(limit));
  if (page.pagination.next) nextArgs.push(`--next=${page.pagination.next}`);

  const nextSteps = page.pagination.next
    ? [step(client, nextArgs, 'Show the next page of automations')]
    : undefined;

  if (json) {
    return printJson(client, {
      automations: page.items,
      teamId: team.teamId,
      pagination: { next: page.pagination.next },
      ...(warnings.length > 0 ? { warnings } : {}),
      ...(nextSteps ? { next: nextSteps } : {}),
    });
  }

  if (page.items.length === 0) {
    const filtered = Boolean(rawStatus || rawApproval);
    if (!client.stdout.isTTY) {
      printAutomationsTable(client, []);
    }
    const teamName = await team.getTeamName();
    output.print(
      filtered
        ? `  No automations match these filters in ${remoteText(teamName)}.\n`
        : `  No automations in ${remoteText(teamName)}.\n`
    );
    return 0;
  }

  printAutomationsTable(client, page.items);
  if (nextSteps && nextSteps.length > 0) {
    printHumanNextSteps(nextSteps);
  }
  return 0;
}
