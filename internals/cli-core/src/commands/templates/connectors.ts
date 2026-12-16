import { Separator } from '@inquirer/select';
import {
  withTemplateProgress,
  withTemplateStage,
  runTemplateStep,
  reportTemplateProgress,
} from './progress';
import { z } from 'zod';
import open from 'open';
import { setTimeout as sleep } from 'node:timers/promises';
import type { JSONObject } from '@vercel-internals/types';
import type Client from '../../util/client';
import output from '../../output-manager';
import { sanitizeForTerminal } from '../../util/connex/sanitize';
import { attachConnectorProject } from '../../util/connex/attach-project';
import {
  beginManagedConnector,
  createConnector,
} from '../../util/connex/create-connector';
import {
  awaitConnexResult,
  generateRequestCode,
  type ConnexResult,
} from '../../util/connex/request-code';
import {
  fetchConnexServiceInfo,
  resolveConnexConnectionMethod,
  collectTemplateParams,
  collectMethodCredentials,
  buildMethodGuidance,
  ConnexMethodError,
} from '../../util/connex/connection-methods';
import {
  findMatchingDestination,
  MAX_TRIGGER_DESTINATIONS,
  patchTriggerDestinations,
} from '../../util/connex/trigger-destinations';
import type { TemplateManifest } from './catalog-schema';
import type { DeploymentConfig } from './config';
import type { RunJournal } from './journal';
import { TemplateError } from './errors';
import { environmentTarget } from './names';
import { templateMutationOptions } from './platform';
import { trackCreatedId } from '../../util/telemetry/created-id';

const destinationSchema = z.object({
  projectId: z.string(),
  branch: z.string().optional(),
  customEnvironmentId: z.string().optional(),
  path: z.string().optional(),
});
const connectorSchema = z.object({
  id: z.string(),
  uid: z.string(),
  ownerId: z.string().optional(),
  type: z.string(),
  service: z.string().optional(),
  connectionMethod: z.string().optional(),
  knownStale: z.boolean().optional(),
  supportedSubjectTypes: z.array(z.string()).default(['app']),
  supportsTriggers: z.boolean().optional(),
  triggers: z.object({ enabled: z.boolean() }).optional(),
  triggerDestinations: z.array(destinationSchema).default([]),
});
type Connector = z.infer<typeof connectorSchema>;
type Requirement = NonNullable<TemplateManifest['connectors']>[number];
export type PreparedConnector = Requirement & { id: string; uid: string };
export type ConnectorPlan = Requirement & {
  id?: string;
  uid?: string;
  create?: { body: JSONObject; managed: boolean };
};

async function getConnector(client: Client, id: string) {
  return connectorSchema.parse(
    await client.fetch(`/v1/connect/connectors/${encodeURIComponent(id)}`)
  );
}

function setupRequired(requirement: Requirement, connectorId?: string) {
  return new TemplateError(
    'connect_setup_required',
    'Complete connector setup interactively with templates deploy, or select an authorized connector in the deployment config for unattended use. --yes does not grant provider consent.',
    true,
    {
      key: requirement.key,
      service: requirement.service ?? requirement.type,
      missingInputs: connectorId ? [] : [`connectors.${requirement.key}.id`],
      ...(connectorId
        ? { connectorId, action: 'authorize_connector' }
        : { action: 'select_connector' }),
    }
  );
}

function matches(connector: Connector, requirement: Requirement) {
  const service = requirement.service ?? requirement.type;
  return (
    (connector.service === service ||
      (!requirement.service && connector.type === requirement.type)) &&
    (!requirement.service || connector.type === requirement.type) &&
    (!requirement.method || connector.connectionMethod === requirement.method)
  );
}

function verifyIdentity(
  connector: Connector,
  requirement: Requirement,
  teamId: string
) {
  if (
    (connector.ownerId && connector.ownerId !== teamId) ||
    !matches(connector, requirement)
  )
    throw new TemplateError(
      'connector_mismatch',
      'The connector must belong to this team and match the template service and method.',
      true,
      { key: requirement.key }
    );
}

