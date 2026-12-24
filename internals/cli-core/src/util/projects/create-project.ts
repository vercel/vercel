import type Client from '../client';
import type { Project, ProjectSettings } from '@vercel-internals/types';
import { trackCreatedId } from '../telemetry/created-id';

export const PROJECT_EXPIRATION_TIMEFRAMES = {
  '1h': '1-hour',
  '1d': '1-day',
  '1w': '1-week',
  '2w': '2-week',
  '30d': '1-month',
} as const;

export type ProjectExpirationTimeframe =
  (typeof PROJECT_EXPIRATION_TIMEFRAMES)[keyof typeof PROJECT_EXPIRATION_TIMEFRAMES];

export default async function createProject(
  client: Client,
  settings: ProjectSettings & {
    name: string;
    vercelAuth?: 'none' | 'standard';
    v0?: boolean;
    expiration?: ProjectExpirationTimeframe;
  }
) {
  const { vercelAuth, v0, expiration, ...rest } = settings;
  const project = await client.fetch<Project>('/v1/projects', {
    method: 'POST',
    body: {
      ...rest,
      /**
       * If `null`, vercel auth is disabled. Otherwise standard protection is enabled.
       * vercelAuth used to be called ssoProtection.
       */
      ...(vercelAuth === 'none' ? { ssoProtection: null } : undefined),
      ...(v0 ? { v0: true } : undefined),
      ...(expiration ? { expiration: { timeframe: expiration } } : undefined),
    },
  });
  trackCreatedId(client, 'project', project.id);
  return project;
}
