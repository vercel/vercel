import type Client from '../../util/client';
import output from '../../output-manager';
import { buildCommandWithYes } from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { fail } from './shared';

const SECRET_OPTION = '--secret';
const STDIN_SECRET = '-';
const URL_OPTION = '--url';
// Quoted like the Environment Variable placeholder, so a shell passes it as
// one argument.
const URL_PLACEHOLDER = '"<url>"';

/**
 * A suggested command keeps the options, not the secrets they carry. The
 * replacements fail if the command runs as is: `--secret -` reads the secret
 * from stdin and rejects an empty one, and `--url` rejects the placeholder.
 */
function redactSensitiveArgs(argv: string[]): string[] {
  const out = [...argv];
  for (let i = 0; i < out.length; i++) {
    const name = out[i].split('=')[0];
    if (name !== SECRET_OPTION && name !== URL_OPTION) continue;
    const inline = out[i] !== name;
    const value = inline ? out[i].slice(name.length + 1) : out[i + 1];
    if (value === undefined) continue;
    const redacted = name === SECRET_OPTION ? STDIN_SECRET : redactUrl(value);
    if (redacted !== value) {
      if (inline) {
        out[i] = `${name}=${redacted}`;
      } else {
        out[i + 1] = redacted;
      }
    }
    if (!inline) i++;
  }
  return out;
}

/**
 * Replaces a URL that can carry a credential, in its user info, path, query
 * or fragment, as the API redacts drain endpoints.
 */
function redactUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return URL_PLACEHOLDER;
  }
  const hasCredentials = Boolean(url.username || url.password);
  const hasPath = `${url.pathname}${url.search}${url.hash}` !== '/';
  return hasCredentials || hasPath ? URL_PLACEHOLDER : value;
}

/**
 * Asks before a destructive change. `--yes` is consent; without it, a run
 * that can't prompt fails with `confirmation_required` and the preview in
 * `data.effects`, so an agent asks a human first.
 *
 * Returns true to go ahead, or the exit code to return.
 */
export async function confirmOrFail(
  client: Client,
  json: boolean,
  opts: {
    yes: boolean;
    interactive: boolean;
    /** Rows printed before the question, on stderr. */
    preview: string[];
    question: string;
    /** The action and its ID for the error, such as `pause drain drn_123`. */
    action: string;
    /** What happens, for the agent's `when`, in lowercase. */
    consequence: string;
    effects: string[];
  }
): Promise<true | number> {
  if (opts.yes) return true;

  if (!opts.interactive) {
    return fail(client, json, {
      reason: AGENT_REASON.CONFIRMATION_REQUIRED,
      message: `Can't ${opts.action} without confirmation in non-interactive mode.`,
      next: [
        {
          command: buildCommandWithYes(redactSensitiveArgs(client.argv)),
          when: `Only after a human approves: ${opts.consequence}`,
          full: true,
        },
      ],
      userActionRequired: true,
      data: { effects: opts.effects },
    });
  }

  output.print(`${opts.preview.join('\n')}\n`);
  const confirmed = await client.input.confirm(opts.question, false);
  if (!confirmed) {
    output.print('  Canceled. Nothing was changed.\n');
    return 130;
  }
  return true;
}
