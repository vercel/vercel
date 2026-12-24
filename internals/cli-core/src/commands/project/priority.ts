import chalk from 'chalk';
import type Client from '../../util/client';
import type { Project, Team } from '@vercel-internals/types';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import {
  isAPIError,
  LinkRequiredError,
  ProjectNotFound,
} from '../../util/errors-ts';
import { emoji, prependEmoji } from '../../util/emoji';
import { getCommandName, getCommandNamePlain } from '../../util/pkg-name';
import { getGlobalFlagsFromArgs } from '../../util/arg-common';
import {
  outputAgentError,
  outputActionRequired,
  buildCommandWithGlobalFlags,
  shouldEmitNonInteractiveCommandError,
  writeAgentError,
  type AgentErrorPayload,
} from '../../util/agent-output';
import {
  AGENT_ACTION,
  AGENT_REASON,
  AGENT_STATUS,
} from '../../util/agent-output-constants';
import {
  buyPrioritySubcommand,
  cancelPrioritySubcommand,
  prioritySubcommand,
} from './command';
import { writeJsonResult } from '../../util/json-output';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { resolveAddonProject } from '../../util/projects/addon-target';
import { projectNextStep } from '../../util/projects/project-scope-args';
import { isTeamExplicit, requireApproval } from '../../util/approval';
import type { ApprovalResult } from '../../util/approval/types';
import { warnDeprecatedSubcommand } from '../../util/warn-deprecated-subcommand';
import {
  validateJsonOutput,
  wantsMachineReadableOutput,
} from '../../util/output-format';
import output from '../../output-manager';
import getProjectByCwdOrLink from '../../util/projects/get-project-by-cwd-or-link';
import getTeamByIdOrSlug from '../../util/teams/get-team-by-id-or-slug';
import { canPrompt } from '../../util/can-prompt';
import { isInteractiveHumanRun } from '../../util/agent/is-interactive-human-run';
import {
  BUY_PRO_COMMAND,
  PRIORITY_PROJECT_BUY_COMMAND,
  buyProFix,
  isProOrEnterprisePlan,
  targetRecovery,
  type ObservabilityPlusFix,
} from '../../util/metrics/plan-gate';
import { quoteArg } from '../../util/flags/quote-arg';
import { formatMinorUnits } from '../../util/billing/format';
import {
  ProjectAddonTelemetryClient,
  type ProjectAddonResult,
} from '../../util/telemetry/commands/project/addon';

const PRODUCT = 'Priority project';
const ADDON = 'priority';
const CANCEL_COMMAND = `project cancel ${ADDON}`;
const DEPRECATED_ENABLE_COMMAND = 'project priority enable';
const DEPRECATED_DISABLE_COMMAND = 'project priority disable';

const PUBLIC_BETA_AGREEMENT_URL =
  'https://vercel.com/docs/release-phases/public-beta-agreement';
const PRIORITY_DOCS_URL =
  'https://vercel.com/docs/vercel-firewall/priority-projects';
// Matches the dashboard fallback when the team has no Priority price.
const DEFAULT_PRIORITY_PRICE = 200_00;

const PRIORITY_FEATURES = [
  'Advanced bot signals: name, category and verification for unverified bots in the dashboard, Firewall rules, request headers and Log Drains',
  'Firewall and BotID anomaly alerts',
  'Enhanced log context: the matched rule, bot details and client ASN and country on each request',
  'Higher Firewall limits',
  'Page Integrity for client-side monitoring of scripts and connections on your pages',
  'Response status and header conditions in rate limiting rules',
];

// Enterprise already has these without Priority, so only list them for Pro.
const PRO_ONLY_FEATURE =
  'The OWASP core ruleset and User Agent or header rate limiting keys';
const PRO_ONLY_DOWNGRADE_EFFECT =
  "The OWASP core ruleset turns off and you can't add User Agent or header rate limiting keys";

function isEnterprise(team: Team | undefined): boolean {
  return team?.billing?.plan === 'enterprise';
}

