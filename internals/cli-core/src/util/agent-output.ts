import { isError } from '@vercel/error-utils';
import stripAnsi from 'strip-ansi';
import type Client from './client';
import type { JsonWarning } from './json-output';
import type { DeprecatedOptionWarning } from './renamed-option';
import { isAPIError, LinkRequiredError, ProjectNotFound } from './errors-ts';
import { packageName } from './pkg-name';
import { stripSensitiveAuthArgs } from './redact-args';
import type arg from 'arg';
import getCommonArgs, {
  getGlobalFlagsFromArgs,
  getProjectOptionArgs,
  suggestionFlagTakesSeparateValue,
} from './arg-common';
import { getFlagsSpecification } from './get-flags-specification';
import { normalizeFlagName } from './redact-args';
import { linkCommand } from '../commands/link/command';
import { quoteArg, quoteWindowsArg } from './flags/quote-arg';
import { AGENT_REASON, getExitCodeForReason } from './agent-output-constants';
import {
  getErrorRecovery,
  getInvalidTokenRecovery,
  isInvalidTokenError,
  type ErrorRecovery,
} from './error-recovery';
import { agentErrorMetadata, trackAgentError } from './telemetry/agent-error';
import { recordCliError } from './telemetry/cli-error';

/**
 * Structured payload for "action required" (e.g. scope choice, login passcode).
 * In non-interactive mode (`client.nonInteractive` or `--non-interactive`),
 * commands output this as JSON and exit so agents can parse and suggest the next command.
 */
export interface ActionRequiredPayload {
  status: 'action_required';
  reason?: string;
  action?: string;
  message: string;
  /**
   * When true, a human must act (e.g. login in TTY, approve in browser).
   * Agents should surface this to the user instead of retrying alone.
   */
  userActionRequired?: boolean;
  /** Hint for agents: run one of the commands in next[] to complete without prompting. */
  hint?: string;
  verification_uri?: string;
  /** Legal / policy URLs (e.g. marketplace addendum, integration EULA). */
  policy_links?: {
    marketplace_addendum?: string;
    integration_privacy_policy?: string;
    integration_eula?: string;
  };
  choices?: Array<{ id: string; name: string }>;
  next?: Array<{ command: string; argv?: string[]; when?: string }>;
  /** Resolved resource data. Keep remote/user-generated values out of message and next. */
  data?: Record<string, unknown>;
  /** When reason is 'missing_requirements', list of required items (e.g. 'missing_name', 'missing_value', 'git_branch_required') */
  missing?: string[];
}

/**
 * Type guard for ActionRequiredPayload (e.g. from ensureLink or selectOrg).
 */
export function isActionRequiredPayload(
  value: unknown
): value is ActionRequiredPayload {
  return (
    typeof value === 'object' &&
    value !== null &&
    'status' in value &&
    (value as ActionRequiredPayload).status === 'action_required'
  );
}

/**
 * Structured payload for errors in non-interactive mode.
 */
export interface AgentErrorPayload extends ErrorRecovery {
  status: 'error';
  /**
   * Short, stable machine-readable reason code.
   * Prefer values from AGENT_REASON so agents can branch reliably.
   */
  reason: string;
  /** Human-readable message (no ANSI). */
  message: string;
  next?: Array<{ command: string; argv?: string[]; when?: string }>;
  /** Optional extra context for agents (plain text, no ANSI). */
  hint?: string;
  /** What a human run prints with `!`, such as a deprecated `--yes`. */
  warnings?: JsonWarning[];
  /** When true, a human must act before the command can succeed. */
  userActionRequired?: boolean;
  /** Dashboard or docs URL for agents that key off a dedicated field (optional). */
  verification_uri?: string;
  /** Legal / policy URLs when the error is policy-related. */
  policy_links?: {
    marketplace_addendum?: string;
    integration_privacy_policy?: string;
    integration_eula?: string;
  };
  /** ACL action the caller lacks permission for (e.g. "read", "create", "delete"). Present on 403 when the API provides it. */
  action?: string;
  /** ACL resource the permission applies to (e.g. "project", "deployment"). Present on 403 when the API provides it. */
  resource?: string;
  /** Team slug or username/email that was searched. Present on `project_not_found`. */
  scope?: string;
  /**
   * Resolved context for this failure. Team and project stay in separate
   * fields so a team slug is never read as the project name.
   */
  data?: Record<string, unknown>;
  cliVersion?: string;
  invocationId?: string;
  feedback?: {
    message: string;
    command: string;
  };
  allowedOptions?: string[];
  suggestedOption?: string;
}

/**
 * Structured payload for successful command completion in non-interactive mode.
 * Emitted as JSON so agents can parse the result and follow up via next[].
 */
export interface AgentSuccessPayload {
  status: 'success';
  /** Short, stable machine-readable code for what completed (e.g. 'domain_added'). */
  reason?: string;
  /** Human-readable message (no ANSI). */
  message: string;
  /** Hint for agents: follow up with one of the commands in next[]. */
  hint?: string;
  next?: Array<{ command: string; argv?: string[]; when?: string }>;
}

/**
 * Builds the invoking CLI command with --yes added (or retained).
 * Used for non-interactive "confirmation required" payloads.
 */
