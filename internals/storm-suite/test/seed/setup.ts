import type { Container } from '#storm/testserver-sdk';

// Setup for the factory layer's own Testserver tests (`src/seed/`). Ported
// from vercel-labs/cnc `libs/testserver-sdk/ts/test/support/testserver.ts`.

/** One team member as `GET /v2/teams/:teamId/members` reads it: its user id, role, and whether it is confirmed. */
export type ReadMember = readonly [
  uid: string,
  role: string,
  confirmed: boolean,
];

/** `GET path` in `container` as `token`, answering its status and parsed body. */
export async function readAs(
  container: Pick<Container, 'fetch'>,
  path: string,
  token: { readonly secretString: string }
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await container.fetch(path, {
    headers: { authorization: `Bearer ${token.secretString}` },
  });
  const text = await response.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = { text };
  }
  return { status: response.status, body };
}

/** `GET path`'s status in `container` as `token`. */
export async function statusAs(
  container: Pick<Container, 'fetch'>,
  path: string,
  token: { readonly secretString: string }
): Promise<number> {
  return (await readAs(container, path, token)).status;
}

/**
 * The members of team `teamId` as `GET /v2/teams/:teamId/members` reads them
 * with `token`, sorted by user id. The `teams` factory answers without the
 * members it stores, so a test reads them back here.
 */
export async function readTeamMembers(
  container: Pick<Container, 'fetch'>,
  teamId: string,
  token: { readonly secretString: string }
): Promise<readonly ReadMember[]> {
  const { status, body } = await readAs(
    container,
    `/v2/teams/${teamId}/members`,
    token
  );
  if (status !== 200) {
    throw new Error(
      `GET /v2/teams/${teamId}/members answered ${status}: ${JSON.stringify(body)}`
    );
  }
  const { members } = body as {
    members: { uid: string; role: string; confirmed: boolean }[];
  };
  return members
    .map((member): ReadMember => [member.uid, member.role, member.confirmed])
    .sort(([a], [b]) => a.localeCompare(b));
}

/** `members` sorted by user id, as `readTeamMembers` answers them. */
export function sortedMembers(
  members: readonly ReadMember[]
): readonly ReadMember[] {
  return [...members].sort(([a], [b]) => a.localeCompare(b));
}

/** A token response's `scopes`, which the `tokens/tokens` output leaves undeclared. */
export function scopesOf(token: {
  readonly [key: string]: unknown;
}): readonly Record<string, unknown>[] {
  return token['scopes'] as Record<string, unknown>[];
}
