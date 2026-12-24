import bytes from 'bytes';
import stripAnsi from 'strip-ansi';
import { errorToString } from '@vercel/error-utils';
import type { Org, Project } from '@vercel-internals/types';
import type Client from '../client';
import fetch, { type Response } from '../fetch';
import output from '../../output-manager';
import getProjectByIdOrName from '../projects/get-project-by-id-or-name';
import { isPublicSuffix } from '../domains/is-public-suffix';
import { ProjectNotFound } from '../errors-ts';
import {
  getOrCreateDeploymentProtectionToken,
  isProtected,
} from '../../commands/curl/bypass-token';

export interface DeploymentVerification {
  url: string;
  ok: boolean;
  statusCode: number | null;
  /** Response body size in bytes. */
  size: number | null;
  title: string | null;
  /**
   * Why the request failed. With a status code, why that response is not
   * the deployment's own, such as a redirect to the Vercel login page.
   */
  error: string | null;
}

/** The result for one path of `--verify-path`. */
export interface PathVerification extends DeploymentVerification {
  /** The path as it was passed to `--verify-path`. */
  path: string;
  /**
   * The response headers, without `set-cookie`. Null when the request
   * failed.
   */
  headers: Record<string, string> | null;
}

/**
 * The secret that the first protected path got, kept for the other paths.
 * Deployment Protection covers a deployment, not one path, so one check and
 * one read are enough.
 */
interface BypassSecretCache {
  secret?: string | null;
  /** `--verify-path` never creates a secret. It uses one that exists. */
  readOnly?: boolean;
}

interface VerifyDeploymentOptions {
  /** The deployment's project and owner, used to get past protection. */
  project?: Pick<Project, 'id' | 'accountId'>;
  org?: Org;
  /** Whether Deployment Protection covers `url`. */
  protectionEnabled: boolean;
  /**
   * The deployment's generated URL. The bypass secret goes only to this
   * origin, and only when it is on a domain that Vercel owns. `url` can be a
   * custom domain, and a party other than Vercel can serve a custom domain.
   */
  deploymentUrl?: string;
}

const TIMEOUT_MS = 30_000;
const PROTECTION_CHECK_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/**
 * Where Vercel Authentication sends a request that has no login. The page
 * behind it is a sign-in form with a 200, not the deployment.
 */
const LOGIN_PAGE = { host: 'vercel.com', pathname: '/sso-api' };
const LOGIN_REDIRECT_ERROR = 'The URL redirects to the Vercel login page.';
// `<title>` sits in `<head>`, so only the start of the page is searched.
const TITLE_SEARCH_LENGTH = 64 * 1024;
const TITLE_MAX_LENGTH = 200;
/** How many paths one deploy loads. They load one at a time. */
export const MAX_VERIFY_PATHS = 20;
// Only the origin of this URL is used: a path must not change it.
const PATH_BASE = 'https://deployment.invalid';

/**
 * Loads a ready deployment's URL and reports what came back. `url` gets no
 * credentials. When Deployment Protection covers `url` and it returns a 401
 * or 403, the deployment's generated URL is loaded with the project's
 * Protection Bypass for Automation secret, which is created when missing, as
 * `vercel curl` does. The secret is used only when Vercel owns the domain of
 * the generated URL, and after `url` and the generated URL each returned the
 * protection response of Vercel. Without that, the 401 or 403 is the result.
 *
 * A redirect to the Vercel login page is the same block, and the login page
 * is never loaded. Here the secret is only read: a project that has none
 * gets a failed result, and no secret is created.
 * Never throws: a failed request is a result with `ok: false`.
 */
export async function verifyDeployment(
  client: Client,
  url: string,
  options: VerifyDeploymentOptions
): Promise<DeploymentVerification> {
  return (await load(client, url, options)).verification;
}

/**
 * Loads each path of a ready deployment, one at a time, as
 * `verifyDeployment` loads its root. `baseUrl` and `deploymentUrl` are
 * origins, and each path is added to them. The result has one item for each
 * path, in the same order, with the response headers.
 */
export async function verifyDeploymentPaths(
  client: Client,
  baseUrl: string,
  paths: string[],
  options: VerifyDeploymentOptions
): Promise<PathVerification[]> {
  const cache: BypassSecretCache = { readOnly: true };
  const results: PathVerification[] = [];
  for (const path of paths) {
    const url = new URL(path, baseUrl);
    const deploymentUrl =
      options.deploymentUrl === undefined
        ? undefined
        : new URL(path, options.deploymentUrl);
    // `parseVerifyPaths` refuses such a path. This check keeps the secret on
    // the deployment if a caller passes a path that was not parsed.
    if (
      url.origin !== new URL(baseUrl).origin ||
      (deploymentUrl &&
        deploymentUrl.origin !== new URL(options.deploymentUrl!).origin)
    ) {
      results.push({
        path,
        url: url.href,
        ok: false,
        statusCode: null,
        size: null,
        title: null,
        error: 'The path names another host.',
        headers: null,
      });
      continue;
    }
    const { verification, headers } = await load(
      client,
      url.href,
      { ...options, deploymentUrl: deploymentUrl?.href },
      cache
    );
    results.push({ path, ...verification, headers });
  }
  return results;
}

