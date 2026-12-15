import { determineAgent } from '@vercel/detect-agent';

let agentNamePromise: Promise<string | undefined> | undefined;

export function detectAgentName(): Promise<string | undefined> {
  if (
    process.env.VERCEL_TELEMETRY_DISABLED ||
    process.env.VERCEL_DRIVES_TELEMETRY_DISABLED
  ) {
    return Promise.resolve(undefined);
  }
  if (!agentNamePromise) {
    agentNamePromise = determineAgent().then(
      result => (result.isAgent ? result.agent.name : undefined),
      () => undefined
    );
  }
  return agentNamePromise;
}
