import chalk from 'chalk';
import output from '../../output-manager';
import type Client from '../../util/client';
import { sanitizeForTerminal } from '../../util/connex/sanitize';
import { printError } from '../../util/error';
import { selectConnexTeam } from '../../util/connex/select-team';
import { getLinkFromDir, getVercelDirectory } from '../../util/projects/link';
import { packageName } from '../../util/pkg-name';

/** Statuses a connector request moves through, as the API names them. */
export const CONNECTOR_REQUEST_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'provisioning',
  'provisioned',
  'provisioning-unknown',
] as const;

export type ConnectorRequestStatus =
  (typeof CONNECTOR_REQUEST_STATUSES)[number];

/**
 * Request IDs are `cdr_` and a UUID. The API only accepts lowercase, so the
 * CLI accepts any case and sends the ID lowercased.
 */
const CONNECTOR_REQUEST_ID = /^cdr_[a-f0-9-]{36}$/i;

/** Revisions are `sha256:` and a hex digest, as the API validates them. */
const FULL_REVISION = /^sha256:[a-f0-9]{64}$/;
const REVISION_PREFIX = /^(?:sha256:)?[a-f0-9]+$/;
/** The shortest revision prefix accepted, so a typo can't match by chance. */
const MIN_REVISION_PREFIX = 6;

/** An example ID for help and messages. */
export const EXAMPLE_REQUEST_ID = 'cdr_3f2a9c1e-8b4d-4e6f-a1b2-c3d4e5f60718';

export function isConnectorRequestId(value: string): boolean {
  return CONNECTOR_REQUEST_ID.test(value);
}

/** The ID as the API stores it. Call after `isConnectorRequestId`. */
export function normalizeRequestId(value: string): string {
  return value.toLowerCase();
}

/**
 * Prints the error for an argument that isn't a request ID, so a typo fails
 * locally instead of as the API's schema error.
 */
export function printInvalidRequestId(value: string): void {
  output.error(
    `Not a connector request ID: ${chalk.bold(sanitizeForTerminal(value))}. IDs look like ${EXAMPLE_REQUEST_ID}; list them with \`${packageName} connect requests list\`.`
  );
}

export type RevisionResult =
  | { revision: string }
  | { error: string; exitCode: 1 | 2 };

/**
 * Resolves `--revision` against the request's current revision, before any
 * other check, so a stale revision never reads as a no-op or a success. The
 * full `sha256:…` value must equal it; a shorter value is a prefix (with or
 * without `sha256:`) and expands to it. The API still rejects a change that
 * lands between this read and the write.
 */
export function resolveRevision(
  input: string | undefined,
  current: string
): RevisionResult {
  if (input === undefined) return { revision: current };
  const value = input.trim().toLowerCase();
  if (FULL_REVISION.test(value)) {
    if (value === current) return { revision: value };
    return staleRevision(input, current);
  }
  if (!REVISION_PREFIX.test(value)) {
    return {
      error:
        'Invalid revision. Pass the `sha256:…` revision that `inspect` prints, or its first characters.',
      exitCode: 2,
    };
  }
  const digest = value.replace(/^sha256:/, '');
  if (digest.length < MIN_REVISION_PREFIX) {
    return {
      error: `The revision is too short. Pass at least ${MIN_REVISION_PREFIX} characters after \`sha256:\`.`,
      exitCode: 2,
    };
  }
  if (current.startsWith(`sha256:${digest}`)) return { revision: current };
  return staleRevision(input, current);
}

function staleRevision(input: string, current: string): RevisionResult {
  return {
    error: `The request changed since revision ${sanitizeForTerminal(input)}. Its current revision is ${sanitizeForTerminal(current)}; inspect it again before acting on it.`,
    exitCode: 1,
  };
}

/** Link files are local input; only trust IDs that are safe in a URL path. */
export const SAFE_LINK_ID = /^[A-Za-z0-9_-]+$/;

/**
 * The current directory's `.vercel/project.json`, read from the file alone.
 * It never looks for a repository link, because that runs Git, and a program
 * started by its bare name can be one the checkout supplies (on Windows,
 * `git.exe` in the current directory).
 */
export async function readDirectoryLink(
  client: Client
): Promise<{ orgId: string; projectId: string } | null> {
  const link = await getLinkFromDir<{ orgId?: unknown; projectId?: unknown }>(
    getVercelDirectory(client.cwd)
  );
  if (
    !link ||
    typeof link.orgId !== 'string' ||
    typeof link.projectId !== 'string'
  ) {
    return null;
  }
  return { orgId: link.orgId, projectId: link.projectId };
}

/**
 * Chooses the team for a connector request command the way every `connect`
 * command does (`--scope`, `VERCEL_ORG_ID` for agents, the token's team, the
 * directory's link, then the saved team or a picker). The request router
 * sets `filesystemOnlyRepoDiscovery`, so finding a repository link starts no
 * Git process: on Windows, `git` could be a `git.exe` the checkout supplies.
 */
export async function selectRequestTeam(
  client: Client,
  message: string
): Promise<void> {
  client.filesystemOnlyRepoDiscovery = true;
  await selectConnexTeam(client, message);
}