/**
 * Reads the values of `--verify-path`. A path starts with one `/` and stays
 * on the deployment: it can't name another host. Repeated paths load once.
 */
export function parseVerifyPaths(
  values: string[]
): { paths: string[] } | { error: string } {
  const paths: string[] = [];
  const invalid: string[] = [];
  for (const value of values) {
    if (!isDeploymentPath(value)) {
      invalid.push(value);
    } else if (!paths.includes(value)) {
      paths.push(value);
    }
  }
  if (invalid.length > 0) {
    return {
      error: `Can't use --verify-path ${invalid.map(value => JSON.stringify(value)).join(', ')}. A path starts with one "/" and names a path of the deployment, such as /api/health.`,
    };
  }
  if (paths.length > MAX_VERIFY_PATHS) {
    return {
      error: `Can't load ${paths.length} paths with --verify-path. One deploy loads up to ${MAX_VERIFY_PATHS} paths.`,
    };
  }
  return { paths };
}

/**
 * Tells if the value is a path of the deployment. `//host` and `/\host`
 * name another host, and the URL parser accepts them.
 */
function isDeploymentPath(value: string): boolean {
  if (!/^\/(?![\\/])/.test(value) || hasControlCharacter(value)) {
    return false;
  }
  try {
    return new URL(value, PATH_BASE).origin === PATH_BASE;
  } catch {
    return false;
  }
}

function hasControlCharacter(value: string): boolean {
  return Array.from(value).some(char => char < ' ' || char === '\u007f');
}

async function load(
  client: Client,
  url: string,
  { project, org, protectionEnabled, deploymentUrl }: VerifyDeploymentOptions,
  cache: BypassSecretCache = {}
): Promise<{
  verification: DeploymentVerification;
  headers: Record<string, string> | null;
}> {
  let verifiedUrl = url;
  try {
    let { res, loginRedirect } = await request(url);
    if (
      (loginRedirect || res.status === 401 || res.status === 403) &&
      protectionEnabled &&
      project &&
      org &&
      deploymentUrl &&
      isPlatformUrl(deploymentUrl)
    ) {
      if (cache.secret === undefined) {
        cache.secret = (await areBlockedByDeploymentProtection([
          url,
          deploymentUrl,
        ]))
          ? await getBypassToken(client, project, org, {
              createIfMissing: !loginRedirect && !cache.readOnly,
            })
          : null;
      }
      if (cache.secret) {
        await res.body?.cancel();
        verifiedUrl = deploymentUrl;
        ({ res, loginRedirect } = await request(deploymentUrl, cache.secret));
      }
    }
    const headers = readHeaders(res, loginRedirect);
    const verification = await readVerification(verifiedUrl, res);
    return {
      verification: loginRedirect
        ? { ...verification, error: LOGIN_REDIRECT_ERROR }
        : verification,
      headers,
    };
  } catch (err: unknown) {
    // `fetch` only says "fetch failed"; the cause names DNS, TLS, or refusal.
    const cause =
      err instanceof Error && err.cause instanceof Error
        ? `: ${err.cause.message}`
        : '';
    return {
      verification: {
        url: verifiedUrl,
        ok: false,
        statusCode: null,
        size: null,
        title: null,
        error: `${errorToString(err)}${cause}`,
      },
      headers: null,
    };
  }
}

/**
 * The response headers. A cookie header can hold a session, so each one is
 * left out. The login redirect has a nonce in its `location`, so only the
 * login page is kept.
 */
function readHeaders(
  res: Response,
  loginRedirect: boolean
): Record<string, string> {
  const headers: Record<string, string> = {};
  res.headers.forEach((value, name) => {
    if (name.toLowerCase().includes('cookie')) {
      return;
    }
    headers[name] =
      loginRedirect && name.toLowerCase() === 'location'
        ? value.split('?')[0]
        : value;
  });
  return headers;
}

/**
 * Tells if Vercel serves the URL: HTTPS on a domain that Vercel owns. A team
 * can put its generated URLs on its own domain (Preview Deployment Suffix),
 * and a party other than Vercel can serve that domain.
 */
function isPlatformUrl(url: string): boolean {
  const { protocol, hostname } = new URL(url);
  return protocol === 'https:' && isPublicSuffix(hostname);
}

/**
 * Tells if each URL's origin returns the protection response of Vercel to a
 * request with no credentials. A 401 or 403 that an app returns does not
 * count. `url` and the generated URL can have the same origin, which gets
 * one check.
 */
async function areBlockedByDeploymentProtection(
  urls: string[]
): Promise<boolean> {
  const origins = new Set(urls.map(url => new URL(url).origin));
  for (const origin of origins) {
    if (!(await isBlockedByDeploymentProtection(origin))) {
      return false;
    }
  }
  return true;
}

