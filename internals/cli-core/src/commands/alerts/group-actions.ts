import { randomUUID } from 'node:crypto';
import type Client from '../../util/client';
import output from '../../output-manager';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { validateJsonOutput } from '../../util/output-format';
import { isAPIError } from '../../util/errors-ts';
import { outputError } from '../../util/command-validation';
import {
  buildCommandWithGlobalFlags,
  outputAgentError,
} from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { packageName } from '../../util/pkg-name';
import { quoteShellArg } from '../../util/pagination';
import formatDate from '../../util/format-date';
import {
  effectsDigest,
  requireApproval,
  type ApprovalFlags,
} from '../../util/approval';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import {
  acknowledgeSubcommand,
  muteSubcommand,
  unacknowledgeSubcommand,
  unmuteSubcommand,
} from './command';
import { resolveGroupScope } from './resolve-group-scope';
import { MAX_MUTE_MS, MIN_MUTE_MS, parseMuteDuration } from './mute-duration';
import { getGroupTitle } from './format';
import {
  endsBefore,
  getMuteCoverage,
  getMuteRuleIds,
  getMutedActions,
  isAcknowledged,
} from './group-state';
import type { AlertGroup } from './types';
import type { AlertsTelemetryClient } from '../../util/telemetry/commands/alerts';

export { parseMuteDuration };

export type GroupActionVerb =
  | 'acknowledge'
  | 'unacknowledge'
  | 'mute'
  | 'unmute';

const SUBCOMMANDS = {
  acknowledge: acknowledgeSubcommand,
  unacknowledge: unacknowledgeSubcommand,
  mute: muteSubcommand,
  unmute: unmuteSubcommand,
} as const;

const DEFAULT_MUTE_DURATION = '24h';
/** `PATCH` accepts at most 100 rule IDs per `unmute` or `updateMute`. */
const MAX_RULE_IDS_PER_REQUEST = 100;
/**
 * Retries for the requests that set `expiresAt`. The expiry is computed once,
 * before the first request, so the backoff is capped (at most 2s + 2s per
 * request) to keep a retried request inside `EXPIRY_SLACK_MS`.
 */
const MUTE_RETRY = { retries: 2, maxTimeout: 2000 };
/**
 * Kept between the requested expiry and the API's 1m–365d bounds, which it
 * checks against its own clock when each request arrives. It covers clock
 * differences plus the capped retries of an `updateMute` and a `mute`.
 */
const EXPIRY_SLACK_MS = 30 * 1000;

/** The request that failed, so its error can say what may already be done. */
type RequestPhase = 'read' | 'ack' | 'mute' | 'updateMute' | 'unmute';

interface FailureContext {
  verb: GroupActionVerb;
  phase: RequestPhase;
  /** For batched requests: how many rule IDs were already handled. */
  progress?: { done: number; total: number };
  /** Whether mute creation is still required after updating existing rules. */
  createsMutes?: boolean;
  /** The `--detection` the mute targeted. */
  detection?: string;
}

interface GroupActionFlags extends ApprovalFlags {
  '--duration'?: string;
  '--detection'?: string;
  '--format'?: string;
  '--json'?: boolean;
}

interface MuteRule {
  ruleId: string;
  expiresAt?: number | null;
  [key: string]: unknown;
}

interface PatchResponse {
  type: 'ack' | 'mute' | 'unmute' | 'updateMute';
  group: AlertGroup;
  mutes?: MuteRule[];
  removedRuleIds?: string[];
}

/**
 * The `expiresAt` to send for a duration: kept inside the API's bounds with
 * some slack, and on a whole second, which is how the API stores it. Mutes
 * with the same group, target, and expiry are reused, so a whole second lets
 * a mute match the expiry just set on existing mutes.
 */
