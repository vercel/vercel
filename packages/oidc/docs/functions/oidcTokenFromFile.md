[**@vercel/oidc**](../README.md)

---

# Function: oidcTokenFromFile()

> **oidcTokenFromFile**(`filePath`): () => [`Promise`](https://developer.mozilla.org/docs/Web/JavaScript/Reference/Global_Objects/Promise)\<`string`\>

Defined in: [packages/oidc/src/oidc-token-from-file.ts:27](https://github.com/vercel/vercel/blob/main/packages/oidc/src/oidc-token-from-file.ts#L27)

Returns a function that reads the workload's OIDC token from a file. Give
the function as the `oidcToken` option of `createVercelAppTokenProvider`,
for example for a Kubernetes projected service account token.

The function reads the file again on each call, so a token that rotates on
disk stays current. If a read of the file does not finish, later calls wait
for that read instead of starting a new one.

## Parameters

### filePath

`string`

The path of the file that holds the OIDC token.

## Returns

A function that resolves to the OIDC token in the file.

() => [`Promise`](https://developer.mozilla.org/docs/Web/JavaScript/Reference/Global_Objects/Promise)\<`string`\>

## Throws

From the returned function, if the file is empty. File read errors are passed on as they are.

## Example

```js
const getVercelAppToken = createVercelAppTokenProvider({
  clientId: 'cl_abc123',
  teamId: 'team_xyz789',
  oidcToken: oidcTokenFromFile('/var/run/secrets/tokens/vercel'),
});
```