function priorityFeatures(team: Team | undefined): string[] {
  return isEnterprise(team)
    ? PRIORITY_FEATURES
    : [...PRIORITY_FEATURES, PRO_ONLY_FEATURE];
}

function downgradeEffects(team: Team | undefined): string[] {
  const effects = [
    'Bot Management shows verified bots only and unverified bot data is hidden',
    "Firewall rules that use bot or response conditions stop running, and you can't edit them until you upgrade again",
    'Bot headers are no longer sent to your middleware and functions',
    'Bot and client fields are removed from Logs, Log Drains and the Observability query builder',
    'Page Integrity turns off',
    'Firewall and BotID anomaly alerts stop',
    "Firewall limits return to your plan's limits. Existing rules stay active, but you can't add new ones above the limit",
  ];
  return isEnterprise(team) ? effects : [...effects, PRO_ONLY_DOWNGRADE_EFFECT];
}

function monthlyPrice(team: Team | undefined): string {
  return `${formatMinorUnits(
    team?.billing?.invoiceItems?.securityPlus?.price ?? DEFAULT_PRIORITY_PRICE,
    team?.billing?.currency
  )}/month`;
}

function printList(title: string, items: string[]): void {
  output.print(`${title}\n${items.map(item => `  - ${item}`).join('\n')}\n\n`);
}

function printPriorityFeatures(title: string, team?: Team): void {
  printList(title, priorityFeatures(team));
  output.print(
    'OWASP inspection and Page Integrity views are billed separately by usage.\n' +
      `Learn more: ${PRIORITY_DOCS_URL}\n\n`
  );
}

function teamLabel(team: Team): string {
  return team.name && team.name !== team.slug
    ? `${team.slug} (${team.name})`
    : team.slug;
}

/** Writes one JSON error when `--json` is set. Non-interactive runs exit. */
function emitJsonError(
  client: Client,
  asJson: boolean,
  payload: AgentErrorPayload,
  exitCode: number
): boolean {
  if (!asJson) {
    return false;
  }
  if (shouldEmitNonInteractiveCommandError(client)) {
    outputAgentError(client, payload, exitCode);
  }
  writeAgentError(client, payload);
  return true;
}

function apiErrorReason(err: { status?: number; code?: string }): string {
  if (err.code === 'plan_not_supported') {
    return AGENT_REASON.PLAN_UPGRADE_REQUIRED;
  }
  if (err.status === 403) {
    return 'forbidden';
  }
  if (err.status === 402) {
    return 'payment_required';
  }
  if (err.status === 401) {
    return 'not_authorized';
  }
  if (err.status === 429) {
    return AGENT_REASON.RATE_LIMITED;
  }
  return AGENT_REASON.API_ERROR;
}

function thrownErrorPayload(error: unknown): AgentErrorPayload {
  if (isAPIError(error)) {
    return {
      status: AGENT_STATUS.ERROR,
      reason: apiErrorReason(error),
      message: error.serverMessage || error.message,
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof ProjectNotFound) {
    return {
      status: AGENT_STATUS.ERROR,
      reason: AGENT_REASON.PROJECT_NOT_FOUND,
      message,
    };
  }
  if (error instanceof LinkRequiredError) {
    return {
      status: AGENT_STATUS.ERROR,
      reason: AGENT_REASON.NOT_LINKED,
      message,
    };
  }
  return {
    status: AGENT_STATUS.ERROR,
    reason: AGENT_REASON.API_ERROR,
    message,
  };
}

function failUsage(client: Client, asJson: boolean, message: string): number {
  if (
    emitJsonError(
      client,
      asJson,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message,
      },
      2
    )
  ) {
    return 2;
  }
  output.error(message);
  return 2;
}

/** The telemetry result for a failed Priority request, from its reason. */
function apiErrorResult(err: {
  status?: number;
  code?: string;
}): ProjectAddonResult {
  const reason = apiErrorReason(err);
  if (reason === AGENT_REASON.PLAN_UPGRADE_REQUIRED) {
    return 'plan_limit';
  }
  return reason === 'forbidden' ? 'forbidden' : 'failed';
}

