import output from '../output-manager';

/**
 * Formats a retry wait duration to whole seconds (for example `45s`, `1m 11s`, `2m`, `1h 5m`).
 */
export function formatRetryWait(waitMs: number): string {
  const totalSeconds = Math.max(1, Math.ceil(waitMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (seconds > 0 || parts.length === 0) parts.push(`${seconds}s`);
  return parts.join(' ');
}

export interface RetryAfterWaitNotice {
  status: number;
  waitMs: number;
  retryAfterMs: number;
  attempt: number;
  maxRetries: number;
}

/**
 * Writes a rate-limit or service-unavailable wait notice to stderr before sleeping.
 * Respects `output.quiet` so strict `--json` stderr stays machine-readable.
 */
export function warnRetryAfterWait({
  status,
  waitMs,
  retryAfterMs,
  attempt,
  maxRetries,
}: RetryAfterWaitNotice): void {
  output.debug(
    `HTTP ${status}: waiting ${Math.round(waitMs)}ms (Retry-After: ${retryAfterMs}ms) before retry ${attempt} of ${maxRetries}`
  );
  const waitLabel = formatRetryWait(waitMs);
  const retryProgress =
    maxRetries > 1 ? ` (retry ${attempt} of ${maxRetries})` : '';
  const lead =
    status === 429
      ? 'Rate limited by the Vercel API.'
      : 'Vercel API is temporarily unavailable.';
  output.warning(
    `${lead} Retrying in ${waitLabel}${retryProgress}. Use --no-retry to fail immediately.`
  );
}
