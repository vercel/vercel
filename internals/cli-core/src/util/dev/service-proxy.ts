import { NowBuildError } from '@vercel/build-utils';
import type { VercelConfig } from '@vercel/client';
import { getCommandName } from '../pkg-name';

export const SERVICE_PROXY_DEV_UNSUPPORTED = 'SERVICE_PROXY_DEV_UNSUPPORTED';

/**
 * Fail before any service starts when a service has a `proxy`. `vercel dev`
 * can't run it yet, and serving the service without it would skip the proxy.
 * This reads the config, so a service dropped for an invalid proxy is caught
 * too.
 */
export function assertNoServiceProxies(
  config: Pick<VercelConfig, 'services' | 'experimentalServicesV2'> | null
): void {
  const services = config?.services ?? config?.experimentalServicesV2 ?? {};
  if (Object.values(services).some(service => service?.proxy)) {
    throw new NowBuildError({
      code: SERVICE_PROXY_DEV_UNSUPPORTED,
      message: `${getCommandName('dev')} doesn't support \`proxy\` on services yet.`,
    });
  }
}