/**
 * Turns Priority on or off and reports a failure. With `result: 'legacy'` it
 * also prints what the deprecated `project priority` commands print on
 * success; `buy` and `cancel` print their own result.
 */
async function setPriority(
  client: Client,
  project: Project,
  enabled: boolean,
  asJson: boolean,
  telemetry: ProjectAddonTelemetryClient,
  result: 'legacy' | 'none' = 'legacy'
): Promise<number> {
  try {
    await client.fetch(
      `/v1/security/priority?projectId=${encodeURIComponent(project.id)}`,
      {
        method: 'POST',
        body: { enabled },
        accountId: project.accountId,
      }
    );
  } catch (err: unknown) {
    telemetry.trackAddonResult(
      isAPIError(err) ? apiErrorResult(err) : 'failed',
      project
    );
    if (isAPIError(err)) {
      const message =
        err.serverMessage ||
        `${PRODUCT} could not be ${enabled ? 'enabled' : 'disabled'} for ${
          project.name
        }.`;
      const upgradeHint =
        err.code === 'plan_not_supported' && enabled
          ? `Upgrade with ${getCommandName(
              `${BUY_PRO_COMMAND} --scope ${quoteArg(project.accountId)}`
            )}.`
          : undefined;
      if (
        emitJsonError(
          client,
          asJson,
          {
            status: AGENT_STATUS.ERROR,
            reason: apiErrorReason(err),
            message,
            ...(upgradeHint ? { hint: upgradeHint } : {}),
          },
          1
        )
      ) {
        return 1;
      }
      output.error(message);
      if (upgradeHint) {
        output.log(upgradeHint);
      }
      return 1;
    }
    if (emitJsonError(client, asJson, thrownErrorPayload(err), 1)) {
      return 1;
    }
    printError(err, client);
    return 1;
  }

  if (result === 'none') {
    return 0;
  }

  if (asJson) {
    client.stdout.write(
      `${JSON.stringify(
        {
          enabled,
          projectId: project.id,
          projectName: project.name,
        },
        null,
        2
      )}\n`
    );
    return 0;
  }

  output.log(
    `${PRODUCT} is ${enabled ? 'enabled' : 'disabled'} for ${project.name}.`
  );
  return 0;
}

function refuseEnablePlan(
  client: Client,
  asJson: boolean,
  message: string,
  fix?: ObservabilityPlusFix,
  reason: string = AGENT_REASON.PLAN_UPGRADE_REQUIRED,
  data?: Record<string, unknown>
): number {
  const payload: AgentErrorPayload = {
    status: AGENT_STATUS.ERROR,
    reason,
    message,
    userActionRequired: true,
    hint: fix?.hint,
    ...(data ? { data } : {}),
    ...(fix?.command
      ? {
          next: [
            {
              command: buildCommandWithGlobalFlags(
                client.argv,
                fix.command,
                undefined,
                {
                  excludeFlags: [
                    '--non-interactive',
                    '--project',
                    '--yes',
                    ...(fix.excludeFlags ?? []),
                  ],
                }
              ),
              ...(fix.when ? { when: fix.when } : {}),
            },
          ],
        }
      : { next: undefined }),
  };
  if (shouldEmitNonInteractiveCommandError(client)) {
    outputAgentError(client, payload, 1);
  }
  if (asJson) {
    writeAgentError(client, payload);
    return 1;
  }
  output.error(message);
  if (fix?.hint) {
    output.log(fix.hint);
  }
  return 1;
}

