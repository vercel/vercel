import chalk from 'chalk';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { writeJsonError } from '../../util/observability/jsonl';
import { getCommandNamePlain } from '../../util/pkg-name';
import { recordCliError } from '../../util/telemetry/cli-error';
import { DoctorTelemetryClient } from '../../util/telemetry/commands/doctor';
import { remoteText } from '../../util/output/remote-text';
import table from '../../util/output/table';
import output from '../../output-manager';
import { doctorCommand } from './command';
import {
  checkAccount,
  checkCli,
  checkVercelJson,
  checkVercelStatus,
  type Check,
  type CheckId,
  type CheckStatus,
  type NextStep,
} from './checks';

const LABELS: Record<CheckId, string> = {
  cli_version: 'CLI version',
  cli_install: 'CLI install',
  installs_on_path: 'Installs on PATH',
  login: 'Login',
  team: 'Team',
  project: 'Project',
  vercel_json: 'vercel.json',
  vercel_status: 'Vercel status',
};

const STATUSES: Record<
  CheckStatus,
  { label: string; tone: 'success' | 'pending' | 'error' | 'muted' }
> = {
  ok: { label: 'OK', tone: 'success' },
  warning: { label: 'Warning', tone: 'pending' },
  failed: { label: 'Failed', tone: 'error' },
  skipped: { label: 'Skipped', tone: 'muted' },
};

/**
 * Runs one group of checks. A doctor that crashes tells nobody anything, so
 * an unexpected error skips that group's checks instead of ending the run.
 */
async function runGroup(
  ids: CheckId[],
  run: () => Promise<Check | Check[]>
): Promise<Check[]> {
  try {
    const result = await run();
    return Array.isArray(result) ? result : [result];
  } catch (err) {
    const error = remoteText(err instanceof Error ? err.message : String(err));
    return ids.map(id => ({
      id,
      status: 'skipped',
      message: "Couldn't run this check",
      detail: error,
      next: [],
      data: { error },
    }));
  }
}

export async function runChecks(
  client: Client,
  { scope }: { scope?: string } = {}
): Promise<Check[]> {
  const groups = await Promise.all([
    runGroup(['cli_version', 'cli_install', 'installs_on_path'], () =>
      checkCli(client)
    ),
    runGroup(['login', 'team', 'project'], () => checkAccount(client, scope)),
    runGroup(['vercel_json'], () => checkVercelJson(client)),
    runGroup(['vercel_status'], () => checkVercelStatus(client)),
  ]);
  return groups.flat();
}

function formatTable(client: Client, checks: Check[]): string {
  const headers = ['Check', 'Status', 'Details'];
  // Details can hold text from files a repository ships, such as a project
  // ID or a vercel.json error. Control characters, tabs, and newlines in it
  // would forge rows, so each line is made safe before it's laid out.
  const lines = (c: Check) =>
    [c.message, ...[c.detail ?? []].flat()]
      .filter(Boolean)
      .map(line => remoteText(line));

  // A non-TTY stdout gets one tab-separated line per check, without color.
  if (!client.stdout.isTTY) {
    return `${[
      headers,
      ...checks.map(c => [
        LABELS[c.id],
        STATUSES[c.status].label,
        lines(c).join('; '),
      ]),
    ]
      .map(row => row.join('\t'))
      .join('\n')}\n`;
  }

  const rows = checks.map(c => {
    const { label, tone } = STATUSES[c.status];
    return [
      LABELS[c.id],
      output.formatStatus(label, tone),
      lines(c).join('\n'),
    ];
  });
  return `${table([headers.map(header => chalk.bold(header)), ...rows], {
    hsep: 3,
  })
    .split('\n')
    .map(line => `  ${line}`.trimEnd())
    .join('\n')}\n`;
}

function formatSummary(checks: Check[]): string {
  const count = (status: CheckStatus) =>
    checks.filter(c => c.status === status).length;
  const failed = count('failed');
  const warnings = count('warning');
  const skipped = count('skipped');
  const skippedText = skipped > 0 ? `${skipped} skipped` : '';

  if (failed === 0 && warnings === 0) {
    return skippedText
      ? `No problems found. ${skippedText}.`
      : 'No problems found.';
  }
  return `${[
    failed > 0 && `${failed} failed`,
    warnings > 0 && `${warnings} ${warnings === 1 ? 'warning' : 'warnings'}`,
    skippedText,
  ]
    .filter(Boolean)
    .join(', ')}.`;
}

