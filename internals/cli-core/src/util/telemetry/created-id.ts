import type Client from '../client';
import { TelemetryClient } from '.';

/** Entities a command creates whose server-issued ID telemetry records. */
export type CreatedEntity =
  | 'ai-gateway-api-key'
  | 'ai-gateway-rule'
  | 'alias'
  | 'blob-store'
  | 'cert'
  | 'check'
  | 'connector'
  | 'deployment'
  | 'dns-record'
  | 'domain'
  | 'domain-order'
  | 'drain'
  | 'env-var'
  | 'experiment'
  | 'flag'
  | 'flag-segment'
  | 'global-config'
  | 'global-config-token'
  | 'integration-installation'
  | 'integration-resource'
  | 'kms-issuer'
  | 'kms-key'
  | 'microfrontends-group'
  | 'monitor'
  | 'oidc-policy'
  | 'organization'
  | 'project'
  | 'purchase-intent'
  | 'redirect-version'
  | 'route'
  | 'route-version'
  | 'schedule'
  | 'storage-store'
  | 'team'
  | 'token'
  | 'vcr-repository'
  | 'webhook';

class CreatedIdTelemetryClient extends TelemetryClient {
  trackCreatedId(entity: CreatedEntity, id: string) {
    this.trackCommandOutput({ key: `${entity}-id`, value: id });
  }
}

/**
 * Records the ID the API returned for an entity this command created, as
 * `output:<entity>-id`, so the run joins to that entity (the way `deploy`
 * records `output:deployment-id`). Pass only opaque server IDs, never names,
 * domains, URLs, secrets, or IDs that work as credentials (anyone with a
 * deploy hook ID can trigger a deploy, so deploy hooks are left out).
 */
export function trackCreatedId(
  client: Pick<Client, 'telemetryEventStore'>,
  entity: CreatedEntity,
  id: string | null | undefined
) {
  if (!id || !client.telemetryEventStore) {
    return;
  }
  new CreatedIdTelemetryClient({
    opts: { store: client.telemetryEventStore },
  }).trackCreatedId(entity, id);
}
