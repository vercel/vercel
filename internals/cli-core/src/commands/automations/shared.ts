import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type arg from 'arg';
import type Client from '../../util/client';
import output from '../../output-manager';
import {
  AGENT_REASON,
  AGENT_STATUS,
  getExitCodeForReason,
} from '../../util/agent-output-constants';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import {
  jsonNextStep,
  startJsonOutput,
  writeJsonFailure,
  writeJsonResult,
  type JsonNextStep,
  type JsonWarning,
} from '../../util/json-output';
import { printError } from '../../util/error';
import { quoteArg, quoteWindowsArg } from '../../util/flags/quote-arg';
import { printNextSteps } from '../../util/output/next-steps';
import { remoteText } from '../../util/output/remote-text';
import { parseWait } from '../../util/parse-wait';
import { packageName } from '../../util/pkg-name';
import { stripSensitiveAuthArgs } from '../../util/redact-args';
import { getContextName } from '../../util/get-scope';
import getTeams from '../../util/teams/get-teams';
import { AutomationsTelemetryClient } from '../../util/telemetry/commands/automations';
import type { CommandOption } from '../help';

export const DEFAULT_LIST_LIMIT = 20;
export const MAX_LIST_LIMIT = 100;
export const DEFAULT_FOLLOW_TIMEOUT_MS = 10 * 60 * 1000; // 10m
export const DEFAULT_POLL_INTERVAL_MS = 1_500;
export const MAX_STDIN_BYTES = 256 * 1024;

export interface AutomationFailure {
  reason: string;
  message: string;
  status?: 'error' | 'action_required';
  userActionRequired?: boolean;
  next?: JsonNextStep[];
  detail?: string;
  data?: Record<string, unknown>;
  requestId?: string;
  retryable?: boolean;
  retryAfter?: number;
  warnings?: JsonWarning[];
}

/** Builds a `vercel automations ...` next step preserving safe global flags. */
export function step(
  client: Client,
  args: string[],
  when: string
): JsonNextStep {
  const next = jsonNextStep(client, ['automations', ...args], when);
  if (process.platform !== 'win32') {
    return next;
  }
  const { command, hiddenOnWindows } = formatRetryCommand(
    next.argv.slice(1).map(value => ({ value }))
  );
  return {
    ...next,
    command,
    when: hiddenOnWindows ? `${when}. ${WINDOWS_FILL_IN}` : when,
  };
}

export function printHumanNextSteps(steps: JsonNextStep[]): void {
  printNextSteps(
    steps.map(s => ({
      label: s.when ?? 'Next',
      command: s.command,
      argv: s.argv,
      template: /<[A-Z_]+>/.test(s.command),
    }))
  );
}

/**
 * In `--json` mode, errors go as one single-line JSON document to stderr.
 * Detected non-interactive runs also emit JSON errors on stderr unless
 * explicitly human-interactive.
 */
export function isJsonErrorMode(client: Client, json: boolean): boolean {
  return json || client.nonInteractive;
}

export function fail(
  client: Client,
  json: boolean,
  failure: AutomationFailure,
  exitCode = getExitCodeForReason(failure.reason)
): number {
  output.stopSpinner();
  if (isJsonErrorMode(client, json)) {
    return writeJsonFailure(
      client,
      {
        status: failure.status ?? AGENT_STATUS.ERROR,
        reason: failure.reason,
        message: failure.message,
        ...(failure.userActionRequired !== undefined
          ? { userActionRequired: failure.userActionRequired }
          : {}),
        ...(failure.next?.length ? { next: failure.next } : {}),
        ...(failure.data ? { data: failure.data } : {}),
        ...(failure.requestId ? { requestId: failure.requestId } : {}),
        ...(failure.retryable !== undefined
          ? { retryable: failure.retryable }
          : {}),
        ...(failure.retryAfter !== undefined
          ? { retryAfter: failure.retryAfter }
          : {}),
      },
      exitCode
    );
  }

  output.fatal(remoteText(failure.message));
  if (failure.detail) {
    const safeDetail = failure.detail
      .split('\n')
      .map(line => remoteText(line))
      .join('\n');
    output.print(`  ${safeDetail}\n`);
  }
  if (failure.requestId) {
    output.print(`  Request ID      ${remoteText(failure.requestId)}\n`);
  }
  if (failure.next && failure.next.length > 0) {
    printHumanNextSteps(failure.next);
  }
  return exitCode;
}

