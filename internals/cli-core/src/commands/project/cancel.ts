import type Client from '../../util/client';
import { routeAddon } from './addon-router';
import { cancelSubcommand } from './command';
import { cancelPriority } from './priority';
import { cancelPasswordProtection } from './protection';
import { cancelSpeedInsightsPlus } from './speed-insights';

/** `vercel project cancel <add-on> <name>`: stops a paid add-on for a project. */
export default function cancel(
  client: Client,
  argv: string[]
): Promise<number> {
  return routeAddon(client, argv, cancelSubcommand, {
    'speed-insights-plus': cancelSpeedInsightsPlus,
    'password-protection': cancelPasswordProtection,
    priority: cancelPriority,
  });
}