async function authorized(client: Client, connector: Connector) {
  if (connector.knownStale) return false;
  const subject = connector.supportedSubjectTypes.includes('app')
    ? { type: 'app' }
    : connector.supportedSubjectTypes.includes('user') &&
        client.authConfig.userId
      ? { type: 'user', id: client.authConfig.userId }
      : undefined;
  if (!subject) return false;
  try {
    const info = z
      .object({ token: z.object({ expiresAt: z.number() }) })
      .parse(
        await client.fetch(
          `/v1/connect/token-info/${encodeURIComponent(connector.id)}`,
          { method: 'POST', body: { subject } }
        )
      );
    return info.token.expiresAt > Date.now();
  } catch (error) {
    if (
      [400, 401, 403, 404, 422].includes(
        (error as { status?: number }).status ?? 0
      )
    )
      return false;
    throw new TemplateError(
      'connect_preflight_failed',
      'Failed to verify connector authorization. Retry before creating resources.'
    );
  }
}

function verifyCapacity(
  connector: Connector,
  requirement: Requirement,
  projectNames: string[],
  journal?: RunJournal
) {
  if (!requirement.triggers) return;
  if (connector.supportsTriggers === false)
    throw new TemplateError(
      'connect_triggers_unsupported',
      'The selected connection method does not support the triggers this template requires.',
      true,
      { key: requirement.key }
    );
  const additions = projectNames.filter(name => {
    const id = journal?.state.receipts[`project:${name}`]?.id;
    return (
      typeof id !== 'string' ||
      !findMatchingDestination(connector.triggerDestinations, {
        projectId: id,
        path: requirement.triggerPath,
      })
    );
  }).length;
  if (
    connector.triggerDestinations.length + additions >
    MAX_TRIGGER_DESTINATIONS
  )
    throw new TemplateError(
      'connect_trigger_limit',
      'The connector has insufficient trigger destination capacity. Select another connector or free capacity before deploying.',
      true,
      { key: requirement.key }
    );
}

const listedConnectorSchema = connectorSchema.extend({
  name: z.string().optional(),
  createdAt: z.number().optional(),
});

/** Every connector in the current team that can satisfy a requirement. */
async function listMatchingConnectors(
  client: Client,
  requirement: Requirement
) {
  const connectors: z.infer<typeof listedConnectorSchema>[] = [];
  let cursor: string | undefined;
  const visited = new Set<string>();
  do {
    const params = new URLSearchParams({
      service: requirement.service ?? requirement.type,
      limit: '100',
    });
    if (cursor) params.set('cursor', cursor);
    const page = z
      .object({
        clients: z.array(listedConnectorSchema),
        cursor: z.string().nullable().optional(),
        pagination: z.object({ next: z.string().nullable() }).optional(),
      })
      .parse(await client.fetch(`/v1/connect/connectors?${params}`));
    for (const connector of page.clients)
      if (matches(connector, requirement)) connectors.push(connector);
    cursor = page.pagination?.next ?? page.cursor ?? undefined;
    if (cursor && visited.has(cursor))
      throw new TemplateError(
        'connect_preflight_failed',
        'Failed to finish listing connectors.'
      );
    if (cursor) visited.add(cursor);
  } while (cursor);
  return connectors;
}

/** Candidates are suggestions only: names and times don't prove ownership. */
const CANDIDATE_CLOCK_SKEW_MS = 10 * 60_000;
const MAX_CANDIDATES = 10;

type Reconciliation = NonNullable<RunJournal['reconciliation']>;

/**
 * Settle a connector creation left pending without a receipt. Run it under
 * the run lock: it saves what it learns.
 *
 * Only the setup's own result, read with the verifier recorded before the
 * setup started, is trusted enough to adopt a connector automatically. A
 * missing connector may still be created by the original setup, or not be
 * listed yet, so nothing here retries creation. A retry needs the user's
 * `nothingCreated` for this exact attempt, and is refused when the setup's
 * result shows a connector or a setup still running.
 *
 * Returns a receipt to reconcile with, or undefined to continue with the
 * user's own reconcile entry.
 */
