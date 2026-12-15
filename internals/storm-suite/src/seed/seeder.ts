import { randomBytes, randomInt } from 'node:crypto';

import type { FactoryInput, FactoryOutput } from './definition.ts';
import type { definitions } from './definitions.ts';
import type { Factories } from './factories.ts';

// Copied from vercel-labs/cnc `libs/testserver-sdk/ts/src/seed/seed.ts` (commit
// ea38b5a). This repository owns it now: see "Factory layer" in the README.
// It seeds through the factory client (`factories.ts`), whose calls are
// checked against `definitions.ts` and sent through `container.buildUntyped`.

/** A seeded user and the team it acts in by default: its `defaultTeamId` names `defaultTeam`, which it owns. */
export type SeededUser = FactoryOutput<typeof definitions.users> & {
  readonly defaultTeam: SeededTeam;
};

/** A teamless user: a seeded user on no team, with no `defaultTeamId`, as `seed.teamlessUser()` seeds it. */
export type SeededTeamlessUser = FactoryOutput<typeof definitions.users>;

/** A team membership role, such as `OWNER`, `MEMBER` or `DEVELOPER`. */
export type TeamRole = NonNullable<
  FactoryInput<typeof definitions.teams>['members']
>[number]['role'];

/**
 * One member `seed.team` seeds besides its owner: a seeded user, its role (default `MEMBER`), and whether it is
 * confirmed (default `true`, or `false` with an access request). A pending member (`confirmed: false`) has not joined
 * yet. `accessRequest` makes it a member who requested access: `at` becomes its `accessRequestedAt`, and `joinedFrom`
 * says where it requested from, such as `{ origin: "github", gitUserLogin }`. An access request with
 * `confirmed: true` is a `TypeError`.
 */
export interface SeedTeamMember {
  readonly user: { readonly id: string };
  readonly role?: TeamRole;
  readonly confirmed?: boolean;
  readonly accessRequest?: {
    readonly at: number;
    readonly joinedFrom: {
      readonly origin: string;
      readonly gitUserLogin?: string;
    };
  };
}

/** The fields `seed.user` and `seed.teamlessUser` set on a user. */
export interface SeedUserFields {
  readonly username?: string;
  readonly name?: string;
  readonly email?: string;
}

/** A seeded team. */
export type SeededTeam = FactoryOutput<typeof definitions.teams>;

/** A team env var policy's setting, as the `teams` factory takes it: `"default"`, `"on"` or `"off"`. */
export type TeamPolicy = NonNullable<
  FactoryInput<typeof definitions.teams>['sensitiveEnvironmentVariablePolicy']
>;

/**
 * A team's env var policies, each passed on to the `teams` factory only when given: the factory defaults
 * `sensitiveEnvironmentVariablePolicy` to `"default"` and leaves `disjunctiveProductionSecretPolicy` unset.
 */
export interface TeamPolicies {
  readonly sensitiveEnvironmentVariablePolicy?: TeamPolicy;
  readonly disjunctiveProductionSecretPolicy?: TeamPolicy;
}

/** A user's default team, as `seed.user` and `seed.login` take it: its slug and its env var policies. */
export interface SeedDefaultTeamFields extends TeamPolicies {
  readonly slug?: string;
}

/** A seeded project. */
export type SeededProject = FactoryOutput<typeof definitions.projects>;

/** A seeded token. `secretString` authenticates as its user in the container that seeded it. */
export type SeededToken = FactoryOutput<typeof definitions.tokens.tokens>;

/** A seeded DPoP-bound app token, as `seed.dpopToken` seeds it. */
export interface SeededDpopToken {
  /** The access token, sent as `Authorization: DPoP <token>`. */
  readonly token: string;
  /** Seconds since the epoch the access token expires at. */
  readonly expiresAt: number;
}

/** One extra team `seed.login` seeds for the user. */
export interface LoginTeamOptions {
  /** The start of its slug, `<prefix>-<8 hex>`; default `team`. */
  readonly prefix?: string;
  /** Makes it a SAML-enforced team. */
  readonly saml?: boolean;
  /** Gives the login's token a SAML scope for it, so the token reaches it. Needs `saml: true`. */
  readonly samlScope?: boolean;
}

