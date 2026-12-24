import { traceCurl } from '../../util/telemetry/request-trace';
import { spawn } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { errorToString } from '@vercel/error-utils';
import type Client from '../../util/client';
import { resolveDeployment } from './resolve-deployment';
import output from '../../output-manager';
import { redactCurlArgs, requoteArgs } from './utils';
import { confirmProduction, type DeploymentTarget } from './confirm-production';
import { getTraceSessionToken } from './trace-session-token-provider';
import type { CurlTelemetryClient } from '../../util/telemetry/commands/curl';
import type { Deployment, ProjectLinked } from '@vercel-internals/types';
import getUser from '../../util/get-user';

const TRACE_COOKIE_NAME = '_vercel_tracing';
const SESSION_COOKIE_NAME = '_vercel_session';

export interface TraceOptions {
  /** Full resolved URL we are about to curl (e.g. https://my-app.vercel.app/api/x). */
  fullUrl: string;
  /**
   * Linked project context when available (linked dir or resolved from URL).
   * Used as the canonical source for project/team ids. When null, we fall
   * back to ids carried on the looked-up Deployment.
   */
  link: ProjectLinked | null;
  /** Existing curl flags (protection bypass header already injected if applicable). */
  curlFlags: string[];
  /** True when --json was set. JSON envelope to stdout, no stderr. */
  json: boolean;
  /** True when --yes was set. Skips production confirmation prompt. */
  yes: boolean;
  /** Telemetry client to report --trace and --yes-on-production flags. */
  telemetry: CurlTelemetryClient;
}

/**
 * Look up the deployment matching the URL we're about to curl. We read
 * `target` ('production' | 'staging' | null) to gate the confirmation prompt,
 * and `ownerId` / `projectId` as fallback when no linked project is set.
 *
 * `accountId` is the team or user id; needed for the lookup to scope correctly.
 */
async function lookupDeployment(
  client: Client,
  fullUrl: string,
  accountId: string | undefined
): Promise<Deployment> {
  const deployment = await resolveDeployment(client, fullUrl, accountId);
  if (!deployment) throw new Error('Deployment not found');
  return deployment;
}

/**
 * Pick the most authoritative team id available. Prefer the linked project's
 * org (set by `vercel link`); otherwise fall back to the deployment's owner
 * when it's a team-scoped account (`team_*`). Returns undefined for user
 * accounts so the API call is correctly scoped.
 */
function resolveTeamId(
  link: ProjectLinked | null,
  deployment: Deployment
): string | undefined {
  if (link?.org.type === 'team') {
    return link.org.id;
  }
  if (deployment.ownerId?.startsWith('team_')) {
    return deployment.ownerId;
  }
  return undefined;
}

/**
 * Parse the request id out of the curl-dumped header file.
 *
 * curl writes raw HTTP/1.1 response headers to the file (one header per line,
 * `name: value`, terminated by a blank line). We match case-insensitively
 * because curl preserves casing from the wire (often `x-vercel-id`).
 *
 * For requests that traverse multiple responses (redirects), curl writes
 * each response block sequentially; we use the LAST `x-vercel-id` so the
 * id reflects the final response the user actually consumed.
 *
 * The header value is region-prefixed (e.g. `iad1::abc-…`) and may be
 * prefixed multiple times for proxied requests (`iad1::hnd1::abc-…`).
 * The actual request id is everything after the LAST `::`.
 */
function extractVercelId(headerDump: string): string | undefined {
  const lines = headerDump.split(/\r?\n/);
  let lastValue: string | undefined;
  for (const line of lines) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const name = line.slice(0, idx).trim().toLowerCase();
    if (name === 'x-vercel-id') {
      lastValue = line.slice(idx + 1).trim();
    }
  }
  if (!lastValue) return undefined;
  const sepIdx = lastValue.lastIndexOf('::');
  return sepIdx === -1 ? lastValue : lastValue.slice(sepIdx + 2);
}

