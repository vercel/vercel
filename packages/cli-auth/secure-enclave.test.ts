import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const loadKoffiMock = vi.hoisted(() => vi.fn());
vi.mock('./koffi', () => ({
  loadKoffi: loadKoffiMock,
}));

function createMockKoffi(options?: { decryptErrorCode?: number }) {
  const symbols = new Map<string, bigint>();
  let nextPointer = 100n;
  const pointerFor = (name: string): bigint => {
    const existing = symbols.get(name);
    if (existing !== undefined) return existing;
    const ptr = nextPointer++;
    symbols.set(name, ptr);
    return ptr;
  };

  const secAccessControlCalls: Array<{
    protection: bigint;
    flags: number;
  }> = [];
  const dictEntries: Array<{ key: bigint; value: bigint }> = [];
  const dataStore = new Map<bigint, Buffer>();
  const wrappedBytes = Buffer.from('wrapped-se-key');
  const sealedBytes = Buffer.from('sealed-secret');
  const unsealedBytes = Buffer.from('plain-secret');
  const wrappedPtr = pointerFor('WRAPPED_DATA');
  const sealedPtr = pointerFor('SEALED_DATA');
  const unsealedPtr = pointerFor('UNSEALED_DATA');
  dataStore.set(wrappedPtr, wrappedBytes);
  dataStore.set(sealedPtr, sealedBytes);
  dataStore.set(unsealedPtr, unsealedBytes);

  const errorPtr = pointerFor('CF_ERROR');
  const cfFuncs: Record<string, (...args: unknown[]) => unknown> = {
    CFRelease: () => {},
    CFDictionaryCreateMutable: () => pointerFor(`dict-${nextPointer}`),
    CFDictionarySetValue: (_dict, key, value) => {
      dictEntries.push({ key: key as bigint, value: value as bigint });
    },
    CFDictionaryGetValue: () => wrappedPtr,
    CFDataCreate: (_alloc, bytes) => {
      const ptr = pointerFor(`data-${nextPointer}`);
      dataStore.set(ptr, Buffer.from(bytes as Uint8Array));
      return ptr;
    },
    CFDataGetLength: data => dataStore.get(data as bigint)?.length ?? 0,
    CFDataGetBytePtr: data => data,
    CFNumberCreate: () => pointerFor(`num-${nextPointer}`),
    CFStringCreateWithCString: () => pointerFor(`str-${nextPointer}`),
    CFErrorGetCode: () => options?.decryptErrorCode ?? -1,
  };

  const secFuncs: Record<string, (...args: unknown[]) => unknown> = {
    SecAccessControlCreateWithFlags: (_alloc, protection, flags) => {
      secAccessControlCalls.push({
        protection: protection as bigint,
        flags: flags as number,
      });
      return pointerFor('ACCESS_CONTROL');
    },
    SecKeyCreateRandomKey: () => pointerFor('PRIVATE_KEY'),
    SecKeyCreateWithData: () => pointerFor('LOADED_KEY'),
    SecKeyCopyAttributes: () => pointerFor('KEY_ATTRS'),
    SecKeyCopyPublicKey: () => pointerFor('PUBLIC_KEY'),
    SecKeyCreateEncryptedData: () => sealedPtr,
    SecKeyCreateDecryptedData: (_key, _alg, _ct, outError) => {
      if (options?.decryptErrorCode !== undefined) {
        (outError as [bigint | null])[0] = errorPtr;
        return null;
      }
      return unsealedPtr;
    },
  };

  const koffi = {
    load(path: string) {
      const funcs = path.includes('CoreFoundation') ? cfFuncs : secFuncs;
      return {
        func(sig: string) {
          const match = sig.match(/\b([A-Za-z0-9_]+)\s*\(/);
          const name = match?.[1] ?? '';
          const impl = funcs[name];
          if (!impl) {
            throw new Error(`Unexpected FFI function: ${sig}`);
          }
          return impl;
        },
        symbol(name: string) {
          return pointerFor(`sym:${name}`);
        },
      };
    },
    decode(sym: bigint) {
      return sym;
    },
    view(ptr: bigint, length: number) {
      const buf = dataStore.get(ptr);
      if (!buf) {
        throw new Error(`Unknown CFData pointer: ${ptr}`);
      }
      return new Uint8Array(buf.subarray(0, length));
    },
  };

  return {
    koffi,
    symbols,
    secAccessControlCalls,
    dictEntries,
    wrappedBytes,
    sealedBytes,
    unsealedBytes,
  };
}

describe('secure-enclave', () => {
  beforeEach(() => {
    vi.resetModules();
    loadKoffiMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('creates Secure Enclave keys with kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly', async () => {
    const mock = createMockKoffi();
    loadKoffiMock.mockReturnValue(mock.koffi);

    const { createSecureEnclaveKey } = await import('./secure-enclave');
    const result = createSecureEnclaveKey(Buffer.from('plain-secret'));

    expect(result.wrapped).toEqual(mock.wrappedBytes);
    expect(result.sealed).toEqual(mock.sealedBytes);
    expect(mock.secAccessControlCalls).toEqual([
      {
        protection: mock.symbols.get(
          'sym:kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly'
        ),
        flags: 1 << 30,
      },
    ]);
    expect(mock.dictEntries).toContainEqual({
      key: mock.symbols.get('sym:kSecAttrAccessControl'),
      value: mock.symbols.get('ACCESS_CONTROL'),
    });
    expect(
      mock.symbols.has('sym:kSecAttrAccessibleWhenUnlockedThisDeviceOnly')
    ).toBe(false);
  });

  test('throws SecureEnclaveLockedError on errSecInteractionNotAllowed (-25308)', async () => {
    const mock = createMockKoffi({ decryptErrorCode: -25308 });
    loadKoffiMock.mockReturnValue(mock.koffi);

    const { SecureEnclaveLockedError, unsealWithSecureEnclaveKey } =
      await import('./secure-enclave');

    expect(() =>
      unsealWithSecureEnclaveKey(mock.wrappedBytes, mock.sealedBytes)
    ).toThrow(SecureEnclaveLockedError);
  });
});