export async function settlePendingConnectorCreation(
  client: Client,
  run: RunJournal,
  reconcile?: Reconciliation
): Promise<{ operation: string; receipt: { id: string } } | undefined> {
  const operation = run.state.pending;
  if (!operation?.startsWith('connect-create:')) return undefined;
  // A receipt from the user, or a reconcile entry for another operation, goes
  // through the usual checks.
  if (reconcile && (reconcile.operation !== operation || reconcile.receipt))
    return undefined;
  const key = operation.slice('connect-create:'.length);
  const setup = run.state.connectorSetups?.[key];
  const unknown = (message: string, data: Record<string, unknown> = {}) =>
    new TemplateError('unknown_outcome', message, true, {
      runId: run.state.id,
      operation,
      remote: 'unknown',
      ...(setup ? { startedAt: setup.startedAt } : {}),
      ...data,
    });

  let clientId = setup?.clientId;
  let running = false;
  if (!clientId && setup?.verifier) {
    const verifier = setup.verifier;
    let result: ConnexResult | undefined;
    try {
      result = await withTemplateProgress(
        client,
        'Checking the earlier connection setup…',
        () =>
          client.fetch<ConnexResult>(
            `/v1/connect/result/${encodeURIComponent(verifier)}`,
            {
              redactUrl: true,
              retry: { retries: 0 },
              bailOn429: true,
              signal: AbortSignal.timeout(30_000),
            }
          )
      );
    } catch (error) {
      // Expired (404) or unreadable: the result can't settle it either way.
      output.debug(
        `Connect setup result unavailable: ${(error as { status?: number }).status ?? 'error'}`
      );
    }
    const found = result?.data?.clientId;
    if (typeof found === 'string') {
      // Check the connector before keeping it, so a mismatched one is never
      // adopted on a later resume.
      const requirement = run.state.template.manifest.connectors?.find(
        connector => connector.key === key
      );
      if (requirement)
        verifyIdentity(
          await getConnector(client, found),
          requirement,
          run.state.teamId
        );
      // Keep it: the result can expire before a later resume.
      clientId = found;
      run.state.connectorSetups = {
        ...run.state.connectorSetups,
        [key]: { ...setup, clientId },
      };
      await run.save();
    }
    running = result?.status === 'pending' || result?.status === 'partial';
  }

  if (reconcile?.nothingCreated) {
    if (setup && reconcile.startedAt !== setup.startedAt)
      throw unknown(
        `reconcile.nothingCreated must name the setup attempt it checked. Check the attempt started at ${new Date(setup.startedAt).toISOString()}, then set reconcile.startedAt to ${setup.startedAt}.`
      );
    if (clientId)
      throw unknown(
        'Connect created a connector for this setup, so it will not be created again. Set reconcile.receipt.id to its ID instead of nothingCreated.',
        { connectorId: clientId }
      );
    if (running)
      throw unknown(
        'The earlier connector setup is still in progress in the browser. Finish or cancel it there, then resume this run.',
        { inProgress: true }
      );
    return undefined;
  }
  if (clientId) return { operation, receipt: { id: clientId } };
  if (running)
    throw unknown(
      'The earlier connector setup is still in progress in the browser. Finish or cancel it there, then resume this run.',
      { inProgress: true }
    );

  const requirement = run.state.template.manifest.connectors?.find(
    connector => connector.key === key
  );
  let candidates:
    | Array<{ id: string; uid: string; name?: string; createdAt?: number }>
    | undefined;
  if (requirement) {
    try {
      const listed = await withTemplateProgress(
        client,
        'Looking for connections created by this run…',
        () => listMatchingConnectors(client, requirement)
      );
      candidates = listed
        // A connector without a creation time is kept rather than hidden.
        .filter(
          connector =>
            !setup ||
            connector.createdAt === undefined ||
            connector.createdAt >= setup.startedAt - CANDIDATE_CLOCK_SKEW_MS
        )
        .sort(
          (a, b) =>
            (b.createdAt ?? Number.NEGATIVE_INFINITY) -
            (a.createdAt ?? Number.NEGATIVE_INFINITY)
        )
        .slice(0, MAX_CANDIDATES)
        .map(({ id, uid, name, createdAt }) => ({ id, uid, name, createdAt }));
    } catch (error) {
      output.debug(
        `Could not list connector candidates: ${(error as { status?: number }).status ?? 'error'}`
      );
    }
  }
  const retry = setup
    ? `set reconcile.nothingCreated to true and reconcile.startedAt to ${setup.startedAt}`
    : 'set reconcile.nothingCreated to true';
  throw unknown(
    candidates
      ? `Can't confirm whether a connector was created. Connect may have created it after the CLI stopped waiting. If a listed candidate belongs to this run, set reconcile.receipt.id to its ID in the deployment config. If you checked that nothing was created, ${retry} instead, then resume this run interactively.`
      : `Can't confirm whether a connector was created, and the CLI couldn't list connectors to check. List this team's connectors, then set reconcile.receipt.id to the one this run created, or, if you checked that nothing was created, ${retry} and resume this run interactively.`,
    candidates ? { candidates } : { candidatesUnavailable: true }
  );
}

