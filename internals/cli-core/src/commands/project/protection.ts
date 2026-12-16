import type Client from '../../util/client';
import { canPrompt } from '../../util/can-prompt';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import {
  buildCommandWithGlobalFlags,
  exitWithNonInteractiveError,
  outputActionRequired,
  outputAgentError,
  type AgentErrorPayload,
} from '../../util/agent-output';
import { LinkRequiredError } from '../../util/errors-ts';
import { quoteWindowsArg } from '../../util/flags/quote-arg';
import { quoteShellArg } from '../../util/pagination';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { getGlobalFlagsFromArgs } from '../../util/arg-common';
import {
  getCommandName,
  getCommandNamePlain,
  packageName,
} from '../../util/pkg-name';
import {
  buyPasswordProtectionSubcommand,
  cancelPasswordProtectionSubcommand,
  protectionEnableSubcommand,
} from './command';
import { validateJsonOutput } from '../../util/output-format';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { warnDeprecatedSubcommand } from '../../util/warn-deprecated-subcommand';
import output from '../../output-manager';
import getProjectByCwdOrLink from '../../util/projects/get-project-by-cwd-or-link';
import {
  getRenamedOption,
  reportRenamedOptionError,
  withWarnings,
} from '../../util/renamed-option';
import { resolveAddonProject } from '../../util/projects/addon-target';
import {
  projectNextStep,
  resolveProjectScope,
} from '../../util/projects/project-scope-args';
import {
  addonFailureResult,
  ProjectAddonTelemetryClient,
} from '../../util/telemetry/commands/project/addon';
import chalk from 'chalk';
import type { JSONObject, Project } from '@vercel-internals/types';

const PROTECTION_ACTIONS = ['enable', 'disable'] as const;
type ProtectionAction = (typeof PROTECTION_ACTIONS)[number];
const DEFAULT_SKEW_PROTECTION_MAX_AGE = 2592000;
const ENABLED_DEPLOYMENT_TYPE = 'prod_deployment_urls_and_all_previews';
const MAX_PROTECTION_PASSWORD_LENGTH = 72;
const BUY_PASSWORD_PROTECTION_COMMAND = 'project buy password-protection';
const CANCEL_PASSWORD_PROTECTION_COMMAND = 'project cancel password-protection';
const DEPRECATED_DISABLE_PASSWORD_COMMAND =
  'project protection disable --password';
const DEPRECATED_ENABLE_PASSWORD_COMMAND =
  'project protection enable --password';

// `--deployment-type` values, mapped to the API's `deploymentType` field on
// `ssoProtection` and `passwordProtection`.
const DEPLOYMENT_TYPES = {
  standard: 'all_except_custom_domains',
  all: 'all',
  preview: 'preview',
  'legacy-standard': ENABLED_DEPLOYMENT_TYPE,
} as const;
type DeploymentTypeName = keyof typeof DEPLOYMENT_TYPES;
const DEPLOYMENT_TYPE_NAMES = Object.keys(
  DEPLOYMENT_TYPES
) as DeploymentTypeName[];

const DEPLOYMENT_TYPE_LABELS: Record<DeploymentTypeName, string> = {
  standard: 'Standard Protection',
  all: 'All Deployments',
  preview: 'Pre-Production Deployments (legacy)',
  'legacy-standard': 'Standard Protection (legacy)',
};

function parseDeploymentType(value: string): string | undefined {
  const trimmed = value.trim();
  if ((DEPLOYMENT_TYPE_NAMES as string[]).includes(trimmed)) {
    return DEPLOYMENT_TYPES[trimmed as DeploymentTypeName];
  }
  // Also accept the raw API values (e.g. `all_except_custom_domains`).
  if ((Object.values(DEPLOYMENT_TYPES) as string[]).includes(trimmed)) {
    return trimmed;
  }
  return undefined;
}

/** The `--deployment-type` name for an API `deploymentType`, or the raw value if unknown. */
function deploymentTypeName(apiValue: string): string {
  const match = DEPLOYMENT_TYPE_NAMES.find(
    name => DEPLOYMENT_TYPES[name] === apiValue
  );
  return match ?? apiValue;
}

function deploymentTypeLabel(apiValue: string): string {
  const name = deploymentTypeName(apiValue);
  return name in DEPLOYMENT_TYPE_LABELS
    ? DEPLOYMENT_TYPE_LABELS[name as DeploymentTypeName]
    : apiValue;
}

function getDeploymentType(setting: unknown): string | null {
  if (setting && typeof setting === 'object' && 'deploymentType' in setting) {
    const value = (setting as { deploymentType?: unknown }).deploymentType;
    return typeof value === 'string' ? value : null;
  }
  return null;
}

function validateProtectionPassword(
  value: string
): { ok: true; password: string } | { ok: false; message: string } {
  const password = value.trim();
  if (password === '') {
    return {
      ok: false,
      message:
        'Invalid --protection-password: expected a non-empty password string.',
    };
  }
  if (password.length > MAX_PROTECTION_PASSWORD_LENGTH) {
    return {
      ok: false,
      message: `Invalid --protection-password: password must be at most ${MAX_PROTECTION_PASSWORD_LENGTH} characters.`,
    };
  }
  return { ok: true, password };
}

