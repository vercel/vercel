import { describe, expect, it } from 'vitest';
import {
  formatDuration,
  formatPct,
} from '../../../../src/commands/traces/format';

describe('formatDuration', () => {
  it.each([
    [null, undefined, '<unknown>'],
    [Number.NaN, undefined, '<unknown>'],
    [Number.POSITIVE_INFINITY, undefined, '<unknown>'],
    [0, undefined, '0ms'],
    [-50, undefined, '0ms'],
    [0.0005, undefined, '<1ns'],
    [0.001, undefined, '1ns'],
    [0.0254, undefined, '25.4ns'],
    [0.99996, undefined, '1μs'],
    [1, undefined, '1μs'],
    [42.5, undefined, '42.5μs'],
    [55.1, undefined, '55.1μs'],
    [100, { ascii: true }, '100us'],
    [999.96, undefined, '1ms'],
    [1_000, undefined, '1ms'],
    [42_560, undefined, '42.6ms'],
    [70_000, undefined, '70ms'],
    [800_000, undefined, '800ms'],
    [999_960, undefined, '1s'],
    [1_000_000, undefined, '1s'],
    [1_250_000, undefined, '1.25s'],
    [12_340_000, undefined, '12.3s'],
    [59_960_000, undefined, '1m'],
    [60_000_000, undefined, '1m'],
    [90_000_000, undefined, '1m 30s'],
    [3_599_600_000, undefined, '1h'],
    [3_600_000_000, undefined, '1h'],
    [5_400_000_000, undefined, '1h 30m'],
    [86_370_000_000, undefined, '1d'],
    [86_400_000_000, undefined, '1d'],
    [129_600_000_000, undefined, '1d 12h'],
  ] as const)('formats %s microseconds (options: %j) as %s', (us, options, expected) => {
    expect(formatDuration(us, options)).toBe(expected);
  });
});

describe('formatPct', () => {
  it.each([
    [null, 100, '<unknown>'],
    [50, 0, '<unknown>'],
    [0, 100, '0%'],
    [0.2, 100, '<1%'],
    [25, 100, '25%'],
    [100, 100, '100%'],
  ] as const)('formats %s / %s as %s', (us, rootUs, expected) => {
    expect(formatPct(us, rootUs)).toBe(expected);
  });
});