export function buildCommandWithYes(
  argv: string[],
  pkgName: string = packageName
): string {
  const args = stripSensitiveAuthArgs(argv.slice(2));
  const hasYes = args.some(a => a === '--yes' || a === '-y');
  const out = hasYes ? args : [...args, '--yes'];
  return `${pkgName} ${out.map(quoteSuggestionToken).join(' ')}`.trim();
}

// A leading `=` is zsh syntax; a later one (`--cwd=/path`) is inert.
const INERT_TOKEN = /^[A-Za-z0-9_./@:%+,-][A-Za-z0-9_./@:%+=,-]*$/;
// On Windows, `\` separates directories (`C:\Users\RUNNER~1\app`) and is
// text in cmd and PowerShell. A leading `~` is the home directory.
const INERT_WINDOWS_TOKEN = /^[A-Za-z0-9_./\\@:%+,-][A-Za-z0-9_./\\@:%+=,~-]*$/;
// `"<url>"` stands in for a drain endpoint that can carry a credential.
const FILL_IN_PLACEHOLDER =
  /^<[A-Za-z][A-Za-z0-9_-]*>$|^(--value=)?"<value>"$|^(--url=)?"<url>"$/;

export function quoteSuggestionToken(token: string): string {
  const inert =
    process.platform === 'win32' ? INERT_WINDOWS_TOKEN : INERT_TOKEN;
  return inert.test(token) || FILL_IN_PLACEHOLDER.test(token)
    ? token
    : quoteArg(token);
}

/**
 * Quotes a filesystem path for a copy-pasteable shell suggestion, or returns
 * `undefined` if the path contains characters that cannot be safely quoted
 * for the platform's shells (delegates to `quoteWindowsArg` on Windows and
 * rejects control characters on all platforms).
 */
export function quoteSafeSuggestionPath(
  pathValue: string,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  if (/[\r\n\0]/.test(pathValue)) {
    return undefined;
  }
  if (platform === 'win32') {
    return quoteWindowsArg(pathValue);
  }
  return INERT_TOKEN.test(pathValue) ? pathValue : quoteArg(pathValue);
}

/** Replaces Environment Variable values in argv before emitting suggestions. */
export function redactEnvValueArgs(argv: string[]): string[] {
  const redacted = [...argv];
  for (let i = 0; i < redacted.length; i++) {
    if (redacted[i] === '--value' && i + 1 < redacted.length) {
      redacted[i + 1] = '"<value>"';
      i++;
    } else if (redacted[i].startsWith('--value=')) {
      redacted[i] = '--value="<value>"';
    }
  }
  return redacted;
}

/** Global flags that should be preserved in suggested "next" commands (e.g. --cwd, --non-interactive). */
const GLOBAL_FLAG_NAMES = new Set([
  '--cwd',
  '--config',
  '--yes',
  '-y',
  '--non-interactive',
  '--scope',
  '--team',
  '-S',
  '-T',
  // --token/-t are intentionally excluded and stripped via stripSensitiveAuthArgs.
]);

/** Shorthand → long form for global flags, so `-S` and `--scope` dedupe as the same flag. */
const GLOBAL_FLAG_SHORTHANDS: Record<string, string> = {
  '-y': '--yes',
  '-S': '--scope',
  '-T': '--team',
};

function canonicalGlobalFlagName(name: string): string {
  return GLOBAL_FLAG_SHORTHANDS[name] ?? name;
}

/**
 * Returns global flag args from argv so suggested commands can include them (e.g. --cwd, --non-interactive).
 */
export function getGlobalFlagsFromArgv(argv: string[]): string[] {
  const args = getGlobalFlagsFromArgs(argv.slice(2), {
    preserveConfig: true,
    preserveYes: true,
  });
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const name = arg.startsWith('--') ? arg.split('=')[0] : arg;
    if (GLOBAL_FLAG_NAMES.has(name)) {
      out.push(arg);
      const takesSeparateValue =
        suggestionFlagTakesSeparateValue(name) &&
        !arg.includes('=') &&
        i + 1 < args.length &&
        !args[i + 1].startsWith('-');
      if (takesSeparateValue) {
        out.push(args[i + 1]);
        i++;
      }
    }
  }
  return out;
}

/**
 * Removes global CLI flags from a token list (e.g. to build a subcommand template
 * for {@link buildCommandWithGlobalFlags} without duplicating `--cwd`, etc.).
 */
export function omitGlobalFlagsFromArgs(args: string[]): string[] {
  const safeArgs = stripSensitiveAuthArgs(args);
  const out: string[] = [];
  for (let i = 0; i < safeArgs.length; i++) {
    const arg = safeArgs[i];
    const name = arg.startsWith('--') ? arg.split('=')[0] : arg;
    if (GLOBAL_FLAG_NAMES.has(name)) {
      const skipSeparateValue =
        suggestionFlagTakesSeparateValue(name) &&
        !arg.includes('=') &&
        i + 1 < safeArgs.length &&
        !safeArgs[i + 1].startsWith('-');
      if (skipSeparateValue) {
        i++;
      }
      continue;
    }
    out.push(arg);
  }
  return out;
}

/**
 * Returns the `integration …` argv tail without global flags, for suggested retry commands.
 */
export function buildIntegrationCommandTailFromArgv(argv: string[]): string {
  const args = argv.slice(2);
  const idx = args.indexOf('integration');
  if (idx === -1) {
    return 'integration';
  }
  return omitGlobalFlagsFromArgs(args.slice(idx))
    .map(quoteSuggestionToken)
    .join(' ');
}

