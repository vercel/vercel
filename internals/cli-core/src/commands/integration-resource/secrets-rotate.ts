import ms from 'ms';
import output from '../../output-manager';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getScope from '../../util/get-scope';
import { printError } from '../../util/error';
import { isAPIError } from '../../util/errors-ts';
import { requireApproval } from '../../util/approval';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import {
  jsonNextStep,
  runWithJsonOutput,
  writeJsonFailure,
  writeJsonResult,
  writeJsonUsageError,
} from '../../util/json-output';
import { getResources } from '../../util/integration-resource/get-resources';
import { getResource } from '../../util/integration-resource/get-resource';
import { resourceDashboardUrl } from '../../util/integration-resource/format';
import {
  type CredentialType,
  describeCredentialTypes,
  formatCredentialTypesArg,
  isCredentialTypesTransitionPending,
  isSameCredentialTypes,
  parseCredentialTypesOption,
} from '../../util/integration-resource/credential-types';
import type { Resource } from '../../util/integration-resource/types';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { packageName } from '../../util/pkg-name';
import { quoteShellArg } from '../../util/pagination';
import { withWarnings } from '../../util/renamed-option';
import { IntegrationResourceSecretsRotateTelemetryClient } from '../../util/telemetry/commands/integration-resource/secrets-rotate';
import { secretsRotateSubcommand } from './command';

const HOUR_MS = 60 * 60 * 1000;

/**
 * The dashboard's default: old secrets keep working for an hour after the new
 * ones are issued, when the integration allows it.
 */
const DEFAULT_DELAY_HOURS = 1;

interface Failure {
  reason: string;
  /** The headline. Never holds API or partner text. */
  message: string;
  exitCode: number;
  /** The API's own message, shown in an attributed detail row. */
  remoteMessage?: string;
  /** What to do next: a sentence ending in `:` and one command or URL. */
  recovery?: { label: string; value: string; args?: string[] };
  data?: Record<string, unknown>;
  retryable?: boolean;
}

function fail(client: Client, failure: Failure): number {
  if (client.jsonMode) {
    return writeJsonFailure(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: failure.reason,
        message: failure.message,
        ...(failure.recovery?.args && {
          next: [
            jsonNextStep(
              client,
              failure.recovery.args,
              failure.recovery.label.replace(/:$/, '')
            ),
          ],
        }),
        ...(failure.retryable !== undefined && {
          retryable: failure.retryable,
        }),
        data: {
          ...failure.data,
          ...(failure.remoteMessage && {
            remoteMessage: remoteText(failure.remoteMessage),
          }),
        },
      },
      failure.exitCode
    );
  }
  output.fatal(failure.message);
  if (failure.remoteMessage) {
    output.print(`  Vercel API: ${remoteText(failure.remoteMessage)}\n`);
  }
  if (failure.recovery) {
    output.print(
      `\n  ${failure.recovery.label}\n    ${failure.recovery.value}\n`
    );
  }
  return failure.exitCode;
}

function commandFor(args: string[]): string {
  return [packageName, ...args.map(quoteShellArg)].join(' ');
}

function inspectArgs(resource: Resource): string[] {
  return ['integration', 'resource', 'inspect', resource.name];
}

/** A set of credential types as it reads in a sentence. */
function inProse(credentialTypes: readonly CredentialType[]): string {
  const described = describeCredentialTypes(credentialTypes);
  // "OIDC" stays capitalized; "Long-lived" doesn't mid-sentence.
  return described.startsWith('Long-lived')
    ? `l${described.slice(1)}`
    : described;
}

