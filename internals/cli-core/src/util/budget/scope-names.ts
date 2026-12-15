import type Client from '../client';
import getProjectByNameOrId from '../projects/get-project-by-id-or-name';
import { ProjectNotFound } from '../errors-ts';
import { getOrganization } from '../organizations/api';
import {
  listBudgetProducts,
  type Budget,
  type BudgetAlert,
  type BudgetTeam,
} from './api';
import type { BudgetTarget } from './target';

/** What each `scopeId` is called: a team or organization slug, or a project or product name. A missing id prints as the id. */
export type ScopeNames = ReadonlyMap<string, string>;

type Scoped = Pick<Budget | BudgetAlert, 'scope' | 'scopeId'>;

export function scopeNameOf(names: ScopeNames, item: Scoped): string | null {
  return item.scopeId ? (names.get(item.scopeId) ?? null) : null;
}

function scopeIds(
  items: Scoped[],
  scope: 'organization' | 'project' | 'product'
): string[] {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.scope === scope && item.scopeId) {
      ids.add(item.scopeId);
    }
  }
  return [...ids];
}

/**
 * Names what each budget covers. Names are only for display, so a lookup that
 * fails leaves that id unnamed.
 */
export async function loadScopeNames(
  client: Client,
  team: BudgetTeam,
  items: Scoped[]
): Promise<ScopeNames> {
  const names = new Map<string, string>([[team.id, team.slug]]);
  const projectIds = scopeIds(items, 'project');
  const hasProducts = scopeIds(items, 'product').length > 0;
  await Promise.all([
    ...scopeIds(items, 'organization').map(id =>
      getOrganization(client, id).then(
        organization => {
          names.set(id, organization.slug);
        },
        () => {}
      )
    ),
    hasProducts &&
      listBudgetProducts(client).then(
        products => {
          for (const product of products) {
            names.set(product.id, product.name);
          }
        },
        () => {}
      ),
    ...projectIds.map(async id => {
      const project = await getProjectByNameOrId(client, id, team.id).catch(
        () => undefined
      );
      if (project && !(project instanceof ProjectNotFound)) {
        names.set(id, project.name);
      }
    }),
  ]);
  return names;
}

/**
 * Names `items`, which are all the target's budget or its alerts, with the name
 * the target already resolved, without another lookup.
 */
export function targetScopeNames(
  target: BudgetTarget,
  items: Scoped[]
): ScopeNames {
  const { name } = target.json;
  const names = new Map<string, string>();
  if (name) {
    for (const { scopeId } of items) {
      if (scopeId) {
        names.set(scopeId, name);
      }
    }
  }
  return names;
}
