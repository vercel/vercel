import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign,
  verify,
} from 'node:crypto';
import type { DpopPrivateKey } from '@vercel/cli-config';
import {
  DPOP_CLOCK_SKEW_TOLERANCE_SECONDS,
  getDpopServerTime,
  shouldResendDpopRequest,
} from '@vercel/client';
import {
  createHardwareKey,
  deleteHardwareKey,
  hasSecurityChip,
  SecureEnclaveLockedError,
  signWithHardwareKey,
  TpmAccessError,
} from '@vercel/cli-auth/hardware-key.js';
import output from '../output-manager';
import { errorToString } from '@vercel/error-utils';
import cmd from './output/cmd';
import { packageName } from './pkg-name';
import type { DpopKeyStorage } from './telemetry';

export { shouldResendDpopRequest };

// `fetch` sends these methods uppercased, and any other method as given.
const NORMALIZED_METHODS = new Set([
  'DELETE',
  'GET',
  'HEAD',
  'OPTIONS',
  'POST',
  'PUT',
]);

/**
 * Logins started with this set are DPoP logins (RFC 9449): their tokens are
 * bound to a key the CLI holds, and every request with them carries a proof
 * signed by that key.
 */
export function isDpopLoginEnabled(): boolean {
  return process.env.__VERCEL_FF_DPOP === '1';
}

/**
 * `on` and `off` when `__VERCEL_FF_DPOP` is `1` or `0`. Otherwise `auto`: a
 * new login becomes a DPoP login when the server asks for it.
 */
export function getDpopLoginMode(): 'on' | 'off' | 'auto' {
  if (isDpopLoginEnabled()) {
    return 'on';
  }
  return process.env.__VERCEL_FF_DPOP === '0' ? 'off' : 'auto';
}

/**
 * Create the key a new DPoP login's tokens are bound to. It's saved sealed by
 * this device's Secure Enclave (macOS) or TPM (Windows, Linux), so the saved
 * login can't sign anywhere else, or is a software key where there's no such
 * chip. A device whose chip can't be used gets a software key and a warning.
 * A Linux user who isn't allowed to open the TPM gets a software key without
 * one: that's most desktop users, and the login is no worse than without a
 * TPM.
 * `onStorage` is told where the key is kept, for telemetry. With `quiet`, a
 * person who did not ask for a DPoP login gets no warning.
 */
export function createDpopKey(
  onStorage?: (storage: DpopKeyStorage) => void,
  { quiet = false }: { quiet?: boolean } = {}
): DpopPrivateKey {
  if (hasSecurityChip()) {
    let key: DpopPrivateKey | undefined;
    try {
      key = { kty: 'EC', crv: 'P-256', ...createHardwareKey() };
      assertSigns(key);
      output.debug(`Created a DPoP key sealed by the ${chipName(key)}.`);
      onStorage?.('secureEnclave' in key ? 'secure-enclave' : 'tpm');
      return key;
    } catch (error) {
      if (key) {
        deleteDpopKey(key);
      }
      const message = `Couldn't use this device's security chip for your DPoP key, so it's saved as a software key in your login instead: ${errorToString(error)}`;
      if (quiet || error instanceof TpmAccessError) {
        output.debug(message);
      } else {
        output.warn(message);
      }
      onStorage?.('software-fallback');
      return createSoftwareDpopKey();
    }
  }
  onStorage?.('software');
  return createSoftwareDpopKey();
}

function createSoftwareDpopKey(): DpopPrivateKey {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y, d } = privateKey.export({ format: 'jwk' });
  if (!x || !y || !d) {
    throw new Error('Failed to export the DPoP key.');
  }
  return { kty: 'EC', crv: 'P-256', x, y, d };
}

// Check a new hardware key signs what its public key verifies, so a login
// never ends up bound to a key it can't use.
function assertSigns(key: DpopPrivateKey): void {
  const data = new TextEncoder().encode('vercel-cli-dpop-key-check');
  const publicKey = createPublicKey({
    key: { kty: key.kty, crv: key.crv, x: key.x, y: key.y },
    format: 'jwk',
  });
  const valid = verify(
    'sha256',
    data,
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    new Uint8Array(signEs256(key, data))
  );
  if (!valid) {
    throw new Error("The key's signature doesn't match its public key.");
  }
}

/**
 * Delete a DPoP key that no login uses anymore, and close it if it's open.
 * Only a Windows TPM key is kept outside the login, so it's the only one
 * deleted from the chip.
 */