export function usageError(
  client: Client,
  json: boolean,
  message: string,
  helpArgs: string[]
): number {
  return fail(
    client,
    json,
    {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message,
      next: [step(client, [...helpArgs, '--help'], 'See all options')],
    },
    2
  );
}

export function parseSubcommand<T extends ReadonlyArray<CommandOption>>(
  client: Client,
  argv: string[],
  options: T,
  helpArgs: string[]
) {
  const json = argv.includes('--json');
  if (json) {
    startJsonOutput(client);
  } else if (isJsonErrorMode(client, json)) {
    // Non-interactive runs without `--json` emit single-line JSON errors on
    // stderr via `fail()`. Setting `client.jsonMode` keeps `requireApproval`
    // stops on stderr in the same single-line format instead of stdout.
    client.jsonMode = { errorWritten: false };
  }
  let parsed;
  try {
    const spec = getFlagsSpecification(options);
    parsed = parseArguments(argv, spec as typeof spec & arg.Spec);
  } catch (err) {
    return usageError(
      client,
      json,
      err instanceof Error ? err.message : String(err),
      helpArgs
    );
  }
  new AutomationsTelemetryClient({
    opts: { store: client.telemetryEventStore },
  }).trackOptions(parsed.flags as Record<string, unknown>);
  return {
    args: parsed.args,
    flags: parsed.flags,
    json: Boolean((parsed.flags as { '--json'?: boolean })['--json']),
  };
}

export function printJson(
  client: Client,
  document: Record<string, unknown>
): number {
  return writeJsonResult(client, document);
}

export function writeNdjsonEvent(
  client: Client,
  event: Record<string, unknown>
): void {
  client.stdout.write(`${JSON.stringify(event)}\n`);
}

export function printStdoutIdentifier(client: Client, id: string): void {
  if (client.stdout.isTTY && !client.nonInteractive) return;
  client.stdout.write(`${id}\n`);
}

export function progress(client: Client, json: boolean, message: string): void {
  if (!json && !client.nonInteractive) output.spinner(remoteText(message));
}

export function emitWarnings(
  json: boolean,
  warnings: JsonWarning[]
): JsonWarning[] {
  if (!json) {
    for (const warning of warnings) {
      output.warning(remoteText(warning.message));
    }
  }
  return warnings;
}

const REDACTED_RETRY_OPTION_PLACEHOLDERS: Record<string, string> = {
  '--set': '<KEY=VALUE>',
  '--message': '<TEXT>',
};

const WINDOWS_PLACEHOLDER = '<VALUE>';
const WINDOWS_FILL_IN = `Replace each ${WINDOWS_PLACEHOLDER} with the value it stands for.`;

interface RetryToken {
  value: string;
  isPlaceholder?: boolean;
}

function formatRetryCommand(tokens: ReadonlyArray<RetryToken>): {
  command: string;
  hiddenOnWindows: boolean;
} {
  let hiddenOnWindows = false;
  const formatted = tokens.map(({ value, isPlaceholder }) => {
    if (isPlaceholder) {
      return value;
    }
    if (process.platform === 'win32') {
      const quoted = quoteWindowsArg(value);
      if (quoted === undefined) {
        hiddenOnWindows = true;
        return WINDOWS_PLACEHOLDER;
      }
      return quoted;
    }
    return quoteArg(value);
  });
  return {
    command: [packageName, ...formatted].join(' '),
    hiddenOnWindows,
  };
}

/**
 * Rebuilds the current invocation with `--scope <TEAM>`, preserving structural
 * flags (such as `--no-run`, `--follow`, and `--json`) while stripping auth
 * tokens and any previous scope flags, and replacing inline option values
 * (`--set`, `--message`) with placeholders so private values are never echoed
 * into stderr logs.
 */
