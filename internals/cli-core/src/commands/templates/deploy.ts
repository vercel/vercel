import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import { trackCreatedId } from '../../util/telemetry/created-id';
import { remoteText } from '../../util/output/remote-text';
import login from '../login';
import { createBlobStore } from '../../util/blob/create-store';
import { prepareBlobs, verifyBlob } from './blobs';
import {
  prepareConnectors,
  configureConnectors,
  completeConnectorSetup,
  settlePendingConnectorCreation,
} from './connectors';
import { createHash } from 'node:crypto';
import {
  FIRST_DEPLOYMENT_PRODUCTION_NOTICE,
  hasDeployment,
} from '../../util/deploy/first-deployment-environment';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type Client from '../../util/client';
import output from '../../output-manager';
import { validateJsonOutput } from '../../util/output-format';
import getGlobalPathConfig from '../../util/config/global-path';
import getScope, { detectExplicitScope } from '../../util/get-scope';
import selectOrg from '../../util/input/select-org';
import { isInvalidTokenError } from '../../util/error-recovery';
import { getPlatformEnv } from '@vercel/build-utils';
import {
  withTemplateProgress,
  withTemplateStage,
  runTemplateStep,
  reportTemplateProgress,
} from './progress';
import { autoProvisionResource } from '../../util/integration/auto-provision-resource';
import { connectResourceToProject } from '../../util/integration-resource/connect-resource-to-project';
import { getResource } from '../../util/integration-resource/get-resource';
import { getTemplate } from './catalog';
import { readConfig, type DeploymentConfig } from './config';
import { RunJournal, type Journal } from './journal';
import { prepareResources } from './resources';
import { preflightMicrofrontends } from './microfrontends';
import {
  assertMissing,
  createGithubRepository,
  deploymentSchema,
  getRepo,
  templateMutationOptions,
  projectSchema,
  resolveSource,
} from './platform';
import { TemplateError, safeDiagnostic } from './errors';
import {
  blobTokenEnvKey,
  DEFAULT_BLOB_ENV_PREFIX,
  deriveProjectName,
  environmentTarget,
  isValidProjectName,
  PROJECT_NAME_RULES,
} from './names';
import { PromptCanceledError } from '../../util/input/prompt-cancellation';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { fetchMicrofrontendsGroups } from '../microfrontends/utils';

