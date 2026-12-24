// Copied from vercel-labs/cnc `libs/testserver-sdk/ts/src/factories/definitions.ts`
// (commit ea38b5a). This repository owns it now: see "Factory layer" in the
// README. When a vercel/api change breaks a factory, fix its definition here
// and update `CHECKED_AGAINST`. Tests call the factories through the client in
// `factories.ts`.

import { z } from 'zod';

import { defineFactory } from './definition.ts';

/** The `vercel/api` commit these definitions were checked against. */
const CHECKED_AGAINST = '4c881fb';

/**
 * `users` (`packages/users-test-factory/src/users.ts`). Every attribute has a default, so `{}` is valid input.
 * `defaultTeamId` is unset by default; a user the `vercel` CLI acts as needs it to name a team it is a member of.
 * The response is the whole user record; the output declares only the fields callers read (`definition.ts`).
 */
const users = defineFactory({
  path: 'users',
  checkedAgainst: CHECKED_AGAINST,
  input: z.strictObject({
    id: z.string().optional(),
    username: z.string().optional(),
    name: z.string().optional(),
    email: z.string().optional(),
    defaultTeamId: z.string().optional(),
  }),
  output: z.looseObject({
    id: z.string(),
    username: z.string(),
    name: z.string(),
    email: z.string(),
  }),
});

/** A team membership role (`packages/acl-types/roles.ts`, `teamRoles`). */
const teamRole = z.enum([
  'OWNER',
  'MEMBER',
  'DEVELOPER',
  'SECURITY',
  'BILLING',
  'VIEWER',
  'VIEWER_FOR_PLUS',
  'CONTRIBUTOR',
]);

/**
 * A team's SAML configuration (`packages/core-types/src/saml.ts`, `SamlConfiguration`), only the fields tests seed:
 * `orgId`, `roles`, `directory` and `defaultRedirectUri` wait until a test needs them. The API treats a team as
 * SAML-enforced when `enforced` is true and its connection's `state` is `active` (`packages/auth/is-saml-enabled.ts`),
 * and then a token reaches it only through a team scope for it (`packages/auth/token-scope.ts`, `getTeamScope`).
 */
const samlConfiguration = z.strictObject({
  enforced: z.boolean(),
  connection: z
    .strictObject({
      id: z.string(),
      type: z.string(),
      state: z.string(),
      connectedAt: z.number().optional(),
    })
    .optional(),
});

/**
 * Where a team member joined from (`packages/core-types/src/membership.ts`, `TeamMembershipJoinedSource`): its
 * `origin`, such as `github`, and the type's other fields, unchecked; `gitUserLogin` names a Git provider's user.
 */
const joinedFrom = z.looseObject({
  origin: z.string(),
  gitUserLogin: z.string().optional(),
});

/**
 * A team policy's setting (`packages/core-types/src/on-off-default.ts`, `OnOffDefault`): `default` leaves it to the
 * API's default, `on` and `off` set it.
 */
const onOffDefault = z.enum(['default', 'on', 'off']);

/**
 * `teams` (`packages/teams-test-factory/src/index.ts`). Every attribute has a default: `members` defaults to
 * `creatorId` as its one confirmed `OWNER`, and `creatorId` to a random user id. After building the team, the
 * factory writes each member's membership onto that member's user record, and Testserver wires it with
 * `strictMembershipWrites: true` (`testserver/factories/src/server.ts`), so every member, the default creator
 * included, must be a user seeded first. Since vercel/api #107539 the factory stores the members but answers with
 * the team without them (`withoutLegacyMembers`), as every storage reader returns it; a test reads the members back
 * through `GET /v2/teams/:teamId/members`. The response is the rest of the stored team; the output declares only the
 * fields callers read (`definition.ts`). The default member has `created` and `createdAt`, but the factory passes
 * given members through unchanged, so a member given without `createdAt` has none, and `GET /v2/teams/:teamId/members`
 * (`services/api-team-members/src/endpoint/get-members.ts`), which pages by it, then answers `pagination.next: null`
 * with `hasNext: true`. The factory copies each member's `confirmed` onto that user's record, stamped with its own
 * `confirmedAt` and `accessRequestedAt`, and not its `joinedFrom`. `billing` replaces the default Hobby billing object
 * whole. `saml` has no default; the factory passes it through unchanged. `sensitiveEnvironmentVariablePolicy` defaults
 * to `default`, and `disjunctiveProductionSecretPolicy` (production secrets kept apart from other environments' values
 * for the same key) has no default; the factory stores either as given on the team (`packages/core-types/src/team.ts`,
 * `Team`), where `GET /v2/teams/:teamId` reads them back.
 *
 * Its options, the same at vercel/api `49f61c3f111`: `stripe` creates the team's Stripe customer (its `customerId`)
 * in the container's `stripe` external, through `POST /_/external/stripe/_/factories/customers`; it defaults to true
 * under Testserver (`process.env.TESTSERVER === 'true'` in the factories service), and `false` skips it.
 * `directV0UserIds` grants the `v0` entitlement to each listed member that is confirmed; Testserver's wrapper
 * (`withSeededV0Entitlements`, `testserver/factories/src/server.ts`) takes it out of the options before building.
 */
