import type Client from '../../util/client';
import { getContextName } from '../../util/get-scope';
import { getCommandName, getCommandNamePlain } from '../../util/pkg-name';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { outputAgentError } from '../../util/agent-output';
import { requireApproval } from '../../util/approval';
import { remoteText } from '../../util/output/remote-text';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import output from '../../output-manager';
import { getIssuer } from '../../util/kms/issuers';
import { deleteProjectGrant } from '../../util/kms/grants';
import { handleKmsApiError } from '../../util/kms/errors';
import {
  invalidArgumentCount,
  kmsSuggestion,
  missingArgument,
} from '../../util/kms/args';
import {
  isProjectGrant,
  type Issuer,
  type ProjectGrantPolicy,
} from '../../util/kms/types';
import { KmsRmGrantTelemetryClient } from '../../util/telemetry/commands/kms/rm-grant';
import { removeGrantSubcommand } from './command';

const USAGE = 'kms remove-grant <issuerId> <projectId>';

export default async function rmGrant(client: Client, argv: string[]) {
  const telemetry = new KmsRmGrantTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    removeGrantSubcommand.options
  );
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }
  const { args, flags: opts } = parsedArgs;
  const [issuerId, projectId] = args;

  telemetry.trackCliArgumentIssuerId(issuerId);
  telemetry.trackCliArgumentProjectId(projectId);
  telemetry.trackCliOptionConfirmName(opts['--confirm-name']);
  telemetry.trackCliFlagYes(opts['--yes']);

  if (!issuerId) {
    return missingArgument(client, {
      reason: AGENT_REASON.MISSING_ISSUER_ID,
      message: 'An issuer ID is required.',
      usage: USAGE,
    });
  }
  if (!projectId) {
    return missingArgument(client, {
      reason: AGENT_REASON.MISSING_PROJECT,
      message: `A project ID is required. Run ${getCommandNamePlain(
        `kms inspect ${issuerId}`
      )} to list the issuer's grants.`,
      usage: USAGE,
    });
  }
  if (args.length > 2) {
    return invalidArgumentCount(client, USAGE);
  }

  const contextName = await getContextName(client);

  // Resolve the grant first so the approval names the environments that lose
  // access. Anyone allowed to delete a grant can also read it.
  if (!client.nonInteractive) {
    output.spinner(`Fetching issuer ${issuerId}`);
  }
  let issuer: Issuer;
  try {
    issuer = await getIssuer(client, issuerId);
  } catch (err: unknown) {
    output.stopSpinner();
    const handled = handleKmsApiError(client, err, {
      notFound: `Issuer not found: ${issuerId}.`,
      attempted: 'Removing a project grant',
      contextName,
      next: [
        {
          command: kmsSuggestion('kms ls', client.argv),
          when: 'List issuers in this team',
        },
      ],
    });
    if (handled !== undefined) {
      return handled;
    }
    throw err;
  }
  output.stopSpinner();

  const grant: ProjectGrantPolicy | undefined = issuer.policies
    .filter(isProjectGrant)
    .find(policy => policy.projectId === projectId);

  if (!grant) {
    const message = `No grant for project ${projectId} on issuer ${issuerId}.`;
    outputAgentError(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.NOT_FOUND,
        message,
        next: [
          {
            command: kmsSuggestion(`kms inspect ${issuerId}`, client.argv),
            when: "List the issuer's grants",
          },
        ],
      },
      1
    );
    output.error(message);
    output.log(
      `Run ${getCommandName(`kms inspect ${issuerId}`)} to list its grants.`
    );
    return 1;
  }

  const approval = await requireApproval(
    client,
    removeGrantSubcommand.consequence,
    {
      kind: 'remove',
      noun: 'grant for project',
      label: 'Project',
      identifier: 'ID',
      target: grant.projectId,
      team: contextName,
      effects: [
        `Removes the grant for project ${grant.projectId} on issuer ${remoteText(issuer.name)}, in ${grant.environments.join(', ')}.`,
        'The project can no longer sign new tokens with this issuer.',
      ],
    },
    opts,
    {
      // What people and scripts got before: an `error` with exit 1 in
      // non-interactive mode, exit 0 when they answer no, and a piped answer.
      legacy: {
        stopExitCode: 1,
        stopStatus: 'error',
        declineExitCode: 0,
        pipedAnswer: true,
      },
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  if (!client.nonInteractive) {
    output.spinner(`Removing grant for ${projectId}`);
  }

  try {
    await deleteProjectGrant(client, issuerId, projectId);
  } catch (err: unknown) {
    output.stopSpinner();
    const handled = handleKmsApiError(client, err, {
      notFound: `No grant for project ${projectId} on issuer ${issuerId}.`,
      attempted: 'Removing a project grant',
      contextName,
      next: [
        {
          command: kmsSuggestion(`kms inspect ${issuerId}`, client.argv),
          when: "List the issuer's grants",
        },
      ],
    });
    if (handled !== undefined) {
      return handled;
    }
    throw err;
  }

  output.stopSpinner();

  if (client.nonInteractive) {
    client.stdout.write(
      `${JSON.stringify(
        {
          status: AGENT_STATUS.OK,
          grant: { issuerId, projectId },
          message: `Grant for project ${projectId} removed.`,
          next: [
            {
              command: getCommandNamePlain(`kms inspect ${issuerId}`),
              when: "Show the issuer's remaining grants",
            },
          ],
        },
        null,
        2
      )}\n`
    );
    return 0;
  }

  printAlignedLabel('Removed', projectId, { gutter: '✓' });
  printAlignedLabel('Issuer', issuerId);
  printAlignedLabel('Team', contextName);

  return 0;
}
