import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  randomUUID,
  sign,
  verify,
} from 'node:crypto';
import type { DpopPrivateKey } from '@vercel/cli-config';
import {
  createHardwareKey,
  deleteHardwareKey,
  hasSecurityChip,
  SecureEnclaveLockedError,
  signWithHardwareKey,
  TpmAccessError,
  type HardwareKeyHandle,
} from '@vercel/cli-auth/hardware-key.js';
import { client } from '../../../mocks/client';
import _fetch, { type Response } from '../../../../src/util/fetch';
import { Request } from '../../../../src/util/fetch-primitives';
import {
  createDpopKey,
  createDpopProof,
  DpopKeyUnavailableError,
} from '../../../../src/util/dpop';
import { performDeviceCodeFlow } from '../../../../src/commands/login/future';
import { persistAuthConfig } from '../../../../src/util/config/files';

vi.mock('@vercel/cli-auth/hardware-key.js', () => ({
  createHardwareKey: vi.fn(),
  signWithHardwareKey: vi.fn(),
  deleteHardwareKey: vi.fn(),
  hasSecurityChip: vi.fn(),
  SecureEnclaveLockedError: class SecureEnclaveLockedError extends Error {},
  TpmAccessError: class TpmAccessError extends Error {
    constructor() {
      super("Your user can't open /dev/tpmrm0.");
    }
  },
  DPOP_KEY_CACHE_TTL_MS: 30 * 60 * 1000,
}));
vi.mock('../../../../src/util/config/files', async () => ({
  ...(await vi.importActual('../../../../src/util/config/files')),
  persistAuthConfig: vi.fn(),
}));
const fetch = vi.mocked(_fetch);
vi.mock('../../../../src/util/fetch', async () => ({
  ...(await vi.importActual('../../../../src/util/fetch')),
  default: vi.fn(),
}));

/** A security chip that unseals software keys, by the handle it gave out. */
function useChip(platform: 'darwin' | 'win32' | 'linux') {
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
  vi.mocked(hasSecurityChip).mockReturnValue(true);
  const keys = new Map<string, KeyObject>();
  const handleId = (handle: HardwareKeyHandle) =>
    'secureEnclave' in handle
      ? handle.secureEnclave
      : 'tpmPublic' in handle
        ? handle.tpmPublic
        : handle.tpm;

  vi.mocked(createHardwareKey).mockImplementation(() => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', {
      namedCurve: 'P-256',
    });
    const { x, y } = publicKey.export({ format: 'jwk' });
    const id = randomUUID();
    keys.set(id, privateKey);
    const handle =
      platform === 'darwin'
        ? { secureEnclave: id }
        : platform === 'linux'
          ? { tpmPublic: id }
          : { tpm: id };
    return { ...handle, sealed: `sealed-${id}`, x: x!, y: y! };
  });
  vi.mocked(signWithHardwareKey).mockImplementation((handle, data) => {
    const key = keys.get(handleId(handle));
    if (!key) throw new Error('No such key');
    return sign('sha256', data, { key, dsaEncoding: 'ieee-p1363' });
  });
  vi.mocked(deleteHardwareKey).mockImplementation(handle => {
    keys.delete(handleId(handle));
  });
  return keys;
}

function proofSignatureValid(proof: string): boolean {
  const [header, payload, signature] = proof.split('.');
  const { jwk } = JSON.parse(Buffer.from(header, 'base64url').toString());
  return verify(
    'sha256',
    new TextEncoder().encode(`${header}.${payload}`),
    {
      key: createPublicKey({ key: jwk, format: 'jwk' }),
      dsaEncoding: 'ieee-p1363',
    },
    new Uint8Array(Buffer.from(signature, 'base64url'))
  );
}

