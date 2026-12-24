import plural from 'pluralize';
import type Client from '../../util/client';
import { printError } from '../../util/error';
import output from '../../output-manager';
import * as blob from '@vercel/blob';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { setTtlSubcommand } from './command';
import { BlobSetTtlTelemetryClient } from '../../util/telemetry/commands/blob/set-ttl';
import { getCommandName } from '../../util/pkg-name';
import { blobOpts, type BlobRWToken } from '../../util/blob/token';
import { validateTtlDays } from '../../util/blob/ttl';
import { canPrompt } from '../../util/can-prompt';
import {
  type AgentErrorPayload,
  buildCommandWithYes,
  outputAgentError,
  writeAgentError,
} from '../../util/agent-output';
import { getExitCodeForReason } from '../../util/agent-output-constants';

type SetTtlOutcome = 'updated' | 'cleared' | 'failed';

export default async function setTtl(
  client: Client,
  argv: string[],
  auth: BlobRWToken
): Promise<number> {
  const telemetryClient = new BlobSetTtlTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  const flagsSpecification = getFlagsSpecification(setTtlSubcommand.options);

  let parsedArgs: ReturnType<typeof parseArguments<typeof flagsSpecification>>;
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const {
    args: urlsOrPathnames,
    flags: {
      '--ttl-days': ttlDays,
      '--clear-ttl': clearTtl,
      '--json': asJson,
      '--yes': yes,
    },
  } = parsedArgs;

  if (urlsOrPathnames.length === 0) {
    printError(
      `Missing required argument: ${getCommandName(
        'blob set-ttl urlOrPathname [...urlOrPathname] --ttl-days <days> | --clear-ttl'
      )}`
    );
    return 2;
  }

  if (Boolean(clearTtl) === (ttlDays !== undefined)) {
    printError('Pass exactly one of --ttl-days or --clear-ttl');
    return 2;
  }

  const ttlDaysError = validateTtlDays(ttlDays);
  if (ttlDaysError) {
    printError(ttlDaysError);
    return 2;
  }

  telemetryClient.trackCliArgumentUrlsOrPathnames(urlsOrPathnames);
  telemetryClient.trackCliOptionTtlDays(ttlDays);
  telemetryClient.trackCliFlagClearTtl(clearTtl);
  telemetryClient.trackCliFlagJson(asJson);
  telemetryClient.trackCliFlagYes(yes);

  // A TTL counts from upload, so setting one can delete blobs that are already
  // older than it. Clearing a TTL only keeps data, so it never asks.
  if (ttlDays !== undefined && !yes) {
    const target =
      urlsOrPathnames.length === 1
        ? urlsOrPathnames[0]
        : plural('blob', urlsOrPathnames.length, true);
    // `--json` never prompts, so it needs `--yes` like a run without a terminal.
    if (canPrompt(client) && !asJson) {
      if (urlsOrPathnames.length > 1) {
        for (const url of urlsOrPathnames.slice(0, 5)) {
          output.print(`  ${url}\n`);
        }
        if (urlsOrPathnames.length > 5) {
          output.print(`  and ${urlsOrPathnames.length - 5} more\n`);
        }
      }
      const confirmed = await client.input.confirm(
        `Delete ${target} ${plural('day', ttlDays, true)} after upload? Blobs already older than that are deleted within a day. This cannot be undone.`,
        false
      );
      if (!confirmed) {
        output.log('Canceled. Nothing was changed.');
        return 130;
      }
    } else {
      const mode = asJson ? 'with --json' : 'in non-interactive mode';
      const payload: AgentErrorPayload = {
        status: 'error',
        reason: 'confirmation_required',
        message: `Can't set the TTL on ${target} without --yes ${mode}. Setting a TTL can delete blobs that are already older than it.`,
        next: [
          {
            command: buildCommandWithYes(client.argv),
            when: 'set the TTL without prompting',
          },
        ],
      };
      if (asJson) {
        writeAgentError(client, payload);
      } else {
        outputAgentError(client, payload);
        output.error(payload.message);
      }
      return getExitCodeForReason('confirmation_required');
    }
  }

  const options = {
    ...blobOpts(auth),
    ttlDays: clearTtl ? null : (ttlDays as number),
  };

  let results: blob.SetTtlBatchResult[];
  try {
    output.debug('Setting blob TTL');
    if (!asJson) {
      output.spinner('Setting blob TTL');
    }
    results =
      urlsOrPathnames.length === 1
        ? [await blob.setTtl(urlsOrPathnames[0], options)]
        : await blob.setTtl(urlsOrPathnames, options);
  } catch (err) {
    printError(err);
    return 1;
  }

  output.stopSpinner();

  const entries = results.map(result =>
    'error' in result
      ? {
          url: result.url,
          pathname: result.pathname,
          outcome: 'failed' as SetTtlOutcome,
          error: result.error,
        }
      : {
          url: result.url,
          pathname: result.pathname,
          ttlDays: result.ttlDays,
          outcome: (clearTtl ? 'cleared' : 'updated') as SetTtlOutcome,
        }
  );
  const failed = entries.filter(entry => entry.outcome === 'failed').length;
  const succeeded = entries.length - failed;

  if (asJson) {
    const payload = {
      results: entries,
      summary: { succeeded, failed, skipped: 0, unknown: 0 },
    };
    client.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    for (const entry of entries) {
      if (entry.outcome === 'failed') {
        output.error(`${entry.url}: ${entry.error?.message}`);
      } else if (entry.outcome === 'cleared') {
        output.success(`TTL removed from ${entry.url}`);
      } else {
        output.success(
          `${entry.url} will be deleted ${entry.ttlDays} days after upload`
        );
      }
    }
    if (failed > 0 && entries.length > 1) {
      output.error(
        `${clearTtl ? 'Cleared' : 'Set'} the TTL on ${succeeded} of ${entries.length} blobs. ${failed} failed.`
      );
    }
  }

  return failed > 0 ? 1 : 0;
}
