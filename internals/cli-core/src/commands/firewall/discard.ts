import chalk from 'chalk';
import type { FirewallTelemetryClient } from '../../util/telemetry/commands/firewall';
import type Client from '../../util/client';
import output from '../../output-manager';
import { discardSubcommand } from './command';
import {
  parseSubcommandArgs,
  withGlobalFlags,
  resolveFirewallScope,
  mapFirewallApiError,
  CONFIRM_ACTION_LEGACY,
  draftDigest,
} from './shared';
import type { FirewallScope } from '../../util/firewall/scope';
import type { FirewallConfigResponse } from '../../util/firewall/types';
import listFirewallConfigs from '../../util/firewall/list-firewall-configs';
import deleteFirewallDraft from '../../util/firewall/delete-firewall-draft';
import { formatDiffOutput } from '../../util/firewall/format';
import stamp from '../../util/output/stamp';
import { outputAgentError } from '../../util/agent-output';
import { requireApproval } from '../../util/approval';

export default async function discard(
  client: Client,
  argv: string[],
  telemetry?: FirewallTelemetryClient
) {
  // The project can come from the link, found before anyone approves, so
  // finding it never starts a `git` from the checkout.
  client.filesystemOnlyRepoDiscovery = true;

  const parsed = await parseSubcommandArgs(argv, discardSubcommand, client);
  if (typeof parsed === 'number') return parsed;
  telemetry?.trackCliOptionConfirmName(
    parsed.flags['--confirm-name'] as string | undefined
  );

  const scope = await resolveFirewallScope(client, parsed.flags);
  if (typeof scope === 'number') return scope;

  output.spinner(`Fetching draft changes for ${chalk.bold(scope.displayName)}`);

  let draft: FirewallConfigResponse;
  try {
    const configs = await listFirewallConfigs(client, scope);
    const { active } = configs;

    if (!configs.draft || configs.draft.changes.length === 0) {
      output.warn('No draft changes to discard.');
      return 0;
    }
    draft = configs.draft;

    const activeRulesMap = new Map((active?.rules || []).map(r => [r.id, r]));

    output.print(
      `\n${chalk.bold(`Changes to be discarded (${draft.changes.length}):`)}\n\n`
    );
    output.print(formatDiffOutput(draft.changes, activeRulesMap));
    output.print('\n\n');
  } catch (e: unknown) {
    return failDiscard(client, e, scope);
  }

  const count = draft.changes.length;
  const changes = `${count} draft ${count === 1 ? 'change' : 'changes'}`;
  // An approval covers the draft the person saw: its contents, not when it
  // was saved.
  const digest = draftDigest(draft);
  const approval = await requireApproval(
    client,
    discardSubcommand.consequence,
    {
      kind: 'change',
      action: 'discard firewall changes',
      noun: scope.type === 'team' ? 'team' : 'project',
      target: scope.displayName,
      effects: [
        `Discards ${changes} for ${scope.displayName}. The live configuration stays as it is.`,
        'This cannot be undone.',
      ],
      // The API can only delete whatever the draft is now, so a change between
      // this read and the delete below is discarded too; the window is one
      // request.
      digest,
    },
    parsed.flags,
    { legacy: CONFIRM_ACTION_LEGACY }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  try {
    const updateStamp = stamp();
    output.spinner('Discarding draft changes');

    await deleteFirewallDraft(client, scope);

    output.log(
      `${chalk.cyan('Success!')} Draft changes discarded ${chalk.gray(updateStamp())}`
    );

    return 0;
  } catch (e: unknown) {
    return failDiscard(client, e, scope);
  }
}

function failDiscard(client: Client, e: unknown, scope: FirewallScope): number {
  output.stopSpinner();
  const msg = mapFirewallApiError(e, scope, 'Failed to discard draft changes');
  if (client.nonInteractive) {
    outputAgentError(client, {
      status: 'error',
      reason: 'api_error',
      message: msg,
      next: [{ command: withGlobalFlags(client, 'firewall discard', scope) }],
    });
    process.exit(1);
    return 1;
  }
  output.error(msg);
  return 1;
}
