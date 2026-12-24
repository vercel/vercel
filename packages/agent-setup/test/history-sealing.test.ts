import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { KeychainItem } from '../src/keychain';
import {
  type KeychainAccess,
  setKeychainAccessForTests,
} from '../src/keychain-access';
import {
  resetSealingKeysForTests,
  seal,
  sealingKey,
  sha256Hex,
  unseal,
  unsealingKey,
} from '../src/history/sealing';

process.env.VERCEL_AGENT_SETUP_KEYCHAIN = '0';
const posix = process.platform !== 'win32';
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'agent-setup-sealing-'));
  resetSealingKeysForTests();
});

afterEach(async () => {
  process.env.VERCEL_AGENT_SETUP_KEYCHAIN = '0';
  setKeychainAccessForTests(undefined);
  await rm(root, { recursive: true, force: true });
});

describe('sealing', () => {
  it('seals copies so they open only with the key and the recorded hash', async () => {
    const { key, source } = await sealingKey(root);
    expect(source).toBe('file');
    const data = Buffer.from('export TOKEN=vck_secretvalue0123456789\n');
    const sha = sha256Hex(data);
    const sealed = seal(data, key, sha);
    expect(sealed.toString('latin1')).not.toContain('vck_');
    expect(unseal(sealed, key, sha).toString()).toBe(data.toString());
    const flipped = Buffer.from(sealed.toString('base64'), 'base64');
    flipped[flipped.length - 1] ^= 1;
    expect(() => unseal(flipped, key, sha)).toThrow();
    expect(() => unseal(sealed, key, sha256Hex('other'))).toThrow();
    if (posix) {
      expect((await stat(join(root, 'snapshot.key'))).mode & 0o777).toBe(0o600);
    }
  });

  it('agrees on one key when several callers create it at once', async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, async () => {
        resetSealingKeysForTests();
        return (await sealingKey(root)).key.toString('hex');
      })
    );
    expect(new Set(results).size).toBe(1);
    resetSealingKeysForTests();
    expect((await unsealingKey(root, 'file'))?.toString('hex')).toBe(
      results[0]
    );
  });

  it('moves a corrupt key file aside and makes a new one', async () => {
    await writeFile(join(root, 'snapshot.key'), '');
    expect(await unsealingKey(root, 'file')).toBeUndefined();
    const { key } = await sealingKey(root);
    expect(key.length).toBe(32);
    const names = await readdir(root);
    expect(names).toContain('snapshot.key');
    expect(names.some(name => name.startsWith('snapshot.key.invalid-'))).toBe(
      true
    );
  });
});

function fakeKeychain(initial?: string) {
  const items = new Map<string, string>();
  const id = (item: KeychainItem) => `${item.service}/${item.account}`;
  let reads = 0;
  const access: KeychainAccess & { reads: () => number; fail?: boolean } = {
    async read(item) {
      reads++;
      if (access.fail) return undefined;
      return items.get(id(item)) ?? null;
    },
    async exists(item) {
      return items.has(id(item));
    },
    async addIfMissing(item, secret) {
      if (!items.has(id(item))) items.set(id(item), initial ?? secret);
    },
    async remove(item) {
      return items.delete(id(item));
    },
    reads: () => reads,
  };
  return access;
}

describe('sealing with the Keychain', () => {
  beforeEach(() => {
    delete process.env.VERCEL_AGENT_SETUP_KEYCHAIN;
  });

  it('adds the key, then uses whatever reading it back gives', async () => {
    const winner = Buffer.alloc(32, 7).toString('base64url');
    setKeychainAccessForTests(fakeKeychain(winner));
    const { key, source } = await sealingKey(root);
    expect(source).toBe('keychain');
    expect(key.toString('base64url')).toBe(winner);
  });

  it('falls back to the key file and stops asking a Keychain that does not answer', async () => {
    const keychain = fakeKeychain();
    keychain.fail = true;
    setKeychainAccessForTests(keychain);
    expect((await sealingKey(root)).source).toBe('file');
    expect((await sealingKey(root)).source).toBe('file');
    expect(await unsealingKey(root, 'keychain')).toBeUndefined();
    expect(keychain.reads()).toBe(1);
  });

  it('is never asked when VERCEL_AGENT_SETUP_KEYCHAIN=0', async () => {
    process.env.VERCEL_AGENT_SETUP_KEYCHAIN = '0';
    const keychain = fakeKeychain();
    setKeychainAccessForTests(keychain);
    expect((await sealingKey(root)).source).toBe('file');
    expect(keychain.reads()).toBe(0);
  });
});