/**
 * Parse the final HTTP status code from the curl header dump. Curl writes
 * one `HTTP/x.y <code> <reason>` line per response (including redirects),
 * so we take the LAST one as the status the user actually consumed.
 *
 * Returns undefined when curl produced no parseable status line (connection
 * failure, no response received, etc).
 */
function extractFinalStatus(headerDump: string): number | undefined {
  const lines = headerDump.split(/\r?\n/);
  let lastStatus: number | undefined;
  for (const line of lines) {
    const match = line.match(/^HTTP\/[\d.]+\s+(\d{3})/);
    if (match) {
      lastStatus = Number(match[1]);
    }
  }
  return lastStatus;
}

/**
 * Run curl with stdout inherited (so the user's pipe still works), and the
 * response headers dumped to a tmp file via `-D <path>`. This is the most
 * portable way to capture the `x-vercel-id` without disrupting the body.
 *
 * Returns the curl exit code along with the captured header dump (empty
 * string when curl could not produce one, e.g. on connection error).
 */
async function runCurlAndCaptureHeaders(
  client: Client,
  curlFlags: string[],
  json: boolean
): Promise<{ exitCode: number; headerDump: string; capturedBody: string }> {
  const tmpDir = await mkdtemp(join(tmpdir(), 'vc-curl-trace-'));
  const headerFile = join(tmpDir, 'headers');

  // When --json is set we capture the body too so we can wrap it in the
  // envelope. Without --json the body streams to the user's stdout as today.
  const flags = ['--dump-header', headerFile, ...curlFlags];

  try {
    const { exitCode, capturedBody } = await new Promise<{
      exitCode: number;
      capturedBody: string;
    }>(resolve => {
      const finishTrace = traceCurl(
        client.telemetryEventStore.enabled ? client.rootSpan : undefined
      );
      const child = spawn('curl', flags, {
        stdio: json ? ['inherit', 'pipe', 'inherit'] : 'inherit',
        shell: false,
      });

      let buf = '';
      if (json && child.stdout) {
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
          buf += chunk;
        });
      }

      child.on('error', (err: NodeJS.ErrnoException) => {
        finishTrace(1);
        if (err.code === 'ENOENT') {
          output.error('curl command not found. Please install curl.');
        } else {
          output.error(`Failed to execute curl: ${err.message}`);
        }
        resolve({ exitCode: 1, capturedBody: buf });
      });

      child.on('close', (code: number | null) => {
        finishTrace(code);
        resolve({ exitCode: code ?? 1, capturedBody: buf });
      });
    });

    let headerDump = '';
    try {
      headerDump = await readFile(headerFile, 'utf8');
    } catch (err) {
      output.debug(`Failed to read curl header dump: ${err}`);
    }

    return { exitCode, headerDump, capturedBody };
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Orchestrates the --trace flow:
 *
 * 1. Look up the deployment (gives us target + project/owner fallbacks).
 * 2. Gate on production via {@link confirmProduction}.
 * 3. Acquire the session cookie via the on-disk-cached provider.
 * 4. Spawn curl with the cookie header AND `-D <tmpfile>` so we can
 *    capture `x-vercel-id` without disturbing body streaming.
 * 5. If the response was 401 AND the cookie came from cache, evict the
 *    cache entry, re-issue, and retry curl ONCE.
 * 6. Emit the request id (text mode) or wrap the response (JSON mode).
 */
