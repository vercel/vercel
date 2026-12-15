import ms from 'ms';

export const MIN_MUTE_MS = 60 * 1000;
export const MAX_MUTE_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * Parses `--duration` into the API's `expiresAt` offset: milliseconds from
 * now, or `null` for a mute that lasts until it is removed.
 */
export function parseMuteDuration(
  input: string
): { valid: true; ms: number | null } | { valid: false; message: string } {
  const value = input.trim().toLowerCase();
  if (value === 'forever') {
    return { valid: true, ms: null };
  }
  const duration = /^\d+(\.\d+)?$/.test(value) ? undefined : ms(value);
  if (typeof duration !== 'number' || !Number.isFinite(duration)) {
    return {
      valid: false,
      message:
        'Invalid --duration. Use a duration such as 1h, 8h, or 7d, or `forever`.',
    };
  }
  if (duration < MIN_MUTE_MS || duration > MAX_MUTE_MS) {
    return {
      valid: false,
      message: '--duration must be between 1m and 365d, or `forever`.',
    };
  }
  return { valid: true, ms: duration };
}
