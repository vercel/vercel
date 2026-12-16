import type arg from 'arg';
import chalk from 'chalk';
import stringWidth from 'string-width';
import type Client from '../client';
import output from '../../output-manager';
import type { CommandOption } from '../../commands/help';
import { printUnknownCommand } from '../../commands/print-command-help';
import {
  AGENT_REASON,
  AGENT_STATUS,
  getExitCodeForReason,
} from '../agent-output-constants';
import { getGlobalFlagsFromArgs } from '../arg-common';
import { printError } from '../error';
import { isInvalidTokenApiError } from '../error-recovery';
import { isAPIError } from '../errors-ts';
import { quoteArg } from '../flags/quote-arg';
import { parseArguments } from '../get-args';
import { getFlagsSpecification } from '../get-flags-specification';
import { getContextName } from '../get-scope';
import {
  startJsonOutput,
  writeJsonFailure,
  writeJsonUsageError,
} from '../json-output';
import { createHelpTheme } from '../output/help-theme';
import { helpCommand } from '../output/help-format';
import { ALIGNED_LABEL_WIDTH } from '../output/print-aligned-label';
import { remoteText } from '../output/remote-text';
import table from '../output/table';
import { packageName } from '../pkg-name';
import { getPrivateProvider } from './private-inference';

const PLACEHOLDER = /^<[A-Z_]+>$/;

export interface NextStep {
  command: string;
  argv: string[];
  when: string;
}

export interface Failure {
  reason: string;
  message: string;
  status?: typeof AGENT_STATUS.ERROR | typeof AGENT_STATUS.ACTION_REQUIRED;
  issues?: Array<{ field: string; message: string }>;
  detail?: Array<[label: string, value: string]>;
  recovery?: string;
  next?: NextStep[];
  data?: Record<string, unknown>;
  retryable?: boolean;
  retryAfter?: number;
  userActionRequired?: boolean;
}

export function parseLeafArguments<T extends ReadonlyArray<CommandOption>>(
  client: Client,
  json: boolean,
  argv: string[],
  options: T
) {
  const spec = getFlagsSpecification(options);
  try {
    return parseArguments(argv, spec as typeof spec & arg.Spec);
  } catch (err) {
    if (json) {
      return writeJsonUsageError(client, err);
    }
    printError(err, client);
    return 2;
  }
}

export function aiGatewayStep(
  client: Client,
  args: string[],
  when: string
): NextStep {
  const argv = [
    packageName,
    'ai-gateway',
    ...args,
    ...getGlobalFlagsFromArgs(client.argv.slice(2)),
  ];
  const quote = (arg: string) => (PLACEHOLDER.test(arg) ? arg : quoteArg(arg));
  return { command: argv.map(quote).join(' '), argv, when };
}

export function privateInferenceStep(
  client: Client,
  args: string[],
  when: string
): NextStep {
  return aiGatewayStep(client, ['private-inference', ...args], when);
}

export function printSteps(client: Client, steps: NextStep[]): void {
  const theme = createHelpTheme(client.stderr);
  for (const { command, argv, when } of steps) {
    const placeholders = argv.filter(arg => PLACEHOLDER.test(arg));
    output.print(
      `\n  ${when}:\n${helpCommand(command, placeholders, theme)}\n`
    );
  }
}

// Labels align at the standard value column, or two spaces past the widest.
function printRows(rows: Array<[label: string, value: string]>): void {
  const width = Math.max(
    ALIGNED_LABEL_WIDTH,
    ...rows.map(([label]) => stringWidth(label) + 2)
  );
  for (const [label, value] of rows) {
    const gap = ' '.repeat(width - stringWidth(label));
    output.print(`  ${label}${gap}${value}\n`);
  }
}

export function reportFailure(
  client: Client,
  json: boolean,
  failure: Failure
): number {
  output.stopSpinner();
  const { reason, message, issues = [], detail = [], next = [] } = failure;
  const { recovery, retryable, retryAfter, userActionRequired } = failure;
  if (json) {
    const data = {
      ...failure.data,
      ...(issues.length
        ? {
            issues: issues.map(issue => ({
              ...issue,
              reason: AGENT_REASON.INVALID_ARGUMENTS,
            })),
          }
        : {}),
      ...(recovery ? { recovery } : {}),
      ...(detail.length
        ? { detail: detail.map(([label, value]) => ({ label, value })) }
        : {}),
    };
    return writeJsonFailure(client, {
      status: failure.status ?? AGENT_STATUS.ERROR,
      reason,
      message,
      ...(next.length ? { next } : {}),
      ...(userActionRequired !== undefined ? { userActionRequired } : {}),
      ...(Object.keys(data).length ? { data } : {}),
      ...(retryable !== undefined ? { retryable } : {}),
      ...(retryAfter !== undefined ? { retryAfter } : {}),
    });
  }
  output.fatal(message);
  printRows([
    ...issues.map(({ field, message }): [string, string] => [
      `--${field}`,
      message,
    ]),
    ...detail,
  ]);
  if (recovery) {
    output.print(`\n  ${recovery}\n`);
  }
  printSteps(client, next);
  return getExitCodeForReason(reason);
}

