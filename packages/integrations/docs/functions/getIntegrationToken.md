[**@vercel/integrations**](../README.md)

---

# Function: getIntegrationToken()

> **getIntegrationToken**(`resource`, `options?`): [`Promise`](https://developer.mozilla.org/docs/Web/JavaScript/Reference/Global_Objects/Promise)\<`string`\>

Returns a short-lived token for a Vercel Marketplace integration resource.
Pass it to the provider wherever it would otherwise expect a long-lived
secret, e.g. as a database password.

By default the token is for the calling deployment's project and
environment, and `resource` names a resource connected to it, as either
`<product-alias>[/<env-var-prefix>]` or the Vercel resource ID (`store_…` or
`ir_…`). The prefix is the one set when the resource was connected to the
project, which its environment variable names start with:
`acme-corp/CACHE` is the `acme-corp` resource whose variables start with
`CACHE_`. A bare alias, like `acme-corp`, is the connection without a
prefix.

With a team member's Vercel token as `vercelToken`, the token is for that
member instead, and `resource` is the resource's name or ID. No project is
involved.

Tokens are cached in memory and reused until shortly before they expire.
Concurrent calls for the same resource and role share one request.

## Parameters

### resource

`string`

### options?

[`GetIntegrationTokenOptions`](../interfaces/GetIntegrationTokenOptions.md) = `{}`

## Returns

[`Promise`](https://developer.mozilla.org/docs/Web/JavaScript/Reference/Global_Objects/Promise)\<`string`\>

## Example

```ts
const token = await getIntegrationToken('acme-corp');
const cache = await getIntegrationToken('acme-corp/CACHE', {
  role: 'readonly',
});
const store = await getIntegrationToken('store_abc123');
const memberToken = await getIntegrationToken('my-database', {
  vercelToken: process.env.VERCEL_TOKEN,
  teamId: 'team_abc123',
});
```

## Throws

If the token can't be minted.
