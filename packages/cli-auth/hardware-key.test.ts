import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  verify,
} from 'node:crypto';
import {
  createHardwareKey,
  deleteHardwareKey,
  DPOP_KEY_CACHE_TTL_MS,
  hasSecurityChip,
  type HardwareKey,
  signWithHardwareKey,
} from './hardware-key';
import {
  createSecureEnclaveKey,
  unsealWithSecureEnclaveKey,
} from './secure-enclave';
import { createTpmKey, deleteTpmKey, unsealWithTpmKey } from './tpm';
import { hasLinuxTpm, sealWithLinuxTpm, unsealWithLinuxTpm } from './linux-tpm';
import { hasKoffi } from './koffi';

vi.mock('./secure-enclave', () => ({
  createSecureEnclaveKey: vi.fn(),
  unsealWithSecureEnclaveKey: vi.fn(),
}));
vi.mock('./tpm', () => ({
  createTpmKey: vi.fn(),
  unsealWithTpmKey: vi.fn(),
  deleteTpmKey: vi.fn(),
}));
vi.mock('./linux-tpm', () => ({
  hasLinuxTpm: vi.fn(),
  sealWithLinuxTpm: vi.fn(),
  unsealWithLinuxTpm: vi.fn(),
}));
vi.mock('./koffi', () => ({
  hasKoffi: vi.fn(),
}));

const data = new Uint8Array([1, 2, 3]);

/** A chip that seals by remembering secrets under a random handle. */
function useChip(platform: 'darwin' | 'win32' | 'linux') {
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
  const sealedSecrets = new Map<string, Buffer>();
  const seal = (secret: Buffer) => {
    // Unique, like the real thing.
    const sealed = Buffer.from(randomUUID());
    // A copy: the caller wipes `secret` once it's sealed.
    sealedSecrets.set(sealed.toString(), Buffer.from(new Uint8Array(secret)));
    return sealed;
  };
  const unseal = (sealed: Buffer) => {
    const secret = sealedSecrets.get(sealed.toString());
    if (!secret) {
      throw new Error('Unseal failed.');
    }
    return Buffer.from(new Uint8Array(secret));
  };
  vi.mocked(createSecureEnclaveKey).mockImplementation(secret => ({
    wrapped: Buffer.from('wrapped'),
    sealed: seal(secret),
  }));
  vi.mocked(unsealWithSecureEnclaveKey).mockImplementation((_wrapped, sealed) =>
    unseal(sealed)
  );
  vi.mocked(createTpmKey).mockImplementation((_name, secret) => seal(secret));
  vi.mocked(unsealWithTpmKey).mockImplementation((_name, sealed) =>
    unseal(sealed)
  );
  vi.mocked(sealWithLinuxTpm).mockImplementation(secret => ({
    public: Buffer.from('public'),
    private: seal(secret),
  }));
  vi.mocked(unsealWithLinuxTpm).mockImplementation(sealed =>
    unseal(sealed.private)
  );
  return sealedSecrets;
}

function verifies(key: HardwareKey, signature: Buffer): boolean {
  return verify(
    'sha256',
    data,
    {
      key: createPublicKey({
        key: { kty: 'EC', crv: 'P-256', x: key.x, y: key.y },
        format: 'jwk',
      }),
      dsaEncoding: 'ieee-p1363',
    },
    new Uint8Array(signature)
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('hasSecurityChip', () => {
  test.each([
    ['darwin', true, false, true],
    ['darwin', false, false, false],
    ['win32', true, false, true],
    ['win32', false, false, false],
    ['linux', false, true, true],
    ['linux', true, false, false],
    ['freebsd', true, true, false],
  ] as const)('on %s, with koffi: %s, with a Linux TPM: %s, is %s', (platform, koffi, linuxTpm, expected) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
    vi.mocked(hasKoffi).mockReturnValue(koffi);
    vi.mocked(hasLinuxTpm).mockReturnValue(linuxTpm);

    expect(hasSecurityChip()).toBe(expected);
  });
});

describe('createHardwareKey', () => {
  test('throws where there is no supported security chip', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('freebsd');

    expect(() => createHardwareKey()).toThrow(
      "There's no supported security chip on freebsd."
    );
  });

  test.each([
    ['darwin', 'secureEnclave'],
    ['win32', 'tpm'],
    ['linux', 'tpmPublic'],
  ] as const)('on %s, saves the key only sealed by the chip (%s)', (platform, field) => {
    const sealedSecrets = useChip(platform);

    const key = createHardwareKey();

    expect(key).not.toHaveProperty('d');
    expect(key).toHaveProperty(field);
    expect(sealedSecrets.size).toBe(1);
    if ('tpm' in key) {
      expect(key.tpm).toMatch(/^vercel-cli-dpop-/);
    }
    expect(verifies(key, signWithHardwareKey(key, data))).toBe(true);
  });
});

