import { describe, expect, test } from 'vitest';

describe('quarantined', () => {
  test('fails', () => {
    expect(1).toBe(2);
  });

  let attempt = 0;
  test('passes on its retry', () => {
    attempt++;
    expect(attempt).toBe(2);
  });
});
