import { describe, expect, it } from 'vitest';
import { toQueueTriggers } from '../src/subscribers';

describe('subscribers', () => {
  it('compiles string and object topics into queue/v1 triggers using the subscriber name as consumer', () => {
    expect(
      toQueueTriggers('order_worker', [
        'orders',
        { topic: 'orders-created', maxDeliveries: 3, maxConcurrency: 8 },
        { topic: 'audit' },
      ])
    ).toEqual([
      {
        type: 'queue/v1',
        topic: 'orders',
        consumer: 'order_worker',
      },
      {
        type: 'queue/v1',
        topic: 'orders-created',
        consumer: 'order_worker',
        maxDeliveries: 3,
        maxConcurrency: 8,
      },
      {
        type: 'queue/v1',
        topic: 'audit',
        consumer: 'order_worker',
      },
    ]);
  });
});