function buildScopedRetryStep(
  client: Client,
  fallbackArgs: string[],
  when: string
): JsonNextStep {
  const rawArgs = stripSensitiveAuthArgs(client.argv.slice(2));
  const tokens: RetryToken[] = [];
  if (rawArgs.length === 0) {
    tokens.push({ value: 'automations' });
    for (const arg of fallbackArgs) {
      tokens.push({ value: arg });
    }
  } else {
    let afterDoubleDash = false;
    for (let i = 0; i < rawArgs.length; i++) {
      const arg = rawArgs[i];
      if (afterDoubleDash) {
        tokens.push({ value: arg });
        continue;
      }
      if (arg === '--') {
        afterDoubleDash = true;
        tokens.push({ value: arg });
        continue;
      }
      if (
        arg === '--scope' ||
        arg === '-S' ||
        arg === '--team' ||
        arg === '-T'
      ) {
        if (i + 1 < rawArgs.length) i++;
        continue;
      }
      if (
        arg.startsWith('--scope=') ||
        arg.startsWith('-S=') ||
        arg.startsWith('--team=') ||
        arg.startsWith('-T=')
      ) {
        continue;
      }
      const placeholder = REDACTED_RETRY_OPTION_PLACEHOLDERS[arg];
      if (placeholder) {
        tokens.push(
          { value: arg },
          { value: placeholder, isPlaceholder: true }
        );
        if (i + 1 < rawArgs.length) i++;
        continue;
      }
      const eqIndex = arg.indexOf('=');
      if (eqIndex > 0) {
        const flagName = arg.slice(0, eqIndex);
        const eqPlaceholder = REDACTED_RETRY_OPTION_PLACEHOLDERS[flagName];
        if (eqPlaceholder) {
          tokens.push(
            { value: flagName },
            { value: eqPlaceholder, isPlaceholder: true }
          );
          continue;
        }
      }
      tokens.push({ value: arg });
    }
  }

  tokens.push({ value: '--scope' }, { value: '<TEAM>', isPlaceholder: true });
  const { command, hiddenOnWindows } = formatRetryCommand(tokens);
  const argv = tokens.map(t => t.value);
  return {
    command,
    argv,
    when: hiddenOnWindows ? `${when}. ${WINDOWS_FILL_IN}` : when,
  };
}

export interface ResolvedAutomationsTeam {
  teamId: string;
  /** Lazily resolves the display team name for human empty states and approval previews. */
  getTeamName: () => Promise<string>;
}

/**
 * Resolves the team ID for an automations command.
 * Honors `--scope` and `cli-core` agent-detection scope rules: detected agents
 * never inherit the saved current team and fail with `missing_scope` +
 * `userActionRequired: true` (exit 2).
 */
export async function resolveAutomationsTeam(
  client: Client,
  json: boolean,
  helpArgs: string[]
): Promise<ResolvedAutomationsTeam | number> {
  // Prevent Windows team discovery from spawning a checkout-supplied `git.exe`
  // even when a subcommand handler is invoked directly without `index.ts`.
  client.filesystemOnlyRepoDiscovery = true;
  const teamId = await client.resolveCurrentTeam({ ask: false });
  if (!teamId) {
    let availableTeams: Array<{ id: string; slug: string }> | undefined;
    try {
      const teams = await getTeams(client);
      if (teams.length > 0) {
        availableTeams = teams.map(t => ({ id: t.id, slug: t.slug }));
      }
    } catch {
      // Best-effort team listing for error recovery context.
    }
    return fail(
      client,
      json,
      {
        status: AGENT_STATUS.ACTION_REQUIRED,
        reason: AGENT_REASON.MISSING_SCOPE,
        userActionRequired: true,
        message:
          'Automations require a team. Pass --scope <TEAM> or set VERCEL_ORG_ID.',
        ...(availableTeams ? { data: { teams: availableTeams } } : {}),
        next: [
          buildScopedRetryStep(client, helpArgs, 'Specify the team to act in'),
        ],
      },
      2
    );
  }

  let cachedTeamName: Promise<string> | undefined;
  const getTeamName = (): Promise<string> => {
    cachedTeamName ??= getContextName(client, {
      allowOwnerLookupFallback: true,
    }).catch(() => teamId);
    return cachedTeamName;
  };

  return { teamId, getTeamName };
}

