import { describe, expect, it } from 'vitest';
import {
  entrance,
  period,
  waitingFrame,
  finishFrame,
  settledFrame,
} from '../../../../src/util/login/welcome-renderer.js';

describe('welcome motion handoffs', () => {
  it.each([
    [30, 'left'],
    [30, 'center'],
    [60, 'left'],
    [60, 'center'],
  ] as const)('preserves the waiting and final poses at %i columns, %s', (width, alignment) => {
    const settled = settledFrame(width, alignment);
    expect(waitingFrame(0, width, alignment).flat()).toEqual(
      Array.from({ length: width * 8 }, () => [' ', 0])
    );
    for (const time of [
      0,
      0.3,
      1.5,
      entrance,
      entrance + 0.1,
      entrance + period,
      entrance + 3 * period,
    ]) {
      expect(finishFrame(time, 0, width, alignment)).toEqual(
        waitingFrame(time, width, alignment)
      );
      expect(finishFrame(time, 1, width, alignment)).toEqual(settled);
      const moving = finishFrame(time, 0.5, width, alignment);
      expect(moving).toHaveLength(8);
      for (const row of moving) {
        expect(row).toHaveLength(width);
        for (const [glyph, tone] of row) {
          expect([...glyph]).toHaveLength(1);
          expect(Number.isFinite(tone)).toBe(true);
          expect(tone).toBeGreaterThanOrEqual(0);
          expect(tone).toBeLessThanOrEqual(255);
        }
      }
    }
  });
});