const teams = defineFactory({
  path: 'teams',
  checkedAgainst: CHECKED_AGAINST,
  input: z.strictObject({
    id: z.string().optional(),
    slug: z.string().optional(),
    name: z.string().optional(),
    creatorId: z.string().optional(),
    members: z
      .array(
        // A membership (`packages/core-types/src/membership.ts`, `TeamMembership`), only the fields tests seed.
        z.strictObject({
          uid: z.string(),
          role: teamRole,
          // `false` for a pending member, such as one who requested access.
          confirmed: z.boolean(),
          // When the member joined: `created`, and `createdAt`, which `GET /v2/teams/:teamId/members` pages by.
          created: z.number().optional(),
          createdAt: z.number().optional(),
          // When a pending member requested access, and where from (`TeamMembershipJoinedSource`), which
          // `GET /v1/teams/:teamId/request/:userId` reads back.
          accessRequestedAt: z.number().optional(),
          joinedFrom: joinedFrom.optional(),
        })
      )
      .optional(),
    billing: z
      .strictObject({
        // `BillingPlan` (`packages/core-types/src/billing.ts`), or `null`, which the API lists as a team with no plan.
        plan: z.enum(['hobby', 'pro', 'enterprise']).nullable(),
        // A billing period such as `monthly`, or `null` for a free plan.
        period: z.string().nullable(),
        // The invoice recipient, which `vercel teams members remove` asks to replace when it removes them.
        email: z.string().optional(),
      })
      .optional(),
    saml: samlConfiguration.optional(),
    sensitiveEnvironmentVariablePolicy: onOffDefault.optional(),
    disjunctiveProductionSecretPolicy: onOffDefault.optional(),
  }),
  output: z.looseObject({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
  }),
  options: z.strictObject({
    stripe: z.boolean().optional(),
    directV0UserIds: z.array(z.string()).optional(),
  }),
});

/**
 * A project's GitHub link (`packages/projects-types/types.ts`, `GithubProjectLink`), only the fields tests seed:
 * `GET /v9/projects?repoUrl=` matches a project on `type`, `org` and `repo`. The type's `gitCredentialId`,
 * `productionBranch` and `repoOwnerId` wait until a test needs them.
 */
const githubLink = z.strictObject({
  type: z.literal('github'),
  org: z.string(),
  repo: z.string(),
  repoId: z.number().int(),
});

/**
 * `projects` (`packages/projects-test-factory/src/index.ts`), the top-level project builder only. `accountId` is
 * the user or team id that owns the project; it defaults to a random user id, and nothing checks that the account
 * exists. `framework`, `buildCommand`, `rootDirectory` and `link` (`packages/projects-types/types.ts`, `Project`)
 * have no default; the factory passes them through unchanged.
 */
const projects = defineFactory({
  path: 'projects',
  checkedAgainst: CHECKED_AGAINST,
  input: z.strictObject({
    id: z.string().optional(),
    name: z.string().optional(),
    accountId: z.string().optional(),
    // A framework slug such as `nextjs`, or `null` for "Other".
    framework: z.string().nullable().optional(),
    buildCommand: z.string().nullable().optional(),
    rootDirectory: z.string().nullable().optional(),
    link: githubLink.optional(),
  }),
  output: z.looseObject({
    id: z.string(),
    name: z.string(),
  }),
});

/** A classic token's authorization scope (`packages/token-types/src/classic-token.ts`, `TokenScope`). */
const tokenScope = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('user'),
    origin: z.string().optional(),
    createdAt: z.number(),
  }),
  z.strictObject({
    type: z.literal('team'),
    teamId: z.string(),
    origin: z.string().optional(),
    createdAt: z.number(),
  }),
]);

/**
 * `tokens/tokens` (`packages/tokens-test-factory/src/index.ts`): a classic token for the user `uid`.
 * `secretString` is the 24-character secret; `Authorization: Bearer <secretString>` authenticates as the user in
 * the container that seeded it.
 *
 * `scopes` decides which teams the token reaches, not `teamId` (`packages/auth/token-scope.ts`, `getTeamScope`).
 * It defaults to one user scope, which reaches every team the user belongs to that doesn't enforce SAML, whatever
 * `teamId` says. Passing `scopes` replaces that list: a token limited to one team has only that team's scope.
 *
 * `projectId` limits the token to one project, which must belong to the token's owner, and `projectScope` says how far
 * (`packages/token-types/src/classic-token.ts`, `ProjectTokenScope`): `account`, the default when it is missing, keeps
 * the account's other resources, and `project-only` denies team and user resources, so `GET /v2/user` answers 404.
 */