/** The fields `seed.project` sets on a project besides the team that owns it. */
export interface SeedProjectFields {
  readonly name?: string;
  /** A framework slug such as `nextjs`, or `null` for "Other". */
  readonly framework?: string | null;
  readonly buildCommand?: string | null;
  readonly rootDirectory?: string | null;
  /**
   * Links the project to a GitHub repository: `link: { type: "github", org, repo, repoId }`, with a random integer
   * `repoId` when none is given. `GET /v9/projects?repoUrl=` finds the project by `org` and `repo`.
   */
  readonly git?: {
    readonly org: string;
    readonly repo: string;
    readonly repoId?: number;
  };
}

/** `seed.login`'s project option: `true`, or the fields `seed.project` takes besides its team. */
export type LoginProjectOption = true | SeedProjectFields;

/** What `seed.login` seeds besides the user, its default team and the token. */
export interface LoginOptions<
  Teams extends readonly LoginTeamOptions[] = readonly LoginTeamOptions[],
  Project extends LoginProjectOption | undefined =
    | LoginProjectOption
    | undefined,
> {
  /** A project the default team owns. */
  readonly project?: Project;
  /**
   * `"team"`, the default, sets the token's `teamId` to the default team; `"user"` sets none. Either way the token
   * keeps the user scope.
   */
  readonly token?: 'team' | 'user';
  /** Extra teams the user owns, in order. */
  readonly teams?: Teams;
  /**
   * The default team's slug and env var policies, as `seed.user`'s `team` takes them. A fixed slug such as `vercel`
   * may collide with one an earlier test in the same container seeded.
   */
  readonly team?: SeedDefaultTeamFields;
}

/**
 * A login: a seeded user, its default team, a token that acts as the user, the extra teams, one per entry of the
 * `teams` option in order, and the project when the `project` option is set. It passes as it is to the Vercel CLI
 * driver's `actAs`.
 */
export type Login<
  Teams extends readonly LoginTeamOptions[] = readonly LoginTeamOptions[],
  Project extends LoginProjectOption | undefined =
    | LoginProjectOption
    | undefined,
> = {
  readonly user: SeededUser;
  /** The user's default team, `user.defaultTeam`. */
  readonly team: SeededTeam;
  readonly token: SeededToken;
  readonly teams: { readonly [K in keyof Teams]: SeededTeam };
} & ([Project] extends [undefined]
  ? { readonly project?: undefined }
  : undefined extends Project
    ? { readonly project?: SeededProject }
    : { readonly project: SeededProject });

/**
 * Seeds a container with users, teams, projects and tokens, one entity-level call each, encoding what Testserver
 * needs of them: every team member is a seeded user with its own `createdAt`, which the API pages members by, a user
 * names a team it belongs to as its default unless it is a teamless user, and a team has a slug for `--scope`. Every
 * team it seeds is Pro (`billing: { plan: "pro", period: "monthly" }`, where the `teams` factory defaults to Hobby) and
 * named for its slug. `seed.team` takes each member's role, pending members and access requests; the `factories` client
 * (`factories.teams.build(...)`, `factories.ts`) stays the way to seed a team on another plan or with an invoice recipient (`billing.email`), and anything else these
 * calls don't cover.
 */
