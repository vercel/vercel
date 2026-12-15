import type Client from '../client';
import type { RoutingRule, RouteVersion, SrcSyntax } from './types';

/**
 * Input for editing a route. Requires the full route object (not partial).
 * The API replaces the route entirely with what's provided.
 */
interface EditRouteInput {
  route?: {
    name: string;
    description?: string;
    enabled?: boolean;
    srcSyntax?: SrcSyntax;
    route: {
      src: string;
      dest?: string;
      status?: number;
      headers?: Record<string, string>;
      transforms?: unknown[];
      has?: unknown[];
      missing?: unknown[];
      continue?: boolean;
      caseSensitive?: boolean;
      check?: boolean;
      env?: string[];
    };
  };
  /** If true, restores the route from production to staging */
  restore?: boolean;
}

interface EditRouteResponse {
  route: RoutingRule;
  version: RouteVersion;
}

interface EditRouteOptions {
  teamId?: string;
}

const UNSAFE_ROUTE_ID_CHARACTERS = /[/\\?#%]/;

export function isSafeRouteId(id: string): boolean {
  // Keep the ID a single literal path segment after URL parsing.
  if (typeof id !== 'string' || id === '' || id === '.' || id === '..') {
    return false;
  }
  if (
    id.startsWith(' ') ||
    id.endsWith(' ') ||
    UNSAFE_ROUTE_ID_CHARACTERS.test(id)
  ) {
    return false;
  }
  return Array.from(id).every(char => {
    const code = char.codePointAt(0) ?? 0;
    return code >= 0x20 && code !== 0x7f;
  });
}

export default async function editRoute(
  client: Client,
  projectId: string,
  routeId: string,
  input: EditRouteInput,
  options: EditRouteOptions = {}
): Promise<EditRouteResponse> {
  const { teamId } = options;

  if (!isSafeRouteId(routeId)) {
    throw new Error('Route ID is not a valid path segment.');
  }

  const query = new URLSearchParams();
  if (teamId) query.set('teamId', teamId);

  const queryString = query.toString();
  const url = `/v1/projects/${projectId}/routes/${encodeURIComponent(routeId)}${queryString ? `?${queryString}` : ''}`;

  return await client.fetch<EditRouteResponse>(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(input),
  });
}
