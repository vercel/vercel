import { resolve } from 'node:path';
import { argvHasNonInteractive } from '../../util/agent-output';
import type Client from '../../util/client';
import { packageName } from '../../util/pkg-name';
import { quoteArg } from '../../util/flags/quote-arg';
import { hasTokenArg, TOKEN_PLACEHOLDER } from '../../util/redact-args';
import type { JsonNextStep } from '../../util/json-output';
import type { TemplateError } from './errors';

/** Build recovery argv from validated context, never from arbitrary error text. */
export function templateResumeCommand(
  client: Client,
  identifier: string,
  flags: Record<string, unknown>,
  error: TemplateError
): JsonNextStep | undefined {
  const runId = error.data.runId;
  if (
    error.reason === 'invalid_run' ||
    typeof runId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      runId
    ) ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(identifier)
  )
    return;
  const argv = [
    packageName,
    'templates',
    'deploy',
    identifier,
    '--resume',
    runId,
  ];
  const team =
    error.data.teamId ??
    client.config?.currentTeam ??
    flags['--scope'] ??
    flags['--team'];
  if (typeof team === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(team))
    argv.push('--scope', team);
  const cwd = client.cwd;
  if (cwd && !/[\x00-\x1f\x7f]/.test(cwd)) argv.push('--cwd', cwd);
  for (const flag of ['--config', '--global-config', '--local-config']) {
    const value = flags[flag];
    if (typeof value === 'string' && !/[\x00-\x1f\x7f]/.test(value))
      argv.push(
        flag,
        resolve(
          flag === '--config'
            ? cwd || process.cwd()
            : client.invocationCwd || cwd || process.cwd(),
          value
        )
      );
  }
  if (typeof flags['--api'] === 'string') {
    try {
      const api = new URL(flags['--api']);
      if (
        ['http:', 'https:'].includes(api.protocol) &&
        !api.username &&
        !api.password &&
        !api.search &&
        !api.hash
      )
        argv.push(
          '--api',
          api.toString(),
          // As in `stripSensitiveAuthArgs`: the token this run passed, by name.
          ...(hasTokenArg(client.argv.slice(2))
            ? ['--token', TOKEN_PLACEHOLDER]
            : [])
        );
    } catch {
      /* An invalid API override is never a suggested command. */
    }
  }
  if (flags['--yes']) argv.push('--yes');
  // Some recovery needs a person at a terminal (e.g. a browser setup).
  const interactiveResume = error.data.interactiveResume === true;
  if (
    !interactiveResume &&
    (flags['--non-interactive'] !== undefined ||
      client.argv.includes('--no-non-interactive'))
  )
    argv.push(
      argvHasNonInteractive(client.argv)
        ? '--non-interactive'
        : '--non-interactive=false'
    );
  if (client.jsonMode && !interactiveResume) argv.push('--json');
  const when = interactiveResume
    ? 'In an interactive terminal, to set the connector up again'
    : error.data.pending || error.data.operation
      ? 'After inspecting the pending operation and reconciling its result in the deployment config'
      : error.reason === 'timeout'
        ? 'To continue waiting for the recorded deployments'
        : error.actionRequired
          ? 'After completing the setup or recovery steps described above'
          : 'To continue the recorded run';
  return { command: argv.map(quoteArg).join(' '), argv, when };
}
