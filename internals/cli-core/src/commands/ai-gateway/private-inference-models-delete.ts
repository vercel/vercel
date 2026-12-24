import type Client from '../../util/client';
import output from '../../output-manager';
import { requireApproval } from '../../util/approval';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { withWarnings } from '../../util/renamed-option';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  deletePrivateModel,
  gatewayModelId,
  getPrivateModel,
  PRIVATE_MODEL_PREFIX,
} from '../../util/ai-gateway/private-inference';
import {
  printDeleted,
  reportDeleteFailure,
  reportReadFailure,
} from '../../util/ai-gateway/private-inference-delete';
import { readSlugArgument } from '../../util/ai-gateway/private-inference-inspect';
import {
  parseLeafArguments,
  privateInferenceStep,
  teamName,
} from '../../util/ai-gateway/private-inference-output';
import { AiGatewayPrivateInferenceModelsDeleteTelemetryClient } from '../../util/telemetry/commands/ai-gateway/private-inference-models-delete';
import { privateInferenceModelsDeleteSubcommand } from './command';

export default function modelsDelete(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => deleteModel(client, argv, true))
    : deleteModel(client, argv, false);
}

async function deleteModel(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayPrivateInferenceModelsDeleteTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    privateInferenceModelsDeleteSubcommand.options
  );
  if (typeof parsed === 'number') {
    return parsed;
  }
  const { args, flags } = parsed;
  telemetry.trackCliArgumentSlug(args[0]);
  telemetry.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetry.trackCliFlagYes(flags['--yes']);
  telemetry.trackCliFlagJson(flags['--json']);

  const slug = readSlugArgument(client, json, args, {
    path: ['models', 'delete'],
    noun: 'private model',
    idPrefix: PRIVATE_MODEL_PREFIX,
  });
  if (typeof slug === 'number') {
    return slug;
  }
  if (!(await ensureTeam(client))) {
    return 1;
  }
  const team = await teamName(client);
  try {
    await getPrivateModel(client, slug);
  } catch (err) {
    return reportReadFailure(client, json, err, 'private model', slug, team);
  }

  const modelId = gatewayModelId(slug);
  const approval = await requireApproval(
    client,
    privateInferenceModelsDeleteSubcommand.consequence,
    {
      kind: 'delete',
      noun: 'private model',
      label: 'Private Model',
      target: slug,
      team,
      effects: [
        `Deletes the private model ${slug}.`,
        `Requests to ${modelId} will fail.`,
        'This cannot be undone.',
      ],
    },
    flags
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  if (!client.nonInteractive) {
    output.spinner(`Deleting private model ${slug}…`);
  }
  try {
    await deletePrivateModel(client, slug);
  } catch (err) {
    return reportDeleteFailure(client, json, err, 'private model', slug, team);
  }

  const list = privateInferenceStep(
    client,
    ['models', 'list'],
    'List the remaining private models'
  );
  if (json) {
    const privateModel = { privateModelSlug: slug, gatewayModelId: modelId };
    return writeJsonResult(
      client,
      withWarnings(
        { outcome: 'deleted', privateModel, next: [list] },
        approval.warnings
      )
    );
  }
  printDeleted(client, slug, [['Model ID', modelId]], list);
  return 0;
}
