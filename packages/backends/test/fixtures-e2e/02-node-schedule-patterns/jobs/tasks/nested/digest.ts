import { getCache } from '@vercel/functions';
import type { ScheduleMetadata } from '@vercel/schedules';

export const config = {
  schedule: '30 4 * * *',
  name: 'daily-digest',
  maxDuration: 60,
};

export default async function digest(metadata: ScheduleMetadata) {
  const key = process.env.RANDOMNESS_ENV_VAR;
  if (!key) {
    throw new Error('missing RANDOMNESS_ENV_VAR');
  }
  const cache = getCache({ namespace: 'schedules' });
  await cache.set(
    `${key}:${metadata.name}`,
    {
      key,
      handler: 'daily-digest',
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