export interface Seeder {
  /**
   * Seeds a user and its default team: the team id is chosen first, so the user is built with `defaultTeamId`
   * naming it, then the team with a `team-<8 hex>` slug, or `team.slug`, and the user as its one confirmed owner,
   * joined (`created` and `createdAt`) at the seeder's `now()`. `team`'s env var policies are set on the default team
   * when it is seeded, as `seed.team` sets them; a test that must seed env vars before a policy is on turns it on
   * later through `PATCH /v2/teams/:teamId`.
   */
  user(
    input?: SeedUserFields & { readonly team?: SeedDefaultTeamFields }
  ): Promise<SeededUser>;
  /**
   * Seeds a teamless user: the user alone, on no team, with no `defaultTeamId`, which the API's user type allows to
   * be missing but not `null`.
   */
  teamlessUser(input?: SeedUserFields): Promise<SeededTeamlessUser>;
  /**
   * Seeds a team with a `team-<8 hex>` slug, or `slug`, `owner` as its confirmed owner and each of `members` as a
   * member, with its role (default `MEMBER`), confirmed unless it says otherwise or requested access (`SeedTeamMember`).
   * The owner joined (`created` and `createdAt`) at the seeder's `now()`, and member `i` (from 0, in the order given)
   * at `now() + i + 1`, so `GET /v2/teams/:teamId/members` pages through them in order. `saml: true` makes it a
   * SAML-enforced team with an active `OktaSAML` connection, connected at the seeder's `now()`, which a token reaches
   * only through a team scope for it. `sensitiveEnvironmentVariablePolicy` and `disjunctiveProductionSecretPolicy`
   * (`"default"`, `"on"` or `"off"`) set the team's env var policies, and are passed on only when given: the factory
   * defaults the first to `"default"` and leaves the second unset. A member with an access request and
   * `confirmed: true` is a `TypeError`, thrown before anything is seeded.
   */
  team(
    input: TeamPolicies & {
      readonly owner: FactoryOutput<typeof definitions.users>;
      readonly members?: readonly SeedTeamMember[];
      readonly slug?: string;
      readonly saml?: boolean;
    }
  ): Promise<SeededTeam>;
  /** Seeds a project owned by `team`, with the fields given. */
  project(
    input: SeedProjectFields & { readonly team: { readonly id: string } }
  ): Promise<SeededProject>;
  /**
   * Seeds a token for `user`. With no options it has the factory's default user scope, which reaches every team
   * the user belongs to that doesn't enforce SAML, and no `teamId`, like the token `vercel login` gives.
   * - `team` sets its `teamId`, which changes no access.
   * - `samlTeams` adds a team scope with `origin: "saml"` for each of those teams, on top of the user scope, so it
   *   reaches those SAML-enforced teams too.
   * - `teams` replaces the user scope with a team scope (`origin: "manual"`) for each of those teams, so it reaches
   *   only them.
   * - `project` makes it a project-scoped token for that project, which must belong to the user or a team the token
   *   names. `projectScope` says how far: `"account"`, what Testserver assumes when it is missing, keeps the
   *   account's other resources, and `"project-only"` denies team and user resources, so `GET /v2/user` answers 404.
   *
   * `teams` together with `samlTeams` is a `TypeError`, and so is `projectScope` without `project`, both thrown
   * before anything is seeded.
   */
  token(input: {
    readonly user: { readonly id: string };
    readonly team?: { readonly id: string };
    readonly samlTeams?: readonly { readonly id: string }[];
    readonly teams?: readonly { readonly id: string }[];
    readonly project?: { readonly id: string };
    readonly projectScope?: 'account' | 'project-only';
  }): Promise<SeededToken>;
  /**
   * Seeds a DPoP-bound (RFC 9449) Vercel CLI app token for `user`, bound to the thumbprint of `key`, a public P-256
   * key (`oauth2/dpopTokens`). The token factory needs the Vercel CLI's OAuth app, so this first seeds that app as a
   * public client that allows the device-code and refresh grants (`oauth2/apps`). The app's owner is a user and team
   * seeded only to own it, so no test's team owns the app.
   *
   * A container holds one app with the CLI's client id. The tests of a file share a container, so a later call
   * returns the app an earlier call made, unchanged, and the owner it seeds owns nothing.
   *
   * It asks for no refresh token, and the token lasts as long as the app's tokens do. So a CLI that holds it never
   * refreshes it, which would reach production: the CLI's OAuth issuer is fixed to https://vercel.com. The factory
   * gives the token a Txn-Token signing key, so the server can answer with a nonce challenge under
   * `dpop-nonce-mode=required`.
   */
  dpopToken(input: {
    readonly user: { readonly id: string };
    /** The public half of the key the token is bound to. */
    readonly key: { readonly x: string; readonly y: string };
  }): Promise<SeededDpopToken>;
  /**
   * Seeds a login through the other calls: a user and its default team as `user()` seeds them, with `team.slug` as the
   * default team's slug when given, a project the default team owns, with its fields, when `project` is set, each of
   * `teams` as a team the user owns with a `<prefix>-<8 hex>` slug, and then a token for the user with a SAML scope for
   * each extra team with `samlScope`. `samlScope` without `saml: true` is a `TypeError`, thrown before anything is
   * seeded.
   */
  login<
    const Teams extends readonly LoginTeamOptions[] = readonly [],
    const Project extends LoginProjectOption | undefined = undefined,
  >(options?: LoginOptions<Teams, Project>): Promise<Login<Teams, Project>>;
}

export interface SeederOptions {
  /**
   * Wall-clock time in milliseconds since the epoch, for a team member's `created` and `createdAt`, a token scope's
   * `createdAt` and a SAML connection's `connectedAt`; default `Date.now`.
   */
  readonly now?: () => number;
}

/** The billing every seeded team gets. */
const PRO_BILLING = { plan: 'pro', period: 'monthly' } as const;