export async function deployTemplate(
  client: Client,
  identifier: string,
  flags: Record<string, unknown>
) {
  const format = validateJsonOutput(flags);
  if (!format.valid)
    throw new TemplateError(
      'invalid_arguments',
      'Use --format json for machine-readable output.'
    );
  if (client.jsonMode || format.jsonOutput) client.nonInteractive = true;
  const interactive = !client.nonInteractive && Boolean(client.stdin.isTTY);
  // Startup skips scope resolution for a logged-out templates command, so an
  // explicit scope is resolved here once this login has a token.
  let loggedInHere = false;
  if (!client.authConfig.token && interactive) {
    await login(client, { shouldParseArgs: false });
    loggedInHere = true;
  }
  if (!client.authConfig.token)
    throw new TemplateError(
      'login_required',
      'Log in with vercel login or provide VERCEL_TOKEN before deploying.',
      true
    );
  const directory = join(
    getGlobalPathConfig(client.argv.slice(2), client.invocationCwd),
    'template-runs'
  );
  const journal = flags['--resume']
    ? await RunJournal.load(directory, String(flags['--resume']))
    : undefined;
  const explicitScope =
    detectExplicitScope(client) || Boolean(getPlatformEnv('ORG_ID'));
  let teamShown = false;
  if (journal && !explicitScope) {
    client.config.currentTeam = journal.state.teamId;
  } else if (interactive && (!journal || loggedInHere)) {
    const selection: { choiceCount?: number } = {};
    const org = await selectOrg(
      client,
      'Which Vercel team?',
      undefined,
      false,
      selection
    );
    // selectOrg prints the team itself when it is the only choice.
    teamShown = !explicitScope && selection.choiceCount === 1;
    if (org.type !== 'team')
      throw new TemplateError(
        'missing_scope',
        'Select a Vercel team with --scope before deploying.',
        true
      );
    client.config.currentTeam = org.id;
  }
  let scope: Awaited<ReturnType<typeof getScope>>;
  try {
    scope = await getScope(client);
  } catch (error) {
    // An expired or revoked token is a login problem, not an internal failure.
    if (isInvalidTokenError(error))
      throw new TemplateError(
        'login_required',
        'Your token is invalid or expired. Log in with vercel login or provide a valid VERCEL_TOKEN before deploying.',
        true
      );
    throw error;
  }
  const { team, user } = scope;
  if (!team || !user)
    throw new TemplateError(
      'missing_scope',
      'Select a Vercel team and authenticate as a user before deploying.',
      true
    );
  // Confirm the team before the repository prompt; the summary repeats it
  // only for unattended runs.
  if (interactive && !teamShown)
    printAlignedLabel('Team', remoteText(team.slug));
  const template =
    journal?.state.template ??
    (await withTemplateProgress(client, 'Loading template…', () =>
      getTemplate(identifier)
    ));
  if (
    journal &&
    (![template.id, template.slug].includes(identifier) ||
      journal.state.teamId !== team.id)
  )
    throw new TemplateError(
      'run_mismatch',
      'The run belongs to a different template or team.'
    );
  if (
    !journal &&
    (template.kind !== 'application' || !template.deployment.eligible)
  )
    throw new TemplateError(
      'template_not_deployable',
      'This template cannot be deployed through the CLI.',
      true,
      { reasons: template.deployment.reasons }
    );
  const { config, env, connectorCredentials } = await readConfig(
    client.cwd,
    typeof flags['--config'] === 'string' ? flags['--config'] : undefined,
    {
      skipEnvironment: Boolean(
        journal &&
          template.manifest.projects.every(
            project => journal.state.receipts[`project:${project.name}`]
          )
      ),
      pendingOperation: journal?.state.pending,
      skipConnectorCredentials: new Set(
        (template.manifest.connectors ?? [])
          .filter(
            connector =>
              journal?.state.connectorSelections?.[connector.key] ||
              journal?.state.receipts[`connect-create:${connector.key}`] ||
              journal?.state.pending === `connect-create:${connector.key}`
          )
          .map(connector => connector.key)
      ),
    }
  );
  if (
    Object.keys(config.projects).some(
      name => !template.manifest.projects.some(project => project.name === name)
    ) ||
    Object.keys(config.resources).some(
      key => !template.manifest.resources.some(resource => resource.key === key)
    ) ||
    Object.keys(config.blobs).some(
      key => !(template.manifest.blobs ?? []).some(blob => blob.key === key)
    ) ||
    Object.keys(config.connectors).some(
      key =>
        !(template.manifest.connectors ?? []).some(
          connector => connector.key === key
        )
    )
  )
    throw new TemplateError(
      'invalid_config',
      'The config contains unknown project or resource names.'
    );
  let repo =
    typeof flags['--repo'] === 'string' ? flags['--repo'] : journal?.state.repo;
  if (!repo && interactive)
    repo = await client.input.text({
      message: 'GitHub repository (owner/name):',
    });
  if (
    !repo ||
    !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]{1,100}$/.test(repo) ||
    ['.', '..'].includes(repo.split('/')[1])
  )
    throw new TemplateError(
      'repository_required',
      'Provide --repo <owner/name>.',
      true
    );
  const isPublic = journal?.state.public ?? Boolean(flags['--public']);
  // Every new run creates projects with no earlier deployments.
  const production = journal?.state.production ?? true;
  if (journal) {
    for (const project of template.manifest.projects) {
      const receipt = journal.state.receipts[`deployment:${project.name}`];
      if (receipt) {
        const deployment = deploymentSchema.parse(
          await client.fetch(
            `/v13/deployments/${encodeURIComponent(String(receipt.id))}`
          )
        );
        assertDeploymentEnvironment(deployment, production, journal.state.id);
      } else if (!production) {
        const projectId = journal.state.receipts[`project:${project.name}`]?.id;
        if (
          typeof projectId !== 'string' ||
          !(await hasDeployment(client, { ...team, type: 'team' }, projectId))
        )
          throw new TemplateError(
            'first_deployment_production',
            'This run configured Preview inputs, but a new project’s first deployment goes to Production. Inspect the recorded projects and resources before starting a new run.',
            true,
            { runId: journal.state.id, receipts: journal.state.receipts }
          );
      }
    }
  }
  if (
    journal &&
    (repo !== journal.state.repo ||
      (flags['--public'] && !isPublic) ||
      (flags['--prod'] && !production))
  )
    throw new TemplateError(
      'run_mismatch',
      'Resume with the original repository and deployment target.'
    );
  // A connector creation left pending without a receipt is settled first,
  // under the run lock because it saves what it learns. A recovered receipt
  // goes through the same verified reconciliation as one the user supplies.
  if (journal?.state.pending?.startsWith('connect-create:')) {
    const recovered = await journal.withLock(async () => {
      journal.state = (
        await RunJournal.load(directory, journal.state.id)
      ).state;
      return settlePendingConnectorCreation(client, journal, config.reconcile);
    });
    if (recovered) config.reconcile = recovered;
  }
  if (journal) assertNoUnreconciledMutation(journal.state, config);
  if (!template.manifest.source)
    throw new TemplateError(
      'invalid_source',
      'The template has no source repository.'
    );
  const sourceInput = journal
    ? { url: journal.state.sourceUrl }
    : template.manifest.source;
  const source = await withTemplateProgress(
    client,
    'Checking template source…',
    () => resolveSource(client, sourceInput)
  );
  if (journal && source.sha !== journal.state.sourceSha)
    throw new TemplateError(
      'source_changed',
      'The recorded source revision could not be verified.'
    );

  const namespaces = z
    .array(
      z.object({
        slug: z.string(),
        installationId: z.number().optional(),
        isAccessRestricted: z.boolean().optional(),
        requireReauth: z.boolean().optional(),
      })
    )
    .parse(
      await withTemplateProgress(client, 'Checking GitHub access…', () =>
        client.fetch(
          '/v1/integrations/git-namespaces?provider=github&viewerMetadata=true',
          { useCurrentTeam: false }
        )
      )
    );
  const namespace = namespaces.find(
    item => item.slug.toLowerCase() === repo!.split('/')[0].toLowerCase()
  );
  if (
    !namespace ||
    !namespace.installationId ||
    namespace.isAccessRestricted ||
    namespace.requireReauth
  )
    throw new TemplateError(
      'github_setup_required',
      'Connect the destination GitHub account and install the Vercel GitHub app before deploying.',
      true
    );
  if (
    !journal?.state.receipts.repository &&
    journal?.state.pending !== 'repository'
  )
    await withTemplateProgress(
      client,
      'Checking repository availability…',
      () => assertMissing(() => getRepo(client, repo!), 'repository')
    );
  const projects = template.manifest.projects.map(project => {
    const recorded = journal?.state.projectNames?.[project.name];
    const configured = config.projects[project.name]?.name;
    // A created or possibly created project keeps its recorded name. Any other
    // project can be renamed on resume, e.g. after the API rejected its name.
    const frozen = Boolean(
      journal && isProjectFrozen(journal.state, project.name)
    );
    if (frozen && recorded && configured && configured !== recorded)
      throw new TemplateError(
        'run_mismatch',
        `Project ${remoteText(recorded)} was already created by this run. Resume with its recorded name.`,
        true,
        { project: recorded, templateProject: project.name }
      );
    const derived =
      template.manifest.projects.length === 1 &&
      !template.manifest.microfrontends
        ? deriveProjectName(repo!.split('/')[1])
        : undefined;
    return {
      ...project,
      name:
        (frozen ? recorded : undefined) ??
        configured ??
        recorded ??
        (journal ? project.name : (derived ?? project.name)),
      templateName: project.name,
    };
  });
  if (
    new Set(projects.map(project => project.name)).size !== projects.length ||
    projects.some(project => !isValidProjectName(project.name))
  )
    throw new TemplateError(
      'invalid_config',
      `Provide unique valid project names. ${PROJECT_NAME_RULES}`
    );
  for (const project of projects) {
    if (
      journal?.state.receipts[`project:${project.templateName}`] ||
      journal?.state.pending === `project:${project.templateName}`
    )
      continue;
    for (;;) {
      try {
        await withTemplateProgress(
          client,
          'Checking project availability…',
          () =>
            assertMissing(
              () =>
                client.fetch(
                  `/v9/projects/${encodeURIComponent(project.name)}`
                ),
              'project'
            )
        );
        break;
      } catch (error) {
        if (!(error instanceof TemplateError) || error.reason !== 'conflict')
          throw error;
        if (template.manifest.microfrontends)
          throw new TemplateError(
            'conflict',
            'A microfrontend project name is already in use. Use another team, or update the application keys in the source microfrontends configuration before deploying. Renaming only the Vercel projects would break routing.',
            true,
            { project: project.name }
          );
        if (!interactive)
          throw new TemplateError(
            'conflict',
            `Choose another project name with --config (projects[${remoteText(JSON.stringify(project.templateName))}].name), then ${journal?.state.configHashVersion === 3 ? 'resume this run' : 'start a new run'}.`,
            true,
            { project: project.name, templateProject: project.templateName }
          );
        const name = await client.input.text({
          message: `Project ${remoteText(project.name)} already exists. New project name:`,
        });
        if (
          !isValidProjectName(name) ||
          projects.some(other => other !== project && other.name === name)
        )
          throw new TemplateError(
            'invalid_config',
            `Provide a unique valid project name. ${PROJECT_NAME_RULES}`
          );
        project.name = name;
      }
    }
  }
  const configHashVersion = journal ? journal.state.configHashVersion : 3;
  const configHash = deploymentConfigHash(config, configHashVersion);
  if (journal && configHash !== journal.state.configHash)
    throw new TemplateError(
      'run_mismatch',
      'Resume with the original deployment config and Marketplace selections.'
    );
  const resourceConfig = { ...config, resources: { ...config.resources } };
  const recordedResourceIds: Record<string, string> = {};
  for (const [key, selection] of Object.entries(
    journal?.state.resourceSelections ?? {}
  )) {
    resourceConfig.resources[key] = {
      ...selection,
      ...config.resources[key],
      metadata: { ...selection.metadata, ...config.resources[key]?.metadata },
    };
    const receipt = journal?.state.receipts[`resource:${key}`];
    const id =
      receipt?.id ??
      (config.reconcile?.operation === `resource:${key}`
        ? config.reconcile.receipt?.id
        : undefined);
    if (typeof id === 'string') recordedResourceIds[key] = id;
  }
  const marketplaceResources = await prepareResources(
    client,
    team.id,
    template.manifest,
    resourceConfig,
    recordedResourceIds
  );
  const recordedBlobIds: Record<string, string> = {};
  for (const blob of template.manifest.blobs ?? []) {
    const id =
      journal?.state.receipts[`resource:${blob.key}`]?.id ??
      (config.reconcile?.operation === `resource:${blob.key}`
        ? config.reconcile.receipt?.id
        : undefined);
    if (typeof id === 'string') recordedBlobIds[blob.key] = id;
  }
  const blobs = await withTemplateProgress(
    client,
    'Checking Blob stores…',
    () =>
      prepareBlobs(client, template.manifest, config, repo!, recordedBlobIds)
  );
  const connectorPlans = await prepareConnectors(
    client,
    team.id,
    template.manifest,
    config,
    production,
    journal,
    connectorCredentials,
    projects[0]?.name
  );
  for (const connector of connectorPlans) {
    if (config.env[connector.env])
      throw new TemplateError(
        'invalid_config',
        'Connector environment bindings cannot be overridden.',
        false,
        { key: connector.env }
      );
    if (connector.uid) env[connector.env] = connector.uid;
  }
  const resources = [
    ...marketplaceResources.map(resource => ({
      ...resource,
      kind: 'marketplace' as const,
    })),
    ...blobs.map(resource => ({ ...resource, kind: 'blob' as const })),
  ];
  const microfrontends =
    journal?.state.receipts.microfrontends ||
    journal?.state.pending === 'microfrontends'
      ? null
      : await preflightMicrofrontends(
          client,
          team.id,
          template.manifest,
          source,
          config,
          repo.split('/')[1]
        );
  if (
    microfrontends &&
    microfrontends.existingProjectCount + projects.length > 2
  ) {
    if (
      !interactive ||
      team.billing.plan === 'hobby' ||
      (team.billing.plan === 'pro' && team.billing.status === 'trialing')
    )
      throw new TemplateError(
        'plan_upgrade_required',
        'This group requires paid microfrontend capacity. Complete the team setup interactively first.',
        true
      );
    output.print(
      `  This creates ${projects.length} microfrontend projects and increases paid microfrontend usage for ${team.slug}.\n`
    );
    if (
      !(await client.input.confirm(
        'Accept the additional microfrontends charges?',
        false
      ))
    )
      throw new PromptCanceledError();
  }

  // A resource must be explicitly selected as a value's source. Its actual
  // generated variables are checked after connection, before any builds.
  for (const [key, reference] of Object.entries(config.env)) {
    if (!('resource' in reference)) continue;
    const resource = resources.find(
      resource => resource.key === reference.resource
    );
    if (
      !resource ||
      projects.some(
        project => !resource.projects.includes(project.templateName)
      )
    )
      throw new TemplateError(
        'invalid_config',
        'An environment resource reference must connect to every template project.',
        true,
        { key, resource: reference.resource }
      );
  }
  const needsEnvironmentValues = projects.some(
    project => !journal?.state.receipts[`project:${project.templateName}`]
  );
  let missingEnv = template.manifest.requiredEnv.filter(
    key =>
      !env[key] &&
      !connectorPlans.some(connector => connector.env === key) &&
      !(config.env[key] && 'resource' in config.env[key]) &&
      !blobs.some(
        blob =>
          key === blobTokenEnvKey(blob.envVarPrefix) &&
          projects.every(project =>
            blob.projects.includes(project.templateName)
          )
      )
  );
  if (!needsEnvironmentValues && missingEnv.length) {
    for (const project of projects) {
      const projectId = String(
        journal!.state.receipts[`project:${project.templateName}`].id
      );
      const keys = await projectEnvironmentKeys(client, projectId, production);
      const missing = missingEnv.filter(key => !keys.has(key));
      if (missing.length)
        throw new TemplateError(
          'environment_incomplete',
          'A recorded project is missing required environment variables. Add them with vercel env add, then resume this run.',
          true,
          { projectId, keys: missing }
        );
    }
    missingEnv = [];
  }
  if (missingEnv.length) {
    if (!interactive)
      throw new TemplateError(
        'missing_environment',
        'Provide required environment values through the deployment config.',
        true,
        { keys: missingEnv }
      );
    for (const key of missingEnv)
      env[key] = await client.input.password({
        message: `Environment variable ${key}:`,
      });
    if (missingEnv.some(key => !env[key]))
      throw new TemplateError(
        'missing_environment',
        'Required environment values cannot be empty.',
        true,
        { keys: missingEnv.filter(key => !env[key]) }
      );
  }
  if (!interactive) printAlignedLabel('Team', remoteText(team.slug));
  printAlignedLabel(
    'Repository',
    `${repo} (${isPublic ? 'public' : 'private'})`
  );
  if (!journal) output.warning(FIRST_DEPLOYMENT_PRODUCTION_NOTICE);
  printAlignedLabel('Target', production ? 'Production' : 'Preview');
  printAlignedLabel(
    projects.length === 1 ? 'Project' : 'Projects',
    projects.map(project => project.name).join(', ')
  );
  for (const resource of resources)
    printAlignedLabel(
      resource.kind === 'blob' ? 'Blob' : 'Marketplace',
      remoteText(
        resource.kind === 'blob'
          ? `${resource.name} (${resource.access}, ${resource.region}${resource.existingId ? ', existing' : ''})`
          : `${resource.integration.slug}/${resource.product.slug} — ${resource.existingId ? 'existing resource' : resource.planName}`
      )
    );
  for (const connector of connectorPlans)
    printAlignedLabel(
      'Connect',
      `${remoteText(connector.uid ?? `new ${connector.service ?? connector.type} connection`)} → ${connector.env}${connector.triggers ? ' (triggers enabled)' : ''}`
    );
  if (!flags['--yes']) {
    if (!interactive)
      throw new TemplateError(
        'confirmation_required',
        'Review the deployment inputs and use --yes to start.',
        true
      );
    if (
      !(await client.input.confirm(
        `Create the repository, ${projects.length === 1 ? 'project' : 'projects'}, and selected resources?`,
        false
      ))
    )
      throw new PromptCanceledError();
  }
  const run =
    journal ??
    (await RunJournal.create(directory, {
      teamId: team.id,
      repo,
      public: isPublic,
      production,
      template,
      sourceUrl: source.url,
      sourceSha: source.sha,
      configHash,
      configHashVersion,
      projectNames: Object.fromEntries(
        projects.map(project => [project.templateName, project.name])
      ),
      connectorSelections: Object.fromEntries(
        connectorPlans
          .filter(
            (
              connector
            ): connector is typeof connector & { id: string; uid: string } =>
              Boolean(connector.id && connector.uid)
          )
          .map(connector => [
            connector.key,
            { id: connector.id, uid: connector.uid },
          ])
      ),
      resourceSelections: Object.fromEntries(
        marketplaceResources.map(resource => [
          resource.key,
          {
            integration: resource.integration.slug,
            product: resource.product.slug,
            installationId: resource.installationId,
            plan: resource.plan,
            projects: resource.projects,
            enabled: true,
            metadata: resource.journalMetadata,
          },
        ])
      ),
    }));
  return run.withLock(async () => {
    let stage = 'repository';
    try {
      run.state = (await RunJournal.load(directory, run.state.id)).state;
      // Another process may have advanced the run between the checks above
      // and taking the lock.
      if (run.state.repo !== repo || run.state.configHash !== configHash)
        throw new TemplateError(
          'run_mismatch',
          'Resume with the original repository and deployment config.'
        );
      assertNoUnreconciledMutation(run.state, config);
      for (const project of projects) {
        const recorded = run.state.projectNames?.[project.templateName];
        if (
          isProjectFrozen(run.state, project.templateName) &&
          recorded &&
          recorded !== project.name
        )
          throw new TemplateError(
            'run_mismatch',
            `Project ${remoteText(recorded)} was already created by this run. Resume with its recorded name.`,
            true,
            { project: recorded, templateProject: project.templateName }
          );
      }
      run.reconciliation = config.reconcile;
      const renamed = projects.filter(
        project =>
          !isProjectFrozen(run.state, project.templateName) &&
          run.state.projectNames?.[project.templateName] !== project.name
      );
      if (renamed.length) {
        run.state.projectNames = {
          ...run.state.projectNames,
          ...Object.fromEntries(
            renamed.map(project => [project.templateName, project.name])
          ),
        };
        await run.save();
      }
      stage = 'connector-setup';
      const connectors = await completeConnectorSetup(
        client,
        run,
        connectorPlans,
        team
      );
      for (const connector of connectors) env[connector.env] = connector.uid;
      stage = 'repository';
      const repository = await runTemplateStep(
        client,
        run,
        'GitHub repository',
        { pending: 'Creating', completed: 'Created' },
        'repository',
        () => createGithubRepository(client, repo!, isPublic),
        async receipt => {
          const existing = await getRepo(client, repo!);
          if (
            String(existing.id) !== receipt.id ||
            existing.private === isPublic
          )
            throw new TemplateError(
              'repository_mismatch',
              'The recorded repository changed.'
            );
        }
      );
      stage = 'source';
      const copy = await runTemplateStep(
        client,
        run,
        'template source',
        { pending: 'Copying', completed: 'Copied' },
        'source',
        async markApplied => {
          await client.fetch('/v1/integrations/push-to-repo', {
            ...templateMutationOptions(),
            method: 'POST',
            body: { type: 'github', source: source.url, repo, branch: 'main' },
          });
          markApplied();
          const copied = await getRepo(client, repo!, 'main');
          if (!copied.sha)
            throw new TemplateError(
              'copy_unverified',
              'Failed to verify the copied commit.'
            );
          return { sha: copied.sha };
        },
        async receipt => {
          const existing = await getRepo(client, repo!, String(receipt.sha));
          if (
            String(existing.id) !== repository.id ||
            existing.sha !== receipt.sha
          )
            throw new TemplateError(
              'source_changed',
              'The recorded destination commit could not be verified.'
            );
        }
      );
      stage = 'projects';
      const projectIds: Record<string, string> = {};
      for (const project of projects) {
        const receipt = await runTemplateStep(
          client,
          run,
          `project ${project.name}`,
          { pending: 'Creating', completed: 'Created' },
          `project:${project.templateName}`,
          async () => {
            const created = projectSchema.parse(
              await client.fetch('/v11/projects', {
                ...templateMutationOptions(),
                method: 'POST',
                body: {
                  name: project.name,
                  rootDirectory: project.rootDirectory || null,
                  ...(project.buildCommand !== undefined
                    ? { buildCommand: project.buildCommand }
                    : {}),
                  ...(project.installCommand !== undefined
                    ? { installCommand: project.installCommand }
                    : {}),
                  gitRepository: { type: 'github', repo, sourceless: true },
                  environmentVariables: Object.entries(env).map(
                    ([key, value]) => ({
                      key,
                      value,
                      type: 'encrypted',
                      target: [environmentTarget(production)],
                    })
                  ),
                },
              })
            );
            trackCreatedId(client, 'project', created.id);
            return { id: created.id, name: created.name };
          },
          async receipt => {
            const existing = projectSchema.parse(
              await getProjectByNameOrId(client, String(receipt.id))
            );
            if (
              existing.accountId !== team.id ||
              existing.name !== project.name ||
              String(existing.link?.repoId) !== repository.id ||
              (existing.rootDirectory ?? '') !== project.rootDirectory
            )
              throw new TemplateError(
                'project_changed',
                'A recorded project no longer matches this run.'
              );
          }
        );
        projectIds[project.templateName] = String(receipt.id);
      }
      stage = 'resources';
      for (const resource of resources) {
        const receipt = await runTemplateStep(
          client,
          run,
          resource.kind === 'blob'
            ? `Blob store ${resource.name}`
            : `Marketplace resource ${resource.integration.slug}/${resource.product.slug}`,
          resource.existingId
            ? { pending: 'Reusing', completed: 'Reused' }
            : { pending: 'Creating', completed: 'Created' },
          `resource:${resource.key}`,
          async () => {
            if (resource.existingId) return { id: resource.existingId };
            if (resource.kind === 'blob') {
              const created = await createBlobStore(
                client,
                {
                  name: resource.name,
                  region: resource.region,
                  access: resource.access,
                },
                team.id,
                templateMutationOptions()
              );
              trackCreatedId(client, 'blob-store', created.id);
              return { id: created.id };
            }
            const created = await autoProvisionResource(
              client,
              resource.integration.slug,
              resource.product.slug,
              `${repo!.split('/')[1]}-${resource.key}`,
              resource.metadata,
              {},
              resource.plan,
              resource.installationId,
              undefined,
              templateMutationOptions()
            );
            if (created.kind !== 'provisioned')
              throw new TemplateError(
                'integration_setup_required',
                'The provider requires additional setup. Complete it before resuming.',
                true
              );
            if (!('resource' in created))
              throw new TemplateError(
                'resource_unverified',
                'Resource provisioning returned no receipt. Inspect the resource before resuming.',
                true
              );
            trackCreatedId(client, 'integration-resource', created.resource.id);
            return { id: created.resource.id };
          },
          async receipt => {
            if (resource.kind === 'blob') {
              await verifyBlob(client, String(receipt.id), resource.access);
              return;
            }
            const existing = await getResource(client, String(receipt.id));
            if (
              existing.product?.slug !== resource.product.slug ||
              existing.product?.integrationConfigurationId !==
                resource.installationId
            )
              throw new TemplateError(
                'resource_changed',
                'A recorded Marketplace resource no longer matches this run.'
              );
          }
        );
        for (const name of resource.projects) {
          const id = projectIds[name];
          await runTemplateStep(
            client,
            run,
            `${resource.kind === 'blob' ? 'Blob store' : 'Marketplace resource'} ${resource.key} to project ${projects.find(project => project.templateName === name)!.name}`,
            { pending: 'Connecting', completed: 'Connected' },
            `connection:${resource.key}:${name}`,
            async () => {
              await connectResourceToProject(
                client,
                id,
                String(receipt.id),
                [environmentTarget(production)],
                {
                  ...templateMutationOptions(),
                  accountId: team.id,
                  envVarPrefix: resource.envVarPrefix,
                }
              );
              return { id, resourceId: receipt.id };
            },
            async () => {
              const response = z
                .object({
                  connections: z.array(
                    z.object({
                      projectId: z.string(),
                      envVarEnvironments: z.array(z.string()),
                      envVarPrefix: z.string().nullable(),
                    })
                  ),
                })
                .parse(
                  await client.fetch(
                    `/v1/storage/stores/${encodeURIComponent(String(receipt.id))}/connections`
                  )
                );
              if (
                !response.connections.some(
                  connection =>
                    connection.projectId === id &&
                    connection.envVarEnvironments.includes(
                      environmentTarget(production)
                    ) &&
                    (connection.envVarPrefix ?? '') ===
                      (resource.envVarPrefix ??
                        (resource.kind === 'blob'
                          ? DEFAULT_BLOB_ENV_PREFIX
                          : ''))
                )
              )
                throw new TemplateError(
                  'connection_changed',
                  'A resource connection was removed or changed.'
                );
            }
          );
        }
      }
      stage = 'connectors';
      await configureConnectors(
        client,
        run,
        connectors,
        projectIds,
        production
      );
      for (const project of projects) {
        const keys = await withTemplateStage(
          client,
          `Checking environment for ${project.name}…`,
          () =>
            projectEnvironmentKeys(
              client,
              projectIds[project.templateName],
              production
            )
        );
        const missing = [
          ...new Set([
            ...template.manifest.requiredEnv,
            ...connectors.map(connector => connector.env),
            ...blobs
              .filter(blob => blob.projects.includes(project.templateName))
              .map(blob => blobTokenEnvKey(blob.envVarPrefix)),
          ]),
        ].filter(key => !keys.has(key));
        if (missing.length)
          throw new TemplateError(
            'environment_incomplete',
            'Resource connections did not supply all required environment variables. Add them with vercel env add, then resume this run.',
            true,
            { projectId: projectIds[project.templateName], keys: missing }
          );
      }
      stage = 'microfrontends';
      if (template.manifest.microfrontends) {
        await runTemplateStep(
          client,
          run,
          'microfrontend group',
          { pending: 'Configuring', completed: 'Configured' },
          'microfrontends',
          async () => {
            if (!microfrontends)
              throw new TemplateError(
                'invalid_microfrontends',
                'Missing microfrontends configuration.'
              );
            const body = {
              groupName: repo!.split('/')[1],
              defaultApp: {
                projectId: projectIds[microfrontends.defaultProject],
                defaultRoute: '/',
              },
              otherApplications: projects
                .filter(
                  project =>
                    project.templateName !== microfrontends.defaultProject
                )
                .map(project => ({
                  projectId: projectIds[project.templateName],
                  defaultRoute: microfrontends.routes[project.templateName],
                })),
            };
            const result = z
              .object({ newMicrofrontendsGroup: z.object({ id: z.string() }) })
              .parse(
                await client.fetch('/v1/microfrontends/group', {
                  ...templateMutationOptions(),
                  method: 'POST',
                  body,
                })
              );
            trackCreatedId(
              client,
              'microfrontends-group',
              result.newMicrofrontendsGroup.id
            );
            return { id: result.newMicrofrontendsGroup.id };
          },
          async receipt => {
            const groups = await fetchMicrofrontendsGroups(client, team.id);
            const existing = groups.groups.find(
              group => group.group.id === receipt.id
            );
            if (
              !existing ||
              existing.projects.length !== projects.length ||
              existing.projects.some(
                project => !Object.values(projectIds).includes(project.id)
              )
            )
              throw new TemplateError(
                'group_changed',
                'The recorded microfrontends group changed.'
              );
          }
        );
      }
      stage = 'deployments';
      const deployments: Array<{ project: string; id: string; url?: string }> =
        [];
      for (const project of projects) {
        // The create or verify response already carries the environment.
        let deployed: z.infer<typeof deploymentSchema> | undefined;
        const receipt = await runTemplateStep(
          client,
          run,
          `deployment for ${project.name}`,
          { pending: 'Starting', completed: 'Started' },
          `deployment:${project.templateName}`,
          async () => {
            const created = deploymentSchema.parse(
              await client.fetch(
                '/v13/deployments?skipAutoDetectionConfirmation=1',
                {
                  ...templateMutationOptions(),
                  method: 'POST',
                  body: {
                    name: project.name,
                    project: projectIds[project.templateName],
                    ...(production ? { target: 'production' } : {}),
                    gitSource: {
                      type: 'github',
                      repoId: String(repository.id),
                      ref: 'main',
                      sha: String(copy.sha),
                    },
                    meta: {
                      templateId: template.id,
                      templateRunId: run.state.id,
                    },
                  },
                }
              )
            );
            trackCreatedId(client, 'deployment', created.id);
            deployed = created;
            return {
              id: created.id,
              ...(created.url ? { url: created.url } : {}),
            };
          },
          async receipt => {
            const existing = deploymentSchema.parse(
              await client.fetch(
                `/v13/deployments/${encodeURIComponent(String(receipt.id))}`
              )
            );
            if (existing.projectId !== projectIds[project.templateName])
              throw new TemplateError(
                'deployment_changed',
                'A recorded deployment belongs to another project.'
              );
            deployed = existing;
          }
        );
        deployed ??= deploymentSchema.parse(
          await client.fetch(
            `/v13/deployments/${encodeURIComponent(String(receipt.id))}`
          )
        );
        assertDeploymentEnvironment(deployed, production, run.state.id);
        deployments.push({
          project: project.name,
          id: String(receipt.id),
          url: typeof receipt.url === 'string' ? receipt.url : undefined,
        });
      }
      const deadline = Date.now() + 10 * 60_000;
      const outcomes = [];
      for (const deployment of deployments) {
        const state = await withTemplateStage(
          client,
          `Waiting for deployment of ${deployment.project}…`,
          async () => {
            let state;
            let complete = false;
            do {
              state = deploymentSchema.parse(
                await client.fetch(
                  `/v13/deployments/${encodeURIComponent(deployment.id)}`
                )
              );
              assertDeploymentEnvironment(state, production, run.state.id);
              complete = ['READY', 'ERROR', 'CANCELED'].includes(
                state.readyState ?? state.status ?? ''
              );
              if (complete) break;
              if (Date.now() >= deadline)
                throw new TemplateError(
                  'timeout',
                  'Deployments are still running. Resume to continue waiting.',
                  true,
                  { deployments }
                );
              await sleep(2000);
            } while (!complete);
            return state;
          }
        );
        reportTemplateProgress(
          client,
          (state.readyState ?? state.status) === 'READY'
            ? `Deployed project ${deployment.project}`
            : `Deployment ${(state.readyState ?? state.status ?? 'failed').toLowerCase()} for ${deployment.project}`
        );
        outcomes.push({
          ...deployment,
          state: state.readyState ?? state.status,
          url: state.url ?? deployment.url,
        });
      }
      if (outcomes.some(outcome => outcome.state !== 'READY'))
        throw new TemplateError(
          'deployment_failed',
          'One or more template projects failed to deploy. Inspect their deployment logs.',
          false,
          { deployments: outcomes }
        );
      return {
        runId: run.state.id,
        repository: `https://github.com/${repo}`,
        // A resumed run keeps the environment it started with.
        target: production ? ('production' as const) : ('preview' as const),
        projects: projectIds,
        resources: Object.fromEntries(
          Object.entries(run.state.receipts).filter(([key]) =>
            key.startsWith('resource:')
          )
        ),
        connectors: Object.fromEntries(
          connectors.map(connector => [
            connector.key,
            { id: connector.id, uid: connector.uid },
          ])
        ),
        deployments: outcomes,
      };
    } catch (error) {
      if (error instanceof TemplateError) {
        error.data = {
          ...error.data,
          stage,
          runId: run.state.id,
          teamId: run.state.teamId,
          receipts: run.state.receipts,
          ...(run.state.pending ? { pending: run.state.pending } : {}),
        };
        throw error;
      }
      throw new TemplateError(
        'deployment_failed',
        'Failed to complete the template deployment. Inspect the recorded run before retrying.',
        false,
        {
          stage,
          runId: run.state.id,
          teamId: run.state.teamId,
          receipts: run.state.receipts,
          pending: run.state.pending,
          diagnostic: safeDiagnostic(error),
        }
      );
    }
  });
}