async function enableableTeam(
  client: Client,
  project: Project,
  asJson: boolean,
  telemetry: ProjectAddonTelemetryClient
): Promise<Team | number> {
  const accountId = project.accountId;
  if (!accountId?.startsWith('team_')) {
    telemetry.trackAddonResult('plan_limit', project);
    return refuseEnablePlan(
      client,
      asJson,
      `${PRODUCT} is only available on team accounts. Use --scope to specify one.`,
      undefined,
      AGENT_REASON.MISSING_SCOPE
    );
  }

  let team;
  try {
    team = await getTeamByIdOrSlug(client, accountId, {
      useCurrentTeam: false,
    });
  } catch (error) {
    telemetry.trackAddonResult('failed', project);
    if (emitJsonError(client, asJson, thrownErrorPayload(error), 1)) {
      return 1;
    }
    printError(error, client);
    return 1;
  }

  if (!isProOrEnterprisePlan(team.billing?.plan)) {
    telemetry.trackAddonResult('plan_limit', project);
    // Plan guidance may be logged by automation; use public pricing only.
    const publicPrice = monthlyPrice(undefined);
    if (!asJson && !shouldEmitNonInteractiveCommandError(client)) {
      printPriorityFeatures(
        `On Pro, Priority costs ${chalk.bold(publicPrice)} per project and adds:`
      );
    }
    // `buy pro` acts on the globally selected team, which may not be the
    // project's (a linked directory does not change it), so name the team.
    return refuseEnablePlan(
      client,
      asJson,
      `Priority Projects are only available on Pro or Enterprise team plans.`,
      targetRecovery(
        buyProFix(
          `Upgrade with ${getCommandName(BUY_PRO_COMMAND)}, then run ${getCommandName(PRIORITY_PROJECT_BUY_COMMAND)}.`
        ),
        { projectName: project.name, scope: team.slug }
      ),
      AGENT_REASON.PLAN_UPGRADE_REQUIRED,
      // Lets an agent show public pricing and features before `buy pro`.
      {
        priority: {
          price: publicPrice,
          features: priorityFeatures(undefined),
          docsUrl: PRIORITY_DOCS_URL,
        },
      }
    );
  }
  if (team.billing?.status === 'trialing') {
    telemetry.trackAddonResult('plan_limit', project);
    return refuseEnablePlan(
      client,
      asJson,
      `${PRODUCT} is not available during the Pro trial period.`
    );
  }
  return team;
}

/** Reports a usage error from the parser, as JSON when the run asked for it. */
function failParse(client: Client, argv: string[], error: unknown): number {
  const message = error instanceof Error ? error.message : String(error);
  if (client.nonInteractive) {
    outputAgentError(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message,
      },
      2
    );
  }
  if (
    emitJsonError(
      client,
      wantsMachineReadableOutput(undefined, argv),
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message,
      },
      2
    )
  ) {
    return 2;
  }
  printError(error, client);
  return 2;
}

/** The team that owns a project. Returns an exit code when it can't be read. */
async function owningTeam(
  client: Client,
  project: Project,
  asJson: boolean,
  telemetry: ProjectAddonTelemetryClient
): Promise<Team | undefined | number> {
  if (!project.accountId?.startsWith('team_')) {
    return undefined;
  }
  try {
    return await getTeamByIdOrSlug(client, project.accountId, {
      useCurrentTeam: false,
    });
  } catch (error) {
    telemetry.trackAddonResult('failed', project);
    if (emitJsonError(client, asJson, thrownErrorPayload(error), 1)) {
      return 1;
    }
    printError(error, client);
    return 1;
  }
}

/** `<command> <project>` with `--scope` for the team that owns the project. */
function scopedCommand(
  command: string,
  project: Project,
  team: Team | undefined
): string {
  return `${command} ${project.name}${team ? ` --scope ${team.slug}` : ''}`;
}

/**
 * `vercel project buy priority <name>`. Priority is in public beta, so buying
 * it keeps a person's confirmation: the price, what it adds, and the Public
 * Beta Agreement are shown in a terminal, and nothing is bought without one.
 */