export function reportUsageError(
  client: Client,
  json: boolean,
  path: string[],
  failure: Omit<Failure, 'reason'>
): number {
  return reportFailure(client, json, {
    reason: AGENT_REASON.INVALID_ARGUMENTS,
    next: [
      privateInferenceStep(client, [...path, '--help'], 'See all options'),
    ],
    ...failure,
  });
}

export function readForbidden(team: string) {
  return {
    message: `Your role on ${team} can't read private inference resources.`,
    recovery: 'Ask a team owner for a role that can, such as Developer.',
  };
}

// API messages are remote text: never a headline, only an attributed row.
export function reportApiError(
  client: Client,
  json: boolean,
  err: unknown,
  failed: {
    action: string;
    forbidden: { message: string; recovery: string };
    data?: Record<string, unknown>;
    detail?: Failure['detail'];
  }
): number {
  if (!isAPIError(err)) {
    throw err;
  }
  output.stopSpinner();
  if (isInvalidTokenApiError(err)) {
    printError(err, client);
    return 1;
  }
  const { data, detail = [] } = failed;
  if (err.status === 403) {
    const reason = AGENT_REASON.PERMISSION_DENIED;
    const forbidden = { reason, ...failed.forbidden, data, detail };
    return reportFailure(client, json, forbidden);
  }
  if (err.status === 429) {
    return reportFailure(client, json, {
      reason: AGENT_REASON.RATE_LIMITED,
      message: 'Too many requests to the Vercel API. Try again later.',
      data,
      detail,
    });
  }
  const remote = err.serverMessage ? remoteText(err.serverMessage) : '';
  return reportFailure(client, json, {
    reason: AGENT_REASON.API_ERROR,
    message: `Failed to ${failed.action}.`,
    detail: [
      ['Vercel API', remote ? `${remote} (${err.status})` : `${err.status}`],
      ...detail,
    ],
    data: {
      ...data,
      httpStatus: err.status,
      ...(remote && { remoteMessage: remote }),
    },
  });
}

/** Fails a write before it starts when provider `slug` is missing or off. */
export async function checkProvider(
  client: Client,
  json: boolean,
  slug: string,
  headline: string
): Promise<number | undefined> {
  const step = (when: string, ...args: string[]) =>
    privateInferenceStep(client, ['providers', ...args], when);
  if (!client.nonInteractive) {
    output.spinner(`Fetching private provider ${slug}…`);
  }
  let provider;
  try {
    provider = await getPrivateProvider(client, slug);
  } catch (err) {
    const team = await teamName(client);
    if (!isAPIError(err) || err.status !== 404) {
      return reportApiError(client, json, err, {
        action: `read private provider ${slug}`,
        forbidden: readForbidden(team),
      });
    }
    return reportFailure(client, json, {
      reason: AGENT_REASON.NOT_FOUND,
      message: `Couldn't find private provider ${slug} in ${team}.`,
      next: [
        step('List private providers', 'list'),
        step('Or create it', 'create', slug, '--base-url', '<URL>'),
      ],
    });
  }
  output.stopSpinner();
  if (provider.status === 'active') return undefined;
  return reportFailure(client, json, {
    reason: AGENT_REASON.CONFLICT,
    message: `${headline}. Private provider ${slug} is turned off.`,
    next: [step('Turn it on', 'update', slug, '--enable')],
  });
}

export async function teamName(client: Client): Promise<string> {
  try {
    return await getContextName(client, { allowOwnerLookupFallback: true });
  } catch {
    return client.config.currentTeam ?? 'the current team';
  }
}

export function formatTable(
  client: Client,
  headers: string[],
  rows: string[][]
): string {
  const tty = client.stdout.isTTY;
  const cells = rows.map(row =>
    row.map(cell => remoteText(tty ? cell : cell.replace(/\t/g, '\\t')) || '-')
  );
  if (!tty) {
    const tsv = [headers, ...cells].map(row => row.join('\t'));
    return `${tsv.join('\n')}\n`;
  }
  const bold = headers.map(header => chalk.bold(header));
  return `${table([bold, ...cells], { hsep: 4 })
    .replace(/^/gm, '  ')
    .replace(/ +$/gm, '')}\n`;
}

export function formatStatus(status: string): string {
  return remoteText(status).replace(/^./, char => char.toUpperCase());
}

export function bySlug(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function routedArgs(client: Client, depth: number): string[] | number {
  try {
    const parsed = parseArguments(
      client.argv.slice(2),
      {},
      { permissive: true }
    );
    return parsed.args.slice(depth);
  } catch (err) {
    printError(err, client);
    return 2;
  }
}

export function isDefaultRead(subArgs: string[]): boolean {
  return subArgs.length === 0 || subArgs[0].startsWith('-');
}

export function routeUnknownSubcommand(
  client: Client,
  path: string[],
  segment: string
): number {
  if (!client.jsonMode && client.argv.slice(2).includes('--json')) {
    startJsonOutput(client);
  }
  printUnknownCommand(client, segment, ['ai-gateway', ...path]);
  return 2;
}
