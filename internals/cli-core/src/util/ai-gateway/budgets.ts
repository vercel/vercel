import type Client from '../client';
import { quoteShellArg, type Page } from '../pagination';
import output from '../../output-manager';
import { packageName } from '../pkg-name';
import { stripSensitiveAuthArgs } from '../redact-args';
import { isAPIError, type APIError } from '../errors-ts';

// `api-key` budgets are written through the api-keys quota endpoint instead.
export type BudgetScopeType = 'team' | 'project' | 'user';

export type BudgetSetScopeType = BudgetScopeType | 'api-key';

export const BUDGET_SCOPE_TYPES: BudgetSetScopeType[] = [
  'team',
  'project',
  'user',
  'api-key',
];

export type ParsedBudgetScope =
  | { scopeType: 'team'; isDefault?: false }
  | {
      scopeType: 'project' | 'user' | 'api-key';
      name: string;
      isDefault?: false;
    }
  | { scopeType: BudgetDefaultScopeType; isDefault: true };

/**
 * Parses the `budgets set|inspect|remove` positional; typos are rejected,
 * never coerced. With `isDefault`, the scope targets the scope's default
 * budget instead of one resource: no name is accepted or required, and team
 * (which has no default) is rejected.
 */
export function parseBudgetScope(
  args: string[],
  opts: { isDefault?: boolean } = {}
): { scope: ParsedBudgetScope } | { error: string } {
  const [scopeArg, ...rest] = args;

  if (!scopeArg) {
    return {
      error: `Expected a scope. Specify ${BUDGET_SCOPE_TYPES.join(' or ')}.`,
    };
  }

  if (!BUDGET_SCOPE_TYPES.includes(scopeArg as BudgetSetScopeType)) {
    return {
      error: `Unknown scope "${scopeArg}". Expected one of: ${BUDGET_SCOPE_TYPES.join(', ')}.`,
    };
  }

  if (scopeArg === 'team') {
    if (opts.isDefault) {
      return {
        error:
          'The team scope does not support --default. Set the team budget directly.',
      };
    }
    if (rest.length > 0) {
      return {
        error: `The team scope does not take a name (got "${rest[0]}").`,
      };
    }
    return { scope: { scopeType: 'team' } };
  }

  const [name, ...extra] = rest;
  if (opts.isDefault) {
    if (name) {
      return {
        error: `The ${scopeArg} scope takes either a name or --default, not both.`,
      };
    }
    return {
      scope: {
        scopeType: scopeArg as BudgetDefaultScopeType,
        isDefault: true,
      },
    };
  }
  if (!name) {
    const required = {
      project: 'a project name or id',
      user: 'a user email, username, or id',
      'api-key': 'an API key name or id',
    }[scopeArg as 'project' | 'user' | 'api-key'];
    return {
      error: `The ${scopeArg} scope requires ${required}. Pass --default for the per-${scopeArg} default budget.`,
    };
  }
  if (extra.length > 0) {
    return { error: `Unexpected argument "${extra[0]}".` };
  }
  return {
    scope: { scopeType: scopeArg as 'project' | 'user' | 'api-key', name },
  };
}

export type BudgetRefreshPeriod = 'daily' | 'weekly' | 'monthly' | 'none';

const PERIOD_PHRASE: Record<BudgetRefreshPeriod, string> = {
  daily: 'a day',
  weekly: 'a week',
  monthly: 'a month',
  none: 'total',
};

/** "$50 a month" for periodic budgets, "$50 total" for a cumulative one. */
export function formatBudgetCap(
  limitAmount: number,
  refreshPeriod: BudgetRefreshPeriod
): string {
  return `$${limitAmount} ${PERIOD_PHRASE[refreshPeriod]}`;
}

export type Budget = {
  quotaEntityId: string;
  scopeType: BudgetScopeType | 'api-key';
  scopeId: string;
  name?: string;
  limitAmount: number;
  currentSpend: number;
  currentByokSpend: number;
  includeByokInQuota: boolean;
  refreshPeriod: BudgetRefreshPeriod;
  active: boolean;
  archived: boolean;
  source?: 'default';
  createdAt: number;
  updatedAt: number;
};

export type SetBudgetInput = {
  scopeType: BudgetScopeType;
  projectId?: string;
  userId?: string;
  refreshPeriod?: BudgetRefreshPeriod;
  includeByokInQuota?: boolean;
  justification?: string;
} & ({ limitAmount: number } | { increaseBy: number });

const MAX_BUDGET_MESSAGE_LENGTH = 500;

// The API rejects control characters and the bidi embedding, override, and
// isolate controls, which can reorder the amounts in a log line.
const DISALLOWED_MESSAGE_CHARACTERS = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u;

