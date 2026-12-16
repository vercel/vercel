export const MAX_TTL_DAYS = 730;

export function validateTtlDays(value: number | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Number.isInteger(value) || value < 1 || value > MAX_TTL_DAYS) {
    return `--ttl-days must be an integer between 1 and ${MAX_TTL_DAYS}`;
  }
  return undefined;
}
