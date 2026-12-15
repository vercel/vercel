import type { Options as RetryOptions } from 'async-retry';
import { APIError } from './api-error.js';
import retry from 'async-retry';

export interface RequestOptions {
  onRetry?(error: any, options: RequestOptions): void;
  retry?: Partial<RetryOptions>;
  isRetryable?(response: Response): boolean;
  retryNetworkErrors?: boolean;
}

export function withRetry<T extends RequestInit>(
  rawFetch: (url: URL | string, init?: T) => Promise<Response>
) {
  return async (
    url: URL | string,
    opts: T & RequestOptions = <T & RequestOptions>{}
  ) => {
    const retryOpts = Object.assign(
      {
        minTimeout: 400,
        retries: 2,
        factor: 2,
      },
      opts.retry
    );

    if (opts.onRetry) {
      retryOpts.onRetry = (error, attempts) => {
        opts.onRetry!(error, opts);
        if (opts.retry && opts.retry.onRetry) {
          opts.retry.onRetry(error, attempts);
        }
      };
    }

    try {
      return (await retry(async (bail, attempt) => {
        try {
          if (opts.signal?.aborted) {
            return bail(opts.signal.reason || new Error('Request aborted'));
          }
          const response = await rawFetch(url, opts);

          if (opts.isRetryable?.(response) === false) {
            return response;
          }

          if (response.status === 429) {
            const retryAfter = Number(response.headers.get('Retry-After'));

            if (retryAfter > 20) {
              return bail(new APIError(response));
            }

            const hasRetriesRemaining =
              retryOpts.forever || attempt <= retryOpts.retries;
            if (retryAfter > 0 && hasRetriesRemaining) {
              await waitForRetry(retryAfter * 1000, opts.signal);
            }

            throw new APIError(response);
          }

          if (response.status >= 500 && response.status < 600) {
            throw new APIError(response);
          }

          return response;
        } catch (error) {
          if (isAbortError(error)) {
            return bail(error);
          }

          if (opts.signal?.aborted) {
            return bail(opts.signal.reason || new Error('Request aborted'));
          }

          if (
            opts.retryNetworkErrors === false &&
            !(error instanceof APIError)
          ) {
            return bail(error);
          }

          throw error;
        }
      }, retryOpts)) as Response;
    } catch (error) {
      if (error instanceof APIError) {
        return error.response;
      }

      throw error;
    }
  };
}

async function waitForRetry(delay: number, signal?: AbortSignal | null) {
  if (signal?.aborted) {
    throw signal.reason || new Error('Request aborted');
  }

  await new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timeout);
      reject(signal?.reason || new Error('Request aborted'));
    };

    const timeout = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(null);
    }, delay);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isAbortError(error: unknown): error is Error {
  return (
    error !== undefined &&
    error !== null &&
    (error as Error).name === 'AbortError'
  );
}
