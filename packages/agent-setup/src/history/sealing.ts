import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { chmod, link, lstat, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { KeychainItem } from '../keychain';
import { keychainAccess } from '../keychain-access';
import { stageFile } from '../state';
import { withHistoryLock } from './lock';

// Node's Buffer typings lag TypeScript's typed-array generics, and a view of the same memory satisfies both.
const view = (data: Buffer): Uint8Array =>
  new Uint8Array(data.buffer, data.byteOffset, data.byteLength);

/** Copies can hold a key a file already had, so each is sealed with a Keychain key, else an owner-only key file, which
 * protects little against whatever can read the directory: hosts can tell from `sealed: 'file'` and say so. */
export type SealSource = 'keychain' | 'file';

export const SEALING_KEYCHAIN_ITEM: KeychainItem = {
  service: 'Vercel agent setup history',
  account: 'snapshot-key',
};

const KEY_FILE = 'snapshot.key';
const keys = new Map<string, Buffer>();
let keychainRefused = false;

export function resetSealingKeysForTests(): void {
  keys.clear();
  keychainRefused = false;
}

export function sha256Hex(data: string | Buffer): string {
  return createHash('sha256')
    .update(typeof data === 'string' ? data : view(data))
    .digest('hex');
}

function decodeKey(text: string | null | undefined): Buffer | undefined {
  const trimmed = text?.trim() ?? '';
  return /^[A-Za-z0-9_-]{43}$/.test(trimmed)
    ? Buffer.from(trimmed, 'base64url')
    : undefined;
}

async function keychainKey(create: boolean): Promise<Buffer | undefined> {
  const cached = keys.get('keychain');
  const access = keychainAccess();
  if (cached || !access || keychainRefused) return cached;
  let stored = await access.read(SEALING_KEYCHAIN_ITEM);
  if (stored === null && create) {
    await access.addIfMissing(
      SEALING_KEYCHAIN_ITEM,
      randomBytes(32).toString('base64url')
    );
    stored = await access.read(SEALING_KEYCHAIN_ITEM);
  }
  const key = decodeKey(stored);
  if (key) keys.set('keychain', key);
  else if (stored !== null || create) keychainRefused = true;
  return key;
}

async function readKeyFile(path: string): Promise<Buffer | undefined> {
  try {
    const info = await lstat(path);
    if (!info.isFile()) return undefined;
    if (typeof process.getuid === 'function') {
      if (info.uid !== process.getuid()) return undefined;
      if (info.mode & 0o077) await chmod(path, 0o600);
    }
    return decodeKey(await readFile(path, 'utf8'));
  } catch {
    return undefined;
  }
}

async function createKeyFile(dir: string, path: string): Promise<Buffer> {
  await lstat(path).then(
    () => rename(path, `${path}.invalid-${randomBytes(4).toString('hex')}`),
    () => {}
  );
  const temporary = await stageFile(
    path,
    randomBytes(32).toString('base64url'),
    0o600
  );
  await link(temporary, path).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  });
  await unlink(temporary).catch(() => {});
  const key = await readKeyFile(path);
  if (!key) throw new Error(`Can’t create the sealing key in ${dir}.`);
  return key;
}

async function fileKey(
  dir: string,
  create: boolean
): Promise<Buffer | undefined> {
  const path = join(dir, KEY_FILE);
  let key = keys.get(path) ?? (await readKeyFile(path));
  if (!key && create) {
    key = await withHistoryLock(
      dir,
      async () => (await readKeyFile(path)) ?? createKeyFile(dir, path)
    );
  }
  if (key) keys.set(path, key);
  return key;
}

export async function sealingKey(
  dir: string
): Promise<{ key: Buffer; source: SealSource }> {
  const keychain = await keychainKey(true);
  if (keychain) return { key: keychain, source: 'keychain' };
  return { key: (await fileKey(dir, true))!, source: 'file' };
}

/** Never creates a key: a copy sealed with one that's gone can't be opened anyway. */
export function unsealingKey(
  dir: string,
  source: SealSource
): Promise<Buffer | undefined> {
  return source === 'keychain' ? keychainKey(false) : fileKey(dir, false);
}

const context = (sha256: string) =>
  view(Buffer.from(`agent-setup-history:${sha256}`));

export function seal(data: Buffer, key: Buffer, sha256: string): Buffer {
  const iv = view(randomBytes(12));
  const cipher = createCipheriv('aes-256-gcm', view(key), iv);
  cipher.setAAD(context(sha256));
  const body = [view(cipher.update(view(data))), view(cipher.final())];
  return Buffer.concat([iv, view(cipher.getAuthTag()), ...body]);
}

export function unseal(sealed: Buffer, key: Buffer, sha256: string): Buffer {
  if (sealed.length < 28) throw new Error('The kept copy is truncated.');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    view(key),
    view(sealed.subarray(0, 12))
  );
  decipher.setAAD(context(sha256));
  decipher.setAuthTag(view(sealed.subarray(12, 28)));
  const data = Buffer.concat([
    view(decipher.update(view(sealed.subarray(28)))),
    view(decipher.final()),
  ]);
  if (sha256Hex(data) !== sha256) {
    throw new Error('The kept copy doesn’t match what was recorded.');
  }
  return data;
}
