import type Client from '../client';
import { isAPIError } from '../errors-ts';
import { getCommandName } from '../pkg-name';
import { getOrganization, listOrganizations } from './api';
import { isPrefixedId, ORGANIZATION_ID_PREFIX } from './args';
import { OrganizationResponseError } from './errors';

export interface FoundOrganization {
  id: string;
  slug: string;
}

/**
 * An `org_` ID is looked up for its slug. A slug is matched against the
 * organizations where the user is an admin or viewer, the same list
 * `vercel organizations list` shows.
 */
export async function findOrganization(
  client: Client,
  value: string
): Promise<{ value: FoundOrganization } | { error: string }> {
  if (
    value.startsWith(ORGANIZATION_ID_PREFIX) &&
    !isPrefixedId(value, ORGANIZATION_ID_PREFIX)
  ) {
    return { error: 'Provide a valid organization ID.' };
  }
  let organization;
  try {
    organization = value.startsWith(ORGANIZATION_ID_PREFIX)
      ? await getOrganization(client, value)
      : (await listOrganizations(client)).organizations.find(
          org => org.slug === value
        );
  } catch (err: unknown) {
    if (isAPIError(err) && err.status === 404) {
      organization = undefined;
    } else if (isAPIError(err) || err instanceof OrganizationResponseError) {
      return { error: err.message };
    } else {
      throw err;
    }
  }
  if (!organization) {
    return {
      error: `Couldn't find organization ${value}. List yours with ${getCommandName('organizations list')}.`,
    };
  }
  return {
    value: { id: organization.organizationId, slug: organization.slug },
  };
}