function parseSkewMaxAgeSeconds(
  value: string
): { ok: true; seconds: number } | { ok: false; message: string } {
  const trimmed = value.trim();
  if (trimmed === '' || !/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      message:
        'Invalid --skew-max-age: expected a positive integer (seconds), e.g. 604800.',
    };
  }
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n <= 0) {
    return {
      ok: false,
      message:
        'Invalid --skew-max-age: value must be a positive integer within safe range.',
    };
  }
  return { ok: true, seconds: n };
}

const PROTECTION_KEYS = [
  'passwordProtection',
  'ssoProtection',
  // Vercel Passport can block a project's URLs while `ssoProtection` is null.
  'passport',
  'skewProtectionMaxAge',
  'customerSupportCodeVisibility',
  'gitForkProtection',
] as const;

/**
 * The bypass secrets without the secrets themselves. `protectionBypass` is
 * keyed by the secret value, so `status` never prints it; only each entry's
 * non-secret metadata is.
 */
function summarizeProtectionBypass(
  value: unknown
): Array<Record<string, unknown>> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  return Object.values(value as Record<string, unknown>).map(entry => {
    const { scope, createdAt, createdBy, integrationId, configurationId } =
      (entry ?? {}) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries({
        scope,
        createdAt,
        createdBy,
        integrationId,
        configurationId,
      }).filter(([, v]) => v !== undefined)
    );
  });
}

function isProtectionAction(v: string | undefined): v is ProtectionAction {
  return !!v && (PROTECTION_ACTIONS as readonly string[]).includes(v);
}

const WINDOWS_PLACEHOLDER = '<VALUE>';

/**
 * One argument of a suggested command, quoted for the user's shell. A
 * placeholder stays bare. On Windows, a value that can't be quoted safely
 * for cmd and PowerShell is printed as `<VALUE>`; argv keeps it.
 */
function suggestionArg(arg: string): string {
  if (/^<[A-Z_]+>$/.test(arg)) return arg;
  if (process.platform !== 'win32') return quoteShellArg(arg);
  return quoteWindowsArg(arg) ?? WINDOWS_PLACEHOLDER;
}

/**
 * A suggested `vercel <args>` with the run's global options (`--scope`,
 * `--cwd`, …), as the `next` entry and the line a person copies.
 */
function suggestion(client: Client, args: string[], when: string) {
  const argv = [
    packageName,
    ...args,
    ...getGlobalFlagsFromArgs(client.argv.slice(2)),
  ];
  const command = argv.map(suggestionArg).join(' ');
  const fillIn = [
    ...new Set(
      command
        .split(' ')
        .filter(arg => /^<[A-Z_]+>$/.test(arg) && arg !== '<PROJECT>')
    ),
  ];
  return {
    command,
    argv,
    when: fillIn.length ? `${when}, and fill in ${fillIn.join(' and ')}` : when,
  };
}

/**
 * `enable` or `disable` in a run that can't ask, with no project named and
 * no link. Nothing has been linked or changed. Returns exit code 2.
 */
function reportNotLinked(
  client: Client,
  action: ProtectionAction,
  options: string[]
): number {
  const message = `Can't ${action} protection without a project in non-interactive mode. This directory isn't linked.`;
  const named = suggestion(
    client,
    ['project', 'protection', action, '<PROJECT>', ...options],
    'Replace <PROJECT> with the project name or ID'
  );
  const link = suggestion(
    client,
    ['link'],
    'Link this directory to a project first'
  );
  outputActionRequired(
    client,
    {
      status: AGENT_STATUS.ACTION_REQUIRED,
      reason: AGENT_REASON.NOT_LINKED,
      message,
      next: [named, link],
    },
    2
  );
  output.fatal(message);
  output.print(
    `\n  Name the project:\n    ${named.command}\n  Or link this directory to a project:\n    ${link.command}\n`
  );
  return 2;
}

