[**@vercel/oidc**](../README.md)

---

# Function: createVercelAppTokenProvider()

> **createVercelAppTokenProvider**(`options`): () => [`Promise`](https://developer.mozilla.org/docs/Web/JavaScript/Reference/Global_Objects/Promise)\<`string`\>

Defined in: [packages/oidc/src/create-vercel-app-token-provider.ts:127](https://github.com/vercel/vercel/blob/main/packages/oidc/src/create-vercel-app-token-provider.ts#L127)

Creates a function that returns a Vercel App token, for example for a
workload that runs outside Vercel, such as on a Kubernetes cluster.

The function gets the token from the Vercel token endpoint
(`https://api.vercel.com/login/oauth/token`) with the `client_credentials`
grant, which the Vercel App must allow. It authenticates the Vercel App with
the workload's OIDC token (`oidcToken`) or with the client secret of the
Vercel App (`clientSecret`). For an OIDC token, the Vercel App must trust the
issuer of the token and allow the OIDC token client authentication method
(`oidc_token`). Set the audience (`aud`) of the OIDC token to
`https://api.vercel.com/login/oauth/token`, unless the trust rule of the
Vercel App requires another audience. The Vercel App token is
cached in memory and replaced shortly before it expires (see
`expirationBufferMs`). In the first half of that time, the replacement runs
in the background, and calls return the cached token at once. In the second
half, calls wait for the new token, but for at most half of the time that
the cached token has left. Then they get the cached token, and the
replacement continues. If the replacement fails, calls get the cached token
until it expires. Calls that run at the same time share one
refresh. The OIDC token read and the token request of a refresh must finish
within 30 seconds together. After a failed refresh, no new request is sent
for a time. The base time is 5 seconds, and each further failure doubles it,
up to 30 seconds. A random factor from 0.5 to 1.5 multiplies the base time,
to spread the requests of many workloads. So the first wait is 2.5 to 7.5
seconds, and the longest wait is 45 seconds. A longer `Retry-After` time of
the token endpoint replaces the wait, up to 5 minutes.

## Parameters

### options

[`VercelAppTokenProviderOptions`](../interfaces/VercelAppTokenProviderOptions.md)

The options for the provider.

## Returns

A function that resolves to a Vercel App token.

() => [`Promise`](https://developer.mozilla.org/docs/Web/JavaScript/Reference/Global_Objects/Promise)\<`string`\>

## Throws

From the returned function, if the token endpoint returns an error or the OIDC token is empty. Network errors, timeouts, and errors of the `oidcToken` function, such as file read errors, are passed on as they are.

## Example

```js
const getVercelAppToken = createVercelAppTokenProvider({
  clientId: 'cl_abc123',
  teamId: 'team_xyz789',
  oidcToken: oidcTokenFromFile('/var/run/secrets/tokens/vercel'),
});

const token = await getVercelAppToken();
```
