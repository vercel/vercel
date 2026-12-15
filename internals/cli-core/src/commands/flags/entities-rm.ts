import {
  runFlagsJsonMutation,
  isFlagsJsonOutput,
  writeFlagsJson,
} from '../../util/flags/output';
import chalk from 'chalk';
import plural from 'pluralize';
import { quoteArg } from '../../util/flags/quote-arg';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import type Client from '../../util/client';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { findEntity } from '../../util/flags/entity-input';
import {
  collectEntityUsage,
  loadEntityUsageSources,
} from '../../util/flags/entity-usage';
import {
  getFlagSettings,
  updateFlagSettings,
} from '../../util/flags/get-flags';
import output from '../../output-manager';
import { requireApproval } from '../../util/approval';
import { withWarnings } from '../../util/renamed-option';
import { entitiesRemoveSubcommand } from './command';
import { getProjectNameFromFlags } from './project';
import {
  entityAgentError,
  parseEntityArguments,
  isExitCodeResult,
  reportEntityInUse,
  reportEntityNotFound,
  resolveEntitiesProject,
  selectEntityKind,
} from './entities-common';

export default async function entitiesRm(
  client: Client,
  argv: string[]
): Promise<number> {
  return runFlagsJsonMutation(client, () => runEntitiesRm(client, argv));
}

async function runEntitiesRm(client: Client, argv: string[]): Promise<number> {
  const parsedArgs = parseEntityArguments(
    client,
    argv,
    entitiesRemoveSubcommand.options
  );

  const { args, flags } = parsedArgs;
  if (args.length > 1) {
    const message = 'Provide only one entity kind to delete.';
    entityAgentError(client, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message,
      next: [
        {
          command: 'flags entities delete <kind>',
          when: 'replace <kind> with the single entity kind to delete',
        },
      ],
    });
    if (!client.nonInteractive) {
      output.fatal(message);
    }
    return 2;
  }
  let kind: string | undefined = args[0];
  const projectName = getProjectNameFromFlags(flags);

  if (
    (client.nonInteractive ||
      isFlagsJsonOutput(client) ||
      !client.stdin.isTTY) &&
    !kind
  ) {
    await selectEntityKind(
      client,
      [],
      'delete',
      'flags entities delete <kind>'
    );
    return 2;
  }

  const context = await resolveEntitiesProject(client, projectName);
  if (isExitCodeResult(context)) {
    return context.exitCode;
  }

  const { project, org, projectSlugLink } = context;

  output.spinner('Fetching feature flag settings…');
  let settings = await getFlagSettings(client, project.id);
  let prompted = false;
  output.stopSpinner();

  if (!kind) {
    printAlignedLabel('Project', projectSlugLink);
    kind = await selectEntityKind(
      client,
      settings.entities,
      'delete',
      'flags entities delete <kind>'
    );
    prompted = true;
    if (!kind) {
      return 1;
    }
  }

  const entity = findEntity(settings.entities, kind);
  if (!entity) {
    reportEntityNotFound(client, kind, 'flags entities delete <kind>');
    return 1;
  }

  const approval = await requireApproval(
    client,
    entitiesRemoveSubcommand.consequence,
    {
      kind: 'delete',
      noun: 'entity',
      target: entity.kind,
      identifier: 'kind',
      effects: [
        `Deletes entity ${entity.kind} and its ${plural('attribute', entity.attributes.length, true)} from project ${org.slug}/${project.name}.`,
        'This cannot be undone.',
      ],
    },
    flags,
    {
      // What people and scripts got before: an `error` document with exit 1
      // without a terminal, and exit 0 when they answer no.
      legacy: { stopExitCode: 1, stopStatus: 'error', declineExitCode: 0 },
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }
  // The schema can change while a person reads the prompt, whichever options
  // were passed: an agent's `--yes` still asks on a terminal.
  if (approval.prompted) {
    prompted = true;
  }

  // Refresh after every prompt before replacing the full schema. Then check
  // references, including any added while the confirmation was open.
  if (prompted) {
    settings = await getFlagSettings(client, project.id);
    if (!findEntity(settings.entities, kind)) {
      reportEntityNotFound(client, kind, 'flags entities delete <kind>');
      return 1;
    }
  }

  output.spinner('Checking flags and segments for references…');
  const sources = await loadEntityUsageSources(client, project.id);
  output.stopSpinner();
  if (
    reportEntityInUse(client, {
      kind,
      usage: collectEntityUsage(sources, kind),
      retryCommand: `flags entities delete ${quoteArg(kind)}`,
    })
  ) {
    return 1;
  }

  output.spinner('Deleting entity…');
  await updateFlagSettings(client, project.id, {
    entities: settings.entities.filter(candidate => candidate.kind !== kind),
  });
  output.stopSpinner();

  if (
    writeFlagsJson(
      client,
      'entity',
      { kind: entity.kind },
      'deleted',
      withWarnings({}, approval.warnings)
    )
  )
    return 0;
  output.success(`Feature flag entity ${chalk.bold(entity.kind)} deleted`);

  return 0;
}
