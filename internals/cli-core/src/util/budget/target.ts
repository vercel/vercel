import type Client from '../client';
import getProjectByNameOrId from '../projects/get-project-by-id-or-name';
import { isAPIError, ProjectNotFound } from '../errors-ts';
import { findOrganization } from '../organizations/find';
import {
  TEAM_BUDGET,
  listBudgetProducts,
  type BudgetOwner,
  type BudgetQuery,
  type BudgetScope,
  type BudgetSelector,
  type BudgetTargetJson,
  type BudgetTeam,
} from './api';
import { resolveBudgetTeam } from './ensure-team';
import {
  BUDGET_SCOPES,
  OPTION_SCOPES,
  isBudgetScope,
  type OptionScope,
} from './scopes';

/** The scope option a command was given, before its value is resolved. */
export type BudgetScopeInput = {
  scope: OptionScope;
  value: string;
};

/** Parsed values of the scope options, e.g. `{ '--project': 'web' }`. */
export type ScopeOptionValues = Partial<Record<`--${OptionScope}`, string>>;

type Parsed<T> = { value: T } | { error: string };

/**
 * A failed lookup. `usage` means the option's value can't name a budget on
 * this team, which is a usage error (exit 2) rather than a failed request.
 */
export type Resolved<T> = { value: T } | { error: string; usage: boolean };

/** `readOnly` lets `list` and `alerts` name a project that's gone by its id. */
type Resolver = (
  client: Client,
  team: BudgetTeam,
  value: string,
  readOnly: boolean
) => Promise<Resolved<BudgetTarget>>;

/** How each scope option's value is described and resolved to an id. */
const SCOPE_OPTIONS: Record<OptionScope, { noun: string; resolve: Resolver }> =
  {
    organization: {
      noun: 'an organization slug or ID',
      resolve: async (_client, organization) => ({
        value: organizationTarget(organization),
      }),
    },
    project: { noun: 'a project name or ID', resolve: resolveProject },
    product: { noun: 'a product name or ID', resolve: resolveProduct },
  };

/**
 * Reads the scope options (`--organization`, `--project`, ...). None gives
 * `null`: the team budget for `inspect`, `set`, and `remove`, and every scope
 * for `list` and `alerts`. The API takes one scope per budget, so a second
 * option is a usage error.
 */
export function parseBudgetScopeOptions(
  opts: ScopeOptionValues
): Parsed<BudgetScopeInput | null> {
  const given = OPTION_SCOPES.filter(scope => opts[`--${scope}`] !== undefined);
  if (given.length > 1) {
    return { error: `Can't use --${given[0]} with --${given[1]}.` };
  }
  if (given.length === 0) {
    return { value: null };
  }
  const scope = given[0];
  const value = opts[`--${scope}`]?.trim();
  if (!value) {
    return { error: `Provide ${SCOPE_OPTIONS[scope].noun} with --${scope}.` };
  }
  return { value: { scope, value } };
}

/** What `list` and `alerts` were asked for: one budget, or whole scopes. */
export type BudgetFilterInput = {
  input: BudgetScopeInput | null;
  types: BudgetScope[] | null;
};

/**
 * Reads the scope options plus `--type`, which `list` and `alerts` take to
 * show whole scopes. `--type` and a scope option can't be combined: the pair
 * is either redundant or empty.
 */
export function parseBudgetFilterOptions(
  opts: Parameters<typeof parseBudgetScopeOptions>[0] & {
    '--type'?: string[];
  }
): Parsed<BudgetFilterInput> {
  const scope = parseBudgetScopeOptions(opts);
  if ('error' in scope) {
    return scope;
  }
  const values = (opts['--type'] ?? [])
    .flatMap(value => value.split(','))
    .map(value => value.trim());
  if (values.length === 0) {
    return { value: { input: scope.value, types: null } };
  }
  const unknown = values.find(value => !isBudgetScope(value));
  if (unknown !== undefined) {
    return {
      error: `Unknown budget type "${unknown}". Expected one of: ${BUDGET_SCOPES.join(', ')}.`,
    };
  }
  if (scope.value) {
    return { error: `Can't use --type with --${scope.value.scope}.` };
  }
  const types = BUDGET_SCOPES.filter(type => values.includes(type));
  return { value: { input: null, types } };
}

