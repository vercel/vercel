import { withTemplateProgress } from './progress';
import { remoteText } from '../../util/output/remote-text';
import type Client from '../../util/client';
import { fetchIntegration } from '../../util/integration/fetch-integration';
import { fetchInstallations } from '../../util/integration/fetch-installations';
import { fetchBillingPlans } from '../../util/integration/fetch-billing-plans';
import {
  parseMetadataFlags,
  validateRequiredMetadata,
} from '../../util/integration/parse-metadata';
import { getResource } from '../../util/integration-resource/get-resource';
import type {
  Integration,
  IntegrationProduct,
  Metadata,
} from '../../util/integration/types';
import type { TemplateManifest } from './catalog-schema';
import type { DeploymentConfig } from './config';
import { TemplateError } from './errors';

export interface PreparedResource {
  key: string;
  integration: Integration;
  product: IntegrationProduct;
  installationId: string;
  existingId?: string;
  plan?: string;
  planName?: string;
  metadata: Metadata;
  journalMetadata?: Record<string, string>;
  projects: string[];
  envVarPrefix?: string;
}

export async function prepareResources(
  client: Client,
  teamId: string,
  manifest: TemplateManifest,
  config: DeploymentConfig,
  recordedResourceIds: Record<string, string> = {}
): Promise<PreparedResource[]> {
  const prepared: PreparedResource[] = [];
  const interactive = !client.nonInteractive && client.stdin.isTTY;
  for (const requirement of manifest.resources) {
    const input = config.resources[requirement.key] ?? { metadata: {} };
    // An optional resource is skipped when disabled, whatever existingId says,
    // and when nothing selects it.
    if (
      requirement.optional &&
      (input.enabled === false || (!input.enabled && !input.existingId))
    )
      continue;
    if (input.enabled === false)
      throw new TemplateError(
        'required_resource',
        'A required Marketplace resource cannot be disabled.',
        true,
        { key: requirement.key }
      );
    if (requirement.protocolSettings)
      throw new TemplateError(
        'unsupported_protocol_settings',
        'This template requires protocol setup that the Marketplace CLI does not support.',
        true,
        { key: requirement.key }
      );
    let integrationSlug = input.integration ?? requirement.integration;
    if (!integrationSlug && interactive)
      integrationSlug = await client.input.text({
        message: `Marketplace integration for ${remoteText(requirement.key)}:`,
      });
    if (!integrationSlug || !/^[a-zA-Z0-9_-]+$/.test(integrationSlug))
      throw new TemplateError(
        'missing_resource_input',
        'Select a Marketplace integration in the deployment config.',
        true,
        { key: requirement.key }
      );
    const integration = await withTemplateProgress(
      client,
      'Loading Marketplace products…',
      () => fetchIntegration(client, integrationSlug!)
    );
    if (
      requirement.integration &&
      ![integration.id, integration.slug].includes(requirement.integration)
    )
      throw new TemplateError(
        'invalid_resource',
        'The selected integration does not match the template requirement.'
      );
    let productSlug = input.product ?? requirement.product;
    const products = integration.products ?? [];
    if (!productSlug && products.length === 1) productSlug = products[0].slug;
    if (!productSlug && interactive && products.length)
      productSlug = await client.input.select({
        message: 'Marketplace product:',
        choices: products.map(product => ({
          name: remoteText(product.name),
          value: product.slug,
        })),
      });
    const product = products.find(product => product.slug === productSlug);
    if (
      !product ||
      (requirement.product && product.slug !== requirement.product)
    )
      throw new TemplateError(
        'missing_resource_input',
        'Select the required Marketplace product in the deployment config.',
        true,
        { key: requirement.key }
      );
    if (
      requirement.protocol &&
      !(product.protocols as Record<string, { status: string }> | undefined)?.[
        requirement.protocol
      ]?.status?.includes('enabled')
    )
      throw new TemplateError(
        'invalid_resource',
        'The selected product does not support the required protocol.'
      );
    if (requirement.group) {
      const tags =
        (product as IntegrationProduct & { tags?: string[] }).tags ?? [];
      if (!tags.includes(requirement.group))
        throw new TemplateError(
          'invalid_resource',
          'The selected product does not belong to the required Marketplace group.'
        );
    }
    const installations = (
      await withTemplateProgress(
        client,
        'Checking Marketplace installations…',
        () => fetchInstallations(client, integration)
      )
    ).filter(
      item => item.ownerId === teamId && item.installationType === 'marketplace'
    );
    let installationId = input.installationId;
    if (!installationId && installations.length === 1)
      installationId = installations[0].id;
    if (!installationId && installations.length > 1 && interactive)
      installationId = await client.input.select({
        message: 'Marketplace installation:',
        choices: installations.map(item => ({
          name: remoteText(item.id),
          value: item.id,
        })),
      });
    if (
      !installationId ||
      !installations.some(item => item.id === installationId)
    )
      throw new TemplateError(
        'integration_setup_required',
        'Install the Marketplace integration and accept its terms before deploying. Select an installation if more than one exists.',
        true,
        { integration: integration.slug, key: requirement.key }
      );
    const projects =
      input.projects ?? manifest.projects.map(project => project.name);
    if (
      !projects.length ||
      projects.some(
        name => !manifest.projects.some(project => project.name === name)
      )
    )
      throw new TemplateError(
        'invalid_config',
        'Resource connections must name projects in this template.'
      );
    const base = {
      key: requirement.key,
      integration,
      product,
      installationId,
      projects,
      envVarPrefix: requirement.envVarPrefix,
    };
    const existingId = recordedResourceIds[requirement.key] ?? input.existingId;
    if (existingId) {
      if (!requirement.allowExisting && !recordedResourceIds[requirement.key])
        throw new TemplateError(
          'invalid_resource',
          'This template requires a new resource.'
        );
      const resource = await getResource(client, existingId);
      if (
        resource.type !== 'integration' ||
        resource.product?.slug !== product.slug ||
        resource.product?.integrationConfigurationId !== installationId
      )
        throw new TemplateError(
          'invalid_resource',
          'The existing resource does not match the selected Marketplace product and installation.'
        );
      prepared.push({ ...base, existingId: resource.id, metadata: {} });
      continue;
    }
    const parsed = parseMetadataFlags(
      Object.entries(input.metadata).map(
        ([key, value]) =>
          `${key}=${Array.isArray(value) ? value.join(',') : String(value)}`
      ),
      product.metadataSchema
    );
    if (parsed.errors.length)
      throw new TemplateError(
        'invalid_resource_metadata',
        'Marketplace metadata does not match the product schema.',
        true,
        { key: requirement.key }
      );
    for (const key of product.metadataSchema.required ?? []) {
      if (
        parsed.metadata[key] !== undefined ||
        product.metadataSchema.properties[key]?.default !== undefined ||
        !interactive
      )
        continue;
      const sensitive =
        product.metadataSchema.properties[key]?.['ui:control'] === 'password';
      const answer = await client.input[sensitive ? 'password' : 'text']({
        message: `Marketplace setting ${remoteText(key)}:`,
      });
      const result = parseMetadataFlags(
        [`${key}=${answer}`],
        product.metadataSchema
      );
      if (result.errors.length)
        throw new TemplateError(
          'invalid_resource_metadata',
          'Invalid Marketplace setting.',
          true,
          { key: requirement.key, field: key }
        );
      Object.assign(parsed.metadata, result.metadata);
    }
    if (
      validateRequiredMetadata(parsed.metadata, product.metadataSchema).length
    )
      throw new TemplateError(
        'missing_resource_metadata',
        'Provide the required product metadata in the deployment config.',
        true,
        { key: requirement.key, required: product.metadataSchema.required }
      );
    const { plans } = await withTemplateProgress(
      client,
      'Loading Marketplace plans…',
      () => fetchBillingPlans(client, integration, product, parsed.metadata)
    );
    let plan = input.plan;
    if (!plan && interactive && plans.some(plan => !plan.disabled))
      plan = await client.input.select({
        message: 'Marketplace billing plan:',
        choices: plans
          .filter(plan => !plan.disabled)
          .map(plan => ({
            name: remoteText(`${plan.name} — ${plan.description}`),
            value: plan.id,
          })),
      });
    const selected = plans.find(item => item.id === plan && !item.disabled);
    if (!selected)
      throw new TemplateError(
        'missing_requirements',
        'Choose an explicit Marketplace billing plan in the deployment config.',
        true,
        {
          key: requirement.key,
          plans: plans.map(item => ({ id: item.id, name: item.name })),
        }
      );
    prepared.push({
      ...base,
      metadata: parsed.metadata,
      // Persist bounded choices from the public schema, never arbitrary input.
      journalMetadata: Object.fromEntries(
        Object.entries(parsed.metadata).filter(
          (entry): entry is [string, string] => {
            const [key, value] = entry;
            const property = product.metadataSchema.properties[key];
            if (typeof value !== 'string' || !property) return false;
            if (property['ui:control'] === 'vercel-region')
              return /^[a-z]{3}\d$/.test(value);
            return (
              property['ui:control'] === 'select' &&
              Boolean(
                property['ui:options']?.some(
                  option =>
                    (typeof option === 'string' ? option : option.value) ===
                    value
                )
              )
            );
          }
        )
      ),
      plan: selected.id,
      planName: selected.name,
    });
  }
  return prepared;
}
