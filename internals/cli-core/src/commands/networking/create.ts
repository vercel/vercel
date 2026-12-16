import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { createCommand, nextCommand } from './next-steps';
import { mutate } from './endpoints';
import { describeParent, teamSlug, type Target } from './target';
import {
  deploymentNext,
  hasReadyPrivateDns,
  mutationResult,
} from './mutations';
import { PrivateLinkError, validate, type Action, type Flags } from './shared';
import { waitForEndpoint } from './wait';

export interface CreateInputs {
  name: string;
  awsServiceName: string;
  region?: string;
  enablePrivateDns: boolean;
  promptedInputs: number;
}

function missingCreateInputs(name: string | undefined, flags: Flags) {
  return [
    !name && '<name>',
    !flags['--aws-service-name'] && '--aws-service-name <AWS_SERVICE_NAME>',
    !flags['--network'] && !flags['--region'] && '--region <REGION>',
  ].filter(Boolean);
}

export function requireCreateInputs(
  name: string | undefined,
  flags: Flags,
  interactive: boolean
): void {
  const missing = missingCreateInputs(name, flags);

  if (missing.length && !interactive) {
    throw new PrivateLinkError(`Missing inputs: ${missing.join(', ')}.`, {
      reason: AGENT_REASON.MISSING_ARGUMENTS,
      data: { missing },
    });
  }
}

export async function collectCreateInputs(
  { client, target, flags }: Action,
  name: string | undefined
): Promise<CreateInputs> {
  const inputs: CreateInputs = {
    name: name || (await client.input.text({ message: 'Endpoint name?' })),
    awsServiceName:
      flags['--aws-service-name'] ||
      (await client.input.text({ message: 'AWS endpoint service name?' })),
    region:
      target.scope === 'network' || flags['--region']
        ? flags['--region']
        : await client.input.text({ message: 'Vercel region?' }),
    enablePrivateDns: flags['--private-dns'] ?? false,
    promptedInputs: missingCreateInputs(name, flags).length,
  };

  validate('create', [inputs.name], {
    ...flags,
    '--aws-service-name': inputs.awsServiceName,
    '--region': inputs.region,
  });

  return inputs;
}

/** The multi-step flow's answers, before the first mutation. */
async function printSummary(
  client: Client,
  target: Target,
  inputs: CreateInputs
): Promise<void> {
  output.print('Creating PrivateLink endpoint\n');
  printAlignedLabel('Team', remoteText(await teamSlug(client, target.teamId)));
  printAlignedLabel(
    target.scope === 'project' ? 'Project' : 'Network ID',
    remoteText(target.project?.name ?? target.id)
  );
  printAlignedLabel('Name', remoteText(inputs.name));
  printAlignedLabel('Service Name', remoteText(inputs.awsServiceName));

  if (target.scope === 'project' && inputs.region) {
    printAlignedLabel('Vercel region', remoteText(inputs.region));
  }

  printAlignedLabel(
    'Private DNS',
    inputs.enablePrivateDns ? 'Enabled' : 'Disabled'
  );
}

export default async function create(
  action: Action,
  inputs: CreateInputs
): Promise<number> {
  const { client, target, flags, mode, settings } = action;
  const body: {
    name: string;
    awsServiceName: string;
    enablePrivateDns: boolean;
    projectId?: string;
    vercelRegion?: string;
  } = {
    name: inputs.name,
    awsServiceName: inputs.awsServiceName,
    enablePrivateDns: inputs.enablePrivateDns,
  };

  if (target.scope === 'project') {
    body.projectId = target.id;
    body.vercelRegion = inputs.region;
  }

  if (inputs.promptedInputs >= 3) {
    await printSummary(client, target, inputs);
  } else if (target.inferred && !mode.json) {
    printAlignedLabel('Project', await describeParent(client, target));
  }

  let endpoint = await mutate(client, target, 'POST', body);

  if (!endpoint) {
    throw new PrivateLinkError(
      'The API accepted creation without returning an endpoint.',
      {
        reason: AGENT_REASON.UNKNOWN_OUTCOME,
        data: { remote: 'unknown' },
        next: [nextCommand(target, 'list')],
      }
    );
  }

  const waiting = !flags['--no-wait'];

  if (waiting) {
    endpoint = await waitForEndpoint(client, target, {
      initial: endpoint,
      until: 'available',
      settleOnAcceptance: true,
      timeout: settings.timeout,
      requestedDns: inputs.enablePrivateDns,
      json: mode.json,
    });
  }

  const instructions = [
    nextCommand(
      target,
      'inspect',
      endpoint.status === 'available'
        ? [endpoint.endpointId]
        : [endpoint.endpointId, '--wait']
    ),
  ];

  if (inputs.enablePrivateDns && hasReadyPrivateDns(target, endpoint)) {
    instructions.push(deploymentNext(target));
  }

  if (inputs.promptedInputs >= 3) {
    instructions.push(createCommand(target, 'Run this again without prompts'));
  }

  return mutationResult(action, {
    operation: 'create',
    outcome: waiting ? 'created' : 'accepted',
    endpoint,
    next: instructions,
  });
}
