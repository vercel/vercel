import type Client from '../../util/client';
import output from '../../output-manager';
import { buildCommandWithGlobalFlags } from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { isArgumentError, parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { countPendingPageIntegrityResources } from '../../util/page-integrity/api';
import { heading, row } from '../../util/page-integrity/detail';
import {
  formatBlocking,
  formatMonitoring,
  getPageIntegrityEnabledState,
} from '../../util/page-integrity/format';
import {
  formatEnforcementWarning,
  formatNewResources,
  formatNotifications,
  notificationsEnabled,
} from '../../util/page-integrity/status-format';
import type { PageIntegrityPendingCounts } from '../../util/page-integrity/types';
import { PageIntegrityTelemetryClient } from '../../util/telemetry/commands/page-integrity';
import { printNextPageCommand } from '../../util/pagination';
import { statusCommand } from './command';
import { pageIntegrityError, resolvePageIntegrityContext } from './shared';

const help = 'vercel page-integrity status --help';

// The order the next step picks from when more than one kind needs review.
const reviewOrder = ['scripts', 'connections', 'headers'] as const;

/**
 * `typed` is the word the user typed for the subcommand, or `default` when
 * they ran `vercel page-integrity` on its own. `positionals` are the arguments
 * after it.
 */
export default async function status(
  client: Client,
  json: boolean,
  typed: string,
  positionals: string[]
): Promise<number> {
  let parsed;
  try {
    parsed = parseArguments(
      client.argv.slice(2),
      getFlagsSpecification(statusCommand.options)
    );
  } catch (error) {
    if (!isArgumentError(error)) throw error;
    return pageIntegrityError(
      client,
      json,
      {
        reason: 'invalid_arguments',
        message: error.message,
        next: [{ command: help }],
      },
      2
    );
  }
  const { flags } = parsed;
  if (positionals.length > 0) {
    return pageIntegrityError(
      client,
      json,
      {
        reason: 'invalid_arguments',
        message: 'Page Integrity status does not accept positional arguments.',
        next: [{ command: help }],
      },
      2
    );
  }
  const telemetry = new PageIntegrityTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliSubcommandStatus(typed);
  telemetry.trackCliFlagJson(flags['--json']);
  telemetry.trackCliOptionProject(flags['--project']);

  const failureMessage = "Couldn't get Page Integrity status.";
  const context = await resolvePageIntegrityContext(client, {
    json,
    project: flags['--project'],
    helpCommand: help,
    failureMessage,
    progress: 'Fetching Page Integrity status…',
  });
  if (typeof context === 'number') return context;
  const {
    project: { target, displayName },
    config,
  } = context;

  // The dashboard hides the counts when Page Integrity is turned off. Like
  // the dashboard, any failed count still shows the rest of the status.
  let counts: PageIntegrityPendingCounts | null = null;
  let countsFailed = false;
  if (config.enabled) {
    try {
      counts = await countPendingPageIntegrityResources(client, target);
    } catch (error) {
      output.debug(`Couldn't count pending resources: ${error}`);
      countsFailed = true;
    }
  }

  const state = getPageIntegrityEnabledState(config);
  // Skip warnings while Page Integrity is off so they don't contradict the
  // Disabled rows.
  const enforcementWarnings = config.enabled
    ? (config.enforcementWarnings ?? [])
    : [];
  const warnings = [
    ...(countsFailed
      ? [
          {
            reason: AGENT_REASON.INCOMPLETE_RESULTS,
            message:
              "Couldn't load how many resources need review. Run the command again to retry.",
          },
        ]
      : []),
    ...enforcementWarnings.flatMap(warning => {
      const message = formatEnforcementWarning(warning);
      return message ? [{ reason: AGENT_REASON.STRICT_DYNAMIC, message }] : [];
    }),
  ];
  if (json) {
    client.stdout.write(
      `${JSON.stringify({
        configuration: state,
        newResourceBlockingPolicy: config.newResourceBlockingPolicy ?? null,
        notifications: { enabled: notificationsEnabled(config) },
        needsReview: counts,
        enforcementWarnings,
        warnings,
      })}\n`
    );
    return 0;
  }

  output.stopSpinner();
  output.print(`${row('Project', displayName)}\n`);
  const lines = [
    row('Monitoring', formatMonitoring(state)),
    row('Blocking', formatBlocking(state)),
    row(
      'New Resources',
      formatNewResources(state, config.newResourceBlockingPolicy)
    ),
    row('Notifications', formatNotifications(config)),
  ];
  if (counts) {
    lines.push(
      '',
      heading('Needs Review'),
      row('Scripts', String(counts.scripts)),
      row('Headers', String(counts.headers)),
      row('Connections', String(counts.connections))
    );
  }
  client.stdout.write(`${lines.join('\n')}\n`);

  for (const { message } of warnings) {
    output.print('\n');
    output.warning(message);
  }
  const next = counts && reviewOrder.find(kind => counts[kind] > 0);
  if (counts && next) {
    output.print('\n');
    printNextPageCommand(
      buildCommandWithGlobalFlags(
        client.argv,
        `page-integrity ${next} list --status pending`,
        undefined,
        { preserveProject: true }
      ),
      `Review pending ${next}`
    );
  }
  return 0;
}
