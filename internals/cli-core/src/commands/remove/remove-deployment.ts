import type Client from '../../util/client';
import { isAPIError } from '../../util/errors-ts';
import sleep from '../../util/sleep';

/** Each request gets this long before it counts as a transient failure. */
export const REQUEST_TIMEOUT_MS = 30_000;
/** Attempts per deployment for transient failures (timeouts, network, 5xx). */
export const MAX_ATTEMPTS = 5;
/** Rate-limit waits per deployment before giving up on it. */
export const MAX_RATE_LIMIT_WAITS = 10;
/**
 * A single server-requested wait (429 or 503 `Retry-After`) longer than this
 * fails instead of waiting.
 */
export const MAX_RATE_LIMIT_WAIT_MS = 15 * 60_000;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_CAP_MS = 30_000;
// Spreads workers resuming after a shared rate-limit pause.
const RESUME_JITTER_MS = 2_000;

/**
 * Exponential backoff with full jitter: a random delay between 0 and
 * `min(cap, base * 2^attempt)`.
 */
export function backoffMs(attempt: number): number {
  const ceiling = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** attempt);
  return Math.round(Math.random() * ceiling);
}

/**
 * Rate-limit state shared by every removal in one run. The API limits
 * removals per team, so when one request learns the limit is spent, all of
 * them wait instead of each finding out with its own 429.
 */
export class RateLimitGate {
  private resumeAt = 0;

  constructor(private readonly onPause: (waitMs: number) => void) {}

  /** Pauses all removals until `at` (epoch ms). Announces new pauses once. */
  pauseUntil(at: number) {
    const now = Date.now();
    if (at <= this.resumeAt || at <= now) {
      return;
    }
    const isNewPause = now >= this.resumeAt;
    this.resumeAt = at;
    if (isNewPause) {
      this.onPause(at - now);
    }
  }

  /** Uses `X-RateLimit-*` headers to pause before the next request would 429. */
  observe(headers: { get(name: string): string | null }) {
    const remaining = headers.get('x-ratelimit-remaining');
    const reset = Number(headers.get('x-ratelimit-reset'));
    if (remaining !== '0' || !Number.isFinite(reset) || reset <= 0) {
      return;
    }
    const resetAt = reset * 1000;
    // Ignore resets that are implausible for this clock.
    if (resetAt - Date.now() <= MAX_RATE_LIMIT_WAIT_MS) {
      this.pauseUntil(resetAt);
    }
  }

  /**
   * Waits out the current pause, including any extension another response
   * makes while this one sleeps. Each extension is bounded, so this ends.
   */
  async wait() {
    let target = this.resumeAt;
    let waitMs = target - Date.now();
    while (waitMs > 0) {
      await sleep(waitMs + Math.random() * RESUME_JITTER_MS);
      if (this.resumeAt <= target) {
        return;
      }
      target = this.resumeAt;
      waitMs = target - Date.now();
    }
  }
}

function isTransient(err: unknown): boolean {
  if (isAPIError(err)) {
    return err.status >= 500;
  }
  // Timeouts, aborts, and network failures (`fetch failed`, resets).
  return err instanceof Error;
}

/**
 * Removes one deployment. Every request has a timeout and every wait is
 * bounded, so this always settles: it resolves when the deployment is gone
 * and rejects with the last error once its retry budget runs out.
 */
export async function removeDeployment(
  client: Client,
  deploymentId: string,
  { hard, gate }: { hard: boolean; gate: RateLimitGate }
): Promise<void> {
  const url = `/now/deployments/${encodeURIComponent(deploymentId)}?hard=${hard ? 1 : 0}`;
  let failures = 0;
  let rateLimitWaits = 0;
  // Set once a request may have reached the API without a response.
  let mayHaveApplied = false;

  for (;;) {
    await gate.wait();
    try {
      const res = await client.fetch(url, {
        method: 'DELETE',
        json: false,
        bailOn429: true,
        retry: { retries: 0 },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      gate.observe(res.headers);
      return;
    } catch (err: unknown) {
      if (isAPIError(err) && err.status === 404 && mayHaveApplied) {
        // An earlier attempt removed it; its response was lost.
        return;
      }

      if (isAPIError(err) && err.status === 429) {
        if (client.noRetry) {
          throw err;
        }
        rateLimitWaits++;
        const retryAfterMs =
          typeof err.retryAfterMs === 'number' && err.retryAfterMs > 0
            ? err.retryAfterMs
            : backoffMs(rateLimitWaits);
        if (
          rateLimitWaits > MAX_RATE_LIMIT_WAITS ||
          retryAfterMs > MAX_RATE_LIMIT_WAIT_MS
        ) {
          throw err;
        }
        gate.pauseUntil(Date.now() + retryAfterMs);
        continue;
      }

      failures++;
      if (!isTransient(err) || failures >= MAX_ATTEMPTS) {
        throw err;
      }
      mayHaveApplied = true;
      // Honor the server's `Retry-After` (a 503) in full, so attempts aren't
      // spent before it allows them. A wait past the cap fails instead.
      const serverDelayMs =
        isAPIError(err) && typeof err.retryAfterMs === 'number'
          ? err.retryAfterMs
          : 0;
      if (
        (client.noRetry && serverDelayMs > 0) ||
        serverDelayMs > MAX_RATE_LIMIT_WAIT_MS
      ) {
        throw err;
      }
      await sleep(Math.max(backoffMs(failures), serverDelayMs));
    }
  }
}
