import { describe, expect, it } from 'vitest';
import { resolveLogsTimeRange } from '../../../../src/commands/logs/time-range';

const NOW = Date.parse('2026-10-07T14:00:00.456Z');

describe('resolveLogsTimeRange', () => {
  it('preserves millisecond precision for default and relative bounds without enabling showMilliseconds', () => {
    const defaultResult = resolveLogsTimeRange({ now: NOW });
    expect(defaultResult).toEqual({
      range: {
        start: new Date('2026-10-07T13:30:00.456Z'),
        end: new Date('2026-10-07T14:00:00.456Z'),
      },
    });

    const relativeResult = resolveLogsTimeRange({
      since: '1h',
      until: 'now',
      now: NOW,
    });
    expect(relativeResult).toEqual({
      range: {
        start: new Date('2026-10-07T13:00:00.456Z'),
        end: new Date('2026-10-07T14:00:00.456Z'),
      },
    });

    const wholeSecondIsoResult = resolveLogsTimeRange({
      since: '2026-10-07T13:30:40Z',
      now: NOW,
    });
    expect(wholeSecondIsoResult).toEqual({
      range: {
        start: new Date('2026-10-07T13:30:40.000Z'),
        end: new Date('2026-10-07T14:00:00.456Z'),
      },
    });
  });

  it('enables showMilliseconds for explicit fractional millisecond bounds including same-second windows', () => {
    const result = resolveLogsTimeRange({
      since: '2026-10-07T13:30:40.123Z',
      until: '2026-10-07T13:30:40.600Z',
      now: NOW,
    });
    expect(result).toEqual({
      range: {
        start: new Date('2026-10-07T13:30:40.123Z'),
        end: new Date('2026-10-07T13:30:40.600Z'),
        showMilliseconds: true,
      },
    });

    const subSecondRelative = resolveLogsTimeRange({
      since: '500ms',
      now: NOW,
    });
    expect(subSecondRelative).toEqual({
      range: {
        start: new Date('2026-10-07T13:59:59.956Z'),
        end: new Date('2026-10-07T14:00:00.456Z'),
        showMilliseconds: true,
      },
    });
  });

  it('rejects equal or reversed millisecond bounds', () => {
    const equal = resolveLogsTimeRange({
      since: '2026-10-07T13:30:40.600Z',
      until: '2026-10-07T13:30:40.600Z',
      now: NOW,
    });
    expect('error' in equal && equal.error).toContain('must be before the end');

    const reversed = resolveLogsTimeRange({
      since: '2026-10-07T13:30:40.600Z',
      until: '2026-10-07T13:30:40.123Z',
      now: NOW,
    });
    expect('error' in reversed && reversed.error).toContain(
      'must be before the end'
    );
  });
});