/**
 * Validates `--message`, the reason recorded with a budget change. Normalized
 * the way the API stores it, so the length check matches what it accepts.
 */
export function parseBudgetMessage(
  value: string | undefined
): { message: string | undefined } | { error: string } {
  if (value === undefined) {
    return { message: undefined };
  }
  const message = value.replace(/\s+/g, ' ').trim();
  if (message.length === 0 || [...message].length > MAX_BUDGET_MESSAGE_LENGTH) {
    return {
      error: `--message must be 1 to ${MAX_BUDGET_MESSAGE_LENGTH} characters.`,
    };
  }
  if (DISALLOWED_MESSAGE_CHARACTERS.test(message)) {
    return {
      error:
        "--message can't contain control characters or bidirectional formatting characters.",
    };
  }
  return { message };
}

export async function listBudgets(
  client: Client,
  scopeType?: BudgetSetScopeType
): Promise<Budget[]> {
  const query = scopeType ? `?scopeType=${scopeType}` : '';
  const { budgets } = await client.fetch<{ budgets: Budget[] }>(
    `/ai-gateway/budgets/list${query}`,
    { method: 'GET' }
  );
  return budgets ?? [];
}

export type DefaultCoveredCounts = Partial<Record<BudgetSetScopeType, number>>;

export type BudgetsPage = Page<Budget> & {
  defaultCoveredCounts: DefaultCoveredCounts;
};

/** One page ordered by quotaEntityId, with counts across the full list. */
export async function listBudgetsPage(
  client: Client,
  opts: {
    scopeType?: BudgetSetScopeType;
    limit: number;
    next?: string;
    includeDefaultCovered?: boolean;
  }
): Promise<BudgetsPage> {
  const query = new URLSearchParams();
  if (opts.scopeType) {
    query.set('scopeType', opts.scopeType);
  }
  query.set('limit', String(opts.limit));
  if (opts.next) {
    query.set('cursor', opts.next);
  }
  if (opts.includeDefaultCovered !== undefined) {
    query.set('includeDefaultCovered', String(opts.includeDefaultCovered));
  }
  const { budgets, nextCursor, defaultCoveredCounts } = await client.fetch<{
    budgets: Budget[];
    nextCursor?: string | null;
    defaultCoveredCounts?: DefaultCoveredCounts;
  }>(`/ai-gateway/budgets/list?${query.toString()}`, { method: 'GET' });
  return {
    items: budgets ?? [],
    next: nextCursor ?? null,
    defaultCoveredCounts: defaultCoveredCounts ?? {},
  };
}

export async function setBudget(
  client: Client,
  input: SetBudgetInput
): Promise<Budget> {
  if (!('increaseBy' in input)) {
    return client.fetch<Budget>('/ai-gateway/budgets', {
      method: 'PUT',
      body: input,
    });
  }
  // An increase adds on every attempt, so a retry after a write that landed
  // would raise the budget twice.
  const put = () =>
    client.fetch<Budget>('/ai-gateway/budgets', {
      method: 'PUT',
      body: input,
      retry: { retries: 0 },
    });
  try {
    return await put();
  } catch (err: unknown) {
    // A SAML rejection wrote nothing, and the client has re-authenticated.
    if (isAPIError(err) && err.saml) {
      return await put();
    }
    throw err;
  }
}

export async function removeBudget(
  client: Client,
  scopeType: BudgetScopeType,
  opts: { projectId?: string; userId?: string; justification?: string } = {}
): Promise<void> {
  const params = new URLSearchParams({ scopeType });
  if (opts.projectId) {
    params.set('projectId', opts.projectId);
  }
  if (opts.userId) {
    params.set('userId', opts.userId);
  }
  if (opts.justification) {
    params.set('justification', opts.justification);
  }
  await client.fetch(`/ai-gateway/budgets?${params.toString()}`, {
    method: 'DELETE',
  });
}

// The API may also store a team default row, which stays hidden.
export type BudgetDefaultScopeType = 'project' | 'api-key' | 'user';

export const BUDGET_DEFAULT_SCOPE_TYPES: BudgetDefaultScopeType[] = [
  'project',
  'api-key',
  'user',
];

export const BUDGET_DEFAULT_COVERED: Record<BudgetDefaultScopeType, string> = {
  project: 'Projects',
  'api-key': 'API keys',
  user: 'Team members',
};

// Result copy shared by the set paths ("Applies to" row).
export const BUDGET_DEFAULT_APPLIES_TO: Record<BudgetDefaultScopeType, string> =
  {
    project: 'every project without its own budget',
    'api-key': 'every API key without its own budget',
    user: 'every team member without their own budget',
  };