/**
 * Options for buildCommandWithGlobalFlags.
 * excludeFlags: flag names to omit from the suggested command (e.g. ['--non-interactive'] for login).
 */
export interface BuildCommandWithGlobalFlagsOptions {
  excludeFlags?: string[];
  /** Place preserved flags after `vercel` and before the subcommand (recommended for copy-paste). */
  prependGlobalFlags?: boolean;
  /** Preserve an explicit command-level --project selector. */
  preserveProject?: boolean;
  /** Preserve the complete global option set used by older command helpers. */
  globalFlags?: 'retry-context' | 'all';
}

function splitTemplateTokens(template: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < template.length; i++) {
    const ch = template[i];
    if (quote) {
      if (quote === "'" && template.slice(i, i + 4) === "'\\''") {
        current += "'\\''";
        i += 3;
        continue;
      }
      current += ch;
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current) {
    tokens.push(current);
  }
  return tokens;
}

/**
 * The global flags from argv that {@link buildCommandWithGlobalFlags} appends
 * to `commandTemplate`, as separate arguments without shell quotes.
 */
export function getPreservedGlobalFlags(
  argv: string[],
  commandTemplate: string,
  options?: BuildCommandWithGlobalFlagsOptions
): string[] {
  let preserved =
    options?.globalFlags === 'all'
      ? getGlobalFlagsFromArgs(argv.slice(2), {
          preserveProject: options.preserveProject,
        })
      : getGlobalFlagsFromArgv(argv);
  if (options?.globalFlags !== 'all' && options?.preserveProject) {
    // Read the selector directly: it isn't always the last thing
    // `getGlobalFlagsFromArgs` appends (`--token VERCEL_TOKEN` can follow it).
    preserved.push(...getProjectOptionArgs(argv.slice(2)));
  }
  // Flags the template already carries must not be appended again: a template
  // like `deploy --scope <team-slug>` plus a preserved `--scope my-team` would
  // suggest a command with two conflicting --scope values. Split with quote
  // awareness so flag-like text inside a quoted path argument cannot suppress
  // real global flags such as `--config` or `--local-config`.
  const exclude = new Set(
    splitTemplateTokens(commandTemplate)
      .filter(token => token.startsWith('-'))
      .map(token => canonicalGlobalFlagName(token.split('=')[0]))
  );
  for (const flag of options?.excludeFlags ?? []) {
    exclude.add(canonicalGlobalFlagName(flag));
  }
  if (exclude.size) {
    const out: string[] = [];
    for (let i = 0; i < preserved.length; i++) {
      const arg = preserved[i];
      const name = arg.startsWith('--') ? arg.split('=')[0] : arg;
      if (exclude.has(canonicalGlobalFlagName(name))) {
        if (
          !arg.includes('=') &&
          i + 1 < preserved.length &&
          !preserved[i + 1].startsWith('-')
        ) {
          i++;
        }
        continue;
      }
      out.push(arg);
    }
    preserved = out;
  }
  return preserved;
}

/**
 * Builds a suggested command string from a template and appends global flags from argv
 * (e.g. --cwd, --non-interactive) so the next command can be run with the same context.
 * Use excludeFlags to omit flags that must not appear (e.g. --non-interactive for login).
 */
export function buildCommandWithGlobalFlags(
  argv: string[],
  commandTemplate: string,
  pkgName: string = packageName,
  options?: BuildCommandWithGlobalFlagsOptions
): string {
  const preserved = getPreservedGlobalFlags(argv, commandTemplate, options);
  const base = `${pkgName} ${commandTemplate}`;
  if (preserved.length === 0) {
    return base;
  }
  if (options?.prependGlobalFlags) {
    const flags = preserved.map(quoteSuggestionToken).join(' ');
    return `${pkgName} ${flags} ${commandTemplate}`;
  }
  return `${base} ${preserved.map(quoteSuggestionToken).join(' ')}`;
}

/**
 * Builds a suggested command from a client invocation using the complete
 * global option set historically preserved by command-local helpers.
 */
export interface WithGlobalFlagsOptions {
  preserveProject?: boolean;
}

export function withGlobalFlags(
  client: Client,
  commandTemplate: string,
  options: WithGlobalFlagsOptions = {}
): string {
  return buildCommandWithGlobalFlags(
    client.argv,
    commandTemplate,
    packageName,
    {
      globalFlags: 'all',
      preserveProject: options.preserveProject,
    }
  );
}

function getPreservedArgsAfterEnvSubcommand(
  argv: string[],
  subcommands: readonly string[],
  positionalCount: number
): string[] {
  const args = stripSensitiveAuthArgs(argv.slice(2));
  const envIdx = args.findIndex(
    (arg, index) => arg === 'env' && subcommands.includes(args[index + 1])
  );
  const subcommandIdx = envIdx + 1;
  if (envIdx === -1) {
    return args;
  }

  const preserved: string[] = [];
  let positionals = 0;
  let optionsEnded = false;
  for (let i = subcommandIdx + 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--' && !optionsEnded) {
      optionsEnded = true;
      continue;
    }
    if (!optionsEnded && arg.startsWith('-')) {
      // Every env subcommand's `-e` is `--environment`. Suggestions use the
      // long name, and its value must not be mistaken for a positional.
      const flag = arg === '-e' ? '--environment' : arg;
      preserved.push(flag);
      if (
        !flag.includes('=') &&
        suggestionFlagTakesSeparateValue(flag) &&
        i + 1 < args.length &&
        !args[i + 1].startsWith('-')
      ) {
        preserved.push(args[++i]);
      }
      continue;
    }
    if (positionals < positionalCount) {
      positionals++;
      continue;
    }
    if (optionsEnded && !preserved.includes('--')) {
      preserved.push('--');
    }
    preserved.push(arg);
  }
  return preserved;
}

