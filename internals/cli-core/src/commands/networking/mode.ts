import type Client from '../../util/client';
import { canPromptOnTerminal } from '../../util/can-prompt';

export interface CommandMode {
  json: boolean;
  interactive: boolean;
  stdoutIsTTY: boolean;
  columns: number;
  writesIdToStdout: boolean;
}

export function resolveCommandMode(
  client: Client,
  flags: { '--json'?: boolean }
): CommandMode {
  const json = flags['--json'] === true;
  const interactive = !json && canPromptOnTerminal(client);
  const stdoutIsTTY = Boolean(client.stdout.isTTY);

  return {
    json,
    interactive,
    stdoutIsTTY,
    columns: client.stdout.columns ?? 80,
    writesIdToStdout: !interactive || !stdoutIsTTY,
  };
}