export async function buyPriority(
  client: Client,
  argv: string[]
): Promise<number> {
  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(buyPrioritySubcommand.options)
    );
  } catch (error) {
    return failParse(client, argv, error);
  }

  const asJson = Boolean(parsedArgs.flags['--json']);
  if (parsedArgs.args.length > 1) {
    return failUsage(
      client,
      asJson,
      `Invalid number of arguments. Usage: \`vercel ${PRIORITY_PROJECT_BUY_COMMAND} <name>\``
    );
  }

  const telemetry = new ProjectAddonTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentProject(parsedArgs.args[0]);

  // Nothing is bought without a terminal, so only the project name is
  // required here. The person who confirms sees the team.
  const project = await resolveAddonProject(client, {
    command: PRIORITY_PROJECT_BUY_COMMAND,
    projectNameOrId: parsedArgs.args[0],
    noTerminal: false,
    variant: 'inspect',
  });
  if (typeof project === 'number') {
    return project;
  }

  // Plan before canPrompt so Hobby is sent to `buy pro` instead of being
  // told to confirm a Priority charge it cannot buy. Use the project's org,
  // not the globally selected team.
  const team = await enableableTeam(client, project, asJson, telemetry);
  if (typeof team === 'number') {
    return team;
  }

  // Buying Priority means accepting the Public Beta Agreement, which only a
  // person can do, so without a terminal nothing is bought.
  if (!canPrompt(client)) {
    const globalFlags = getGlobalFlagsFromArgs(client.argv.slice(2)).filter(
      flag => flag !== '--non-interactive'
    );
    const interactiveCommand = getCommandNamePlain(
      `${PRIORITY_PROJECT_BUY_COMMAND} ${project.name}${
        globalFlags.length ? ` ${globalFlags.join(' ')}` : ''
      }`
    );
    // Team-specific rates belong in the interactive prompt, not CI or agent logs.
    const required = {
      status: AGENT_STATUS.ACTION_REQUIRED,
      reason: AGENT_REASON.CONFIRMATION_REQUIRED,
      action: AGENT_ACTION.CONFIRMATION_REQUIRED,
      message:
        `Upgrading ${project.name} on team ${team.slug} to Priority incurs charges. ` +
        `Priority projects are in public beta, and upgrading means the user accepts ${PUBLIC_BETA_AGREEMENT_URL}. ` +
        'This cannot be confirmed non-interactively: the user must run this command in a terminal to review pricing and confirm.',
      userActionRequired: true,
      hint: 'Surface this to the user; enabling a paid feature cannot be automated.',
      next: [
        {
          command: interactiveCommand,
          when: 'user runs this command in an interactive terminal',
        },
      ],
    };
    telemetry.trackAddonResult('confirmation_required', project);
    if (shouldEmitNonInteractiveCommandError(client)) {
      outputActionRequired(client, required, 1);
    }
    if (asJson) {
      client.stdout.write(`${JSON.stringify(required, null, 2)}\n`);
      return 1;
    }
    output.error(
      'This command must be run interactively because upgrading to Priority incurs charges.'
    );
    return 1;
  }

  // Being able to answer a prompt does not make its output private. In
  // particular, stdin may be a terminal while stderr is captured in a log.
  const price = isInteractiveHumanRun(client, 'project')
    ? monthlyPrice(team)
    : undefined;
  const pricingNotice = price
    ? ''
    : "Review pricing in your team's billing dashboard.\n\n";

  output.print(
    prependEmoji(
      `Upgrading ${chalk.bold(project.name)} on team ${chalk.bold(
        teamLabel(team)
      )} to Priority adds ${
        price ? chalk.bold(price) : 'a recurring charge'
      } to your subscription. You may also be charged a prorated amount for the rest of this billing period.\n\n${pricingNotice}`,
      emoji('warning')
    )
  );
  printPriorityFeatures('Priority adds:', team);
  output.print(
    `Priority projects are in public beta. Upgrading means that you accept ${PUBLIC_BETA_AGREEMENT_URL}\n\n`
  );
  const confirmed = await client.input.confirm(
    `Upgrade ${project.name} on ${team.slug} to Priority?`,
    false
  );
  if (!confirmed) {
    telemetry.trackAddonResult('declined', project);
    output.log('Canceled');
    return 0;
  }

  const alreadyBought =
    (project as Project & { tier?: string }).tier === 'priority';
  const exitCode = await setPriority(
    client,
    project,
    true,
    asJson,
    telemetry,
    'none'
  );
  if (exitCode !== 0) {
    return exitCode;
  }
  telemetry.trackAddonResult(
    alreadyBought ? 'already_active' : 'bought',
    project
  );

  if (asJson) {
    return writeJsonResult(client, {
      project: { id: project.id, name: project.name },
      team: { id: team.id, slug: team.slug },
      addon: ADDON,
      outcome: alreadyBought ? 'unchanged' : 'bought',
      next: [
        projectNextStep(
          client,
          team.slug,
          ['project', 'cancel', ADDON, project.name],
          'Cancel Priority for this project'
        ),
      ],
    });
  }

  if (alreadyBought) {
    output.print(
      `  ${chalk.bold(project.name)} already has Priority. Nothing new was bought.\n`
    );
  } else {
    printAlignedLabel('Bought', 'Priority', { gutter: '✓' });
    printAlignedLabel('Project', project.name);
    printAlignedLabel('Team', teamLabel(team));
  }
  output.print(
    `\n  To cancel it:\n    ${getCommandNamePlain(
      scopedCommand(CANCEL_COMMAND, project, team)
    )}\n`
  );
  return 0;
}

