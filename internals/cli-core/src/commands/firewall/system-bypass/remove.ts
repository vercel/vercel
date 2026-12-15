import chalk from 'chalk';
import type { FirewallTelemetryClient } from '../../../util/telemetry/commands/firewall';
import type Client from '../../../util/client';
import { requireProjectContext } from '../../../util/projects/require-project-context';
import output from '../../../output-manager';
import { systemBypassRemoveSubcommand } from '../command';
import {
  parseSubcommandArgs,
  withGlobalFlags,
  CONFIRM_ACTION_LEGACY,
} from '../shared';
import getBypass from '../../../util/firewall/get-bypass';
import removeBypass from '../../../util/firewall/remove-bypass';
import type { BypassRule } from '../../../util/firewall/types';
import {
  validateBypassIp,
  validateHostname,
} from '../../../util/firewall/validate';
import stamp from '../../../util/output/stamp';
import { remoteText } from '../../../util/output/remote-text';
import { outputAgentError } from '../../../util/agent-output';
import { requireApproval } from '../../../util/approval';

export default async function remove(
  client: Client,
  argv: string[],
  telemetry?: FirewallTelemetryClient
) {
  // The project can come from the link, found before anyone approves, so
  // finding it never starts a `git` from the checkout.
  client.filesystemOnlyRepoDiscovery = true;

  const parsed = await parseSubcommandArgs(
    argv,
    systemBypassRemoveSubcommand,
    client,
    'system-bypass remove'
  );
  if (typeof parsed === 'number') return parsed;
  telemetry?.trackCliOptionConfirmName(
    parsed.flags['--confirm-name'] as string | undefined
  );

  const ip = parsed.args[0];
  if (!ip) {
    output.error('Missing required argument: <ip>');
    return 2;
  }

  // Validate IP/CIDR
  const ipError = validateBypassIp(ip);
  if (ipError) {
    output.error(ipError);
    return 1;
  }

  const domain = parsed.flags['--domain'] as string | undefined;

  // Validate domain if provided
  if (domain) {
    const domainError = validateHostname(domain);
    if (domainError) {
      output.error(domainError);
      return 1;
    }
  }

  const link = await requireProjectContext(
    client,
    'firewall',
    parsed.flags['--project']
  );
  if (typeof link === 'number') return link;

  const { project, org } = link;
  const teamId = org.type === 'team' ? org.id : undefined;

  const scopeLabel = domain || 'all domains';
  const retry = withGlobalFlags(
    client,
    `firewall system-bypass remove ${ip}${domain ? ` --domain ${domain}` : ''}`
  );

  // An agent's approval names a rule that exists, so find it first, with a
  // missing rule reported before anything is approved. The list is filtered
  // to this address and domain, so one request finds the rule however many
  // others there are. People and scripts remove by address as before.
  let rule: BypassRule | undefined;
  if (client.isAgent) {
    output.spinner('Fetching system bypass rules');
    try {
      const { result } = await getBypass(client, project.id, {
        teamId,
        sourceIp: ip,
        ...(domain ? { domain } : { projectScope: true }),
      });
      rule = result.find(r => matchesBypass(r, ip, domain));
      if (!rule) {
        output.stopSpinner();
        return notFound(client, ip);
      }
    } catch (e: unknown) {
      return failRemove(client, e, ip, retry);
    }
    output.stopSpinner();
  }

  const note = rule?.Note ? ` (${remoteText(rule.Note)})` : '';
  const approval = await requireApproval(
    client,
    systemBypassRemoveSubcommand.consequence,
    {
      kind: 'remove',
      noun: 'system bypass',
      identifier: 'address',
      target: ip,
      effects: [
        `Removes the system bypass for ${ip} on ${scopeLabel}${note} from ${project.name}, so its traffic goes through system mitigations again.`,
        'It takes effect immediately, with no publish.',
      ],
    },
    parsed.flags,
    { legacy: CONFIRM_ACTION_LEGACY }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  const removeStamp = stamp();
  output.spinner('Removing system bypass rule');

  try {
    await removeBypass(
      client,
      project.id,
      {
        sourceIp: ip,
        ...(domain ? { domain } : { projectScope: true }),
      },
      { teamId }
    );

    output.log(
      `${chalk.cyan('Success!')} Removed system bypass for ${chalk.bold(ip)} ${chalk.gray(removeStamp())}`
    );

    return 0;
  } catch (e: unknown) {
    return failRemove(client, e, ip, retry);
  }
}

/** The rule the request below removes: this address, on the domain or all. */
function matchesBypass(
  rule: BypassRule,
  ip: string,
  domain: string | undefined
): boolean {
  if (rule.Ip.toLowerCase() !== ip.toLowerCase()) {
    return false;
  }
  return domain
    ? rule.Domain.toLowerCase() === domain.toLowerCase()
    : rule.Domain === '*';
}

function notFound(client: Client, ip: string): number {
  output.error(
    `No bypass rule found for ${chalk.bold(ip)}. Run ${chalk.cyan(withGlobalFlags(client, 'firewall system-bypass list'))} to view all rules.`
  );
  return 1;
}

function failRemove(
  client: Client,
  e: unknown,
  ip: string,
  retry: string
): number {
  output.stopSpinner();
  const error = e as { status?: number; message?: string };
  if (error.status === 404) {
    return notFound(client, ip);
  }
  const msg = error.message || 'Failed to remove bypass rule';
  if (client.nonInteractive) {
    outputAgentError(client, {
      status: 'error',
      reason: 'api_error',
      message: msg,
      next: [{ command: retry }],
    });
    process.exit(1);
    return 1;
  }
  output.error(msg);
  return 1;
}