function omitPreservedFlagsAlreadyInTemplate(
  args: string[],
  commandTemplate: string
): string[] {
  const templateFlags = new Set(
    commandTemplate
      .split(/\s+/)
      .filter(token => token.startsWith('-'))
      .map(token => canonicalGlobalFlagName(token.split('=')[0]))
  );
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const name = arg.startsWith('-') ? arg.split('=')[0] : arg;
    if (!templateFlags.has(canonicalGlobalFlagName(name))) {
      out.push(arg);
      continue;
    }
    if (
      !arg.includes('=') &&
      suggestionFlagTakesSeparateValue(name) &&
      i + 1 < args.length &&
      !args[i + 1].startsWith('-')
    ) {
      i++;
    }
  }
  return out;
}

/**
 * Returns args that should be preserved when suggesting a "next" command for "env add".
 * These are all args after "env add" and its 0–3 positionals (name, target, git-branch).
 */
export function getPreservedArgsForEnvAdd(argv: string[]): string[] {
  return getPreservedArgsAfterEnvSubcommand(argv, ['add'], 3);
}

/**
 * Builds a suggested "env add" command with the given template and appends
 * preserved flags from argv (e.g. --cwd, --non-interactive) so the next command
 * can be run with the same context. Omits preserved flags that already appear
 * in the template (e.g. --yes) to avoid duplicates.
 */
export function buildEnvAddCommandWithPreservedArgs(
  argv: string[],
  commandTemplate: string,
  pkgName: string = packageName
): string {
  const preserved = omitPreservedFlagsAlreadyInTemplate(
    getPreservedArgsForEnvAdd(argv),
    commandTemplate
  );
  const base = `${pkgName} ${commandTemplate}`;
  if (preserved.length === 0) return base;
  return `${base} ${preserved.map(quoteArg).join(' ')}`;
}

/**
 * Returns args after "env pull" and its 0–1 positionals (filename).
 */
export function getPreservedArgsForEnvPull(argv: string[]): string[] {
  return getPreservedArgsAfterEnvSubcommand(argv, ['pull'], 1);
}

/**
 * Returns args after "env rm" and its 0–3 positionals (name, target, branch).
 */
export function getPreservedArgsForEnvRm(argv: string[]): string[] {
  return getPreservedArgsAfterEnvSubcommand(argv, ['rm', 'remove'], 3);
}

/**
 * Builds a suggested "env rm" command with the given template and preserved flags from argv.
 */
export function buildEnvRmCommandWithPreservedArgs(
  argv: string[],
  commandTemplate: string,
  pkgName: string = packageName
): string {
  const preserved = omitPreservedFlagsAlreadyInTemplate(
    getPreservedArgsForEnvRm(argv),
    commandTemplate
  );
  const base = `${pkgName} ${commandTemplate}`;
  if (preserved.length === 0) return base;
  return `${base} ${preserved.map(quoteArg).join(' ')}`;
}

const LINK_FLAGS: arg.Spec = {
  ...getCommonArgs(),
  ...getFlagsSpecification(linkCommand.options),
};

/**
 * Keeps the arguments a suggested `vercel link` accepts: global flags and
 * `link`'s own options, with their values. Anything else, like `env add`'s
 * `--environment` or `--type`, would make the suggestion fail as an unknown
 * option.
 */
export function getLinkSuggestionArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('-')) {
      continue;
    }
    const spec = LINK_FLAGS[normalizeFlagName(arg)];
    const handler = typeof spec === 'string' ? LINK_FLAGS[spec] : spec;
    const hasSeparateValue =
      !arg.includes('=') && i + 1 < args.length && !args[i + 1].startsWith('-');
    if (handler === undefined) {
      if (hasSeparateValue && suggestionFlagTakesSeparateValue(arg)) {
        i++;
      }
      continue;
    }
    out.push(arg);
    if (hasSeparateValue && handler !== Boolean) {
      out.push(args[++i]);
    }
  }
  return out;
}

/**
 * Returns args after "env update" and its 0–3 positionals (name, target, branch).
 */
export function getPreservedArgsForEnvUpdate(argv: string[]): string[] {
  return getPreservedArgsAfterEnvSubcommand(argv, ['update'], 3);
}

/**
 * Builds a suggested "env update" command with the given template and preserved flags from argv.
 */
export function buildEnvUpdateCommandWithPreservedArgs(
  argv: string[],
  commandTemplate: string,
  pkgName: string = packageName
): string {
  const preserved = omitPreservedFlagsAlreadyInTemplate(
    getPreservedArgsForEnvUpdate(argv),
    commandTemplate
  );
  const base = `${pkgName} ${commandTemplate}`;
  if (preserved.length === 0) return base;
  return `${base} ${preserved.map(quoteArg).join(' ')}`;
}

