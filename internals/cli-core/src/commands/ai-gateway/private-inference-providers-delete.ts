import plural from 'pluralize';
import type Client from '../../util/client';
import output from '../../output-manager';
import { requireApproval } from '../../util/approval';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { isAPIError } from '../../util/errors-ts';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { withWarnings } from '../../util/renamed-option';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  deletePrivateModel,
  deletePrivateProvider,
  gatewayModelId,
  getPrivateProvider,
  listPrivateModels,
} from '../../util/ai-gateway/private-inference';
import {
  deleteFailure,
  printDeleted,
  reportReadFailure,
} from '../../util/ai-gateway/private-inference-delete';
import { readSlugArgument } from '../../util/ai-gateway/private-inference-inspect';
import {
  type Failure,
  parseLeafArguments,
  privateInferenceStep,
  reportFailure,
  teamName,
} from '../../util/ai-gateway/private-inference-output';
import { AiGatewayPrivateInferenceProvidersDeleteTelemetryClient } from '../../util/telemetry/commands/ai-gateway/private-inference-providers-delete';
import { privateInferenceProvidersDeleteSubcommand } from './command';

export default function providersDelete(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => deleteProvider(client, argv, true))
    : deleteProvider(client, argv, false);
}

async function deleteProvider(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayPrivateInferenceProvidersDeleteTelemetryClient(
    { opts: { store: client.telemetryEventStore } }
  );
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    privateInferenceProvidersDeleteSubcommand.options
  );
  if (typeof parsed === 'number') {
    return parsed;
  }
  const { args, flags } = parsed;
  telemetry.trackCliArgumentSlug(args[0]);
  telemetry.trackCliFlagWithModels(flags['--with-models']);
  telemetry.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetry.trackCliFlagYes(flags['--yes']);
  telemetry.trackCliFlagJson(flags['--json']);

  const slug = readSlugArgument(client, json, args, {
    path: ['providers', 'delete'],
    noun: 'private provider',
  });
  if (typeof slug === 'number') {
    return slug;
  }
  if (!(await ensureTeam(client))) {
    return 1;
  }
  const team = await teamName(client);
  let models: string[];
  try {
    await getPrivateProvider(client, slug);
    models = await modelsUsing(client, slug);
  } catch (err) {
    return reportReadFailure(client, json, err, 'private provider', slug, team);
  }
  if (models.length > 0 && !flags['--with-models']) {
    return reportFailure(client, json, inUse(client, json, slug, models));
  }

  const approval = await requireApproval(
    client,
    privateInferenceProvidersDeleteSubcommand.consequence,
    {
      kind: 'delete',
      noun: 'private provider',
      label: 'Private Provider',
      target: slug,
      team,
      effects: [
        `Deletes the private provider ${slug}.`,
        ...models.map(
          model =>
            `Deletes the private model ${model} (${gatewayModelId(model)}).`
        ),
        ...(models.length > 0
          ? [
              `Requests to ${models.length > 1 ? 'those models' : 'that model'} will fail.`,
            ]
          : []),
        'This cannot be undone.',
      ],
    },
    flags
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  // One at a time and never retried: a failure stops before the provider.
  const deleted: string[] = [];
  const stop = (failure: Failure) =>
    reportFailure(
      client,
      json,
      deleted.length === 0
        ? failure
        : partial(client, json, slug, models, deleted, failure)
    );
  for (const model of models) {
    if (!client.nonInteractive) {
      output.spinner(`Deleting private model ${model}…`);
    }
    try {
      await deletePrivateModel(client, model);
    } catch (err) {
      // A model deleted since the list is gone, as asked.
      if (!isAPIError(err) || err.status !== 404) {
        return stop(deleteFailure(client, err, 'private model', model, team));
      }
    }
    deleted.push(model);
  }
  if (!client.nonInteractive) {
    output.spinner(`Deleting private provider ${slug}…`);
  }
  try {
    await deletePrivateProvider(client, slug);
  } catch (err) {
    if (!isAPIError(err) || err.code !== 'private_provider_in_use') {
      return stop(deleteFailure(client, err, 'private provider', slug, team));
    }
    // The API's own check catches a model created since the list.
    const using = await modelsUsing(client, slug).catch(() => []);
    return stop(inUse(client, json, slug, using));
  }

  const list = privateInferenceStep(
    client,
    ['providers', 'list'],
    'List the remaining private providers'
  );
  if (json) {
    const result = {
      outcome: 'deleted',
      privateProvider: { providerSlug: slug },
      privateModels: deleted.map(privateModelSlug => ({ privateModelSlug })),
      next: [list],
    };
    return writeJsonResult(client, withWarnings(result, approval.warnings));
  }
  const rows: Array<[string, string]> = [['Models', listSlugs(deleted)]];
  printDeleted(client, slug, deleted.length > 0 ? rows : [], list);
  return 0;
}