async function isBlockedByDeploymentProtection(
  origin: string
): Promise<boolean> {
  try {
    return await isProtected(origin, undefined, PROTECTION_CHECK_TIMEOUT_MS);
  } catch (err: unknown) {
    output.debug(`Could not check Deployment Protection: ${err}`);
    return false;
  }
}

/**
 * Follows redirects by hand so the bypass secret only goes to the deployment's
 * own origin. `fetch` would send it to wherever a redirect points, and anyone
 * holding it can get past the project's Deployment Protection.
 *
 * A redirect to the Vercel login page is not followed. The redirect is
 * returned with `loginRedirect: true`.
 */
async function request(
  url: string,
  bypassToken?: string
): Promise<{ res: Response; loginRedirect: boolean }> {
  const deploymentOrigin = new URL(url).origin;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let current = url;

  for (let redirects = 0; ; redirects++) {
    const headers: Record<string, string> = {};
    if (bypassToken && new URL(current).origin === deploymentOrigin) {
      headers['x-vercel-protection-bypass'] = bypassToken;
    }
    const res = await fetch(current, { headers, redirect: 'manual', signal });
    const location = res.headers.get('location');
    if (!REDIRECT_STATUSES.has(res.status) || !location) {
      return { res, loginRedirect: false };
    }
    let next: URL;
    try {
      next = new URL(location, current);
    } catch (err: unknown) {
      await res.body?.cancel();
      throw err;
    }
    if (
      next.host === LOGIN_PAGE.host &&
      next.pathname === LOGIN_PAGE.pathname
    ) {
      return { res, loginRedirect: true };
    }

    await res.body?.cancel();
    if (redirects === MAX_REDIRECTS) {
      throw new Error(`Too many redirects (more than ${MAX_REDIRECTS})`);
    }
    current = next.href;
  }
}

async function getBypassToken(
  client: Client,
  { id, accountId }: Pick<Project, 'id' | 'accountId'>,
  org: Org,
  { createIfMissing }: { createIfMissing: boolean }
): Promise<string | null> {
  try {
    // Read the project's current secrets: the deploy's copy may not list
    // them, and creating one the project already has would add a second.
    const project = await getProjectByIdOrName(client, id, accountId);
    if (project instanceof ProjectNotFound) {
      return null;
    }
    return await getOrCreateDeploymentProtectionToken(
      client,
      { status: 'linked', project, org },
      { createIfMissing }
    );
  } catch (err: unknown) {
    output.debug(`Could not get a protection bypass secret: ${err}`);
    return null;
  }
}

async function readVerification(
  url: string,
  res: Response
): Promise<DeploymentVerification> {
  const isHtml = (res.headers.get('content-type') ?? '').includes('text/html');
  const decoder = new TextDecoder();
  let size = 0;
  let head = '';

  // Count every byte but keep only the start, so a large file can't fill memory.
  const reader = res.body?.getReader();
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (isHtml && head.length < TITLE_SEARCH_LENGTH) {
        head += decoder.decode(value, { stream: true });
      }
    }
  }

  return {
    url,
    ok: res.ok,
    statusCode: res.status,
    size,
    title: isHtml ? parseTitle(head) : null,
    error: null,
  };
}

/** `200, 1.2 KB, "Q3 report"` */
export function formatVerificationSummary({
  statusCode,
  size,
  title,
}: DeploymentVerification): string {
  return [
    statusCode,
    size === null
      ? null
      : bytes.format(size, { decimalPlaces: 1, unitSeparator: ' ' }),
    title === null ? null : `"${title}"`,
  ]
    .filter(part => part !== null)
    .join(', ');
}

export function formatVerificationFailure({
  url,
  statusCode,
  error,
}: DeploymentVerification): string {
  if (statusCode === null) {
    return `Couldn't load ${url}: ${error}`;
  }
  // A response with an error is not the deployment's own answer.
  return error
    ? `Couldn't verify ${url}. ${error}`
    : `${url} returned ${statusCode}.`;
}

/**
 * The failure of one path, or `Verified 1 of 3 paths. 2 failed.` for more.
 * Each failed path has its own line in the output.
 */
export function formatVerificationsFailure(
  results: DeploymentVerification[]
): string {
  const failed = results.filter(result => !result.ok);
  if (results.length === 1) {
    return formatVerificationFailure(results[0]);
  }
  return `Verified ${results.length - failed.length} of ${results.length} paths. ${failed.length} failed.`;
}

const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'",
};

function parseTitle(html: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!match) {
    return null;
  }
  // The title is remote text, so drop control characters before printing it.
  const title = Array.from(
    stripAnsi(match[1]).replace(/&(?:amp|lt|gt|quot|#39|#x27);/g, entity => {
      return HTML_ENTITIES[entity];
    })
  )
    .map(char => (char < ' ' || char === '\u007f' ? ' ' : char))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return title ? title.slice(0, TITLE_MAX_LENGTH) : null;
}
