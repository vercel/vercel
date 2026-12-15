import { readFileSync } from 'fs';
import { resolve } from 'path';
import type Client from '../client';
import type { Cert } from '@vercel-internals/types';
import { isErrnoException } from '@vercel/error-utils';
import { isAPIError } from '../errors-ts';
import output from '../../output-manager';
import { trackCreatedId } from '../telemetry/created-id';

const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;

function privateKeyFile(cert: string, ca: string): string | undefined {
  for (const [flag, pem] of [
    ['--crt', cert],
    ['--ca', ca],
  ] as const) {
    if (PRIVATE_KEY_BLOCK.test(pem)) {
      return flag;
    }
  }
  return undefined;
}

export default async function createCertFromFile(
  client: Client,
  keyPath: string,
  certPath: string,
  caPath: string
) {
  output.spinner('Adding your custom certificate');

  try {
    const cert = readFileSync(resolve(certPath), 'utf8');
    const key = readFileSync(resolve(keyPath), 'utf8');
    const ca = readFileSync(resolve(caPath), 'utf8');

    const keyCarrier = privateKeyFile(cert, ca);
    if (keyCarrier) {
      return new Error(
        `The file given to ${keyCarrier} contains a private key. Pass the domain certificate in --crt, the CA chain in --ca, and the private key in --key.`
      );
    }

    const certificate = await client.fetch<Cert>('/v3/certs', {
      method: 'PUT',
      body: {
        ca,
        cert,
        key,
      },
    });
    trackCreatedId(client, 'cert', certificate.uid);
    return certificate;
  } catch (err: unknown) {
    if (isErrnoException(err) && err.code === 'ENOENT') {
      return new Error(`The specified file "${err.path}" doesn't exist.`);
    }

    if (isAPIError(err) && err.status < 500) {
      return err;
    }

    throw err;
  }
}