const tokens = defineFactory({
  path: 'tokens/tokens',
  checkedAgainst: CHECKED_AGAINST,
  input: z.strictObject({
    uid: z.string(),
    teamId: z.string().nullable().optional(),
    scopes: z.array(tokenScope).optional(),
    projectId: z.string().optional(),
    projectScope: z.enum(['account', 'project-only']).optional(),
  }),
  output: z.looseObject({
    id: z.string(),
    secretString: z.string(),
  }),
});

/** The vercel/api commit the `oauth2/*` definitions were checked against. */
const OAUTH2_CHECKED_AGAINST = 'd8c6612';

/** A public P-256 JWK, as the CLI's software DPoP key gives it without its private `d`. */
const publicP256Jwk = z.strictObject({
  kty: z.literal('EC'),
  crv: z.literal('P-256'),
  x: z.string(),
  y: z.string(),
});

/**
 * `oauth2/apps` (`testserver/factories/src/oauth2-apps.ts`): an OAuth2 app owned by the team `teamId`, created as
 * POST /v1/apps does. `id` fixes its client id, such as the Vercel CLI's; without it the id is random. A call whose
 * `id` names an app that exists returns that app unchanged, whatever team owns it. Otherwise the app's name and slug
 * must be unique in the container.
 */
const apps = defineFactory({
  path: 'oauth2/apps',
  checkedAgainst: OAUTH2_CHECKED_AGAINST,
  input: z.strictObject({
    teamId: z.string(),
    slug: z.string(),
    name: z.string().optional(),
    id: z.string().optional(),
    redirectUris: z.array(z.string()).optional(),
    scopes: z.array(z.string()).optional(),
    permissions: z.array(z.string()).optional(),
    clientAuthenticationMethods: z.record(z.string(), z.boolean()).optional(),
    grantTypes: z.record(z.string(), z.boolean()).optional(),
  }),
  output: z.looseObject({
    id: z.string(),
  }),
});

/**
 * `oauth2/dpopTokens` (`testserver/factories/src/oauth2-dpop-tokens.ts`): a DPoP-bound (RFC 9449) Sign in with Vercel
 * app token for the user `userId`, bound to the thumbprint of `jwk` and minted with `generateTokenPair` as the
 * device-code grant does after approval, with a Txn-Token signing key, which gives the server's nonce challenge under
 * `dpop-nonce-mode=required`. The factory first records the app authorization for the Vercel CLI's client id; the
 * app must exist (seed it with `oauth2/apps` first, or the factory fails with HTTP 500). `expiresAt` is in seconds
 * since the epoch. The factory's `teamId`, `jkt`, `appId`, `refreshToken` and `accessTokenTtlSeconds` inputs wait
 * until a test needs them.
 */
const dpopTokens = defineFactory({
  path: 'oauth2/dpopTokens',
  checkedAgainst: OAUTH2_CHECKED_AGAINST,
  input: z.strictObject({
    userId: z.string(),
    jwk: publicP256Jwk,
  }),
  output: z.looseObject({
    accessToken: z.string(),
    expiresAt: z.number(),
  }),
});

/**
 * `vercelCi/invocations` (`packages/vercel-ci-test-factory/src/index.ts`): attempt 1 of a Vercel CI run for the
 * team `teamId` on the GitHub repository `owner/repository`, at commit `sha` on `branch`, with the repository,
 * branch and commit records and the search document the v3 invocations list reads. `status` is reached through the
 * service's own lifecycle writes and defaults to `completed` when `conclusion` is given, `new` otherwise. Only a
 * `completed` run takes `conclusion`, and only `awaiting_jobs` and `completed` runs take `tasks`: the tasks of one
 * Turborepo job, each `succeeded` unless it says otherwise. A failed task fails with `command_failed`, and fails the
 * job of a completed run.
 */
const vercelCiInvocations = defineFactory({
  path: 'vercelCi/invocations',
  checkedAgainst: '823c4ba',
  input: z.strictObject({
    teamId: z.string(),
    owner: z.string(),
    repository: z.string(),
    branch: z.string(),
    sha: z.string(),
    status: z
      .enum([
        'new',
        'bootstrapping',
        'bootstrapping_failed',
        'snapshotted',
        'awaiting_jobs',
        'completed',
        'skipped',
      ])
      .optional(),
    conclusion: z.enum(['succeeded', 'failed', 'skipped']).optional(),
    author: z.string().optional(),
    createdAt: z.number().optional(),
    tasks: z
      .array(
        z.strictObject({
          name: z.string(),
          status: z
            .enum(['pending', 'running', 'succeeded', 'cached', 'failed'])
            .optional(),
        })
      )
      .optional(),
  }),
  output: z.looseObject({
    invocationId: z.string(),
  }),
});

/**
 * The factory definitions, shaped like their paths: `definitions.tokens.tokens`
 * is `tokens/tokens`. `createFactories` in `factories.ts` gives tests a client
 * of the same shape.
 */
export const definitions = {
  users,
  teams,
  projects,
  tokens: { tokens },
  oauth2: { apps, dpopTokens },
  vercelCi: { invocations: vercelCiInvocations },
} as const;