/**
 * `vercel project cancel priority <name>`. Stopping Priority turns off
 * Firewall rules and other protection, so it needs an approval: a terminal
 * asks, and elsewhere `--confirm-name` names the project. The project is
 * found by name, never through the folder's link, and nothing is approved
 * without its team: the team is explicit, or a person sees it in the question.
 * So an approval can't be turned on another team's project.
 */
export async function cancelPriority(
  client: Client,
  argv: string[]
): Promise<number> {
  const noTerminal = !canPrompt(client);
  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(cancelPrioritySubcommand.options)
    );
  } catch (error) {
    return failParse(client, argv, error);
  }

  const asJson = Boolean(parsedArgs.flags['--json']);
  if (parsedArgs.args.length > 1) {
    return failUsage(
      client,
      asJson,
      `Invalid number of arguments. Usage: \`vercel ${CANCEL_COMMAND} <name>\``
    );
  }

  const telemetry = new ProjectAddonTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentProject(parsedArgs.args[0]);

  const project = await resolveAddonProject(client, {
    command: CANCEL_COMMAND,
    projectNameOrId: parsedArgs.args[0],
    noTerminal,
    variant: 'inspect',
  });
  if (typeof project === 'number') {
    return project;
  }
  const team = await owningTeam(client, project, asJson, telemetry);
  if (typeof team === 'number') {
    return team;
  }

  const confirmName = parsedArgs.flags['--confirm-name'];
  let ask = !noTerminal;
  if (noTerminal || confirmName !== undefined) {
    // Team-specific rates stay out of this preview: it can end up in CI or
    // agent logs.
    // `--json` asks for a document, so a stop without a terminal is reported
    // as one, the way a non-interactive run reports it.
    const wasNonInteractive = client.nonInteractive;
    if (asJson) {
      client.nonInteractive = true;
    }
    let approval: ApprovalResult;
    try {
      approval = await requireApproval(
        client,
        cancelPrioritySubcommand.consequence,
        {
          kind: 'change',
          action: 'cancel Priority',
          noun: 'project',
          target: project.name,
          team: team?.slug,
          effects: [
            "Stops the project's Priority charge. The team plan doesn't change.",
            ...downgradeEffects(team),
          ],
        },
        { '--confirm-name': confirmName }
      );
    } finally {
      client.nonInteractive = wasNonInteractive;
    }
    if (!approval.approved) {
      telemetry.trackAddonResult(
        approval.exitCode === 130 ? 'declined' : 'confirmation_required',
        project
      );
      return approval.exitCode;
    }
    // `--confirm-name` names the project, not its team. At a terminal the
    // team may come from the folder's `vercel.json`, which anyone with the
    // repository can change, so the name skips the question only when the
    // team is explicit too. Otherwise the question below shows the team.
    ask = !noTerminal && !(await isTeamExplicit(client));
  }
  if (ask) {
    // Being able to answer a prompt does not make its output private. In
    // particular, stdin may be a terminal while stderr is captured in a log.
    const price = isInteractiveHumanRun(client, 'project')
      ? monthlyPrice(team)
      : undefined;
    const confirmed = await confirmStop(client, project, team, price);
    if (!confirmed) {
      telemetry.trackAddonResult('declined', project);
      output.log('Canceled');
      return 0;
    }
  }

  const hadIt = (project as Project & { tier?: string }).tier === 'priority';
  const exitCode = await setPriority(
    client,
    project,
    false,
    asJson,
    telemetry,
    'none'
  );
  if (exitCode !== 0) {
    return exitCode;
  }
  telemetry.trackAddonResult(hadIt ? 'canceled' : 'not_active', project);

  if (asJson) {
    return writeJsonResult(client, {
      project: { id: project.id, name: project.name },
      ...(team ? { team: { id: team.id, slug: team.slug } } : {}),
      addon: ADDON,
      outcome: 'canceled',
      next: [
        projectNextStep(
          client,
          team?.slug,
          ['project', 'buy', ADDON, project.name],
          'A person buys Priority for this project again, in a terminal'
        ),
      ],
    });
  }

  printAlignedLabel('Canceled', 'Priority', { gutter: '✓' });
  printAlignedLabel('Project', project.name);
  if (team) {
    printAlignedLabel('Team', teamLabel(team));
  }
  output.print(
    `\n  ${
      hadIt ? 'Its Priority features are off' : 'Priority is off for it'
    }. Any charge for Priority on this project ends with the\n  current billing period.\n` +
      `\n  To buy it again:\n    ${getCommandNamePlain(
        scopedCommand(PRIORITY_PROJECT_BUY_COMMAND, project, team)
      )}\n`
  );
  return 0;
}

