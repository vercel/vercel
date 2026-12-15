import chalk from 'chalk';
import type Client from '../../util/client';
import output from '../../output-manager';
import { publishSubcommand } from './command';
import {
  parseSubcommandArgs,
  withGlobalFlags,
  resolveFirewallScope,
  mapFirewallApiError,
  failOwaspPlanGate,
  failPriorityProjectGate,
  draftDigest,
} from './shared';
import type { FirewallScope } from '../../util/firewall/scope';
import type { FirewallConfigResponse } from '../../util/firewall/types';
import listFirewallConfigs from '../../util/firewall/list-firewall-configs';
import activateFirewallConfig from '../../util/firewall/activate-firewall-config';
import { formatDiffOutput } from '../../util/firewall/format';
import stamp from '../../util/output/stamp';
import { outputAgentError } from '../../util/agent-output';
import { requireApproval } from '../../util/approval';

export default async function publish(client: Client, argv: string[]) {
  const parsed = await parseSubcommandArgs(argv, publishSubcommand, client);
  if (typeof parsed === 'number') return parsed;

  const scope = await resolveFirewallScope(client, parsed.flags);
  if (typeof scope === 'number') return scope;

  output.spinner(`Fetching draft changes for ${chalk.bold(scope.displayName)}`);

  let draft: FirewallConfigResponse;
  try {
    const configs = await listFirewallConfigs(client, scope);
    const { active } = configs;

    if (!configs.draft || configs.draft.changes.length === 0) {
      output.warn('No draft changes to publish.');
      return 0;
    }
    draft = configs.draft;

    const activeRulesMap = new Map((active?.rules || []).map(r => [r.id, r]));

    output.print(
      `\n${chalk.bold(`Changes to be published (${draft.changes.length}):`)}\n\n`
    );
    output.print(formatDiffOutput(draft.changes, activeRulesMap));
    output.print('\n\n');
  } catch (e: unknown) {
    return failPublish(client, e, scope);
  }

  const count = draft.changes.length;
  const changes = `${count} draft ${count === 1 ? 'change' : 'changes'}`;
  const approval = await requireApproval(
    client,
    publishSubcommand.consequence,
    {
      kind: 'change',
      action: 'publish firewall changes',
      noun: scope.type === 'team' ? 'team' : 'project',
      target: scope.displayName,
      effects: [
        scope.type === 'team'
          ? `Makes ${changes} live team-wide for ${scope.displayName} immediately.`
          : `Makes ${changes} live for ${scope.displayName} immediately.`,
      ],
      // An approval covers the draft the person saw: its contents, not when
      // it was saved. The API can only activate whatever the draft is now, so
      // a change between this read and the activation below still goes live;
      // the window is one request.
      digest: draftDigest(draft),
    },
    parsed.flags,
    { legacy: { stopExitCode: 1, stopStatus: 'error', declineExitCode: 0 } }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  try {
    const updateStamp = stamp();
    output.spinner('Publishing to production');

    await activateFirewallConfig(client, scope, 'draft');

    output.log(
      `${chalk.cyan('Success!')} Firewall config published to production ${chalk.gray(updateStamp())}`
    );

    return 0;
  } catch (e: unknown) {
    return failPublish(client, e, scope);
  }
}

function failPublish(client: Client, e: unknown, scope: FirewallScope): number {
  output.stopSpinner();
  const owasp = failOwaspPlanGate(client, e, scope);
  if (owasp !== null) return owasp;
  const priority = failPriorityProjectGate(client, e, scope);
  if (priority !== null) return priority;
  const msg = mapFirewallApiError(
    e,
    scope,
    'Failed to publish firewall config'
  );
  if (client.nonInteractive) {
    outputAgentError(client, {
      status: 'error',
      reason: 'api_error',
      message: msg,
      next: [{ command: withGlobalFlags(client, 'firewall publish', scope) }],
    });
    process.exit(1);
    return 1;
  }
  output.error(msg);
  return 1;
}