/**
 * Builds the invoking CLI command with --scope set to the given slug
 * (strips existing --scope/--team from argv so the result is canonical).
 */
export function buildCommandWithScope(
  argv: string[],
  scopeSlug: string,
  pkgName: string = packageName
): string {
  const args = stripSensitiveAuthArgs(argv.slice(2));
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    // Handle space-separated: --scope VALUE, --team VALUE, -S VALUE, -T VALUE
    if (
      args[i] === '--scope' ||
      args[i] === '--team' ||
      args[i] === '-S' ||
      args[i] === '-T'
    ) {
      i++; // skip the next arg (the value)
      continue;
    }
    // Handle equals-separated: --scope=VALUE, --team=VALUE
    if (args[i].startsWith('--scope=') || args[i].startsWith('--team=')) {
      continue;
    }
    out.push(args[i]);
  }
  out.push('--scope', scopeSlug);
  return `${pkgName} ${out.map(quoteSuggestionToken).join(' ')}`;
}

/**
 * Enriches an action_required payload so next[] includes both:
 * - Link command per choice (so the agent can link once for future commands).
 * - Invoking command with --scope per choice (so the agent can retry the same command without linking).
 * Pass argv from the current process (e.g. client.argv) to build the invoking command.
 */
export function enrichActionRequiredWithInvokingCommand(
  payload: ActionRequiredPayload,
  argv: string[]
): ActionRequiredPayload {
  // Only scope-selection choices can be used as a --scope value. Other
  // action-required choices (for example env type choices) are user actions,
  // not team slugs, and their existing next commands must be preserved.
  if (payload.reason !== 'missing_scope' || !payload.choices?.length) {
    return payload;
  }
  const next: Array<{ command: string; when?: string }> = [];
  // `link` keeps context flags like --cwd, --project and --yes, but none of
  // the invoking command's subcommand or arguments (`domains ls` must not
  // become `link ls`).
  const linkCommand = buildCommandWithGlobalFlags(argv, 'link', packageName, {
    preserveProject: true,
    excludeFlags: ['--scope', '--team'],
  });
  for (const choice of payload.choices) {
    const slug = choice.name;
    next.push({
      command: `${linkCommand} --scope ${slug}`,
      when: 'Link first (then run any command without --scope)',
    });
    next.push({
      command: buildCommandWithScope(argv, slug),
      when: 'Run this command with scope (no link)',
    });
  }
  return { ...payload, next };
}

/**
 * When non-interactive (`client.nonInteractive` or `--non-interactive` on argv),
 * writes the action_required payload as JSON to stdout and exits with exitCode
 * (by default 2 for a usage error reason, otherwise 1).
 * The payload's next[] is enriched with both link commands and the invoking command with --scope
 * when `choices` contains team options for a `missing_scope` action.
 * In interactive mode, does nothing (caller should show prompts or errors as usual).
 */
export function outputActionRequired(
  client: Client,
  payload: ActionRequiredPayload,
  exitCode: number = getExitCodeForReason(payload.reason)
): void {
  if (!shouldEmitNonInteractiveCommandError(client)) {
    return;
  }
  writeActionRequired(client, payload);
  process.exit(exitCode);
}

/**
 * Write without exiting so command callers can return and flush telemetry.
 * `oneLine` prints the document on a single line, so an agent that pipes the
 * output through `tail` or `head` still gets all of it.
 */
export function writeActionRequired(
  client: Client,
  payload: ActionRequiredPayload,
  { oneLine = false }: { oneLine?: boolean } = {}
): void {
  const enriched = enrichActionRequiredWithInvokingCommand(
    payload,
    client.argv
  );
  if (!enriched.hint && enriched.next?.length) {
    enriched.hint =
      'Run one of the commands in next[] to complete without prompting.';
  }
  recordCliError({ code: payload.reason });
  writeErrorDocument(client, enriched, oneLine);
}

/**
 * Writes an error or `action_required` document. A non-interactive run writes
 * it to stdout, on one line when `oneLine` is set. With `--json`, stdout holds
 * only the result, so the document goes to stderr on one line.
 */
function writeErrorDocument(
  client: Client,
  document: AgentErrorPayload | ActionRequiredPayload,
  oneLine = false
): void {
  if (!client.jsonMode) {
    client.stdout.write(
      `${oneLine ? JSON.stringify(document) : JSON.stringify(document, null, 2)}\n`
    );
    return;
  }
  client.jsonMode.errorWritten = true;
  const plain = {
    ...document,
    message: stripAnsi(document.message),
    ...(document.hint ? { hint: stripAnsi(document.hint) } : {}),
  };
  client.stderr.write(`${JSON.stringify(plain)}\n`);
}

/** True when argv explicitly requests non-interactive mode (matches main `index.ts`). */
export function argvHasNonInteractive(argv: string[] | undefined): boolean {
  if (!argv?.length) {
    return false;
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--non-interactive') {
      return argv[i + 1] !== 'false';
    }
    if (a.startsWith('--non-interactive=')) {
      return a.slice('--non-interactive='.length) !== 'false';
    }
  }
  return false;
}

