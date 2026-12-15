import type Client from '../client';

/**
 * Exchanges the current login for the project's Development OIDC token, the
 * one `vercel env pull` writes as `VERCEL_OIDC_TOKEN`.
 */
export async function getProjectOidcToken(
  client: Client,
  project: { id: string; accountId: string }
): Promise<string> {
  const res = await client.fetch<{ token: string }>(
    `/projects/${encodeURIComponent(project.id)}/token`,
    {
      method: 'POST',
      accountId: project.accountId,
      body: JSON.stringify({ source: 'vercel-cli' }),
      headers: { 'Content-Type': 'application/json' },
    }
  );
  return res.token;
}
