import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { canPrompt } from '../../util/can-prompt';
import {
  type Drain,
  type UpdateDrainBody,
  capabilitiesOf,
  getDrain,
  updateDrain,
} from '../../util/drains/api';
import { formatAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { updateSubcommand } from './command';
import { confirmOrFail } from './confirm';
import {
  describeDelivery,
  parseDeliveryOptions,
  resolveDelivery,
  withSecret,
} from './delivery';
import { printReceipt } from './format';
import {
  checkScopeOptions,
  inOptionOrder,
  type Issue,
  readEnvironments,
  readName,
  readSampleRate,
  readSecret,
  readSources,
  resolveProjectIds,
  toFilter,
  toSampling,
  splitList,
} from './input';
import {
  fail,
  handleApiError,
  inspectNext,
  parseSubcommand,
  printJson,
  printStdoutIdentifier,
  progress,
  readDrainId,
  redactDrain,
  usageError,
} from './shared';

const PATH = 'drains update';

const CHANGE_OPTIONS = updateSubcommand.options
  .filter(option => option.name !== 'json' && option.name !== 'yes')
  .map(option => `--${option.name}` as const);

export default async function update(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(client, argv, updateSubcommand.options, PATH);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  const id = readDrainId(client, json, args, PATH, 'update');
  if (typeof id === 'number') return id;

  if (!CHANGE_OPTIONS.some(option => flags[option] !== undefined)) {
    return fail(client, json, {
      reason: AGENT_REASON.MISSING_ARGUMENTS,
      message: "Can't update the drain without an option to change.",
      path: PATH,
      next: [{ command: 'update --help', when: 'See the options' }],
    });
  }
  const projects = splitList(flags['--project']);
  if (flags['--all'] && projects) {
    return usageError(client, json, "Can't use --all with --project.", PATH);
  }

  const issues: Issue[] = [];
  const name = readName(flags['--name'], issues);
  const changes = parseDeliveryOptions(flags, issues);
  const sources = readSources(
    flags['--source'] as string[] | undefined,
    issues
  );
  const environments = readEnvironments(
    flags['--environment'] as string[] | undefined,
    issues
  );
  const sampleRate = readSampleRate(flags['--sample-rate'], issues);
  if (projects?.length === 0) {
    issues.push({ field: 'project', message: 'Name at least one project.' });
  }
  if (issues.length) return invalidOptions(client, json, id, issues);

  // The checks below depend on the drain's current type and filter.
  progress(client, json, 'Fetching drain…');
  let current: Drain;
  try {
    current = await getDrain(client, id);
  } catch (err) {
    return handleApiError(client, json, err, {
      action: `update drain ${id}`,
      drainId: id,
    });
  }
  output.stopSpinner();

  const capabilities = capabilitiesOf(current.schemas);
  const delivery = resolveDelivery(changes, { update: current }, issues);
  checkScopeOptions(
    { projects, sources, environments, sampleRate },
    capabilities,
    issues
  );
  const currentFilter = current.filterV2?.filter;
  // The API only accepts `sources` inside `log`, so a filter with other log
  // keys (drains migrated from the old log drains API) can't be sent back.
  const isBasicFilter =
    current.filterV2 === undefined ||
    (current.filterV2.version === 'v2' &&
      currentFilter?.type === 'basic' &&
      Object.keys(currentFilter.log ?? {}).every(key => key === 'sources'));
  if ((sources || environments) && !isBasicFilter) {
    issues.push({
      field: sources ? 'source' : 'environment',
      message:
        currentFilter?.type === 'basic'
          ? "This drain's filter has a legacy setting the CLI can't keep. Update it in the dashboard."
          : 'This drain uses a custom filter. Update it in the dashboard.',
    });
  }
  if (issues.length) return invalidOptions(client, json, id, issues);

  const currentEndpoint = describeDelivery(current, {
    showFullUrl: true,
  }).endpoint;
  const stored = current.delivery;
  const storedHeaderNames = Object.keys(
    (stored && 'headers' in stored && stored.headers) || {}
  );
  if (
    changes.url !== undefined &&
    currentEndpoint !== undefined &&
    storedHeaderNames.length > 0 &&
    changes.header === undefined &&
    !isSameOrigin(currentEndpoint, changes.url)
  ) {
    const consent = await confirmOrFail(client, json, {
      yes: Boolean((flags as { '--yes'?: boolean })['--yes']),
      interactive: !json && canPrompt(client),
      preview: [
        formatAlignedLabel('Drain', remoteText(current.name)),
        formatAlignedLabel(
          'Endpoint',
          remoteText(getOrigin(currentEndpoint) ?? '-')
        ),
        formatAlignedLabel('New endpoint', getOrigin(changes.url) ?? '-'),
        // Names only: the values can be credentials.
        formatAlignedLabel('Headers', remoteText(storedHeaderNames.join(', '))),
        '',
        '  The stored headers are sent with each request and can hold',
        '  credentials for the current endpoint.',
      ],
      question: 'Send the stored headers to the new endpoint?',
      action: `update drain ${id}`,
      consequence: 'the stored headers are sent to the new endpoint',
      effects: ['Send the stored headers to the new endpoint'],
    });
    if (consent !== true) return consent;
  }

  // Stdin is read once every option is valid, so a run that fails on its
  // options never consumes the secret.
  let secret: string | undefined;
  try {
    secret = await readSecret(client, changes.secret);
  } catch {
    return fail(client, json, {
      reason: AGENT_REASON.STDIN_ERROR,
      message: "Couldn't read the secret from stdin.",
    });
  }
  if (secret === '') {
    return usageError(
      client,
      json,
      'The --secret value is empty. Pass a value, or pipe it to --secret -.',
      PATH
    );
  }

  progress(client, json, 'Updating drain…');
  const body: UpdateDrainBody = {};
  if (name !== undefined) body.name = name;

  if (flags['--all']) {
    body.projects = 'all';
  } else if (projects?.length) {
    let resolved;
    try {
      resolved = await resolveProjectIds(client, projects);
    } catch (err) {
      return handleApiError(client, json, err, {
        action: `update drain ${id}`,
      });
    }
    if (resolved.missing.length) {
      return fail(client, json, {
        reason: AGENT_REASON.PROJECT_NOT_FOUND,
        message: `Couldn't find ${resolved.missing.length === 1 ? 'project' : 'projects'} ${resolved.missing.join(', ')}.`,
        data: { projects: resolved.missing },
      });
    }
    body.projects = 'some';
    body.projectIds = resolved.ids;
  }

  if (delivery) body.delivery = withSecret(delivery, secret);

  if (sources || environments) {
    body.filter =
      toFilter(
        { sources, environments },
        currentFilter?.type === 'basic' ? currentFilter : undefined
      ) ?? null;
  }

  if (sampleRate !== undefined) {
    body.sampling = toSampling(sampleRate) ?? null;
  }

  let drain;
  try {
    drain = await updateDrain(client, id, body);
  } catch (err) {
    return handleApiError(client, json, err, {
      action: `update drain ${id}`,
      drainId: id,
    });
  }
  output.stopSpinner();

  if (json) {
    return printJson(client, {
      drain: redactDrain(drain),
      outcome: 'updated',
      next: inspectNext(client, drain.id),
    });
  }
  printReceipt('Updated', drain, { details: true });
  printStdoutIdentifier(client, drain.id);
  return 0;
}

function invalidOptions(
  client: Client,
  json: boolean,
  id: string,
  issues: Issue[]
): number {
  return fail(client, json, {
    reason: AGENT_REASON.INVALID_ARGUMENTS,
    message: `Can't update drain ${id}. ${issues.length === 1 ? '1 option is' : `${issues.length} options are`} invalid.`,
    path: PATH,
    issues: inOptionOrder(issues, updateSubcommand.options),
  });
}

/** Whether both endpoints share the origin the stored headers belong to. */
function isSameOrigin(current: string, next: string): boolean {
  const origin = getOrigin(current);
  return origin !== undefined && origin === getOrigin(next);
}

/** The scheme, host and port of an endpoint, without credentials or path. */
function getOrigin(endpoint: string): string | undefined {
  try {
    return new URL(endpoint).origin;
  } catch {
    return undefined;
  }
}