/** The scope option to repeat in a suggested command, e.g. ` --project web`. */
export function scopeOptionArgs(input: BudgetScopeInput | null): string {
  return input ? ` --${input.scope} ${quoteArg(input.value)}` : '';
}

function quoteArg(arg: string): string {
  return /\s/.test(arg) ? JSON.stringify(arg) : arg;
}

/** The budgets a command acts on, resolved to ids. */
export interface BudgetTarget {
  selector: BudgetSelector;
  /** Options that select it again in follow-up hints, e.g. ` --project web`. */
  args: string;
  /** Where the budget applies, e.g. `on project web`. */
  where: string;
  /** What `--pause` stops at 100%, or null when the scope can't pause. */
  pauses: string | null;
  /** Names the target in JSON output. */
  json: BudgetTargetJson;
}

export function teamTarget(team: BudgetTeam): BudgetTarget {
  return {
    selector: TEAM_BUDGET,
    args: '',
    where: `on team ${team.slug}`,
    pauses: `all projects on team ${team.slug}`,
    json: { scope: 'team', scopeId: team.id, name: team.slug },
  };
}

/** Resolves the scope option's value to an id. */
export async function resolveBudgetTarget(
  client: Client,
  team: BudgetTeam,
  input: BudgetScopeInput | null,
  { readOnly = false }: { readOnly?: boolean } = {}
): Promise<Resolved<BudgetTarget>> {
  if (!input) {
    return { value: teamTarget(team) };
  }
  return SCOPE_OPTIONS[input.scope].resolve(
    client,
    team,
    input.value,
    readOnly
  );
}

/** What `list` and `alerts` show. No selector means every scope. */
export type BudgetFilter = {
  selector: BudgetQuery | undefined;
  /** Options for `set` in an empty-list hint, e.g. ` --project <PROJECT>`. */
  args: string;
  where: string;
  json: BudgetTargetJson | { type: BudgetScope[] };
};

/** The filter for whole scopes, or for every scope when `types` is null. */
export function typeFilter(
  team: BudgetTeam,
  types: BudgetScope[] | null
): BudgetFilter {
  if (!types) {
    return {
      selector: undefined,
      args: '',
      where: `on team ${team.slug}`,
      json: { scope: null, scopeId: null, name: null },
    };
  }
  const [first] = types;
  return {
    selector: { scope: types },
    args:
      types.includes('team') || first === undefined
        ? ''
        : ` --${first} <${first.toUpperCase()}>`,
    where: `on team ${team.slug} (type ${types.join(', ')})`,
    json: { type: types },
  };
}

/** Like `resolveBudgetTarget`, but no option means every scope. */
export async function resolveBudgetFilter(
  client: Client,
  team: BudgetTeam,
  { input, types }: BudgetFilterInput
): Promise<Resolved<BudgetFilter>> {
  if (!input) {
    return { value: typeFilter(team, types) };
  }
  return resolveBudgetTarget(client, team, input, { readOnly: true });
}

/**
 * Whose budgets the command reaches. `--organization` names the organization
 * by slug or ID and needs no team; every other scope is on the current team.
 * `null` means the error was already printed.
 */
export async function resolveBudgetOwner(
  client: Client,
  input: BudgetScopeInput | null
): Promise<Resolved<BudgetOwner> | null> {
  if (input?.scope === 'organization') {
    return resolveOrganization(client, input.value);
  }
  const team = await resolveBudgetTeam(client);
  return team ? { value: { ...team, type: 'team' } } : null;
}

