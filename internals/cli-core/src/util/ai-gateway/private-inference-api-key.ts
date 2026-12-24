import type Client from '../client';
import { AGENT_REASON } from '../agent-output-constants';
import { readStdinText } from '../input/read-standard-input';
import { privateInferenceStep, type Failure } from './private-inference-output';

const MAX_API_KEY_BYTES = 16 * 1024;

/** Reads the key from stdin for `--api-key -` (never a terminal); failures omit the key. */
export async function readApiKeyOption(
  client: Client,
  value: string | undefined,
  write: { verb: 'create' | 'update'; slug: string }
): Promise<{ apiKey?: string } | { failure: Failure }> {
  if (value === undefined) return {};
  const recovery =
    write.verb === 'create'
      ? 'Pipe the key to --api-key -, or leave out --api-key to enter it at a masked prompt.'
      : 'Pipe the key to --api-key -, such as from a file or a secret manager.';
  const usage = (message: string, next?: Failure['next']) => ({
    failure: {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message,
      recovery,
      next,
    },
  });
  // Refused before the team is chosen, since a missing scope's retry commands repeat argv.
  if (value !== '-') {
    const template = [
      ...['providers', write.verb, write.slug],
      ...(write.verb === 'create' ? ['--base-url', '<URL>'] : []),
      ...['--api-key', '-'],
    ];
    return usage(
      `Can't ${write.verb} private provider ${write.slug}. --api-key takes only -, never the key itself.`,
      [privateInferenceStep(client, template, 'Run it with the key on stdin')]
    );
  }
  if (client.stdin.isTTY) {
    return usage("Can't read the API key from stdin. Stdin is a terminal.");
  }
  let apiKey;
  try {
    apiKey = await readStdinText(client.stdin, MAX_API_KEY_BYTES);
  } catch {
    const message = "Couldn't read the API key from stdin.";
    return { failure: { reason: AGENT_REASON.STDIN_ERROR, message } };
  }
  if (!apiKey.trim()) {
    return usage(
      `Can't ${write.verb} private provider ${write.slug}. The API key is empty.`
    );
  }
  return { apiKey };
}

export async function promptApiKey(client: Client): Promise<string> {
  const answer = await client.input.password({
    message: 'API key?',
    mask: true,
    validate: value => (value.trim() ? true : 'Enter an API key.'),
  });
  return answer.trim();
}
