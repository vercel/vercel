import { remoteText } from '../../util/output/remote-text';
import type Client from '../../util/client';
import output from '../../output-manager';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { parseArguments } from '../../util/get-args';
import getSubcommand from '../../util/get-subcommand';
import getInvalidSubcommand from '../../util/get-invalid-subcommand';
import { getCommandAliases } from '..';
import {
  jsonNextStep,
  startJsonOutput,
  writeJsonResult,
  writeJsonFailure,
  type JsonWarning,
} from '../../util/json-output';
import {
  AGENT_REASON,
  AGENT_STATUS,
  getExitCodeForReason,
} from '../../util/agent-output-constants';
import { FIRST_DEPLOYMENT_PRODUCTION_NOTICE } from '../../util/deploy/first-deployment-environment';
import type { JsonErrorPayload } from '../../util/observability/jsonl';
import { validateJsonOutput } from '../../util/output-format';
import { TemplatesTelemetryClient } from '../../util/telemetry/commands/templates';
import { templateResumeCommand } from './resume-command';
import { deployCommand, inspectCommand, searchCommand } from './command';
import { searchCatalog, getTemplate } from './catalog';
import { deployTemplate } from './deploy';
import { TemplateError, safeDiagnostic } from './errors';
import {
  formatDeployReceipt,
  formatTemplateDetail,
  formatTemplatesTable,
} from './format';
import { formatOption, jsonOption } from '../../util/arg-common';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { isPromptCanceledError } from '../../util/input/prompt-cancellation';
import { printNextSteps, type NextStep } from '../../util/output/next-steps';
import { relatedSearches } from '../../util/related-searches';