/** A `Seeder` over `factories`, the factory client of one container (`createFactories`). */
export function seeder(
  factories: Factories,
  options: SeederOptions = {}
): Seeder {
  const now = options.now ?? Date.now;
  const seed: Seeder = {
    async user(input = {}) {
      const teamId = `team_${hex(12)}`;
      const seeded = await factories.users.build({
        ...userFields(input),
        defaultTeamId: teamId,
      });
      const slug = input.team?.slug ?? teamSlug('team');
      const defaultTeam = await factories.teams.build({
        id: teamId,
        slug,
        name: slug,
        creatorId: seeded.id,
        members: [
          {
            uid: seeded.id,
            role: 'OWNER',
            confirmed: true,
            ...joinedAt(now()),
          },
        ],
        billing: PRO_BILLING,
        ...teamPolicies(input.team ?? {}),
      });
      return { ...seeded, defaultTeam };
    },
    teamlessUser: (input = {}) => factories.users.build(userFields(input)),
    team({
      owner,
      members = [],
      slug = teamSlug('team'),
      saml = false,
      ...policies
    }) {
      for (const [index, member] of members.entries()) {
        if (member.accessRequest !== undefined && member.confirmed === true) {
          throw new TypeError(
            `seed.team: members[${index}] has an access request, so it is pending; leave out confirmed: true`
          );
        }
      }
      const start = now();
      return factories.teams.build({
        slug,
        name: slug,
        creatorId: owner.id,
        members: [
          { uid: owner.id, role: 'OWNER', confirmed: true, ...joinedAt(start) },
          ...members.map((member, index) => ({
            uid: member.user.id,
            role: member.role ?? 'MEMBER',
            confirmed: member.confirmed ?? member.accessRequest === undefined,
            ...joinedAt(start + index + 1),
            ...(member.accessRequest === undefined
              ? {}
              : {
                  accessRequestedAt: member.accessRequest.at,
                  joinedFrom: { ...member.accessRequest.joinedFrom },
                }),
          })),
        ],
        billing: PRO_BILLING,
        ...(saml ? { saml: enforcedSaml(now()) } : {}),
        ...teamPolicies(policies),
      });
    },
    project({ team, name, framework, buildCommand, rootDirectory, git }) {
      return factories.projects.build({
        accountId: team.id,
        ...(name === undefined ? {} : { name }),
        ...(framework === undefined ? {} : { framework }),
        ...(buildCommand === undefined ? {} : { buildCommand }),
        ...(rootDirectory === undefined ? {} : { rootDirectory }),
        ...(git === undefined
          ? {}
          : {
              link: {
                type: 'github' as const,
                org: git.org,
                repo: git.repo,
                repoId: git.repoId ?? randomInt(1, 2 ** 31),
              },
            }),
      });
    },
    token({ user, team, samlTeams, teams, project, projectScope }) {
      if (teams !== undefined && samlTeams !== undefined) {
        throw new TypeError(
          'seed.token: teams replaces the user scope and samlTeams adds to it; pass one, not both'
        );
      }
      if (projectScope !== undefined && project === undefined) {
        throw new TypeError(
          'seed.token: projectScope needs project, the project the token is scoped to'
        );
      }
      const createdAt = now();
      const teamScope =
        (origin: string) => (each: { readonly id: string }) => ({
          type: 'team' as const,
          teamId: each.id,
          origin,
          createdAt,
        });
      const scopes =
        teams !== undefined
          ? teams.map(teamScope('manual'))
          : samlTeams !== undefined && samlTeams.length > 0
            ? [
                { type: 'user' as const, origin: USER_SCOPE_ORIGIN, createdAt },
                ...samlTeams.map(teamScope('saml')),
              ]
            : undefined;
      return factories.tokens.tokens.build({
        uid: user.id,
        ...(team === undefined ? {} : { teamId: team.id }),
        ...(scopes === undefined ? {} : { scopes }),
        ...(project === undefined ? {} : { projectId: project.id }),
        ...(projectScope === undefined ? {} : { projectScope }),
      });
    },
    async dpopToken({ user, key }) {
      const owner = await seed.user({ team: { slug: teamSlug('cli-app') } });
      await factories.oauth2.apps.build({
        id: VERCEL_CLI_CLIENT_ID,
        teamId: owner.defaultTeam.id,
        slug: 'vercel-cli',
        name: 'Vercel CLI',
        scopes: ['openid', 'offline_access'],
        clientAuthenticationMethods: { none: true },
        grantTypes: { device_code: true, refresh_token: true },
      });
      const { accessToken, expiresAt } =
        await factories.oauth2.dpopTokens.build({
          userId: user.id,
          jwk: { kty: 'EC', crv: 'P-256', x: key.x, y: key.y },
        });
      return { token: accessToken, expiresAt };
    },
    async login<
      const Teams extends readonly LoginTeamOptions[] = readonly [],
      const Project extends LoginProjectOption | undefined = undefined,
    >(
      loginOptions: LoginOptions<Teams, Project> = {}
    ): Promise<Login<Teams, Project>> {
      const extra: readonly LoginTeamOptions[] = loginOptions.teams ?? [];
      for (const [index, each] of extra.entries()) {
        if (each.samlScope === true && each.saml !== true) {
          throw new TypeError(
            `seed.login: teams[${index}] asks for samlScope without saml: true`
          );
        }
      }
      const user = await seed.user(
        loginOptions.team === undefined ? {} : { team: loginOptions.team }
      );
      const teams: SeededTeam[] = [];
      for (const each of extra) {
        teams.push(
          await seed.team({
            owner: user,
            slug: teamSlug(each.prefix ?? 'team'),
            ...(each.saml === true ? { saml: true } : {}),
          })
        );
      }
      const project =
        loginOptions.project === undefined
          ? undefined
          : await seed.project({
              ...(loginOptions.project === true ? {} : loginOptions.project),
              team: user.defaultTeam,
            });
      const samlTeams = teams.filter(
        (_, index) => extra[index]?.samlScope === true
      );
      const token = await seed.token({
        user,
        ...((loginOptions.token ?? 'team') === 'team'
          ? { team: user.defaultTeam }
          : {}),
        ...(samlTeams.length === 0 ? {} : { samlTeams }),
      });
      const login = {
        user,
        team: user.defaultTeam,
        token,
        teams,
        ...(project === undefined ? {} : { project }),
      };
      // The tuple and the project's presence follow the options, which the code above honors entry by entry.
      return login as unknown as Login<Teams, Project>;
    },
  };
  return seed;
}