/** Shows what stopping Priority does and asks. `price` is the team's rate. */
async function confirmStop(
  client: Client,
  project: Project,
  team: Team | undefined,
  price: string | undefined
): Promise<boolean> {
  const pricingNotice = price
    ? ''
    : "Review pricing in your team's billing dashboard.\n\n";
  output.print(
    prependEmoji(
      `Removing Priority from ${chalk.bold(project.name)}${
        team ? ` on team ${chalk.bold(teamLabel(team))}` : ''
      } stops its${price ? ` ${chalk.bold(price)}` : ''} Priority charge. Your team plan doesn't change.\n\n${pricingNotice}`,
      emoji('warning')
    )
  );
  printList('When you remove Priority:', downgradeEffects(team));
  output.print(
    `Upgrading again reactivates these features and rules, except ${
      isEnterprise(team)
        ? 'Page Integrity'
        : 'the OWASP core ruleset and Page Integrity'
    }, which you turn on again yourself.\n\n`
  );
  return client.input.confirm(
    `Remove Priority from ${project.name}${team ? ` on ${team.slug}` : ''}?`,
    false
  );
}

/**
 * The new command to print for a deprecated one, with the project the run
 * named and its other options. It only reads the arguments: finding the
 * project of a linked folder would load the folder's configuration, and a
 * command that changes nothing must not run it.
 */
function replacementCommand(
  client: Client,
  command: string,
  nameArg: string | undefined
): string {
  const globalFlags = getGlobalFlagsFromArgs(client.argv.slice(2)).filter(
    flag => !flag.startsWith('--non-interactive')
  );
  return getCommandNamePlain(
    `${command} ${nameArg ?? '<name>'}${
      globalFlags.length ? ` ${globalFlags.join(' ')}` : ''
    }`
  );
}

/** Stops a deprecated command and names the new one. Exit code 1. */
function failDeprecated(
  client: Client,
  asJson: boolean,
  message: string,
  command: string,
  when: string
): number {
  const payload: AgentErrorPayload = {
    status: AGENT_STATUS.ERROR,
    reason: AGENT_REASON.DEPRECATED,
    message,
    next: [{ command, when }],
  };
  if (shouldEmitNonInteractiveCommandError(client)) {
    outputAgentError(client, payload, 1);
  }
  if (asJson) {
    writeAgentError(client, payload);
    return 1;
  }
  output.error(message);
  return 1;
}

