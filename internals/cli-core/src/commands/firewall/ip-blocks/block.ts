import chalk from 'chalk';
import type Client from '../../../util/client';
import output from '../../../output-manager';
import { ipBlocksBlockSubcommand } from '../command';
import {
  withGlobalFlags,
  parseSubcommandArgs,
  CONFIRM_ACTION_LEGACY,
  stagedEffects,
  detectExistingDraft,
  offerAutoPublish,
  resolveFirewallScope,
  mapFirewallApiError,
} from '../shared';
import patchFirewallDraft from '../../../util/firewall/patch-firewall-draft';
import {
  validateBlockingIp,
  validateHostname,
  validateNote,
} from '../../../util/firewall/validate';
import stamp from '../../../util/output/stamp';
import { requireApproval } from '../../../util/approval';
import { outputAgentError } from '../../../util/agent-output';

export default async function block(client: Client, argv: string[]) {
  const parsed = await parseSubcommandArgs(
    argv,
    ipBlocksBlockSubcommand,
    client,
    'ip-blocks block'
  );
  if (typeof parsed === 'number') return parsed;

  const ip = parsed.args[0];
  if (!ip) {
    output.error('Missing required argument: <ip>');
    return 2;
  }

  // Validate IP/CIDR
  const ipError = validateBlockingIp(ip);
  if (ipError) {
    output.error(ipError);
    return 1;
  }

  const hostnameFlag = parsed.flags['--hostname'] as string | undefined;
  const hostname = hostnameFlag && hostnameFlag !== '' ? hostnameFlag : '*';
  const notes = parsed.flags['--notes'] as string | undefined;

  // Validate hostname if not wildcard
  if (hostname !== '*') {
    const hostnameError = validateHostname(hostname);
    if (hostnameError) {
      output.error(hostnameError);
      return 1;
    }
  }

  // Validate note length
  if (notes) {
    const noteError = validateNote(notes);
    if (noteError) {
      output.error(noteError);
      return 1;
    }
  }

  const scope = await resolveFirewallScope(client, parsed.flags);
  if (typeof scope === 'number') return scope;

  const hostnameLabel =
    hostname === '*' || hostname === '' ? 'all hosts' : hostname;
  const approval = await requireApproval(
    client,
    ipBlocksBlockSubcommand.consequence,
    {
      kind: 'change',
      action: 'stage a block',
      noun: 'IP',
      label: 'IP address',
      identifier: 'address',
      target: ip,
      effects: stagedEffects(scope, `a block of ${ip} on ${hostnameLabel}`),
    },
    parsed.flags,
    { legacy: CONFIRM_ACTION_LEGACY }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  const blockStamp = stamp();
  output.spinner('Staging IP block rule');

  try {
    const hadExistingDraft = await detectExistingDraft(client, scope);

    await patchFirewallDraft(client, scope, {
      action: 'ip.insert',
      id: null,
      value: {
        ip,
        hostname,
        action: 'deny',
        ...(notes ? { notes } : {}),
      },
    });

    output.log(
      `${chalk.cyan('Success!')} IP block for ${chalk.bold(ip)} on ${chalk.bold(hostnameLabel)} staged ${chalk.gray(blockStamp())}`
    );

    // Offered only to a person who answered the prompt above.
    return await offerAutoPublish(client, scope, hadExistingDraft, {
      skipPrompts: !approval.prompted,
    });
  } catch (e: unknown) {
    const msg = mapFirewallApiError(e, scope, 'Failed to stage IP block rule');
    if (client.nonInteractive) {
      outputAgentError(client, {
        status: 'error',
        reason: 'api_error',
        message: msg,
        next: [
          {
            command: withGlobalFlags(
              client,
              `firewall ip-blocks block ${ip}${hostname !== '*' ? ` --hostname ${hostname}` : ''}`,
              scope
            ),
          },
        ],
      });
      process.exit(1);
      return 1;
    }
    output.error(msg);
    return 1;
  }
}
