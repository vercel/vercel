import plural from 'pluralize';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import output from '../../output-manager';
import { schemaSubcommand } from './command';
import { validateJsonOutput } from '../../util/output-format';
import {
  fetchCatalogMetricDetailOrExit,
  fetchMetricCatalogListOrExit,
  type MetricCatalogMetric,
} from './schema-api';
import { formatErrorJson, handleApiError } from './output';
import formatTable from '../../util/format-table';
import indent from '../../util/output/indent';
import type { MetricsTelemetryClient } from '../../util/telemetry/commands/metrics';
import getScope from '../../util/get-scope';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import { isAPIError, ProjectNotFound } from '../../util/errors-ts';
import type { MetricListItem } from './types';

export default async function schema(
  client: Client,
  telemetry: MetricsTelemetryClient
): Promise<number> {
  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(schemaSubcommand.options);
  try {
    parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification);
  } catch (err) {
    printError(err, client);
    return 2;
  }

  const flags = parsedArgs.flags;
  const positionalArgs = parsedArgs.args.slice(1);
  const positionalMetric =
    positionalArgs[0] === 'schema' ? positionalArgs[1] : positionalArgs[0];

  // Validate output format
  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const jsonOutput = formatResult.jsonOutput;

  const metric = positionalMetric;
  const rawProject = flags['--project'];
  const projectFlag = rawProject?.trim();

  telemetry.trackCliArgumentMetricId(metric);
  telemetry.trackCliOptionProject(projectFlag);
  telemetry.trackCliOptionFormat(flags['--format']);

  if (rawProject !== undefined && !projectFlag) {
    const message = 'Invalid --project value. Provide a project name or ID.';
    telemetry.trackCliError('INVALID_ARGUMENTS');
    if (jsonOutput) {
      client.stdout.write(formatErrorJson('INVALID_ARGUMENTS', message));
    } else {
      output.error(message);
    }
    return 2;
  }

  const { team } = await getScope(client);
  if (!team) {
    const message =
      'The metrics schema API request was not authorized. Run `vercel login` to authenticate and `vercel switch` to select a team, then try again.';
    if (jsonOutput) {
      client.stdout.write(formatErrorJson('SCHEMA_UNAUTHORIZED', message));
    } else {
      output.error(message);
    }
    return 1;
  }

  let projectId: string | undefined;
  let projectName: string | undefined;
  if (projectFlag) {
    let project;
    try {
      // The project name or ID is in the request path, which `--debug` would log.
      project = await getProjectByNameOrId(
        client,
        projectFlag,
        team.id,
        undefined,
        { redactUrl: true }
      );
    } catch (err: unknown) {
      if (isAPIError(err)) {
        telemetry.trackCliError(err.code ?? 'API_ERROR', err.status);
        return handleApiError(
          err,
          jsonOutput,
          client,
          {},
          { scope: team.slug }
        );
      }
      const message =
        err instanceof Error
          ? `Failed to resolve project "${projectFlag}": ${err.message}`
          : `Failed to resolve project "${projectFlag}": ${String(err)}`;
      telemetry.trackCliError('PROJECT_LOOKUP_FAILED');
      if (jsonOutput) {
        client.stdout.write(formatErrorJson('PROJECT_LOOKUP_FAILED', message));
      } else {
        output.error(message);
      }
      return 1;
    }
    if (project instanceof ProjectNotFound) {
      const message = `Project "${projectFlag}" was not found in team "${team.slug}".`;
      telemetry.trackCliError('PROJECT_NOT_FOUND');
      if (jsonOutput) {
        client.stdout.write(formatErrorJson('PROJECT_NOT_FOUND', message));
      } else {
        output.error(message);
      }
      return 1;
    }
    projectId = project.id;
    projectName = project.name;
  }

  if (metric) {
    const kind = metric.startsWith('vercel.') ? 'system' : 'custom';
    const detail = await fetchCatalogMetricDetailOrExit(
      client,
      team.id,
      jsonOutput,
      metric,
      kind,
      undefined,
      projectId,
      projectName
    );
    if (typeof detail === 'number') return detail;

    if (detail.length === 0) {
      const message =
        projectName && kind === 'custom'
          ? `No metrics match "${metric}" for project "${projectName}". Run \`vercel metrics schema\` to see available metrics.`
          : `No metrics match "${metric}". Run \`vercel metrics schema\` to see available metrics.`;
      if (jsonOutput) {
        client.stdout.write(formatErrorJson('METRIC_NOT_FOUND', message));
      } else {
        output.error(message);
      }
      return 1;
    }

    if (jsonOutput) {
      client.stdout.write(JSON.stringify(detail, null, 2));
      return 0;
    }

    output.log(`Metric: ${metric}`);
    const metricsTable = formatMetricsTable(detail);
    if (metricsTable) {
      output.print(metricsTable);
      output.print('\n');
    }

    return 0;
  }

  // Metric list
  const metricsOrExitCode = await fetchMetricCatalogListOrExit(
    client,
    team.id,
    jsonOutput,
    projectId,
    projectName
  );
  // The helper returns a numeric exit code when it already
  // handled the error output for us.
  if (typeof metricsOrExitCode === 'number') {
    return metricsOrExitCode;
  }

  if (jsonOutput) {
    client.stdout.write(JSON.stringify(metricsOrExitCode, null, 2));
  } else {
    output.log(`${plural('Metric', metricsOrExitCode.length, true)} found`);
    output.print(formatMetricListTable(metricsOrExitCode));
    output.print('\n');
  }

  return 0;
}