function formatHours(hours: number): string {
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

/**
 * Reads `--delay-old-secrets-expiration` as whole hours, the unit the API
 * takes.
 */
function parseDelay(
  value: string | undefined
): { hours?: number } | { error: string } {
  if (value === undefined) {
    return {};
  }
  const trimmed = value.trim();
  const duration = trimmed === '0' ? 0 : ms(trimmed);
  if (
    typeof duration !== 'number' ||
    !Number.isFinite(duration) ||
    duration < 0 ||
    duration % HOUR_MS !== 0
  ) {
    return {
      error: `--delay-old-secrets-expiration must be a whole number of hours, like 0, 1h, or 24h.`,
    };
  }
  return { hours: duration / HOUR_MS };
}

function findResource(
  resources: Resource[],
  nameOrId: string
): Resource | undefined {
  return (
    resources.find(
      resource => resource.type === 'integration' && resource.id === nameOrId
    ) ??
    resources.find(
      resource => resource.type === 'integration' && resource.name === nameOrId
    )
  );
}

export async function secretsRotate(
  client: Client,
  argv: string[]
): Promise<number> {
  let parsedArguments;
  try {
    parsedArguments = parseArguments(
      argv,
      getFlagsSpecification(secretsRotateSubcommand.options)
    );
  } catch (error) {
    if (argv.includes('--json')) {
      return writeJsonUsageError(client, error);
    }
    printError(error);
    return 2;
  }
  if (parsedArguments.flags['--json']) {
    return runWithJsonOutput(client, () => run(client, parsedArguments));
  }
  return run(client, parsedArguments);
}

async function run(
  client: Client,
  {
    args,
    flags,
  }: {
    args: string[];
    flags: ReturnType<
      typeof parseArguments<
        ReturnType<
          typeof getFlagsSpecification<typeof secretsRotateSubcommand.options>
        >
      >
    >['flags'];
  }
): Promise<number> {
  const telemetry = new IntegrationResourceSecretsRotateTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });
  const resourceNameOrId: string | undefined = args[0];
  telemetry.trackCliArgumentResource(resourceNameOrId);
  telemetry.trackCliOptionCredentialTypes(flags['--credential-types']);
  telemetry.trackCliOptionDelayOldSecretsExpiration(
    flags['--delay-old-secrets-expiration']
  );
  telemetry.trackCliOptionMessage(flags['--message']);
  telemetry.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetry.trackCliFlagYes(flags['--yes']);
  telemetry.trackCliFlagJson(flags['--json']);

  const usage = 'integration resource secrets rotate <resource>';
  if (!resourceNameOrId) {
    return fail(client, {
      reason: AGENT_REASON.MISSING_ARGUMENTS,
      message: "Can't rotate secrets without a resource.",
      exitCode: 2,
      recovery: {
        label: 'Name the resource by its name or ID:',
        value: `${packageName} ${usage}`,
      },
    });
  }
  if (args.length > 1) {
    return fail(client, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message: `Can't rotate secrets for ${args.length} resources at once. Name one resource.`,
      exitCode: 2,
      recovery: {
        label: 'Rotate one resource at a time:',
        value: `${packageName} ${usage}`,
      },
    });
  }

  const credentialTypesResult = parseCredentialTypesOption(
    flags['--credential-types']
  );
  if ('error' in credentialTypesResult) {
    return fail(client, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message: credentialTypesResult.error,
      exitCode: 2,
    });
  }
  const requested = credentialTypesResult.credentialTypes;

  const delayResult = parseDelay(flags['--delay-old-secrets-expiration']);
  if ('error' in delayResult) {
    return fail(client, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message: delayResult.error,
      exitCode: 2,
    });
  }

  const reason = flags['--message']?.trim() || undefined;

  const { contextName, team } = await getScope(client);
  if (!team) {
    return fail(client, {
      reason: AGENT_REASON.MISSING_SCOPE,
      message: "Can't rotate secrets without a team.",
      exitCode: 2,
      recovery: {
        label: 'Choose the team that owns the resource:',
        value: `${packageName} ${usage} --scope <TEAM>`,
      },
    });
  }
  client.config.currentTeam = team.id;

  output.spinner('Retrieving resource…', 500);
  let resource: Resource;
  try {
    const listed = findResource(await getResources(client), resourceNameOrId);
    if (!listed) {
      output.stopSpinner();
      return fail(client, {
        reason: AGENT_REASON.NOT_FOUND,
        message: `Couldn't find resource ${resourceNameOrId} in ${contextName}.`,
        exitCode: 1,
        recovery: {
          label: "See the team's resources:",
          value: `${packageName} integration list`,
          args: ['integration', 'list'],
        },
      });
    }
    resource = { ...listed, ...(await getResource(client, listed.id)) };
  } catch (error) {
    output.stopSpinner();
    throw error;
  }
  output.stopSpinner();

  const installationId = resource.product?.integrationConfigurationId;
  if (!installationId) {
    return fail(client, {
      reason: AGENT_REASON.CONFLICT,
      message: `Can't rotate secrets for ${resource.name}. It isn't a Marketplace resource.`,
      exitCode: 1,
    });
  }

  const current = resource.credentialTypes ?? ['static', 'oidc'];
  const transitions = resource.capabilities?.credentialTypesTransitions ?? [];
  const pending = isCredentialTypesTransitionPending(
    resource.credentialTypesTransition
  )
    ? resource.credentialTypesTransition
    : undefined;
  const data = {
    resource: { id: resource.id, name: resource.name },
    credentialTypes: current,
    credentialTypesTransitions: transitions,
    ...(pending && { credentialTypesTransition: pending }),
  };

  // A pending change is resent with every rotation, as the dashboard does,
  // until the provider confirms it.
  if (pending && requested && !isSameCredentialTypes(requested, pending.to)) {
    const args = [
      'integration',
      'resource',
      'secrets',
      'rotate',
      resource.name,
    ];
    return fail(client, {
      reason: AGENT_REASON.CONFLICT,
      message: `Can't change ${resource.name} to ${inProse(requested)}. A change to ${inProse(pending.to)} is pending, and only that change can be requested again.`,
      exitCode: 1,
      recovery: {
        label: 'Rotate its secrets and resend the pending change:',
        value: commandFor(args),
        args,
      },
      data,
    });
  }

  const hasSecrets = current.includes('static');
  const secretRotation = resource.capabilities?.secretRotation;
  if (!secretRotation) {
    return fail(client, {
      reason: AGENT_REASON.CONFLICT,
      message: hasSecrets
        ? `Can't rotate secrets for ${resource.name}. Its integration doesn't support secrets rotation for it.`
        : `Can't rotate secrets for ${resource.name}. It has no long-lived secrets: it accepts ${inProse(current)}.`,
      exitCode: 1,
      data,
    });
  }

  if (requested && !pending) {
    if (isSameCredentialTypes(requested, current)) {
      const args = [
        'integration',
        'resource',
        'secrets',
        'rotate',
        resource.name,
      ];
      return fail(client, {
        reason: AGENT_REASON.CONFLICT,
        message: `Can't change ${resource.name} to ${inProse(requested)}. It already accepts them.`,
        exitCode: 1,
        recovery: {
          label: 'Rotate its secrets without changing its credential types:',
          value: commandFor(args),
          args,
        },
        data,
      });
    }
    if (!transitions.some(end => isSameCredentialTypes(end, requested))) {
      const first = transitions[0];
      const args = first && [
        'integration',
        'resource',
        'secrets',
        'rotate',
        resource.name,
        '--credential-types',
        formatCredentialTypesArg(first),
      ];
      return fail(client, {
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message:
          transitions.length === 0
            ? `Can't change ${resource.name} to ${inProse(requested)}. Its integration doesn't offer a change of credential types to it.`
            : `Can't change ${resource.name} to ${inProse(requested)}. It can change to ${transitions.map(inProse).join(' or ')}.`,
        exitCode: 2,
        ...(args && {
          recovery: {
            label: 'Change it to what its integration offers:',
            value: commandFor(args),
            args,
          },
        }),
        data,
      });
    }
  }

  const { maxDelayHours } = secretRotation;
  const delayHours =
    delayResult.hours ?? Math.min(DEFAULT_DELAY_HOURS, maxDelayHours);
  if (delayHours > maxDelayHours) {
    return fail(client, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message:
        maxDelayHours === 0
          ? `Can't delay when ${resource.name}'s old secrets expire. Its integration expires them when it issues new ones.`
          : `Can't delay when ${resource.name}'s old secrets expire by ${formatHours(delayHours)}. Its integration allows at most ${formatHours(maxDelayHours)}.`,
      exitCode: 2,
      data: { ...data, maxDelayHours },
    });
  }

  const changesTo = pending?.to ?? requested;
  const effects = [
    `Issues new secrets for ${resource.name} and updates them in the projects it's connected to.`,
    delayHours === 0
      ? 'Its current secrets stop working right away.'
      : `Its current secrets stop working ${formatHours(delayHours)} after the new ones are issued.`,
    'Projects may fail to connect until they are redeployed with the new secrets, and other apps that use the current secrets stop connecting.',
    ...(secretRotation.customRotationWarning
      ? [
          `The provider says: ${remoteText(secretRotation.customRotationWarning)}`,
        ]
      : []),
    ...(changesTo
      ? [
          pending
            ? `Resends the pending change to ${inProse(changesTo)}.`
            : `Changes it to accept ${inProse(changesTo)}.`,
          ...(changesTo.includes('static')
            ? []
            : [
                `This is the final rotation for ${resource.name}. Once the old secrets expire, no long-lived secrets remain and connections must use OIDC tokens.`,
              ]),
        ]
      : []),
    'This cannot be undone.',
  ];

  const approval = await requireApproval(
    client,
    secretsRotateSubcommand.consequence,
    {
      kind: 'change',
      action: 'rotate secrets',
      noun: 'resource',
      target: resource.name,
      team: contextName,
      effects,
    },
    flags
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  output.spinner('Rotating secrets…');
  let sync: boolean;
  try {
    const response = await client.fetch<{ sync?: boolean }>(
      `/v1/integrations/installations/${encodeURIComponent(installationId)}/resources/${encodeURIComponent(resource.id)}/secrets/rotate`,
      {
        method: 'POST',
        body: {
          delayOldSecretsExpirationHours: delayHours,
          source: 'cli',
          ...(reason && { reason }),
          ...(changesTo && { credentialTypes: changesTo }),
        },
        // Rotating twice would invalidate the secrets the first rotation
        // issued, so a failed request is never sent again.
        retry: { retries: 0 },
      }
    );
    sync = response?.sync === true;
  } catch (error) {
    output.stopSpinner();
    return reportRotateError(client, error, resource, contextName, data);
  }
  output.stopSpinner();

  const outcome = sync ? 'rotated' : 'accepted';
  telemetry.trackOutcome(outcome);
  const next = [
    jsonNextStep(
      client,
      inspectArgs(resource),
      changesTo
        ? 'See whether the change of credential types completed'
        : 'Show the resource'
    ),
  ];

  if (client.jsonMode) {
    return writeJsonResult(
      client,
      withWarnings(
        {
          resource: {
            id: resource.id,
            name: resource.name,
            credentialTypes: current,
          },
          credentialTypesTransition: changesTo ? { to: changesTo } : null,
          delayOldSecretsExpirationHours: delayHours,
          outcome,
          next,
        },
        approval.warnings
      )
    );
  }

  // `Credential Types` is as long as the shared label column, so the receipt
  // widens it to keep two spaces before every value.
  const labelWidth = 'Credential Types'.length + 2;
  if (sync) {
    printAlignedLabel('Rotated', resource.name, { gutter: '✓', labelWidth });
  } else {
    printAlignedLabel('Requested', `Secrets rotation for ${resource.name}`, {
      labelWidth,
    });
  }
  printAlignedLabel(
    'Old Secrets',
    delayHours === 0
      ? 'Stop working now'
      : `Stop working ${formatHours(delayHours)} after the new ones are issued`,
    { labelWidth }
  );
  if (changesTo) {
    printAlignedLabel(
      'Credential Types',
      `${describeCredentialTypes(current)} → ${describeCredentialTypes(changesTo)} (pending)`,
      { labelWidth }
    );
  }
  output.print('\n');
  if (!sync) {
    output.log(
      "The provider issues the new secrets later. The projects it's connected to get them then."
    );
  }
  if (changesTo) {
    output.log(
      `The change to ${inProse(changesTo)} completes when the provider confirms it.`
    );
  }
  output.print(
    `  ${changesTo ? 'Check it' : 'See the resource'}:\n    ${commandFor(inspectArgs(resource))}\n`
  );

  if (!client.stdout.isTTY || client.nonInteractive) {
    client.stdout.write(`${resource.id}\n`);
  }
  return 0;
}