function assertDeploymentEnvironment(
  deployment: z.infer<typeof deploymentSchema>,
  production: boolean,
  runId: string
) {
  const expected = environmentTarget(production);
  const actual =
    deployment.customEnvironmentId ??
    (!deployment.target || deployment.target === 'staging'
      ? 'preview'
      : deployment.target);
  if (actual !== expected)
    throw new TemplateError(
      'deployment_environment_mismatch',
      'The deployment environment does not match its configured inputs. Inspect the recorded deployment and its environment settings before continuing.',
      true,
      {
        runId,
        deploymentId: deployment.id,
        expectedEnvironment: expected,
        actualEnvironment: actual,
      }
    );
}

async function projectEnvironmentKeys(
  client: Client,
  projectId: string,
  production: boolean
) {
  const response = z
    .object({
      envs: z.array(
        z.object({
          key: z.string(),
          target: z.union([z.string(), z.array(z.string())]).optional(),
        })
      ),
    })
    .parse(
      await client.fetch(`/v10/projects/${encodeURIComponent(projectId)}/env`)
    );
  return new Set(
    response.envs
      .filter(variable =>
        (Array.isArray(variable.target)
          ? variable.target
          : [variable.target]
        ).includes(environmentTarget(production))
      )
      .map(variable => variable.key)
  );
}

