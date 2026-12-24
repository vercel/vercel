import { createHash, randomUUID } from 'node:crypto';
import { getPlatformEnv } from '@vercel/build-utils';
import type Client from '../client';
import output from '../../output-manager';
import { canPrompt } from '../can-prompt';
import { parseArguments } from '../get-args';
import getTeams from '../teams/get-teams';
import { packageName } from '../pkg-name';
import { quoteWindowsArg } from '../flags/quote-arg';
import { quoteShellArg } from '../pagination';
import { stripSensitiveAuthArgs } from '../redact-args';
import { formatUsd } from '../budget/api';
import { printAlignedLabel } from '../output/print-aligned-label';
import { wantsMachineReadableOutput } from '../output-format';
import type { DeprecatedOptionWarning } from '../renamed-option';
import {
  shouldEmitNonInteractiveCommandError,
  writeActionRequired,
  writeAgentError,
} from '../agent-output';
import {
  AGENT_ACTION,
  AGENT_REASON,
  AGENT_STATUS,
} from '../agent-output-constants';
import { recordCliError } from '../telemetry/cli-error';
import {
  amountMatchesPrice,
  formatAmountArg,
  parseAmount,
} from '../domains/domain-charge';
import type {
  ApprovalDetails,
  ApprovalFlags,
  ApprovalOptions,
  ApprovalResult,
  ApprovalTeam,
  Consequence,
  LegacyBehavior,
  PurchaseDetails,
  TargetApprovalDetails,
} from './types';

export type {
  ApprovalDetails,
  ApprovalFlags,
  ApprovalOptions,
  ApprovalResult,
  ApprovalTeam,
  ArchiveDetails,
  ChangeDetails,
  Consequence,
  DeleteDetails,
  EmptyDetails,
  LegacyBehavior,
  PurchaseDetails,
  RemoveDetails,
  RevokeDetails,
  TargetApprovalDetails,
} from './types';

/** Options that approve, and the old ones a follow-up command drops. */
const APPROVAL_OPTIONS = new Set([
  '--confirm-name',
  '--amount',
  '--effects-digest',
]);
const LEGACY_CONSENT_FLAGS = new Set(['--yes', '-y', '--confirm']);

/** One approval once its consequence is applied to its details. */
interface Approval {
  consequence: Consequence;
  /** The action as a verb phrase, for headlines: `delete project acme-web`. */
  action: string;
  /** The y/N question. */
  question: string;
  /** For severe work, the prompt a person answers by typing `target`. */
  typedName?: { prompt: string; target: string };
  /** Rows of a person's preview. */
  rows: (agent: boolean) => Promise<Array<[string, string]>>;
  /** What happens, one sentence each, ending with the "can't undo" line. */
  effects: string[];
  /** One sentence for a hint, when the effects are too many to join. */
  summary?: string;
  /** The options and values that approve it. */
  approvalArgs: string[];
  /** The command line the next step repeats, when not the one typed. */
  argv?: string[];
  /** Placeholders in `argv` that stay unquoted in the next step. */
  placeholders?: string[];
  /** A note on filling those placeholders, for the next step's `when`. */
  note?: string;
  /** What replaces `--yes`, when the approval is too long to print in full. */
  approvalHint?: string;
  /** The team a follow-up command names when it still has to be named. */
  scopeHint: string;
  /** Approving without a terminal also needs an explicit team. */
  teamForApproval: boolean;
  digest?: string;
  /** The shape of `data` in a stop's JSON. */
  data: Record<string, unknown>;
  /** Compares the approval a run passed with this one. */
  check: (flags: ApprovalFlags) => Check;
}

type Check =
  | { given: false }
  | { given: true; matches: true }
  | { given: true; matches: false; reason: string; message: string }
  | { given: true; invalid: string };

/**
 * Stops a command with a `consequence` until it's approved, and says exactly
 * what it will do. Call it after every read the preview needs and before the
 * first change. When it isn't approved nothing has been sent, so the command
 * returns the exit code as is.
 *
 * - The approval names the action, so it can't be added by habit:
 *   `--confirm-name <TARGET>` for a destructive or severe command, `--amount
 *   <USD>` for a purchase. A value that doesn't match changes nothing. When the
 *   details carry a `digest`, agents also pass `--effects-digest`, and a digest
 *   that no longer matches fails with `effects_changed`.
 * - Agents can't approve with `--yes`. Without the approval they stop with
 *   `confirmation_required`, `userActionRequired: true`, and the command to
 *   run once the user approves (exit 2).
 * - People in a terminal see the preview and answer y/N, or type the name for
 *   severe work.
 * - Everyone else may still pass `--yes`, with a deprecation warning, until the
 *   next major. `legacy` keeps the command's old exit codes and JSON for them.
 */
