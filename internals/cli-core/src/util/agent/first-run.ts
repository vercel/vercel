import ciInfo from 'ci-info';
import output from '../../output-manager';
import type Client from '../client';
import { markOnboardingSeen } from '../config/mark-onboarding-seen';
import { isGuidanceEnabled } from '../guidance/is-enabled';
import { wantsMachineReadableOutput } from '../output-format';
import type { RootTelemetryClient } from '../telemetry/root';

interface AgentRun {
  command: string | undefined;
  subcommand: string | undefined;
  exitCode: number | undefined;
  helpRequested: boolean;
  cliArgs: readonly string[];
  wroteJson: boolean;
}

export function offerAgentOnboarding(
  client: Client,
  {
    command,
    subcommand,
    exitCode,
    helpRequested,
    cliArgs,
    wroteJson,
  }: AgentRun,
  telemetry: Pick<RootTelemetryClient, 'trackAgentOnboardingShown'>
): void {
  if (
    !client.isAgent ||
    client.config.agentOnboardingSeen !== false ||
    exitCode !== 0 ||
    !command ||
    ciInfo.isCI ||
    helpRequested ||
    !isGuidanceEnabled(client, undefined, true)
  ) {
    return;
  }

  // The dashboard guide checks the version and account before agent setup.
  // Background workers also inherit agent detection.
  if (
    command === 'login' ||
    command === 'signup' ||
    command === 'whoami' ||
    (command === 'version' && (!subcommand || subcommand === 'check')) ||
    (command === 'telemetry' && subcommand === 'flush')
  ) {
    return;
  }

  // Explicit setup replaces the offer, even if the agent requested JSON.
  if (command === 'setup' || command === 'mcp') {
    if (!cliArgs.includes('--dry-run')) {
      markOnboardingSeen(client, 'agentOnboardingSeen');
    }
    return;
  }

  if (
    wroteJson ||
    client.jsonMode ||
    wantsMachineReadableOutput(command, cliArgs) ||
    output.quiet ||
    // A CI task can finish without a single JSON Lines record.
    (client.nonInteractive && command === 'ci' && subcommand === 'logs')
  ) {
    return;
  }

  output.print(
    '\nIf the user already requested Vercel setup, skip this offer. Otherwise, ask if they want to onboard to Vercel. If they agree, fetch https://vercel.com/get-started.md and follow it.\n'
  );
  markOnboardingSeen(client, 'agentOnboardingSeen');
  telemetry.trackAgentOnboardingShown();
}