function reportRotateError(
  client: Client,
  error: unknown,
  resource: Resource,
  contextName: string,
  data: Record<string, unknown>
): number {
  const inspect = inspectArgs(resource);
  if (!isAPIError(error)) {
    return fail(client, {
      reason: AGENT_REASON.UNKNOWN_OUTCOME,
      message: `Can't confirm whether secrets rotation for ${resource.name} started. The request didn't finish.`,
      exitCode: 1,
      retryable: false,
      recovery: {
        label: 'Check the resource before you rotate again:',
        value: commandFor(inspect),
        args: inspect,
      },
      data: { ...data, remote: 'unknown' },
    });
  }

  const remoteMessage = error.serverMessage || undefined;
  if (error.code === 'secrets_env_var_conflicts') {
    const dashboardUrl = resourceDashboardUrl(contextName, resource.id);
    return fail(client, {
      reason: AGENT_REASON.CONFLICT,
      message: `Rotated secrets for ${resource.name}, but some connected projects still have the old ones. Environment variables with the same names block the new secrets there.`,
      exitCode: 1,
      remoteMessage,
      recovery: {
        label: 'Resolve the conflicts in the dashboard:',
        value: dashboardUrl,
      },
      data: { ...data, remote: 'finished', dashboardUrl },
    });
  }
  if (error.status === 403) {
    return fail(client, {
      reason: AGENT_REASON.PERMISSION_DENIED,
      message: `You can't rotate secrets for ${resource.name}. Team members who can update its integration's resources can.`,
      exitCode: 1,
      remoteMessage,
      data,
    });
  }
  if (error.status === 404) {
    return fail(client, {
      reason: AGENT_REASON.NOT_FOUND,
      message: `Couldn't find resource ${resource.name} in ${contextName}.`,
      exitCode: 1,
      data,
    });
  }
  if (error.status >= 400 && error.status < 500) {
    return fail(client, {
      reason: AGENT_REASON.CONFLICT,
      message: `Couldn't rotate secrets for ${resource.name}.`,
      exitCode: 1,
      remoteMessage,
      recovery: {
        label: 'Check the resource:',
        value: commandFor(inspect),
        args: inspect,
      },
      data,
    });
  }
  return fail(client, {
    reason: AGENT_REASON.UNKNOWN_OUTCOME,
    message: `Can't confirm whether secrets rotation for ${resource.name} started. The Vercel API returned ${error.status}.`,
    exitCode: 1,
    remoteMessage,
    retryable: false,
    recovery: {
      label: 'Check the resource before you rotate again:',
      value: commandFor(inspect),
      args: inspect,
    },
    data: { ...data, remote: 'unknown' },
  });
}