export async function requireApproval<C extends Consequence>(
  client: Client,
  consequence: C,
  details: ApprovalDetails<C>,
  flags: ApprovalFlags,
  {
    legacy: commandLegacy,
    canPrompt: commandCanPrompt = true,
    argv,
    placeholders,
    note,
  }: ApprovalOptions = {}
): Promise<ApprovalResult> {
  const approval = {
    ...describeApproval(consequence, details),
    argv,
    placeholders,
    note,
  };
  // Agents never approve with `--yes`. `noPrompts` also covers an agent that
  // asked for prompts on a terminal, where a person may answer them.
  const agent = client.isAgent;
  const noPrompts = isAgentRun(client);
  const terminal = commandCanPrompt && canPromptForApproval(client);
  const legacy = agent ? undefined : commandLegacy;
  const check = approval.check(flags);

  if (check.given && 'invalid' in check) {
    track(client, approval, 'invalid');
    return refuse(client, approval, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message: check.invalid,
      exitCode: 2,
      noPrompts,
    });
  }

  if (check.given && !check.matches) {
    track(client, approval, 'mismatch');
    return refuse(client, approval, {
      reason: check.reason,
      message: check.message,
      exitCode: check.reason === AGENT_REASON.PRICE_CHANGED ? 1 : 2,
      noPrompts,
      teamMissing: await isTeamMissing(client, approval),
    });
  }

  const digest = flags['--effects-digest'];
  if (approval.digest !== undefined && digest !== undefined) {
    if (digest !== approval.digest) {
      track(client, approval, 'effects_changed');
      return refuse(client, approval, {
        reason: AGENT_REASON.EFFECTS_CHANGED,
        message: `Can't ${approval.action}. What it does changed since it was approved. Nothing was changed.`,
        exitCode: 1,
        noPrompts,
        teamMissing: await isTeamMissing(client, approval),
      });
    }
  }
  const digestMissing =
    agent && approval.digest !== undefined && digest === undefined;

  if (check.given && !digestMissing) {
    if (!approval.teamForApproval || (await isTeamExplicit(client))) {
      track(client, approval, 'approved');
      return { approved: true, warnings: [], prompted: false };
    }
    // In a terminal the prompt below still runs; it shows the team.
    if (!terminal) {
      return refuseMissingTeam(client, approval, noPrompts);
    }
  } else if (flags['--yes'] && !agent) {
    if (!legacy?.yesNeedsTeam || (await isTeamExplicit(client))) {
      track(client, approval, 'yes');
      const warning = await deprecateYes(client, approval);
      return { approved: true, warnings: [warning], prompted: false };
    }
    if (!terminal) {
      return refuseMissingTeam(client, approval, noPrompts);
    }
  }

  if (terminal) {
    return promptForApproval(client, approval, legacy);
  }

  if (legacy?.pipedAnswer && !client.nonInteractive && !client.stdin.isTTY) {
    return readPipedAnswer(client, approval, legacy);
  }

  track(client, approval, agent && flags['--yes'] ? 'yes_ignored' : 'stopped');
  return refuse(client, approval, {
    reason: AGENT_REASON.CONFIRMATION_REQUIRED,
    message: `Can't ${approval.action} without approval.`,
    exitCode: legacy?.stopExitCode ?? 2,
    status: legacy ? legacy.stopStatus : AGENT_STATUS.ACTION_REQUIRED,
    noPrompts,
    teamMissing: await isTeamMissing(client, approval),
    yesIgnored: agent && Boolean(flags['--yes']),
  });
}

/**
 * A short digest of what a command would act on, for `effectsDigest` and
 * `--effects-digest`. Key order doesn't change it.
 */
