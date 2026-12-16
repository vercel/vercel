const UNKNOWN = '<unknown>';

const SMALL_UNITS = [
  [0.001, 'ns'],
  [1, 'μs'],
  [1_000, 'ms'],
  [1_000_000, 's'],
] as const;

export type FormatDurationOptions = {
  ascii?: boolean;
};

/**
 * Formats a duration in microseconds for human-facing tables and charts.
 * Sub-minute values use 3 significant digits (trailing zeros dropped) from ns
 * to s; 60s and above use compact compound units (`1m 30s`, `1h 30m`, `1d 12h`).
 */
export function formatDuration(
  us: number | null,
  options: FormatDurationOptions = {}
): string {
  if (us === null || !Number.isFinite(us)) {
    return UNKNOWN;
  }
  if (us <= 0) {
    return '0ms';
  }
  if (us < 0.001) {
    return '<1ns';
  }

  if (us < 60_000_000) {
    let index = SMALL_UNITS.length - 1;
    while (index > 0 && us < SMALL_UNITS[index][0]) {
      index--;
    }
    let value = Number((us / SMALL_UNITS[index][0]).toPrecision(3));
    if (index < SMALL_UNITS.length - 1 && value >= 1000) {
      index++;
      value = Number((us / SMALL_UNITS[index][0]).toPrecision(3));
    }
    if (index === SMALL_UNITS.length - 1 && value >= 60) {
      return formatCompoundSeconds(Math.round(us / 1_000_000));
    }
    const unit =
      options.ascii && SMALL_UNITS[index][1] === 'μs'
        ? 'us'
        : SMALL_UNITS[index][1];
    return `${value}${unit}`;
  }

  return formatCompoundSeconds(Math.round(us / 1_000_000));
}

function formatCompoundSeconds(totalSeconds: number): string {
  if (totalSeconds < 3600) {
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }
  const totalMinutes = Math.round(totalSeconds / 60);
  if (totalMinutes < 1440) {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  const totalHours = Math.round(totalSeconds / 3600);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
}

export function formatPct(us: number | null, rootUs: number): string {
  if (us === null) {
    return UNKNOWN;
  }
  if (rootUs <= 0) {
    return UNKNOWN;
  }
  const pct = (us / rootUs) * 100;
  if (pct > 0 && pct < 1) {
    return '<1%';
  }
  return `${Math.round(pct)}%`;
}
