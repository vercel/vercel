import chalk from 'chalk';
import title from 'title';
import type { Team } from '@vercel-internals/types';
import output from '../../output-manager';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getScope from '../../util/get-scope';
import { printError } from '../../util/error';
import formatDate from '../../util/format-date';
import { validateJsonOutput } from '../../util/output-format';
import { getResources } from '../../util/integration-resource/get-resources';
import { getResource } from '../../util/integration-resource/get-resource';
import { isSandboxResource } from '../../util/integration-resource/claim-status';
import {
  resourceDashboardUrl,
  resourceStatus,
} from '../../util/integration-resource/format';
import { buildSSOLink } from '../../util/integration/build-sso-link';
import {
  ALIGNED_LABEL_WIDTH,
  printAlignedLabel as printRow,
} from '../../util/output/print-aligned-label';
import {
  describeCredentialTypes,
  formatCredentialTypesArg,
  isCredentialTypesTransitionPending,
} from '../../util/integration-resource/credential-types';
import { packageName } from '../../util/pkg-name';
import { IntegrationResourceInspectTelemetryClient } from '../../util/telemetry/commands/integration-resource/inspect';
import type { Resource } from '../../util/integration-resource/types';
import { inspectSubcommand } from './command';

const CREDENTIAL_TYPES_LABEL = 'Credential Types';

// `Credential Types` is as long as the shared label column, so the rows widen
// it to keep two spaces before every value.
const LABEL_WIDTH = Math.max(
  ALIGNED_LABEL_WIDTH,
  CREDENTIAL_TYPES_LABEL.length + 2
);

function printAlignedLabel(label: string, value: string): void {
  printRow(label, value, { labelWidth: LABEL_WIDTH });
}

function formatSecretRotation(resource: Resource): string | undefined {
  const { secretRotationRequestedAt, secretRotationCompletedAt } = resource;
  if (!secretRotationRequestedAt) {
    return undefined;
  }
  if (
    !secretRotationCompletedAt ||
    secretRotationCompletedAt < secretRotationRequestedAt
  ) {
    return `Pending ${chalk.gray(`(requested ${formatDate(secretRotationRequestedAt)})`)}`;
  }
  return `Completed ${formatDate(secretRotationCompletedAt)}`;
}