describe('signWithHardwareKey', () => {
  test.each([
    'darwin',
    'win32',
    'linux',
  ] as const)('on %s, unseals the key once and reuses it to sign', platform => {
    useChip(platform);
    const key = createHardwareKey();
    const unseal = {
      darwin: unsealWithSecureEnclaveKey,
      win32: unsealWithTpmKey,
      linux: unsealWithLinuxTpm,
    }[platform];

    for (let i = 0; i < 3; i++) {
      expect(verifies(key, signWithHardwareKey(key, data))).toBe(true);
    }

    expect(unseal).toHaveBeenCalledTimes(1);
  });

  test('unseals the key again 30 minutes after it was unsealed, however often it signs', () => {
    useChip('darwin');
    const key = createHardwareKey();

    signWithHardwareKey(key, data);
    vi.advanceTimersByTime(DPOP_KEY_CACHE_TTL_MS - 1);
    signWithHardwareKey(key, data);
    expect(unsealWithSecureEnclaveKey).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    signWithHardwareKey(key, data);

    expect(unsealWithSecureEnclaveKey).toHaveBeenCalledTimes(2);
  });

  test('drops the unsealed key 30 minutes after unsealing it, even if nothing signs again', () => {
    useChip('win32');
    const key = createHardwareKey();
    vi.clearAllTimers();

    signWithHardwareKey(key, data);
    // The only timer is the one that drops the key.
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(DPOP_KEY_CACHE_TTL_MS - 1);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(vi.getTimerCount()).toBe(0);

    signWithHardwareKey(key, data);
    expect(unsealWithTpmKey).toHaveBeenCalledTimes(2);
  });

  test("throws, and keeps nothing, when the chip can't unseal", () => {
    useChip('darwin');
    const key = createHardwareKey();
    vi.mocked(unsealWithSecureEnclaveKey).mockImplementationOnce(() => {
      throw new Error('SecKeyCreateDecryptedData failed with error -25308.');
    });

    expect(() => signWithHardwareKey(key, data)).toThrow(
      'SecKeyCreateDecryptedData failed with error -25308.'
    );
    // The next request asks the chip again.
    expect(verifies(key, signWithHardwareKey(key, data))).toBe(true);
    expect(unsealWithSecureEnclaveKey).toHaveBeenCalledTimes(2);
  });

  test("throws when what's unsealed isn't the login's key", () => {
    useChip('win32');
    const key = createHardwareKey();
    const other = generateKeyPairSync('ec', {
      namedCurve: 'P-256',
    }).privateKey.export({ format: 'jwk' });
    vi.mocked(unsealWithTpmKey).mockReturnValue(
      Buffer.from(other.d as string, 'base64url')
    );

    expect(() => signWithHardwareKey(key, data)).toThrow(
      "The unsealed DPoP key doesn't match its public key."
    );
  });

  test.each([
    'darwin',
    'win32',
    'linux',
  ] as const)('on %s, forgets a deleted key, so it is unsealed again', platform => {
    useChip(platform);
    const key = createHardwareKey();
    const unseal = {
      darwin: unsealWithSecureEnclaveKey,
      win32: unsealWithTpmKey,
      linux: unsealWithLinuxTpm,
    }[platform];

    signWithHardwareKey(key, data);
    deleteHardwareKey(key);
    signWithHardwareKey(key, data);
    expect(unseal).toHaveBeenCalledTimes(2);
    if ('tpm' in key) {
      expect(deleteTpmKey).toHaveBeenCalledWith(key.tpm);
    } else {
      expect(deleteTpmKey).not.toHaveBeenCalled();
    }
  });
});
