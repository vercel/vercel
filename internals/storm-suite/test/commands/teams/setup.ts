import { randomUUID } from 'node:crypto';
import type { ContainerProxy } from '#storm/testserver-sdk';
import type { Api } from '../../../src/api.ts';
import { jsonBody } from '../../../src/requests.ts';
import type { Factories } from '../../../src/seed/factories.ts';
import type {
  ProxyRequestRecord,
  SeededTeam,
  SeededUser,
  Seeder,
} from '../../../src/test.ts';

// Setup for the `vercel teams` tests.

/** A team member as `GET /v2/teams/:teamId/members` returns it. */
export interface ApiMember {
  uid: string;
  email?: string;
  username?: string;
  role?: string;
  confirmed?: boolean;
}

/** The team's members, read through the API as the current login. */
export async function teamMembers(
  api: Api,
  teamId: string
): Promise<ApiMember[]> {
  const { members } = await api<{ members: ApiMember[] }>(
    `/v2/teams/${teamId}/members?limit=100&teamId=${teamId}`
  );
  return members;
}

/** The members' uids, sorted. */
export async function memberUids(api: Api, teamId: string): Promise<string[]> {
  return (await teamMembers(api, teamId)).map(m => m.uid).sort();
}

/**
 * Seed a Pro team that `owner` owns, with `members` confirmed, and `billing`
 * merged into its billing. `seed.team` can't set an invoice recipient
 * (`billing.email`) or another plan, so this builds the team through the
 * `teams` factory, as `seed.team` does.
 */
export async function seedTeamWithBilling(
  factories: Factories,
  {
    owner,
    members = [],
    billing,
  }: {
    owner: { id: string };
    members?: readonly { id: string }[];
    billing: {
      plan?: 'pro' | 'hobby' | 'enterprise' | null;
      period?: string | null;
      email?: string;
    };
  }
): Promise<SeededTeam> {
  const slug = `billing-${randomUUID().slice(0, 8)}`;
  const now = Date.now();
  return factories.teams.build({
    slug,
    name: slug,
    creatorId: owner.id,
    members: [
      {
        uid: owner.id,
        role: 'OWNER',
        confirmed: true,
        created: now,
        createdAt: now,
      },
      ...members.map((member, i) => ({
        uid: member.id,
        role: 'MEMBER' as const,
        confirmed: true,
        created: now + i + 1,
        createdAt: now + i + 1,
      })),
    ],
    billing: { plan: 'pro', period: 'monthly', ...billing },
  });
}

/** The run's requests to `path`, a regular expression over the path. */
export function requestsTo(
  r: { requests: readonly ProxyRequestRecord[] },
  method: string,
  path: RegExp
): ProxyRequestRecord[] {
  return r.requests.filter(req => req.method === method && path.test(req.path));
}

/** The JSON body of the run's last response to `method` `path`. */
export function lastResponse<T>(
  r: { requests: readonly ProxyRequestRecord[] },
  method: string,
  path: RegExp
): T {
  const req = requestsTo(r, method, path).at(-1);
  if (!req) throw new Error(`no ${method} ${path} request`);
  return jsonBody(req.responseBody) as T;
}

/**
 * Testserver can't create a team: `POST /teams` fails with a 500 (api-teams
 * logs "Could not find aws account ids"). This seeds a team with `slug` that
 * `owner` owns, and answers the run's `POST /teams` with it through a fault
 * rule, as vercel/api answers a created team. The CLI's later requests, such
 * as `PATCH /teams/:id`, then reach that real team.
 */
export async function answerCreate(
  seed: Seeder,
  proxy: ContainerProxy,
  owner: SeededUser,
  slug: string
): Promise<SeededTeam> {
  const team = await seed.team({ owner, slug });
  proxy.fault({
    method: 'POST',
    path: '/teams',
    action: 'respond',
    response: {
      status: 200,
      body: { id: team.id, slug, name: slug, creatorId: owner.id },
    },
  });
  return team;
}

/** A team display name `vercel teams create` accepts. */
export function teamDisplayName(): string {
  return `Acme ${randomUUID().slice(0, 8)}`;
}