export async function inspect(client: Client, argv: string[]) {
  const telemetry = new IntegrationResourceInspectTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArguments = null;
  const flagsSpecification = getFlagsSpecification(inspectSubcommand.options);

  try {
    parsedArguments = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }

  const formatResult = validateJsonOutput(parsedArguments.flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  telemetry.trackCliOptionFormat(parsedArguments.flags['--format']);

  if (parsedArguments.args.length > 1) {
    output.error(
      'Too many arguments. Usage: `vercel integration resource inspect <resource>`.'
    );
    return 2;
  }

  const resourceName: string | undefined = parsedArguments.args[0];
  telemetry.trackCliArgumentResource(resourceName);

  if (!resourceName) {
    output.error('You must specify a resource. See `--help` for details.');
    return 2;
  }

  const { contextName, team } = await getScope(client, {
    allowOwnerLookupFallback: true,
  });
  if (!team) {
    output.error('Team not found.');
    return 1;
  }
  client.config.currentTeam = team.id;

  output.spinner('Retrieving resource…', 500);
  let resources: Resource[];
  try {
    resources = await getResources(client);
  } catch (error) {
    output.stopSpinner();
    output.error(`Failed to fetch resources: ${(error as Error).message}`);
    return 1;
  }

  const listed = resources.find(
    resource =>
      resource.type === 'integration' && resource.name === resourceName
  );

  if (!listed) {
    output.stopSpinner();
    output.error(`No resource ${chalk.bold(resourceName)} found.`);
    return 1;
  }

  // Live fetch from the partner via the per-store endpoint. Merge so live
  // status/ownership win while list-only fields (e.g. projectsMetadata) survive
  // if the live payload omits them.
  let resource: Resource;
  try {
    const live = await getResource(client, listed.id);
    resource = { ...listed, ...live };
  } catch (error) {
    output.stopSpinner();
    output.error(
      `Failed to fetch live status for ${chalk.bold(resourceName)}: ${(error as Error).message}`
    );
    return 1;
  }
  output.stopSpinner();

  const isSandbox = isSandboxResource(resource);
  const dashboardUrl = resourceDashboardUrl(contextName, resource.id);

  if (asJson) {
    const json = {
      resource: {
        id: resource.id,
        name: resource.name,
        status: resource.status ?? null,
        ownership: resource.ownership ?? null,
        product: resource.product?.name ?? null,
        integration: resource.product?.slug ?? null,
        installationId: resource.product?.integrationConfigurationId ?? null,
        projects:
          resource.projectsMetadata?.map(project => ({
            id: project.projectId,
            name: project.name,
            environments: project.environments,
          })) ?? [],
        billingPlan: resource.billingPlan
          ? {
              id: resource.billingPlan.id,
              name: resource.billingPlan.name,
              type: resource.billingPlan.type,
              scope: resource.billingPlan.scope,
            }
          : null,
        credentialTypes: resource.credentialTypes ?? null,
        credentialTypesTransition: resource.credentialTypesTransition ?? null,
        secretRotation:
          resource.secretRotationRequestedAt ||
          resource.secretRotationCompletedAt
            ? {
                requestedAt: resource.secretRotationRequestedAt ?? null,
                completedAt: resource.secretRotationCompletedAt ?? null,
              }
            : null,
        createdAt: resource.createdAt ?? null,
        updatedAt: resource.updatedAt ?? null,
        dashboard: dashboardUrl,
        ...(isSandbox ? { claim_status: 'sandbox' } : {}),
      },
    };
    client.stdout.write(`${JSON.stringify(json, null, 2)}\n`);
    return 0;
  }

  output.log(
    `Resource ${chalk.bold(resource.name)} in ${chalk.bold(contextName)}:`
  );
  output.print('\n');

  printAlignedLabel(
    'Status',
    resourceStatus(resource.status ?? '–', isSandbox)
  );
  if (resource.ownership) {
    printAlignedLabel('Ownership', title(resource.ownership));
  }
  if (resource.product?.name) {
    const productSlug = resource.product.slug
      ? chalk.gray(` (${resource.product.slug})`)
      : '';
    printAlignedLabel('Product', `${resource.product.name}${productSlug}`);
  }
  const integration = integrationLink(resource, team);
  if (integration) {
    printAlignedLabel('Integration', integration);
  }
  if (resource.billingPlan) {
    const { name, type, scope } = resource.billingPlan;
    const meta = [type, scope].filter(Boolean).join(' · ');
    printAlignedLabel('Plan', meta ? `${name} · ${meta}` : name);
  }
  const pendingTransition = isCredentialTypesTransitionPending(
    resource.credentialTypesTransition
  )
    ? resource.credentialTypesTransition
    : undefined;
  if (resource.credentialTypes) {
    const pending = pendingTransition
      ? chalk.gray(
          ` (changing to ${describeCredentialTypes(pendingTransition.to)}, requested ${formatDate(pendingTransition.requestedAt)})`
        )
      : '';
    printAlignedLabel(
      CREDENTIAL_TYPES_LABEL,
      `${describeCredentialTypes(resource.credentialTypes)}${pending}`
    );
  }
  const secretRotationStatus = formatSecretRotation(resource);
  if (secretRotationStatus) {
    printAlignedLabel('Secret Rotation', secretRotationStatus);
  }
  printAlignedLabel('Resource ID', chalk.gray(resource.id));
  if (resource.createdAt) {
    printAlignedLabel('Created', formatDate(resource.createdAt));
  }
  if (resource.updatedAt) {
    printAlignedLabel('Updated', formatDate(resource.updatedAt));
  }
  printAlignedLabel(
    'Dashboard',
    output.link(dashboardUrl, dashboardUrl, { fallback: false })
  );

  const projects = resource.projectsMetadata ?? [];
  output.print('\n');
  if (projects.length === 0) {
    output.log(chalk.gray('No connected projects.'));
  } else {
    output.log('Connected projects:');
    for (const project of projects) {
      const envs = project.environments?.length
        ? chalk.gray(` (${project.environments.join(', ')})`)
        : '';
      output.print(`  ${project.name}${envs}\n`);
    }
  }

  const [credentialTypesChange] =
    resource.capabilities?.credentialTypesTransitions ?? [];
  if (
    credentialTypesChange &&
    !pendingTransition &&
    resource.capabilities?.secretRotation
  ) {
    output.print('\n');
    output.log(
      `To change its credential types, run \`${packageName} integration resource secrets rotate ${resource.name} --credential-types ${formatCredentialTypesArg(credentialTypesChange)}\`.`
    );
  }

  if (isSandbox) {
    output.print('\n');
    output.log(
      `This is a sandbox resource. Run \`${packageName} integration resource claim ${resource.name}\` to claim it.`
    );
  }

  return 0;
}

// Builds a deep link to the integration dashboard for a resource.
function integrationLink(resource: Resource, team: Team): string | undefined {
  const slug = resource.product?.slug;
  if (!slug) {
    return;
  }

  const configurationId = resource.product?.integrationConfigurationId;
  if (!configurationId) {
    return slug;
  }

  const boldName = chalk.bold(slug);
  return output.link(boldName, buildSSOLink(team, configurationId), {
    fallback: () => boldName,
    color: false,
  });
}
