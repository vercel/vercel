# `@vercel/connect`

SDK for obtaining scoped tokens for third-party services on behalf of apps or users. Authenticates the calling Vercel project via [`@vercel/oidc`](https://www.npmjs.com/package/@vercel/oidc) and exchanges the OIDC token for a Vercel Connect-issued credential.

Entrypoints, all ESM:

- `@vercel/connect` — core token / authorization SDK
- `@vercel/connect/aws` — AWS credentials and a lazy AWS SDK credentials provider (no AWS SDK runtime dependency)
- `@vercel/connect/chat` — adapter helpers for the [Chat SDK](https://chat-sdk.dev) (`chat`): `connectSlackAdapter`, `connectDiscordAdapter`, `connectGitHubAdapter`, `connectLinearAdapter`, `connectNotionAdapter`, `connectTelegramAdapter`, `connectSendblueAdapter`, `connectTeamsAdapter` (no Chat SDK dependency — returns structural config)
- `@vercel/connect/ai-sdk` — [Vercel AI SDK](https://ai-sdk.dev) glue: re-exports `connectAuthProvider` for MCP transports (optional peers: `ai`, `@ai-sdk/mcp`)
- `@vercel/connect/mcp` — canonical MCP-spec `OAuthClientProvider` for any MCP client (no SDK dependency; returns a self-contained `ConnectOAuthClientProvider` assignable to `@ai-sdk/mcp` and `@modelcontextprotocol/sdk`)
- `@vercel/connect/tanstack-ai` — [TanStack AI](https://tanstack.com/ai) glue: `connectMCPTransport` builds a `@tanstack/ai-mcp` transport config with a Connect `authProvider` (eager consent on Streamable HTTP, spec 401 flow on SSE), plus `getConsentChallenge` (no TanStack, AI SDK, or MCP SDK dependency)
- `@vercel/connect/eve` — adapter helpers for [Eve](https://github.com/vercel/eve) connections (optional peer: `eve`)
- `@vercel/connect/betterauth` — [Better Auth](https://www.better-auth.com/) `genericOAuth` provider (optional peer: `better-auth`)
- `@vercel/connect/authjs` — [Auth.js](https://authjs.dev/) `OAuth2Config` provider (optional peer: `@auth/core`)

## Install

```sh
pnpm add @vercel/connect
```

## Usage

### Core SDK

```ts
import { getToken } from '@vercel/connect';

const token = await getToken(process.env.CONNECTOR_LINEAR!, {
  subject: { type: 'user', id: 'user_123' },
});
```

Connect API options also accept `teamId?: string` and `orgId?: string`,
including token, authorization, installation, connector metadata, and MCP APIs.
Each supplied value is sent as a query parameter; when both are supplied, both
are sent. Token caches are isolated by these values.

```ts
const token = await getToken(
  'oauth/linear',
  { subject: { type: 'app' } },
  { vercelToken: process.env.VERCEL_TOKEN, teamId: 'team_123' }
);
```

For a Vercel credential that is not one fixed token, pass `getAuthHeaders`
instead of `vercelToken`: a function that builds the auth headers for each
request to Vercel Connect. It gets the method and the URL of the request, so
it can also sign a DPoP proof. For code that runs outside Vercel, for example
on a Kubernetes cluster, `createVercelAppAuthHeaders` from `@vercel/oidc`
returns such a function. The function swaps the workload's OIDC token for a
short-lived Vercel App token, and caches and renews that token:

```ts
import { getToken } from '@vercel/connect';
import { createVercelAppAuthHeaders, oidcTokenFromFile } from '@vercel/oidc';

const getAuthHeaders = createVercelAppAuthHeaders({
  clientId: 'cl_abc123', // a Vercel App that trusts the cluster's OIDC issuer
  teamId: 'team_123',
  oidcToken: oidcTokenFromFile('/var/run/secrets/tokens/vercel'),
});

const token = await getToken(
  'oauth/linear',
  { subject: { type: 'app' } },
  { getAuthHeaders, teamId: 'team_123' }
);
```

The function is called for each request, and before each lookup in the token
cache. The token cache keeps the tokens of each credential apart by the headers
that the function returns, so a cached token is served only while the function
returns the same credential.

For a Passport-authenticated user, you can pass the identity returned by
`requireIdentity` from `@vercel/passport` as the subject:

```ts
import { getToken } from '@vercel/connect';
import { requireIdentity } from '@vercel/passport';

const identity = await requireIdentity();

const token = await getToken('slack/xaa-slack', {
  subject: identity,
  scopes: ['users:read'],
});
```

To start an authorization request for a user, use `startAuthorization`:

```ts
import { startAuthorization } from '@vercel/connect';

const { url } = await startAuthorization(
  process.env.CONNECTOR_LINEAR!,
  { subject: { type: 'user', id: 'user_123' } },
  { callbackUrl: 'https://example.com/settings/integrations' }
);
```

### AWS SDK

Use an AWS OIDC connector with any AWS SDK client that accepts a credentials
provider:

```ts
import { S3Client } from '@aws-sdk/client-s3';
import { connectAwsCredentialsProvider } from '@vercel/connect/aws';

const s3 = new S3Client({
  region: 'us-east-1',
  credentials: connectAwsCredentialsProvider('aws/production', {
    roleArn: 'arn:aws:iam::123456789012:role/MyRole',
  }),
});
```

Both helpers accept `(connector, params?, options?)` and request app-scoped
credentials. The optional `params.roleArn` selects the IAM role; omit it to use
the connector's configured default role.

For a single credential lookup:

```ts
import { getAwsCredentials } from '@vercel/connect/aws';

const credentials = await getAwsCredentials('aws/production');
```

`getAwsCredentials` parses the JSON returned by `getToken`. The provider also
includes the token response's expiration as a `Date`, so long-lived AWS SDK
clients can refresh credentials. Both use Connect's token cache and accept the
standard options, including `vercelToken`, `region`, and `forceRefresh`. The
Connect `region` option controls API routing; configure the AWS region on the
AWS client separately.

### Chat SDK

Spread the helper into the matching `create*Adapter` factory. Each helper
wires outbound app-scoped tokens; trigger-capable providers also receive
inbound Connect webhook verification via Vercel OIDC.

```ts
import { createSlackAdapter } from '@chat-adapter/slack';
import { connectSlackAdapter } from '@vercel/connect/chat';

createSlackAdapter({
  ...connectSlackAdapter('slack/acme-slack'),
  userName: 'my-bot',
});
```

`connectDiscordAdapter` (`botToken` and `applicationId`),
`connectGitHubAdapter` (`installationToken`), and `connectLinearAdapter`
(`accessToken`) follow the same shape. `connectResendAdapter` supplies a lazy
Resend `apiKey` and Connect OIDC webhook verifier; pass `fromAddress` yourself.
`connectSendblueAdapter` supplies a lazy Sendblue `accessToken` and Connect OIDC
webhook verifier.
`connectTeamsAdapter` supplies a lazy Microsoft Teams `appId`, a scope-aware
`token` callback for Bot Framework and Microsoft Graph, and Connect OIDC webhook
verification. Use it with a Teams adapter release that supports lazy `appId`
and `webhookVerifier`:

```ts
import { createTeamsAdapter } from '@chat-adapter/teams';
import { connectTeamsAdapter } from '@vercel/connect/chat';

createTeamsAdapter({
  ...connectTeamsAdapter('microsoft-teams/my-bot'),
});
```

`connectNotionAdapter` supplies only the outbound `token`; native Notion
webhooks still require `NOTION_VERIFICATION_TOKEN`. `connectTelegramAdapter`
supplies only `botToken`; Telegram retains native webhook verification or
polling. See the
[Chat SDK integration guide](https://github.com/vercel/vercel/blob/main/packages/connect/docs/chat-integration.md)
for connector setup, trigger forwarding, and per-platform examples.

### Vercel AI SDK + MCP

```ts
import { createMCPClient } from '@ai-sdk/mcp';
import { streamText } from 'ai';
import {
  connectAuthProvider,
  ConsentRequiredError,
} from '@vercel/connect/ai-sdk';

const mcp = await createMCPClient({
  transport: {
    type: 'http',
    url: 'https://mcp.linear.app',
    authProvider: connectAuthProvider('oauth/linear', {
      subject: { type: 'user', id: 'user_123' },
    }),
  },
});

try {
  const result = await streamText({
    model: 'openai/gpt-5.4',
    tools: await mcp.tools(),
    prompt,
  });
  return result.toUIMessageStreamResponse();
} catch (err) {
  if (err instanceof ConsentRequiredError) return Response.redirect(err.url);
  throw err;
}
```

Tool-call approval (Human-in-the-Loop) is independent of Connect — use the AI
SDK's `toolApproval` option or `wrapMcpTools` from `@ai-sdk/policy-opa`.

Non-AI-SDK MCP clients (the official MCP TypeScript SDK, Mastra, etc.)
can import the same `connectAuthProvider` from `@vercel/connect/mcp`.
TanStack AI has its own subpath, `@vercel/connect/tanstack-ai`, described
below.

### TanStack AI + MCP

`@tanstack/ai-mcp`'s `createMCPClient` passes `transport.authProvider`
straight to the official `@modelcontextprotocol/sdk` transports.
`connectMCPTransport` builds that transport config with a Connect-backed
`authProvider` and picks the consent mode per transport: on Streamable HTTP
(`type: 'http'`) a missing grant fails eagerly inside `createMCPClient`, at
the route boundary, instead of mid-run inside a tool call where TanStack
would feed the error back to the model as text; on SSE it keeps the MCP-spec
401 flow, because the SSE EventSource would turn an eager throw into a
reconnect loop. TanStack wraps connect failures in `MCPConnectionError`;
`getConsentChallenge` looks through the `cause` chain for you. The adapter
also supplies a fixed discovery state so the official SDK never fetches OAuth
metadata from URLs the MCP server names in `WWW-Authenticate`, and the
transport refuses HTTP redirects by default (`redirect: 'error'`, as in
`@ai-sdk/mcp`).

```ts
import { chat, toServerSentEventsResponse } from '@tanstack/ai';
import { createMCPClient } from '@tanstack/ai-mcp';
import {
  connectMCPTransport,
  getConsentChallenge,
} from '@vercel/connect/tanstack-ai';

export async function POST(request: Request) {
  try {
    const linear = await createMCPClient({
      transport: connectMCPTransport(
        { type: 'http', url: 'https://mcp.linear.app/mcp' },
        'oauth/linear',
        { subject: { type: 'user', id: userId } },
        { redirectUrl: 'https://app.example.com/integrations' }
      ),
    });
    const stream = chat({ adapter, messages, mcp: { clients: [linear] } });
    return toServerSentEventsResponse(stream);
  } catch (err) {
    const challenge = getConsentChallenge(err);
    if (challenge) return Response.redirect(challenge.url);
    throw err;
  }
}
```

`createMCPClients` pools take the same per-entry transport config, so one
`connectMCPTransport` per connector drops in. `connectAuthProvider` is also
re-exported for hand-built transports; only pass `consent: 'eager'` with
`type: 'http'`. Tool-call approval remains independent of Connect: use
TanStack's `needsApproval` on tool definitions. See the
[TanStack AI integration guide](https://github.com/vercel/vercel/blob/main/packages/connect/docs/tanstack-ai-mcp-integration.md)
for the eager-consent rationale, the SSE caveat, pool caveats, and the
`redirectUrl` fix for official-SDK transports.

### Eve

Use channel-specific credential helpers with Eve's native channels.
`connectSendblueCredentials` resolves the app-scoped bearer token and managed
sending line together, and includes Vercel OIDC webhook verification. When the
connector has multiple lines, pass `fromNumber` to choose one.

```ts
import { connectSendblueCredentials } from '@vercel/connect/eve';
import { sendblueChannel } from 'eve/channels/sendblue';

export default sendblueChannel({
  credentials: connectSendblueCredentials('sendblue/my-agent'),
});
```

For managed Microsoft Teams bots, `connectTeamsCredentials` resolves the
public bot application id and short-lived Bot Framework token without exposing
the managed app's federated credential. It also verifies Connect-forwarded
activities with Vercel OIDC.

```ts
import { connectTeamsCredentials } from '@vercel/connect/eve';
import { teamsChannel } from 'eve/channels/teams';

export default teamsChannel({
  credentials: connectTeamsCredentials('microsoft-teams/my-agent'),
});
```

For Telegram, `connectTelegramCredentials` resolves the bot token and verifies
updates that Connect forwards with Vercel OIDC. Connect registers the bot's
webhook and checks Telegram's secret-token header, so the deployment holds no
bot token or webhook secret.

```ts
import { connectTelegramCredentials } from '@vercel/connect/eve';
import { telegramChannel } from 'eve/channels/telegram';

export default telegramChannel({
  botUsername: 'my_bot',
  credentials: connectTelegramCredentials('telegram/my-agent'),
});
```

```ts
import { defineMcpClientConnection } from 'eve/connections';
import { connect } from '@vercel/connect/eve';

export default defineMcpClientConnection({
  url: 'https://mcp.linear.app/sse',
  auth: connect({ connector: 'linear', autoProvision: true }),
});
```

By default, `connect()` only uses connectors already linked to the project and
does not provision or modify connectors at runtime. Pass `autoProvision: true`
to opt in. When enabled, `connect()` first tries the token or authorization
request; if the connector is missing or not linked, it asks Vercel Connect to
resolve the connector by its project-local UID (`'linear'` above) and retries
the request once with the returned connector id. Vercel Connect reuses a
connector already mapped to that UID or linked to the project, or creates one
linked to the deploying project. It never widens an existing link: when setup
is required (for example, enabling the connector for another environment), the
call fails with a non-retryable `connector_setup_required` authorization error.
Teams without project-local UIDs provision the connector by team UID instead.

### Better Auth

```ts
import { genericOAuth } from 'better-auth/plugins';
import { connect } from '@vercel/connect/betterauth';

genericOAuth({ config: [connect({ connector: 'linear' })] });
```

### Auth.js

```ts
import { connect } from '@vercel/connect/authjs';

const providers = [connect({ connector: 'linear' })];
```

See the source under `src/` for the full API (additional helpers like `revokeToken`, `getTokenResponse`, `startAuthorization`, `experimental_startInstallation`, typed error classes, and per-adapter options).

Experimental [MCP event subscription management](./docs/mcp-events.md) is available through `@vercel/connect/mcp`.

### Experimental eve event integration

`connect()` also exposes a runtime-only `vercelConnect.experimental_events`
bridge for eve's event-enabled connections. eve can create a managed AI SDK
adapter using the current authenticated principal and its framework-owned
receiver path. It reuses the provider's `createSubject` mapping and
`tokenParams`, including scopes, installation, audience, and resources. Creating
the provider or adapter performs no network requests or subscriptions.

The bridge also verifies Connect deliveries with the existing MCP event verifier.
eve must then authorize each delivery against its saved session/subscription
binding before invoking an authored callback. The bridge does not implement
eve's inbox, session dispatch, or persistence. Those require the matching eve
integration release.

Event management uses deployment OIDC and the default Connect region, independently
of the provider's `connectOptions.vercelToken` and `connectOptions.region`
credential options. Event request failures use the provider's usual error
translation. Compiler metadata must omit the live bridge and continue serializing
only `connector` and `requirement`.
