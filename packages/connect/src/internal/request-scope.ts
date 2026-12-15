/** Optional team or organization scope for Vercel API requests. */
export interface ConnectRequestScope {
  teamId?: string;
  orgId?: string;
}

export function withRequestScope(
  endpoint: string,
  options?: ConnectRequestScope
): string {
  const url = new URL(endpoint);
  if (options?.teamId !== undefined) {
    url.searchParams.set('teamId', options.teamId);
  }
  if (options?.orgId !== undefined) {
    url.searchParams.set('orgId', options.orgId);
  }
  return url.toString();
}
