import type { TraceEvent } from '@vercel/build-utils';
import type { AuthConfig } from '@vercel/cli-config';
import CiInfo from 'ci-info';
import type { DpopChallengeError } from '../dpop';
import { peekCliError, UNCLASSIFIED_ERROR_CODE } from './cli-error';
import { launchTags, readLaunch } from './launch';

// The bridge drops the whole span when any tag fails this check.
const BRIDGE_TAG = /^[a-zA-Z0-9_.:-]{1,80}$/;

// The bridge's `error_code` rule; a code it would reject drops the whole span.
const ERROR_CODE = /^[A-Za-z][A-Za-z0-9_-]{0,79}$/;

// The bridge's `invocation_id` rule, which `session_id` shares.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What a command authenticates its requests with: a DPoP login, a saved login
 * without DPoP, a token from `--token` or `VERCEL_TOKEN`, or nothing.
 */
export type AuthMode = 'dpop' | 'login' | 'token' | 'none';

export function getAuthMode(
  authConfig: Pick<AuthConfig, 'token' | 'tokenSource' | 'dpop'> | undefined
): AuthMode {
  if (!authConfig?.token) return 'none';
  if (authConfig.tokenSource) return 'token';
  return authConfig.dpop ? 'dpop' : 'login';
}

/**
 * What a command started with, since a command can remove its login (a
 * refused refresh, `vc logout`). A command that started with nothing reports
 * the login it saved while it ran (`vc login`), and never a token that is not
 * saved, such as the token of an anonymous deploy.
 */
export function getCommandAuthMode(
  atStart: AuthMode | undefined,
  atEnd:
    | Pick<AuthConfig, 'token' | 'tokenSource' | 'dpop' | 'skipWrite'>
    | undefined
): AuthMode {
  if (atStart && atStart !== 'none') return atStart;
  return atEnd?.skipWrite ? 'none' : getAuthMode(atEnd);
}

interface CommandTraceContext {
  command: string;
  invocationId: string;
  /** The telemetry session, which spans commands run close together on one machine. */
  sessionId?: string;
  cliVersion: string;
  releaseChannel: string;
  isAgent: boolean;
  agentName?: string;
  exitCode: number;
  completion: 'completed' | 'process_exit';
  startupDurationMs?: number;
  /** Set when the CLI's top-level handler caught the command's error. */
  errorSource?: 'caught';
  /** The fixed subcommand name from the command's telemetry, never user input. */
  subcommand?: string;
  auth?: AuthMode;
  /**
   * The error of the last DPoP challenge that ended a request of this command.
   * Requests that `@vercel/client` or `vc sandbox` send are not covered.
   */
  dpopChallenge?: DpopChallengeError;
}

/**
 * Time from `vc.js` entry in this process to now, minus `excludedMs` (time spent
 * waiting on the user). Node bootstrap before the entry, and the Node launcher
 * that spawns a native binary, are not included.
 */
export function getStartupDurationMs(excludedMs = 0): number | undefined {
  const entryAt = Reflect.get(globalThis, Symbol.for('vercel.cli.entry-at'));
  return typeof entryAt === 'number'
    ? Math.max(0, performance.now() - entryAt - excludedMs)
    : undefined;
}

function getOutcome({ exitCode, completion }: CommandTraceContext) {
  if (exitCode === 130) return 'canceled';
  if (exitCode !== 0) return 'failure';
  // `process.exit(0)` mid-command does not tell us whether the command succeeded.
  return completion === 'process_exit' ? 'unknown' : 'success';
}

/**
 * Builds the telemetry copy of the local `vc.cli.command` span. Only its timing
 * is reused; the local tags stay out, since `vc build` uploads them in
 * `.vercel/output/diagnostics`.
 */
export function toCommandTrace(
  event: TraceEvent,
  context: CommandTraceContext
): TraceEvent {
  const tags: Record<string, string> = {
    command: context.command,
    invocation_id: context.invocationId,
    cli_version: context.cliVersion,
    release_channel: context.releaseChannel,
    platform: process.platform,
    arch: process.arch,
    is_agent: String(context.isAgent),
    exit_code: String(context.exitCode),
    completion: context.completion,
    outcome: getOutcome(context),
  };
  if (tags.outcome === 'failure') {
    const details = peekCliError();
    tags.error_code =
      details?.code && ERROR_CODE.test(details.code)
        ? details.code
        : UNCLASSIFIED_ERROR_CODE;
    tags.error_source =
      context.errorSource ?? (details ? 'recorded' : 'unknown');
    if (context.dpopChallenge) {
      tags.dpop_challenge = context.dpopChallenge;
    }
  }
  if (context.auth) {
    tags.auth = context.auth;
  }
  // `AI_AGENT` can hold any custom name.
  if (context.agentName && BRIDGE_TAG.test(context.agentName)) {
    tags.agent_name = context.agentName;
  }
  if (context.sessionId && UUID.test(context.sessionId)) {
    tags.session_id = context.sessionId;
  }
  if (CiInfo.id) {
    tags.ci = CiInfo.id;
  }
  if (context.subcommand && BRIDGE_TAG.test(context.subcommand)) {
    tags.subcommand = context.subcommand;
  }
  if (context.startupDurationMs !== undefined) {
    tags.startup_duration_ms = context.startupDurationMs.toFixed(3);
  }
  // Which runtime ran (native binary or this package's JS CLI) and, after a
  // failed native binary download, why. Allowlisted values only.
  Object.assign(tags, launchTags(readLaunch()));
  return {
    id: event.id,
    name: event.name,
    timestamp: event.timestamp,
    startTime: event.startTime,
    duration: event.duration,
    tags,
  };
}