/** Review reasons are limited to 100 characters by the API. */
export const MAX_REVIEW_REASON_LENGTH = 100;

export interface ConnectorRequestProject {
  id: string;
  /** Present in list summaries only. */
  name?: string;
  environments: string[];
  branch?: string;
}

/** A row of `GET /v1/connect/connector-drafts`. */
export interface ConnectorRequestSummary {
  id: string;
  name: string;
  status: ConnectorRequestStatus;
  createdBy: string;
  createdAt: number;
  revision: string;
  project?: ConnectorRequestProject;
}

/** A request as the item endpoints return it. Secrets are never included. */
export interface ConnectorRequest extends ConnectorRequestSummary {
  configuration: string;
  reason?: string;
  reviewReason?: string;
  reviewedBy?: string;
  reviewedAt?: number;
  withdrawnBy?: string;
  withdrawnAt?: number;
  updatedBy?: string;
  updatedAt?: number;
  provisionedBy?: string;
  connectorId?: string;
  secretPaths?: string[];
}

export interface ConnectorRequestCapabilities {
  propose?: boolean;
  review?: boolean;
  withdraw?: boolean;
  update?: boolean;
  delete?: boolean;
}

export interface ConnectorRequestDetailResponse {
  draft: ConnectorRequest;
  capabilities: ConnectorRequestCapabilities;
}

export interface ConnectorRequestMutationResponse {
  draft: ConnectorRequest;
}

export const CONNECTOR_REQUESTS_PATH = '/v1/connect/connector-drafts';

export function connectorRequestPath(id: string, action?: string): string {
  const base = `${CONNECTOR_REQUESTS_PATH}/${encodeURIComponent(id)}`;
  return action ? `${base}/${action}` : base;
}

export function inspectCommand(id: string): string {
  return `${packageName} connect requests inspect ${id}`;
}

export function writeJson(client: Client, value: unknown): void {
  client.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function formatStatus(status: string): string {
  const label = sanitizeForTerminal(status);
  switch (status) {
    case 'pending':
      return chalk.yellow(label);
    case 'approved':
    case 'provisioned':
      return chalk.green(label);
    case 'rejected':
    case 'provisioning-unknown':
      return chalk.red(label);
    default:
      return chalk.gray(label);
  }
}

/** `my-app (production, preview)`, or `Team` for a team-level request. */
export function formatTarget(project: ConnectorRequestProject | undefined) {
  if (!project) return 'Team';
  const name = sanitizeForTerminal(project.name ?? project.id);
  const environments = project.environments.map(sanitizeForTerminal);
  const branch = project.branch
    ? ` on ${sanitizeForTerminal(project.branch)}`
    : '';
  return `${name} ${chalk.gray(`(${environments.join(', ')}${branch})`)}`;
}

/**
 * Reads a manifest's `$type` and, for a captured create call, its path, so
 * the detail view can say what the request creates without printing the
 * manifest. Returns nothing for a configuration that isn't JSON.
 */
export function describeManifest(
  configuration: string
): { type?: string; createPath?: string } | undefined {
  let manifest: unknown;
  try {
    manifest = JSON.parse(configuration);
  } catch {
    return undefined;
  }
  const requirement = (
    manifest as {
      requirements?: { connect?: { manifest?: Record<string, unknown> } }[];
    } | null
  )?.requirements?.[0]?.connect?.manifest;
  if (!requirement || typeof requirement !== 'object') return {};
  const type =
    typeof requirement.$type === 'string' ? requirement.$type : undefined;
  const create = requirement.create as { path?: unknown } | undefined;
  const createPath =
    create && typeof create.path === 'string' ? create.path : undefined;
  return { type, createPath };
}

/**
 * Prints a failed request call. Codes the CLI can explain better than the
 * API's own wording get a CLI message; everything else is the API's message.
 */
export function printRequestError(err: unknown, client: Client): void {
  output.stopSpinner();
  const { status, code } = err as { status?: number; code?: string };
  if (status === 409 && code === 'draft_changed') {
    // The CLI checks status and revision before acting, so this is a change
    // that landed in between.
    output.error(
      'The request changed while this command ran. Inspect it again, then retry.'
    );
    return;
  }
  if (status === 403 && code === 'self_review') {
    output.error(SELF_REVIEW_MESSAGE);
    return;
  }
  if (status === 400 && code === 'credentials_in_draft') {
    output.error(CREDENTIALS_IN_MANIFEST_MESSAGE);
    return;
  }
  printError(err, client);
}

export const SELF_REVIEW_MESSAGE =
  "You can't review a request you created or last edited from the CLI. Ask another reviewer, or review it in the dashboard.";

export const CREDENTIALS_IN_MANIFEST_MESSAGE =
  "The manifest has a credential where Vercel can't store it securely. Put secrets only in the connector type's encrypted fields in the create body of a `https://vercel.com/schemas/connect/create-request/v1` manifest (such as `create.body.data.clientSecret`). Vercel moves those to write-only storage.";