async function chooseExisting(client: Client, requirement: Requirement) {
  const choices: Array<{ name: string; value: string }> = [];
  const connectors = await withTemplateProgress(
    client,
    'Loading available connections…',
    () => listMatchingConnectors(client, requirement)
  );
  for (const connector of connectors)
    choices.push({
      name: sanitizeForTerminal(connector.uid),
      value: connector.id,
    });
  if (!choices.length) return undefined;
  const selected = await client.input.select({
    message: `Connection for ${requirement.service ?? requirement.type}:`,
    choices: [
      { name: 'Set up a new connection', value: '' },
      new Separator(),
      ...choices,
    ],
  });
  return selected || undefined;
}

export async function prepareConnectors(
  client: Client,
  teamId: string,
  manifest: TemplateManifest,
  config: DeploymentConfig,
  production: boolean,
  journal?: RunJournal,
  credentials: Record<string, Record<string, unknown>> = {},
  defaultNamePrefix?: string
): Promise<ConnectorPlan[]> {
  const result: ConnectorPlan[] = [];
  const seen = new Set<string>();
  const interactive = Boolean(client.stdin.isTTY) && !client.nonInteractive;
  for (const requirement of manifest.connectors ?? []) {
    if (requirement.triggers && !production)
      throw new TemplateError(
        'connect_production_required',
        'This template requires Connect triggers on Production. This run was configured for Preview. Inspect its recorded resources before starting a new Production run.',
        true,
        { key: requirement.key }
      );
    const input = config.connectors[requirement.key];
    const recorded =
      journal?.state.receipts[`connect-create:${requirement.key}`]?.id ??
      (config.reconcile?.operation === `connect-create:${requirement.key}`
        ? config.reconcile.receipt?.id
        : undefined);
    let id =
      input?.id ??
      journal?.state.connectorSelections?.[requirement.key]?.id ??
      (typeof recorded === 'string' ? recorded : undefined);
    if (!id && interactive) id = await chooseExisting(client, requirement);
    if (!id) {
      // Retrying a pending creation needs the browser. A config connector ID
      // would change the run's config, so point at reconciliation instead.
      if (
        !interactive &&
        journal?.state.pending === `connect-create:${requirement.key}`
      )
        throw new TemplateError(
          'connect_setup_required',
          "Setting up this connector again needs a browser. Resume this run interactively, or set reconcile.receipt.id to the connector's ID if it already exists.",
          true,
          {
            runId: journal.state.id,
            key: requirement.key,
            operation: journal.state.pending,
            interactiveResume: true,
          }
        );
      if (!interactive) throw setupRequired(requirement);
      const service = requirement.service ?? requirement.type;
      const info = await withTemplateProgress(
        client,
        'Loading connection setup…',
        () => fetchConnexServiceInfo(client, service)
      );
      if (!info)
        throw new TemplateError(
          'service_unavailable',
          'This service is not available from Connect for the selected team.',
          true,
          { service }
        );
      const methods = (info.connectionMethods ?? []).filter(
        method => !requirement.service || method.type.type === requirement.type
      );
      if (info.connectionMethods?.length && !methods.length)
        throw new TemplateError(
          'connect_method_unavailable',
          'No Connect method matches the connector type required by this template.',
          true,
          { key: requirement.key }
        );
      let selection;
      try {
        if (methods.length)
          selection = await resolveConnexConnectionMethod(client, {
            service,
            serviceName: info.name ?? service,
            methods,
            targets: info.targets,
            connectionMethodFlag: requirement.method ?? input?.method,
            targetFlag: input?.target,
            resolvedConnectionMethod: info.resolvedConnectionMethod,
            interactive: true,
            skipConfirm: true,
          });
        else if (requirement.method || input?.method || input?.target)
          throw new ConnexMethodError(
            'The requested connection method is unavailable.'
          );
        const managed =
          !selection ||
          (selection.method.create.managed === true &&
            !credentials[requirement.key]);
        const body: JSONObject = {
          service,
          name:
            input?.name ??
            `${defaultNamePrefix ?? manifest.projects[0]?.name ?? 'template'}-${requirement.key}`,
          triggers: { enabled: requirement.triggers === true },
        };
        if (selection) {
          body.connectionMethod = selection.method.connectionMethod;
          if (selection.target) body.target = selection.target;
          if (!managed) {
            if (!selection.method.create.manual)
              throw new ConnexMethodError(
                'This method does not accept manual credentials.'
              );
            body.params = await collectTemplateParams(
              client,
              selection.method,
              input?.params ?? {},
              true
            );
            body.data = (await collectMethodCredentials(
              client,
              selection.method,
              credentials[requirement.key],
              true,
              () => {
                for (const line of buildMethodGuidance(
                  selection!.method,
                  info.name ?? service
                ))
                  output.print(`  ${line}\n`);
              },
              true
            )) as JSONObject;
          }
        }
        result.push({ ...requirement, create: { body, managed } });
      } catch (error) {
        if (error instanceof ConnexMethodError)
          throw new TemplateError(
            'connect_setup_required',
            error.message,
            true,
            { key: requirement.key }
          );
        throw error;
      }
      continue;
    }
    const connector = await getConnector(client, id);
    verifyIdentity(connector, requirement, teamId);
    const saved = journal?.state.connectorSelections?.[requirement.key];
    if (saved && (saved.id !== connector.id || saved.uid !== connector.uid))
      throw new TemplateError(
        'connector_changed',
        'The recorded connector identity changed.',
        true
      );
    if (seen.has(connector.id))
      throw new TemplateError(
        'invalid_config',
        'Select a different connector for each Connect requirement.'
      );
    seen.add(connector.id);
    verifyCapacity(
      connector,
      requirement,
      manifest.projects.map(project => project.name),
      journal
    );
    if (
      !(await authorized(client, connector)) ||
      (requirement.triggers && !connector.triggers?.enabled)
    ) {
      if (!interactive) throw setupRequired(requirement, connector.id);
    }
    result.push({ ...requirement, id: connector.id, uid: connector.uid });
  }
  return result;
}

