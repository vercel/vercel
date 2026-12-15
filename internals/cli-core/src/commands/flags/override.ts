import { loadEnvConfig } from '@next/env';
import { base64url, decodeJwt, EncryptJWT, jwtDecrypt } from 'jose';
import ms from 'ms';
import type { JSONObject } from '@vercel-internals/types';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { getCommandName } from '../../util/pkg-name';
import { formatProject } from '../../util/projects/format-project';
import output from '../../output-manager';
import { overrideSubcommand } from './command';
import { getLinkedFlagsProject, getProjectNameFromFlags } from './project';

export default async function override(
  client: Client,
  argv: string[]
): Promise<number> {
  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(overrideSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const { args, flags } = parsedArgs;
  const decryptToken = flags['--decrypt'] as string | undefined;

  if (decryptToken) {
    return handleDecrypt(client, decryptToken);
  }

  return handleEncrypt(client, args, flags);
}

async function handleEncrypt(
  client: Client,
  args: string[],
  flags: Record<string, unknown>
): Promise<number> {
  const expiration = flags['--expiration'] as string | undefined;
  const environment = flags['--environment'] as string | undefined;
  const projectName = getProjectNameFromFlags(flags);

  if (args.length === 0) {
    output.error(
      'Please provide at least one flag override as flag=value.\n' +
        'Example: vercel flags override my-flag=true'
    );
    return 2;
  }

  const overrides: Record<string, unknown> = {};
  for (const arg of args) {
    const eqIndex = arg.indexOf('=');
    if (eqIndex === -1) {
      output.error(`Invalid override format: "${arg}". Expected flag=value.`);
      return 1;
    }
    const key = arg.slice(0, eqIndex);
    const rawValue = arg.slice(eqIndex + 1);
    overrides[key] = parseValue(rawValue);
  }

  // A local FLAGS_SECRET belongs to one project and environment, so Vercel
  // signs whenever either is named.
  const secret = environment || projectName ? undefined : resolveSecret(client);

  try {
    if (secret) {
      const lifetime = expiration ?? '1y';
      const encrypted = await encryptOverrides(overrides, secret, lifetime);
      output.log(
        `Encrypted the overrides with the local FLAGS_SECRET, valid for ${lifetime}`
      );
      client.stdout.write(encrypted + '\n');
      return 0;
    }
    return await handleSign(client, overrides, {
      projectName,
      environment: environment ?? 'development',
      expiration,
    });
  } catch (err) {
    output.stopSpinner();
    printError(err);
    return 1;
  }
}

/**
 * Asks Vercel to sign the overrides. The Flags SDK accepts the token for the
 * environment it was signed for, with or without a FLAGS_SECRET.
 */
async function handleSign(
  client: Client,
  overrides: Record<string, unknown>,
  options: { projectName?: string; environment: string; expiration?: string }
): Promise<number> {
  const { projectName, environment, expiration } = options;

  let ttl: number | undefined;
  if (expiration !== undefined) {
    const milliseconds = ms(expiration);
    if (!milliseconds || milliseconds < 0) {
      output.error(
        `Invalid expiration "${expiration}". Use a duration such as 30m, 12h or 1d.`
      );
      return 1;
    }
    ttl = Math.floor(milliseconds / 1000);
  }

  const link = await getLinkedFlagsProject(client, projectName);
  if (link.status === 'error') {
    return link.exitCode;
  } else if (link.status === 'not_linked') {
    output.error(
      `FLAGS_SECRET not found and your codebase isn't linked to a project on Vercel. Set FLAGS_SECRET, pass --project <name>, or run ${getCommandName('link')} to link it.`
    );
    return 1;
  }

  client.config.currentTeam =
    link.org.type === 'team' ? link.org.id : undefined;

  const { project, org } = link;
  const target = `${environment} of ${formatProject(org.slug, project.name)}`;

  output.spinner(`Signing overrides for ${target}`);
  const { token, expiresIn } = await client.fetch<{
    token: string;
    expiresIn: number;
  }>(
    `/v1/projects/${encodeURIComponent(project.id)}/feature-flags/overrides/sign`,
    {
      method: 'POST',
      body: {
        overrides,
        environment,
        ...(ttl !== undefined && { ttl }),
      } as JSONObject,
    }
  );
  output.stopSpinner();

  output.log(
    `Vercel signed the overrides for ${target}, valid for ${ms(expiresIn * 1000, { long: true })}`
  );
  client.stdout.write(token + '\n');
  return 0;
}

async function handleDecrypt(client: Client, token: string): Promise<number> {
  // A token signed by Vercel is a JWS, which is readable without the secret
  const signed = token.split('.').length === 3;
  const secret = signed ? undefined : resolveSecret(client);
  if (!signed && !secret) {
    output.error(
      'FLAGS_SECRET not found. Set it in the environment, .env.local, or .env file.'
    );
    return 1;
  }

  try {
    const overrides = secret
      ? await decryptOverrides(token, secret)
      : decodeSignedOverrides(token);
    if (overrides === undefined) {
      output.error('Invalid token: not a valid flag overrides token.');
      return 2;
    }
    client.stdout.write(JSON.stringify(overrides, null, 2) + '\n');
    return 0;
  } catch (err) {
    printError(err);
    return 1;
  }
}

function parseValue(raw: string): unknown {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  const num = Number(raw);
  if (!Number.isNaN(num) && raw.trim() !== '') return num;
  return raw;
}

/**
 * Reads FLAGS_SECRET from the environment and `.env*` files. `loadEnvConfig`
 * writes the files into `process.env`, so it is restored afterwards to keep
 * repository-controlled values (e.g. LD_PRELOAD) out of spawned processes.
 */
function resolveSecret(client: Client): string | undefined {
  const originalEnv = { ...process.env };
  try {
    return loadEnvConfig(client.cwd, true).combinedEnv.FLAGS_SECRET;
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
  }
}

async function encryptOverrides(
  overrides: Record<string, unknown>,
  secret: string,
  expirationTime: string
): Promise<string> {
  const encodedSecret = base64url.decode(secret);
  if (encodedSecret.length !== 32) {
    throw new Error(
      'Invalid FLAGS_SECRET: must be a 256-bit base64url-encoded key (32 bytes).'
    );
  }
  return new EncryptJWT({ o: overrides, pur: 'overrides' })
    .setExpirationTime(expirationTime)
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .encrypt(encodedSecret);
}

async function decryptOverrides(
  encryptedData: string,
  secret: string
): Promise<Record<string, unknown> | undefined> {
  const encodedSecret = base64url.decode(secret);
  if (encodedSecret.length !== 32) {
    throw new Error(
      'Invalid FLAGS_SECRET: must be a 256-bit base64url-encoded key (32 bytes).'
    );
  }
  const { payload } = await jwtDecrypt(encryptedData, encodedSecret);
  if (payload.pur !== 'overrides' || !payload.o) {
    return undefined;
  }
  return payload.o as Record<string, unknown>;
}

/** Reads the overrides of a token signed by Vercel, without verifying it. */
function decodeSignedOverrides(
  token: string
): Record<string, unknown> | undefined {
  const payload = decodeJwt(token);
  if (payload.pur !== 'flag-overrides' || !payload.overrides) {
    return undefined;
  }
  return payload.overrides as Record<string, unknown>;
}