/** The env var policies of `policies` that are given, for the `teams` factory's input. */
function teamPolicies(policies: TeamPolicies): TeamPolicies {
  const {
    sensitiveEnvironmentVariablePolicy,
    disjunctiveProductionSecretPolicy,
  } = policies;
  return {
    ...(sensitiveEnvironmentVariablePolicy === undefined
      ? {}
      : { sensitiveEnvironmentVariablePolicy }),
    ...(disjunctiveProductionSecretPolicy === undefined
      ? {}
      : { disjunctiveProductionSecretPolicy }),
  };
}

/** The `users` factory input for `fields`, leaving out each one not given. */
function userFields(
  fields: SeedUserFields
): FactoryInput<typeof definitions.users> {
  return {
    ...(fields.username === undefined ? {} : { username: fields.username }),
    ...(fields.name === undefined ? {} : { name: fields.name }),
    ...(fields.email === undefined ? {} : { email: fields.email }),
  };
}

/**
 * When a member joined, as both fields the `teams` factory's default member has. `GET /v2/teams/:teamId/members`
 * pages by `createdAt`, so each member of a team gets its own.
 */
function joinedAt(time: number): {
  readonly created: number;
  readonly createdAt: number;
} {
  return { created: time, createdAt: time };
}

/** The `origin` of the user scope the `tokens/tokens` factory gives a token by default. */
const USER_SCOPE_ORIGIN = 'email';

/** The Vercel CLI's OAuth client id (`VERCEL_CLI_CLIENT_ID`, src/util/oauth.ts in internals/cli-core). */
export const VERCEL_CLI_CLIENT_ID = 'cl_HYyOPBNtFMfHhaUn9L4QPfTZz6TP47bp';

/** The SAML configuration of a SAML-enforced team: enforced, with an active Okta connection. */
function enforcedSaml(
  connectedAt: number
): NonNullable<FactoryInput<typeof definitions.teams>['saml']> {
  return {
    enforced: true,
    connection: {
      id: `scim_${hex(12)}`,
      type: 'OktaSAML',
      state: 'active',
      connectedAt,
    },
  };
}

function teamSlug(prefix: string): string {
  return `${prefix}-${hex(4)}`;
}

function hex(bytes: number): string {
  return randomBytes(bytes).toString('hex');
}
