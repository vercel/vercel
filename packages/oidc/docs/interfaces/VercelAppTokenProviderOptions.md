[**@vercel/oidc**](../README.md)

---

# Interface: VercelAppTokenProviderOptions

Defined in: [packages/oidc/src/create-vercel-app-token-provider.ts:43](https://github.com/vercel/vercel/blob/main/packages/oidc/src/create-vercel-app-token-provider.ts#L43)

Options for the `createVercelAppTokenProvider` function.

Give exactly one of `oidcToken` and `clientSecret`. The provider reads the
OIDC token again each time it gets a new Vercel App token. For an OIDC token
that rotates, give a function, for example `oidcTokenFromFile`: a string is
sent unchanged, so the swap fails once that token expires.

## Properties

### clientId

> **clientId**: `string`

Defined in: [packages/oidc/src/create-vercel-app-token-provider.ts:45](https://github.com/vercel/vercel/blob/main/packages/oidc/src/create-vercel-app-token-provider.ts#L45)

The client ID (`cl_*`) of the Vercel App.

---

### clientSecret?

> `optional` **clientSecret?**: `string`

Defined in: [packages/oidc/src/create-vercel-app-token-provider.ts:71](https://github.com/vercel/vercel/blob/main/packages/oidc/src/create-vercel-app-token-provider.ts#L71)

The client secret of the Vercel App. The provider sends it in the request
body (the `client_secret_post` client authentication method). Use it only
in server code: code that runs in a browser shows the secret to its users.

---

### expirationBufferMs?

> `optional` **expirationBufferMs?**: `number`

Defined in: [packages/oidc/src/create-vercel-app-token-provider.ts:80](https://github.com/vercel/vercel/blob/main/packages/oidc/src/create-vercel-app-token-provider.ts#L80)

Get a new Vercel App token when the cached token expires within this time,
in milliseconds. The buffer is limited to half of the token's lifetime. In
the first half of the buffer, the new token is fetched in the background.
In the second half, calls wait for it, but for at most half of the time
that the cached token has left. Then they get the cached token.

#### Default

```ts
60000;
```

---

### oidcToken?

> `optional` **oidcToken?**: `string` \| (() => `string` \| [`Promise`](https://developer.mozilla.org/docs/Web/JavaScript/Reference/Global_Objects/Promise)\<`string`\>)

Defined in: [packages/oidc/src/create-vercel-app-token-provider.ts:65](https://github.com/vercel/vercel/blob/main/packages/oidc/src/create-vercel-app-token-provider.ts#L65)

The workload's OIDC token (a JWT), or a function that returns it. For a
token in a file, use `oidcTokenFromFile`. The Vercel App must trust the
issuer of the token.

---

### teamId?

> `optional` **teamId?**: `string`

Defined in: [packages/oidc/src/create-vercel-app-token-provider.ts:59](https://github.com/vercel/vercel/blob/main/packages/oidc/src/create-vercel-app-token-provider.ts#L59)

The team ID (`team_*`, not a slug) that the Vercel App token is limited
to. The Vercel App must be installed on this team.

If you leave it out, the provider uses the `owner_id` claim of a Vercel
OIDC token (`https://oidc.vercel.com`), which is the ID of the team that
owns the project.

Without a team ID, the token endpoint limits the token to the owning team
of a Vercel App that can only be installed on its owning team. For other
Vercel Apps, the token is not limited to one team, so each Vercel API
request must name its team (the `teamId` query parameter).
