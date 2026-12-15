import ciInfo from 'ci-info';
import type Client from '../client';
import { wantsMachineReadableOutput } from '../output-format';

/** Shared first-run gate. Optional offers never opt agents in by default. */
export function isInteractiveHumanRun(
  client: Client,
  command: string | undefined,
  { allowAgentOverride = false }: { allowAgentOverride?: boolean } = {}
): boolean {
  const argv = client.argv.slice(2);
  const explicitInteraction =
    allowAgentOverride &&
    (argv.includes('--non-interactive=false') ||
      argv.includes('--no-non-interactive') ||
      (argv.includes('--non-interactive') &&
        argv[argv.indexOf('--non-interactive') + 1] === 'false'));
  return (
    (!client.isAgent || explicitInteraction) &&
    !client.nonInteractive &&
    !ciInfo.isCI &&
    client.stdin.isTTY === true &&
    client.stderr.isTTY === true &&
    !wantsMachineReadableOutput(command, client.argv)
  );
}