export function effectsDigest(value: unknown): string {
  return createHash('sha256')
    .update(stableStringify(value))
    .digest('hex')
    .slice(0, 16);
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function describeApproval<C extends Consequence>(
  consequence: C,
  details: ApprovalDetails<C>
): Approval {
  if (consequence === 'purchase') {
    return describePurchase(details as PurchaseDetails);
  }
  return describeTarget(consequence, details as TargetApprovalDetails);
}

function describeTarget(
  consequence: Consequence,
  details: TargetApprovalDetails
): Approval {
  const { noun, target } = details;
  if (Array.isArray(target)) {
    return describeTargets(consequence, details, target);
  }
  const severe = consequence === 'severe';
  const action =
    details.kind === 'change'
      ? `${details.action} ${details.preposition ?? 'for'} ${noun} ${target}`
      : `${details.kind} ${noun} ${target}`;
  const effects = severe
    ? [...details.effects, 'This cannot be undone.']
    : details.effects;
  return {
    consequence,
    action,
    question: `${capitalize(action)}?`,
    typedName: severe
      ? {
          prompt: `To confirm, type the ${noun} ${details.identifier ?? 'name'} "${target}":`,
          target,
        }
      : undefined,
    rows: async agent => [
      [
        details.label ?? capitalize(noun),
        await withTeam(details.team, target, agent),
      ],
    ],
    effects,
    ...(details.summary !== undefined ? { summary: details.summary } : {}),
    approvalArgs: ['--confirm-name', target],
    scopeHint: '<TEAM>',
    teamForApproval: severe,
    digest: details.digest,
    data: {
      consequence,
      kind: details.kind,
      noun,
      target,
      effects,
      ...(details.digest !== undefined && { effectsDigest: details.digest }),
    },
    check: flags =>
      checkName(
        flags,
        `${noun} ${details.identifier ?? 'name'}`,
        target,
        action
      ),
  };
}

/** Above this many targets, hints name the option instead of every value. */
const MAX_TARGETS_IN_HINT = 3;

/**
 * An approval for several targets: `--confirm-name` once for each, and all of
 * them must be named.
 */
function describeTargets(
  consequence: Consequence,
  details: TargetApprovalDetails,
  targets: string[]
): Approval {
  const { noun } = details;
  const action =
    details.kind === 'change'
      ? `${details.action} ${details.preposition ?? 'for'} ${noun}`
      : `${details.kind} ${noun}`;
  const effects =
    consequence === 'severe'
      ? [...details.effects, 'This cannot be undone.']
      : details.effects;
  return {
    consequence,
    action,
    question: `${capitalize(action)}?`,
    rows: async agent => {
      const { team } = details;
      if (team === undefined || (agent && typeof team === 'function')) {
        return [];
      }
      return [['Team', typeof team === 'function' ? await team() : team]];
    },
    effects,
    // With many targets the full list is in `data.targets`.
    summary:
      targets.length > MAX_TARGETS_IN_HINT
        ? `${capitalize(action)}.`
        : undefined,
    approvalArgs: targets.flatMap(target => ['--confirm-name', target]),
    approvalHint:
      targets.length > MAX_TARGETS_IN_HINT
        ? '--confirm-name <NAME> once for each'
        : undefined,
    scopeHint: '<TEAM>',
    teamForApproval: consequence === 'severe',
    digest: details.digest,
    data: {
      consequence,
      kind: details.kind,
      noun,
      targets,
      effects,
      ...(details.digest !== undefined && { effectsDigest: details.digest }),
    },
    check: flags => checkNames(flags, targets, action),
  };
}

function describePurchase(details: PurchaseDetails): Approval {
  const { item, amountUsd, team, renews } = details;
  const price = formatUsd(amountUsd);
  const charge = `Charges ${price} to ${team} now${
    renews ? `, then renews ${renews}` : ', one time'
  }.`;
  return {
    consequence: 'purchase',
    action: `buy ${item}`,
    question: `Buy ${item} for ${team}?`,
    rows: async () => [
      ['Team', team],
      ['Charge', `${price} now`],
      ['Renews', renews ?? 'No, one-time charge'],
    ],
    effects: [charge],
    approvalArgs: ['--amount', formatAmountArg(amountUsd)],
    scopeHint: team,
    // Like `domains buy`: the approved amount proves the price was seen, and
    // the team charged must come from the person running it.
    teamForApproval: true,
    data: {
      consequence: 'purchase',
      item,
      team,
      amount: amountUsd,
      currency: 'USD',
      renews: renews ?? null,
      effects: [charge],
    },
    check: flags => {
      const raw = flags['--amount'];
      if (raw === undefined) {
        return { given: false };
      }
      const amount = parseAmount(raw);
      if (amount instanceof Error) {
        return { given: true, invalid: amount.message };
      }
      if (amount === undefined || amountMatchesPrice(amount, amountUsd)) {
        return { given: true, matches: true };
      }
      return {
        given: true,
        matches: false,
        reason: AGENT_REASON.PRICE_CHANGED,
        message: `Can't buy ${item}. It costs ${price}, not ${formatUsd(amount)}. Nothing was charged.`,
      };
    },
  };
}

function checkName(
  flags: ApprovalFlags,
  /** What the target is: `project name`, `Blob store ID`, `feature flag slug`. */
  identity: string,
  target: string,
  action: string
): Check {
  const given = flags['--confirm-name'];
  if (given === undefined) {
    return { given: false };
  }
  // A repeated option names one target only when every value is that target.
  const name = Array.isArray(given)
    ? (given.find(value => value !== target) ?? target)
    : given;
  if (name === target) {
    return { given: true, matches: true };
  }
  return {
    given: true,
    matches: false,
    reason: AGENT_REASON.INVALID_ARGUMENTS,
    message: `Can't ${action}. --confirm-name is "${name}", not the ${identity} "${target}". Nothing was changed.`,
  };
}

function checkNames(
  flags: ApprovalFlags,
  targets: string[],
  action: string
): Check {
  const given = flags['--confirm-name'];
  if (given === undefined) {
    return { given: false };
  }
  const names = new Set(Array.isArray(given) ? given : [given]);
  if (names.size === 0) {
    return { given: false };
  }
  const unknown = [...names].filter(name => !targets.includes(name));
  const missing = targets.filter(target => !names.has(target));
  if (unknown.length === 0 && missing.length === 0) {
    return { given: true, matches: true };
  }
  const problem =
    unknown.length > 0
      ? `--confirm-name ${quoteList(unknown)} isn't one of them`
      : `--confirm-name is missing for ${quoteList(missing)}`;
  return {
    given: true,
    matches: false,
    reason: AGENT_REASON.INVALID_ARGUMENTS,
    message: `Can't ${action}. ${problem}. Nothing was changed.`,
  };
}

function quoteList(names: string[]): string {
  const shown = names.slice(0, MAX_TARGETS_IN_HINT).map(name => `"${name}"`);
  const rest = names.length - shown.length;
  return rest > 0 ? `${shown.join(', ')} and ${rest} more` : shown.join(', ');
}

/**
 * Asks in a terminal. A matching approval or `--yes` reaches this only when
 * the team still has to be shown, so the person always sees the preview.
 */
async function promptForApproval(
  client: Client,
  approval: Approval,
  legacy: LegacyBehavior | undefined
): Promise<ApprovalResult> {
  await printPreview(approval, false);
  const confirmed =
    approval.typedName && !legacy?.question
      ? (await client.input.text({ message: approval.typedName.prompt })) ===
        approval.typedName.target
      : await client.input.confirm(
          legacy?.question ?? approval.question,
          legacy?.defaultYes ?? false
        );
  if (!confirmed) {
    track(client, approval, 'declined');
    output.log('Canceled. Nothing was changed.');
    return { approved: false, exitCode: legacy?.declineExitCode ?? 130 };
  }
  track(client, approval, 'prompt');
  return { approved: true, warnings: [], prompted: true };
}

/**
 * Scripts piped `y` into this prompt before; keep it working for now. It's
 * always a y/N question, even for severe work, since that's what they pipe.
 * The answer is read as a line, so input that ends without one stops the
 * command instead of failing inside a prompt.
 */
async function readPipedAnswer(
  client: Client,
  approval: Approval,
  legacy: LegacyBehavior
): Promise<ApprovalResult> {
  const [option] = approval.approvalArgs;
  output.warning(
    `Without a terminal, this will need ${option}${
      approval.teamForApproval ? ' and --scope' : ''
    } in a future major version.`
  );
  await printPreview(approval, false);
  output.print(
    `? ${legacy.question ?? approval.question} ${legacy.defaultYes ? '(Y/n)' : '(y/N)'} `
  );
  const answer = await readLine(client);
  output.print('\n');
  if (answer === undefined) {
    track(client, approval, 'stopped');
    recordCliError({ code: AGENT_REASON.CONFIRMATION_REQUIRED });
    output.log('No answer. Nothing was changed.');
    return { approved: false, exitCode: legacy.stopExitCode };
  }
  const yes =
    /^y(es)?$/i.test(answer) || (legacy.defaultYes && answer.trim() === '');
  if (!yes) {
    track(client, approval, 'declined');
    output.log('Canceled. Nothing was changed.');
    return { approved: false, exitCode: legacy.pipedDeclineExitCode ?? 0 };
  }
  track(client, approval, 'piped');
  return { approved: true, warnings: [], prompted: true };
}

/**
 * The first line of piped input, or `undefined` when it ends with nothing
 * written. A line can arrive in several chunks, so it reads up to the newline
 * or the end of input, never deciding from part of an answer.
 */
function readLine(client: Client): Promise<string | undefined> {
  return new Promise(resolve => {
    let received = '';
    const finish = (line: string | undefined) => {
      client.stdin.off('data', onData);
      client.stdin.off('end', onEnd);
      client.stdin.pause();
      resolve(line);
    };
    const onData = (data: Buffer | string) => {
      received += data.toString();
      const newline = received.indexOf('\n');
      if (newline !== -1) {
        finish(received.slice(0, newline).trim());
      }
    };
    const onEnd = () => finish(received === '' ? undefined : received.trim());
    client.stdin.on('data', onData).once('end', onEnd).resume();
  });
}

function refuseMissingTeam(
  client: Client,
  approval: Approval,
  noPrompts: boolean
): Promise<ApprovalResult> {
  track(client, approval, 'missing_scope');
  return refuse(client, approval, {
    reason: AGENT_REASON.MISSING_SCOPE,
    message: `Can't ${approval.action} without a team in non-interactive mode.`,
    exitCode: 2,
    noPrompts,
    teamMissing: true,
  });
}

/**
 * Writes why the command stopped and the command to run once a person
 * approves: the JSON document in non-interactive mode, the preview on stderr
 * otherwise. Nothing has been changed.
 */
async function refuse(
  client: Client,
  approval: Approval,
  opts: {
    reason: string;
    message: string;
    exitCode: number;
    noPrompts: boolean;
    /** The JSON `status`, or `false` to write no JSON. */
    status?: LegacyBehavior['stopStatus'];
    teamMissing?: boolean;
    yesIgnored?: boolean;
  }
): Promise<ApprovalResult> {
  const scope = opts.teamMissing ? '<TEAM>' : undefined;
  const argv = approval.argv ?? client.argv;
  const command = buildApprovalCommand(
    argv,
    approvalArgsFor(approval),
    scope,
    approval.placeholders
  );
  const hidden = buildApprovalArgv(argv, approvalArgsFor(approval)).some(
    hiddenOnWindows
  );
  const consequence = approval.summary ?? approval.effects.join(' ');
  const when = `Only after a human approves: ${consequence}${
    opts.teamMissing ? ' Replace <TEAM> with the team it belongs to.' : ''
  }${approval.note ? ` ${approval.note}` : ''}${hidden ? ` ${FILL_IN}` : ''}`;
  const status = opts.status ?? AGENT_STATUS.ACTION_REQUIRED;

  if (status !== false && shouldEmitNonInteractiveCommandError(client)) {
    const document = {
      reason: opts.reason,
      action: AGENT_ACTION.CONFIRMATION_REQUIRED,
      message: opts.message,
      userActionRequired: true,
      hint: `Show the user what this does (data.effects) and run next[] only after they approve.${
        opts.yesIgnored ? " --yes doesn't approve this command." : ''
      }`,
      data: approval.data,
      next: [
        {
          command,
          // A `--json` run gets the arguments as a list too, like every
          // other next step of a JSON result.
          ...(client.jsonMode && {
            argv: buildApprovalArgv(argv, approvalArgsFor(approval), scope),
          }),
          when,
        },
      ],
    };
    if (status === AGENT_STATUS.ACTION_REQUIRED) {
      // One line, so an agent that pipes the output through `tail` still sees
      // the message and next[] instead of running the command again to read it
      writeActionRequired(client, { status, ...document }, { oneLine: true });
    } else {
      writeAgentError(client, { status, ...document });
    }
    return { approved: false, exitCode: opts.exitCode };
  }

  // Without a JSON document, nothing else records the reason
  recordCliError({ code: opts.reason });
  output.error(opts.message);
  await printPreview(approval, opts.noPrompts);
  output.print(`\n  Once a person approves, run:\n    ${command}\n`);
  if (approval.note) output.print(`  ${approval.note}\n`);
  if (hidden) output.print(`  ${FILL_IN}\n`);
  return { approved: false, exitCode: opts.exitCode };
}

/** The approval, plus the digest when the command has one. */
function approvalArgsFor(approval: Approval): string[] {
  return approval.digest === undefined
    ? approval.approvalArgs
    : [...approval.approvalArgs, '--effects-digest', approval.digest];
}

async function printPreview(approval: Approval, agent: boolean): Promise<void> {
  for (const [label, value] of await approval.rows(agent)) {
    printAlignedLabel(label, value);
  }
  output.print(`\n${approval.effects.map(line => `  ${line}\n`).join('')}`);
}

/**
 * Warns that `--yes` is going away and names what replaces it, including the
 * team when the replacement would need one. With `--json` the warning goes in
 * the result's `warnings` instead.
 */
async function deprecateYes(
  client: Client,
  approval: Approval
): Promise<DeprecatedOptionWarning> {
  // A digest changes with every draft, so a script can't use one.
  const replacement =
    approval.approvalHint ??
    buildApprovalArgs(
      approval.approvalArgs,
      (await isTeamMissing(client, approval)) ? approval.scopeHint : undefined
    ).join(' ');
  const hidden =
    !approval.approvalHint && approval.approvalArgs.some(hiddenOnWindows);
  const message = `--yes is deprecated for this command. Use ${replacement}.${
    hidden ? ` ${FILL_IN}` : ''
  }`;
  if (!wantsMachineReadableOutput(undefined, client.argv)) {
    output.warning(message);
  }
  return { reason: AGENT_REASON.DEPRECATED, message };
}

/**
 * The command as typed with the approval added: tokens, `--yes`, and any
 * earlier approval are dropped, and `--scope` is added when the team still has
 * to be named.
 */
export function buildApprovalCommand(
  argv: string[],
  approvalArgs: string[],
  scope?: string,
  placeholders: string[] = []
): string {
  const { before, after } = splitTypedArgs(argv);
  // Argv arrives unquoted, so quote every argument for the shell again, but
  // leave a placeholder the reader replaces bare, as `<TEAM>` is.
  const quote = (arg: string) =>
    placeholders.some(p => arg === p || arg.endsWith(`=${p}`)) &&
    /^(--[a-z0-9-]+=)?<[A-Z_]+>$/.test(arg)
      ? arg
      : shellArg(arg);
  return [
    packageName,
    ...before.map(quote),
    ...buildApprovalArgs(approvalArgs, scope),
    ...after.map(quote),
  ].join(' ');
}

/** The same command as a list of arguments, for a JSON next step. */
export function buildApprovalArgv(
  argv: string[],
  approvalArgs: string[],
  scope?: string
): string[] {
  const { before, after } = splitTypedArgs(argv);
  return [
    packageName,
    ...before,
    ...approvalArgs,
    ...(scope === undefined ? [] : ['--scope', scope]),
    ...after,
  ];
}

/**
 * The arguments as typed, without tokens, `--yes`, or an earlier approval,
 * split where `--` starts another program's arguments.
 */
function splitTypedArgs(argv: string[]): { before: string[]; after: string[] } {
  const args = stripSensitiveAuthArgs(argv.slice(2));
  const kept: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      kept.push(...args.slice(i));
      break;
    }
    if (LEGACY_CONSENT_FLAGS.has(arg)) {
      continue;
    }
    const name = arg.split('=')[0];
    if (APPROVAL_OPTIONS.has(name)) {
      if (!arg.includes('=')) i++;
      continue;
    }
    kept.push(arg);
  }
  const delimiter = kept.indexOf('--');
  return {
    before: delimiter === -1 ? kept : kept.slice(0, delimiter),
    after: delimiter === -1 ? [] : kept.slice(delimiter),
  };
}

