import format from 'date-fns/format';
import { describe, expect, it } from 'vitest';
import { formatWindow } from '../../../../src/commands/logs/render';

describe('formatWindow', () => {
  it('omits milliseconds when showMilliseconds is not set, even with non-zero Date.now() milliseconds', () => {
    const start = new Date(2026, 9, 7, 13, 30, 11, 482);
    const end = new Date(2026, 9, 7, 14, 0, 11, 482);
    const zone = format(end, 'Z');

    expect(formatWindow({ start, end })).toBe(
      `2026-10-07 13:30:11 to 14:00:11 (UTC${zone})`
    );
  });

  it('renders .SSS when showMilliseconds is true on same-second bounds', () => {
    const start = new Date(2026, 9, 7, 13, 30, 40, 123);
    const end = new Date(2026, 9, 7, 13, 30, 40, 600);
    const zone = format(end, 'Z');

    expect(formatWindow({ start, end, showMilliseconds: true })).toBe(
      `2026-10-07 13:30:40.123 to 13:30:40.600 (UTC${zone})`
    );
  });

  it('renders .SSS on both bounds when showMilliseconds is true and only start has non-zero ms', () => {
    const start = new Date(2026, 9, 7, 13, 30, 40, 5);
    const end = new Date(2026, 9, 7, 13, 30, 41, 0);
    const zone = format(end, 'Z');

    expect(formatWindow({ start, end, showMilliseconds: true })).toBe(
      `2026-10-07 13:30:40.005 to 13:30:41.000 (UTC${zone})`
    );
  });

  it('renders .SSS on both bounds when showMilliseconds is true across days', () => {
    const start = new Date(2026, 9, 6, 23, 59, 59, 0);
    const end = new Date(2026, 9, 7, 0, 0, 0, 250);
    const zone = format(end, 'Z');

    expect(formatWindow({ start, end, showMilliseconds: true })).toBe(
      `2026-10-06 23:59:59.000 to 2026-10-07 00:00:00.250 (UTC${zone})`
    );
  });
});