export function deleteDpopKey(key: DpopPrivateKey): void {
  if ('d' in key) {
    return;
  }
  try {
    deleteHardwareKey(key);
  } catch (error) {
    output.debug(`Couldn't delete the DPoP key: ${errorToString(error)}`);
  }
}

export function isSameDpopKey(
  a: DpopPrivateKey,
  b: DpopPrivateKey | undefined
): boolean {
  return a.x === b?.x && a.y === b.y;
}

// The latest `DPoP-Nonce` each server sent, by origin. A server that wants
// nonces rejects proofs without its latest one, so every proof carries it.
// @see https://www.rfc-editor.org/rfc/rfc9449.html#section-8
const dpopNonces = new Map<string, string>();

// How far the server's clock is ahead of this device's, in seconds, once
// they're more than `DPOP_CLOCK_SKEW_TOLERANCE_SECONDS` apart. Servers reject
// a proof whose `iat` is too far from their time, so proofs use theirs: a
// wrong clock on this device then doesn't fail every request.
// @see https://www.rfc-editor.org/rfc/rfc9449.html#section-11.1
let clockOffsetSeconds = 0;

interface ResponseLike {
  status: number;
  headers: { get(name: string): string | null };
}

/**
 * Keep what a response from `url` says that later proofs need: its
 * `DPoP-Nonce`, if any, and the server's time from its `Date` header.
 */
export function rememberDpopResponse(
  url: string,
  headers: ResponseLike['headers']
): void {
  const nonce = headers.get('dpop-nonce');
  if (nonce) {
    dpopNonces.set(new URL(url).origin, nonce);
  }
  const offset = clockOffsetFrom(headers);
  if (offset !== undefined) {
    clockOffsetSeconds = offset;
  }
}

/**
 * How far this device's clock is from the servers', in seconds, when it's off
 * by more than proofs allow for, or 0.
 */
export function getDpopClockOffsetSeconds(): number {
  return clockOffsetSeconds;
}

const DPOP_CHALLENGE_ERRORS = [
  'use_dpop_nonce',
  'invalid_dpop_proof',
  'invalid_token',
] as const;

export type DpopChallengeError =
  | (typeof DPOP_CHALLENGE_ERRORS)[number]
  | 'other';

let unansweredChallenge: DpopChallengeError | undefined;

/**
 * Keep the error of a DPoP challenge that ended a request, for telemetry: the
 * server refused the token or the proof, and the CLI did not send the request
 * again.
 */
export function rememberUnansweredDpopChallenge(response: ResponseLike): void {
  if (response.status !== 401) {
    return;
  }
  const challenge = response.headers.get('www-authenticate') ?? '';
  if (!/^dpop\b/i.test(challenge)) {
    return;
  }
  const error = /\berror="([^"]*)"/i.exec(challenge)?.[1];
  unansweredChallenge =
    DPOP_CHALLENGE_ERRORS.find(known => known === error) ?? 'other';
}

export function getUnansweredDpopChallenge(): DpopChallengeError | undefined {
  return unansweredChallenge;
}

export function clearDpopStateForTesting(): void {
  dpopNonces.clear();
  clockOffsetSeconds = 0;
  unansweredChallenge = undefined;
}

/**
 * The server's clock offset by a response's `Date` header, rounded to 0 when
 * it's within the tolerance, or `undefined` without a valid `Date`.
 */
function clockOffsetFrom(headers: ResponseLike['headers']): number | undefined {
  const serverTime = getDpopServerTime(headers);
  if (serverTime === undefined) {
    return undefined;
  }
  const offset = Math.round(serverTime - Date.now() / 1000);
  return Math.abs(offset) > DPOP_CLOCK_SKEW_TOLERANCE_SECONDS ? offset : 0;
}

/**
 * Sign a DPoP proof for one request. A proof is only valid for that method
 * and URL, so make a new one for every request, retries included. It carries
 * the server's latest nonce, if it sent one.
 *
 * @see https://www.rfc-editor.org/rfc/rfc9449.html#section-4.2
 */