/** The approval options, quoted, then `--scope` when it still has to be named. */
function buildApprovalArgs(approvalArgs: string[], scope?: string): string[] {
  const quoted = approvalArgs.map(shellArg);
  if (scope === undefined) {
    return quoted;
  }
  // `<TEAM>` is a placeholder the reader replaces, so it stays bare.
  return [...quoted, '--scope', scope === '<TEAM>' ? scope : shellArg(scope)];
}

const WINDOWS_PLACEHOLDER = '<VALUE>';
const FILL_IN = `Replace each ${WINDOWS_PLACEHOLDER} with the value it stands for.`;

// An argument that can't be quoted for Windows is printed as a placeholder.
// JSON argv runs without a shell and keeps it.
function hiddenOnWindows(arg: string): boolean {
  return process.platform === 'win32' && quoteWindowsArg(arg) === undefined;
}

function shellArg(arg: string): string {
  if (process.platform !== 'win32') return quoteShellArg(arg);
  return quoteWindowsArg(arg) ?? WINDOWS_PLACEHOLDER;
}

async function isTeamMissing(
  client: Client,
  approval: Approval
): Promise<boolean> {
  return approval.teamForApproval && !(await isTeamExplicit(client));
}

/**
 * Whether the team an action goes to was named with `--scope`, or with a
 * `VERCEL_ORG_ID` that matches it, or is the user's only team. The link and
 * `vercel.json` don't count, since anyone with the repository can change them.
 */
