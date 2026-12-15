import { describe, expect, it } from 'vitest';
import { disableStepRetries } from '../../src/utils/disable-step-retries.js';

describe('disableStepRetries', () => {
  it('sets maxRetries to 0 on each step', () => {
    const first = async () => {};
    const second = async () => {};

    disableStepRetries([first, second]);

    expect((first as { maxRetries?: number }).maxRetries).toBe(0);
    expect((second as { maxRetries?: number }).maxRetries).toBe(0);
  });

  it('skips steps the workflow bundle moved off the class', () => {
    class Moved {}
    const step = async () => {};

    expect(() =>
      disableStepRetries([
        (Moved.prototype as { change?: unknown }).change,
        step,
      ])
    ).not.toThrow();
    expect((step as { maxRetries?: number }).maxRetries).toBe(0);
  });
});
