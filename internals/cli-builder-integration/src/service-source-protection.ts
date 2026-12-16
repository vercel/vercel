import {
  type ExperimentalServiceV2,
  isExperimentalServiceV2,
  type Service,
  type ServiceConfig,
} from '@vercel/build-utils';

/**
 * The resolved V2 services whose roots static publishing keeps private.
 *
 * A service that runs a prebuilt `image` has no sources. When its config sets
 * no `root`, resolution still gives it the project root ".", which must not
 * hide every other service's files, so it is left out. Every other service is
 * kept, including an image service whose config sets `root`, even to ".".
 * Resolution normalizes an omitted root to ".", so `authoredServices` (the
 * services config the services were resolved from) tells the two apart; a
 * service missing from it stays protected.
 */
export function getProtectedV2Services(
  services: readonly Service[] | undefined,
  authoredServices: Readonly<Record<string, ServiceConfig>> | undefined
): ExperimentalServiceV2[] {
  return (services ?? [])
    .filter(isExperimentalServiceV2)
    .filter(service => !isRootlessImageService(service, authoredServices));
}

function isRootlessImageService(
  service: ExperimentalServiceV2,
  authoredServices: Readonly<Record<string, ServiceConfig>> | undefined
): boolean {
  if (service.image === undefined || service.root !== '.') return false;
  const authored =
    authoredServices &&
    Object.prototype.hasOwnProperty.call(authoredServices, service.name)
      ? authoredServices[service.name]
      : undefined;
  return authored?.image !== undefined && authored.root === undefined;
}
