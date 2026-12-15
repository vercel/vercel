# `@vercel/integrations`

Runtime helpers for [Vercel Marketplace](https://vercel.com/marketplace)
integrations, intended to be used with your Vercel Functions.

`getIntegrationToken` mints a short-lived token for an integration resource, so
your code can authenticate to the provider without a long-lived secret in an
environment variable. By default it mints as your project, for a resource
connected to it, using the deployment's
[Vercel OIDC token](https://vercel.com/docs/oidc) (fetched automatically via
[`@vercel/oidc`](https://www.npmjs.com/package/@vercel/oidc)). It can also
[mint as a team member](#minting-as-a-team-member) with a Vercel token, for a
resource that isn't connected to a project.

## Usage

### Minting a token

```typescript
import { getIntegrationToken } from '@vercel/integrations';

// The project's `acme-corp` connection with no environment variable prefix.
const token = await getIntegrationToken('acme-corp');

// The `acme-corp` connection with the `CACHE` prefix, with one of the roles the
// resource defines.
const cache = await getIntegrationToken('acme-corp/CACHE', {
  role: 'readonly',
});

// A resource by its Vercel resource ID.
const store = await getIntegrationToken('store_abc123');
```

The first argument, `resource`, names a resource connected to the project, as
either:

- `<product-alias>[/<env-var-prefix>]`, e.g. `acme-corp` or `acme-corp/CACHE`.
  The prefix is the one set when the resource was connected to the project,
  which its environment variable names start with: `acme-corp/CACHE` is the
  `acme-corp` resource whose variables start with `CACHE_`. A bare alias, like
  `acme-corp`, is the connection without a prefix.
- the Vercel resource ID of the integration resource (`store_…` or `ir_…`).

The token is for the deployment's environment, so the resource must be
connected to the project in that environment.

### As a database password

```typescript
import { Pool } from 'pg';
import { getIntegrationToken } from '@vercel/integrations';

const pool = new Pool({
  host: process.env.PGHOST,
  user: process.env.PGUSER,
  database: process.env.PGDATABASE,
  password: () => getIntegrationToken('store_abc123'),
  ssl: { rejectUnauthorized: true },
});
```

### Caching

Tokens are cached in memory. Within two minutes of expiry, a call returns the
cached token and refreshes it in the background; within one minute, it waits
for a new token. Concurrent calls for the same resource and role share a single
request.

### Minting as a team member

To mint as a member of the team that owns the resource instead of as a
project, pass a Vercel [access token](https://vercel.com/account/settings/tokens)
as `vercelToken`, and the team's ID as `teamId`. No project is involved, so the
resource doesn't need to be connected to one. This is meant for scripts and
local tools; code running in a deployment should use the default.

```typescript
const token = await getIntegrationToken('my-database', {
  vercelToken: process.env.VERCEL_TOKEN,
  teamId: 'team_abc123',
});
```

- `resource` is the resource's name or its Vercel resource ID. Product aliases
  and prefixes only apply to a project's connections.
- You can mint for a resource when you can view its secrets, e.g. in the
  dashboard or with `vercel env pull`. For a locked resource, you also need
  permission to unlock it.
- The token names you to the provider only by your member ID, in its `act.sub`
  claim. It's the same ID the provider gets as `user_id` when you open the
  integration from Vercel. The token has no `environment` claim.
- Each mint is recorded in the team's activity log. Member mints are rate
  limited per member and per resource, more tightly than project mints.

### Errors

Failures throw an `IntegrationTokenError` with the API's `status`, `code` and
`message`. Codes include:

- `not_found`: as a project, no matching resource is connected to the project
  for this deployment's environment. As a member, the team has no resource with
  that name or ID that you can mint for.
- `invalid_resource`: `resource` is empty (thrown before any request, so
  `status` is absent), or the API rejected it as malformed (`status` 400)
- `ambiguous_resource`: more than one resource matches (`status` 409): as a
  project, more than one connected resource matches the alias and prefix; as a
  member, more than one resource on the team has that name. Pass the resource
  ID instead.
- `invalid_role`: the resource doesn't define the requested role
- `forbidden`: the token can't mint for this resource, e.g. it is neither a
  Vercel deployment OIDC token nor a team member's Vercel token, or, as a
  member, you aren't a member of the integration's installation
- `challenge_required`: minting as a member needs a recent login (`status`
  403). Use an access token, or log in again.
- `rate_limited`: too many mints (`status` 429)

```typescript
import {
  getIntegrationToken,
  IntegrationTokenError,
} from '@vercel/integrations';

try {
  await getIntegrationToken('store_abc123', { role: 'admin' });
} catch (error) {
  if (error instanceof IntegrationTokenError && error.code === 'invalid_role') {
    // ...
  }
}
```

## API

See the [generated API docs](./docs/README.md).