export default async function protection(
  client: Client,
  argv: string[]
): Promise<number> {
  let parsedArgs;
  // `enable` and `disable` take the same options, which include the bare
  // command's own.
  const flagsSpecification = getFlagsSpecification(
    protectionEnableSubcommand.options
  );
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    outputAgentError(
      client,
      {
        status: 'error',
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: error instanceof Error ? error.message : String(error),
      },
      2
    );
    printError(error);
    return 2;
  }

  const actionArg = parsedArgs.args[0];
  const action = isProtectionAction(actionArg) ? actionArg : undefined;
  const statusMode = actionArg === 'status';

  if (statusMode && parsedArgs.args.length > 2) {
    const msg =
      'Invalid arguments. Usage: `vercel project protection status [name]`';
    outputAgentError(
      client,
      {
        status: 'error',
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: msg,
        next: [
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              'project protection status'
            ),
            when: 'Show deployment protection for the linked project',
          },
        ],
      },
      2
    );
    output.error(msg);
    return 2;
  }

  if (!action && !statusMode && parsedArgs.args.length > 1) {
    outputAgentError(
      client,
      {
        status: 'error',
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: 'Invalid arguments. Usage: `vercel project protection [name]`',
        next: [
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              'project protection'
            ),
            when: 'Show deployment protection for the linked project',
          },
        ],
      },
      2
    );
    output.error(
      'Invalid arguments. Usage: `vercel project protection [name]`'
    );
    return 2;
  }
  if (action && parsedArgs.args.length > 2) {
    outputAgentError(
      client,
      {
        status: 'error',
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: `Invalid arguments. Usage: \`vercel project protection ${action} [name]\``,
        next: [
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              `project protection ${action}`
            ),
            when: 'Retry with at most one project name',
          },
        ],
      },
      2
    );
    output.error(
      `Invalid arguments. Usage: \`vercel project protection ${action} [name]\``
    );
    return 2;
  }

  const formatResult = validateJsonOutput(parsedArgs.flags);
  if (!formatResult.valid) {
    outputAgentError(
      client,
      {
        status: 'error',
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: formatResult.error,
      },
      2
    );
    output.error(formatResult.error);
    return 2;
  }

  const preferJson = formatResult.jsonOutput || Boolean(client.nonInteractive);

  const skewMaxAgeFlag = parsedArgs.flags['--skew-max-age'] as
    | string
    | undefined;

  if (action === 'disable' && skewMaxAgeFlag !== undefined) {
    const msg =
      '`--skew-max-age` can only be used with `project protection enable`.';
    outputAgentError(
      client,
      {
        status: 'error',
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: msg,
        hint: 'Use `project protection disable ... --skew` to turn skew protection off.',
      },
      2
    );
    output.error(msg);
    return 2;
  }

  let enableSkewMaxAgeSeconds: number | undefined;
  if (action === 'enable' && skewMaxAgeFlag !== undefined) {
    const parsed = parseSkewMaxAgeSeconds(skewMaxAgeFlag);
    if (!parsed.ok) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          message: parsed.message,
          hint: 'Pass a positive integer number of seconds (e.g. 604800 for 7 days).',
          next: [
            {
              command: buildCommandWithGlobalFlags(
                client.argv,
                'project protection enable --skew --skew-max-age 604800'
              ),
              when: 'Example with a valid max age in seconds',
            },
          ],
        },
        2
      );
      output.error(parsed.message);
      return 2;
    }
    enableSkewMaxAgeSeconds = parsed.seconds;
  }

  const ssoOption = getRenamedOption<boolean>(
    parsedArgs.flags,
    '--vercel-authentication',
    '--sso',
    { json: preferJson }
  );
  if ('error' in ssoOption) {
    return reportRenamedOptionError(client, ssoOption.error, {
      json: preferJson,
    });
  }
  const deprecationWarnings = [ssoOption.warning];
  const ssoSelected = Boolean(ssoOption.value);
  const passwordSelected = Boolean(parsedArgs.flags['--password']);

  const deploymentTypeFlag = parsedArgs.flags['--deployment-type'] as
    | string
    | undefined;
  let requestedDeploymentType: string | undefined;
  if (deploymentTypeFlag !== undefined) {
    if (action !== 'enable' || (!ssoSelected && !passwordSelected)) {
      const msg =
        '`--deployment-type` can only be used with `project protection enable` and `--vercel-authentication` or `--password`.';
      outputAgentError(
        client,
        {
          status: 'error',
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          message: msg,
          next: [
            {
              command: buildCommandWithGlobalFlags(
                client.argv,
                'project protection enable --vercel-authentication --deployment-type preview'
              ),
              when: 'Example: protect Preview deployments with Vercel Authentication',
            },
          ],
        },
        2
      );
      output.error(msg);
      return 2;
    }
    requestedDeploymentType = parseDeploymentType(deploymentTypeFlag);
    if (!requestedDeploymentType) {
      const msg = `Invalid --deployment-type. Expected one of: ${DEPLOYMENT_TYPE_NAMES.join(', ')}.`;
      outputAgentError(
        client,
        {
          status: 'error',
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          message: msg,
          hint: 'standard is Standard Protection, all is All Deployments, preview is the legacy Pre-Production Deployments, and legacy-standard is the legacy Standard Protection (the default).',
          next: [
            {
              command: buildCommandWithGlobalFlags(
                client.argv,
                `project protection enable${ssoSelected ? ' --vercel-authentication' : ''}${passwordSelected ? ' --password' : ''} --deployment-type standard`
              ),
              when: 'Example with a valid deployment type',
            },
          ],
        },
        2
      );
      output.error(msg);
      return 2;
    }
  }
  const protectionPasswordFlag = parsedArgs.flags['--protection-password'] as
    | string
    | undefined;
  const customerSupportCodeVisibilitySelected = Boolean(
    parsedArgs.flags['--customer-support-code-visibility']
  );
  const skewSelected = Boolean(parsedArgs.flags['--skew']);
  const bypassSelected = Boolean(parsedArgs.flags['--protection-bypass']);
  const protectionBypassSecret = parsedArgs.flags[
    '--protection-bypass-secret'
  ] as string | undefined;
  const gitForkProtectionSelected = Boolean(
    parsedArgs.flags['--git-fork-protection']
  );

  if (protectionPasswordFlag !== undefined && !passwordSelected) {
    const msg =
      '`--protection-password` requires `--password`. Usage: `vercel project protection enable [name] --password --protection-password <password>`';
    outputAgentError(
      client,
      {
        status: 'error',
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: msg,
        hint: 'Pass --password together with --protection-password when enabling Password Protection.',
        next: [
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              'project protection enable --password --protection-password <password>'
            ),
            when: 'Replace <password> with the deployment protection password',
          },
        ],
      },
      2
    );
    output.error(msg);
    return 2;
  }

  if (action === 'disable' && protectionPasswordFlag !== undefined) {
    const msg =
      '`--protection-password` can only be used with `project protection enable`.';
    outputAgentError(
      client,
      {
        status: 'error',
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: msg,
        hint: 'Use `project protection disable ... --password` to turn Password Protection off.',
      },
      2
    );
    output.error(msg);
    return 2;
  }

  let protectionPassword: string | undefined;
  if (action === 'enable' && protectionPasswordFlag !== undefined) {
    const parsed = validateProtectionPassword(protectionPasswordFlag);
    if (!parsed.ok) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          message: parsed.message,
          hint: `Pass a password string up to ${MAX_PROTECTION_PASSWORD_LENGTH} characters.`,
          next: [
            {
              command: buildCommandWithGlobalFlags(
                client.argv,
                'project protection enable --password --protection-password <password>'
              ),
              when: 'Replace <password> with a valid deployment protection password',
            },
          ],
        },
        2
      );
      output.error(parsed.message);
      return 2;
    }
    protectionPassword = parsed.password;
  }

  if (
    action &&
    !ssoSelected &&
    !passwordSelected &&
    !customerSupportCodeVisibilitySelected &&
    !skewSelected &&
    !bypassSelected &&
    !gitForkProtectionSelected
  ) {
    // Password Protection is bought with `project buy password-protection`
    // and canceled with `project cancel password-protection`, so `--password`
    // is not offered here.
    const settings = [
      '--vercel-authentication',
      '--customer-support-code-visibility',
      '--skew',
      '--protection-bypass',
      '--git-fork-protection',
    ];
    const settingsList = `${settings.slice(0, -1).join(', ')}, or ${settings[settings.length - 1]}`;
    const msg = `No protection selected. Pass ${settingsList}. Usage: \`vercel project protection ${action} [name] ${settings.join('|')}\``;
    outputAgentError(
      client,
      {
        status: 'error',
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        message: msg,
        hint: `Use \`project protection ${action}\` with a protection option (e.g. ${settingsList}).`,
        next: [
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              `project protection ${action} --vercel-authentication`
            ),
            when: 'Example: same action with Vercel Authentication selected',
          },
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              `project protection ${action} --customer-support-code-visibility`
            ),
            when: 'Example: same action with customer support code visibility selected',
          },
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              `project protection ${action} --skew`
            ),
            when: 'Example: same action with skew protection selected',
          },
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              `project protection ${action} --protection-bypass`
            ),
            when: 'Example: same action with automation protection bypass',
          },
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              `project protection ${action} --git-fork-protection`
            ),
            when: 'Example: same action with Git fork protection selected',
          },
        ],
      },
      2
    );
    output.error(msg);
    return 2;
  }

  // `enable` and `disable` change the project. A run that can't ask never
  // links the directory to a project that only shares its name: the project
  // comes from the arguments, the link, or VERCEL_PROJECT_ID.
  const changeFromLinkOnly = Boolean(action) && !canPrompt(client);
  let project: Project;
  try {
    project = await getProjectByCwdOrLink({
      client,
      commandName: 'project protection',
      projectNameOrId:
        action || statusMode ? parsedArgs.args[1] : parsedArgs.args[0],
      forReadOnlyCommand: !action || changeFromLinkOnly,
      ...(changeFromLinkOnly && { nonInteractive: true }),
    });
  } catch (err: unknown) {
    if (action && err instanceof LinkRequiredError) {
      return reportNotLinked(client, action, [
        ...(ssoSelected ? ['--vercel-authentication'] : []),
        ...(passwordSelected ? ['--password'] : []),
        ...(protectionPassword !== undefined
          ? ['--protection-password', '<PASSWORD>']
          : []),
        ...(requestedDeploymentType
          ? ['--deployment-type', deploymentTypeName(requestedDeploymentType)]
          : []),
        ...(customerSupportCodeVisibilitySelected
          ? ['--customer-support-code-visibility']
          : []),
        ...(skewSelected ? ['--skew'] : []),
        ...(enableSkewMaxAgeSeconds !== undefined
          ? ['--skew-max-age', String(enableSkewMaxAgeSeconds)]
          : []),
        ...(bypassSelected ? ['--protection-bypass'] : []),
        ...(protectionBypassSecret !== undefined
          ? ['--protection-bypass-secret', '<SECRET>']
          : []),
        ...(gitForkProtectionSelected ? ['--git-fork-protection'] : []),
        ...(formatResult.jsonOutput ? ['--json'] : []),
      ]);
    }
    exitWithNonInteractiveError(client, err, 1, {
      variant: 'protection',
    });
    printError(err);
    return 1;
  }

  const existingProtection = project as Project & {
    ssoProtection?: { deploymentType?: string } | null;
    passwordProtection?: { deploymentType?: string } | null;
  };
  // `--password` buys or cancels Password Protection, so those runs record a
  // result. The password itself is never recorded.
  const addonTelemetry =
    passwordSelected && action
      ? new ProjectAddonTelemetryClient({
          opts: { store: client.telemetryEventStore },
        })
      : undefined;
  addonTelemetry?.trackCliArgumentProject(parsedArgs.args[1]);
  if (action) {
    addonTelemetry?.trackCliArgumentAction(action);
  }
  // Keep the coverage the project already has unless `--deployment-type` asks
  // for another; the CLI must never reduce it implicitly.
  const ssoEnabledDeploymentType =
    requestedDeploymentType ??
    existingProtection.ssoProtection?.deploymentType ??
    ENABLED_DEPLOYMENT_TYPE;
  const passwordEnabledDeploymentType =
    requestedDeploymentType ??
    existingProtection.passwordProtection?.deploymentType ??
    ENABLED_DEPLOYMENT_TYPE;
  // Deprecated: Password Protection is bought with
  // `project buy password-protection` and canceled with
  // `project cancel password-protection`.
  if (passwordSelected && action === 'enable') {
    warnDeprecatedSubcommand(
      client,
      DEPRECATED_ENABLE_PASSWORD_COMMAND,
      BUY_PASSWORD_PROTECTION_COMMAND
    );
  } else if (passwordSelected && action === 'disable') {
    warnDeprecatedSubcommand(
      client,
      DEPRECATED_DISABLE_PASSWORD_COMMAND,
      CANCEL_PASSWORD_PROTECTION_COMMAND
    );
  }
  // Turning it on for a project that doesn't have it is a purchase, so the
  // old option buys nothing in any mode and names the buy command. Nothing
  // else the run asked for is applied either. A project that already has it
  // can still change its password here.
  if (
    action === 'enable' &&
    passwordSelected &&
    !existingProtection.passwordProtection
  ) {
    const globalFlags = getGlobalFlagsFromArgs(client.argv.slice(2)).filter(
      flag => !flag.startsWith('--non-interactive')
    );
    const hasTeamOption = globalFlags.some(flag =>
      /^(--scope|--team|-S|-T)(=|$)/.test(flag)
    );
    const scope = hasTeamOption
      ? undefined
      : await resolveProjectScope(client, project);
    const buyCommand = getCommandNamePlain(
      `${BUY_PASSWORD_PROTECTION_COMMAND} ${project.name}${
        protectionPassword ? ' --protection-password <password>' : ''
      }${scope ? ` --scope ${scope}` : ''}${
        globalFlags.length ? ` ${globalFlags.join(' ')}` : ''
      }`
    );
    const message = `\`vercel ${DEPRECATED_ENABLE_PASSWORD_COMMAND}\` no longer buys Password Protection. Nothing was changed. Run \`${buyCommand}\`.`;
    addonTelemetry?.trackAddonResult('deprecated', project);
    const payload: AgentErrorPayload = {
      status: AGENT_STATUS.ERROR,
      reason: AGENT_REASON.DEPRECATED,
      message,
      next: [
        {
          command: buyCommand,
          when: protectionPassword
            ? 'Buy Password Protection for this project; replace <password> with the protection password'
            : 'Buy Password Protection for this project',
        },
      ],
    };
    if (preferJson) {
      client.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      output.error(message);
    }
    return 1;
  }

  if (action) {
    const skewProtectionMaxAge =
      action === 'enable'
        ? (enableSkewMaxAgeSeconds ?? DEFAULT_SKEW_PROTECTION_MAX_AGE)
        : 0;

    if (bypassSelected) {
      if (action === 'disable' && !protectionBypassSecret) {
        const secretMsg =
          'Disabling protection bypass requires --protection-bypass-secret <secret>.';
        outputAgentError(
          client,
          {
            status: 'error',
            reason: AGENT_REASON.MISSING_ARGUMENTS,
            message: secretMsg,
            hint: 'Pass the existing automation bypass secret to revoke it.',
            next: [
              {
                command: buildCommandWithGlobalFlags(
                  client.argv,
                  'project protection disable --protection-bypass --protection-bypass-secret <secret>'
                ),
                when: 'Replace <secret> with the bypass secret to revoke',
              },
            ],
          },
          2
        );
        output.error(secretMsg);
        return 2;
      }
      try {
        const bypassBody =
          action === 'enable'
            ? {
                generate: protectionBypassSecret
                  ? { secret: protectionBypassSecret }
                  : {},
              }
            : {
                revoke: {
                  secret: protectionBypassSecret,
                  regenerate: false,
                },
              };
        await client.fetch(
          `/v1/projects/${encodeURIComponent(project.id)}/protection-bypass`,
          {
            method: 'PATCH',
            body: bypassBody,
          }
        );
      } catch (err: unknown) {
        exitWithNonInteractiveError(client, err, 1, { variant: 'protection' });
        printError(err);
        return 1;
      }
    }

    const previousSsoDeploymentType = getDeploymentType(
      existingProtection.ssoProtection
    );
    const previousPasswordDeploymentType = getDeploymentType(
      existingProtection.passwordProtection
    );

    const patchBody: JSONObject = {};
    if (ssoSelected) {
      patchBody.ssoProtection =
        action === 'enable'
          ? { deploymentType: ssoEnabledDeploymentType }
          : null;
    }
    if (passwordSelected) {
      patchBody.passwordProtection =
        action === 'enable'
          ? {
              deploymentType: passwordEnabledDeploymentType,
              ...(protectionPassword ? { password: protectionPassword } : {}),
            }
          : null;
    }
    if (customerSupportCodeVisibilitySelected) {
      patchBody.customerSupportCodeVisibility = action === 'enable';
    }
    if (skewSelected) {
      patchBody.skewProtectionMaxAge = skewProtectionMaxAge;
    }
    if (gitForkProtectionSelected) {
      patchBody.gitForkProtection = action === 'enable';
    }

    if (Object.keys(patchBody).length > 0) {
      try {
        await client.fetch(`/v9/projects/${encodeURIComponent(project.id)}`, {
          method: 'PATCH',
          body: patchBody,
        });
      } catch (err: unknown) {
        addonTelemetry?.trackAddonResult(addonFailureResult(err), project);
        exitWithNonInteractiveError(client, err, 1, { variant: 'protection' });
        printError(err);
        return 1;
      }
    }

    // Enabling here only reaches a project that already has it (it changes
    // the password); disabling cancels it.
    addonTelemetry?.trackAddonResult(
      action === 'enable'
        ? 'already_active'
        : existingProtection.passwordProtection
          ? 'canceled'
          : 'not_active',
      project
    );

    // Without `--deployment-type`, `enable` keeps any existing coverage. When
    // `--deployment-type` replaces it, report what changed so nobody misses a
    // narrowing or widening.
    const ssoChangedFrom =
      action === 'enable' &&
      ssoSelected &&
      previousSsoDeploymentType &&
      previousSsoDeploymentType !== ssoEnabledDeploymentType
        ? previousSsoDeploymentType
        : undefined;
    const passwordChangedFrom =
      action === 'enable' &&
      passwordSelected &&
      previousPasswordDeploymentType &&
      previousPasswordDeploymentType !== passwordEnabledDeploymentType
        ? previousPasswordDeploymentType
        : undefined;

    if (preferJson) {
      client.stdout.write(
        `${JSON.stringify(
          withWarnings(
            {
              action,
              projectId: project.id,
              projectName: project.name,
              ssoProtection: ssoSelected ? action === 'enable' : undefined,
              ...(action === 'enable' && ssoSelected
                ? {
                    ssoDeploymentType: deploymentTypeName(
                      ssoEnabledDeploymentType
                    ),
                    ...(ssoChangedFrom
                      ? {
                          previousSsoDeploymentType:
                            deploymentTypeName(ssoChangedFrom),
                        }
                      : {}),
                  }
                : {}),
              passwordProtection: passwordSelected
                ? action === 'enable'
                : undefined,
              ...(action === 'enable' && passwordSelected
                ? {
                    passwordDeploymentType: deploymentTypeName(
                      passwordEnabledDeploymentType
                    ),
                    ...(passwordChangedFrom
                      ? {
                          previousPasswordDeploymentType:
                            deploymentTypeName(passwordChangedFrom),
                        }
                      : {}),
                  }
                : {}),
              customerSupportCodeVisibility:
                customerSupportCodeVisibilitySelected
                  ? action === 'enable'
                  : undefined,
              skewProtection: skewSelected ? action === 'enable' : undefined,
              ...(skewSelected
                ? action === 'enable'
                  ? { skewProtectionMaxAge }
                  : { skewProtectionMaxAge: 0 }
                : {}),
              protectionBypass: bypassSelected
                ? action === 'enable'
                : undefined,
              gitForkProtection: gitForkProtectionSelected
                ? action === 'enable'
                : undefined,
            },
            deprecationWarnings
          ),
          null,
          2
        )}\n`
      );
      return 0;
    }

    for (const [label, from, to] of [
      ['Vercel Authentication', ssoChangedFrom, ssoEnabledDeploymentType],
      [
        'Password Protection',
        passwordChangedFrom,
        passwordEnabledDeploymentType,
      ],
    ] as const) {
      if (!from) continue;
      output.warning(
        `${label} changed from ${deploymentTypeLabel(from)} to ${deploymentTypeLabel(to)}. To restore it, rerun with \`--deployment-type ${deploymentTypeName(from)}\`.`
      );
    }

    const coverageTypes = [
      ...new Set([
        ...(ssoSelected ? [ssoEnabledDeploymentType] : []),
        ...(passwordSelected ? [passwordEnabledDeploymentType] : []),
      ]),
    ];
    const coverage =
      action === 'enable' && coverageTypes.length > 0
        ? ` (${coverageTypes.map(deploymentTypeLabel).join(', ')})`
        : '';
    output.log(
      `${chalk.bold('Deployment protection')} ${action === 'enable' ? 'enabled' : 'disabled'} for ${chalk.cyan(project.name)}${coverage}`
    );
    if (action === 'disable' && passwordSelected) {
      output.log(
        `Password Protection is stopped for ${project.name}. Its deployments no longer ask for a password.`
      );
      output.log(
        'Any charge for Password Protection on this project ends with the current billing period.'
      );
      const scope = await resolveProjectScope(client, project);
      output.log(
        `To buy it again, run ${getCommandName(
          `${BUY_PASSWORD_PROTECTION_COMMAND} ${project.name}${
            scope ? ` --scope ${scope}` : ''
          }`
        )}.`
      );
    }
    return 0;
  }

  const raw = project as Project & Record<string, unknown>;
  const slice: Record<string, unknown> = {};
  for (const key of PROTECTION_KEYS) {
    if (key in raw) {
      slice[key] = raw[key];
    }
  }

  const ssoDeploymentType = getDeploymentType(raw.ssoProtection);
  const passwordDeploymentType = getDeploymentType(raw.passwordProtection);
  // Never print bypass secrets: `protectionBypass` is keyed by the secret
  // value. `status` shows each entry's non-secret metadata; bare
  // `project protection [name]` reports only whether any exist.
  let protectionBypassSecrets: Array<Record<string, unknown>> | undefined;
  if (statusMode) {
    protectionBypassSecrets = summarizeProtectionBypass(raw.protectionBypass);
  } else if ('protectionBypass' in raw) {
    const bypass = raw.protectionBypass;
    const count =
      bypass && typeof bypass === 'object' ? Object.keys(bypass).length : 0;
    slice.protectionBypass = { enabled: count > 0, count };
  }

  if (preferJson) {
    client.stdout.write(
      `${JSON.stringify(
        withWarnings(
          {
            projectId: project.id,
            name: project.name,
            ...slice,
            ...(protectionBypassSecrets ? { protectionBypassSecrets } : {}),
            deploymentTypes: {
              ssoProtection: ssoDeploymentType
                ? deploymentTypeName(ssoDeploymentType)
                : 'off',
              passwordProtection: passwordDeploymentType
                ? deploymentTypeName(passwordDeploymentType)
                : 'off',
            },
          },
          deprecationWarnings
        ),
        null,
        2
      )}\n`
    );
    return 0;
  }

  output.log(
    `${chalk.bold('Protection settings')} for ${chalk.cyan(project.name)} (${project.id})`
  );
  const describe = (deploymentType: string | null) =>
    deploymentType
      ? `${deploymentTypeLabel(deploymentType)} (--deployment-type ${deploymentTypeName(deploymentType)})`
      : 'Off';
  output.log(
    `${chalk.cyan('Vercel Authentication:')} ${describe(ssoDeploymentType)}`
  );
  output.log(
    `${chalk.cyan('Password Protection:')} ${describe(passwordDeploymentType)}`
  );
  const rest = Object.entries(slice).filter(
    ([k]) => k !== 'ssoProtection' && k !== 'passwordProtection'
  );
  for (const [k, v] of rest) {
    output.log(`${chalk.cyan(`${k}:`)} ${JSON.stringify(v)}`);
  }
  if (protectionBypassSecrets) {
    const scopes = [
      ...new Set(protectionBypassSecrets.map(s => String(s.scope))),
    ];
    const count = protectionBypassSecrets.length;
    output.log(
      `${chalk.cyan('Protection bypass:')} ${
        count === 0
          ? 'None'
          : `${count} ${count === 1 ? 'secret' : 'secrets'} (${scopes.join(', ')})`
      }`
    );
  }
  return 0;
}

