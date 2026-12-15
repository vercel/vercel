import chalk from 'chalk';
import execa from 'execa';
import { errorToString } from '@vercel/error-utils';
import type { Project } from '@vercel-internals/types';
import open from 'open';
import output from '../../output-manager';
import type Client from '../../util/client';
import getScope from '../../util/get-scope';
import indent from '../../util/output/indent';
import { autoProvisionResource } from '../../util/integration/auto-provision-resource';
import { resolveAndFetchIntegration } from '../../util/integration/fetch-integration';
import { fetchInstallations } from '../../util/integration/fetch-installations';
import { acceptTermsViaBrowser } from '../../util/integration/accept-terms-via-browser';
import { promptForTermAcceptance } from '../../util/integration/prompt-for-terms';
import { selectProduct } from '../../util/integration/select-product';
import {
  resolveProductSkills,
  type ResolvedSkill,
} from '../../util/integration/skill-suggestion';
import { runClaimForResource } from '../integration-resource/claim';
import { getResources } from '../../util/integration-resource/get-resources';
import { packageName } from '../../util/pkg-name';
import {
  buildCommandWithGlobalFlags,
  outputActionRequired,
  outputAgentError,
} from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import type {
  AcceptedPolicies,
  AutoProvisionedResponse,
  AutoProvisionFallback,
  AutoProvisionResult,
} from '../../util/integration/types';
import { buildSSOLink } from '../../util/integration/build-sso-link';
import { resolveResourceName } from '../../util/integration/generate-resource-name';
import {
  ENV_PULL_FAILED_MESSAGE,
  getLinkedProjectField,
  postProvisionSetup,
  type PostProvisionOptions,
  validateEnvironments,
} from '../../util/integration/post-provision-setup';
import { IntegrationAddTelemetryClient } from '../../util/telemetry/commands/integration/add';
import {
  parseMetadataFlags,
  validateAndPrintRequiredMetadata,
} from '../../util/integration/parse-metadata';
import {
  isServerHandledRegion,
  getVisibleOptions,
  mergeMetadataSchemas,
} from '../../util/integration/format-schema-help';
import type { Metadata } from '../../util/integration/types';
import { getLinkedProject } from '../../util/projects/link';
import { resolveProjectEnvironments } from '../../util/integration/resolve-project-environments';
import type { IntegrationAddFlags } from './command';
import type { DeprecatedOptionWarning } from '../../util/renamed-option';
import { trackCreatedId } from '../../util/telemetry/created-id';
import { canPrompt } from '../../util/can-prompt';
import {
  type CredentialType,
  describeCredentialTypes,
  formatCredentialTypesArg,
  isSameCredentialTypes,
} from '../../util/integration-resource/credential-types';

interface AddAutoProvisionOptions extends PostProvisionOptions {
  metadata?: string[];
  productSlug?: string;
  billingPlanId?: string;
  installationId?: string;
  commandName?: 'integration add' | 'install';
  asJson?: boolean;
  claim?: boolean;
  noClaim?: boolean;
  /** `--credential-types`, already parsed. */
  credentialTypes?: CredentialType[];
  /** The flags as typed, so telemetry keeps a key per renamed option name. */
  flags?: IntegrationAddFlags;
  /** Deprecation warnings for renamed options, for the JSON result. */
  deprecations?: ReadonlyArray<DeprecatedOptionWarning | undefined>;
}

