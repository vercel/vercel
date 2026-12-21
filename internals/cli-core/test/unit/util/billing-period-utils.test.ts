import { describe, expect, it } from 'vitest';
import { getPeriodKey } from '../../../src/util/billing/period-utils';

describe('getPeriodKey weekly', () => {
  it.each([
    ['2027-01-01T08:00:00Z', '2026-W53'],
    ['2027-01-04T00:00:00Z', '2027-W01'],
    ['2027-01-04T08:00:00Z', '2027-W01'],
    ['2027-12-31T08:00:00Z', '2027-W52'],
  ])('labels %s as %s', (timestamp, expected) => {
    expect(getPeriodKey(timestamp, 'weekly')).toBe(expected);
  });
});
