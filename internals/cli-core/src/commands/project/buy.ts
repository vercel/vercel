import type Client from '../../util/client';
import { routeAddon } from './addon-router';
import { buySubcommand } from './command';
import { buyPriority } from './priority';
import { buyPasswordProtection } from './protection';
import { buySpeedInsightsPlus } from './speed-insights';

/** `vercel project buy <add-on> <name>`: buys a paid add-on for a project. */
export default function buy(client: Client, argv: string[]): Promise<number> {
  return routeAddon(client, argv, buySubcommand, {
    'speed-insights-plus': buySpeedInsightsPlus,
    'password-protection': buyPasswordProtection,
    priority: buyPriority,
  });
}