const request = { method: 'GET', url: 'https://api.vercel.com/v2/user' };

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(client, 'persistAuthConfig').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('a DPoP key', () => {
  it('is a software key without a security chip', () => {
    vi.mocked(hasSecurityChip).mockReturnValue(false);
    const onStorage = vi.fn();

    const key = createDpopKey(onStorage);

    expect(key).toHaveProperty('d');
    expect(createHardwareKey).not.toHaveBeenCalled();
    expect(onStorage).toHaveBeenCalledWith('software');
    expect(client.getFullOutput()).not.toContain('WARN');
  });

  it.each([
    ['darwin', 'secureEnclave'],
    ['win32', 'tpm'],
    ['linux', 'tpmPublic'],
  ] as const)('is kept in the security chip on %s, with no private key in the login', (platform, field) => {
    useChip(platform);
    const onStorage = vi.fn();

    const key = createDpopKey(onStorage);

    expect(key).toHaveProperty(field);
    expect(key).not.toHaveProperty('d');
    expect(proofSignatureValid(createDpopProof(key, request))).toBe(true);
    expect(onStorage).toHaveBeenCalledWith(
      platform === 'darwin' ? 'secure-enclave' : 'tpm'
    );
  });

  it("is a software key, with a warning, when the chip can't make one", () => {
    useChip('darwin');
    vi.mocked(createHardwareKey).mockImplementation(() => {
      throw new Error('SecKeyCreateRandomKey failed with error -4.');
    });
    const onStorage = vi.fn();

    expect(createDpopKey(onStorage)).toHaveProperty('d');

    expect(onStorage).toHaveBeenCalledWith('software-fallback');
    expect(client.getFullOutput()).toContain(
      "Couldn't use this device's security chip for your DPoP key, so it's saved as a software key in your login instead: SecKeyCreateRandomKey failed with error -4."
    );
  });

  it("is a software key, without a warning, when a Linux user can't open the TPM", () => {
    useChip('linux');
    vi.mocked(createHardwareKey).mockImplementation(() => {
      throw new TpmAccessError();
    });
    const onStorage = vi.fn();

    expect(createDpopKey(onStorage)).toHaveProperty('d');

    expect(onStorage).toHaveBeenCalledWith('software-fallback');
    expect(client.getFullOutput()).not.toContain('WARN');
  });

  it('is a software key, with a warning, when a Linux TPM fails', () => {
    useChip('linux');
    vi.mocked(createHardwareKey).mockImplementation(() => {
      throw new Error('TPM2_CreatePrimary failed with 0x101.');
    });

    expect(createDpopKey()).toHaveProperty('d');

    expect(client.getFullOutput()).toContain(
      'saved as a software key in your login instead: TPM2_CreatePrimary failed with 0x101.'
    );
  });

  it("is a software key, and the chip's key is deleted, when the chip's signature doesn't verify", () => {
    const keys = useChip('win32');
    vi.mocked(signWithHardwareKey).mockReturnValue(Buffer.alloc(64, 1));

    const key = createDpopKey();

    expect(key).toHaveProperty('d');
    expect(deleteHardwareKey).toHaveBeenCalledTimes(1);
    expect(keys.size).toBe(0);
  });

  it("says to log in again when the chip can't sign with it", () => {
    useChip('darwin');
    const key = createDpopKey();
    vi.mocked(signWithHardwareKey).mockImplementation(() => {
      throw new Error('SecKeyCreateWithData failed with error -25300.');
    });

    expect(() => createDpopProof(key, request)).toThrow(
      "Couldn't sign with your DPoP key in this device's Secure Enclave. To log in with DPoP again, run"
    );
  });

  it('says to unlock the Mac, and how to get a login that works while it is locked', () => {
    vi.stubEnv('__VERCEL_FF_DPOP', '1');
    useChip('darwin');
    const key = createDpopKey();
    vi.mocked(signWithHardwareKey).mockImplementation(() => {
      throw new SecureEnclaveLockedError(
        'SecKeyCreateDecryptedData failed with error -25308.'
      );
    });

    let error: Error | undefined;
    try {
      createDpopProof(key, request);
    } catch (caught) {
      error = caught as Error;
    }

    expect(error).toBeInstanceOf(DpopKeyUnavailableError);
    expect(error?.message).toContain(
      "Couldn't sign with your DPoP key in this device's Secure Enclave. This Mac is locked, so the Secure Enclave can't use the key. Unlock your Mac and run the command again. If you already unlocked this Mac since its last restart, your login is from an earlier CLI version: for one that also works while the screen is locked, run"
    );
    expect(error?.message).toContain('__VERCEL_FF_DPOP=1 vercel login');
    expect(error?.message).not.toContain(
      "can only use the key while it's unlocked"
    );
  });

  it('names the plain login command for a DPoP login that the server asked for', () => {
    useChip('darwin');
    const key = createDpopKey();
    vi.mocked(signWithHardwareKey).mockImplementation(() => {
      throw new SecureEnclaveLockedError(
        'SecKeyCreateDecryptedData failed with error -25308.'
      );
    });

    expect(() => createDpopProof(key, request)).toThrow(/vercel login/);
    expect(() => createDpopProof(key, request)).not.toThrow(/__VERCEL_FF_DPOP/);
  });

  it('says why when a Linux user can no longer open the TPM', () => {
    useChip('linux');
    const key = createDpopKey();
    vi.mocked(signWithHardwareKey).mockImplementation(() => {
      throw new TpmAccessError();
    });

    expect(() => createDpopProof(key, request)).toThrow(
      "Couldn't sign with your DPoP key in this device's TPM. Your user can't open /dev/tpmrm0. To log in with DPoP again, run"
    );
  });

  it("fails a request on the first try, with only that message, when the chip can't sign", async () => {
    useChip('darwin');
    const key = createDpopKey();
    client.authConfig = { token: 'vca_token', dpop: { key } };
    vi.mocked(signWithHardwareKey)
      .mockClear()
      .mockImplementation(() => {
        throw new Error('SecKeyCreateSignature failed with error -25308.');
      });

    const error = await client.fetch('/v2/user').catch(error => error);

    expect(error).toBeInstanceOf(DpopKeyUnavailableError);
    // A `code` is what makes the CLI print the message as is, without
    // "An unexpected error occurred".
    expect(error.code).toBe('DPOP_KEY_UNAVAILABLE');
    expect(signWithHardwareKey).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('a Secure Enclave key', () => {
  it('is closed once the removed login is saved, so it is never reused', () => {
    useChip('darwin');
    const key = createDpopKey();
    client.authConfig = { token: 'vca_token', dpop: { key } };
    vi.mocked(client.persistAuthConfig).mockRestore();
    vi.mocked(deleteHardwareKey).mockClear();

    client.emptyAuthConfig();
    client.persistAuthConfig();

    expect(deleteHardwareKey).toHaveBeenCalledWith(key);
  });
});

describe('a TPM key', () => {
  let key: DpopPrivateKey;

  beforeEach(() => {
    useChip('win32');
    key = createDpopKey();
    client.authConfig = { token: 'vca_token', dpop: { key } };
    // Run the real method, so keys are deleted when the login is saved.
    vi.mocked(client.persistAuthConfig).mockRestore();
  });

  it('is kept through a step-up, which keeps the key', () => {
    client.updateAuthConfig({ token: 'vca_sudo', dpop: { key: { ...key } } });
    client.updateAuthConfig({ token: 'vca_refreshed' });
    client.persistAuthConfig();

    expect(deleteHardwareKey).not.toHaveBeenCalled();
  });

  it('is deleted once a new login that replaces it is saved', () => {
    client.updateAuthConfig({
      token: 'vca_new',
      dpop: { key: createDpopKey() },
    });
    expect(deleteHardwareKey).not.toHaveBeenCalled();

    client.persistAuthConfig();

    expect(deleteHardwareKey).toHaveBeenCalledWith(key);
  });

  it("is kept when the new login can't be saved, so the saved login still signs", () => {
    vi.mocked(persistAuthConfig).mockImplementation(() => {
      throw new Error('Not able to create credentials.json');
    });
    client.updateAuthConfig({
      token: 'vca_new',
      dpop: { key: createDpopKey() },
    });

    expect(() => client.persistAuthConfig()).toThrow(
      'Not able to create credentials.json'
    );
    expect(deleteHardwareKey).not.toHaveBeenCalledWith(key);
    expect(proofSignatureValid(createDpopProof(key, request))).toBe(true);
  });

  it("is kept when the login isn't saved (skipWrite)", () => {
    client.authConfig.skipWrite = true;
    client.updateAuthConfig({
      token: 'vca_new',
      dpop: { key: createDpopKey() },
    });
    client.persistAuthConfig();

    expect(deleteHardwareKey).not.toHaveBeenCalledWith(key);
  });

  it('is deleted once the removed login is saved', () => {
    client.emptyAuthConfig();
    expect(deleteHardwareKey).not.toHaveBeenCalled();

    client.persistAuthConfig();

    expect(deleteHardwareKey).toHaveBeenCalledWith(key);
  });

  it('is deleted when the login that made it fails', async () => {
    vi.stubEnv('__VERCEL_FF_DPOP', '1');
    client.authConfig = {};
    fetch.mockImplementation(async input => {
      const url = input instanceof Request ? input.url : String(input);
      const body = url.endsWith('.well-known/openid-configuration')
        ? {
            issuer: 'https://vercel.com/',
            device_authorization_endpoint: 'https://vercel.com/device',
            token_endpoint: 'https://vercel.com/token',
            revocation_endpoint: 'https://vercel.com/revoke',
            jwks_uri: 'https://vercel.com/jwks',
            introspection_endpoint: 'https://vercel.com/introspect',
          }
        : { error: 'server_error' };
      const status = 'error' in body ? 500 : 200;
      return {
        ok: status < 400,
        status,
        clone: () => ({ text: async () => JSON.stringify(body) }),
        json: async () => body,
      } as unknown as Response;
    });

    expect(await performDeviceCodeFlow(client)).toBeNull();

    expect(createHardwareKey).toHaveBeenCalledTimes(2);
    const newKey = vi.mocked(createHardwareKey).mock.results[1].value;
    expect(deleteHardwareKey).toHaveBeenCalledWith(
      expect.objectContaining({ tpm: newKey.tpm })
    );
    // Where the login's key was kept is tracked, with no detail about it.
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'dpop-key', value: 'tpm' },
    ]);
  });
});