export function createDpopProof(
  key: DpopPrivateKey,
  request: {
    method: string;
    url: string;
    /** The access token the request carries, hashed into the `ath` claim. */
    accessToken?: string;
  }
): string {
  const method = request.method.toUpperCase();
  const htu = new URL(request.url);
  htu.search = '';
  htu.hash = '';
  const nonce = dpopNonces.get(htu.origin);

  const header = {
    typ: 'dpop+jwt',
    alg: 'ES256',
    jwk: { kty: key.kty, crv: key.crv, x: key.x, y: key.y },
  };
  const payload = {
    jti: randomUUID(),
    htm: NORMALIZED_METHODS.has(method) ? method : request.method,
    htu: htu.href,
    iat: Math.floor(Date.now() / 1000) + clockOffsetSeconds,
    ...(request.accessToken && {
      ath: createHash('sha256').update(request.accessToken).digest('base64url'),
    }),
    ...(nonce && { nonce }),
  };

  const signingInput = `${base64url(header)}.${base64url(payload)}`;
  const signature = signEs256(key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${signature.toString('base64url')}`;
}

/** Sign with ES256: ECDSA P-256 and SHA-256, as `r || s`. */
function signEs256(key: DpopPrivateKey, data: Uint8Array): Buffer {
  if ('d' in key) {
    return sign('sha256', data, {
      key: createPrivateKey({ key: { ...key }, format: 'jwk' }),
      dsaEncoding: 'ieee-p1363',
    });
  }
  try {
    return signWithHardwareKey(key, data);
  } catch (error) {
    throw new DpopKeyUnavailableError(chipName(key), error);
  }
}

/**
 * The security chip couldn't unseal the login's key: the Mac is locked, this
 * Linux user can no longer open the TPM (which the message says, since it's
 * one cause the user can fix), or the chip's key is gone. For a locked Mac,
 * the message says to unlock it. A key from an earlier CLI version only works
 * while the Mac is unlocked. A new key also works while the screen is locked,
 * once the Mac was unlocked after its last restart. So the message says to
 * log in again only when the Mac was unlocked since its last restart. Trying
 * again won't help, so requests fail right away, and its `code` makes the CLI
 * show only this message.
 */
export class DpopKeyUnavailableError extends Error {
  readonly code = 'DPOP_KEY_UNAVAILABLE';

  constructor(chip: string, cause: unknown) {
    super(dpopKeyUnavailableMessage(chip, cause), { cause });
  }
}

function dpopKeyUnavailableMessage(chip: string, cause: unknown): string {
  const failed = `Couldn't sign with your DPoP key in this device's ${chip}.`;
  if (cause instanceof SecureEnclaveLockedError) {
    return `${failed} This Mac is locked, so the Secure Enclave can't use the key. Unlock your Mac and run the command again. If you already unlocked this Mac since its last restart, your login is from an earlier CLI version: for one that also works while the screen is locked, run ${dpopLoginCommand()}.`;
  }
  const reason = cause instanceof TpmAccessError ? ` ${cause.message}` : '';
  return `${failed}${reason} To log in with DPoP again, run ${dpopLoginCommand()}.`;
}

/**
 * The command for a new DPoP login. Without `__VERCEL_FF_DPOP=1` the server
 * asked for the DPoP login, and asks again at the next login.
 */
export function dpopLoginCommand(): string {
  return cmd(
    isDpopLoginEnabled()
      ? `__VERCEL_FF_DPOP=1 ${packageName} login`
      : `${packageName} login`
  );
}

function chipName(key: DpopPrivateKey): string {
  return 'secureEnclave' in key ? 'Secure Enclave' : 'TPM';
}

/**
 * A DPoP login couldn't be refreshed, but the server didn't say the login is
 * gone, so it's kept: a wrong clock or an error on the server shouldn't log
 * anyone out. Its `code` makes the CLI show only this message, and requests
 * fail right away instead of refreshing again on every retry.
 */
export class DpopRefreshError extends Error {
  readonly code = 'DPOP_REFRESH_FAILED';

  constructor(cause: Error) {
    const offset = getDpopClockOffsetSeconds();
    const reason = offset
      ? `this device's clock is off by about ${formatClockOffset(offset)}`
      : cause.message.replace(/\.$/, '');
    const recovery = offset
      ? 'Set the correct time and try again.'
      : 'Try again.';
    super(
      `Couldn't refresh your DPoP login: ${reason}. Your login was kept. ${recovery}`,
      { cause }
    );
  }
}

function formatClockOffset(seconds: number): string {
  const minutes = Math.round(Math.abs(seconds) / 60);
  return minutes > 1 ? `${minutes} minutes` : `${Math.abs(seconds)} seconds`;
}

function base64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
