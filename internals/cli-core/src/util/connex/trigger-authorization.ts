import open from 'open';
import type Client from '../client';
import output from '../../output-manager';
import { awaitConnexResult } from './request-code';

export async function authorizeTriggerRegistration(
  client: Client,
  connectorId: string,
  scopes: string[]
): Promise<void> {
  // The API binds the default user subject to the authenticated CLI caller.
  const request = await client.fetch<{ url: string; verifier: string }>(
    `/v1/connect/authorize/${encodeURIComponent(connectorId)}`,
    { method: 'POST', body: { scopes }, retry: { retries: 0 } }
  );
  const url = new URL(request.url, 'https://vercel.com');
  if (url.origin !== 'https://vercel.com' || !request.verifier) {
    throw new Error('Invalid trigger authorization response.');
  }
  output.log(
    `Authorize trigger registration for ${connectorId} in your browser:\n${url.href}`
  );
  if (!client.nonInteractive && client.stdin.isTTY) {
    void open(url.href).catch(() => {});
  }
  const result = await awaitConnexResult(client, request.verifier);
  if (result?.connectorId !== connectorId) {
    throw new Error('Trigger registration authorization did not complete.');
  }
}
