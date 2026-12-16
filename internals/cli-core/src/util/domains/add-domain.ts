import chalk from 'chalk';
import retry from 'async-retry';
import { DomainAlreadyExists, InvalidDomain, isAPIError } from '../errors-ts';
import type { Domain } from '@vercel-internals/types';
import type Client from '../client';
import output from '../../output-manager';
import { trackCreatedId } from '../telemetry/created-id';

type Response = {
  domain: Domain;
};

export default async function addDomain(
  client: Client,
  domain: string,
  contextName: string
) {
  output.spinner(`Adding domain ${domain} under ${chalk.bold(contextName)}`);
  const addedDomain = await performAddRequest(client, domain);
  return addedDomain;
}

async function performAddRequest(
  client: Client,
  domainName: string
): Promise<Domain | InvalidDomain | DomainAlreadyExists> {
  return retry(
    async bail => {
      try {
        const { domain } = await client.fetch<Response>('/v7/domains', {
          // `zone` must be sent explicitly: the API only defaults it to `true`
          // on v4 and below, so omitting it here would stop creating DNS zones.
          body: { name: domainName, zone: true },
          method: 'POST',
        });
        trackCreatedId(client, 'domain', domain.id);
        return domain;
      } catch (err: unknown) {
        if (isAPIError(err)) {
          if (err.code === 'invalid_name') {
            return new InvalidDomain(domainName);
          }

          if (err.code === 'domain_already_exists') {
            return new DomainAlreadyExists(domainName);
          }

          if (
            client.noRetry &&
            (err.status === 429 || typeof err.retryAfterMs === 'number')
          ) {
            bail(err);
            return undefined as never;
          }
        }

        throw err;
      }
    },
    { retries: 5, maxTimeout: 8000 }
  );
}