/**
 * `vercel project buy password-protection <name>`. Buying runs in every mode
 * with no confirmation: the command says it is a purchase and names its
 * project.
 */
export async function buyPasswordProtection(
  client: Client,
  argv: string[]
): Promise<number> {
  // Read before `--json` turns prompts off.
  const noTerminal = !canPrompt(client);
  if (argv.includes('--json')) {
    return runWithJsonOutput(client, () => buy(client, argv, true, noTerminal));
  }
  return buy(client, argv, false, noTerminal);
}

/**
 * `vercel project cancel password-protection <name>`. Canceling runs in every
 * mode with no confirmation, so stopping is as easy as buying.
 */
export async function cancelPasswordProtection(
  client: Client,
  argv: string[]
): Promise<number> {
  // Read before `--json` turns prompts off.
  const noTerminal = !canPrompt(client);
  if (argv.includes('--json')) {
    return runWithJsonOutput(client, () =>
      cancel(client, argv, true, noTerminal)
    );
  }
  return cancel(client, argv, false, noTerminal);
}

function failAddonUsage(client: Client, message: string): number {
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
  output.error(message);
  return 2;
}

type PasswordProtectedProject = Project & {
  passwordProtection?: { deploymentType?: string } | null;
};

async function buy(
  client: Client,
  argv: string[],
  json: boolean,
  noTerminal: boolean
): Promise<number> {
  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    buyPasswordProtectionSubcommand.options
  );
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          message: error instanceof Error ? error.message : String(error),
        },
        2
      );
    }
    printError(error);
    return 2;
  }

  if (parsedArgs.args.length > 1) {
    return failAddonUsage(
      client,
      `Invalid number of arguments. Usage: \`vercel ${BUY_PASSWORD_PROTECTION_COMMAND} <name>\``
    );
  }

  let password: string | undefined;
  const passwordFlag = parsedArgs.flags['--protection-password'];
  if (passwordFlag !== undefined) {
    const parsed = validateProtectionPassword(passwordFlag);
    if (!parsed.ok) {
      return failAddonUsage(client, parsed.message);
    }
    password = parsed.password;
  }

  const project = await resolveAddonProject(client, {
    command: BUY_PASSWORD_PROTECTION_COMMAND,
    projectNameOrId: parsedArgs.args[0],
    noTerminal,
    variant: 'protection',
  });
  if (typeof project === 'number') {
    return project;
  }
  const telemetry = new ProjectAddonTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentProject(parsedArgs.args[0]);

  // A project that already has it is not charged again. Its password changes
  // when one is passed, and the deployments it covers stay as they are.
  const current = (project as PasswordProtectedProject).passwordProtection;
  const outcome = !current ? 'bought' : password ? 'updated' : 'unchanged';

  if (outcome !== 'unchanged') {
    try {
      await client.fetch(`/v9/projects/${encodeURIComponent(project.id)}`, {
        method: 'PATCH',
        body: {
          passwordProtection: {
            deploymentType: current?.deploymentType ?? ENABLED_DEPLOYMENT_TYPE,
            ...(password ? { password } : {}),
          },
        },
      });
    } catch (err: unknown) {
      telemetry.trackAddonResult(addonFailureResult(err), project);
      exitWithNonInteractiveError(client, err, 1, { variant: 'protection' });
      printError(err);
      return 1;
    }
  }
  telemetry.trackAddonResult(
    outcome === 'bought' ? 'bought' : 'already_active',
    project
  );

  // Pinned to the project's team, so the command cancels this project and not
  // a same-named one in the selected team.
  const scope = await resolveProjectScope(client, project);
  if (json) {
    return writeJsonResult(client, {
      project: { id: project.id, name: project.name },
      addon: 'password-protection',
      outcome,
      next: [
        projectNextStep(
          client,
          scope,
          ['project', 'cancel', 'password-protection', project.name],
          'Cancel Password Protection for this project'
        ),
      ],
    });
  }

  if (outcome === 'bought') {
    printAlignedLabel('Bought', 'Password Protection', { gutter: '✓' });
    printAlignedLabel('Project', project.name);
  } else {
    output.print(
      `  ${chalk.bold(project.name)} already has Password Protection. ${
        outcome === 'updated'
          ? 'Its password was updated, and nothing'
          : 'Nothing'
      } new was bought.\n`
    );
  }
  output.print(
    `\n  To cancel it:\n    ${getCommandNamePlain(
      `${CANCEL_PASSWORD_PROTECTION_COMMAND} ${project.name}${
        scope ? ` --scope ${scope}` : ''
      }`
    )}\n`
  );
  return 0;
}