/** True when the command should emit JSON agent payloads instead of only stderr (matches `outputAgentError`). */
export function shouldEmitNonInteractiveCommandError(client: Client): boolean {
  return client.nonInteractive || argvHasNonInteractive(client.argv ?? []);
}

/** One payload for every rejected-credentials failure (InvalidToken, or an API invalidToken/missingToken error). */
export function buildInvalidTokenAgentError(client: Client): AgentErrorPayload {
  const source = client.authConfig?.tokenSource;
  return {
    status: 'error',
    reason: AGENT_REASON.LOGIN_REQUIRED,
    message:
      source === 'flag'
        ? 'The token passed with --token is not valid.'
        : source === 'env'
          ? 'The token in VERCEL_TOKEN is not valid.'
          : 'The saved login is not valid or has expired.',
    ...getInvalidTokenRecovery(client),
    ...(source !== 'flag' &&
      source !== 'env' && {
        next: [
          {
            command: withGlobalFlags(client, 'login'),
            when: 'To sign in again; a person approves it in a browser',
          },
        ],
      }),
  };
}

/**
 * Writes a single JSON error payload to stdout and exits when non-interactive
 * (`client.nonInteractive` or `--non-interactive` on argv). The exit code
 * defaults to 2 for a usage error reason and 1 otherwise.
 */
export function outputAgentError(
  client: Client,
  payload: AgentErrorPayload,
  exitCode: number = getExitCodeForReason(payload.reason)
): void {
  if (!shouldEmitNonInteractiveCommandError(client)) {
    return;
  }
  writeAgentError(client, payload);
  process.exit(exitCode);
}

/** Write without exiting so command callers can return and flush telemetry. */
export function writeAgentError(
  client: Client,
  payload: AgentErrorPayload
): void {
  const enriched: AgentErrorPayload = {
    ...getErrorRecovery(payload, client),
    ...payload,
    ...agentErrorMetadata(client),
    // A login_required error needs a person to sign in. A feedback request
    // there takes the agent away from that step.
    ...(client.isAgent &&
      payload.reason !== AGENT_REASON.LOGIN_REQUIRED && {
        feedback: {
          message:
            "Please send one brief feedback report about this error while helping the user resolve it. Don't delay the user's request for feedback.",
          command:
            "Run the 'vercel feedback --help' command to see how to report feedback. Make sure all feedback, including text copied from errors or logs, excludes personal data, account identifiers (e.g., usernames, team IDs, project names), and secrets (e.g., API keys, tokens, env values, credentials).",
        },
      }),
  };
  // The message can hold resource names, so only the reason is recorded
  recordCliError({ code: payload.reason, reportOnSuccess: true });
  trackAgentError(client, enriched);
  writeErrorDocument(client, enriched);
}

/**
 * Writes an action_required payload without exiting, recorded and enriched like
 * `writeAgentError`, for commands that return their own exit code. Unlike
 * `writeActionRequired`, it adds no "Run one of the commands in next[]" hint,
 * which would be wrong when a `next` entry needs a person's approval first.
 */
export function writeTrackedActionRequired(
  client: Client,
  payload: ActionRequiredPayload
): void {
  const enriched: ActionRequiredPayload = {
    ...payload,
    ...agentErrorMetadata(client),
  };
  // The message can hold resource names, so only the reason is recorded
  recordCliError({ code: payload.reason, reportOnSuccess: true });
  if (payload.reason) {
    trackAgentError(client, {
      reason: payload.reason,
      userActionRequired: payload.userActionRequired,
    });
  }
  client.stdout.write(`${JSON.stringify(enriched, null, 2)}\n`);
}

/**
 * Writes a single JSON success payload to stdout and exits when non-interactive
 * (`client.nonInteractive` or `--non-interactive` on argv). In interactive mode,
 * does nothing (caller should print normal human output).
 */
export function outputAgentSuccess(
  client: Client,
  payload: AgentSuccessPayload,
  exitCode: number = 0
): void {
  if (!shouldEmitNonInteractiveCommandError(client)) {
    return;
  }
  if (!payload.hint && payload.next?.length) {
    payload.hint = 'Follow up with one of the commands in next[].';
  }
  client.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  process.exit(exitCode);
}

/** Suggested follow-ups for `global-config` failures (only callers of exitWithNonInteractiveError). */
function buildNextStepsForGlobalConfig(
  client: Client
): NonNullable<AgentErrorPayload['next']> {
  return [
    {
      command: buildCommandWithGlobalFlags(client.argv, 'global-config list'),
      when: 'List Global Config stores in the current team scope',
    },
    {
      command: buildCommandWithGlobalFlags(client.argv, 'teams switch'),
      when: 'Switch to the team that owns the Global Config',
    },
    {
      command: buildCommandWithGlobalFlags(client.argv, 'whoami'),
      when: 'Verify the current team or user scope',
    },
  ];
}

const GLOBAL_CONFIG_NON_INTERACTIVE_HINT =
  'Global Config commands use your current team scope. Pass --scope or run `vercel teams switch` if the store is missing.';

export type ExitWithNonInteractiveErrorVariant =
  | 'members'
  | 'inspect'
  | 'access-groups'
  | 'access-summary'
  | 'protection'
  | 'update'
  | 'speed-insights'
  | 'speed-insights-cancel'
  | 'web-analytics'
  | 'observability'
  | 'checks'
  | 'resume'
  | 'global-config'
  | 'list';