/** Parses and clamps `--limit <NUMBER>`. Non-integer or < 1 is exit 2. */
export function parseLimit(
  client: Client,
  json: boolean,
  rawLimit: number | undefined,
  helpArgs: string[]
): { limit: number; warnings: JsonWarning[] } | number {
  if (rawLimit === undefined) {
    return { limit: DEFAULT_LIST_LIMIT, warnings: [] };
  }
  if (
    typeof rawLimit !== 'number' ||
    Number.isNaN(rawLimit) ||
    !Number.isInteger(rawLimit) ||
    rawLimit < 1
  ) {
    return usageError(
      client,
      json,
      '--limit must be a positive integer.',
      helpArgs
    );
  }
  if (rawLimit > MAX_LIST_LIMIT) {
    return {
      limit: MAX_LIST_LIMIT,
      warnings: [
        {
          reason: AGENT_REASON.LIMIT_CLAMPED,
          message: `--limit ${rawLimit} exceeds the maximum of ${MAX_LIST_LIMIT}. Returning up to ${MAX_LIST_LIMIT} results.`,
        },
      ],
    };
  }
  return { limit: rawLimit, warnings: [] };
}

/**
 * Parses a `--timeout <DURATION>` value such as `30s`, `5m`, or `1h`.
 */
export function parseDurationMs(
  raw: string | undefined
): { valid: true; ms: number } | { valid: false; error: string } {
  const result = parseWait({ '--timeout': raw }, '10m');
  if (typeof result === 'string') {
    return { valid: false, error: result };
  }
  return { valid: true, ms: result.waitMs };
}

/** Reads text from a file path (relative to `client.cwd`) or stdin (`-`). */
export async function readTextInput(
  client: Client,
  source: string
): Promise<string> {
  if (source === '-') {
    return readAllStdin(client);
  }
  const fullPath = resolve(client.cwd, source);
  return readFile(fullPath, 'utf8');
}

function readAllStdin(client: Client): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let settled = false;
    const onData = (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      totalBytes += buf.length;
      if (totalBytes > MAX_STDIN_BYTES) {
        settled = true;
        cleanup();
        client.stdin.pause();
        rejectPromise(
          new Error(`Input exceeds maximum size of ${MAX_STDIN_BYTES} bytes.`)
        );
        return;
      }
      chunks.push(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise(Buffer.concat(chunks, totalBytes).toString('utf8'));
    };
    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(err);
    };
    const cleanup = () => {
      client.stdin.off('data', onData);
      client.stdin.off('end', onEnd);
      client.stdin.off('error', onError);
    };
    client.stdin.on('data', onData);
    client.stdin.once('end', onEnd);
    client.stdin.once('error', onError);
    client.stdin.resume();
  });
}

/** Reads a JSON object from a file path or `-` (stdin). */
export async function readJsonObjectInput(
  client: Client,
  source: string,
  label: string
): Promise<
  { ok: true; value: Record<string, unknown> } | { ok: false; message: string }
> {
  let raw: string;
  try {
    raw = await readTextInput(client, source);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      message: `Couldn't read ${label} from "${source}": ${detail}`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      message: `${label} must be valid JSON.`,
    };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      message: `${label} must be a JSON object.`,
    };
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

/**
 * Parses repeatable `--set <key>=<value>` entries against an automation's
 * config JSON Schema: bare strings for `string` fields, JSON syntax for
 * arrays, objects, booleans, numbers, and null.
 */
export function parseSetConfigValues(
  entries: string[],
  schema: Record<string, Record<string, unknown>>
):
  | { ok: true; patch: Record<string, unknown> }
  | { ok: false; message: string } {
  const patch: Record<string, unknown> = {};
  for (const entry of entries) {
    const eqIndex = entry.indexOf('=');
    if (eqIndex <= 0) {
      return {
        ok: false,
        message: `Invalid --set entry "${entry}". Use KEY=VALUE.`,
      };
    }
    const key = entry.slice(0, eqIndex).trim();
    const rawValue = entry.slice(eqIndex + 1);
    if (!key) {
      return {
        ok: false,
        message: `Invalid --set entry "${entry}". Key cannot be empty.`,
      };
    }

    const fieldSchema = schema[key];
    const hasSchema = Object.keys(schema).length > 0;
    if (hasSchema && !fieldSchema) {
      return {
        ok: false,
        message: `Unknown config key "${key}". Valid keys: ${Object.keys(schema).join(', ')}.`,
      };
    }

    const parsed = parseValueAgainstSchema(key, rawValue, fieldSchema);
    if (!parsed.ok) {
      return parsed;
    }
    patch[key] = parsed.value;
  }
  return { ok: true, patch };
}