async function openSetup(url: string) {
  const parsed = new URL(url);
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    !['vercel.com', 'www.vercel.com', 'connect.vercel.com'].includes(
      parsed.hostname
    )
  )
    throw new TemplateError(
      'connect_setup_failed',
      'Connect returned an invalid setup URL.'
    );
  output.print(`  Complete connector setup in your browser: ${url}\n`);
  await open(url).catch(() => undefined);
}

export async function completeConnectorSetup(
  client: Client,
  run: RunJournal,
  plans: ConnectorPlan[],
  team: { id: string; slug: string }
): Promise<PreparedConnector[]> {
  const result: PreparedConnector[] = [];
  for (const plan of plans) {
    let id = plan.id;
    const operation = `connect-create:${plan.key}`;
    // The user checked that the pending creation left nothing behind.
    if (
      run.state.pending === operation &&
      run.reconciliation?.operation === operation &&
      run.reconciliation.nothingCreated
    ) {
      // Check again on the journal reloaded under this lock: another resume
      // may have found the connector since the check before preflight, and
      // the setup's result may now name one. Throws instead of retrying.
      await settlePendingConnectorCreation(client, run, run.reconciliation);
      delete run.state.pending;
      delete run.state.connectorSetups?.[plan.key];
      await run.save();
    }
    let code: ReturnType<typeof generateRequestCode> | undefined;
    if (
      plan.create &&
      !run.state.receipts[operation] &&
      run.state.pending === undefined
    ) {
      // Saved with the pending marker, before anything remote starts, so a
      // resume can find a connector Connect created after the CLI stopped
      // waiting.
      code = plan.create.managed ? generateRequestCode() : undefined;
      const name = plan.create.body.name;
      run.state.connectorSetups = {
        ...run.state.connectorSetups,
        [plan.key]: {
          ...(code ? { verifier: code.verifier } : {}),
          startedAt: Date.now(),
          ...(typeof name === 'string' ? { name } : {}),
        },
      };
    }
    if (
      plan.create ||
      run.state.receipts[operation] ||
      run.state.pending === operation
    ) {
      const receipt = await run
        .step(
          operation,
          async markApplied => {
            if (!plan.create)
              throw new TemplateError(
                'connect_setup_required',
                'Reconcile the pending connector creation before resuming.',
                true
              );
            let created;
            if (plan.create.managed) {
              const body = plan.create.body;
              const started = await withTemplateStage(
                client,
                'Starting connection setup…',
                () =>
                  beginManagedConnector(
                    client,
                    body,
                    templateMutationOptions(),
                    code
                  )
              );
              created = started.connector;
              if (started.browserUrl) {
                await openSetup(started.browserUrl);
                let ended: string | undefined;
                const completion = await withTemplateStage(
                  client,
                  'Waiting for connection setup in your browser…',
                  () =>
                    awaitConnexResult(client, started.verifier, {
                      returnOnCreated: true,
                      onEnd: outcome => {
                        ended = outcome;
                      },
                    })
                );
                // Polling can miss the moment Connect created the connector, so
                // even a cancel keeps this step pending. A resume checks for it.
                if (typeof completion?.clientId !== 'string')
                  throw new TemplateError(
                    'connect_setup_incomplete',
                    ended === 'canceled'
                      ? "Can't confirm whether a connector was created. Setup was canceled in the browser, but Connect may have created the connector first. Resume this run to check for it."
                      : "Can't confirm whether a connector was created. Setup did not finish. Resume this run to check for it.",
                    true,
                    { remote: 'unknown' }
                  );
                markApplied();
                created = { id: completion.clientId };
              }
            } else {
              const body = plan.create.body;
              created = await withTemplateStage(
                client,
                'Creating connection…',
                () => createConnector(client, body, templateMutationOptions())
              );
            }
            if (!created?.id)
              throw new TemplateError(
                'connect_setup_incomplete',
                'Connector creation returned no receipt.',
                true
              );
            trackCreatedId(client, 'connector', created.id);
            return { id: created.id };
          },
          async receipt => {
            verifyIdentity(
              await getConnector(client, String(receipt.id)),
              plan,
              team.id
            );
          }
        )
        .catch(async error => {
          // A rejected creation cleared its pending marker; its setup record
          // (and verifier) is no longer needed.
          if (
            run.state.pending !== operation &&
            !run.state.receipts[operation] &&
            run.state.connectorSetups?.[plan.key]
          ) {
            delete run.state.connectorSetups[plan.key];
            await run.save();
          }
          throw error;
        });
      id = String(receipt.id);
      if (run.state.connectorSetups) {
        delete run.state.connectorSetups[plan.key];
        if (!Object.keys(run.state.connectorSetups).length)
          delete run.state.connectorSetups;
      }
    }
    if (!id) throw setupRequired(plan);
    let connector = await withTemplateStage(
      client,
      'Checking connection…',
      () => getConnector(client, id!)
    );
    verifyIdentity(connector, plan, team.id);
    run.state.connectorSelections ??= {};
    run.state.connectorSelections[plan.key] = {
      id: connector.id,
      uid: connector.uid,
    };
    await run.save();
    let ready =
      (await authorized(client, connector)) &&
      (!plan.triggers || connector.triggers?.enabled === true);
    if (!ready) {
      if (!client.stdin.isTTY || client.nonInteractive)
        throw setupRequired(plan, connector.id);
      await openSetup(
        `https://vercel.com/${encodeURIComponent(team.slug)}/~/connect/${encodeURIComponent(id)}`
      );
      const deadline = Date.now() + 10 * 60_000;
      await withTemplateStage(
        client,
        'Waiting for connection authorization in your browser…',
        async () => {
          while (!ready && Date.now() < deadline) {
            await sleep(2000);
            connector = await getConnector(client, id);
            verifyIdentity(connector, plan, team.id);
            ready =
              (await authorized(client, connector)) &&
              (!plan.triggers || connector.triggers?.enabled === true);
          }
        }
      );
      if (!ready)
        throw new TemplateError(
          'connect_setup_incomplete',
          'Connector setup is still pending. Complete it in the browser and resume this run.',
          true,
          { connectorId: id }
        );
    }
    verifyCapacity(
      connector,
      plan,
      run.state.template.manifest.projects.map(project => project.name),
      run
    );
    reportTemplateProgress(client, `Connection ready: ${connector.uid}`);
    result.push({ ...plan, id: connector.id, uid: connector.uid });
  }
  return result;
}

