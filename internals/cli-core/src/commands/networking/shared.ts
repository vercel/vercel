import ms from 'ms';
import type Client from '../../util/client';
import output from '../../output-manager';
import {
  AGENT_REASON,
  getExitCodeForReason,
} from '../../util/agent-output-constants';
import type { JsonNextStep } from '../../util/json-output';
import {
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  printNextPageCommand,
} from '../../util/pagination';
import { decodeCursor, type ListCursor } from './cursor';
import type { Target } from './target';
import type { CommandMode } from './mode';

export type Operation =
  | 'context'
  | 'list'
  | 'inspect'
  | 'create'
  | 'update'
  | 'delete';

export const ENDPOINT_OPERATIONS: ReadonlySet<Operation> = new Set([
  'inspect',
  'update',
  'delete',
]);

export interface Flags {
  '--project'?: string;
  '--network'?: string;
  '--json'?: boolean;
  '--name'?: string;
  '--region'?: string;
  '--aws-service-name'?: string;
  '--private-dns'?: boolean;
  '--no-private-dns'?: boolean;
  '--wait'?: boolean;
  '--no-wait'?: boolean;
  '--timeout'?: string;
  '--yes'?: boolean;
  '--confirm-name'?: string;
  '--limit'?: number;
  '--next'?: string;
  '--scope'?: string;
  '--team'?: string;
  '--non-interactive'?: boolean;
}

export interface ValidatedOptions {
  timeout: number;
  limit: number;
  cursor: ListCursor | undefined;
}

export interface Action {
  client: Client;
  target: Target;
  flags: Flags;
  mode: CommandMode;
  settings: ValidatedOptions;
}

export function reasonForHttpStatus(status: number): string {
  switch (status) {
    case 401:
      return AGENT_REASON.NOT_AUTHORIZED;
    case 403:
      return AGENT_REASON.PERMISSION_DENIED;
    case 404:
      return AGENT_REASON.NOT_FOUND;
    case 429:
      return AGENT_REASON.RATE_LIMITED;
    default:
      return AGENT_REASON.API_ERROR;
  }
}

export function printNextSteps(steps: JsonNextStep[], label: string): void {
  for (const step of steps) {
    output.print('\n');
    printNextPageCommand(step.command, step.when ?? label);
  }
}

export interface PrivateLinkErrorOptions {
  /** Defaults to `invalid_arguments`. */
  reason?: string;
  /** Defaults to the exit code the reason implies (`getExitCodeForReason`). */
  exitCode?: number;
  data?: Record<string, unknown>;
  next?: JsonNextStep[];
  /** The error this one wraps, such as the API error of a rejected mutation. */
  origin?: unknown;
}

export class PrivateLinkError extends Error {
  readonly reason: string;
  readonly exitCode: number;
  readonly data: Record<string, unknown>;
  readonly next: JsonNextStep[];
  readonly origin: unknown;

  constructor(
    message: string,
    {
      reason = AGENT_REASON.INVALID_ARGUMENTS,
      exitCode = getExitCodeForReason(reason),
      data = {},
      next = [],
      origin,
    }: PrivateLinkErrorOptions = {}
  ) {
    super(message);
    this.reason = reason;
    this.exitCode = exitCode;
    this.data = data;
    this.next = next;
    this.origin = origin;
  }
}

export function validate(
  operation: Operation,
  args: string[],
  flags: Flags
): ValidatedOptions {
  const issues: string[] = [];
  const addIssue = (condition: boolean, issue: string) => {
    if (condition) {
      issues.push(issue);
    }
  };

  addIssue(
    flags['--project'] !== undefined && flags['--network'] !== undefined,
    'Use either --project or --network.'
  );

  for (const name of [
    '--scope',
    '--team',
    '--project',
    '--network',
    '--name',
    '--region',
    '--aws-service-name',
    '--next',
  ] as const) {
    const value = flags[name];

    addIssue(
      value !== undefined && !value.trim(),
      `${name} must not be empty.`
    );
  }

  addIssue(
    args.some(value => !value.trim()),
    'Supplied positional arguments must not be empty.'
  );
  addIssue(
    args.length > (operation === 'context' || operation === 'list' ? 0 : 1),
    'Too many positional arguments.'
  );
  addIssue(
    ENDPOINT_OPERATIONS.has(operation) && args.length === 0,
    'A full endpoint ID is required.'
  );
  addIssue(
    operation === 'create' &&
      flags['--network'] !== undefined &&
      flags['--region'] !== undefined,
    '--region cannot be used with --network.'
  );
  addIssue(
    operation === 'inspect' &&
      flags['--timeout'] !== undefined &&
      !flags['--wait'],
    '--timeout requires --wait.'
  );
  addIssue(
    flags['--timeout'] !== undefined && Boolean(flags['--no-wait']),
    "--timeout can't be used with --no-wait."
  );

  let timeout = 300_000;

  if (flags['--timeout'] !== undefined) {
    try {
      timeout = /[a-z]\s*$/i.test(flags['--timeout'])
        ? ms(flags['--timeout'])
        : Number.NaN;
    } catch {
      timeout = Number.NaN;
    }

    addIssue(
      !Number.isFinite(timeout) || timeout <= 0 || timeout > 2_147_483_647,
      '--timeout must be a positive duration with a unit, such as 30s or 5m, of at most 24 days.'
    );
  }

  addIssue(
    Boolean(flags['--private-dns']) && Boolean(flags['--no-private-dns']),
    'Use either --private-dns or --no-private-dns.'
  );
  addIssue(
    operation === 'update' &&
      flags['--name'] === undefined &&
      flags['--private-dns'] === undefined &&
      flags['--no-private-dns'] === undefined,
    'Supply --name, --private-dns, or --no-private-dns.'
  );

  const name = operation === 'create' ? args[0] : flags['--name'];

  if (name !== undefined) {
    const characterCount = [...name].length;

    addIssue(
      characterCount < 1 || characterCount > 255,
      'The endpoint name must contain 1–255 characters.'
    );
  }

  const limit = flags['--limit'] ?? DEFAULT_LIST_LIMIT;

  addIssue(
    !Number.isInteger(limit) || limit < 1,
    '--limit must be a positive integer.'
  );

  let cursor: ListCursor | undefined;

  if (flags['--next']) {
    cursor = decodeCursor(flags['--next']);
    addIssue(!cursor, '--next must be a cursor returned by this command.');
  }

  if (issues.length) {
    throw new PrivateLinkError(issues.join(' '), {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      data: { issues },
    });
  }

  return { timeout, limit: Math.min(limit, MAX_LIST_LIMIT), cursor };
}