// Span names come from code, e.g. `vc.cli.api.request` or `vc.getFiles`.
const SPAN_NAME = /^vc(?:\.[a-zA-Z0-9_.]{1,77})?$/;
// Only these tags leave the machine, each reduced to a safe value; the rest
// stay in the local trace. `error` can hold a raw message locally (for example
// a failed builder install), so only its presence is sent.
const safeCount = (value: string) =>
  /^(0|[1-9][0-9]{0,15})$/.test(value) && Number.isSafeInteger(Number(value))
    ? value
    : undefined;
const SAFE_TAGS: Record<string, (value: string) => string | undefined> = {
  phase: value => (BRIDGE_TAG.test(value) ? value : undefined),
  http_method: value => (/^[A-Z]{1,7}$/.test(value) ? value : undefined),
  http_route: value =>
    /^[a-z0-9/:*_-]{1,80}$/i.test(value) ? value : undefined,
  http_status_code: value =>
    /^[1-5][0-9]{2}$/.test(value) ? value : undefined,
  error: () => 'true',
  file_count: safeCount,
  byte_count: safeCount,
  function_count: safeCount,
  layer_count: safeCount,
  attempt: safeCount,
  dropped_spans: safeCount,
  cache_hit: value => (['true', 'false'].includes(value) ? value : undefined),
  deployment_state: value =>
    [
      'INITIALIZING',
      'ANALYZING',
      'BUILDING',
      'DEPLOYING',
      'READY',
      'QUEUED',
      'CANCELED',
      'ERROR',
    ].includes(value)
      ? value
      : undefined,
};
const MAX_SPANS = 1000;

/**
 * Recorded operations keep their original parents, except that work started
 * while the command ran is nested under the command span instead of the run.
 * Only the correlation root is added.
 */
export function localWaterfall(
  command: TraceEvent,
  events: TraceEvent[]
): TraceEvent[] {
  const runId = command.parentId;
  if (!runId) return [];
  const candidates = events.filter(
    event =>
      event.name !== 'vc.cli.command' &&
      event.id !== runId &&
      SPAN_NAME.test(event.name)
  );
  const byId = new Map(candidates.map(event => [event.id, event]));
  const selected = new Map<string, TraceEvent>();
  for (const span of candidates) {
    const chain: TraceEvent[] = [];
    const seen = new Set<string>();
    let current: TraceEvent | undefined = span;
    let complete = false;
    while (current) {
      if (seen.has(current.id) || chain.length >= 31) break;
      seen.add(current.id);
      chain.push(current);
      if (current.parentId === runId || current.parentId === command.id) {
        complete = true;
        break;
      }
      current = byId.get(current.parentId ?? '');
    }
    const missing = chain.filter(ancestor => !selected.has(ancestor.id));
    if (!complete || selected.size + missing.length > MAX_SPANS) continue;
    for (const ancestor of missing.reverse())
      selected.set(ancestor.id, ancestor);
  }
  const commandEnd = command.timestamp + command.duration;
  const spans = [...selected.values()]
    .sort((a, b) => a.timestamp - b.timestamp)
    .map(span => ({
      id: span.id,
      name: span.name,
      timestamp: span.timestamp,
      startTime: span.startTime,
      duration: span.duration,
      parentId:
        span.parentId === runId &&
        span.timestamp >= command.timestamp &&
        span.timestamp < commandEnd
          ? command.id
          : span.parentId,
      tags: Object.fromEntries(
        Object.entries(SAFE_TAGS).flatMap(([key, safe]) => {
          const value = span.tags[key] && safe(span.tags[key]);
          return value ? [[key, value]] : [];
        })
      ),
    }));
  if (!spans.length) return [];
  const start = Math.min(
    command.timestamp,
    ...spans.map(span => span.timestamp)
  );
  const end = Math.max(
    command.timestamp + command.duration,
    ...spans.map(span => span.timestamp + span.duration)
  );
  return [
    {
      id: runId,
      name: 'vc.cli.run',
      timestamp: start,
      startTime:
        command.startTime + Math.floor((start - command.timestamp) / 1000),
      duration: end - start,
      tags:
        selected.size < candidates.length
          ? { dropped_spans: String(candidates.length - selected.size) }
          : {},
    },
    ...spans,
  ];
}