export async function configureConnectors(
  client: Client,
  run: RunJournal,
  connectors: PreparedConnector[],
  projects: Record<string, string>,
  production: boolean
) {
  const target = environmentTarget(production);
  for (const connector of connectors) {
    for (const [name, projectId] of Object.entries(projects)) {
      const attachmentPath = `/v1/connect/connectors/${encodeURIComponent(connector.id)}/projects/${encodeURIComponent(projectId)}`;
      const verifyAttachment = async (receipt?: Record<string, unknown>) => {
        if (receipt && receipt.id !== connector.id)
          throw new TemplateError(
            'connector_changed',
            'The attachment receipt belongs to a different connector.',
            true
          );
        const link = z
          .object({ enabledEnvironments: z.array(z.string()) })
          .parse(await client.fetch(attachmentPath));
        if (!link.enabledEnvironments.includes(target))
          throw new TemplateError(
            'connector_changed',
            'A connector project attachment changed.',
            true
          );
      };
      await runTemplateStep(
        client,
        run,
        `connection ${connector.uid} for project ${run.state.projectNames?.[name] ?? name}`,
        { pending: 'Configuring', completed: 'Configured' },
        `connector:${connector.key}:${name}`,
        async markApplied => {
          await attachConnectorProject(
            client,
            connector.id,
            projectId,
            [target],
            templateMutationOptions()
          );
          markApplied();
          await verifyAttachment();
          return { id: connector.id };
        },
        verifyAttachment
      );
      if (!connector.triggers) continue;
      const destination = { projectId, path: connector.triggerPath };
      const verifyTrigger = async (receipt?: Record<string, unknown>) => {
        if (receipt && receipt.id !== connector.id)
          throw new TemplateError(
            'connector_changed',
            'The trigger receipt belongs to a different connector.',
            true
          );
        const current = await getConnector(client, connector.id);
        if (
          !current.triggers?.enabled ||
          !findMatchingDestination(current.triggerDestinations, destination)
        )
          throw new TemplateError(
            'connector_changed',
            'A connector trigger destination changed.',
            true
          );
      };
      let triggerDestinations: Connector['triggerDestinations'] = [];
      await runTemplateStep(
        client,
        run,
        `event triggers for ${connector.uid} on project ${run.state.projectNames?.[name] ?? name}`,
        { pending: 'Configuring', completed: 'Configured' },
        `trigger:${connector.key}:${name}`,
        async markApplied => {
          if (!findMatchingDestination(triggerDestinations, destination)) {
            await patchTriggerDestinations(
              client,
              connector.id,
              [...triggerDestinations, destination],
              templateMutationOptions()
            );
            markApplied();
          }
          await verifyTrigger();
          return { id: connector.id };
        },
        verifyTrigger,
        async () => {
          const current = await getConnector(client, connector.id);
          if (!current.triggers?.enabled)
            throw new TemplateError(
              'connect_setup_required',
              'Enable connector triggers before resuming.',
              true
            );
          if (
            !findMatchingDestination(
              current.triggerDestinations,
              destination
            ) &&
            current.triggerDestinations.length >= MAX_TRIGGER_DESTINATIONS
          )
            throw new TemplateError(
              'connect_trigger_limit',
              'The connector has no remaining trigger destinations.',
              true
            );
          triggerDestinations = current.triggerDestinations;
        }
      );
    }
  }
}
