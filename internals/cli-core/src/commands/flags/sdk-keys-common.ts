import type Client from '../../util/client';
import {
  buildCommandWithGlobalFlags,
  outputAgentError,
} from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { getSdkKeys } from '../../util/flags/sdk-keys';
import type { SdkKey } from '../../util/flags/types';
import { getCommandName } from '../../util/pkg-name';
import output from '../../output-manager';
import { sanitizeGroupValue } from './evaluations';

export const SDK_KEY_EVALUATION_WINDOW_DAYS = 3;

export function sdkKeyNotFoundMessage(hashKey: string): string {
  return `SDK key not found: ${sanitizeGroupValue(hashKey)}. Run ${getCommandName('flags sdk-keys ls --json')} to list keys with their full hashes.`;
}

/**
 * The hash of the SDK key to act on: the argument, or one the person selects.
 * Also returns the project's SDK keys, fetched once, so the caller can look
 * the key up. Without a terminal, a missing argument is an agent error.
 * Returns an exit code when there is nothing to act on.
 */
export async function resolveSdkKeyHash(
  client: Client,
  projectId: string,
  hashKey: string | undefined,
  { subcommand, action }: { subcommand: string; action: string }
): Promise<{ hashKey: string; keys: SdkKey[] } | { exitCode: number }> {
  if (!hashKey && client.nonInteractive) {
    outputAgentError(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        message: `Please provide the SDK key hash to ${action}. Run \`vercel flags sdk-keys ls\` to list keys.`,
        next: [
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              `flags sdk-keys ${subcommand} <hashKey>`
            ),
            when: `${action} an SDK key by hash`,
          },
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              'flags sdk-keys ls'
            ),
            when: 'list SDK keys to find the hash',
          },
        ],
      },
      2
    );
    return { exitCode: 2 };
  }

  output.spinner('Fetching SDK keys...');
  const keys = await getSdkKeys(client, projectId);
  output.stopSpinner();

  if (hashKey) {
    return { hashKey, keys };
  }

  if (keys.length === 0) {
    output.log('No SDK keys found');
    return { exitCode: 0 };
  }

  return {
    keys,
    hashKey: await client.input.select({
      message: `Select an SDK key to ${action}:`,
      choices: keys.map(key => ({
        name: `${key.hashKey.slice(0, 12)}... (${key.type}, ${key.environment}${key.label ? `, ${sanitizeGroupValue(key.label)}` : ''})`,
        value: key.hashKey,
      })),
    }),
  };
}
