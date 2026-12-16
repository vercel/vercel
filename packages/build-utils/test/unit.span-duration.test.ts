import { describe, expect, it } from 'vitest';
import { Span, type TraceEvent } from '../src';

describe('Span.duration', () => {
  it('is undefined while the span is running', () => {
    expect(new Span({ name: 'running' }).duration).toBeUndefined();
  });

  it('matches the duration of the reported event once stopped', async () => {
    const reported: TraceEvent[] = [];
    const span = new Span({
      name: 'stopped',
      reporter: { report: event => reported.push(event) },
    });
    await span.trace(() => new Promise(resolve => setTimeout(resolve, 5)));
    expect(span.duration).toBe(reported[0].duration);
    expect(span.duration).toBeGreaterThan(0);
  });

  it('is recorded when the traced work throws', async () => {
    const span = new Span({ name: 'failed' });
    await expect(
      span.trace(() => {
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');
    expect(span.duration).toBeGreaterThanOrEqual(0);
  });
});