export type ScopeBudgetDefault = {
  scopeType: BudgetDefaultScopeType | 'team';
  limitAmount: number;
  refreshPeriod: BudgetRefreshPeriod;
  active: boolean;
  createdAt: number;
  updatedAt: number;
};

export type UpsertScopeBudgetDefaultInput = {
  scopeType: BudgetDefaultScopeType;
  limitAmount: number;
  // Omitted preserves the scope's existing cadence server-side (a brand-new
  // scope defaults to monthly).
  refreshPeriod?: BudgetRefreshPeriod;
  justification?: string;
};

export function parseBudgetDefaultScope(
  args: string[]
): { scopeType: BudgetDefaultScopeType } | { error: string } {
  const [scopeArg, ...rest] = args;

  if (!scopeArg) {
    return {
      error: `Expected a scope. Specify ${BUDGET_DEFAULT_SCOPE_TYPES.join(' or ')}.`,
    };
  }
  if (
    !BUDGET_DEFAULT_SCOPE_TYPES.includes(scopeArg as BudgetDefaultScopeType)
  ) {
    return {
      error: `Unknown scope "${scopeArg}". Expected one of: ${BUDGET_DEFAULT_SCOPE_TYPES.join(', ')}.`,
    };
  }
  if (rest.length > 0) {
    return { error: `Unexpected argument "${rest[0]}".` };
  }
  return { scopeType: scopeArg as BudgetDefaultScopeType };
}

export async function listScopeBudgetDefaults(
  client: Client
): Promise<ScopeBudgetDefault[]> {
  const { defaults } = await client.fetch<{ defaults: ScopeBudgetDefault[] }>(
    '/ai-gateway/budgets/defaults/list',
    { method: 'GET' }
  );
  return defaults ?? [];
}

export async function upsertScopeBudgetDefault(
  client: Client,
  input: UpsertScopeBudgetDefaultInput
): Promise<ScopeBudgetDefault> {
  return client.fetch<ScopeBudgetDefault>('/ai-gateway/budgets/defaults', {
    method: 'PUT',
    body: input,
  });
}

export async function deleteScopeBudgetDefault(
  client: Client,
  scopeType: BudgetDefaultScopeType,
  justification?: string
): Promise<void> {
  const params = new URLSearchParams({ scopeType });
  if (justification) {
    params.set('justification', justification);
  }
  await client.fetch(`/ai-gateway/budgets/defaults?${params.toString()}`, {
    method: 'DELETE',
  });
}

/**
 * The command's arguments for a recovery hint, without credentials, and with a
 * member selector (often an email) replaced by the resolved user id so a
 * teammate's address isn't echoed into logs.
 */
export function budgetHintArgs(
  client: Client,
  member?: { selector: string; uid: string }
): string[] {
  const args = stripSensitiveAuthArgs(client.argv.slice(2));
  if (!member) return args;
  const i = args.findIndex(
    (arg, index) => arg === 'user' && args[index + 1] === member.selector
  );
  return i === -1
    ? args
    : [...args.slice(0, i + 1), member.uid, ...args.slice(i + 2)];
}

/**
 * Reports a failed budget change and returns its exit code. Teams that let
 * members change their own budget require a reason, so that error names the
 * missing reason and shows the same command with `--message`. The API's text
 * stays in a Detail row, out of the headline.
 */
export function reportBudgetChangeError(
  client: Client,
  err: APIError,
  action: 'set' | 'remove',
  hintArgs: string[] = budgetHintArgs(client)
): number {
  if (err.code === 'no_budget_to_increase') {
    output.error("There's no budget or default budget to increase.");
    const args = increaseToAmount(hintArgs.map(quoteShellArg)).join(' ');
    output.print(`\n  Set an amount instead:\n    ${packageName} ${args}\n`);
    return 1;
  }
  if (err.code !== 'justification_required') {
    output.error(err.message);
    return 1;
  }
  output.fatal(`Can't ${action} this budget without a reason.`);
  if (err.serverMessage) {
    output.print(`  API: ${err.serverMessage}\n`);
  }
  const args = hintArgs.map(quoteShellArg).join(' ');
  output.print(
    `\n  Rerun with a reason:\n    ${packageName} ${args} --message <TEXT>\n`
  );
  return 2;
}

/**
 * The same command with `--increase <USD>` swapped for `--amount <USD>`. Takes
 * already-quoted args, so the placeholder stays unquoted.
 */
function increaseToAmount(args: string[]): string[] {
  const result: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--increase') {
      result.push('--amount', '<USD>');
      i++;
    } else if (args[i].startsWith('--increase=')) {
      result.push('--amount', '<USD>');
    } else {
      result.push(args[i]);
    }
  }
  return result;
}
