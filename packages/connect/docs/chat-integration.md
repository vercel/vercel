# Chat SDK integration for `@vercel/connect`

`@vercel/connect/chat` adapts Vercel Connect to the [Chat SDK](https://chat-sdk.dev)
(`chat`) platform adapters. Each helper returns a config fragment you spread into
the matching `create*Adapter` factory, wiring a Connect connector for outbound
credentials and, where the provider supports Connect triggers, inbound traffic:

- **Outbound** (your bot calls the provider API) — function-form credential
  fields (`botToken` / `applicationId` / `installationToken` / `accessToken`)
  backed by Connect with `subject: { type: 'app' }`. The adapter invokes token
  resolvers per API call, so rotation, refresh, and tenancy stay delegated to
  Vercel Connect.
- **Inbound** (the provider calls your bot) — trigger-capable helpers include a
  `webhookVerifier` that validates the Vercel OIDC token Connect attaches to
  [trigger-forwarded](https://vercel.com/docs/connect/concepts/triggers)
  webhooks, replacing the provider's native signature check.

The subpath has no dependency on `@chat-adapter/*`: it returns structural config
types, so installing it never pulls in the Chat SDK.

## Helpers

| Helper                   | Adapter                     | Outbound fields             | Connector example        |
| ------------------------ | --------------------------- | --------------------------- | ------------------------ |
| `connectSlackAdapter`    | `@chat-adapter/slack`       | `botToken`                  | `slack/acme-slack`       |
| `connectDiscordAdapter`  | `@chat-adapter/discord`     | `botToken`, `applicationId` | `discord/acme-discord`   |
| `connectGitHubAdapter`   | `@chat-adapter/github`      | `installationToken`         | `github/acme-github`     |
| `connectLinearAdapter`   | `@chat-adapter/linear`      | `accessToken`               | `linear/acme-linear`     |
| `connectLinqAdapter`     | `@linqapp/chat-sdk-adapter` | `credentials`               | `linq/my-agent`          |
| `connectNotionAdapter`   | `@chat-adapter/notion`      | `token`                     | `notion/acme-notion`     |
| `connectResendAdapter`   | `@resend/chat-sdk-adapter`  | `apiKey`                    | `resend/acme-resend`     |
| `connectTelegramAdapter` | `@chat-adapter/telegram`    | `botToken`                  | `telegram/acme-telegram` |
| `connectSendblueAdapter` | `chat-adapter-sendblue`     | `accessToken`               | `sendblue/acme-agent`    |
| `connectTeamsAdapter`    | `@chat-adapter/teams`       | `appId`, `token`            | `microsoft-teams/my-bot` |

Each helper has the signature `(connector, params?, options?)`:

- `connector` — the connector UID (`slack/acme-slack`) or id (`scl_...`).
- `params` — `ConnectTokenParams` minus `subject` (pinned to `{ type: 'app' }`).
  Forward `installationId`, `scopes`, `validityBufferMs`, etc. Teams also omits
  `scopes`: the adapter selects the token resource for each API call.
- `options` — `ConnectOptions` (for example `vercelToken` for non-Vercel
  runtimes).

## Setup

The trigger-forwarding steps below apply to Slack, Discord, GitHub, Linear, Linq,
Resend, Sendblue, and Microsoft Teams. The Notion and Telegram helpers are
outbound-only: create and attach the connector without triggers, then use each
provider's native webhook verification or polling.

### 1. Create a connector with triggers

Create the connector in the Vercel dashboard, or with the CLI, and enable trigger
forwarding so the provider's webhooks reach your project:

```bash
vercel connect create slack --name acme-slack --triggers
```

### 2. Attach your project and register the webhook path

Trigger forwarding posts verified webhooks to a project + branch + path. Point
the path at your Chat SDK webhook route (`/api/webhooks/{platform}`):

```bash
vercel connect attach slack/acme-slack \
  --project my-bot --environment production \
  --triggers --trigger-path /api/webhooks/slack
```

### 3. Pull the development token locally

Vercel injects `VERCEL_OIDC_TOKEN` in deployments automatically. For local
development:

```bash
vercel link
vercel env pull
```

### 4. Wire the adapter

```ts
import { Chat } from 'chat';
import { createSlackAdapter } from '@chat-adapter/slack';
import { connectSlackAdapter } from '@vercel/connect/chat';

export const bot = new Chat({
  userName: 'my-bot',
  adapters: {
    slack: createSlackAdapter({
      ...connectSlackAdapter('slack/acme-slack'),
    }),
  },
  // state: createRedisState(), etc.
});
```

The webhook route is unchanged — Connect forwards to the same
`/api/webhooks/{platform}` handler.

## Per-platform examples

### Slack

```ts
import { createSlackAdapter } from '@chat-adapter/slack';
import { connectSlackAdapter } from '@vercel/connect/chat';

createSlackAdapter({
  ...connectSlackAdapter('slack/acme-slack', { scopes: ['chat:write'] }),
});
```

Omit `signingSecret` / `SLACK_SIGNING_SECRET` — the Connect `webhookVerifier`
is the freshness boundary.

### Discord

```ts
import { createDiscordAdapter } from '@chat-adapter/discord';
import { connectDiscordAdapter } from '@vercel/connect/chat';

createDiscordAdapter({
  ...connectDiscordAdapter('discord/acme-discord'),
});
```

The helper resolves `botToken` and `applicationId` from the same Connect token
response. Omit `DISCORD_BOT_TOKEN`, `DISCORD_PUBLIC_KEY`, and
`DISCORD_APPLICATION_ID` — Connect OIDC verification replaces Discord's
Ed25519 public-key check for trigger-forwarded interactions.

### GitHub

```ts
import { createGitHubAdapter } from '@chat-adapter/github';
import { connectGitHubAdapter } from '@vercel/connect/chat';

createGitHubAdapter({
  ...connectGitHubAdapter('github/acme-github'),
  userName: 'my-bot[bot]',
});
```

`installationToken` is the installation access token a GitHub App would normally
mint via its private-key JWT exchange — the adapter uses it directly and skips
that exchange.

### Linear

```ts
import { createLinearAdapter } from '@chat-adapter/linear';
import { connectLinearAdapter } from '@vercel/connect/chat';

createLinearAdapter({
  ...connectLinearAdapter('linear/acme-linear'),
  mode: 'agent-sessions',
});
```

Use `mode: 'agent-sessions'` for app-actor installs.

### Linq

```ts
import { createLinqAdapter } from '@linqapp/chat-sdk-adapter';
import { connectLinqAdapter } from '@vercel/connect/chat';

createLinqAdapter({
  ...connectLinqAdapter('linq/my-agent'),
});
```

The helper resolves the Connect-issued Bearer token through Linq's `apiKey`
credential field as lazy `credentials`. Connect retains the provider signing
secret and verifies the provider webhook before forwarding it;
the helper's `webhookVerifier` validates Connect's OIDC token, so the adapter
uses that trusted forwarding path instead of direct Linq HMAC verification.

### Resend

```ts
import { createResendAdapter } from '@resend/chat-sdk-adapter';
import { connectResendAdapter } from '@vercel/connect/chat';

createResendAdapter({
  ...connectResendAdapter('resend/acme-resend'),
  fromAddress: 'bot@acme.com',
});
```

Use a Resend adapter release that supports a lazy `apiKey` and
`webhookVerifier`; the helper requires both capabilities. The helper resolves
the app-scoped Connect token through `apiKey` whenever the adapter calls the
Resend API. `fromAddress` (and optionally `fromName`) still come from your
adapter config.

Connect retains the Resend webhook signing secret and verifies the Svix
signature before forwarding the event to `/api/webhooks/resend`; the helper's
`webhookVerifier` validates Connect's OIDC token instead. Omit `RESEND_API_KEY`
and `RESEND_WEBHOOK_SECRET` when using this helper.

### Sendblue

```ts
import { createSendblueAdapter } from 'chat-adapter-sendblue';
import { connectSendblueAdapter } from '@vercel/connect/chat';

createSendblueAdapter({
  ...connectSendblueAdapter('sendblue/acme-agent'),
});
```

The helper exposes a lazy `accessToken` resolver for the short-lived,
app-scoped Sendblue bearer token and allows inbound webhooks for every
Connect-managed line. It uses Connect's sole line as
the outbound default; if the connector has multiple lines, select a default
explicitly (or provide a lazy resolver):

```ts
connectSendblueAdapter('sendblue/acme-agent', {
  fromNumber: '+14155551234',
});
```

It also verifies Connect trigger-forwarded webhooks with Vercel OIDC. Omit
`SENDBLUE_API_KEY`, `SENDBLUE_API_SECRET`, `SENDBLUE_FROM_NUMBER`, and
`SENDBLUE_WEBHOOK_SECRET` when using this helper.

### Microsoft Teams

```ts
import { createTeamsAdapter } from '@chat-adapter/teams';
import { connectTeamsAdapter } from '@vercel/connect/chat';

createTeamsAdapter({
  ...connectTeamsAdapter('microsoft-teams/my-bot'),
});
```

Use a Teams adapter release that supports lazy `appId` and `webhookVerifier`;
the helper requires both capabilities. Create the managed Microsoft Teams
connector in the Vercel dashboard and forward its triggers to
`/api/webhooks/teams`.

The helper resolves the public bot app ID from connector metadata. The adapter's
`token` callback requests separate app-scoped tokens for Bot Framework
(`https://api.botframework.com/.default`) and Microsoft Graph
(`https://graph.microsoft.com/.default`). Connect caches and refreshes each token
independently. The adapter supplies the scopes, so callers cannot override them
in helper params.

Graph reads require the bot's resource-specific permissions to be granted when
the bot is installed in a team. Obtaining a Graph token does not grant access to
every team or chat. Installation and permission errors propagate from Connect.
Connect selects the managed bot's home tenant; the callback's tenant argument
does not select a different tenant, and `installationId` identifies a team
installation rather than changing the bot's identity.

Omit `TEAMS_APP_ID`, `TEAMS_APP_PASSWORD`, and `TEAMS_APP_TENANT_ID` when using
this helper. Connect retains the managed app's federated credential and verifies
Microsoft's native JWT before forwarding activities. The adapter verifies the
forwarded Vercel OIDC token instead. The webhook route remains unchanged.

Chat initializes the lazy app ID automatically before handling webhooks. For
outbound calls outside a webhook handler, await `bot.initialize()` first.

### Notion

```ts
import { createNotionAdapter } from '@chat-adapter/notion';
import { connectNotionAdapter } from '@vercel/connect/chat';

createNotionAdapter({
  ...connectNotionAdapter('notion/acme-notion'),
  verificationToken: process.env.NOTION_VERIFICATION_TOKEN,
});
```

The helper supplies only the outbound `token`; it does not include a
`webhookVerifier`. Connect does not forward Notion triggers, so configure the
webhook subscription directly in Notion and retain
`NOTION_VERIFICATION_TOKEN` for native HMAC verification. Omit
`NOTION_TOKEN` when using this helper.

### Telegram

```ts
import { createTelegramAdapter } from '@chat-adapter/telegram';
import { connectTelegramAdapter } from '@vercel/connect/chat';

createTelegramAdapter({
  ...connectTelegramAdapter('telegram/acme-telegram'),
  secretToken: process.env.TELEGRAM_WEBHOOK_SECRET_TOKEN,
});
```

The helper supplies only the outbound `botToken`; it does not include a
`webhookVerifier`, because the Telegram adapter has no option for one. Keep
`TELEGRAM_WEBHOOK_SECRET_TOKEN` for native webhook verification or use polling
mode. Omit `TELEGRAM_BOT_TOKEN` when using this helper.

Don't enable triggers on this connector: Connect would register its own
webhook, and a Telegram bot has only one. eve's Telegram channel supports
Connect triggers through `connectTelegramCredentials` from
`@vercel/connect/eve`.

## Custom webhook verification

Trigger-capable platform helpers attach a default verifier that matches the
deployment's project, environment, and connector automatically (`projectId`
defaults to `VERCEL_PROJECT_ID`, `environment` to `VERCEL_TARGET_ENV` then
`VERCEL_ENV`, and `connector` to the connector argument you passed), so
production, preview, and development each accept only trigger-forwarded tokens
signed for that connector. You only need to build a custom verifier to add extra
constraints — for example to accept several environments or pin an explicit
project id:

```ts
import {
  connectSlackAdapter,
  createConnectWebhookVerifier,
} from '@vercel/connect/chat';

createSlackAdapter({
  ...connectSlackAdapter('slack/acme-slack'),
  // Accept both production and preview deployments of this project while
  // keeping delivery pinned to the same connector.
  webhookVerifier: createConnectWebhookVerifier({
    connector: 'slack/acme-slack',
    environment: ['production', 'preview'],
  }),
});
```

Keep `connector` set when overriding `webhookVerifier` so tokens signed for
another connector attached to the same project are still rejected.
Project-scoped connector UID aliases match Connect's signed
`trigger.projectUid` claim directly.

Avoid hardcoding `environment: 'production'` unless you only ever forward to
production — it would reject preview and development deployments.

To accept several projects, list them explicitly (`projectId: ['prj_a',
'prj_b']`) or pair `projectId: '*'` with a trusted `ownerId`.
`createConnectWebhookVerifier` throws when `projectId` is `'*'` without
`ownerId`, even if you pass an `audience`. The verifier always rejects tokens
re-minted by Vercel's audience exchange (tokens with an `act` claim), whatever
`audience` you configure.

## Notes and limitations

- **App-scoped tokens only.** Helpers pin `subject: { type: 'app' }`. End-user
  (`{ type: 'user' }`) OAuth is a separate concern handled outside the adapter.
- **Single installation.** Pass `installationId` to target a specific install;
  otherwise the connector's default installation is used. Multi-tenant routing
  (resolving a token per inbound workspace/org) is not yet a built-in helper.
- **Freshness / replay.** OIDC verification replaces each provider's native
  signature (and timestamp) check, so request freshness relies on the
  short-lived OIDC token's expiry rather than a signed timestamp, and there is no
  built-in nonce/delivery de-duplication. Keep webhook handlers idempotent.
- **Socket Mode is incompatible.** Connect trigger forwarding is HTTP-only; it
  does not apply to the Slack adapter's Socket Mode.
- **Testing.** Connect forwards to deployed URLs, not `localhost`. Test against a
  preview or development deployment.

## Related

- [Vercel Connect overview](https://vercel.com/docs/connect)
- [Connect triggers](https://vercel.com/docs/connect/concepts/triggers)
- [Chat SDK](https://chat-sdk.dev) and its [guides](https://chat-sdk.dev/resources)