export async function trace(
  client: Client,
  { fullUrl, link, curlFlags, json, yes, telemetry }: TraceOptions
): Promise<number> {
  telemetry.trackCliFlagTrace(true);
  if (json) {
    telemetry.trackCliFlagJson(true);
  }

  const accountId = link?.org.id;

  let deployment: Deployment;
  try {
    deployment = await lookupDeployment(client, fullUrl, accountId);
  } catch (err) {
    output.error(
      `Failed to look up deployment for tracing: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
    return 1;
  }

  const projectId = link?.project.id ?? deployment.projectId;
  if (!projectId) {
    output.error(
      'Could not resolve project for trace session. Run `vercel link` and retry.'
    );
    return 1;
  }

  const teamId = resolveTeamId(link, deployment);

  let userId: string;
  try {
    userId = client.authConfig.userId ?? (await getUser(client)).id;
  } catch (err) {
    output.error(
      `Failed to resolve user for trace session: ${errorToString(err)}`
    );
    return 1;
  }

  const deploymentTarget: DeploymentTarget =
    deployment.target === 'production' ? 'production' : 'preview';

  const confirmation = await confirmProduction(client, {
    deploymentTarget,
    yes,
    isTTY: !!client.stdin.isTTY,
  });

  if (confirmation === 'non-tty-no-yes') {
    return 1;
  }

  if (confirmation === 'declined') {
    output.log('Trace cancelled.');
    return 0;
  }

  if (deploymentTarget === 'production' && yes) {
    telemetry.trackCliFlagYesOnProduction(true);
  }

  let session;
  try {
    session = await getTraceSessionToken({
      client,
      teamId,
      projectId,
      host: fullUrl,
    });
  } catch (err) {
    output.error(
      `Failed to acquire trace session: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
    return 1;
  }

  let { exitCode, headerDump, capturedBody } = await runCurlWithCookie(
    client,
    session.token,
    userId,
    curlFlags,
    json
  );

  // 401 retry: only if the token came from the cache (a stale cached cookie
  // is the only situation where evicting + re-issuing would help). A 401 on
  // a freshly issued token is a real failure and gets surfaced as-is.
  if (
    session.fromCache &&
    extractFinalStatus(headerDump) === 401 &&
    exitCode === 0
  ) {
    output.debug('Trace cookie returned 401; evicting cache and retrying.');
    let refreshed;
    try {
      refreshed = await getTraceSessionToken({
        client,
        teamId,
        projectId,
        host: fullUrl,
        evictedToken: session.token,
      });
    } catch (err) {
      output.error(
        `Failed to refresh trace session after 401: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return 1;
    }

    ({ exitCode, headerDump, capturedBody } = await runCurlWithCookie(
      client,
      refreshed.token,
      userId,
      curlFlags,
      json
    ));
  }

  const requestId = extractVercelId(headerDump);

  if (json) {
    client.stdout.write(
      `${JSON.stringify({ response: capturedBody, requestId: requestId ?? null }, null, 2)}\n`
    );
    return requestId ? exitCode : exitCode === 0 ? 1 : exitCode;
  }

  if (!requestId) {
    // Curl ran but the response did not carry an x-vercel-id header (e.g.,
    // the request was served by an upstream that isn't Vercel, or curl
    // failed before receiving any headers).
    output.error(
      'Trace cookie was set but the response did not include an x-vercel-id header.'
    );
    return exitCode === 0 ? 1 : exitCode;
  }

  client.stderr.write(
    `\nRun \`vercel traces inspect ${requestId}\` to fetch the trace.\n`
  );

  return exitCode;
}

/**
 * Inject the trace + session cookie header and run curl. Extracted so the
 * 401-retry path can re-invoke without duplicating flag-building logic.
 *
 * The session cookie is required server-side to associate the request with
 * the authenticated user and actually generate a trace.
 */
async function runCurlWithCookie(
  client: Client,
  token: string,
  userId: string,
  curlFlags: string[],
  json: boolean
): Promise<{ exitCode: number; headerDump: string; capturedBody: string }> {
  const flagsWithCookie = [
    '--header',
    `Cookie: ${TRACE_COOKIE_NAME}=${token}; ${SESSION_COOKIE_NAME}=${userId}`,
    ...curlFlags,
  ];

  output.debug(
    `Executing: curl ${redactCurlArgs(flagsWithCookie).map(requoteArgs).join(' ')}`
  );

  return runCurlAndCaptureHeaders(client, flagsWithCookie, json);
}