export async function addAutoProvision(
  client: Client,
  integrationSlugOrQuery: string,
  resourceNameArg?: string,
  options: AddAutoProvisionOptions = {}
) {
  const commandName = options.commandName ?? 'integration add';
  const telemetry = new IntegrationAddTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });
  telemetry.trackCliOptionName(resourceNameArg);
  telemetry.trackCliOptionMeta(options.flags?.['--meta']);
  telemetry.trackCliOptionMetadata(options.flags?.['--metadata']);
  telemetry.trackCliFlagNoConnect(options.noConnect);
  telemetry.trackCliFlagNoEnvPull(options.noEnvPull);
  telemetry.trackCliOptionBillingPlan(options.flags?.['--billing-plan']);
  telemetry.trackCliOptionPlan(options.flags?.['--plan']);
  telemetry.trackCliOptionInstallation(options.flags?.['--installation']);
  telemetry.trackCliOptionInstallationId(options.flags?.['--installation-id']);
  telemetry.trackCliOptionEnvironment(options.environments);
  telemetry.trackCliOptionPrefix(options.prefix);
  telemetry.trackCliOptionCredentialTypes(
    options.flags?.['--credential-types']
  );
  telemetry.trackCliOptionFormat(options.asJson ? 'json' : undefined);

  // Get team context
  const { contextName, team } = await getScope(client);
  if (!team) {
    output.error('Team not found');
    return 1;
  }
  client.config.currentTeam = team.id;

  if (options.environments?.length) {
    let project: Pick<Project, 'id' | 'name'> | undefined;
    if (!validateEnvironments(options.environments).valid) {
      const linkedProject = await getLinkedProject(client);
      if (linkedProject.status === 'error') {
        return linkedProject.exitCode;
      }
      project =
        linkedProject.status === 'linked' ? linkedProject.project : undefined;
    }
    const environmentResult = await resolveProjectEnvironments(
      client,
      project,
      options.environments
    );
    if (!environmentResult.valid) {
      output.error(environmentResult.error);
      return 1;
    }
    options.environments = environmentResult.environments;
  }

  // Fetch integration (with discover fallback if slug not found)
  const integration = await resolveAndFetchIntegration(
    client,
    integrationSlugOrQuery,
    telemetry
  );
  if (!integration) {
    return 1;
  }
  if (integration.productSlug && !options.productSlug) {
    options.productSlug = integration.productSlug;
  }

  if (!integration.products?.length) {
    output.error(
      `Integration "${integration.slug}" is not a Marketplace integration`
    );
    return 1;
  }

  // Checked before the terms or a browser install, so an unavailable choice
  // never leaves an installation without a resource.
  const credentialTypesCreate =
    integration.capabilities?.credentialTypesCreate ?? [];
  if (
    options.credentialTypes &&
    !credentialTypesCreate.some(allowed =>
      isSameCredentialTypes(allowed, options.credentialTypes!)
    )
  ) {
    return reportUnavailableCredentialTypes(client, {
      integrationSlug: integration.slug,
      contextName,
      commandName,
      requested: options.credentialTypes,
      offered: credentialTypesCreate,
    });
  }

  // Select product (by slug, single auto-select, or interactive prompt in TTY)
  if (
    !options.productSlug &&
    integration.products.length > 1 &&
    !client.stdin.isTTY
  ) {
    const choices = integration.products
      .map(p => `  ${integration.slug}/${p.slug}`)
      .join('\n');
    output.error(
      `Integration "${integration.slug}" has multiple products. Specify one with:\n\n${choices}\n\nExample: vercel ${commandName} ${integration.slug}/${integration.products[0].slug}`
    );
    return 2;
  }

  // Select product and check installations in parallel
  const [productResult, installationsResult] = await Promise.allSettled([
    selectProduct(client, integration.products, options.productSlug),
    fetchInstallations(client, integration),
  ]);

  if (productResult.status === 'rejected') {
    output.error(
      `Failed to select product: ${(productResult.reason as Error).message}`
    );
    return 1;
  }

  if (!productResult.value) {
    return 1;
  }

  if (installationsResult.status === 'rejected') {
    output.error(
      `Failed to get integration installations: ${(installationsResult.reason as Error).message}`
    );
    return 1;
  }

  const product = productResult.value;
  const installations = installationsResult.value;

  const baseProps = {
    integration_id: integration.id,
    integration_slug: integration.slug,
    integration_name: integration.name,
    product_id: product.id,
    product_slug: product.slug,
    team_id: team.id,
    source: 'cli',
  };

  telemetry.trackMarketplaceEvent(
    'marketplace_install_flow_started',
    baseProps
  );

  output.log(
    `Installing ${chalk.bold(product.name)} by ${chalk.bold(integration.name)} under ${chalk.bold(contextName)}`
  );
  output.debug(`Selected product: ${product.slug} (id: ${product.id})`);
  output.debug(
    `Product metadataSchema: ${JSON.stringify(product.metadataSchema, null, 2)}`
  );

  // Check if integration is installed on this team
  const teamInstallation = installations.find(
    i => i.ownerId === team.id && i.installationType === 'marketplace'
  );

  let acceptedPolicies: AcceptedPolicies = {};
  let browserInstallationId: string | undefined;
  if (!teamInstallation) {
    if (
      // AI agent mode — cannot interact with terminal prompts
      client.isAgent ||
      // Non-interactive terminal (CI/scripts) — no TTY for prompts
      !client.stdin.isTTY ||
      // Server declares browser install required (e.g. needs device fingerprint)
      integration.capabilities?.requiresBrowserInstall
    ) {
      // Browser flow: open browser for terms acceptance, poll for installation
      const browserInstallation = await acceptTermsViaBrowser(
        client,
        integration,
        team.id,
        contextName
      );
      if (!browserInstallation) {
        telemetry.trackMarketplaceEvent('marketplace_install_flow_dropped', {
          ...baseProps,
          reason: 'browser_terms_timeout',
        });
        return 1;
      }
      browserInstallationId = browserInstallation.id;
    } else {
      // Interactive TTY: keep existing prompt behavior
      const policies = await promptForTermAcceptance(client, integration);
      if (!policies) {
        telemetry.trackMarketplaceEvent('marketplace_install_flow_dropped', {
          ...baseProps,
          reason: 'policy_declined',
        });
        return 1;
      }
      acceptedPolicies = policies;
    }
  }

  // Validate metadata flags (if provided) BEFORE prompting for resource name.
  // For integrations with an installation-level metadataSchema (e.g. Sentry with
  // name/region), we accept both product and installation keys via -m flags, then
  // split them into separate fields for the API. This avoids key conflicts if a
  // partner uses the same key name in both schemas.
  const integrationSchemaProps = integration.metadataSchema?.properties ?? {};
  const productSchemaProps = product.metadataSchema.properties;
  const mergedParsingSchema =
    mergeMetadataSchemas(product.metadataSchema, integration.metadataSchema) ??
    product.metadataSchema;
  for (const key of Object.keys(integrationSchemaProps)) {
    if (key in productSchemaProps) {
      output.debug(
        `Metadata key "${key}" exists in both product and installation schemas — product definition wins`
      );
    }
  }
  let metadata: Metadata;
  let installationMetadata: Metadata = {};
  if (options.metadata?.length) {
    // Parse metadata from CLI flags against merged schema (accepts all keys)
    output.debug(
      `Parsing metadata from options: ${JSON.stringify(options.metadata)}`
    );
    const { metadata: parsed, errors } = parseMetadataFlags(
      options.metadata,
      mergedParsingSchema
    );
    if (errors.length) {
      for (const error of errors) {
        output.error(error);
      }
      telemetry.trackMarketplaceEvent('marketplace_install_flow_dropped', {
        ...baseProps,
        reason: 'metadata_parse_error',
      });
      return 1;
    }
    // Validate required fields against the merged schema (both product + installation required)
    if (!validateAndPrintRequiredMetadata(parsed, mergedParsingSchema)) {
      telemetry.trackMarketplaceEvent('marketplace_install_flow_dropped', {
        ...baseProps,
        reason: 'metadata_validation_failed',
      });
      return 1;
    }

    // Split parsed metadata into product vs installation buckets.
    // Keys in both schemas go to product metadata (the more common case).
    const productMeta: Metadata = {};
    const installMeta: Metadata = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (value === undefined) continue;
      const inProduct = key in productSchemaProps;
      const inInstallation = key in integrationSchemaProps;
      if (inProduct) {
        productMeta[key] = value;
      } else if (inInstallation) {
        installMeta[key] = value;
      } else {
        // Key was accepted by merged schema but somehow not in either — include in product
        productMeta[key] = value;
      }
    }
    metadata = productMeta;
    installationMetadata = installMeta;
  } else {
    // No --meta flags: pass {} and let server fill defaults (API PR #58905)
    metadata = {};
  }

  // Resolve and validate resource name
  const nameResult = resolveResourceName(product.slug, resourceNameArg);
  if ('error' in nameResult) {
    output.error(nameResult.error);
    telemetry.trackMarketplaceEvent('marketplace_install_flow_dropped', {
      ...baseProps,
      reason: 'resource_name_invalid',
    });
    return 1;
  }
  const { resourceName } = nameResult;

  output.debug(`Collected metadata: ${JSON.stringify(metadata)}`);
  output.debug(`Resource name: ${resourceName}`);

  let credentialTypes = options.credentialTypes;
  if (
    !credentialTypes &&
    credentialTypesCreate.length > 1 &&
    canPrompt(client) &&
    !options.asJson
  ) {
    credentialTypes = await promptForCredentialTypes(
      client,
      credentialTypesCreate
    );
  }
  if (credentialTypesCreate.length > 0) {
    telemetry.trackMarketplaceEvent('marketplace_checkout_credential_types', {
      ...baseProps,
      credential_types: credentialTypes
        ? formatCredentialTypesArg(credentialTypes)
        : null,
      credential_types_selection_method: options.credentialTypes
        ? 'cli_flag'
        : credentialTypes
          ? 'prompt'
          : 'server_default',
    });
  }

  // Track plan selection
  telemetry.trackMarketplaceEvent('marketplace_checkout_plan_selected', {
    ...baseProps,
    billing_plan_id: options.billingPlanId ?? null,
    plan_selection_method: options.billingPlanId
      ? 'cli_flag'
      : 'server_default',
  });

  // Tracks `marketplace_checkout_provisioning_started` together with its
  // outcome, after the server answers: the run is provisioned, or it fails
  // with an error. Fallbacks the server decides before provisioning anything,
  // such as `no_eligible_plan` or `preauthorization_required`, are not
  // provisioning attempts and are tracked only as `web_fallback`.
  const trackProvisioningAttempt = (
    event:
      | 'marketplace_checkout_provisioning_completed'
      | 'marketplace_checkout_provisioning_failed',
    props: Record<string, unknown>
  ) => {
    telemetry.trackMarketplaceEvent(
      'marketplace_checkout_provisioning_started',
      baseProps
    );
    telemetry.trackMarketplaceEvent(event, { ...baseProps, ...props });
  };

  output.spinner('Provisioning resource...');
  let result: AutoProvisionResult;
  try {
    result = await autoProvisionResource(
      client,
      integration.slug,
      product.slug,
      resourceName,
      metadata,
      acceptedPolicies,
      options.billingPlanId,
      browserInstallationId ?? options.installationId,
      installationMetadata,
      undefined,
      credentialTypes
    );
  } catch (error) {
    output.stopSpinner();
    trackProvisioningAttempt('marketplace_checkout_provisioning_failed', {
      error_message: errorToString(error),
    });
    output.error(errorToString(error));
    return 1;
  }
  output.stopSpinner();
  output.debug(`Auto-provision result: ${JSON.stringify(result, null, 2)}`);

  // Handle multiple installations
  if (
    result.kind === 'unknown' &&
    result.reason === 'multiple_installations' &&
    result.installations?.length
  ) {
    const installationsList = result.installations
      .map(i => {
        const parts = [i.id];
        if (i.type) {
          parts.push(`type=${i.type}`);
        }
        if (i.externalId) {
          parts.push(`externalId=${i.externalId}`);
        }
        if (i.status) {
          parts.push(`status=${i.status}`);
        }
        return parts.join(', ');
      })
      .map(line => `  - ${line}`)
      .join('\n');
    const slug = options.productSlug
      ? `${integration.slug}/${options.productSlug}`
      : integration.slug;
    telemetry.trackMarketplaceEvent(
      'marketplace_install_flow_multiple_installations',
      {
        ...baseProps,
        installation_count: result.installations.length,
      }
    );
    output.error(
      `Multiple installations found for "${integration.slug}":\n${installationsList}\n\nRe-run with --installation to select one, e.g.:\n  vercel ${commandName} ${slug} --installation ${result.installations[0].id}`
    );
    return 1;
  }

  // Handle non-provisioned responses — pass through kind/reason from server
  if (result.kind !== 'provisioned') {
    const fallback = result as AutoProvisionFallback;
    // The server reports an error in any step, provisioning included, as a
    // fallback with `reason: 'error'`, so count it as a failed attempt.
    if (fallback.reason === 'error') {
      trackProvisioningAttempt('marketplace_checkout_provisioning_failed', {
        error_message: fallback.error_message,
      });
    }
    telemetry.trackMarketplaceEvent('marketplace_install_flow_web_fallback', {
      ...baseProps,
      reason: fallback.reason ?? fallback.kind,
      auto_provision_result_kind: fallback.kind,
      auto_provision_result_reason: fallback.reason,
      auto_provision_error_message: fallback.error_message,
    });
    output.debug(`Fallback required - kind: ${fallback.kind}`);
    output.debug(`Fallback URL from API: ${fallback.url}`);

    if (
      options.environments?.length &&
      !validateEnvironments(options.environments).valid
    ) {
      output.error(
        `Can't connect to a Custom Environment from the browser setup. It only connects to production, preview and development.`
      );
      output.log(
        `  Re-run with --no-connect and without --environment, then connect the resource with \`${packageName} integration resource connect <resource> -e <environment>\`.`
      );
      return 1;
    }

    // Auto-detect project for browser URL
    const projectLink = await getLinkedProjectField(
      client,
      options.noConnect,
      'name'
    );
    if (projectLink.exitCode !== undefined) {
      return projectLink.exitCode;
    }

    // Check for missing required metadata to give an actionable message
    const missingRequired = (mergedParsingSchema.required ?? []).filter(key => {
      if (key in metadata || key in installationMetadata) return false;
      const prop = mergedParsingSchema.properties[key];
      return prop && !isServerHandledRegion(prop);
    });

    if (missingRequired.length > 0) {
      const examples = missingRequired.map(key => {
        const prop = mergedParsingSchema.properties[key];
        const options = prop ? getVisibleOptions(prop) : undefined;
        const exampleVal = options?.[0] ?? '<value>';
        return `--meta ${key}=${exampleVal}`;
      });
      output.error(`Missing required metadata: ${missingRequired.join(', ')}.`);
      output.log(
        `  Provide ${examples.join(' ')} to provision directly from the CLI.`
      );
      output.log(
        `  Run \`vercel ${commandName} ${integration.slug} --help\` for all metadata options.`
      );
      return 1;
    }

    const url = new URL(fallback.url);
    url.searchParams.set('defaultResourceName', resourceName);
    url.searchParams.set('source', 'cli');
    if (Object.keys(metadata).length > 0) {
      url.searchParams.set('metadata', JSON.stringify(metadata));
    }
    if (Object.keys(installationMetadata).length > 0) {
      url.searchParams.set(
        'installationMetadata',
        JSON.stringify(installationMetadata)
      );
    }
    if (projectLink.value) {
      url.searchParams.set('projectSlug', projectLink.value);
    }
    if (options.billingPlanId) {
      url.searchParams.set('planId', options.billingPlanId);
    }
    if (options.environments?.length) {
      url.searchParams.set('environment', options.environments.join(','));
    }
    const setupMessage = fallback.error_message
      ? `Additional setup required: ${fallback.error_message}`
      : 'Additional setup required.';
    const credentialTypesNote = credentialTypes
      ? ` Choose ${describeCredentialTypes(credentialTypes)} again under Credential Types there.`
      : '';

    // Agents and CI can't use a browser, so hand them the URL instead.
    outputActionRequired(client, {
      status: 'action_required',
      reason: AGENT_REASON.INTEGRATION_SETUP_REQUIRED,
      message: `${setupMessage} Finish setup for "${integration.name}" in the browser at verification_uri.${credentialTypesNote} This command does not wait for it in non-interactive mode.`,
      verification_uri: url.href,
      userActionRequired: true,
      next: [
        {
          command: buildCommandWithGlobalFlags(
            client.argv,
            'integration list',
            packageName,
            { prependGlobalFlags: true }
          ),
          when: 'Confirm the resource exists after setup is finished in the browser',
        },
      ],
    });

    output.log(setupMessage);
    if (credentialTypes) {
      output.log(
        `The browser setup doesn't receive the credential types. Choose ${describeCredentialTypes(credentialTypes)} again under Credential Types there.`
      );
    }
    output.log('Opening browser to finish setup...');
    output.log(`Visit this URL if the browser does not open: ${url.href}`);
    open(url.href).catch((err: unknown) =>
      output.debug(`Failed to open browser: ${err}`)
    );
    return 1;
  }

  // Success!
  const provisioned = result as AutoProvisionedResponse;
  trackCreatedId(client, 'integration-resource', provisioned.resource.id);
  telemetry.trackProvisionedBillingPlan(provisioned.billingPlan);
  trackProvisioningAttempt('marketplace_checkout_provisioning_completed', {
    resource_id: provisioned.resource.id,
  });
  output.debug(
    `Provisioned resource: ${JSON.stringify(provisioned.resource, null, 2)}`
  );
  output.debug(
    `Installation: ${JSON.stringify(provisioned.installation, null, 2)}`
  );
  output.debug(
    `Billing plan: ${JSON.stringify(provisioned.billingPlan, null, 2)}`
  );
  output.success(
    `${product.name} successfully provisioned: ${chalk.bold(resourceName)}`
  );
  if (provisioned.resource.credentialTypes) {
    output.log(
      indent(
        `Credential Types: ${describeCredentialTypes(provisioned.resource.credentialTypes)}`,
        4
      )
    );
  }

  // Sandbox resources (e.g. Stripe, Shopify) require the user to claim the
  // account in the provider UI to convert from sandbox to a real owned account.
  const isSandbox = provisioned.resource.ownership === 'sandbox';
  if (isSandbox && !options.noClaim) {
    telemetry.trackCliFlagClaim(options.claim);
    telemetry.trackCliFlagNoClaim(options.noClaim);

    const shouldRunClaim =
      options.claim || (client.stdin.isTTY && !options.asJson);

    if (shouldRunClaim) {
      let runClaim = !!options.claim;
      if (!runClaim && client.stdin.isTTY) {
        runClaim = await client.input.confirm(
          `${chalk.bold(resourceName)} is a sandbox resource. Claim it now?`,
          true
        );
      }

      if (runClaim) {
        try {
          const allResources = await getResources(client);
          const targetResource = allResources.find(
            r => r.id === provisioned.resource.id
          );
          if (targetResource) {
            await runClaimForResource(client, targetResource, {
              suppressActionRequired: true,
            });
          } else {
            output.warn(
              `Could not locate the newly provisioned resource. Run \`${packageName} integration resource claim ${resourceName}\` to claim it.`
            );
          }
        } catch (error) {
          output.warn(
            `Failed to start claim flow: ${(error as Error).message}. Run \`${packageName} integration resource claim ${resourceName}\` to retry.`
          );
        }
      }
    } else {
      output.log(
        `Sandbox resource — claim it with: ${chalk.cyan(`vercel integration resource claim ${resourceName}`)}`
      );
    }
  } else if (isSandbox && options.noClaim) {
    telemetry.trackCliFlagNoClaim(options.noClaim);
    output.log(
      `Sandbox resource — claim it later with: ${chalk.cyan(`vercel integration resource claim ${resourceName}`)}`
    );
  }

  const guideSlug =
    integration.products.length > 1
      ? `${integration.slug}/${product.slug}`
      : integration.slug;
  const guideCommand = `vercel integration guide ${guideSlug}`;
  output.log(
    indent(
      `Guide: Run ${chalk.cyan(`\`${guideCommand}\``)} for getting started guides and code snippets`,
      4
    )
  );

  // Post-provision: dashboard URL, connect, env pull
  const setupResult = await postProvisionSetup(
    client,
    resourceName,
    provisioned.resource.id,
    contextName,
    {
      ...options,
      integrationSlug: integration.slug,
      installationId: provisioned.installation.id,
      onProjectConnected: (projectId: string) => {
        telemetry.trackMarketplaceEvent('marketplace_project_connected', {
          ...baseProps,
          project_id: projectId,
          resource_id: provisioned.resource.id,
        });
      },
      onProjectConnectFailed: (projectId: string, error: Error) => {
        telemetry.trackMarketplaceEvent('marketplace_project_connect_failed', {
          ...baseProps,
          project_id: projectId,
          resource_id: provisioned.resource.id,
          error_message: error.message,
        });
      },
    }
  );

  // Install the product's declared agent skills (from `agentSkills`) in all
  // modes, including --json, where the human-readable summary is
  // suppressed and each skill's `installed` status is reported in the payload.
  const skills = resolveProductSkills(product);
  const failedSkills: ResolvedSkill[] = [];

  if (skills.length) {
    if (!options.asJson) {
      output.spinner(`Installing agent skills for ${product.name}...`);
    }
    // Provenance for the skills CLI's install telemetry: attributes the
    // install to the marketplace flow and its integration/product. Everything
    // else (agent, CI, versions) is detected by the skills CLI itself.
    const skillsTelemetryMetadata = JSON.stringify({
      origin: 'vercel-cli',
      flow: 'integration-install',
      integration: integration.slug,
      product: product.slug,
    });
    for (const skill of skills) {
      // Both `--yes` flags are needed in non-interactive (agent/CI) contexts:
      // the first stops `npx` from prompting to install the `skills` package,
      // the second makes `skills add` accept its defaults instead of asking.
      // `--metadata` requires skills >= 1.5.16; older resolved versions
      // silently ignore the flag and still install successfully (verified
      // against 1.5.15), so no attribution is logged but nothing fails.
      const args = [
        '--yes',
        'skills',
        'add',
        skill.repoUrl,
        ...(skill.skill ? ['--skill', skill.skill] : []),
        '--yes',
        '--metadata',
        skillsTelemetryMetadata,
      ];
      const result = await execa('npx', args, {
        cwd: client.cwd,
        stdio: 'pipe',
        reject: false,
      });
      if (result.exitCode !== 0) {
        failedSkills.push(skill);
        output.debug(`skills add failed: ${result.stderr}`);
        if (!options.asJson) {
          output.warn(
            `Failed to install ${skill.skill ?? skill.repoUrl}. Run it manually: ${chalk.cyan(skill.command)}`
          );
        }
      }
    }
    const installed = skills.length - failedSkills.length;
    if (installed > 0 && !options.asJson) {
      // Link to the page that renders the product's Agent Skills section: the
      // product page for multi-product integrations, the integration page
      // otherwise (single-product product pages are not linked in the UI).
      const marketplaceUrl =
        integration.products.length > 1
          ? `https://vercel.com/marketplace/${integration.slug}/${product.slug}`
          : `https://vercel.com/marketplace/${integration.slug}`;
      output.log(
        `Installed ${installed} agent skill${installed === 1 ? '' : 's'} for ${chalk.bold(product.name)}`
      );
      output.log(
        indent(
          `Learn more: ${output.link(marketplaceUrl, marketplaceUrl, { fallback: false })}`,
          2
        )
      );
    }
  }

  if (options.asJson) {
    // This result's `warnings` are plain messages.
    const warnings: string[] = (options.deprecations ?? []).flatMap(warning =>
      warning ? [warning.message] : []
    );
    if (setupResult.connectError) {
      warnings.push(
        `Failed to connect to project: ${setupResult.connectError}`
      );
    }
    if (setupResult.connected && !setupResult.envPulled && !options.noEnvPull) {
      warnings.push(ENV_PULL_FAILED_MESSAGE);
    }
    for (const skill of failedSkills) {
      warnings.push(
        `Failed to install ${skill.skill ?? skill.repoUrl}. Run it manually: ${skill.command}`
      );
    }

    const jsonOutput: Record<string, unknown> = {
      resource: {
        id: provisioned.resource.id,
        name: provisioned.resource.name,
        status: provisioned.resource.status,
        externalResourceId: provisioned.resource.externalResourceId,
        ...(provisioned.resource.ownership && {
          ownership: provisioned.resource.ownership,
        }),
        ...(provisioned.resource.credentialTypes && {
          credentialTypes: provisioned.resource.credentialTypes,
        }),
      },
      integration: {
        id: provisioned.integration.id,
        slug: provisioned.integration.slug,
        name: provisioned.integration.name,
      },
      product: {
        id: provisioned.product.id,
        slug: provisioned.product.slug,
        name: provisioned.product.name,
      },
      installation: {
        id: provisioned.installation.id,
      },
      billingPlan: provisioned.billingPlan
        ? {
            id: provisioned.billingPlan.id,
            name: provisioned.billingPlan.name,
            type: provisioned.billingPlan.type,
          }
        : null,
      dashboardUrl: setupResult.dashboardUrl,
      ssoUrl: {
        integration: buildSSOLink(team, provisioned.installation.id),
        resource: buildSSOLink(
          team,
          provisioned.installation.id,
          provisioned.resource.externalResourceId
        ),
      },
      project: setupResult.project ?? null,
      connected: setupResult.connected,
      connectError: setupResult.connectError ?? null,
      environments: setupResult.environments,
      envPulled: setupResult.envPulled,
      guideCommand,
      skills: skills.map(skill => ({
        ...skill,
        installed: !failedSkills.includes(skill),
      })),
      warnings,
    };

    client.stdout.write(`${JSON.stringify(jsonOutput, null, 2)}\n`);

    // Partial failures (connect/env-pull) still return 0 when resource was provisioned
    return setupResult.connectError ? 0 : setupResult.exitCode;
  }

  return setupResult.exitCode;
}

