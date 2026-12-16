import type Client from '../../util/client';
import output from '../../output-manager';
import type {
  Project,
  ProjectLinked,
  ProjectProtectionBypass,
} from '@vercel-internals/types';
import chalk from 'chalk';
import sleep from '../../util/sleep';
import fetch, { type Response } from '../../util/fetch';
import { getCommandNamePlain } from '../../util/pkg-name';

// A new bypass secret does not work at once. These values set how long the
// CLI waits for it: about 12 seconds in total.
const BYPASS_READY_DELAYS_MS = [250, 500, 1000, 2000, 2000, 2000, 2000, 2000];
const BYPASS_READY_TIMEOUT_MS = 12_000;
const BYPASS_READY_REQUEST_TIMEOUT_MS = 3_000;
// The JSON protection response of the proxy is less than 1 KB. A larger
// body is not that response, so the CLI stops the read at this size.
const PROTECTION_BODY_MAX_BYTES = 16 * 1024;

async function createDeploymentProtectionToken(
  client: Client,
  projectId: string,
  orgId: string
): Promise<string> {
  if (!client.authConfig.token) {
    output.debug(
      'No auth token available, skipping deployment protection token'
    );
    throw new Error(
      'Authentication required to create protection bypass token'
    );
  }

  try {
    const response = await client.fetch<{
      protectionBypass: ProjectProtectionBypass;
    }>(`/v1/projects/${projectId}/protection-bypass`, {
      method: 'PATCH',
      body: '{}',
      headers: {
        'Content-Type': 'application/json',
      },
      accountId: orgId,
    });
    const { protectionBypass } = response;

    const token = getAutomationBypassToken(protectionBypass);

    output.log(
      `Added a Protection Bypass for Automation secret to project ${chalk.bold(projectId)}. It stays on the project until you revoke it.`
    );
    output.print(
      `  To revoke it, open Deployment Protection in the project settings, or run:\n` +
        `    ${getCommandNamePlain(`project protection disable ${projectId} --protection-bypass --protection-bypass-secret <secret>`)}\n\n`
    );

    return token;
  } catch (error) {
    output.debug(
      `Failed to generate deployment protection bypass token: ${error}`
    );

    output.note(
      'To bypass deployment protection, create a "Protection Bypass for Automation" secret in your project settings:'
    );
    output.log(`  1. Visit ${chalk.cyan('https://vercel.com/dashboard')}`);
    output.log(`  2. Go to your project settings → Deployment Protection`);
    output.log(`  3. Generate a "Protection Bypass for Automation" secret`);
    output.log(
      `  4. Use it with ${chalk.cyan(
        '--protection-bypass'
      )} option or set ${chalk.cyan('VERCEL_AUTOMATION_BYPASS_SECRET')} env var`
    );
    output.log('');

    throw new Error('Failed to create deployment protection bypass token');
  }
}

export function getAutomationBypassToken(
  protectionBypass: Project['protectionBypass']
): string {
  if (!protectionBypass) {
    throw new Error('No protection bypass tokens found');
  }

  const token = Object.keys(protectionBypass).find(
    key => protectionBypass[key].scope === 'automation-bypass'
  );

  if (!token) {
    throw new Error(
      'No automation bypass token found in protection bypass settings'
    );
  }

  return token;
}

export async function getOrCreateDeploymentProtectionToken(
  client: Client,
  { project, org }: ProjectLinked,
  {
    createIfMissing = true,
    readinessUrl,
  }: {
    createIfMissing?: boolean;
    /**
     * A URL on the deployment. If the CLI creates a new secret, it waits until
     * the secret gets past Deployment Protection on this URL's origin.
     */
    readinessUrl?: string;
  } = {}
): Promise<string | null> {
  if (process.env.VERCEL_AUTOMATION_BYPASS_SECRET) {
    output.debug('Using protection bypass secret from environment variable');
    return process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  }

  if (
    project.protectionBypass &&
    Object.values(project.protectionBypass).length
  ) {
    let protectionBypass: string;
    try {
      protectionBypass = getAutomationBypassToken(project.protectionBypass);
    } catch (error) {
      if (!createIfMissing) {
        output.debug(
          `No existing automation bypass token found for project ${project.id}`
        );
        return null;
      }
      throw error;
    }
    if (protectionBypass) {
      output.debug(
        'Using existing protection bypass token from project settings'
      );
      return protectionBypass;
    }
  }

  if (!createIfMissing) {
    output.debug(
      `Not creating an automation bypass token for project ${project.id}`
    );
    return null;
  }

  const token = await createDeploymentProtectionToken(
    client,
    project.id,
    org.id
  );

  if (!readinessUrl) {
    // Callers without a URL keep the fixed wait.
    await sleep(1000);
    return token;
  }

  const ready = await waitForProtectionBypass(readinessUrl, token);
  if (!ready) {
    output.warning(
      'The new bypass secret is not active yet, so this request can return the Deployment Protection page. If it does, run the command again in a few seconds.'
    );
  }
  return token;
}