function formatMetricListTable(metrics: MetricListItem[]) {
  return indent(
    formatTable(
      ['Metric', 'Description'],
      ['l', 'l'],
      [{ rows: metrics.map(metric => [metric.id, metric.description]) }]
    ),
    1
  );
}

function formatMetricsTable(metrics: readonly MetricCatalogMetric[]) {
  if (metrics.length === 0) {
    return null;
  }
  const dimensionsByMetric = metrics.map(metric => metric.dimensions);
  const sharedDimensions = dimensionsByMetric[0]!.filter(dimension =>
    dimensionsByMetric.every(metricDimensions =>
      metricDimensions.includes(dimension)
    )
  );

  const rows = metrics.map(metric => {
    const extraDimensions = metric.dimensions
      .filter(dimension => !sharedDimensions.includes(dimension))
      .map(dimension => `+${dimension}`);

    const aggregations = metric.aggregations.join(', ');

    return {
      metric: metric.id,
      description: metric.description,
      unit: metric.unit,
      aggregations,
      extraDimensions,
    };
  });

  const hasExtraDimensions = rows.some(row => row.extraDimensions.length > 0);

  const tableHeaders = hasExtraDimensions
    ? ['Metric', 'Description', 'Unit', 'Aggregations', 'Dimensions']
    : ['Metric', 'Description', 'Unit', 'Aggregations'];
  const tableRows = rows.map(row =>
    hasExtraDimensions
      ? [
          row.metric,
          row.description,
          row.unit,
          row.aggregations,
          row.extraDimensions.join(', ') || '—',
        ]
      : [row.metric, row.description, row.unit, row.aggregations]
  );

  const sharedDimensionsLine =
    sharedDimensions.length > 0
      ? metrics.length === 1
        ? `Dimensions:\n  ${sharedDimensions.join(', ')}`
        : `Shared dimensions:\n  ${sharedDimensions.join(', ')}`
      : null;

  const table = indent(
    formatTable(
      tableHeaders,
      hasExtraDimensions ? ['l', 'l', 'l', 'l', 'l'] : ['l', 'l', 'l', 'l'],
      [{ rows: tableRows }]
    ),
    1
  );

  return [`\n${table}`, sharedDimensionsLine].filter(Boolean).join('\n\n');
}
