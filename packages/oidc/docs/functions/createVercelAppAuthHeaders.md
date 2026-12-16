[**@vercel/oidc**](../README.md)

---

# Function: createVercelAppAuthHeaders()

> **createVercelAppAuthHeaders**(`options`): (`method`, `url`) => [`Promise`](https://developer.mozilla.org/docs/Web/JavaScript/Reference/Global_Objects/Promise)\<[`Record`](https://www.typescriptlang.org/docs/handbook/utility-types.html#recordkeys-type)\<`string`, `string`\>\>

Defined in: [packages/oidc/src/create-vercel-app-token-provider.ts:281](https://github.com/vercel/vercel/blob/main/packages/oidc/src/create-vercel-app-token-provider.ts#L281)

Returns a function that builds the auth headers for a Vercel API request
with a Vercel App token, for the `getAuthHeaders` option of SDKs such as
`@vercel/connect`. The function gets, caches and renews the token in the
same way as the function of [createVercelAppTokenProvider](createVercelAppTokenProvider.md).

A Vercel App token is a Bearer token, so the function returns an
`authorization` header only. The function takes the method and the URL of
the request, which a DPoP proof (RFC 9449) is signed for. So if Vercel App
tokens become DPoP-bound, the function can add the proof, and its callers
do not change.

## Parameters

### options

[`VercelAppTokenProviderOptions`](../interfaces/VercelAppTokenProviderOptions.md)

The options for the provider.

## Returns

A function that resolves to the auth headers for one request.

(`method`, `url`) => [`Promise`](https://developer.mozilla.org/docs/Web/JavaScript/Reference/Global_Objects/Promise)\<[`Record`](https://www.typescriptlang.org/docs/handbook/utility-types.html#recordkeys-type)\<`string`, `string`\>\>

## Throws

From the returned function, in the same cases as the function of [createVercelAppTokenProvider](createVercelAppTokenProvider.md).

## Example

```js
const getAuthHeaders = createVercelAppAuthHeaders({
  clientId: 'cl_abc123',
  teamId: 'team_xyz789',
  oidcToken: oidcTokenFromFile('/var/run/secrets/tokens/vercel'),
});

const headers = await getAuthHeaders('GET', 'https://api.vercel.com/v2/user');
```