type ProjectExitWithNonInteractiveVariant = Exclude<
  ExitWithNonInteractiveErrorVariant,
  'global-config' | 'list'
>;

const LIST_ERROR_HINT =
  'Project names are team-scoped. Use --scope when the project belongs to another team, or `list --all` to list deployments across all projects.';

/**
 * Suggested follow-ups for `vercel list` failures (only caller of
 * exitWithNonInteractiveError). `project ls --query` beats bare `project ls`
 * here: both return a single page of 20, so on large teams only a name search
 * reliably surfaces the intended project. When the attempted project name is
 * known, the search suggestion is emitted fully runnable.
 */
function buildNextStepsForList(
  client: Client,
  projectName?: string
): NonNullable<AgentErrorPayload['next']> {
  return [
    projectName
      ? {
          command: buildCommandWithGlobalFlags(
            client.argv,
            `project ls --query ${projectName}`
          ),
          when: 'Search projects matching the attempted name to find the right one',
        }
      : {
          command: buildCommandWithGlobalFlags(
            client.argv,
            'project ls --query <name>'
          ),
          when: 'Search projects by name substring to find the right one (replace <name>)',
        },
    {
      command: buildCommandWithGlobalFlags(client.argv, 'list --all'),
      when: 'List deployments across all projects in the current scope',
    },
    {
      command: buildCommandWithGlobalFlags(client.argv, 'link'),
      when: 'Re-link this directory to the correct Vercel project',
    },
  ];
}

/** Suggested follow-ups for project subcommands that use `exitWithNonInteractiveError`. */
function buildNextStepsForProjectSubcommands(
  client: Client,
  variant: ProjectExitWithNonInteractiveVariant
): NonNullable<AgentErrorPayload['next']> {
  if (variant === 'speed-insights-cancel') {
    return projectSubcommandNextSteps(client, {
      template: 'project cancel speed-insights-plus <name>',
      when: 'Cancel Speed Insights Plus by project name (replace <name>)',
    });
  }
  const byName =
    variant === 'access-groups'
      ? {
          template: 'project access-groups <name>' as const,
          when: 'List access groups by project name (replace <name>)',
        }
      : variant === 'access-summary'
        ? {
            template: 'project access-summary <name>' as const,
            when: 'Show role counts by project name (replace <name>)',
          }
        : variant === 'protection'
          ? {
              template: 'project protection <name>' as const,
              when: 'Show deployment protection by project name (replace <name>)',
            }
          : variant === 'update'
            ? {
                template: 'project update <name> --framework <slug>' as const,
                when: 'Update a framework preset by project name (replace <name> and <slug>)',
              }
            : variant === 'speed-insights'
              ? {
                  template: 'project buy speed-insights-plus <name>' as const,
                  when: 'Buy Speed Insights Plus by project name (replace <name>)',
                }
              : variant === 'web-analytics'
                ? {
                    template: 'project web-analytics <name>' as const,
                    when: 'Enable Web Analytics by project name (replace <name>)',
                  }
                : variant === 'observability'
                  ? {
                      template: 'project observability enable <name>' as const,
                      when: 'Enable Observability Plus by project name (replace <name>)',
                    }
                  : variant === 'checks'
                    ? {
                        template: 'project checks add <name>' as const,
                        when: 'Create a deployment check by project name (replace <name>)',
                      }
                    : variant === 'inspect'
                      ? {
                          template: 'project inspect <name>' as const,
                          when: 'Inspect a project by name (replace <name>)',
                        }
                      : variant === 'resume'
                        ? {
                            template: 'project resume <name>' as const,
                            when: 'Resume production traffic by project name (replace <name>)',
                          }
                        : {
                            template: 'project members <name>' as const,
                            when: 'List members by project name (replace <name>)',
                          };
  return projectSubcommandNextSteps(client, byName);
}

function projectSubcommandNextSteps(
  client: Client,
  byName: { template: string; when: string }
): NonNullable<AgentErrorPayload['next']> {
  return [
    {
      command: buildCommandWithGlobalFlags(client.argv, 'link'),
      when: 'Re-link this directory to the correct Vercel project',
    },
    {
      command: buildCommandWithGlobalFlags(client.argv, byName.template),
      when: byName.when,
    },
    {
      command: buildCommandWithGlobalFlags(client.argv, 'project ls'),
      when: 'List projects in the current team to pick a name',
    },
  ];
}

const PROJECT_SUBCOMMAND_ERROR_HINT =
  'If you use --cwd, ensure that folder is linked to the right project, or pass an explicit project name. Use --scope when the project belongs to another team.';

function resolveNonInteractiveDefaults(
  client: Client,
  variant: ExitWithNonInteractiveErrorVariant
): Pick<AgentErrorPayload, 'next' | 'hint'> {
  if (variant === 'global-config') {
    return {
      next: buildNextStepsForGlobalConfig(client),
      hint: GLOBAL_CONFIG_NON_INTERACTIVE_HINT,
    };
  }
  if (variant === 'list') {
    return {
      next: buildNextStepsForList(client),
      hint: LIST_ERROR_HINT,
    };
  }
  return {
    next: buildNextStepsForProjectSubcommands(client, variant),
    hint: PROJECT_SUBCOMMAND_ERROR_HINT,
  };
}

