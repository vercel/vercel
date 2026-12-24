import chalk from 'chalk';
import type Client from '../../util/client';
import deleteDNSRecordById from '../../util/dns/delete-dns-record-by-id';
import getDNSRecordById from '../../util/dns/get-dns-record-by-id';
import getScope from '../../util/get-scope';
import stamp from '../../util/output/stamp';
import { getCommandName } from '../../util/pkg-name';
import output from '../../output-manager';
import { DnsRmTelemetryClient } from '../../util/telemetry/commands/dns/rm';
import { removeSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { requireApproval } from '../../util/approval';
import {
  outputActionRequired,
  outputAgentError,
  withGlobalFlags,
} from '../../util/agent-output';
import {
  AGENT_ACTION,
  AGENT_REASON,
  AGENT_STATUS,
} from '../../util/agent-output-constants';

export default async function rm(client: Client, argv: string[]) {
  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(removeSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          message: err instanceof Error ? err.message : String(err),
        },
        2
      );
    }
    printError(err);
    return 2;
  }
  const { args, flags } = parsedArgs;
  const { telemetryEventStore } = client;
  const telemetry = new DnsRmTelemetryClient({
    opts: {
      store: telemetryEventStore,
    },
  });
  const { contextName } = await getScope(client);

  const [recordId] = args;
  if (args.length !== 1) {
    if (client.nonInteractive) {
      const cmd = withGlobalFlags(client, 'dns remove <id>');
      outputActionRequired(
        client,
        {
          status: AGENT_STATUS.ACTION_REQUIRED,
          reason: AGENT_REASON.MISSING_ARGUMENTS,
          action: AGENT_ACTION.MISSING_ARGUMENTS,
          message: `Invalid number of arguments. Run: ${cmd}`,
          next: [
            {
              command: cmd,
              when: 'to remove a DNS record by id (use dns ls to find ids)',
            },
          ],
        },
        2
      );
    }
    output.error(
      `Invalid number of arguments. Usage: ${chalk.cyan(
        `${getCommandName('dns remove <id>')}`
      )}`
    );
    return 2;
  }

  telemetry.trackCliArgumentId(recordId);
  telemetry.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetry.trackCliFlagYes(flags['--yes']);

  const record = await getDNSRecordById(client, recordId);

  if (!record) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.DNS_RECORD_NOT_FOUND,
          message: 'DNS record not found.',
          next: [
            {
              command: withGlobalFlags(client, 'dns ls'),
              when: 'to list DNS records and ids',
            },
          ],
        },
        1
      );
    }
    output.error('DNS record not found');
    return 1;
  }

  const { domain: domainName } = record;
  const recordName = `${record.name.length > 0 ? `${record.name}.` : ''}${domainName}`;
  const recordValue = [record.type, record.value, record.mxPriority]
    .filter(Boolean)
    .join(' ');

  // A record ID says nothing about what it is, so the preview spells out the
  // record: the name, type, and value that stop resolving.
  const approval = await requireApproval(
    client,
    removeSubcommand.consequence,
    {
      kind: 'remove',
      noun: 'DNS record',
      target: record.id,
      team: contextName,
      effects: [`Removes the DNS record ${recordName} ${recordValue}.`],
    },
    flags,
    {
      // What people and scripts got before: `action_required` with exit 1 in
      // non-interactive mode, exit 0 when they answer no, and a piped answer.
      legacy: {
        stopExitCode: 1,
        stopStatus: 'action_required',
        declineExitCode: 0,
        pipedAnswer: true,
      },
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  const rmStamp = stamp();
  await deleteDNSRecordById(client, domainName, record.id);
  output.success(
    `Record ${chalk.gray(`${record.id}`)} removed ${chalk.gray(rmStamp())}`
  );
  return 0;
}
