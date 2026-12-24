import chalk from 'chalk';

import type { Cert } from '@vercel-internals/types';
import * as ERRORS from '../errors-ts';
import type Client from '../client';
import mapCertError from './map-cert-error';
import output from '../../output-manager';
import { trackCreatedId } from '../telemetry/created-id';

export default async function startCertOrder(
  client: Client,
  cns: string[],
  context: string
) {
  output.spinner(`Issuing a certificate for ${chalk.bold(cns.join(', '))}`);
  try {
    const cert = await client.fetch<Cert>('/v3/certs', {
      method: 'PATCH',
      body: {
        op: 'finalizeOrder',
        domains: cns,
      },
    });
    trackCreatedId(client, 'cert', cert.uid);
    return cert;
  } catch (err: unknown) {
    if (ERRORS.isAPIError(err)) {
      if (err.code === 'cert_order_not_found') {
        return new ERRORS.CertOrderNotFound(cns);
      }

      const mappedError = mapCertError(err, cns);
      if (mappedError) {
        return mappedError;
      }
    }

    throw err;
  }
}
