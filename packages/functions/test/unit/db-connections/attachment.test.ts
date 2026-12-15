import { EventEmitter } from 'node:events';
import { expect, test } from 'vitest';
import { attachDatabasePool } from '../../../src/db-connections';

test.each([
  ['MySQL', { config: { connectionConfig: { idleTimeout: 1000 } } }, 'release'],
  ['MySQL2/MariaDB', { config: { idleTimeout: 1000 } }, 'release'],
  ['MongoDB', { options: { maxIdleTimeMS: 1000 } }, 'connectionCheckedIn'],
  ['Redis', { options: { socket: {} } }, 'end'],
] as const)('preserves repeated attachment for %s', (_driver, options, event) => {
  const pool = Object.assign(new EventEmitter(), options);
  attachDatabasePool(pool);
  attachDatabasePool(pool);
  expect(pool.listenerCount(event)).toBe(2);

  pool.removeAllListeners(event);
  attachDatabasePool(pool);
  expect(pool.listenerCount(event)).toBe(1);
});
