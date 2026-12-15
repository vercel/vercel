import chalk from 'chalk';
import type Client from '../../../util/client';
import output from '../../../output-manager';
import { ipBlocksUnblockSubcommand } from '../command';
import {
  withGlobalFlags,
  parseSubcommandArgs,
  CONFIRM_ACTION_LEGACY,
  stagedEffects,
  detectExistingDraft,
  offerAutoPublish,
  resolveIpRule,
  resolveFirewallScope,
  mapFirewallApiError,
} from '../shared';
import listFirewallConfigs from '../../../util/firewall/list-firewall-configs';
import patchFirewallDraft from '../../../util/firewall/patch-firewall-draft';
import stamp from '../../../util/output/stamp';
import { requireApproval } from '../../../util/approval';
import { outputAgentError } from '../../../util/agent-output';
import { quoteArg } from '../../../util/flags/quote-arg';

export default async function unblock(client: Client, argv: string[]) {
  const parsed = await parseSubcommandArgs(
    argv,
    ipBlocksUnblockSubcommand,
    client,
    'ip-blocks unblock'
  );
  if (typeof parsed === 'number') return parsed;

  const identifier = parsed.args[0];
  if (!identifier) {
    output.error('Missing required argument: <id-or-ip>');
    return 2;
  }

  const scope = await resolveFirewallScope(client, parsed.flags);
  if (typeof scope === 'number') return scope;

  output.spinner(
    `Fetching IP blocking rules for ${chalk.bold(scope.displayName)}`
  );

  try {
    const { active, draft } = await listFirewallConfigs(client, scope);

    // Resolve against draft (if exists) or active — draft includes draft-added rules
    const currentIps = draft?.ips || active?.ips || [];
    const hostnameFlag = parsed.flags['--hostname'] as string | undefined;
    let matches = resolveIpRule(currentIps, identifier);

    // If --hostname provided, narrow matches by hostname
    if (hostnameFlag && matches.length > 1) {
      const filtered = matches.filter(
        r => r.hostname.toLowerCase() === hostnameFlag.toLowerCase()
      );
      if (filtered.length > 0) {
        matches = filtered;
      }
    }

    if (matches.length === 0) {
      output.error(
        `No IP block found for "${identifier}". Run ${chalk.cyan(withGlobalFlags(client, 'firewall ip-blocks list', scope))} to view all rules.`
      );
      return 1;
    }

    let rule = matches[0];

    // Disambiguate if multiple matches
    if (matches.length > 1) {
      output.stopSpinner();
      if (client.nonInteractive || !client.stdin.isTTY) {
        if (client.nonInteractive) {
          outputAgentError(
            client,
            {
              status: 'error',
              reason: 'ambiguous_match',
              message: `Multiple IP blocks match "${identifier}". Use --hostname to narrow the match or specify the full rule ID.`,
              next: matches.map(r => ({
                command: withGlobalFlags(
                  client,
                  `firewall ip-blocks unblock ${quoteArg(identifier)} --hostname ${quoteArg(r.hostname)}`,
                  scope
                ),
                when: `unblock on ${r.hostname === '*' ? 'all hosts' : r.hostname}`,
              })),
            },
            1
          );
        }
        output.error(
          `Multiple IP blocks match "${identifier}". Use --hostname to narrow the match or specify the full rule ID.`
        );
        return 1;
      }

      const selectedId = await client.input.select({
        message: `Multiple IP blocks match "${identifier}". Select one:`,
        choices: matches.map(r => ({
          value: r.id,
          name: `${r.ip} on ${r.hostname === '*' ? 'all hosts' : r.hostname} (${r.action})${r.notes ? ` — ${r.notes}` : ''}`,
        })),
      });

      const selected = matches.find(r => r.id === selectedId);
      if (!selected) {
        output.error('No rule selected');
        return 1;
      }
      rule = selected;
    }

    output.stopSpinner();

    const hostnameLabel =
      rule.hostname === '*' || rule.hostname === ''
        ? 'all hosts'
        : rule.hostname;
    // The block can be given by ID, so the approval names the address it
    // resolved to.
    const approval = await requireApproval(
      client,
      ipBlocksUnblockSubcommand.consequence,
      {
        kind: 'remove',
        noun: 'IP block',
        identifier: 'address',
        target: rule.ip,
        effects: stagedEffects(
          scope,
          `the removal of the block of ${rule.ip} on ${hostnameLabel}`
        ),
      },
      parsed.flags,
      { legacy: CONFIRM_ACTION_LEGACY }
    );
    if (!approval.approved) {
      return approval.exitCode;
    }

    const unblockStamp = stamp();
    output.spinner('Staging IP block removal');

    // The draft read above is still current unless a person took time to
    // answer the prompt. Then read it again, so a change someone staged
    // meanwhile isn't offered for publishing as if this were the only one.
    const hadExistingDraft = approval.prompted
      ? await detectExistingDraft(client, scope)
      : draft !== null && draft.changes.length > 0;

    await patchFirewallDraft(client, scope, {
      action: 'ip.remove',
      id: rule.id,
      value: null,
    });

    output.log(
      `${chalk.cyan('Success!')} IP block removal for ${chalk.bold(rule.ip)} staged ${chalk.gray(unblockStamp())}`
    );

    return await offerAutoPublish(client, scope, hadExistingDraft, {
      // Offered only to a person who answered the prompt above.
      skipPrompts: !approval.prompted,
    });
  } catch (e: unknown) {
    const msg = mapFirewallApiError(
      e,
      scope,
      'Failed to stage IP block removal'
    );
    if (client.nonInteractive) {
      outputAgentError(client, {
        status: 'error',
        reason: 'api_error',
        message: msg,
        next: [
          {
            command: withGlobalFlags(
              client,
              `firewall ip-blocks unblock ${identifier}`,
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
