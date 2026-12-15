/**
 * Shared by commands that read public content from vercel.com, such as
 * `vercel kb` and `vercel docs`: fetching it, turning failures into errors
 * with a `reason`, and reporting those errors as human output or JSON.
 */
import type Client from './client';
import output from '../output-manager';
import fetch, { type Response } from './fetch';
import ua from './ua';
import {
  AGENT_REASON,
  AGENT_STATUS,
  getExitCodeForReason,
} from './agent-output-constants';
import { omitGlobalFlagsFromArgs } from './agent-output';
import {
  jsonNextStep,
  writeJsonFailure,
  type JsonWarning,
} from './json-output';
import { remoteText } from './output/remote-text';

/** A failure with its `reason`, ready for a human error or a JSON document. */
export class VercelContentError extends Error {
  constructor(
    readonly reason: string,
    message: string,
    readonly options: {
      data?: Record<string, unknown>;
      retryable?: boolean;
    } = {}
  ) {
    super(message);
    this.name = 'VercelContentError';
  }
}

/** What a command calls its content in errors. */
export type VercelContentMessages = {
  /** For a 429, like "Too many requests to the Vercel docs." */
  rateLimited: string;
  /** For any other failed or unreadable response. */
  unexpected: string;
};

/** A GET to vercel.com with the CLI user agent and no authorization. */
export async function requestVercelContent(
  url: URL,
  accept: string
): Promise<Response> {
  try {
    return await fetch(url, {
      headers: { accept, 'user-agent': ua },
    });
  } catch {
    throw new VercelContentError(
      AGENT_REASON.NETWORK_ERROR,
      "Couldn't reach vercel.com. Check your internet connection."
    );
  }
}

/** The error for a response that's unreadable or has an unexpected status. */
export function unexpectedResponse(
  messages: VercelContentMessages,
  status?: number
): VercelContentError {
  return new VercelContentError(
    AGENT_REASON.API_ERROR,
    messages.unexpected,
    status === undefined ? {} : { data: { status } }
  );
}

/** The error for a failed response: rate limited, or unexpected. */
export function responseError(
  response: Response,
  messages: VercelContentMessages
): VercelContentError {
  if (response.status === 429) {
    return new VercelContentError(
      AGENT_REASON.RATE_LIMITED,
      messages.rateLimited,
      { retryable: true }
    );
  }
  return unexpectedResponse(messages, response.status);
}

/** A successful response's JSON body. */
export async function readJson(
  response: Response,
  messages: VercelContentMessages
): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw unexpectedResponse(messages);
  }
}

/**
 * A page's Markdown from its public `.md` URL. A 404 throws the error
 * `notFound` returns.
 */
export async function fetchMarkdown(
  url: URL,
  messages: VercelContentMessages,
  notFound: () => VercelContentError
): Promise<string> {
  const response = await requestVercelContent(url, 'text/markdown');
  if (response.status === 404) throw notFound();
  if (!response.ok) throw responseError(response, messages);
  try {
    return await response.text();
  } catch {
    throw unexpectedResponse(messages);
  }
}

/**
 * Markdown for stdout: exact bytes when piped, and on a terminal without
 * escape or control characters, since the text comes from a server. Line
 * breaks and tabs are kept so code blocks still line up.
 */
export function markdownForStdout(client: Client, markdown: string): string {
  const text = client.stdout.isTTY
    ? markdown
        .split('\n')
        .map(line => line.split('\t').map(remoteText).join('\t'))
        .join('\n')
    : markdown;
  return text.endsWith('\n') ? text : `${text}\n`;
}

/**
 * The longest query a content search accepts: `vercel docs search`,
 * `vercel kb search`, and `vercel templates search`. Shared so a query one
 * command suggests for another is always one the other takes.
 */
export const MAX_SEARCH_QUERY_LENGTH = 200;

/** The command to run after an error, and the instruction that introduces it. */
export type Recovery = {
  label: string;
  args: string[];
  when?: string;
  /**
   * Set when `args` carries the user's own words, so a word such as `<div>`
   * stays quoted instead of being read as a placeholder.
   */
  literal?: true;
};

type FailOptions = {
  data?: Record<string, unknown>;
  retryable?: boolean;
  recovery?: Recovery;
};

/**
 * Reports a command's failures as a human error with its recovery command,
 * or as a JSON failure document. `state` is read when a failure is reported,
 * so the command can switch to JSON or narrow its help after parsing.
 */
export function createFailureReporter(
  client: Client,
  state: {
    json: () => boolean;
    helpArgs: () => string[];
    warnings: JsonWarning[];
  }
) {
  const rerun: Recovery = {
    label: 'Run the command again',
    args: omitGlobalFlagsFromArgs(client.argv.slice(2)),
    literal: true,
  };

  // Keeps <placeholders> readable instead of shell-quoting them. The user's
  // own words stay quoted: an unquoted `<div>` is a shell redirection.
  const nextStep = (recovery: Recovery) => {
    const step = jsonNextStep(client, recovery.args, recovery.when);
    return recovery.literal
      ? step
      : { ...step, command: step.command.replace(/'(<[a-z]+>)'/g, '$1') };
  };

  const fail = (
    reason: string,
    message: string,
    options: FailOptions = {}
  ): number => {
    output.stopSpinner();
    const exitCode = getExitCodeForReason(reason);
    const { recovery } = options;
    if (state.json()) {
      const next = recovery ? [nextStep(recovery)] : undefined;
      return writeJsonFailure(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason,
          message,
          ...(next ? { next } : {}),
          ...(options.data ? { data: options.data } : {}),
          ...(options.retryable ? { retryable: true } : {}),
          ...(state.warnings.length ? { warnings: state.warnings } : {}),
        },
        exitCode
      );
    }
    output.fatal(message);
    if (recovery) {
      output.print(
        `\n  ${recovery.label}:\n    ${nextStep(recovery).command}\n`
      );
    }
    return exitCode;
  };

  const usageError = (
    message: string,
    reason: string = AGENT_REASON.INVALID_ARGUMENTS
  ) =>
    fail(reason, message, {
      recovery: { label: 'See all options', args: state.helpArgs() },
    });

  /** Reports a content error, with `notFound` as the recovery for a 404. */
  const failWithError = (
    error: VercelContentError,
    notFound?: Recovery
  ): number => {
    const recovery: Recovery | undefined =
      error.reason === AGENT_REASON.RATE_LIMITED
        ? { ...rerun, label: 'Wait a few seconds, then run it again' }
        : error.reason === AGENT_REASON.NETWORK_ERROR
          ? rerun
          : error.reason === AGENT_REASON.NOT_FOUND
            ? notFound
            : error.reason === AGENT_REASON.API_ERROR
              ? { label: 'Check the Vercel status', args: ['health'] }
              : undefined;
    return fail(error.reason, error.message, { ...error.options, recovery });
  };

  return { fail, usageError, nextStep, failWithError };
}
