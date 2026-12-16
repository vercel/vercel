import { randomBytes } from 'crypto';
import { join } from 'path';
import { lstat, mkdirp, readFile, rename, unlink, writeFile } from 'fs-extra';
import ciInfo from 'ci-info';
import { getPlatformEnv } from '@vercel/build-utils';
import { errorToString, isErrnoException } from '@vercel/error-utils';
import type { Project, ProjectLinked } from '@vercel-internals/types';
import type Client from '../client';
import output from '../../output-manager';
import { getCommandName } from '../pkg-name';
import {
  getLinkFromDir,
  getVercelDirectory,
  VERCEL_DIR,
} from '../projects/link';
import { getRepoLink } from '../link/repo';
import { addToGitIgnore } from '../link/add-to-gitignore';
import { trackCreatedId } from '../telemetry/created-id';

export const VERCEL_DIR_ANONYMOUS = 'anonymous.json';

export interface AnonymousState {
  projectId: string;
  token: string;
  claimUrl: string;
  expiresAt: number;
}

export class UnsafeAnonymousStateError extends Error {
  constructor(path: string) {
    super(`Refusing to use ${path} because it is a symbolic link.`);
    this.name = 'UnsafeAnonymousStateError';
  }
}

function anonymousStatePath(cwd: string) {
  return join(cwd, VERCEL_DIR, VERCEL_DIR_ANONYMOUS);
}

async function lstatOrNull(path: string) {
  try {
    return await lstat(path);
  } catch (err: unknown) {
    if (isErrnoException(err) && err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

// The state file holds a credential, and the checkout decides what lives at
// its path. Never follow a symlink at `.vercel` or `anonymous.json`, so the
// CLI can't be steered into reading, writing, or deleting another file.
async function assertNotSymlink(path: string) {
  const stat = await lstatOrNull(path);
  if (stat?.isSymbolicLink()) {
    throw new UnsafeAnonymousStateError(path);
  }
  return stat;
}

export async function readAnonymousState(
  cwd: string
): Promise<AnonymousState | null> {
  const dirStat = await assertNotSymlink(join(cwd, VERCEL_DIR));
  if (!dirStat?.isDirectory()) {
    return null;
  }
  const path = anonymousStatePath(cwd);
  const fileStat = await assertNotSymlink(path);
  if (!fileStat?.isFile()) {
    return null;
  }
  try {
    const state = JSON.parse(await readFile(path, 'utf8'));
    if (
      typeof state?.projectId === 'string' &&
      typeof state.token === 'string' &&
      typeof state.claimUrl === 'string' &&
      typeof state.expiresAt === 'number'
    ) {
      return state;
    }
  } catch (_error) {}
  return null;
}

export async function writeAnonymousState(cwd: string, state: AnonymousState) {
  const dir = join(cwd, VERCEL_DIR);
  await assertNotSymlink(dir);
  await mkdirp(dir);
  if (!(await assertNotSymlink(dir))?.isDirectory()) {
    throw new Error(`${dir} is not a directory.`);
  }
  // Write a fresh owner-only file exclusively, then rename it into place.
  // `rename` replaces a symlink at the destination instead of following it.
  const path = anonymousStatePath(cwd);
  const tmpPath = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    await writeFile(tmpPath, `${JSON.stringify(state, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
    await rename(tmpPath, path);
  } catch (err: unknown) {
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
  await addToGitIgnore(cwd);
}

export async function clearAnonymousState(cwd: string) {
  const dirStat = await lstatOrNull(join(cwd, VERCEL_DIR));
  if (!dirStat?.isDirectory()) {
    return;
  }
  const path = anonymousStatePath(cwd);
  const fileStat = await lstatOrNull(path);
  if (!fileStat || fileStat.isDirectory()) {
    return;
  }
  // Removes a symlink itself, never its target.
  await unlink(path);
}

export async function bootstrapAnonymousProject(
  client: Client
): Promise<AnonymousState> {
  const { projectId, token, claimUrl, expiresAt } =
    await client.fetch<AnonymousState>('/v1/anonymous/projects?surface=cli', {
      method: 'POST',
      body: {},
      useCurrentTeam: false,
      // Not idempotent: each attempt creates a project server-side.
      retry: { retries: 0 },
    });
  return { projectId, token, claimUrl, expiresAt };
}

export type AnonymousLink = ProjectLinked & {
  anonymous: true;
  expiresAt: number;
  claimUrl?: string;
};

export async function ensureAnonymousLink(
  client: Client,
  cwd: string,
  { requireExistingState = false, confirmed = true } = {}
): Promise<AnonymousLink | 'confirmation-required' | 'failed' | 'refused'> {
  // A link (real project intent) or a dry run with nothing to show falls back
  // to the standard "log in to deploy" flow. Expiry is different: it's the
  // conversion moment and gets its own explicit message.
  const linked =
    Boolean(getPlatformEnv('ORG_ID') && getPlatformEnv('PROJECT_ID')) ||
    Boolean(await getLinkFromDir(getVercelDirectory(cwd))) ||
    Boolean((await getRepoLink(client, cwd))?.repoConfig);
  if (linked) {
    return 'refused';
  }

  let state: AnonymousState | null;
  try {
    state = await readAnonymousState(cwd);
  } catch (err: unknown) {
    if (err instanceof UnsafeAnonymousStateError) {
      output.prettyError({ message: err.message });
      return 'failed';
    }
    throw err;
  }
  if (state && state.expiresAt <= Date.now()) {
    output.prettyError({
      message: `Your temporary deployment has expired. Run ${getCommandName('login')} to create an account and keep deploying this app.`,
    });
    return 'failed';
  }
  if (!state && requireExistingState) {
    return 'refused';
  }
  if (!confirmed && !state) {
    return 'confirmation-required';
  }
  if (!state) {
    try {
      state = await bootstrapAnonymousProject(client);
      trackCreatedId(client, 'project', state.projectId);
    } catch (err: unknown) {
      output.debug(`Anonymous bootstrap failed: ${errorToString(err)}`);
      return 'refused';
    }
    await writeAnonymousState(cwd, state);
    output.log('Not authenticated. Deploying anonymously.');
  }
  client.authConfig = { token: state.token, skipWrite: true };
  // The anonymous token is the sole authority; a stray VERCEL_TEAM_ID would be
  // appended to deploy requests and rejected as an inaccessible scope.
  delete process.env.VERCEL_TEAM_ID;
  return {
    status: 'linked',
    anonymous: true,
    expiresAt: state.expiresAt,
    // The claim URL is a credential. Keep it in the owner-only state file in CI.
    claimUrl: ciInfo.isCI ? undefined : state.claimUrl,
    org: { type: 'user', id: '', slug: 'anonymous' },
    project: { id: state.projectId, name: state.projectId } as Project,
  };
}
