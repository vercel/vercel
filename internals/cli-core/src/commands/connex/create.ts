import {
  beginManagedConnector,
  createConnector,
} from '../../util/connex/create-connector';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import open from 'open';
import output from '../../output-manager';
import type Client from '../../util/client';
import { isJSONObject } from '../../util/client';
import type { JSONObject } from '@vercel-internals/types';
import { getPlatformEnv } from '@vercel/build-utils';
import { validateJsonOutput } from '../../util/output-format';
import { applyDeprecatedGitBranchFlag } from '../../util/git-branch-option';
import { reportRenamedOptionError } from '../../util/renamed-option';
import { printError } from '../../util/error';
import { getLinkedProject } from '../../util/projects/link';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import { ProjectNotFound } from '../../util/errors-ts';
import { authorizeTriggerRegistration } from '../../util/connex/trigger-authorization';
import { selectConnexTeam } from '../../util/connex/select-team';
import { detectExplicitScope } from '../../util/get-scope';
import { awaitConnexResult } from '../../util/connex/request-code';
import { validateHexColor } from '../../util/connex/validate-hex';
import {
  prepareConnexIcon,
  uploadConnexIcon,
  type PreparedIcon,
} from '../../util/connex/upload-icon';
import {
  buildMethodGuidance,
  collectMethodCredentials,
  collectTemplateParams,
  ConnexMethodError,
  fetchConnexServiceInfo,
  parseConnexParams,
  resolveConnexConnectionMethod,
  type ConnexConnectionMethod,
  type ConnexMethodSelection,
  type ConnexServiceInfo,
} from '../../util/connex/connection-methods';
import type { ConnexClient, ConnexClientIdentity } from './types';
import {
  buildTriggerDestination,
  findMatchingDestination,
  patchTriggerDestinations,
} from '../../util/connex/trigger-destinations';
import {
  readTriggerInputOptions,
  triggerInputHelpCommand,
} from '../../util/connex/trigger-input';
import {
  prepareTriggerSetup,
  completeTriggerSetup,
  printTriggerSetupError,
} from '../../util/connex/trigger-setup';
import {
  getCustomEnvironments,
  pickCustomEnvironment,
} from '../../util/target/get-custom-environments';
import { trackCreatedId } from '../../util/telemetry/created-id';

