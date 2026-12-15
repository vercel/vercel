import retry from 'async-retry';
import type { Cert } from '@vercel-internals/types';
import type Client from '../client';
import { isAPIError } from '../errors-ts';
import { isError } from '@vercel/error-utils';
import { trackCreatedId } from '../telemetry/created-id';

// When it's a configuration error we should retry because of the DNS propagation
// otherwise we bail to handle the error in the upper level
export default async function issueCert(client: Client, cns: string[]) {
  return retry(
    async bail => {
      try {
        const cert = await client.fetch<Cert>('/v3/certs', {
          method: 'POST',
          body: { domains: cns },
        });
        trackCreatedId(client, 'cert', cert.uid);
        return cert;
      } catch (err: unknown) {
        if (isAPIError(err) && err.code === 'configuration_error') {
          throw err;
        } else if (isError(err)) {
          bail(err);
        } else {
          throw err;
        }
      }
    },
    { retries: 3, minTimeout: 5000, maxTimeout: 15000 }
  ) as Promise<Cert>;
}