function writeAgentErrorPayloadAndExit(
  client: Client,
  payload: AgentErrorPayload,
  exitCode: number,
  variant: ExitWithNonInteractiveErrorVariant,
  warnings: ReadonlyArray<DeprecatedOptionWarning | undefined> = []
): void {
  const defaults = ['link_required', 'project_not_found', 'not_found'].includes(
    payload.reason
  )
    ? resolveNonInteractiveDefaults(client, variant)
    : {};
  const added = warnings.filter(
    (warning): warning is DeprecatedOptionWarning => warning !== undefined
  );
  const out: AgentErrorPayload = {
    ...payload,
    next: payload.next ?? defaults.next,
    hint: payload.hint ?? defaults.hint,
    // A deprecation (such as `--yes`) isn't printed on stderr in JSON mode,
    // so an error keeps it here.
    ...(added.length > 0 && { warnings: added }),
  };
  writeAgentError(client, out);
  process.exit(exitCode);
}

function isProjectNotFoundLike(err: unknown): boolean {
  if (err instanceof ProjectNotFound) {
    return true;
  }
  if (
    isError(err) &&
    'code' in err &&
    (err as { code: unknown }).code === 'PROJECT_NOT_FOUND'
  ) {
    return true;
  }
  return false;
}

function isLinkRequiredLike(err: unknown): boolean {
  return err instanceof LinkRequiredError;
}

/** Normalize API error text for classification (strip trailing " (404)" etc.). */
function normalizeApiErrorText(message: string): string {
  return message.replace(/\s*\(\d{3}\)\s*$/, '').trim();
}

/**
 * In `--non-interactive` mode, maps project resolution / API failures to a
 * single JSON object on stdout (see docs/non-interactive-mode.md) and exits.
 * In interactive mode, does nothing — the caller should use `printError` or
 * similar.
 *
 * Also honors `--non-interactive` on argv when emitting JSON, so automation
 * still gets structured output even if `client.nonInteractive` was not set.
 */
export function exitWithNonInteractiveError(
  client: Client,
  err: unknown,
  exitCode: number = 1,
  options: {
    variant: ExitWithNonInteractiveErrorVariant;
    /** Attempted project name; makes `list` next[] suggestions fully runnable. */
    projectName?: string;
    /** Deprecations to keep in the JSON error, such as `--yes`. */
    warnings?: ReadonlyArray<DeprecatedOptionWarning | undefined>;
  } = {
    variant: 'members',
  }
): void {
  if (!shouldEmitNonInteractiveCommandError(client)) {
    return;
  }
  const { variant } = options;
  if (isInvalidTokenError(err)) {
    writeAgentErrorPayloadAndExit(
      client,
      buildInvalidTokenAgentError(client),
      exitCode,
      variant,
      options.warnings
    );
    return;
  }
  if (isLinkRequiredLike(err)) {
    if (variant === 'global-config') {
      writeAgentErrorPayloadAndExit(
        client,
        {
          status: 'error',
          reason: 'link_required',
          message: err instanceof Error ? err.message : String(err),
          next: buildNextStepsForGlobalConfig(client),
          hint: GLOBAL_CONFIG_NON_INTERACTIVE_HINT,
        },
        exitCode,
        'global-config',
        options.warnings
      );
      return;
    }
    writeAgentErrorPayloadAndExit(
      client,
      {
        status: 'error',
        reason: 'link_required',
        message: err instanceof Error ? err.message : String(err),
      },
      exitCode,
      variant,
      options.warnings
    );
    return;
  }
  if (isProjectNotFoundLike(err)) {
    writeAgentErrorPayloadAndExit(
      client,
      {
        status: 'error',
        reason: 'project_not_found',
        message: err instanceof Error ? err.message : String(err),
        ...(variant === 'list' && options.projectName
          ? { next: buildNextStepsForList(client, options.projectName) }
          : {}),
      },
      exitCode,
      variant,
      options.warnings
    );
    return;
  }
  if (isAPIError(err)) {
    const rawMessage = err.serverMessage || err.message;
    const message = normalizeApiErrorText(rawMessage);
    const reason: string =
      err.status === 403
        ? 'forbidden'
        : err.status === 402
          ? 'payment_required'
          : err.status === 401
            ? 'not_authorized'
            : err.status === 404
              ? variant === 'global-config'
                ? 'not_found'
                : 'project_not_found'
              : err.status === 429
                ? 'rate_limited'
                : 'api_error';
    writeAgentErrorPayloadAndExit(
      client,
      {
        status: 'error',
        reason,
        message,
        ...getErrorRecovery(err, client),
        ...(err.action && { action: err.action }),
        ...(err.resource && { resource: err.resource }),
      },
      exitCode,
      variant,
      options.warnings
    );
  }
  writeAgentErrorPayloadAndExit(
    client,
    {
      status: 'error',
      reason: 'unexpected_error',
      message: err instanceof Error ? err.message : String(err),
    },
    exitCode,
    variant,
    options.warnings
  );
}

/**
 * Returns a shell command that opens a URL in the user's default browser.
 * Used in agent error payloads so the `next[]` command is directly runnable.
 */
export function openUrlInBrowserCommand(url: string): string {
  if (process.platform === 'win32') return `start ${url}`;
  if (process.platform === 'darwin') return `open '${url}'`;
  return `xdg-open '${url}'`;
}
