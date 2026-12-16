import { getVercelOidcToken } from '@vercel/oidc';
import { decodeBase64Url } from './decode-base64-url.js';
import { z } from 'zod';
import {
  cachedGenerateCredentials,
  shouldPromptForCredentials,
} from './dev-credentials.js';

export interface Credentials {
  token: string;
  projectId: string;
  teamId: string;
}

export interface ResolvedCredentials extends Credentials {
  oidc?: {
    expiresAt: number | undefined;
    refresh: (expirationBufferMs: number) => Promise<{
      token: string;
      expiresAt: number | undefined;
    }>;
  };
}

const OIDC_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const OIDC_PROJECT_SELECTOR_PATTERN = /^[A-Za-z0-9._-]+$/;

export class LocalOidcContextError extends Error {
  name = 'LocalOidcContextError';
  constructor(cause: unknown) {
    const message = [
      'Could not get credentials from OIDC context.',
      'Please link your Vercel project using `npx vercel link`.',
      'Then, pull an initial OIDC token with `npx vercel env pull`',
      'and retry.',
      '╰▶ Make sure you are loading `.env.local` correctly, or passing $VERCEL_OIDC_TOKEN directly.',
    ].join('\n');
    super(message, { cause });
  }
}

export class VercelOidcContextError extends Error {
  name = 'VercelOidcContextError';
  constructor(cause: unknown) {
    const message = [
      'Could not get credentials from OIDC context.',
      'Please make sure OIDC is set up for your project',
      '╰▶ Docs: https://vercel.com/docs/oidc',
    ].join('\n');
    super(message, { cause });
  }
}

async function getVercelToken(opts: {
  teamId?: string;
  projectId?: string;
}): Promise<ResolvedCredentials> {
  try {
    const token = await getVercelOidcToken({
      team: opts.teamId,
      project: opts.projectId,
    });
    const {
      owner_id: teamId,
      project_id: projectId,
      exp,
    } = readOidcClaims(token);
    return {
      token,
      teamId,
      projectId,
      oidc: {
        expiresAt: expirationTimeMs(exp),
        refresh: async expirationBufferMs => {
          const token = await getVercelOidcToken({
            team: teamId,
            project: projectId,
            expirationBufferMs,
          });
          const claims = readOidcClaims(token);
          if (claims.owner_id !== teamId || claims.project_id !== projectId) {
            throw new Error(
              'Refreshed Vercel OIDC token has a different scope'
            );
          }
          return { token, expiresAt: expirationTimeMs(claims.exp) };
        },
      },
    };
  } catch (error) {
    if (!shouldPromptForCredentials()) {
      if (process.env.VERCEL_URL) {
        throw new VercelOidcContextError(error);
      } else {
        throw new LocalOidcContextError(error);
      }
    }
    return await cachedGenerateCredentials(opts);
  }
}

export async function getCredentials(
  params?: unknown
): Promise<ResolvedCredentials> {
  const credentials = getCredentialsFromParams(params ?? {});
  if (credentials) {
    return credentials;
  }

  const scope = params && typeof params === 'object' ? params : {};
  return getVercelToken({
    teamId: readOidcSelector(
      'teamId',
      'teamId' in scope ? scope.teamId : undefined
    ),
    projectId: readOidcSelector(
      'projectId',
      'projectId' in scope ? scope.projectId : undefined
    ),
  });
}

function readOidcSelector(name: 'teamId' | 'projectId', value: unknown) {
  if (value === undefined) return undefined;
  const pattern =
    name === 'projectId' ? OIDC_PROJECT_SELECTOR_PATTERN : OIDC_ID_PATTERN;
  if (
    typeof value !== 'string' ||
    !pattern.test(value) ||
    value === '.' ||
    value === '..'
  ) {
    throw new Error(`Invalid ${name}: expected a Vercel ID or slug`);
  }
  return value;
}

function getCredentialsFromParams(params: unknown): Credentials | null {
  if (
    !params ||
    typeof params !== 'object' ||
    !('token' in params) ||
    params.token === undefined
  ) {
    return null;
  }

  const missing = [
    'token' in params && typeof params.token === 'string' ? null : 'token',
    'teamId' in params && typeof params.teamId === 'string' ? null : 'teamId',
    'projectId' in params && typeof params.projectId === 'string'
      ? null
      : 'projectId',
  ].filter(value => value !== null);

  if (missing.length === 0) {
    return {
      token: (params as any).token,
      projectId: (params as any).projectId,
      teamId: (params as any).teamId,
    };
  }

  throw new Error(
    `Missing credentials parameters to access the Vercel API: ${missing.join(', ')}`
  );
}

const oidcClaimsSchema = z.object({
  exp: z.number().optional().describe('Expiry timestamp (seconds since epoch)'),
  owner_id: z.string().regex(OIDC_ID_PATTERN),
  project_id: z.string().regex(OIDC_ID_PATTERN),
});

function expirationTimeMs(exp: number | undefined): number | undefined {
  return exp === undefined ? undefined : exp * 1000;
}

function readOidcClaims(token: string) {
  try {
    return oidcClaimsSchema.parse(decodeBase64Url(token.split('.')[1]));
  } catch (error) {
    throw new Error(
      `Invalid Vercel OIDC token: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}
