import type { JSONObject } from '@vercel-internals/types';
import type Client from '../../util/client';
import { handleValidationError } from '../../util/command-validation';
import output from '../../output-manager';
import { analyzeSubcommand } from './command';
import { getExperimentAnalysis } from './api';
import {
  NOT_STARTED_HEALTH,
  assessExperimentAnalysis,
  buildExperimentNextCommands,
  printExperimentAnalysis,
  printExperimentNotStarted,
  printNextCommands,
} from './output';
import {
  fetchExperimentContext,
  isJson,
  jsonResult,
  parseSubcommand,
  printExperimentError,
  unitKeyFromBase,
  validateExperimentEnvironment,
  writeJson,
} from './utils';

export default async function runAnalyze(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(argv, analyzeSubcommand);
  if (!parsed) return 2;
  const environment = validateExperimentEnvironment(
    parsed.flags['--environment']
  );
  if (!environment.valid) {
    return handleValidationError(environment, isJson(parsed.flags), client);
  }
  const context = await fetchExperimentContext(
    client,
    parsed,
    'experiments analyze <experiment>'
  );
  if (typeof context === 'number') return context;
  const experiment = context.experiment;
  const metrics = experiment.metrics ?? {};
  if (Object.keys(metrics).length === 0) {
    output.error('This experiment has no metrics to analyze.');
    return 1;
  }
  const primaryMetric =
    typeof parsed.flags['--metric'] === 'string'
      ? parsed.flags['--metric']
      : experiment.primaryMetric;
  if (primaryMetric && !(primaryMetric in metrics)) {
    output.error(
      `Metric ${primaryMetric} isn't configured. Choose one of: ${Object.keys(metrics).join(', ')}.`
    );
    return 1;
  }
  const epoch = experiment.rampId
    ? experiment.epochs.find(item => item.rampId === experiment.rampId)
    : experiment.epochs.at(-1);
  if (!epoch) {
    // Without an epoch there is nothing to query. Like the dashboard, report
    // the experiment as not started instead of failing.
    const next = buildExperimentNextCommands(client, experiment);
    if (isJson(parsed.flags)) {
      writeJson(
        client,
        jsonResult(experiment, next, {
          analysis: null,
          assessment: {
            health: NOT_STARTED_HEALTH as unknown as JSONObject,
          },
        })
      );
    } else {
      printExperimentNotStarted(experiment);
      printNextCommands(next);
    }
    return 0;
  }

  const body: JSONObject = {
    metrics: metrics as unknown as JSONObject,
    ...(primaryMetric ? { primaryMetric } : {}),
    controlVariantId: experiment.controlVariantId,
    expectedVariantWeights: experiment.weights,
    excludeContaminated: parsed.flags['--exclude-contaminated'] === true,
    environment: environment.value,
    unitKey: unitKeyFromBase(experiment),
    rampId: epoch.rampId,
    from: new Date(epoch.startedAt).toISOString(),
    ...(epoch.endedAt ? { to: new Date(epoch.endedAt).toISOString() } : {}),
  };

  try {
    output.spinner('Analyzing experiment…');
    const analysis = await getExperimentAnalysis(
      client,
      context.link.project.id,
      experiment.id,
      body
    );
    output.stopSpinner();
    const next = buildExperimentNextCommands(client, experiment);
    const assessment = assessExperimentAnalysis(experiment, analysis);
    if (isJson(parsed.flags)) {
      writeJson(
        client,
        jsonResult(experiment, next, {
          environment: environment.value,
          analysis: analysis as unknown as JSONObject,
          assessment: assessment as unknown as JSONObject,
        })
      );
    } else {
      printExperimentAnalysis(experiment, analysis, environment.value);
      printNextCommands(next);
    }
    return 0;
  } catch (error) {
    output.stopSpinner();
    printExperimentError(client, error, isJson(parsed.flags));
    return 1;
  }
}