/** Up to five slugs, then how many more. */
function listSlugs(slugs: string[]): string {
  const shown = slugs.slice(0, 5).join(', ');
  return slugs.length > 5 ? `${shown} and ${slugs.length - 5} more` : shown;
}

async function modelsUsing(client: Client, slug: string): Promise<string[]> {
  return (await listPrivateModels(client))
    .filter(model => model.privateProviderSlug === slug)
    .map(model => model.privateModelSlug);
}

function rerun(client: Client, json: boolean, slug: string, when: string) {
  return privateInferenceStep(
    client,
    [
      'providers',
      'delete',
      slug,
      '--with-models',
      '--confirm-name',
      slug,
      ...(json ? ['--json'] : []),
    ],
    `Only after a human approves, ${when}`
  );
}

function inUse(
  client: Client,
  json: boolean,
  slug: string,
  models: string[]
): Failure {
  const named = models.length > 0;
  const count = named
    ? plural('private model', models.length, true)
    : 'private models';
  return {
    reason: AGENT_REASON.CONFLICT,
    // Nothing changed: the delete waits on a person's approval of the models.
    status: AGENT_STATUS.ACTION_REQUIRED,
    userActionRequired: true,
    message: named
      ? `Can't delete private provider ${slug}. ${count} ${models.length === 1 ? 'uses' : 'use'} it.`
      : `Can't delete private provider ${slug}. Private models use it.`,
    detail: named ? [['Models', listSlugs(models)]] : undefined,
    data: {
      providerSlug: slug,
      ...(named && {
        privateModels: models.map(privateModelSlug => ({ privateModelSlug })),
      }),
    },
    next: [
      // Without the approval, the rerun shows requireApproval's preview.
      privateInferenceStep(
        client,
        [
          'providers',
          'delete',
          slug,
          '--with-models',
          ...(json ? ['--json'] : []),
        ],
        `Delete the provider and its ${count}, once a person approves`
      ),
      privateInferenceStep(
        client,
        ['models', 'list', '--provider', slug],
        'Or list the models, to delete or move each one first'
      ),
    ],
  };
}

/**
 * A stop after some models were deleted, with each one's outcome in the
 * error's data. The provider is kept.
 */
function partial(
  client: Client,
  json: boolean,
  slug: string,
  models: string[],
  deleted: string[],
  failure: Failure
): Failure {
  const unknown = failure.reason === AGENT_REASON.UNKNOWN_OUTCOME;
  const outcome = unknown ? 'unknown' : 'failed';
  const error = { reason: failure.reason, message: failure.message };
  const failedModel = models[deleted.length];
  const skipped = models.slice(deleted.length + 1);
  const detail: Array<[string, string]> = [
    ['Deleted', listSlugs(deleted)],
    [unknown ? 'Unknown' : 'Failed', failedModel ?? ''],
    ['Not Deleted', listSlugs(skipped)],
    ['Cause', unknown ? '' : failure.message],
  ];
  const kept =
    unknown && !failedModel
      ? `Can't confirm whether private provider ${slug} was deleted.`
      : `Private provider ${slug} wasn't deleted.`;
  return {
    reason: AGENT_REASON.PARTIAL_FAILURE,
    message: `Deleted ${deleted.length} of ${plural('private model', models.length, true)}.${failedModel ? ` 1 ${outcome}.` : ''} ${kept}`,
    detail: detail.filter(([, value]) => value),
    next: unknown
      ? failure.next
      : [rerun(client, json, slug, "delete the rest once that's fixed")],
    data: {
      privateProvider: {
        providerSlug: slug,
        ...(failedModel ? { outcome: 'skipped' } : { outcome, error }),
      },
      privateModels: models.map((privateModelSlug, index) =>
        index < deleted.length
          ? { privateModelSlug, outcome: 'deleted' }
          : index === deleted.length
            ? { privateModelSlug, outcome, error }
            : { privateModelSlug, outcome: 'skipped' }
      ),
    },
  };
}
