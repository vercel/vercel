import { getCache } from '@vercel/functions';
import type { ScheduleMetadata } from '@vercel/schedules';

export const config = {
  schedule: '0 3 * * *',
};

export default async function cleanup(metadata: ScheduleMetadata) {
  const key = process.env.RANDOMNESS_ENV_VAR;
  if (!key) {
    throw new Error('missing RANDOMNESS_ENV_VAR');
  }
  const cache = getCache({ namespace: 'schedules' });
  await cache.set(
    `${key}:${metadata.name}`,
    {
      key,
      handler: 'cleanup',
      name: metadata.name,
      namespace: metadata.namespace,
      source: metadata.source,
      expression: metadata.expression,
      executionId: metadata.executionId,
      scheduleId: metadata.scheduleId,
    },
    { ttl: 300 }
  );
}
