import ms from 'ms';

/** How long a command waits for work it started: `waitMs` is `0` with `--no-wait`. */
export interface Wait {
  waitMs: number;
  /** The duration as the user would pass it to `--timeout`. */
  timeout: string;
  noWait: boolean;
}

/**
 * Reads `--timeout` and `--no-wait` for a command that waits for work it
 * started, or returns a usage error message. `defaultTimeout` is the wait
 * without either option, as a duration with a unit, such as `1m`.
 */
export function parseWait(
  flags: { '--timeout'?: string; '--no-wait'?: boolean },
  defaultTimeout: string
): Wait | string {
  const raw = flags['--timeout'];
  if (flags['--no-wait']) {
    return raw === undefined
      ? { waitMs: 0, timeout: '0s', noWait: true }
      : "Can't use --timeout with --no-wait.";
  }
  if (raw === undefined) {
    return {
      waitMs: ms(defaultTimeout),
      timeout: defaultTimeout,
      noWait: false,
    };
  }
  const timeout = raw.trim();
  // A bare number is milliseconds to `ms`, so `--timeout 60` would stop
  // waiting at once. Require a unit.
  const waitMs = /^\d+(\.\d+)?$/.test(timeout) ? undefined : toMs(timeout);
  if (typeof waitMs !== 'number' || !Number.isFinite(waitMs) || waitMs <= 0) {
    return `Invalid --timeout "${raw}". Use a duration with a unit, such as 30s or 2m.`;
  }
  return { waitMs, timeout, noWait: false };
}

/** `ms` throws for an empty string, where an unreadable duration should read as none. */
function toMs(duration: string): number | undefined {
  try {
    return ms(duration);
  } catch {
    return undefined;
  }
}
