import { stringify } from 'querystring';
import type { Cert, PaginationOptions } from '@vercel-internals/types';
import type Client from '../client';

type Response = {
  certs: Cert[];
  pagination?: PaginationOptions;
};

/**
 * The API issues a certificate when a hostname is assigned or verified and
 * retries a failed attempt for about 18 minutes. A missing certificate inside
 * this window is still being issued.
 */
export const CERT_ISSUANCE_WINDOW_MS = 20 * 60 * 1000;

export interface ActiveCerts {
  /** Unexpired certificates under the domain, latest-expiring first. */
  certs: Cert[];
  /** `false` when the domain has more certificates than one page holds. */
  complete: boolean;
}

/**
 * Lists one page of the unexpired certificates for a domain and its
 * subdomains. Returns an `Error` when the lookup itself fails, so callers can
 * tell "no certificate" apart from "unknown".
 */
export async function getActiveCertsForDomain(
  client: Client,
  domain: string
): Promise<ActiveCerts | Error> {
  try {
    const { certs, pagination } = await client.fetch<Response>(
      `/v5/certs?${stringify({ domain, limit: 100 })}`,
      { bailOn429: true }
    );
    return { certs, complete: !pagination?.next };
  } catch (err: unknown) {
    return err instanceof Error ? err : new Error(String(err));
  }
}

/**
 * Looks up the unexpired certificate covering one name, including a wildcard
 * for its parent. Returns `null` when none exists and an `Error` when the
 * lookup itself fails.
 */
export async function getCertCoveringName(
  client: Client,
  name: string
): Promise<Cert | null | Error> {
  try {
    const { certs } = await client.fetch<Response>(
      `/v5/certs?${stringify({ cn: name, limit: 1 })}`,
      { bailOn429: true }
    );
    return certs[0] ?? null;
  } catch (err: unknown) {
    return err instanceof Error ? err : new Error(String(err));
  }
}

/**
 * Finds the certificate that covers `name`: one that lists it, or a wildcard
 * for its parent. A wildcard covers one level only, and a wildcard name is
 * covered only by a certificate that lists that same wildcard.
 */
export function findCertCoveringName(
  certs: Cert[],
  name: string
): Cert | undefined {
  const wildcard = name.startsWith('*.')
    ? null
    : `*.${name.split('.').slice(1).join('.')}`;
  return certs.find(
    ({ cns }) =>
      cns.includes(name) || (wildcard !== null && cns.includes(wildcard))
  );
}