/**
 * The deprecated `vercel project priority` group. Priority is bought with
 * `project buy priority` and canceled with `project cancel priority`.
 *
 * - `enable` buys nothing in any mode and names the buy command.
 * - `disable` keeps its old contract, a confirmation in a terminal and
 *   nothing changed without one, and names the cancel command.
 */
export default async function priority(
  client: Client,
  argv: string[]
): Promise<number> {
  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(prioritySubcommand.options)
    );
  } catch (error) {
    return failParse(client, argv, error);
  }

  const formatResult = validateJsonOutput(parsedArgs.flags);
  if (!formatResult.valid) {
    return failUsage(client, false, formatResult.error);
  }
  const asJson = formatResult.jsonOutput;

  const action = parsedArgs.args[0];
  if (action !== 'enable' && action !== 'disable') {
    return failUsage(
      client,
      asJson,
      `\`vercel project priority\` is deprecated. Buy Priority with \`vercel ${PRIORITY_PROJECT_BUY_COMMAND} <name>\`, and cancel it with \`vercel ${CANCEL_COMMAND} <name>\`.`
    );
  }

  if (parsedArgs.args.length > 2) {
    return failUsage(
      client,
      asJson,
      `Invalid number of arguments. Usage: \`vercel project priority ${action} [name]\``
    );
  }

  const nameArg = parsedArgs.args[1];

  const telemetry = new ProjectAddonTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentProject(nameArg);
  telemetry.trackCliArgumentAction(action);

  if (action === 'enable') {
    warnDeprecatedSubcommand(
      client,
      DEPRECATED_ENABLE_COMMAND,
      PRIORITY_PROJECT_BUY_COMMAND
    );
    const buyCommand = replacementCommand(
      client,
      PRIORITY_PROJECT_BUY_COMMAND,
      nameArg
    );
    telemetry.trackAddonResult('deprecated');
    return failDeprecated(
      client,
      asJson,
      `\`vercel ${DEPRECATED_ENABLE_COMMAND}\` no longer buys Priority. Nothing was bought. Run \`${buyCommand}\`.`,
      buyCommand,
      'user runs this command in an interactive terminal'
    );
  }

  warnDeprecatedSubcommand(client, DEPRECATED_DISABLE_COMMAND, CANCEL_COMMAND);

  if (!canPrompt(client)) {
    const cancelCommand = replacementCommand(client, CANCEL_COMMAND, nameArg);
    telemetry.trackAddonResult('deprecated');
    return failDeprecated(
      client,
      asJson,
      `\`vercel ${DEPRECATED_DISABLE_COMMAND}\` is deprecated and changed nothing. Run \`${cancelCommand}\`.`,
      cancelCommand,
      'Cancel Priority for this project; it says what stops and how to approve it'
    );
  }

  let project: Project;
  try {
    project = await getProjectByCwdOrLink({
      client,
      commandName: 'project priority',
      projectNameOrId: nameArg,
      forReadOnlyCommand: true,
    });
  } catch (error) {
    if (emitJsonError(client, asJson, thrownErrorPayload(error), 1)) {
      return 1;
    }
    printError(error, client);
    return 1;
  }
  const team = await owningTeam(client, project, asJson, telemetry);
  if (typeof team === 'number') {
    return team;
  }

  // Being able to answer a prompt does not make its output private. In
  // particular, stdin may be a terminal while stderr is captured in a log.
  const price = isInteractiveHumanRun(client, 'project')
    ? monthlyPrice(team)
    : undefined;
  if (!(await confirmStop(client, project, team, price))) {
    telemetry.trackAddonResult('declined', project);
    output.log('Canceled');
    return 0;
  }
  const exitCode = await setPriority(client, project, false, asJson, telemetry);
  if (exitCode === 0) {
    telemetry.trackAddonResult('canceled', project);
  }
  return exitCode;
}
