import output from '../../output-manager';
import {
  requireApproval,
  type TargetApprovalDetails,
} from '../../util/approval';
import { writeJsonResult, type JsonNextStep } from '../../util/json-output';
import {
  withWarnings,
  type DeprecatedOptionWarning,
} from '../../util/renamed-option';
import { isGuidanceEnabled } from '../../util/guidance/is-enabled';
import { remoteText } from '../../util/output/remote-text';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { packageName } from '../../util/pkg-name';
import {
  awaitsAcceptance,
  endpointEvidence,
  isInterfaceEndpoint,
  readEndpoint,
  type Endpoint,
} from './endpoints';
import { safeSelector, formatCommand } from './next-steps';
import { teamSlug, type Target } from './target';
import { deleteSubcommand, updateSubcommand } from './command';
import { PrivateLinkError, printNextSteps, type Action } from './shared';

type Approved = { approved: true; warnings: DeprecatedOptionWarning[] };

function affectedParent(target: Target): string {
  return target.scope === 'network'
    ? 'all projects using this network'
    : 'this project';
}

function awsService(endpoint: Endpoint): string {
  return endpoint.awsServiceName
    ? ` ${remoteText(endpoint.awsServiceName)}`
    : '';
}

function approvalTarget({ client, target }: Action, endpoint: Endpoint) {
  return {
    noun: 'PrivateLink endpoint',
    label: 'PrivateLink Endpoint',
    target: endpoint.endpointId,
    identifier: 'ID',
    team: () => teamSlug(client, target.teamId),
  };
}

async function approve(
  { client, flags }: Action,
  consequence: typeof deleteSubcommand.consequence,
  details: TargetApprovalDetails
): Promise<Approved | number> {
  const approval = await requireApproval(client, consequence, details, flags);

  if (!approval.approved) {
    return approval.exitCode;
  }

  return { approved: true, warnings: approval.warnings };
}

export function approveDeletion(
  action: Action,
  endpoint: Endpoint
): Promise<Approved | number> {
  return approve(action, deleteSubcommand.consequence, {
    kind: 'delete',
    ...approvalTarget(action, endpoint),
    effects: [
      `Deletes the private connection to the AWS service${awsService(endpoint)} for ${affectedParent(action.target)}.`,
      "AWS service data isn't deleted.",
    ],
  });
}

export function approvePrivateDnsChange(
  action: Action,
  endpoint: Endpoint,
  enablePrivateDns: boolean
): Promise<Approved | number> {
  const state = enablePrivateDns ? 'on' : 'off';

  return approve(action, updateSubcommand.consequence, {
    kind: 'change',
    action: `turn private DNS ${state}`,
    ...approvalTarget(action, endpoint),
    effects: [
      `Turns private DNS ${state} for the AWS service${awsService(endpoint)} for ${affectedParent(action.target)}.`,
      ...(action.target.scope === 'project'
        ? [
            'Existing deployments keep the old DNS configuration until redeployed.',
          ]
        : []),
    ],
  });
}

export function deploymentNext(
  target: Target,
  { afterAvailability = false }: { afterAvailability?: boolean } = {}
): JsonNextStep {
  const argv = [
    packageName,
    'deploy',
    '<PROJECT_DIRECTORY>',
    '--project',
    safeSelector(target.id, '<PROJECT>'),
    '--scope',
    safeSelector(target.teamId, '<TEAM>'),
    '--environment',
    '<ENVIRONMENT>',
  ];

  return {
    command: formatCommand(argv),
    argv,
    when: `${afterAvailability ? 'Once the endpoint is available, redeploy' : 'Redeploy'} so existing deployments use the new private DNS (replace <PROJECT_DIRECTORY> and <ENVIRONMENT>)`,
  };
}

export function hasReadyPrivateDns(
  target: Target,
  endpoint: Endpoint
): boolean {
  return (
    target.scope === 'project' &&
    isInterfaceEndpoint(endpoint) &&
    endpoint.status === 'available' &&
    Boolean(endpoint.privateDnsNames?.length)
  );
}

export type MutationOutcome =
  | 'accepted'
  | 'created'
  | 'updated'
  | 'unchanged'
  | 'deleted';

export interface MutationResult {
  operation: 'create' | 'update' | 'delete';
  outcome: MutationOutcome;
  endpoint: Endpoint | Pick<Endpoint, 'endpointId'>;
  next: JsonNextStep[];
  warnings?: DeprecatedOptionWarning[];
}

const COMPLETED_OUTCOMES: ReadonlySet<MutationOutcome> = new Set([
  'created',
  'updated',
  'deleted',
]);

const RECEIPT_HEADLINES: Record<
  Exclude<MutationOutcome, 'accepted'>,
  string
> = {
  created: 'Created',
  updated: 'Updated',
  unchanged: 'Unchanged',
  deleted: 'Deleted',
};

export function mutationResult(
  { client, target, mode }: Action,
  { operation, outcome, endpoint, next, warnings = [] }: MutationResult
) {
  if (mode.json) {
    return writeJsonResult(
      client,
      withWarnings({ endpoint, outcome, next }, warnings)
    );
  }

  const headline =
    outcome === 'accepted'
      ? operation === 'delete'
        ? 'Deleting'
        : 'Creating'
      : RECEIPT_HEADLINES[outcome];

  printAlignedLabel(headline, remoteText(endpoint.endpointId), {
    gutter: COMPLETED_OUTCOMES.has(outcome) ? '✓' : undefined,
  });

  if ('status' in endpoint) {
    printAlignedLabel('Status', remoteText(String(endpoint.status)));

    if (awaitsAcceptance(endpoint)) {
      output.print('  The AWS service owner must accept the connection.\n');
    }
  }

  if (outcome === 'deleted') {
    output.print(
      '  The Vercel endpoint record was removed. Physical AWS cleanup may still be running.\n'
    );
  }

  if (
    target.scope === 'network' &&
    operation === 'delete' &&
    outcome === 'accepted'
  ) {
    output.print(
      '  Connectivity changes affect all projects using this network.\n'
    );
  }

  printNextSteps(
    next.filter(
      step =>
        step.argv[1] === 'deploy' || isGuidanceEnabled(client, undefined, true)
    ),
    'Check the endpoint'
  );

  if (mode.writesIdToStdout) {
    client.stdout.write(`${remoteText(endpoint.endpointId)}\n`);
  }

  return 0;
}

export async function readMutableEndpoint(
  { client, target }: Action,
  endpointId: string
): Promise<Endpoint> {
  const endpoint = await readEndpoint(client, target, endpointId);

  if (!isInterfaceEndpoint(endpoint)) {
    throw new PrivateLinkError(
      'This release supports mutations of interface endpoints only.',
      {
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        data: { endpoint: endpointEvidence(endpoint) },
      }
    );
  }

  return endpoint;
}
