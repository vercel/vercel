import { z } from 'zod';
import { fetchApi } from './api.js';
import { NotOk } from './error.js';
import { readLinkedProject } from './linked-project.js';

const UserSchema = z.object({
  user: z.object({
    defaultTeamId: z.string().nullable(),
    username: z.string(),
  }),
});

const TeamSchema = z.object({
  id: z.string(),
  slug: z.string(),
  updatedAt: z.number().optional(),
  membership: z.object({
    role: z.string(),
  }),
  billing: z.object({
    plan: z.string(),
  }),
});

const TeamsSchema = z.object({
  teams: z.array(z.unknown()).transform(entries =>
    entries.flatMap(entry => {
      const parsed = TeamSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    })
  ),
  pagination: z.object({
    count: z.number(),
    next: z.number().nullable(),
  }),
});

// Use the same default project as Sandbox so it can mount these drives.
const DEFAULT_PROJECT_NAME = 'vercel-sandbox-default-project';

function isSkippableTeamError(error: unknown): boolean {
  return (
    error instanceof NotOk &&
    (error.response.statusCode === 402 || error.response.statusCode === 403)
  );
}

export async function inferScope(opts: {
  token: string;
  teamId?: string;
  cwd?: string;
}): Promise<{
  projectId: string;
  teamId: string;
  created: boolean;
}> {
  const linkedProject = await readLinkedProject(opts.cwd ?? process.cwd());
  if (linkedProject) {
    return { ...linkedProject, created: false };
  }

  if (opts.teamId) {
    return tryTeam(opts.token, opts.teamId);
  }

  const userData = await fetchApi({
    token: opts.token,
    endpoint: '/v2/user',
  }).then(UserSchema.parse);
  const { defaultTeamId, username } = userData.user;

  if (defaultTeamId) {
    try {
      return await tryTeam(opts.token, defaultTeamId);
    } catch (error) {
      if (!isSkippableTeamError(error)) throw error;
    }
  }

  let next: number | null = null;
  do {
    const endpoint: string =
      next === null ? '/v2/teams?limit=20' : `/v2/teams?limit=20&until=${next}`;
    const page = await fetchApi({ token: opts.token, endpoint }).then(
      TeamsSchema.parse
    );

    next = page.pagination.next;

    const hobbyOwnerTeams = page.teams.filter(
      t => t.membership.role === 'OWNER' && t.billing.plan === 'hobby'
    );
    if (hobbyOwnerTeams.length === 0) {
      continue;
    }

    const bestHobbyTeam =
      hobbyOwnerTeams.find(t => t.slug === username) ??
      hobbyOwnerTeams.sort(
        (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
      )[0];

    if (bestHobbyTeam && bestHobbyTeam.id !== defaultTeamId) {
      try {
        return await tryTeam(opts.token, bestHobbyTeam.id);
      } catch (error) {
        if (!isSkippableTeamError(error)) throw error;
      }
    }
  } while (next !== null);

  try {
    return await tryTeam(opts.token, username);
  } catch (error) {
    if (!isSkippableTeamError(error)) throw error;
  }

  throw new NotOk({
    statusCode: 403,
    responseText: `Authenticated as "${username}" but none of the available teams allow sandbox creation.`,
  });
}

async function tryTeam(
  token: string,
  teamId: string
): Promise<{ projectId: string; teamId: string; created: boolean }> {
  const teamParam = teamId.startsWith('team_')
    ? `teamId=${encodeURIComponent(teamId)}`
    : `slug=${encodeURIComponent(teamId)}`;

  let created = false;
  try {
    await fetchApi({
      token,
      endpoint: `/v2/projects/${encodeURIComponent(DEFAULT_PROJECT_NAME)}?${teamParam}`,
    });
  } catch (error) {
    if (!(error instanceof NotOk) || error.response.statusCode !== 404) {
      throw error;
    }

    await fetchApi({
      token,
      endpoint: `/v11/projects?${teamParam}`,
      method: 'POST',
      body: JSON.stringify({
        name: DEFAULT_PROJECT_NAME,
      }),
    });
    created = true;
  }

  return { projectId: DEFAULT_PROJECT_NAME, teamId, created };
}
