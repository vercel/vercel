import type Client from '../client';
import { parseRetryAfterHeaderAsMillis } from '../errors-ts';
import fetch, { type Response } from '../fetch';
import { warnRetryAfterWait } from '../rate-limit-retry';
import sleep from '../sleep';
import { DescribeError } from './error';

const attempts = 3;

export function downloadLayer(client: Client, url: string) {
  return client.retry(
    (bail, attempt) =>
      client.withTrace('vc.cli.describe.layer_download', async trace => {
        trace?.span.setAttributes({
          attempt: String(attempt),
          http_method: 'GET',
        });
        if (attempt > 1) await sleep(Math.random() * 1000);
        let response: Response | undefined;
        try {
          const res = await fetch(url, {
            signal: AbortSignal.timeout(60_000),
          });
          response = res;
          trace?.span.setAttributes({
            http_status_code: String(res.status),
          });
          if (res.ok) {
            return new Uint8Array(
              await client.withTrace('vc.cli.describe.layer_body', () =>
                res.arrayBuffer()
              )
            );
          }
        } catch (error) {
          await response?.body?.cancel().catch(() => {});
          const reason =
            error instanceof Error && error.name === 'TimeoutError'
              ? 'timeout'
              : 'network_error';
          trace?.span.setAttributes({ failure_reason: reason });
          // Transport errors can contain the signed URL. Keep them out of
          // client.retry's debug logging as well as the final error.
          throw downloadError(attempt, reason);
        }

        await response.body?.cancel().catch(() => {});
        trace?.span.setAttributes({ failure_reason: 'http_error' });
        const error = downloadError(attempt, `HTTP ${response.status}`);
        if (
          response.status !== 408 &&
          response.status !== 429 &&
          response.status < 500
        ) {
          return bail(error);
        }

        const retryAfter = parseRetryAfterHeaderAsMillis(
          response.headers.get('retry-after')
        );
        if (
          client.noRetry &&
          (response.status === 429 || retryAfter !== undefined)
        ) {
          return bail(error);
        }
        // Do not retry sooner than requested or let a remote header cause an
        // unbounded wait. The caller can rerun describe when the service recovers.
        if (retryAfter !== undefined && retryAfter > 60_000) return bail(error);
        if (attempt < attempts && retryAfter) {
          warnRetryAfterWait({
            status: response.status,
            waitMs: retryAfter,
            retryAfterMs: retryAfter,
            attempt,
            maxRetries: attempts - 1,
          });
          await sleep(retryAfter);
        }
        throw error;
      }),
    { retries: attempts - 1 }
  ) as Promise<Uint8Array>;
}

function downloadError(attempt: number, reason: string) {
  return new DescribeError(
    'layer_download_failed',
    `Could not download a required runtime layer.\n  Cause: ${reason}\n  Attempts: ${attempt}\nRetry this describe command.`
  );
}