export async function isTeamExplicit(client: Client): Promise<boolean> {
  // An empty `--scope` is ignored when the team is chosen, so it names nothing.
  const { flags } = parseArguments(
    client.argv.slice(2),
    {},
    { permissive: true }
  );
  if (flags['--scope'] || flags['--team']) {
    return true;
  }
  // Runs that ignore the saved team choose it from `VERCEL_ORG_ID` here, and
  // the action goes to this same team.
  const team = await client.resolveCurrentTeam({ ask: false });
  if (!team) {
    return false;
  }
  const orgId = getPlatformEnv('ORG_ID');
  if (orgId) {
    return orgId === team;
  }
  try {
    const teams = await getTeams(client);
    return teams.length === 1 && teams[0].id === team;
  } catch (err: unknown) {
    output.debug(`Couldn't list teams: ${err}`);
    return false;
  }
}

/**
 * A detected agent that can't be prompted: every agent, unless a person asked
 * for prompts with `--non-interactive=false` on a terminal (see
 * `src/index.ts`). An agent on a terminal still counts, since nobody may be
 * watching it.
 */
function isAgentRun(client: Client): boolean {
  if (!client.isAgent) {
    return false;
  }
  const { argv } = client;
  const index = argv.indexOf('--non-interactive');
  const promptsRequested =
    argv.includes('--non-interactive=false') ||
    argv.includes('--no-non-interactive') ||
    (index !== -1 && argv[index + 1] === 'false');
  return !(promptsRequested && client.stdin.isTTY);
}