async function resolveOrganization(
  client: Client,
  value: string
): Promise<Resolved<BudgetOwner>> {
  const found = await findOrganization(client, value);
  if ('error' in found) return { error: found.error, usage: false };
  return { value: { type: 'organization', ...found.value } };
}

export function organizationTarget(organization: BudgetTeam): BudgetTarget {
  return {
    selector: { scope: 'organization', orgId: organization.id },
    args: ` --organization ${organization.slug}`,
    where: `on organization ${organization.slug}`,
    pauses: null,
    json: {
      scope: 'organization',
      scopeId: organization.id,
      name: organization.slug,
    },
  };
}

const PROJECT_ID = /^prj_[A-Za-z0-9]+$/;

async function resolveProject(
  client: Client,
  team: BudgetTeam,
  name: string,
  readOnly: boolean
): Promise<Resolved<BudgetTarget>> {
  let project;
  try {
    project = await getProjectByNameOrId(client, name, team.id);
  } catch (err: unknown) {
    if (isAPIError(err)) {
      return { error: err.message, usage: false };
    }
    throw err;
  }
  if (project instanceof ProjectNotFound && readOnly && PROJECT_ID.test(name)) {
    // A deleted or transferred project's alerts stay on this team, so an
    // exact id still reads them.
    return {
      value: {
        selector: { scope: 'project', scopeId: name },
        args: ` --project ${name}`,
        where: `on project ${name}`,
        pauses: `project ${name}`,
        json: { scope: 'project', scopeId: name, name: null },
      },
    };
  }
  if (project instanceof ProjectNotFound) {
    return {
      error: `Project "${name}" was not found on team ${team.slug}.`,
      usage: false,
    };
  }
  return {
    value: {
      selector: { scope: 'project', scopeId: project.id },
      args: ` --project ${project.name}`,
      where: `on project ${project.name}`,
      pauses: `project ${project.name}`,
      json: { scope: 'project', scopeId: project.id, name: project.name },
    },
  };
}

const MAX_PRODUCT_SUGGESTIONS = 5;
const PRODUCT_ID = /^prod_[a-z0-9]+$/;

async function resolveProduct(
  client: Client,
  team: BudgetTeam,
  name: string
): Promise<Resolved<BudgetTarget>> {
  let products;
  try {
    products = await listBudgetProducts(client);
  } catch (err: unknown) {
    if (isAPIError(err)) {
      return { error: err.message, usage: false };
    }
    throw err;
  }
  const lower = name.toLowerCase();
  const product =
    products.find(p => p.id === name) ??
    products.find(p => p.name.toLowerCase() === lower);
  if (!product && PRODUCT_ID.test(name)) {
    // A product that left the plan keeps its budget, so an exact id still
    // reaches it.
    return {
      value: {
        selector: { scope: 'product', scopeId: name },
        args: ` --product ${name}`,
        where: `on product ${name}`,
        pauses: null,
        json: { scope: 'product', scopeId: name, name: null },
      },
    };
  }
  if (!product) {
    if (products.length === 0) {
      return {
        error: `Team ${team.slug} has no products that can have a budget.`,
        usage: true,
      };
    }
    const similar = products.filter(p => p.name.toLowerCase().includes(lower));
    const hint =
      similar.length > 0 && similar.length <= MAX_PRODUCT_SUGGESTIONS
        ? `Did you mean ${similar.map(p => `"${p.name}"`).join(', ')}?`
        : `Products that can have one: ${products
            .map(p => p.name)
            .sort((a, b) => a.localeCompare(b))
            .join(', ')}.`;
    return {
      error: `Product "${name}" can't have a budget on team ${team.slug}. ${hint}`,
      usage: true,
    };
  }
  return {
    value: {
      selector: { scope: 'product', scopeId: product.id },
      args: ` --product ${product.id}`,
      where: `on product ${product.name}`,
      pauses: product.pausable ? `${product.name} usage` : null,
      json: { scope: 'product', scopeId: product.id, name: product.name },
    },
  };
}