/**
 * Waits until a new bypass secret gets past Deployment Protection. It sends
 * GET requests to the root of the deployment, with a short backoff. It never
 * sends the request of the user, and it never creates the secret again.
 *
 * Returns `false` only if the deployment still returned its protection
 * response when the wait ended. If a check request fails, it stops the wait
 * and returns `true`, because the request of the user will show the failure.
 */
export async function waitForProtectionBypass(
  url: string,
  token: string
): Promise<boolean> {
  const origin = new URL(url).origin;
  const deadline = Date.now() + BYPASS_READY_TIMEOUT_MS;

  output.spinner('Waiting for the new bypass secret to become active…');
  try {
    for (let attempt = 0; ; attempt++) {
      const remaining = deadline - Date.now();
      let protectedResponse: boolean;
      try {
        protectedResponse = await isProtected(
          origin,
          token,
          Math.max(1, Math.min(BYPASS_READY_REQUEST_TIMEOUT_MS, remaining))
        );
      } catch (err) {
        output.debug(`Could not check the new bypass secret: ${err}`);
        return true;
      }
      if (!protectedResponse) {
        output.debug(`The new bypass secret works after ${attempt + 1} checks`);
        return true;
      }

      const delay = BYPASS_READY_DELAYS_MS[attempt];
      if (delay === undefined || Date.now() + delay >= deadline) {
        output.debug(
          `The new bypass secret did not work after ${attempt + 1} checks`
        );
        return false;
      }
      await sleep(delay);
    }
  } finally {
    output.stopSpinner();
  }
}

/**
 * Sends one GET request and tells if Deployment Protection blocked it. The
 * `Accept` header makes the proxy send its JSON protection response, which is
 * different from a 401 from the app. Redirects are not followed, so the secret
 * goes only to the deployment origin. Without `token`, the request has no
 * credentials.
 */
export async function isProtected(
  origin: string,
  token: string | undefined,
  timeoutMs: number
): Promise<boolean> {
  const res = await fetch(`${origin}/`, {
    headers: {
      accept: 'application/json',
      ...(token ? { 'x-vercel-protection-bypass': token } : {}),
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  try {
    return await isProtectionResponse(res, origin);
  } finally {
    await res.body?.cancel().catch(() => {});
  }
}

async function isProtectionResponse(
  res: Response,
  origin: string
): Promise<boolean> {
  const location = res.headers.get('location');
  if (res.status >= 300 && res.status < 400 && location) {
    // Without the JSON response, the proxy can redirect to the login page.
    const target = new URL(location, origin);
    return target.host === 'vercel.com' && target.pathname === '/sso-api';
  }

  const contentType = res.headers.get('content-type') ?? '';
  if (res.status !== 401 || !contentType.includes('application/json')) {
    return false;
  }

  try {
    const text = await readBodyUpTo(res, PROTECTION_BODY_MAX_BYTES);
    if (text === null) {
      return false;
    }
    return JSON.parse(text)?.error?.message === 'Protected deployment';
  } catch {
    return false;
  }
}

/**
 * Reads the response body as text. Returns `null` if the body is larger than
 * `maxBytes`, so a large response from the deployment cannot fill memory.
 */
async function readBodyUpTo(
  res: Response,
  maxBytes: number
): Promise<string | null> {
  const reader = res.body?.getReader();
  if (!reader) {
    return '';
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}
