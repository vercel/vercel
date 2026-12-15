# `@vercel/oidc`

Runtime OIDC helper methods intended to be used with your Vercel Functions

## Usage

### Getting an OIDC Token

```typescript
import { getVercelOidcToken } from '@vercel/oidc';

// Get token using project.json configuration
const token = await getVercelOidcToken();

// Get token with explicit project and team (supports both IDs and slugs)
const token = await getVercelOidcToken({
  project: 'my-project', // or 'prj_abc123'
  team: 'my-team', // or 'team_xyz789'
});

// Get token with expiration buffer (refresh if expires within 5 minutes)
const token = await getVercelOidcToken({
  expirationBufferMs: 5 * 60 * 1000,
});
```

### Getting a Vercel App token outside Vercel

Code that runs outside Vercel, for example on a Kubernetes cluster, can swap its own OIDC token for a short-lived Vercel App token. The Vercel App must trust the issuer of the OIDC token, allow the OIDC token client authentication method (`oidc_token`), and allow the `client_credentials` grant.

```typescript
import { createVercelAppTokenProvider, oidcTokenFromFile } from '@vercel/oidc';

const getVercelAppToken = createVercelAppTokenProvider({
  clientId: 'cl_abc123', // client ID of the Vercel App
  teamId: 'team_xyz789', // team ID, not a slug
  // A file that holds the workload's OIDC token, such as a Kubernetes
  // projected service account token. It is read again for each new token.
  oidcToken: oidcTokenFromFile('/var/run/secrets/tokens/vercel'),
});

// The token is cached in memory and replaced shortly before it expires
const token = await getVercelAppToken();
```

Server code can also authenticate the Vercel App with its client secret. Do not use a client secret in code that runs in a browser: the browser shows the secret to its users.

```typescript
const getVercelAppToken = createVercelAppTokenProvider({
  clientId: 'cl_abc123',
  clientSecret: process.env.VERCEL_APP_CLIENT_SECRET,
});
```

## API

### `getVercelOidcToken(options?)`

Gets the current OIDC token from the request context or environment variable. Will refresh the token if expired in development.

**Options:**

- `project?: string` - Project ID (prj\_\*) or slug
- `team?: string` - Team ID (team\_\*) or slug
- `expirationBufferMs?: number` - Buffer time in ms before expiry to trigger refresh (default: 0)

### `getVercelOidcTokenSync()`

Synchronously gets the current OIDC token without refreshing. Use `getVercelOidcToken()` if you need automatic refresh in development.

### `createVercelAppTokenProvider(options)`

Returns a function that resolves to a Vercel App token. To get a token, the function sends the workload's OIDC token, or the client secret of the Vercel App, to `https://api.vercel.com/login/oauth/token` with the `client_credentials` grant. Calls that run at the same time share one request. The token endpoint returns no refresh token, so the function reads the OIDC token again and gets a new Vercel App token shortly before the old one expires. In the first half of that time, the request runs in the background, and the function returns the old token at once. In the second half, calls wait for the new token, but for at most half of the time that the old token has left. Then the function returns the old token, and the request continues. If the request fails, the function returns the old token until it expires. A refresh, which is the OIDC token read and the token request together, times out after 30 seconds. After a failed refresh, the function sends no new request for a time: it returns the cached token while it is valid, or else the last error. The base time is 5 seconds, and each further failure doubles it, up to 30 seconds. A random factor from 0.5 to 1.5 multiplies the base time, to spread the requests of many workloads. So the first wait is 2.5 to 7.5 seconds, and the longest wait is 45 seconds. A longer `Retry-After` time of the token endpoint replaces the wait, up to 5 minutes.

Set the audience (`aud`) of the OIDC token to `https://api.vercel.com/login/oauth/token`, unless the trust rule of the Vercel App requires another audience. If the Vercel App does not allow the `oidc_token` client authentication method, the token endpoint returns `invalid_client` with a message about `client_assertion_type`.

**Options:**

- `clientId: string` - Client ID (cl\_\*) of the Vercel App
- `teamId?: string` - Team ID (team\_\*) that the token is limited to. The Vercel App must be installed on this team. If you leave it out, the function uses the `owner_id` claim of a Vercel OIDC token (`https://oidc.vercel.com`), which is the ID of the team that owns the project. Without a team ID, the token endpoint limits the token to the owning team of a Vercel App that can only be installed on its owning team. For other Vercel Apps, the token is not limited to one team, so each Vercel API request must name its team (the `teamId` query parameter).
- `oidcToken?: string | (() => string | Promise<string>)` - The workload's OIDC token, or a function that returns it. A string never changes, so use a function, such as `oidcTokenFromFile`, for a token that rotates.
- `clientSecret?: string` - Client secret of the Vercel App, sent in the request body (the `client_secret_post` method). Give exactly one of `oidcToken` and `clientSecret`. Use it only in server code.
- `expirationBufferMs?: number` - Buffer time in ms before expiry to get a new token (default: 60000, at most half of the token's lifetime). In the first half of the buffer, the new token is fetched in the background. In the second half, calls wait for it, but for at most half of the time that the cached token has left.

When the token endpoint returns an error, the function rejects with a `VercelAppTokenError`. Its `code` is the error code of the token endpoint (for example `invalid_client`, or `rate_limited` after too many requests), its `status` is the HTTP status, and its `retryAfterMs` is the `Retry-After` time of the response, if the response has one.

### `createVercelAppAuthHeaders(options)`

Returns a function that builds the auth headers for a Vercel API request with a Vercel App token, for the `getAuthHeaders` option of SDKs such as `@vercel/connect`. It takes the same options as `createVercelAppTokenProvider`, and gets, caches and renews the token in the same way. The function takes the method and the URL of the request, and returns an `authorization` header with the Bearer token.

```typescript
import { getToken } from '@vercel/connect';
import { createVercelAppAuthHeaders, oidcTokenFromFile } from '@vercel/oidc';

const getAuthHeaders = createVercelAppAuthHeaders({
  clientId: 'cl_abc123',
  teamId: 'team_xyz789',
  oidcToken: oidcTokenFromFile('/var/run/secrets/tokens/vercel'),
});

const token = await getToken(
  'oauth/linear',
  { subject: { type: 'app' } },
  { getAuthHeaders, teamId: 'team_xyz789' }
);
```

### `oidcTokenFromFile(filePath)`

Returns a function that reads the workload's OIDC token from a file, for the `oidcToken` option of `createVercelAppTokenProvider`. The function reads the file again on each call, so a token that rotates on disk, such as a Kubernetes projected service account token, stays current. If a read of the file does not finish, later calls wait for that read instead of starting a new one. An empty file gives a `VercelAppTokenError`. This function needs Node.js: in the browser and in Edge Runtime, the returned function rejects.