/** Fixes for failed checks first, then warnings, each command once. */
function getNextSteps(checks: Check[]): NextStep[] {
  const steps = new Map<string, NextStep>();
  for (const status of ['failed', 'warning'] as const) {
    for (const c of checks) {
      if (c.status !== status) continue;
      for (const step of c.next) {
        if (!steps.has(step.command)) steps.set(step.command, step);
      }
    }
  }
  return [...steps.values()];
}

function toJson(checks: Check[]) {
  const count = (status: CheckStatus) =>
    checks.filter(c => c.status === status).length;
  return {
    checks: checks.map(({ id, status, message, next, data }) => ({
      id,
      status,
      message,
      next: next.map(({ command, argv }) => ({ command, argv })),
      data,
    })),
    summary: {
      ok: count('ok'),
      warning: count('warning'),
      failed: count('failed'),
      skipped: count('skipped'),
    },
  };
}

export default async function doctor(client: Client): Promise<number> {
  // Doctor runs in directories that nobody has checked. A program that starts
  // there by its bare name can be a file that the directory supplies. So each
  // lookup of this run finds the repository without Git: the link, the team,
  // and the scope of a crash report.
  client.filesystemOnlyRepoDiscovery = true;

  const telemetry = new DoctorTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const argv = client.argv.slice(2);
  let jsonOutput = argv.includes('--json');

  const usageError = (message: string): number => {
    const help = getCommandNamePlain('doctor --help');
    if (jsonOutput) {
      return writeJsonError(client, {
        status: 'error',
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message,
        next: [{ command: help }],
      });
    }
    recordCliError({ code: AGENT_REASON.INVALID_ARGUMENTS });
    output.fatal(message);
    output.print(`\n  See all options:\n    ${help}\n`);
    return 2;
  };

  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(doctorCommand.options)
    );
  } catch (err) {
    return usageError(err instanceof Error ? err.message : String(err));
  }

  jsonOutput = parsedArgs.flags['--json'] === true;
  telemetry.trackCliFlagJson(parsedArgs.flags['--json']);

  // args[0] is `doctor`; the command takes no arguments.
  const extra = parsedArgs.args.slice(1);
  if (extra.length > 0) {
    return usageError(
      `Unexpected argument ${remoteText(extra[0])}. vercel doctor takes no arguments.`
    );
  }

  // Doctor reports what's wrong; it never asks a question or starts a login.
  // Non-interactive mode keeps an expired saved login from starting one, and
  // a team that needs SAML fails the check instead of opening a browser.
  client.nonInteractive = true;
  client.reauthenticate = async error => {
    throw error;
  };

  if (!jsonOutput) {
    output.spinner('Checking your setup…');
  }
  // Startup leaves the scope to doctor; see `checkAccount`.
  const scope =
    parsedArgs.flags['--scope'] ??
    parsedArgs.flags['--team'] ??
    client.localConfig?.scope;
  const checks = await runChecks(client, { scope });
  output.stopSpinner();
  telemetry.trackCheckResults(checks);
  const installs = checks.find(c => c.id === 'installs_on_path')?.data
    .installs as Array<{ method: string | null }> | null | undefined;
  if (installs) {
    telemetry.trackPathInstalls(
      installs.map(({ method }) => ({ installer: method === 'installer' }))
    );
  }

  if (jsonOutput) {
    client.stdout.write(
      `${JSON.stringify(toJson(checks), null, client.stdout.isTTY ? 2 : undefined)}\n`
    );
    return 0;
  }

  // A blank line after the version banner, like `vercel health`.
  client.stdout.write(`\n${formatTable(client, checks)}`);
  output.print(`\n  ${formatSummary(checks)}\n`);

  const steps = getNextSteps(checks);
  if (steps.length > 0) {
    output.print(
      `\n  Next steps:\n${steps
        .map(step => `  ${step.label}:\n    ${chalk.cyan(step.command)}\n`)
        .join('\n')}`
    );
  }
  return 0;
}