export function canPromptForApproval(client: Client): boolean {
  return !isAgentRun(client) && canPrompt(client);
}

async function withTeam(
  team: ApprovalTeam | undefined,
  target: string,
  agent: boolean
): Promise<string> {
  if (team === undefined || (agent && typeof team === 'function')) {
    return target;
  }
  const slug = typeof team === 'function' ? await team() : team;
  return `${slug}/${target}`;
}

/** How an approval ended, as recorded in the `approval` telemetry event. */
export type ApprovalOutcome =
  | 'invalid'
  | 'mismatch'
  | 'effects_changed'
  | 'approved'
  | 'yes'
  | 'yes_ignored'
  | 'missing_scope'
  | 'prompt'
  | 'piped'
  | 'declined'
  | 'stopped'
  | 'unconfirmed';

function track(client: Client, approval: Approval, outcome: ApprovalOutcome) {
  trackApprovalOutcome(client, approval.consequence, outcome);
}

/**
 * Records how an approval ended: its consequence and outcome, never values.
 * `requireApproval` records its own. A command with a consequence that still
 * asks with its own prompt, because the helper can't express its contract yet,
 * calls this where it declines or stops, so those runs are counted the same
 * way: `declined` when a person answers no, `stopped` when it stops without a
 * terminal for want of consent. A command that still runs without approval
 * for scripts, until the next major, records `unconfirmed` there.
 */
export function trackApprovalOutcome(
  client: Pick<Client, 'telemetryEventStore'>,
  consequence: Consequence,
  outcome: ApprovalOutcome
) {
  client.telemetryEventStore?.add({
    id: randomUUID(),
    eventTime: Date.now(),
    key: 'approval',
    value: `${consequence}:${outcome}`,
  });
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