export function getMuteExpiresAt(
  durationMs: number | null,
  now = Date.now()
): number | null {
  if (durationMs === null) {
    return null;
  }
  const clamped = Math.min(
    Math.max(durationMs, MIN_MUTE_MS + EXPIRY_SLACK_MS),
    MAX_MUTE_MS - EXPIRY_SLACK_MS
  );
  return Math.ceil((now + clamped) / 1000) * 1000;
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function usageError(
  client: Client,
  jsonOutput: boolean,
  verb: GroupActionVerb,
  code: string,
  message: string
): number {
  outputAgentError(
    client,
    {
      status: 'error',
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message,
      next: [
        {
          command: buildCommandWithGlobalFlags(
            client.argv,
            `alerts ${verb} --help`
          ),
          when: `See valid \`alerts ${verb}\` usage`,
        },
      ],
    },
    2
  );
  outputError(client, jsonOutput, code, message);
  return 2;
}

function groupPath(groupId: string, teamId: string): string {
  const query = new URLSearchParams({ teamId });
  return `/alerts/v4/groups/${encodeURIComponent(groupId)}?${query.toString()}`;
}

function handleApiError(
  client: Client,
  jsonOutput: boolean,
  groupId: string,
  /** `status: 0` means no response arrived, such as a connection reset. */
  err: { status: number; code?: string; serverMessage?: string },
  { verb, phase, progress, detection, createsMutes }: FailureContext
): number {
  // Group IDs come from argv, so commands built from them are shell-quoted.
  const groupArg = quoteShellArg(groupId);
  const inspectCommand = `${packageName} alerts inspect ${groupArg}`;
  const changesMutes =
    phase === 'mute' || phase === 'updateMute' || phase === 'unmute';
  // The request may have been applied before the error, so repeating it could
  // apply it twice.
  const outcomeUnknown =
    changesMutes &&
    (err.status === 0 || err.status === 409 || err.status >= 500);
  const partial = Boolean(progress && progress.done > 0);
  const operation =
    phase === 'unmute'
      ? `unmuting alert group ${groupId}`
      : phase === 'updateMute'
        ? `updating the mutes on alert group ${groupId}`
        : `muting alert group ${groupId}`;

  let message: string;
  if (err.code === 'MISSING_REVISION') {
    message = `The API did not return a revision for alert group ${groupId}, so it can't be muted.`;
  } else if (
    partial &&
    progress &&
    (phase === 'unmute' || phase === 'updateMute')
  ) {
    // "Removed 100 of 150 mutes. 50 unknown." (or "failed")
    const remaining = progress.total - progress.done;
    message = `${phase === 'unmute' ? 'Removed' : 'Updated'} ${progress.done} of ${progress.total} mutes on alert group ${groupId}. ${remaining} ${outcomeUnknown ? 'unknown' : 'failed'}. Run \`${inspectCommand}\` before running this again.`;
  } else if (err.status === 403 && err.code === 'feature_not_enabled') {
    message = `Alert group actions are in limited preview and aren't enabled for this team yet.`;
  } else if (err.status === 403) {
    message = `You don't have permission to ${verb} alert group ${groupId}. ${
      verb === 'mute' || verb === 'unmute'
        ? 'Muting needs permission to manage alert rules in the project.'
        : 'Acknowledging needs permission to update alerts.'
    }`;
  } else if (
    err.status === 404 &&
    (phase === 'unmute' || phase === 'updateMute')
  ) {
    message = `Some mutes on alert group ${groupId} were already removed or have expired. Run \`${inspectCommand}\` to see its current mutes.`;
  } else if (err.status === 404 && phase === 'mute' && detection) {
    message = `The --detection value is not a detection in alert group ${groupId}. Run \`${inspectCommand}\` to see its detections.`;
  } else if (err.status === 404) {
    message = `Alert group ${groupId} was not found in this team.`;
  } else if (outcomeUnknown) {
    message = `Can't confirm whether ${operation} finished. ${
      err.status === 409
        ? 'Another change to its mutes is still in progress.'
        : err.status === 0
          ? 'The connection failed before a response arrived.'
          : `The alerts API returned ${err.status}.`
    } Run \`${inspectCommand}\` before running this again, so it isn't applied twice.`;
  } else if (err.status === 409) {
    message = `Alert group ${groupId} is already being updated. Try again in a moment.`;
  } else if (err.status === 412) {
    message = `Alert group ${groupId} changed while it was being muted. Run the command again.`;
  } else if (err.status === 429) {
    message = `The alerts API is rate limiting requests. Wait a moment, then run \`${inspectCommand}\` before running this again.`;
  } else {
    message = `Could not ${verb} the alert group. Re-run with --debug for details.`;
  }
  if (partial && progress && phase === 'mute') {
    message += ` The ${progress.done} existing mutes were already updated.`;
  }

  const reason = partial
    ? AGENT_REASON.PARTIAL_FAILURE
    : outcomeUnknown
      ? AGENT_REASON.UNKNOWN_OUTCOME
      : err.status === 401
        ? 'not_authorized'
        : err.status === 403
          ? 'forbidden'
          : err.status === 404
            ? AGENT_REASON.NOT_FOUND
            : err.status === 429
              ? 'rate_limited'
              : AGENT_REASON.API_ERROR;
  const code = partial
    ? 'PARTIAL_FAILURE'
    : outcomeUnknown
      ? 'UNKNOWN_OUTCOME'
      : err.code || 'API_ERROR';
  const inspectStep = {
    command: buildCommandWithGlobalFlags(
      client.argv,
      `alerts inspect ${groupArg}`
    ),
    when: 'Check the alert group before retrying',
  };
  const scopeError =
    (err.status === 403 && err.code !== 'feature_not_enabled') ||
    (err.status === 404 &&
      phase !== 'unmute' &&
      phase !== 'updateMute' &&
      !detection);
  outputAgentError(
    client,
    {
      status: 'error',
      reason,
      message,
      ...(changesMutes
        ? {
            data: {
              groupId,
              // This describes the failed phase, not earlier successful
              // batches. Keep those confirmed changes separately below.
              remote: outcomeUnknown ? 'unknown' : 'none',
              phase,
              ...(progress
                ? phase === 'mute'
                  ? {
                      updatedMutes: {
                        succeeded: progress.done,
                        total: progress.total,
                      },
                    }
                  : {
                      succeeded: progress.done,
                      total: progress.total,
                      failed: outcomeUnknown
                        ? 0
                        : progress.total - progress.done,
                      unknown: outcomeUnknown
                        ? progress.total - progress.done
                        : 0,
                    }
                : {}),
              ...(createsMutes
                ? {
                    createMute:
                      phase === 'mute' && err.code !== 'MISSING_REVISION'
                        ? outcomeUnknown
                          ? 'unknown'
                          : 'failed'
                        : 'not_started',
                  }
                : {}),
            },
          }
        : {}),
      ...(outcomeUnknown || partial ? { retryable: false } : {}),
      ...(scopeError
        ? {
            hint: 'Confirm team scope; use --scope <team-slug> if the group belongs to another team.',
            next: [
              {
                command: buildCommandWithGlobalFlags(client.argv, 'whoami'),
                when: 'See current user and team',
              },
              inspectStep,
            ],
          }
        : changesMutes || err.status === 404
          ? { next: [inspectStep] }
          : {}),
    },
    1
  );
  return outputError(client, jsonOutput, code, message);
}

function printJson(client: Client, document: unknown): number {
  client.stdout.write(`${JSON.stringify(document, null, 2)}\n`);
  return 0;
}

/**
 * Writes the group ID to stdout so scripts can capture it. An interactive
 * terminal already shows it in the receipt.
 */
function printStdoutIdentifier(client: Client, id: string): void {
  if (client.stdout.isTTY && !client.nonInteractive) return;
  client.stdout.write(`${remoteText(id)}\n`);
}

function inspectNext(client: Client, groupId: string) {
  return [
    {
      command: buildCommandWithGlobalFlags(
        client.argv,
        `alerts inspect ${quoteShellArg(groupId)}`
      ),
      when: 'Inspect the alert group',
    },
  ];
}

/** The value of the receipt's `Until` row. */
function formatExpiry(expiresAt: number | null | undefined): string {
  return typeof expiresAt === 'number' ? formatDate(expiresAt) : 'unmuted';
}

function getGroupMutePatterns(group: AlertGroup): string[] {
  return [
    ...new Set(
      (group.alerts ?? []).map(alert =>
        JSON.stringify([alert.projectId ?? group.projectId, alert.detectionKey])
      )
    ),
  ].sort();
}

/** Bind approval to mutation effects, not detection IDs or display metadata. */
function muteChangeDigest(
  group: AlertGroup,
  teamId: string,
  groupId: string,
  verb: 'mute' | 'unmute',
  flags: GroupActionFlags,
  affectedRuleIds: string[]
): string {
  const detection = flags['--detection']?.trim();
  const selected = detection
    ? group.alerts?.find(alert => alert.id === detection)
    : undefined;
  const mutedActions = getMutedActions(group);
  const rules = mutedActions
    .flatMap(action =>
      action.ruleIds.map(ruleId => ({
        ruleId,
        expiresAt: action.expiresAt,
      }))
    )
    .sort((a, b) => a.ruleId.localeCompare(b.ruleId));
  return effectsDigest({
    teamId,
    groupId,
    canonicalGroupId: group.id,
    projectId: group.projectId,
    verb,
    ...(verb === 'mute'
      ? {
          duration: flags['--duration'] ?? DEFAULT_MUTE_DURATION,
          detection,
          target: detection
            ? selected && {
                projectId: selected.projectId ?? group.projectId,
                detectionKey: selected.detectionKey,
              }
            : {
                revision: group.revision,
                patterns: getGroupMutePatterns(group),
              },
        }
      : {}),
    // --detection only creates a mute; it does not change existing rules.
    mutes:
      verb === 'mute' && detection
        ? undefined
        : {
            rules,
            detectionKeys: [
              ...new Set(mutedActions.flatMap(action => action.detectionKeys)),
            ].sort(),
            ...(verb === 'mute' ? { coverage: getMuteCoverage(group) } : {}),
          },
    affectedRuleIds: [...affectedRuleIds].sort(),
  });
}

function muteEffectsChanged(client: Client, jsonOutput: boolean): number {
  const message =
    'The alert group or its mute effects changed while approval was pending. Nothing was changed. Run the command again to review the current rules.';
  outputAgentError(
    client,
    {
      status: 'error',
      reason: AGENT_REASON.EFFECTS_CHANGED,
      message,
      retryable: false,
    },
    1
  );
  return outputError(client, jsonOutput, 'EFFECTS_CHANGED', message);
}

async function approveMuteChange(
  client: Client,
  group: AlertGroup,
  teamId: string,
  groupId: string,
  verb: 'mute' | 'unmute',
  flags: GroupActionFlags,
  jsonOutput: boolean,
  effects: string[],
  affectedRuleIds = getMuteRuleIds(group)
): Promise<AlertGroup | number> {
  const digest = muteChangeDigest(
    group,
    teamId,
    groupId,
    verb,
    flags,
    affectedRuleIds
  );
  const approval = await requireApproval(
    client,
    SUBCOMMANDS[verb].consequence,
    {
      kind: 'change',
      action: verb === 'mute' ? 'change mute rules' : 'remove mute rules',
      noun: 'alert group',
      target: groupId,
      identifier: 'ID',
      team: remoteText(teamId),
      effects,
      digest,
    },
    flags
  );
  if (!approval.approved) return approval.exitCode;

  // A prompt gives other users time to change shared rules. Never apply a
  // stale preview, or silently include rules created while it was open.
  if (approval.prompted) {
    const latest = await client.fetch<AlertGroup>(groupPath(groupId, teamId));
    if (
      muteChangeDigest(
        latest,
        teamId,
        groupId,
        verb,
        flags,
        affectedRuleIds
      ) !== digest
    ) {
      return muteEffectsChanged(client, jsonOutput);
    }
    return latest;
  }
  return group;
}

export default async function groupAction(
  client: Client,
  argv: string[],
  verb: GroupActionVerb,
  tracking: { telemetry: AlertsTelemetryClient; subcommandOriginal: string }
): Promise<number> {
  const { telemetry, subcommandOriginal } = tracking;
  if (verb === 'acknowledge') {
    telemetry.trackCliSubcommandAcknowledge(subcommandOriginal);
  } else if (verb === 'unacknowledge') {
    telemetry.trackCliSubcommandUnacknowledge(subcommandOriginal);
  } else if (verb === 'mute') {
    telemetry.trackCliSubcommandMute(subcommandOriginal);
  } else {
    telemetry.trackCliSubcommandUnmute(subcommandOriginal);
  }

  const subcommand = SUBCOMMANDS[verb];
  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(subcommand.options)
    );
  } catch (err) {
    outputAgentError(
      client,
      {
        status: 'error',
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: err instanceof Error ? err.message : String(err),
        next: [
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              `alerts ${verb} --help`
            ),
            when: `See valid \`alerts ${verb}\` usage`,
          },
        ],
      },
      2
    );
    printError(err);
    return 2;
  }

  const flags = parsedArgs.flags as GroupActionFlags;
  telemetry.trackCliArgumentGroup(parsedArgs.args[0]);
  telemetry.trackCliOptionDuration(flags['--duration']);
  telemetry.trackCliOptionDetection(flags['--detection']);
  telemetry.trackCliOptionFormat(flags['--format']);
  telemetry.trackCliFlagJson(flags['--json']);
  telemetry.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetry.trackCliOptionEffectsDigest(flags['--effects-digest']);
  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    return usageError(
      client,
      false,
      verb,
      'INVALID_FORMAT',
      formatResult.error
    );
  }
  const jsonOutput = formatResult.jsonOutput;

  const groupId = parsedArgs.args[0];
  if (!groupId) {
    outputAgentError(
      client,
      {
        status: 'error',
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        message: `Missing group. Example: ${packageName} alerts ${verb} <group>`,
        next: [
          {
            command: buildCommandWithGlobalFlags(client.argv, 'alerts'),
            when: 'List alert groups to find a group ID',
          },
        ],
      },
      2
    );
    return outputError(
      client,
      jsonOutput,
      'MISSING_ARGUMENTS',
      `Missing group. Usage: \`${packageName} alerts ${verb} <group>\``
    );
  }
  if (parsedArgs.args.length > 1) {
    return usageError(
      client,
      jsonOutput,
      verb,
      'INVALID_ARGUMENTS',
      `\`alerts ${verb}\` takes one group. Received: ${parsedArgs.args.join(' ')}`
    );
  }

  // Validate local input before any remote call.
  let muteMs: number | null = null;
  if (verb === 'mute') {
    const duration = parseMuteDuration(
      flags['--duration'] ?? DEFAULT_MUTE_DURATION
    );
    if (!duration.valid) {
      return usageError(
        client,
        jsonOutput,
        verb,
        'INVALID_DURATION',
        duration.message
      );
    }
    muteMs = duration.ms;
    if (flags['--detection'] !== undefined && !flags['--detection'].trim()) {
      return usageError(
        client,
        jsonOutput,
        verb,
        'INVALID_ARGUMENTS',
        '`--detection` requires a detection ID.'
      );
    }
  }

  const scope = await resolveGroupScope(client, {
    jsonOutput,
    command: `alerts ${verb} ${quoteShellArg(groupId)}`,
  });
  if (typeof scope === 'number') {
    return scope;
  }
  const path = groupPath(groupId, scope.teamId);
  const showProgress = !jsonOutput && !client.nonInteractive;

  const failure: FailureContext = { verb, phase: 'read' };
  try {
    if (showProgress) output.spinner('Fetching alert group…');
    const current = await client.fetch<AlertGroup>(path);
    output.stopSpinner();
    const id = remoteText(current.id || groupId);
    // Suggested commands use the caller's selector, not an untrusted API ID.
    const groupArg = quoteShellArg(groupId);

    if (verb === 'acknowledge' || verb === 'unacknowledge') {
      const ack = verb === 'acknowledge';
      if (isAcknowledged(current) === ack) {
        if (jsonOutput) {
          return printJson(client, { group: current, outcome: 'unchanged' });
        }
        output.print(
          `  Alert group ${id} is already ${ack ? 'acknowledged' : 'not acknowledged'}.\n`
        );
        printStdoutIdentifier(client, id);
        return 0;
      }

      if (showProgress) {
        output.spinner(
          ack ? 'Acknowledging alert group…' : 'Unacknowledging alert group…'
        );
      }
      failure.phase = 'ack';
      const result = await client.fetch<PatchResponse>(path, {
        method: 'PATCH',
        body: { type: 'ack', ack },
      });
      output.stopSpinner();
      const outcome = ack ? 'acknowledged' : 'unacknowledged';
      if (jsonOutput) {
        return printJson(client, {
          group: result.group,
          outcome,
          next: inspectNext(client, groupId),
        });
      }
      printAlignedLabel(ack ? 'Acknowledged' : 'Unacknowledged', id, {
        gutter: '✓',
      });
      printAlignedLabel(
        'Title',
        remoteText(getGroupTitle(result.group ?? current))
      );
      printStdoutIdentifier(client, id);
      return 0;
    }

    if (verb === 'mute') {
      const detection = flags['--detection']?.trim();
      failure.detection = detection;
      const warnings: Array<{ reason: string; message: string }> = [];
      if (detection) {
        const target = current.alerts?.find(alert => alert.id === detection);
        if (current.alerts && !target) {
          return usageError(
            client,
            jsonOutput,
            verb,
            'INVALID_ARGUMENTS',
            `The --detection value is not a detection in alert group ${id}. Run \`${packageName} alerts inspect ${groupArg}\` to see its detections.`
          );
        }
        // The API reuses a mute only when its expiry matches, so a detection
        // that is already muted gets a second mute and stays muted until the
        // later one ends.
        const existing = getMutedActions(current).find(
          action =>
            target?.detectionKey !== undefined &&
            action.detectionKeys.includes(target.detectionKey)
        );
        if (existing) {
          warnings.push({
            reason: 'already_muted',
            message: `This detection is already muted ${typeof existing.expiresAt === 'number' ? `until ${formatDate(existing.expiresAt)}` : 'until it is unmuted'}. It stays muted until the later of the two mutes ends; run \`${packageName} alerts unmute ${groupArg}\` first to shorten it.`,
          });
        }
      }
      let expiresAt = getMuteExpiresAt(muteMs);
      // Mutes already created from this group that end sooner get the new
      // expiry, so muting again extends how long the group stays muted. Mutes
      // that already last longer (possibly set by someone else, or until
      // unmuted) are left alone: shortening them takes an explicit unmute.
      const existingMutes = detection ? [] : getMutedActions(current);
      const existingRuleIds = [
        ...new Set(
          existingMutes
            .filter(mute => endsBefore(mute.expiresAt, expiresAt))
            .flatMap(mute => mute.ruleIds)
        ),
      ];
      const longerMutes = existingMutes.filter(mute =>
        endsBefore(expiresAt, mute.expiresAt)
      );
      const longerRuleIds = [
        ...new Set(longerMutes.flatMap(mute => mute.ruleIds)),
      ].filter(ruleId => !existingRuleIds.includes(ruleId));
      // A group that isn't fully muted gets a new mute for all its detections,
      // which also overlaps the longer mutes left alone below.
      const createsMutes =
        Boolean(detection) ||
        existingMutes.length === 0 ||
        getMuteCoverage(current) !== 'all';
      failure.createsMutes = createsMutes;
      // Validate the create precondition before changing any existing mutes.
      // Throw through the common error path so spinners and agent output are
      // handled in the same way as request failures.
      if (createsMutes && !current.revision) {
        failure.phase = 'mute';
        throw Object.assign(new Error('Missing alert group revision'), {
          status: 400,
          code: 'MISSING_REVISION',
        });
      }
      if (longerRuleIds.length > 0) {
        const lastsForever = longerMutes.some(mute => mute.expiresAt === null);
        const latest = Math.max(
          ...longerMutes
            .map(mute => mute.expiresAt)
            .filter((at): at is number => typeof at === 'number')
        );
        const count = longerRuleIds.length;
        warnings.push({
          reason: 'longer_mute_kept',
          message: `${count} existing ${count === 1 ? 'mute already lasts' : 'mutes already last'} ${lastsForever ? 'until unmuted' : `until ${formatDate(latest)}`}, so ${count === 1 ? 'it was' : 'they were'} left as is.${createsMutes ? ` The new mute also covers ${count === 1 ? 'its detections' : 'their detections'}, which stay muted until the longer ${count === 1 ? 'mute ends' : 'mutes end'}.` : ''} Run \`${packageName} alerts unmute ${groupArg}\` first to shorten ${count === 1 ? 'it' : 'them'}.`,
        });
      }
      const mutesById = new Map<string, MuteRule>();
      let group = current;

      if (createsMutes || existingRuleIds.length > 0) {
        // Approve a duration, not a timestamp that can expire while a person
        // reads the preview. Start the duration after approval and its reread.
        const durationDescription =
          muteMs === null
            ? 'until unmuted'
            : `for ${remoteText((flags['--duration'] ?? DEFAULT_MUTE_DURATION).trim().toLowerCase())} after approval`;
        const approvedGroup = await approveMuteChange(
          client,
          current,
          scope.teamId,
          groupId,
          'mute',
          flags,
          jsonOutput,
          [
            `Alert group ${remoteText(groupId)} belongs to project ${remoteText(current.projectId ?? 'unknown')} in team ${remoteText(scope.teamId)}.`,
            ...existingRuleIds.map(
              ruleId =>
                `Extends mute rule ${remoteText(ruleId)} to last ${durationDescription}.`
            ),
            ...(createsMutes
              ? [
                  detection
                    ? `Mutes the pattern for detection ${remoteText(detection)} ${durationDescription}.`
                    : `Mutes the group's ${getGroupMutePatterns(current).length} distinct project/detection patterns ${durationDescription}.`,
                ]
              : []),
            'Matching future detections in the project are suppressed, including in other alert groups.',
            'Existing rules may have been created by other users.',
            ...(existingRuleIds.length > 0
              ? [
                  'Extending a monitor-wide mute also suppresses detections in the other projects covered by that monitor.',
                ]
              : []),
          ],
          existingRuleIds
        );
        if (typeof approvedGroup === 'number') return approvedGroup;
        group = approvedGroup;

        expiresAt = getMuteExpiresAt(muteMs);
        const refreshedRuleIds = new Set(
          existingMutes
            .filter(mute => endsBefore(mute.expiresAt, expiresAt))
            .flatMap(mute => mute.ruleIds)
        );
        // A previously longer mute can fall below the new expiry during the
        // prompt. Do not extend an extra rule the person did not preview.
        if (
          refreshedRuleIds.size !== existingRuleIds.length ||
          existingRuleIds.some(ruleId => !refreshedRuleIds.has(ruleId))
        ) {
          return muteEffectsChanged(client, jsonOutput);
        }
      }

      // Keep the approved pattern set even if an update response includes new
      // detections. Expiry-only updates do not change the group's revision.
      const approvedRevision = group.revision ?? current.revision!;
      if (existingRuleIds.length > 0) {
        if (showProgress) output.spinner('Updating mutes…');
        failure.phase = 'updateMute';
        failure.progress = { done: 0, total: existingRuleIds.length };
        for (const ruleIds of chunk(
          existingRuleIds,
          MAX_RULE_IDS_PER_REQUEST
        )) {
          const result = await client.fetch<PatchResponse>(path, {
            method: 'PATCH',
            body: { type: 'updateMute', ruleIds, expiresAt },
            retry: MUTE_RETRY,
            // Waiting out a rate limit could push a short mute's expiry past
            // the API's minimum, so report it instead.
            bailOn429: true,
          });
          for (const mute of result.mutes ?? []) {
            mutesById.set(mute.ruleId, mute);
          }
          group = result.group ?? group;
          failure.progress.done += ruleIds.length;
        }
        // Left set, so a failed mute below still reports these updates.
      }

      // Create mutes for the detections the existing ones don't cover. Those
      // the updated mutes already target are reused, since they now have the
      // same expiry.
      if (createsMutes) {
        if (showProgress) output.spinner('Muting alert group…');
        failure.phase = 'mute';
        const result = await client.fetch<PatchResponse>(path, {
          method: 'PATCH',
          headers: {
            'If-Match': approvedRevision,
            // Reused on retries so a request that already succeeded is replayed
            // instead of creating its mutes again.
            'Idempotency-Key': randomUUID(),
          },
          body: {
            type: 'mute',
            expiresAt,
            ...(detection ? { detectionId: detection } : {}),
          },
          // Safe to retry: the same key replays the first result.
          retry: MUTE_RETRY,
          bailOn429: true,
        });
        for (const mute of result.mutes ?? []) {
          mutesById.set(mute.ruleId, mute);
        }
        group = result.group ?? group;
      }
      output.stopSpinner();

      const mutes = [...mutesById.values()];
      const outcome = createsMutes
        ? 'muted'
        : existingRuleIds.length > 0
          ? 'updated'
          : 'unchanged';
      if (jsonOutput) {
        return printJson(client, {
          group,
          mutes,
          outcome,
          ...(warnings.length > 0 ? { warnings } : {}),
          next: inspectNext(client, groupId),
        });
      }
      if (outcome === 'unchanged') {
        output.print(
          `  Alert group ${id} is already muted for at least that long.\n`
        );
        for (const warning of warnings) {
          output.warning(warning.message);
        }
        printStdoutIdentifier(client, id);
        return 0;
      }
      // The receipt shows the expiry of the mutes this command set, not the
      // earliest expiry on the group, which can include unrelated mutes.
      const returnedExpiry = mutes.find(
        mute => mute.expiresAt !== undefined
      )?.expiresAt;
      printAlignedLabel(createsMutes ? 'Muted' : 'Mute updated', id, {
        gutter: '✓',
      });
      printAlignedLabel('Title', remoteText(getGroupTitle(group)));
      printAlignedLabel(
        'Until',
        formatExpiry(returnedExpiry !== undefined ? returnedExpiry : expiresAt)
      );
      if (detection) {
        printAlignedLabel('Detection', remoteText(detection));
      }
      if (existingRuleIds.length > 0) {
        printAlignedLabel(
          'Updated',
          `${existingRuleIds.length} existing ${existingRuleIds.length === 1 ? 'mute' : 'mutes'}`
        );
      }
      output.print(
        '\n  Matching future detections in the project are suppressed, including in other alert groups.\n'
      );
      for (const warning of warnings) {
        output.warning(warning.message);
      }
      printStdoutIdentifier(client, id);
      return 0;
    }

    // unmute
    const ruleIds = getMuteRuleIds(current);
    if (ruleIds.length === 0) {
      if (jsonOutput) {
        return printJson(client, {
          group: current,
          removedRuleIds: [],
          outcome: 'unchanged',
        });
      }
      output.print(
        `  Alert group ${id} has no mutes created from it that you can read.\n`
      );
      printStdoutIdentifier(client, id);
      return 0;
    }

    const approvedGroup = await approveMuteChange(
      client,
      current,
      scope.teamId,
      groupId,
      'unmute',
      flags,
      jsonOutput,
      [
        `Removes ${ruleIds.length} mute ${ruleIds.length === 1 ? 'rule' : 'rules'} created from this group in team ${remoteText(scope.teamId)}, including rules created by other users.`,
        `The group belongs to project ${remoteText(current.projectId ?? 'unknown')}. Monitor-wide mutes can also affect other projects.`,
        ...ruleIds.map(ruleId => `Removes mute rule ${remoteText(ruleId)}.`),
        'Future matching detections will no longer be suppressed by these rules, including in other alert groups.',
      ]
    );
    if (typeof approvedGroup === 'number') return approvedGroup;

    if (showProgress) output.spinner('Unmuting alert group…');
    failure.phase = 'unmute';
    failure.progress = { done: 0, total: ruleIds.length };
    let group = approvedGroup;
    const removedRuleIds: string[] = [];
    for (const batch of chunk(ruleIds, MAX_RULE_IDS_PER_REQUEST)) {
      // Not retried: a retry after a removal that landed would fail with 404
      // because its rules no longer exist.
      const result = await client.fetch<PatchResponse>(path, {
        method: 'PATCH',
        body: { type: 'unmute', ruleIds: batch },
        retry: { retries: 0 },
      });
      removedRuleIds.push(...(result.removedRuleIds ?? batch));
      group = result.group ?? group;
      failure.progress.done = removedRuleIds.length;
    }
    output.stopSpinner();
    if (jsonOutput) {
      return printJson(client, {
        group,
        removedRuleIds,
        outcome: 'unmuted',
        next: inspectNext(client, groupId),
      });
    }
    printAlignedLabel('Unmuted', id, { gutter: '✓' });
    printAlignedLabel('Title', remoteText(getGroupTitle(group)));
    printAlignedLabel(
      'Removed',
      `${removedRuleIds.length} ${removedRuleIds.length === 1 ? 'mute' : 'mutes'}`
    );
    printStdoutIdentifier(client, id);
    return 0;
  } catch (err) {
    output.stopSpinner();
    if (isAPIError(err)) {
      return handleApiError(client, jsonOutput, groupId, err, failure);
    }
    // A request that failed without a response (a connection reset) may still
    // have been applied, so it is reported like a server error.
    if (
      failure.phase === 'mute' ||
      failure.phase === 'updateMute' ||
      failure.phase === 'unmute'
    ) {
      output.debug(err);
      return handleApiError(
        client,
        jsonOutput,
        groupId,
        { status: 0, code: 'NETWORK_ERROR' },
        failure
      );
    }
    throw err;
  }
}
