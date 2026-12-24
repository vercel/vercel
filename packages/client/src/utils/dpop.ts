// When a request whose DPoP proof (RFC 9449) was rejected should be sent once
// more with a new proof. Shared by `fetchApi` here and the CLI's own requests,
// so every request a DPoP login makes is resent the same way.

/**
 * How far a proof's `iat` can be from the server's time before the proof is
 * taken to have been rejected for a wrong clock, in seconds.
 * @see https://www.rfc-editor.org/rfc/rfc9449.html#section-11.1
 */
export const DPOP_CLOCK_SKEW_TOLERANCE_SECONDS = 30;

interface ResponseLike {
  status: number;
  headers: { get(name: string): string | null };
  clone(): { json(): Promise<unknown> };
}

/** The server's time from a response's `Date` header, in seconds. */
export function getDpopServerTime(headers: {
  get(name: string): string | null;
}): number | undefined {
  const date = headers.get('date');
  const serverTime = date ? Date.parse(date) : Number.NaN;
  return Number.isNaN(serverTime) ? undefined : serverTime / 1000;
}

/** The `iat` claim of a DPoP proof. */
function iatOf(proof: string | undefined): number | undefined {
  try {
    const payload = JSON.parse(
      Buffer.from(proof?.split('.')[1] ?? '', 'base64url').toString()
    );
    return typeof payload?.iat === 'number' ? payload.iat : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether a server rejected the proof for something the next proof fixes, so
 * the request should be sent once more with a new one: a missing or old nonce
 * when the server sent a new one, or an `iat` in `proof` (the one the request
 * sent) that the server's `Date` shows was off. Each request is judged by its
 * own proof, so requests sent at the same time all get resent. API responses
 * send the error in `WWW-Authenticate`, the token endpoint in a 400
 * response's body.
 *
 * @see https://www.rfc-editor.org/rfc/rfc9449.html#section-9
 * @see https://www.rfc-editor.org/rfc/rfc9449.html#section-8
 */
export async function shouldResendDpopRequest(
  response: ResponseLike,
  proof: string | undefined
): Promise<boolean> {
  if (!proof) {
    return false;
  }
  const error = await dpopErrorOf(response);
  if (error === 'use_dpop_nonce') {
    return Boolean(response.headers.get('dpop-nonce'));
  }
  if (error === 'invalid_dpop_proof') {
    const iat = iatOf(proof);
    const serverTime = getDpopServerTime(response.headers);
    return (
      iat !== undefined &&
      serverTime !== undefined &&
      Math.abs(serverTime - iat) > DPOP_CLOCK_SKEW_TOLERANCE_SECONDS
    );
  }
  return false;
}

async function dpopErrorOf(
  response: ResponseLike
): Promise<string | undefined> {
  if (response.status === 401) {
    const challenge = response.headers.get('www-authenticate') ?? '';
    return /\berror="([^"]*)"/i.exec(challenge)?.[1];
  }
  if (response.status !== 400) {
    return undefined;
  }
  try {
    const json = await response.clone().json();
    return typeof json === 'object' &&
      json !== null &&
      'error' in json &&
      typeof json.error === 'string'
      ? json.error
      : undefined;
  } catch {
    return undefined;
  }
}
