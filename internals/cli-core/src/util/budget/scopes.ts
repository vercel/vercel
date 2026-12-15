/**
 * What the CLI knows about each budget scope. A new scope starts here, and
 * TypeScript then asks for the rest: a resolver in `target.ts`, an option
 * on each budget subcommand, and the matching telemetry method.
 *
 * - `perEntity`: one budget per `scopeId` (a project or product), rather
 *   than one per team.
 * - `canPause`: `set --pause` can apply. A product budget pauses only when
 *   the API reports its product as `pausable`, checked once it's resolved.
 */
const SCOPE_RULES = {
  team: { perEntity: false, canPause: true },
  organization: { perEntity: false, canPause: false },
  project: { perEntity: true, canPause: true },
  product: { perEntity: true, canPause: true },
} as const satisfies Record<string, { perEntity: boolean; canPause: boolean }>;

export type BudgetScope = keyof typeof SCOPE_RULES;

/** Every scope, in the order the CLI lists them. */
export const BUDGET_SCOPES = Object.keys(SCOPE_RULES) as BudgetScope[];

/** Scopes selected with an option of the same name, e.g. `--project`. Team is the default. */
export type OptionScope = Exclude<BudgetScope, 'team'>;

export const OPTION_SCOPES = BUDGET_SCOPES.filter(
  (scope): scope is OptionScope => scope !== 'team'
);

export function isBudgetScope(value: unknown): value is BudgetScope {
  return typeof value === 'string' && Object.hasOwn(SCOPE_RULES, value);
}

/**
 * Whether budgets of this scope are told apart by `scopeId`. The API may add
 * scopes, so an unknown one is treated as per-entity: its budgets stay
 * separate and print their `scopeId`.
 */
export function isPerEntityScope(scope: string): boolean {
  return isBudgetScope(scope) ? SCOPE_RULES[scope].perEntity : true;
}

export function scopeCanPause(scope: BudgetScope): boolean {
  return SCOPE_RULES[scope].canPause;
}
