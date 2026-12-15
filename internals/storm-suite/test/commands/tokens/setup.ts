import type { ContainerProxy } from '#storm/testserver-sdk';

// Setup for the `vercel tokens` tests.
//
// Testserver's api-user-tokens can create a token but can't list or revoke
// one: `GET /v6/user/tokens` and `DELETE /v3/user/tokens/:id` fail with a 500,
// since the service reads app tokens from a DynamoDB table Testserver doesn't
// create ("Cannot do operations on a non-existent table"). So the list and
// revoke tests answer those requests with fault rules, in vercel/api's
// response format, and check the CLI's requests, output and exit codes, but
// no server state. Drop the rules once Testserver serves them.

/** A token as `GET /v6/user/tokens` lists it. */
export interface ApiToken {
  id: string;
  name: string;
  type?: string;
  active?: boolean | number;
}

/** A page of `GET /v6/user/tokens`. */
export interface TokensPage {
  tokens: ApiToken[];
  pagination: {
    count?: number;
    next?: number | string | null;
    prev?: number | string | null;
  };
}

/** Answer the next `GET /v6/user/tokens` with `page`. */
export function answerTokenList(proxy: ContainerProxy, page: TokensPage): void {
  proxy.fault({
    method: 'GET',
    path: '/v6/user/tokens',
    action: 'respond',
    response: { status: 200, body: page },
  });
}

/** Answer the next `DELETE /v3/user/tokens/:id` as revoked. */
export function answerRevoke(proxy: ContainerProxy): void {
  proxy.fault({
    method: 'DELETE',
    path: '/v3/user/tokens/:id',
    action: 'respond',
    response: { status: 200, body: {} },
  });
}