function getSchemaTypes(
  fieldSchema: Record<string, unknown> | undefined
): Set<string> {
  const types = new Set<string>();
  if (!fieldSchema) return types;
  if (typeof fieldSchema.type === 'string') {
    types.add(fieldSchema.type);
  } else if (Array.isArray(fieldSchema.type)) {
    for (const t of fieldSchema.type) {
      if (typeof t === 'string') types.add(t);
    }
  }
  return types;
}

function parseValueAgainstSchema(
  key: string,
  rawValue: string,
  fieldSchema: Record<string, unknown> | undefined
): { ok: true; value: unknown } | { ok: false; message: string } {
  const types = getSchemaTypes(fieldSchema);

  // Explicit `null` when nullable
  if (rawValue === 'null' && (types.size === 0 || types.has('null'))) {
    return { ok: true, value: null };
  }

  // String-only field: accept bare string as-is (or unquote if JSON string? RFC says bare strings for `string`).
  if (types.has('string') && types.size === 1) {
    return { ok: true, value: rawValue };
  }

  // Boolean field
  if (types.has('boolean') && !types.has('string')) {
    if (rawValue === 'true') return { ok: true, value: true };
    if (rawValue === 'false') return { ok: true, value: false };
    return {
      ok: false,
      message: `Config key "${key}" expects a boolean (true or false).`,
    };
  }

  // Integer / number field
  if ((types.has('integer') || types.has('number')) && !types.has('string')) {
    const num = Number(rawValue);
    if (rawValue.trim() === '' || Number.isNaN(num) || !Number.isFinite(num)) {
      return {
        ok: false,
        message: `Config key "${key}" expects a ${types.has('integer') ? 'whole number' : 'number'}.`,
      };
    }
    if (
      types.has('integer') &&
      !types.has('number') &&
      !Number.isInteger(num)
    ) {
      return {
        ok: false,
        message: `Config key "${key}" expects an integer.`,
      };
    }
    return { ok: true, value: num };
  }

  // Array or object field: require valid JSON matching type
  if ((types.has('array') || types.has('object')) && !types.has('string')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawValue);
    } catch {
      return {
        ok: false,
        message: `Config key "${key}" expects JSON ${types.has('array') ? 'array' : 'object'} syntax.`,
      };
    }
    if (types.has('array') && !types.has('object') && !Array.isArray(parsed)) {
      return {
        ok: false,
        message: `Config key "${key}" expects a JSON array.`,
      };
    }
    if (
      types.has('object') &&
      !types.has('array') &&
      (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    ) {
      return {
        ok: false,
        message: `Config key "${key}" expects a JSON object.`,
      };
    }
    return { ok: true, value: parsed };
  }

  // Nullable string (e.g. `['string', 'null']`) or mixed/no schema:
  // try JSON parse for booleans/numbers/arrays/objects, otherwise keep bare string.
  if (types.has('string')) {
    return { ok: true, value: rawValue };
  }
  try {
    return { ok: true, value: JSON.parse(rawValue) };
  } catch {
    return { ok: true, value: rawValue };
  }
}

/**
 * Checks whether a PermissionSet still has any unapproved scopes.
 */
export function hasMissingPermissions(
  permissions: Record<string, unknown> | undefined
): boolean {
  if (!permissions) return false;
  for (const value of Object.values(permissions)) {
    if (!value || typeof value !== 'object') continue;
    const rec = value as Record<string, unknown>;
    if (Array.isArray(rec.scopes) && rec.scopes.length > 0) return true;
    // Tree form: `{ [resource]: scopes[] }`
    for (const nested of Object.values(rec)) {
      if (Array.isArray(nested) && nested.length > 0) return true;
    }
  }
  return false;
}

export function sleep(msDelay: number, signal?: AbortSignal): Promise<void> {
  return new Promise(resolvePromise => {
    if (signal?.aborted) {
      resolvePromise();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolvePromise();
    }, msDelay);
    const onAbort = () => {
      clearTimeout(timer);
      resolvePromise();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function handleUnexpectedError(
  client: Client,
  json: boolean,
  err: unknown
): number {
  output.stopSpinner();
  if (isJsonErrorMode(client, json)) {
    return writeJsonFailure(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.INTERNAL_ERROR,
        message:
          'Unexpected error in vercel automations. This is a bug in Vercel CLI.',
      },
      1
    );
  }
  printError(err, client);
  return 1;
}