async function cancel(
  client: Client,
  argv: string[],
  json: boolean,
  noTerminal: boolean
): Promise<number> {
  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    cancelPasswordProtectionSubcommand.options
  );
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          message: error instanceof Error ? error.message : String(error),
        },
        2
      );
    }
    printError(error);
    return 2;
  }

  if (parsedArgs.args.length > 1) {
    return failAddonUsage(
      client,
      `Invalid number of arguments. Usage: \`vercel ${CANCEL_PASSWORD_PROTECTION_COMMAND} <name>\``
    );
  }

  const project = await resolveAddonProject(client, {
    command: CANCEL_PASSWORD_PROTECTION_COMMAND,
    projectNameOrId: parsedArgs.args[0],
    noTerminal,
    variant: 'protection',
  });
  if (typeof project === 'number') {
    return project;
  }
  const telemetry = new ProjectAddonTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentProject(parsedArgs.args[0]);

  const hadIt = Boolean(
    (project as PasswordProtectedProject).passwordProtection
  );
  if (hadIt) {
    try {
      await client.fetch(`/v9/projects/${encodeURIComponent(project.id)}`, {
        method: 'PATCH',
        body: { passwordProtection: null },
      });
    } catch (err: unknown) {
      telemetry.trackAddonResult(addonFailureResult(err), project);
      exitWithNonInteractiveError(client, err, 1, { variant: 'protection' });
      printError(err);
      return 1;
    }
  }
  telemetry.trackAddonResult(hadIt ? 'canceled' : 'not_active', project);

  const scope = await resolveProjectScope(client, project);
  if (json) {
    return writeJsonResult(client, {
      project: { id: project.id, name: project.name },
      addon: 'password-protection',
      outcome: hadIt ? 'canceled' : 'unchanged',
      next: [
        projectNextStep(
          client,
          scope,
          ['project', 'buy', 'password-protection', project.name],
          'Buy Password Protection for this project again'
        ),
      ],
    });
  }

  if (hadIt) {
    printAlignedLabel('Canceled', 'Password Protection', { gutter: '✓' });
    printAlignedLabel('Project', project.name);
    output.print(
      '\n  Its deployments no longer ask for a password. Any charge for Password\n' +
        '  Protection on this project ends with the current billing period.\n'
    );
  } else {
    output.print(
      `  ${chalk.bold(project.name)} doesn't have Password Protection. Nothing was canceled.\n`
    );
  }
  output.print(
    `\n  To buy it again:\n    ${getCommandNamePlain(
      `${BUY_PASSWORD_PROTECTION_COMMAND} ${project.name}${
        scope ? ` --scope ${scope}` : ''
      }`
    )}\n`
  );
  return 0;
}