function isProjectFrozen(state: Journal, templateName: string) {
  return Boolean(
    state.receipts[`project:${templateName}`] ||
      state.pending === `project:${templateName}`
  );
}

function assertNoUnreconciledMutation(
  state: Journal,
  config: DeploymentConfig
) {
  if (state.pending && config.reconcile?.operation !== state.pending)
    throw new TemplateError(
      'unknown_outcome',
      'A previous mutation may still be running. Inspect it and supply its reconciliation receipt in the config before resuming.',
      true,
      { runId: state.id, operation: state.pending }
    );
}

/** JSON with object keys sorted, so key order in the config file never matters. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0
          )
        )
      : item
  );
}

function deploymentConfigHash(config: DeploymentConfig, version?: 2 | 3) {
  let selected: Record<string, unknown> = { ...config, reconcile: undefined };
  if (version === 2 || version === 3) {
    // Values and their file/environment references can be supplied again for
    // unfinished steps. Resource bindings and provisioning choices stay fixed.
    selected = {
      ...selected,
      env: Object.fromEntries(
        Object.entries(config.env).filter(
          ([, reference]) => 'resource' in reference
        )
      ),
      resources: Object.fromEntries(
        Object.entries(config.resources).flatMap(
          ([key, { metadata: _metadata, ...selection }]) =>
            Object.keys(selection).length ? [[key, selection]] : []
        )
      ),
      connectors: Object.fromEntries(
        Object.entries(config.connectors).flatMap(
          ([key, { credentials: _credentials, ...selection }]) =>
            Object.keys(selection).length ? [[key, selection]] : []
        )
      ),
    };
  }
  if (version === 3) {
    // Project names are checked against the run's receipts instead, so a
    // project the API rejected can be renamed before resuming.
    const { projects: _projects, ...rest } = selected;
    return createHash('sha256').update(canonicalJson(rest)).digest('hex');
  }
  return createHash('sha256').update(JSON.stringify(selected)).digest('hex');
}