export default async function templates(client: Client): Promise<number> {
  let json = Boolean(client.jsonMode);
  const writeLine = (value: string) => client.stdout.write(`${value}\n`);
  const telemetry = new TemplatesTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  if (json) startJsonOutput(client);
  const warnings: JsonWarning[] = [];
  let resumeContext:
    | { identifier: string; flags: Record<string, unknown> }
    | undefined;
  try {
    let parent;
    try {
      parent = parseArguments(
        client.argv.slice(2),
        getFlagsSpecification([formatOption, jsonOption]),
        { permissive: true }
      );
    } catch {
      throw new TemplateError(
        'invalid_arguments',
        'Invalid templates command arguments. Use --help to see supported options.'
      );
    }
    const parentFormat = validateJsonOutput(parent.flags);
    json =
      json ||
      Boolean(parent.flags['--json']) ||
      (parentFormat.valid && parentFormat.jsonOutput);
    if (json && !client.jsonMode) startJsonOutput(client);
    const subcommands = {
      search: getCommandAliases(searchCommand),
      inspect: getCommandAliases(inspectCommand),
      deploy: getCommandAliases(deployCommand),
    };
    const { subcommand } = getSubcommand(parent.args.slice(1), subcommands);
    const command =
      subcommand === 'search'
        ? searchCommand
        : subcommand === 'inspect'
          ? inspectCommand
          : subcommand === 'deploy'
            ? deployCommand
            : undefined;
    if (!command)
      throw new TemplateError(
        'unknown_command',
        getInvalidSubcommand(subcommands)
      );
    // Reparse the complete argv strictly so unknown flags cannot disappear during routing.
    let parsed;
    try {
      parsed = parseArguments(
        client.argv.slice(2),
        getFlagsSpecification(command.options)
      );
    } catch {
      throw new TemplateError(
        'invalid_arguments',
        'Invalid templates command options. Use --help to see supported options.'
      );
    }
    const args = parsed.args.slice(2);
    const format = validateJsonOutput(parsed.flags);
    if (!format.valid)
      throw new TemplateError(
        'invalid_arguments',
        'Use --format json for machine-readable output.'
      );
    json = json || format.jsonOutput;
    if (json && !client.jsonMode) startJsonOutput(client);
    if (args.length !== 1 || !args[0]?.trim())
      throw new TemplateError(
        'invalid_arguments',
        `Provide exactly one ${subcommand === 'search' ? 'search query' : 'template slug or ID'}.`
      );
    if (subcommand === 'search') {
      telemetry.trackCliSubcommandSearch('search');
      telemetry.trackCliArgumentQuery(args[0]);
    } else if (subcommand === 'inspect') {
      telemetry.trackCliSubcommandInspect('inspect');
      telemetry.trackCliArgumentSlugOrId(args[0]);
    } else {
      telemetry.trackCliSubcommandDeploy('deploy');
      telemetry.trackCliArgumentSlugOrId(args[0]);
      resumeContext = { identifier: args[0], flags: parsed.flags };
    }
    telemetry.trackOptions(parsed.flags);
    let result;
    if (subcommand === 'search')
      result = await searchCatalog(args[0], parsed.flags);
    else if (subcommand === 'inspect')
      result = { template: await getTemplate(args[0]) };
    else result = await deployTemplate(client, args[0], parsed.flags);
    telemetry.trackOutcome('success');
    if ('templates' in result && result.warnings)
      warnings.push(...result.warnings);
    if (!json) for (const warning of warnings) output.warning(warning.message);
    if (json) {
      const document =
        'templates' in result
          ? { templates: result.templates, pagination: { next: result.next } }
          : 'template' in result
            ? result
            : { ...result, outcome: 'deployed' };
      if (subcommand === 'deploy' && !parsed.flags['--resume'])
        warnings.push({
          reason: AGENT_REASON.FIRST_DEPLOYMENT_PRODUCTION,
          message: FIRST_DEPLOYMENT_PRODUCTION_NOTICE,
        });
      return writeJsonResult(client, {
        ...document,
        ...(warnings.length ? { warnings } : {}),
      });
    } else if ('templates' in result) {
      // A piped stdout always gets the header row, even with no results.
      if (result.templates.length || !client.stdout.isTTY)
        writeLine(formatTemplatesTable(client, result.templates));
      if (!result.templates.length)
        output.print('  No templates match this search.\n');
      const steps: NextStep[] = [];
      if (result.next) {
        const filters = (['framework', 'type', 'limit'] as const).flatMap(
          key => {
            const value = parsed.flags[`--${key}`];
            if (value === undefined) return [];
            return [
              `--${key}`,
              key === 'limit'
                ? String(Math.min(Number(value), 100))
                : String(value),
            ];
          }
        );
        const nextPage = jsonNextStep(client, [
          'templates',
          'search',
          args[0],
          ...filters,
          '--next',
          result.next,
        ]);
        steps.push({ label: 'Next page', command: nextPage.command });
      }
      printNextSteps([
        ...steps,
        ...relatedSearches(client, 'templates', args[0]),
      ]);
    } else if ('template' in result) {
      writeLine(formatTemplateDetail(result.template).trimEnd());
    } else {
      writeLine(formatDeployReceipt(args[0], result).trimEnd());
    }
    return 0;
  } catch (error) {
    // Every templates prompt runs before this invocation changes anything.
    if (isPromptCanceledError(error)) {
      telemetry.trackOutcome('canceled');
      if (json)
        return writeJsonFailure(
          client,
          {
            status: AGENT_STATUS.ERROR,
            reason: 'canceled',
            message: 'Canceled. Nothing was changed.',
            userActionRequired: false,
            data: { remote: 'none' },
            ...(warnings.length ? { warnings } : {}),
          },
          130
        );
      output.print('  Canceled.\n');
      output.print('  Nothing was changed.\n');
      return 130;
    }
    const known = error instanceof TemplateError;
    const reason = known ? error.reason : AGENT_REASON.INTERNAL_ERROR;
    const message = known
      ? error.message
      : 'Failed to complete the templates command.';
    const diagnostic = known ? error.data.diagnostic : safeDiagnostic(error);
    if (diagnostic)
      output.debug(`Templates diagnostic: ${JSON.stringify(diagnostic)}`);
    telemetry.trackOutcome(reason);
    if (known && typeof error.data.stage === 'string')
      telemetry.trackStage(error.data.stage);
    const hasEffects =
      known &&
      Boolean(
        error.data.pending ||
          error.data.operation ||
          error.data.projectId ||
          error.data.deployments ||
          (error.data.receipts && Object.keys(error.data.receipts).length)
      );
    const resume =
      known && resumeContext
        ? templateResumeCommand(
            client,
            resumeContext.identifier,
            resumeContext.flags,
            error
          )
        : undefined;
    const payload: JsonErrorPayload = {
      status:
        known && error.actionRequired && !hasEffects
          ? AGENT_STATUS.ACTION_REQUIRED
          : AGENT_STATUS.ERROR,
      reason,
      message,
      userActionRequired: known && error.actionRequired,
      data: known ? error.data : { diagnostic },
      ...(resume ? { next: [resume] } : {}),
      ...(warnings.length ? { warnings } : {}),
    };
    const exitCode = getExitCodeForReason(reason);
    if (json) return writeJsonFailure(client, payload, exitCode);
    else {
      output.fatal(message);
      // Detail rows sit under the headline, indented like the error anatomy.
      const detail = (line: string) => output.print(`  ${line}\n`);
      if (known && error.data.runId)
        printAlignedLabel('Run', remoteText(String(error.data.runId)));
      if (known && error.data.lockFile)
        printAlignedLabel('Lock', remoteText(String(error.data.lockFile)));
      if (known && error.data.project)
        printAlignedLabel('Project', remoteText(String(error.data.project)));
      if (known && error.data.operation)
        detail(remoteText(`Pending operation: ${error.data.operation}`));
      else if (known && error.data.pending)
        detail(remoteText(`Pending operation: ${error.data.pending}`));
      if (known && Array.isArray(error.data.deployments)) {
        for (const deployment of error.data.deployments) {
          detail(
            remoteText(
              `${deployment.project}: ${deployment.state ?? 'pending'}${deployment.url ? ` https://${deployment.url}` : ''}`
            )
          );
        }
      }
      if (known && Array.isArray(error.data.candidates)) {
        for (const candidate of error.data.candidates) {
          const created = new Date(Number(candidate.createdAt));
          printAlignedLabel(
            'Candidate',
            remoteText(
              `${candidate.uid} (${candidate.id})${candidate.createdAt !== undefined && Number.isFinite(created.getTime()) ? `, created ${created.toISOString()}` : ''}`
            )
          );
        }
      }
      if (known && error.data.candidatesUnavailable)
        detail("Couldn't list this team's connectors to look for candidates.");
      if (
        known &&
        error.reason === 'unknown_outcome' &&
        typeof error.data.operation === 'string' &&
        error.data.operation.startsWith('connect-create:')
      ) {
        const operation = remoteText(error.data.operation);
        // Suggest only entries the CLI will accept for this outcome.
        if (typeof error.data.connectorId === 'string')
          detail(
            `Reconcile with: ${JSON.stringify({ reconcile: { operation, receipt: { id: remoteText(error.data.connectorId) } } })}`
          );
        else if (!error.data.inProgress) {
          if (
            Array.isArray(error.data.candidates) &&
            error.data.candidates.length
          )
            detail(
              `If a candidate belongs to this run: ${JSON.stringify({ reconcile: { operation, receipt: { id: '<ID>' } } })}`
            );
          detail(
            `If you checked that nothing was created: ${JSON.stringify({
              reconcile: {
                operation,
                nothingCreated: true,
                ...(typeof error.data.startedAt === 'number'
                  ? { startedAt: error.data.startedAt }
                  : {}),
              },
            })}`
          );
        }
      }
      if (known && error.data.keys)
        printAlignedLabel(
          'Missing values',
          remoteText(String(error.data.keys))
        );
      if (known && error.data.key)
        printAlignedLabel('Resource', remoteText(String(error.data.key)));
      if (known && error.data.reasons)
        detail(remoteText(String(error.data.reasons)));
      if (resume) output.print(`\n  ${resume.when}:\n    ${resume.command}\n`);
    }
    return exitCode;
  }
}
