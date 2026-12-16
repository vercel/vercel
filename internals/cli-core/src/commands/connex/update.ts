import chalk from 'chalk';
import output from '../../output-manager';
import type Client from '../../util/client';
import type { JSONObject } from '@vercel-internals/types';
import { validateJsonOutput } from '../../util/output-format';
import { authorizeTriggerRegistration } from '../../util/connex/trigger-authorization';
import { selectConnexTeam } from '../../util/connex/select-team';
import { validateHexColor } from '../../util/connex/validate-hex';
import { remoteText } from '../../util/output/remote-text';
import {
  prepareConnexIcon,
  uploadConnexIcon,
  type PreparedIcon,
} from '../../util/connex/upload-icon';
import type { ConnexClient } from './types';
import { readTriggerInputOptions } from '../../util/connex/trigger-input';
import {
  prepareTriggerSetup,
  completeTriggerSetup,
  printTriggerSetupError,
} from '../../util/connex/trigger-setup';

export async function update(
  client: Client,
  args: string[],
  flags: {
    '--icon'?: string;
    '--background-color'?: string;
    '--accent-color'?: string;
    '--format'?: string;
    '--json'?: boolean;
    '--no-triggers'?: boolean;
    '--triggers'?: boolean;
    '--trigger-input'?: string;
  }
): Promise<number> {
  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;
  const enableTriggers = flags['--triggers'] === true;
  const disableTriggers = flags['--no-triggers'] === true;
  function reportError(message: string, reason = 'update_failed') {
    if (asJson) {
      client.stderr.write(
        `${JSON.stringify({ status: 'error', reason, message })}\n`
      );
    } else {
      output.error(message);
    }
  }

  const clientIdOrUid = args[0];
  if (!clientIdOrUid) {
    reportError(
      'Missing connector ID or UID. Usage: vercel connect update <id>'
    );
    return 2;
  }

  if (enableTriggers && disableTriggers) {
    reportError(
      'The --triggers and --no-triggers options are mutually exclusive.',
      'invalid_arguments'
    );
    return 2;
  }
  const triggerInput = await readTriggerInputOptions(client, flags, {
    json: asJson,
    helpCommand: 'vercel connect update --help',
  });
  if (triggerInput.exitCode !== undefined) return triggerInput.exitCode;

  const iconFlag = flags['--icon'];
  const backgroundColor = flags['--background-color'];
  const accentColor = flags['--accent-color'];

  // Preflight validation BEFORE team selection / network / upload.
  // This includes hex format, at-least-one, icon path readability AND
  // magic-byte check — we don't want to mutate team config just to fail
  // on an unreadable or non-image icon afterwards.
  if (iconFlag !== undefined && iconFlag.length === 0) {
    reportError('Icon path cannot be empty.');
    return 1;
  }
  try {
    validateHexColor(backgroundColor, 'background color');
    validateHexColor(accentColor, 'accent color');
  } catch (err) {
    reportError((err as Error).message);
    return 1;
  }

  if (
    iconFlag === undefined &&
    backgroundColor === undefined &&
    accentColor === undefined &&
    !disableTriggers &&
    !enableTriggers
  ) {
    reportError(
      'Specify at least one of: --icon, --background-color, --accent-color, --triggers, --no-triggers.'
    );
    return 2;
  }
  let preparedIcon: PreparedIcon | undefined;
  if (iconFlag) {
    try {
      preparedIcon = await prepareConnexIcon(iconFlag, client.cwd);
    } catch (err) {
      reportError((err as Error).message);
      return 1;
    }
  }

  await selectConnexTeam(client, 'Select the team for this connector');

  let triggerSetup: Awaited<ReturnType<typeof prepareTriggerSetup>> | undefined;
  let alreadyEnabled: ConnexClient | undefined;
  let mutationId = clientIdOrUid;
  if (enableTriggers) {
    try {
      const existing = await client.fetch<ConnexClient>(
        `/v1/connect/connectors/${encodeURIComponent(clientIdOrUid)}`
      );
      // Keep the selected connector stable if its UID changes during prompts.
      mutationId = existing.id;
      if (existing.triggers?.enabled === true) {
        if (triggerInput.input !== undefined) {
          reportError(
            'Triggers are already enabled. Disable them with `vercel connect update <id> --no-triggers` before providing new verification or registration input.',
            'invalid_arguments'
          );
          return 2;
        }
        alreadyEnabled = existing;
      } else {
        const service = existing.service ?? existing.type;
        triggerSetup = await prepareTriggerSetup(client, {
          service,
          serviceName: service,
          connectorType: existing.type,
          connectionMethod: existing.connectionMethod,
          operation: 'update',
          json: asJson,
          stdinPayload: triggerInput.stdinPayload,
          suppliedInput: triggerInput.input,
        });
        if (triggerSetup.exitCode !== undefined) return triggerSetup.exitCode;
      }
    } catch (error) {
      printTriggerSetupError(client, error, asJson, 'update');
      return 1;
    }
  }

  // Probe the connector before uploading the icon. Without this, a stale
  // ID or missing permission causes the icon upload to succeed and then
  // the PATCH to 404, leaving an orphan blob in /v2/files. The probe is
  // skipped when only colors are being changed.
  if (preparedIcon && !enableTriggers) {
    try {
      if (!asJson) output.spinner('Verifying connector...');
      await client.fetch<ConnexClient>(
        `/v1/connect/connectors/${encodeURIComponent(clientIdOrUid)}`
      );
    } catch (err: unknown) {
      output.stopSpinner();
      const status = (err as { status?: number }).status;
      if (status === 404) {
        reportError(`Connector not found: ${chalk.bold(clientIdOrUid)}`);
      } else {
        reportError(
          `Failed to verify ${chalk.bold(clientIdOrUid)}: ${(err as Error).message}`
        );
      }
      return 1;
    }
    output.stopSpinner();
  }

  // Upload the prepared icon (if any) before sending the PATCH. The file
  // was already validated above; this only does the /v2/files POST.
  let iconSha: string | undefined;
  if (preparedIcon) {
    try {
      if (!asJson) output.spinner('Uploading icon...');
      iconSha = await uploadConnexIcon(client, preparedIcon);
    } catch (err) {
      output.stopSpinner();
      reportError((err as Error).message);
      return 1;
    }
    output.stopSpinner();
  }

  const body: JSONObject = {};
  if (disableTriggers) body.triggers = { enabled: false };
  if (triggerSetup) {
    body.triggers = { enabled: true };
    if (triggerSetup.input !== undefined)
      body.triggerVerificationInput = triggerSetup.input;
    if (triggerSetup.registrationInput !== undefined)
      body.triggerRegistrationInput = triggerSetup.registrationInput;
  }
  if (iconSha) {
    body.icon = iconSha;
  }
  if (backgroundColor) {
    body.backgroundColor = backgroundColor;
  }
  if (accentColor) {
    body.accentColor = accentColor;
  }

  let updated: ConnexClient;
  try {
    if (alreadyEnabled && Object.keys(body).length === 0) {
      updated = alreadyEnabled;
    } else {
      if (triggerSetup?.authorizationScopes) {
        await authorizeTriggerRegistration(
          client,
          mutationId,
          triggerSetup.authorizationScopes
        );
      }
      if (!asJson) output.spinner('Updating connector...');
      const result = await client.fetch<
        ConnexClient | { client: ConnexClient }
      >(`/v1/connect/connectors/${encodeURIComponent(mutationId)}`, {
        method: 'PATCH',
        body,
        // Trigger setup can register or unregister provider webhooks. Do not replay an
        // uncertain mutation after a lost response or provider failure.
        ...(disableTriggers || triggerSetup ? { retry: { retries: 0 } } : {}),
      });
      updated = 'client' in result ? result.client : result;
    }
  } catch (err: unknown) {
    output.stopSpinner();
    if (triggerSetup) {
      printTriggerSetupError(client, err, asJson, 'update');
      return 1;
    }
    const status = (err as { status?: number }).status;
    if (status === 404) {
      reportError(`Connector not found: ${remoteText(clientIdOrUid)}`);
      return 1;
    }
    if (disableTriggers) {
      reportError(
        'Could not disable triggers. Inspect the connector before retrying to check whether triggers are still enabled.'
      );
      return 1;
    }
    reportError(
      `Failed to update ${chalk.bold(clientIdOrUid)}: ${(err as Error).message}`
    );
    return 1;
  }
  output.stopSpinner();

  if (disableTriggers && updated.triggers?.enabled !== false) {
    reportError(
      'The API did not confirm that triggers are disabled. Inspect the connector before retrying.'
    );
    return 1;
  }

  if (triggerSetup && updated.triggers?.enabled !== true) {
    reportError(
      'The API did not confirm that triggers are enabled. Inspect the connector before retrying.'
    );
    return 1;
  }
  if (triggerSetup?.manualSetupInstructions !== undefined) {
    const exitCode = await completeTriggerSetup(
      client,
      updated.id,
      triggerSetup.manualSetupInstructions,
      triggerSetup.serviceName,
      triggerSetup.postCreationSchema,
      'update'
    );
    if (exitCode !== 0) return exitCode;
  }

  if (asJson) {
    client.stdout.write(
      `${JSON.stringify(
        {
          id: updated.id,
          uid: updated.uid,
          type: updated.type,
          name: updated.name,
          icon: updated.icon ?? null,
          backgroundColor: updated.backgroundColor ?? null,
          accentColor: updated.accentColor ?? null,
          ...(disableTriggers || enableTriggers
            ? { triggers: updated.triggers }
            : {}),
          ...(alreadyEnabled && Object.keys(body).length === 0
            ? { outcome: 'unchanged' }
            : {}),
        },
        null,
        2
      )}\n`
    );
  } else {
    const displayName = remoteText(updated.uid || updated.id);
    if (alreadyEnabled && Object.keys(body).length === 0) {
      output.log(
        `Triggers are already enabled for connector ${chalk.bold(displayName)}.`
      );
    } else {
      output.success(`Connector ${chalk.bold(displayName)} updated.`);
    }
    if (disableTriggers) {
      output.log(
        'Triggers are disabled. To run verification and registration again, re-enable triggers with `vercel connect update <id> --triggers`.'
      );
      output.log(
        'Webhooks configured manually may still need to be removed in the service settings.'
      );
    }
  }
  return 0;
}
