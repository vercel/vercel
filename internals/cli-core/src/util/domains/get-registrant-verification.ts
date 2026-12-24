import type Client from '../client';
import { isAPIError } from '../errors-ts';
import output from '../../output-manager';
import { errorToString } from '@vercel/error-utils';

/**
 * Registries require the registrant's email to be verified after a
 * registration. The registrar can't report the status until 30 minutes after
 * the purchase; until then it answers `bought_too_recently`, which is an
 * expected wait, not a failure.
 */
export const VERIFICATION_DELAY_MS = 30 * 60 * 1000;

export type RegistrantVerification =
  | { status: 'verified' }
  | { status: 'unverified'; email: string | null; verifyBy: number | null }
  | { status: 'pending'; retryAfter: number }
  /** The status couldn't be read (a 403, a 5xx, a lost connection). */
  | { status: 'unknown' };

type Response =
  | { verified: true }
  | { verified: false; email?: string; verifyBy?: number | string };

function toEpochMillis(value: number | string | undefined): number | null {
  if (value === undefined) return null;
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * The registrant verification status of a domain registered with Vercel.
 * `retryAfter` is the seconds until the status can be read, from `boughtAt`
 * (at least 60). Returns `null` when there's no registrant to verify (a 404,
 * such as for a domain registered elsewhere), and `unknown` when the status
 * couldn't be read, so a failed read never looks like "nothing to verify". It
 * never fails the caller.
 */
export async function getRegistrantVerification(
  client: Client,
  domainName: string,
  boughtAt: number | null | undefined,
  now: number = Date.now()
): Promise<RegistrantVerification | null> {
  try {
    const res = await client.fetch<Response>(
      `/v1/registrar/domains/${encodeURIComponent(domainName)}/contact-verification`,
      { bailOn429: true }
    );
    if (res.verified) return { status: 'verified' };
    return {
      status: 'unverified',
      email: res.email ?? null,
      verifyBy: toEpochMillis(res.verifyBy),
    };
  } catch (err: unknown) {
    if (isAPIError(err) && err.code === 'bought_too_recently') {
      const readyAt = (boughtAt ?? now) + VERIFICATION_DELAY_MS;
      return {
        status: 'pending',
        retryAfter: Math.max(60, Math.ceil((readyAt - now) / 1000)),
      };
    }
    if (isAPIError(err) && err.status === 404) {
      return null;
    }
    output.debug(
      `Couldn't read registrant verification for ${domainName}: ${errorToString(err)}`
    );
    return { status: 'unknown' };
  }
}