/**
 * Asks which credential types the new resource accepts. The default is the
 * first set with long-lived secrets, as in the dashboard, so connections that
 * read them keep working unless the person chooses otherwise.
 */
async function promptForCredentialTypes(
  client: Client,
  offered: CredentialType[][]
): Promise<CredentialType[]> {
  const defaultIndex = Math.max(
    0,
    offered.findIndex(credentialTypes => credentialTypes.includes('static'))
  );
  const index = await client.input.select({
    message: 'Credential types?',
    choices: offered.map((credentialTypes, i) => ({
      name: `${describeCredentialTypes(credentialTypes)}${i === defaultIndex ? ' (default)' : ''}`,
      value: i,
    })),
    default: defaultIndex,
  });
  return offered[index];
}

function reportUnavailableCredentialTypes(
  client: Client,
  {
    integrationSlug,
    contextName,
    commandName,
    requested,
    offered,
  }: {
    integrationSlug: string;
    contextName: string;
    commandName: 'integration add' | 'install';
    requested: CredentialType[];
    offered: CredentialType[][];
  }
): number {
  const message =
    offered.length === 0
      ? `Can't install ${integrationSlug} with --credential-types. It doesn't offer a choice of credential types to ${contextName}.`
      : `Can't install ${integrationSlug} with credential types ${formatCredentialTypesArg(requested)}. It offers ${offered.map(formatCredentialTypesArg).join(' or ')}.`;
  const suggestions =
    offered.length === 0
      ? [
          {
            command: `${commandName} ${integrationSlug}`,
            when: "Install with the integration's default credential types",
          },
        ]
      : offered.map(credentialTypes => ({
          command: `${commandName} ${integrationSlug} --credential-types ${formatCredentialTypesArg(credentialTypes)}`,
          when: describeCredentialTypes(credentialTypes),
        }));
  outputAgentError(
    client,
    {
      status: 'error',
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message,
      next: suggestions.map(({ command, when }) => ({
        command: buildCommandWithGlobalFlags(
          client.argv,
          command,
          packageName,
          {
            prependGlobalFlags: true,
          }
        ),
        when,
      })),
      data: { credentialTypesCreate: offered },
    },
    2
  );
  output.error(message);
  output.print(
    `\n  ${offered.length === 0 ? 'Run it without --credential-types' : 'Run it with one of these'}:\n${suggestions
      .map(({ command }) => `    ${packageName} ${command}\n`)
      .join('')}`
  );
  return 2;
}