export async function create(
  client: Client,
  args: string[],
  flags: {
    '--name'?: string;
    '--format'?: string;
    '--json'?: boolean;
    '--triggers'?: boolean;
    '--trigger-input'?: string;
    '--trigger-event'?: string[];
    '--trigger-path'?: string;
    '--trigger-project'?: string;
    '--git-branch'?: string;
    '--trigger-branch'?: string;
    '--trigger-environment'?: string;
    '--icon'?: string;
    '--background-color'?: string;
    '--accent-color'?: string;
    '--data'?: string;
    '--connector-type'?: string;
    '--connection-method'?: string;
    '--target'?: string;
    '--param'?: string[];
    '--yes'?: boolean;
  }
): Promise<number> {
  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  const service = args[0];
  if (!service) {
    output.error('Missing service. Usage: vercel connect create <service>');
    return 2;
  }

  const triggerInput = await readTriggerInputOptions(client, flags, {
    json: asJson,
    helpCommand: triggerInputHelpCommand(service),
  });
  if (triggerInput.exitCode !== undefined) return triggerInput.exitCode;
  const suppliedTriggerInput = triggerInput.input;

  const branchError = applyDeprecatedGitBranchFlag(
    client,
    flags,
    '--trigger-branch'
  );
  if (branchError) {
    return reportRenamedOptionError(client, branchError, { json: asJson });
  }

  if (flags['--trigger-event'] && !flags['--triggers']) {
    output.error('The --trigger-event option requires --triggers.');
    return 2;
  }

  const triggerPath = flags['--trigger-path'];
  const triggerProject = flags['--trigger-project'];
  const triggerBranch = flags['--git-branch'];
  const triggerEnvironment = flags['--trigger-environment'];
  if (
    !flags['--triggers'] &&
    (triggerPath !== undefined ||
      triggerProject !== undefined ||
      triggerBranch !== undefined ||
      triggerEnvironment !== undefined)
  ) {
    output.error(
      'The --trigger-project, --trigger-path, --git-branch, and --trigger-environment options require --triggers.'
    );
    return 1;
  }
  if (triggerBranch !== undefined && triggerEnvironment !== undefined) {
    output.error(
      'The --git-branch and --trigger-environment options are mutually exclusive.'
    );
    return 2;
  }
  if (triggerProject !== undefined && triggerProject.trim() === '') {
    output.error('The --trigger-project value must not be empty.');
    return 1;
  }
  if (
    triggerPath !== undefined &&
    (triggerPath.length === 0 || triggerPath.length > 2048)
  ) {
    output.error(
      'The --trigger-path value must be between 1 and 2048 characters.'
    );
    return 2;
  }
  if (triggerBranch !== undefined && triggerBranch.trim() === '') {
    output.error('The --git-branch value must not be empty.');
    return 1;
  }
  if (triggerEnvironment !== undefined && triggerEnvironment.trim() === '') {
    output.error('The --trigger-environment value must not be empty.');
    return 1;
  }

  const dataFlag = flags['--data'];
  const connectorType = flags['--connector-type'];
  const connectionMethodFlag = flags['--connection-method'];
  const targetFlag = flags['--target'];

  if (connectorType && dataFlag === undefined) {
    output.error('The --connector-type option requires --data.');
    return 2;
  }
  if (connectorType && connectionMethodFlag) {
    output.error(
      'The --connector-type and --connection-method options cannot be combined. The connection method decides the connector type.'
    );
    return 1;
  }

  const hasDataFlag = dataFlag !== undefined;
  const isDataOnlyCreate = hasDataFlag && !connectionMethodFlag;

  let suppliedParams: Record<string, string> = {};
  try {
    const parsed = parseConnexParams(flags['--param']);
    suppliedParams = parsed.params;
    for (const warning of parsed.warnings) {
      output.warn(warning);
    }
  } catch (err) {
    output.error((err as Error).message);
    return 1;
  }

  if (isDataOnlyCreate && Object.keys(suppliedParams).length > 0) {
    output.error('The --param option requires --connection-method.');
    return 2;
  }
  if (isDataOnlyCreate && targetFlag) {
    output.error('The --target option requires --connection-method.');
    return 2;
  }

  // Resolve the --data source up front (inline JSON, `@<path>` to read a
  // file, or `@-` to read stdin) so credentials can be supplied without
  // leaking into shell history / process listings, and so we fail fast on a
  // bad source before team selection or any network call.
  let suppliedData: JSONObject | undefined;
  let isDataFlagEmpty = false;
  if (dataFlag !== undefined) {
    try {
      const rawData = await resolveDataFlag(dataFlag, client);
      if (rawData.trim().length === 0) {
        isDataFlagEmpty = true;
      } else {
        suppliedData = parseDataFlag(rawData);
        // Inline JSON (anything not read from a file or stdin) is exposed in
        // shell history and `ps`; nudge toward `@<path>`/`@-` when it looks
        // like it carries a secret.
        if (!dataFlag.startsWith('@')) {
          warnInlineSecret(suppliedData);
        }
      }
    } catch (err) {
      output.error((err as Error).message);
      return 1;
    }
  }

  // Preflight branding validation BEFORE team selection / network / upload.
  // This includes hex format, icon path readability, AND magic-byte check —
  // we don't want to mutate team config or prompt the user just to fail on
  // an unreadable or non-image icon afterwards.
  const iconFlag = flags['--icon'];
  const backgroundColor = flags['--background-color'];
  const accentColor = flags['--accent-color'];

  if (iconFlag !== undefined && iconFlag.length === 0) {
    output.error('Icon path cannot be empty.');
    return 1;
  }
  try {
    validateHexColor(backgroundColor, 'background color');
    validateHexColor(accentColor, 'accent color');
  } catch (err) {
    output.error((err as Error).message);
    return 1;
  }
  let preparedIcon: PreparedIcon | undefined;
  if (iconFlag) {
    try {
      preparedIcon = await prepareConnexIcon(iconFlag, client.cwd);
    } catch (err) {
      output.error((err as Error).message);
      return 1;
    }
  }

  const hasExplicitScope = detectExplicitScope(client);
  const explicitTeamId = hasExplicitScope
    ? client.config.currentTeam
    : undefined;
  if (hasExplicitScope && !explicitTeamId) {
    output.error(
      'Connect requires a team scope. Pass a team to --scope instead of a personal account.'
    );
    return 1;
  }

  const usingEnvLink = Boolean(
    getPlatformEnv('ORG_ID') && getPlatformEnv('PROJECT_ID')
  );
  const linked = await getLinkedProject(client, {
    skipProjectRootResolution: true,
    allowOwnerLookupFallback: true,
    allowProjectLookupFallback: true,
  });
  if (linked.status === 'error') {
    return linked.exitCode;
  }
  if (
    linked.status === 'linked' &&
    explicitTeamId &&
    linked.org.id !== explicitTeamId
  ) {
    output.error(
      usingEnvLink
        ? 'VERCEL_ORG_ID belongs to a different team than the selected scope. Match the scope to VERCEL_ORG_ID, or remove --scope.'
        : 'The linked project belongs to a different team than the selected scope. Run this command from a directory linked to a project in that team, or remove --scope.'
    );
    return 1;
  }

  let projectId: string | undefined;
  if (linked.status === 'linked') {
    if (linked.org.type === 'team') {
      client.config.currentTeam = linked.org.id;
      projectId = linked.project.id;
    } else if (usingEnvLink) {
      output.error(
        'Connect requires a team. Set VERCEL_ORG_ID to a team ID instead of a personal account.'
      );
      return 1;
    } else {
      await selectConnexTeam(
        client,
        'Select the team where you want to create this connector'
      );
    }
  } else {
    await selectConnexTeam(
      client,
      'Select the team where you want to create this connector'
    );
  }
  let triggerProjectId: string | undefined;
  if (triggerProject !== undefined) {
    output.spinner('Looking up trigger destination project…');
    try {
      const resolvedProject = await getProjectByNameOrId(
        client,
        triggerProject,
        client.config.currentTeam
      );
      output.stopSpinner();
      if (resolvedProject instanceof ProjectNotFound) {
        output.error(
          `Trigger destination project ${triggerProject} was not found. Check the name/ID and try again.`
        );
        return 1;
      }
      triggerProjectId = resolvedProject.id;
    } catch (err: unknown) {
      output.stopSpinner();
      printError(err, client);
      return 1;
    }
  }
  const destinationProjectId = triggerProjectId ?? projectId;
  if (
    (triggerPath !== undefined ||
      triggerProject !== undefined ||
      triggerBranch !== undefined ||
      triggerEnvironment !== undefined) &&
    !destinationProjectId
  ) {
    output.error(
      'Trigger destination options require a linked project. Run `vercel link` first.'
    );
    return 1;
  }

  let customEnvironmentId: string | undefined;
  if (triggerEnvironment !== undefined && destinationProjectId) {
    try {
      const customEnvironments = await getCustomEnvironments(
        client,
        destinationProjectId
      );
      const customEnvironment = pickCustomEnvironment(
        customEnvironments,
        triggerEnvironment
      );
      if (!customEnvironment) {
        output.error(
          `Unknown trigger environment ${triggerEnvironment} for project ${destinationProjectId}. Use a custom environment slug or stable ID from that project.`
        );
        return 1;
      }
      customEnvironmentId = customEnvironment.id;
    } catch (err: unknown) {
      printError(err, client);
      return 1;
    }
  }

  if (isDataFlagEmpty && isDataOnlyCreate) {
    return await outputMissingDataError(client, service, connectorType);
  }

  const interactive = Boolean(client.stdin.isTTY) && !client.nonInteractive;

  // Get app name from flag or interactive prompt
  let name = flags['--name'];
  if (!name) {
    if (!interactive) {
      output.error(
        'Missing required option --name. In non-interactive mode, provide --name for the connector.'
      );
      return 2;
    }
    name = await client.input.text({
      message: `What would you like to name your ${service} app?`,
      validate: (val: string) =>
        val.trim().length > 0 || 'Name cannot be empty',
    });
  }

  // Resolve the connection method before any spinner, so the choosers own the
  // terminal. Skipped when the caller supplied the config themselves.
  let selection: ConnexMethodSelection | undefined;
  let serviceName = service;
  if (!isDataOnlyCreate) {
    let serviceInfo: ConnexServiceInfo | undefined;
    try {
      if (!asJson) output.spinner('Loading connection methods…');
      serviceInfo = await fetchConnexServiceInfo(client, service);
    } catch (err) {
      if (connectionMethodFlag) {
        output.stopSpinner();
        printError(err, client);
        return 1;
      }
      // Discovery is additive here: a service the registry doesn't describe
      // still creates through the managed POST-first flow it always used.
      output.debug(
        `Failed to load connection methods: ${(err as Error).message}`
      );
    } finally {
      output.stopSpinner();
    }

    serviceName = serviceInfo?.name ?? service;
    const methods = serviceInfo?.connectionMethods ?? [];

    if (methods.length === 0) {
      // Nothing to resolve against, so every method-path flag is inert here.
      // Reject all of them: a silently dropped value looks like it took.
      const unusable = connectionMethodFlag
        ? '--connection-method'
        : targetFlag
          ? '--target'
          : Object.keys(suppliedParams).length > 0
            ? '--param'
            : undefined;
      if (unusable) {
        output.error(
          `"${service}" doesn't publish connection methods, so ${unusable} can't be used.`
        );
        return 1;
      }
    } else {
      try {
        selection = await resolveConnexConnectionMethod(client, {
          service: service,
          serviceName,
          methods,
          targets: serviceInfo?.targets,
          connectionMethodFlag,
          targetFlag,
          resolvedConnectionMethod: serviceInfo?.resolvedConnectionMethod,
          interactive,
          skipConfirm: flags['--yes'] === true,
        });
      } catch (err) {
        if (err instanceof ConnexMethodError) {
          output.error(err.message);
          return 1;
        }
        throw err;
      }
    }
  }

  // Managed wins when a method offers both paths; `--data` alongside
  // `--connection-method` is the explicit opt-out into BYO credentials.
  const useManagedMethodCreate =
    selection !== undefined &&
    selection.method.create.managed === true &&
    !hasDataFlag;
  const useManualMethodCreate =
    selection !== undefined && !useManagedMethodCreate;

  let methodParams: Record<string, string> = {};
  let methodData: Record<string, unknown> = {};
  if (useManualMethodCreate && selection) {
    try {
      const { method } = selection;
      methodParams = await collectTemplateParams(
        client,
        method,
        suppliedParams,
        interactive
      );
      methodData = await collectMethodCredentials(
        client,
        method,
        suppliedData,
        interactive,
        // Where to get credentials is only worth saying when we are about to
        // ask for them; `--data` can supply every one of them.
        () => printMethodGuidance(method, serviceName)
      );
    } catch (err) {
      if (err instanceof ConnexMethodError) {
        output.error(err.message);
        return 1;
      }
      throw err;
    }
  } else if (
    useManagedMethodCreate &&
    Object.keys(suppliedParams).length > 0 &&
    selection
  ) {
    output.error(
      `Connection method "${selection.method.connectionMethod}" is registered automatically and takes no --param values.`
    );
    return 1;
  }

  let authorizationScopes: string[] | undefined;
  let triggerVerificationInput: JSONObject | undefined;
  let triggerRegistrationInput: JSONObject | undefined;
  let manualSetupInstructions: string | undefined;
  let postCreationSchema: Record<string, unknown> | undefined;
  if (flags['--triggers']) {
    const triggerSetup = await prepareTriggerSetup(client, {
      service,
      serviceName,
      methodType: selection?.method.type,
      connectorType,
      json: asJson,
      stdinPayload: triggerInput.stdinPayload,
      suppliedInput: suppliedTriggerInput,
    });
    if (triggerSetup.exitCode !== undefined) return triggerSetup.exitCode;
    authorizationScopes = triggerSetup.authorizationScopes;
    triggerVerificationInput = triggerSetup.input;
    triggerRegistrationInput = triggerSetup.registrationInput;
    manualSetupInstructions = triggerSetup.manualSetupInstructions;
    postCreationSchema = triggerSetup.postCreationSchema;
    serviceName = triggerSetup.serviceName;
  }

  // Upload the prepared icon (if any) before creating the connector. The
  // file was already validated above; this only does the /v2/files POST.
  let iconSha: string | undefined;
  if (preparedIcon) {
    try {
      output.spinner('Uploading icon…');
      iconSha = await uploadConnexIcon(client, preparedIcon);
    } catch (err) {
      output.stopSpinner();
      output.error((err as Error).message);
      return 1;
    }
    output.stopSpinner();
  }

  const body: JSONObject = {
    service: service,
    name,
  };
  if (projectId) {
    body.projectId = projectId;
  }
  body.triggers = {
    enabled: !authorizationScopes && flags['--triggers'] === true,
  };
  if (!authorizationScopes && triggerVerificationInput !== undefined) {
    body.triggerVerificationInput = triggerVerificationInput;
  }
  if (!authorizationScopes && triggerRegistrationInput !== undefined) {
    body.triggerRegistrationInput = triggerRegistrationInput;
  }
  if (flags['--trigger-event'] !== undefined) {
    body.events = flags['--trigger-event'];
  }
  if (
    !authorizationScopes &&
    (triggerPath !== undefined ||
      triggerProject !== undefined ||
      triggerBranch !== undefined ||
      triggerEnvironment !== undefined)
  ) {
    body.triggerDestination = {
      ...(triggerProjectId !== undefined
        ? { projectId: triggerProjectId }
        : {}),
      ...(triggerPath !== undefined ? { path: triggerPath } : {}),
      ...(triggerBranch !== undefined ? { branch: triggerBranch } : {}),
      ...(customEnvironmentId !== undefined ? { customEnvironmentId } : {}),
    };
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
  if (selection) {
    body.connectionMethod = selection.method.connectionMethod;
    if (selection.target !== undefined) {
      body.target = selection.target;
    }
  }

  if (!asJson) output.spinner('Setting up…');
  let createdClient: ConnexClient | null = null;
  let browserUrl: string | undefined;
  const hasTriggerInput =
    suppliedTriggerInput !== undefined ||
    triggerVerificationInput !== undefined ||
    triggerRegistrationInput !== undefined;
  function reportCreateError(error: unknown) {
    if (hasTriggerInput) {
      printTriggerSetupError(client, error, asJson);
    } else {
      printError(error, client);
    }
  }

  function withTriggerGrant(data: JSONObject | undefined) {
    if (!authorizationScopes) return data;
    const grant =
      data?.userAuthorization ??
      selection?.method.type.createInputDefaults?.userAuthorization;
    if (grant !== undefined && !isJSONObject(grant))
      throw new Error('Invalid user authorization settings.');
    const scopes = grant?.scopes ?? [];
    if (
      !Array.isArray(scopes) ||
      !scopes.every(scope => typeof scope === 'string')
    )
      throw new Error('Invalid user authorization scopes.');
    return {
      ...data,
      userAuthorization: {
        ...grant,
        enabled: true,
        scopes: [...new Set([...scopes, ...authorizationScopes])],
      },
    };
  }

  let verifier: string | undefined;
  if (useManualMethodCreate) {
    // The registry owns endpoints and the connector type: the server derives
    // both from `connectionMethod`
    if (Object.keys(methodParams).length > 0) {
      body.params = methodParams;
    }
    // `data` is required by the create endpoint even when the method needs
    // no credentials of its own.
    try {
      body.data = withTriggerGrant(methodData as JSONObject);
      createdClient = await createConnector(client, body);
    } catch (err: unknown) {
      output.stopSpinner();
      if (!hasTriggerInput && (err as { status?: number }).status === 404) {
        output.error(
          'Connect is not enabled for this team. Contact support to enable it.'
        );
        return 1;
      }
      reportCreateError(err);
      return 1;
    }
  } else if (isDataOnlyCreate) {
    try {
      // Only an OAuth create reads the discovery result.
      const serviceInfo =
        connectorType === undefined || connectorType === 'oauth'
          ? await fetchConnexServiceInfo(client, service)
          : undefined;
      const resolvedConnectorType =
        connectorType ?? defaultConnectorType(serviceInfo) ?? 'oauth';

      body.data = withTriggerGrant(
        withDiscoveredServerUrl(
          suppliedData,
          resolvedConnectorType,
          serviceInfo
        )
      );
      body.type = resolvedConnectorType;

      createdClient = await createConnector(client, body);
    } catch (err: unknown) {
      const apiErr = err as { status?: number };
      if (!hasTriggerInput && apiErr.status === 404) {
        output.stopSpinner();
        output.error(
          'Connect is not enabled for this team. Contact support to enable it.'
        );
        return 1;
      }
      output.stopSpinner();
      reportCreateError(err);
      return 1;
    }
  } else {
    try {
      const started = await beginManagedConnector(client, body);
      createdClient = started.connector ?? null;
      verifier = started.verifier;
      browserUrl = started.browserUrl;
    } catch (err: unknown) {
      const apiErr = err as { status?: number };
      if (!hasTriggerInput && apiErr.status === 404) {
        output.stopSpinner();
        output.error(
          'Connect is not enabled for this team. Contact support to enable it.'
        );
        return 1;
      } else {
        output.stopSpinner();
        reportCreateError(err);
        return 1;
      }
    }
  }
  output.stopSpinner();

  let hasBeenInstalled = false;
  let brandingPatchFailed = false;
  if (browserUrl) {
    // Empty flag input must not block app types whose triggers are configured
    // in the browser. Registration (even {}) requests a server-side action
    // that the browser flow cannot carry over.
    if (
      !authorizationScopes &&
      (Object.keys(triggerVerificationInput ?? {}).length > 0 ||
        triggerRegistrationInput !== undefined)
    ) {
      if (asJson) {
        reportCreateError(
          new Error('Trigger setup requires browser registration')
        );
        return 1;
      }
      output.error(
        'This connection method requires browser setup, which cannot accept trigger setup input. Complete connector setup in the dashboard.'
      );
      return 1;
    }
    // Registration required — open browser and wait for user to complete setup.
    // Append branding (icon SHA + colors) as query params so the dashboard
    // registration form can prefill itself and create the upstream Slack/GitHub
    // app with branding from the start. The follow-up PATCH below stays in
    // place as a safety net for the dashboard rollout window.
    const urlWithBranding = new URL(browserUrl);
    if (iconSha) {
      urlWithBranding.searchParams.set('icon', iconSha);
    }
    if (backgroundColor) {
      urlWithBranding.searchParams.set('backgroundColor', backgroundColor);
    }
    if (accentColor) {
      urlWithBranding.searchParams.set('accentColor', accentColor);
    }
    const finalBrowserUrl = urlWithBranding.toString();

    output.log(`Opening browser for ${service} app setup…`);
    output.log(`If the browser doesn't open, visit:\n${finalBrowserUrl}`);
    open(finalBrowserUrl).catch((err: unknown) =>
      output.debug(`Failed to open browser: ${err}`)
    );

    output.spinner('Waiting for you to complete setup in the browser…');
    if (!verifier) {
      output.stopSpinner();
      output.error('Missing browser setup verifier.');
      return 1;
    }
    const resultFromBrowser = await awaitConnexResult(client, verifier);
    output.stopSpinner();

    if (
      resultFromBrowser &&
      'clientId' in resultFromBrowser &&
      typeof resultFromBrowser.clientId === 'string'
    ) {
      const clientId = resultFromBrowser.clientId;
      createdClient = await client.fetch<ConnexClient>(
        `/v1/connect/connectors/${encodeURIComponent(clientId)}`
      );

      // The dashboard registration form does not consume icon/colors from the
      // URL, so branding never reaches the create call when the browser flow
      // is taken. Apply branding via a follow-up PATCH so `vc connect create
      // <type> --icon ... --background-color ...` works for all flows.
      const hasBranding = !!(iconSha || backgroundColor || accentColor);
      if (hasBranding) {
        const brandingBody: JSONObject = {};
        if (iconSha) {
          brandingBody.icon = iconSha;
        }
        if (backgroundColor) {
          brandingBody.backgroundColor = backgroundColor;
        }
        if (accentColor) {
          brandingBody.accentColor = accentColor;
        }
        try {
          output.spinner('Applying branding…');
          createdClient = await client.fetch<ConnexClient>(
            `/v1/connect/connectors/${encodeURIComponent(clientId)}`,
            { method: 'PATCH', body: brandingBody }
          );
        } catch (err) {
          output.stopSpinner();
          output.warn(
            `Failed to apply branding: ${(err as Error).message}. The connector was created but branding was not applied.`
          );
          brandingPatchFailed = true;
        }
        output.stopSpinner();
      }
    }
    if (
      resultFromBrowser &&
      'installationId' in resultFromBrowser &&
      resultFromBrowser.installationId
    ) {
      hasBeenInstalled = true;
    }
  }

  if (!createdClient) {
    return 1;
  }
  trackCreatedId(client, 'connector', createdClient.id);
  if (authorizationScopes) {
    const id = createdClient.id;
    try {
      await authorizeTriggerRegistration(client, id, authorizationScopes);
      if (destinationProjectId) {
        const destination = buildTriggerDestination({
          projectId: destinationProjectId,
          path: triggerPath,
          branch: triggerBranch,
          customEnvironmentId,
        });
        // The destinations endpoint replaces all routes. Preserve routes added
        // while the user was in the consent flow.
        const current = await client.fetch<ConnexClientIdentity>(
          `/v1/connect/connectors/${encodeURIComponent(id)}`
        );
        const destinations = current.triggerDestinations ?? [];
        if (!findMatchingDestination(destinations, destination)) {
          await patchTriggerDestinations(
            client,
            id,
            [...destinations, destination],
            { retry: { retries: 0 } }
          );
        }
      }
      const result = await client.fetch<
        ConnexClient | { client: ConnexClient }
      >(`/v1/connect/connectors/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        retry: { retries: 0 },
        body: {
          triggers: { enabled: true },
          triggerRegistrationInput,
          triggerVerificationInput,
        },
      });
      const updated = 'client' in result ? result.client : result;
      if (!updated.triggers?.enabled)
        throw new Error('Triggers were not enabled.');
    } catch (error) {
      output.log(
        `Connector ${id} was created. Inspect its triggers before retrying setup with connect update.`
      );
      reportCreateError(error);
      return 1;
    }
  }

  if (manualSetupInstructions !== undefined) {
    const exitCode = await completeTriggerSetup(
      client,
      createdClient.id,
      manualSetupInstructions,
      serviceName,
      postCreationSchema
    );
    if (exitCode !== 0) return exitCode;
  }

  if (asJson) {
    client.stdout.write(
      `${JSON.stringify(
        {
          id: createdClient.id,
          uid: createdClient.uid,
          type: createdClient.type,
          name: createdClient.name,
          supportedSubjectTypes: createdClient.supportedSubjectTypes,
          icon: createdClient.icon ?? null,
          backgroundColor: createdClient.backgroundColor ?? null,
          accentColor: createdClient.accentColor ?? null,
          service: createdClient.service ?? null,
          connectionMethod: createdClient.connectionMethod ?? null,
          target: createdClient.target ?? null,
        },
        null,
        2
      )}\n`
    );
  } else {
    const via = selection ? ` via ${selection.method.label}` : '';
    const created = hasBeenInstalled
      ? `${service} connector created and installed${via}`
      : `${service} connector created${via}`;
    output.success(
      `${created}: ${createdClient.id} (UID ${createdClient.uid})`
    );
  }
  return brandingPatchFailed ? 1 : 0;
}

/**
 * Prints the method's setup guidance as its own phase, so the credential
 * prompts that follow have the register link and redirect URI in view.
 */
function printMethodGuidance(
  method: ConnexConnectionMethod,
  serviceName: string
): void {
  const lines = buildMethodGuidance(method, serviceName);
  if (lines.length === 0) {
    return;
  }
  output.print('\n');
  for (const line of lines) {
    output.print(`  ${line}\n`);
  }
  output.print('\n');
}

/**
 * Reads the entire stdin stream to EOF and returns it as a string. Used for
 * the explicit `--data @-` request, where the full credential payload must be
 * captured. Unlike `readStandardInput`, this has no time cap and accumulates
 * every chunk, so slow producers and multi-chunk payloads are read in full.
 * Returns '' when stdin is a TTY (nothing is piped, so reading would block).
 */
async function readStdinToEnd(stdin: Client['stdin']): Promise<string> {
  if (stdin.isTTY) {
    return '';
  }
  return text(stdin);
}

/**
 * Resolves a `--data` flag value to the raw JSON string. Supports inline
 * JSON, `@<path>` to read a file (relative paths resolved against `cwd`),
 * and `@-` to read from stdin. File/stdin sources keep secrets out of argv,
 * shell history, and process listings.
 */
export async function resolveDataFlag(
  raw: string,
  client: Client
): Promise<string> {
  if (!raw.startsWith('@')) {
    return raw;
  }
  const source = raw.slice(1);
  if (source === '-') {
    return readStdinToEnd(client.stdin);
  }
  if (source.length === 0) {
    throw new Error(
      'Invalid --data value. Use `@<path>` to read from a file or `@-` to read from stdin.'
    );
  }
  try {
    return await readFile(resolve(client.cwd, source), 'utf8');
  } catch (err) {
    throw new Error(
      `Could not read --data file at "${source}": ${(err as Error).message}`
    );
  }
}

export const SECRET_KEY_PATTERN =
  /secret|password|passwd|token|api[-_]?key|private[-_]?key|credential/i;

/**
 * Warns when inline `--data` JSON contains a credential-looking key, since
 * inline flag values leak into shell history and `ps` output.
 */
function warnInlineSecret(data: JSONObject): void {
  const secretKey = Object.keys(data).find(key => SECRET_KEY_PATTERN.test(key));
  if (secretKey) {
    output.warn(
      `--data was passed inline and appears to contain a credential ("${secretKey}"). Inline option values leak into shell history and process listings. Pass \`--data @<path>\` to read from a file or \`--data @-\` to read from stdin instead.`
    );
  }
}

function parseDataFlag(raw: string): JSONObject {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON for --data. Expected a JSON object.');
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('The --data value must be a JSON object.');
  }

  return parsed as JSONObject;
}

/**
 * Sends the discovered server URL with BYO credentials for an unlisted URL,
 * so the API fills in the server config from discovery, as the dashboard's
 * manual form does. A `serverUrl` in `--data` wins.
 */
function withDiscoveredServerUrl(
  data: JSONObject | undefined,
  connectorType: string,
  serviceInfo: ConnexServiceInfo | undefined
): JSONObject | undefined {
  const serverUrl = serviceInfo?.discovery?.serverUrl;
  if (
    !data ||
    connectorType !== 'oauth' ||
    !serverUrl ||
    data.serverUrl !== undefined
  ) {
    return data;
  }
  return { serverUrl, ...data };
}

async function outputMissingDataError(
  client: Client,
  service: string,
  inputConnectorType?: string
): Promise<number> {
  const { connectorType, createInputSchema } =
    await resolveMissingDataSchemaInfo(client, service, inputConnectorType);

  let message = '--data requires a non-empty JSON object.';
  if (createInputSchema) {
    message += `\n\nExpected --data schema for connector type "${connectorType}":\n${JSON.stringify(
      createInputSchema,
      null,
      2
    )}`;
  }

  output.error(message);
  return 1;
}

async function resolveMissingDataSchemaInfo(
  client: Client,
  service: string,
  inputConnectorType?: string
): Promise<{
  connectorType: string;
  createInputSchema?: Record<string, unknown>;
}> {
  let serviceInfo = await fetchConnexServiceInfo(client, service);
  const connectorType =
    inputConnectorType ?? defaultConnectorType(serviceInfo) ?? 'oauth';

  if (!serviceInfo) {
    serviceInfo = await fetchConnexServiceInfo(
      client,
      inputConnectorType || 'oauth'
    );
  }

  return {
    connectorType,
    createInputSchema: createInputSchemaForType(serviceInfo, connectorType),
  };
}

function defaultConnectorType(
  serviceInfo: ConnexServiceInfo | undefined
): string | undefined {
  // `types[]` covers APIs without `discovery` and the `oauth`/`api-key`
  // template reads (CNX-498).
  const discoveredType =
    serviceInfo?.discovery?.type.type ?? serviceInfo?.types?.[0]?.type;
  if (typeof discoveredType === 'string' && discoveredType.length > 0) {
    return discoveredType;
  }
}

function createInputSchemaForType(
  serviceInfo: ConnexServiceInfo | undefined,
  connectorType: string
): Record<string, unknown> | undefined {
  const discoveryType = serviceInfo?.discovery?.type;
  if (discoveryType?.type === connectorType) {
    return discoveryType.createInputSchema;
  }
  return serviceInfo?.types?.find(typeInfo => typeInfo.type === connectorType)
    ?.createInputSchema;
}
