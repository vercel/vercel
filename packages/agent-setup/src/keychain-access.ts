import { execFile } from 'node:child_process';
import {
  isKeychainAvailable,
  keychainArgs,
  type KeychainItem,
} from './keychain';

/** Async with time limits, since a locked keychain's dialog can wait forever. `read`: null when missing, undefined when
 * the Keychain didn't answer. */
export interface KeychainAccess {
  read(item: KeychainItem): Promise<string | null | undefined>;
  exists(item: KeychainItem): Promise<boolean | undefined>;
  addIfMissing(item: KeychainItem, secret: string): Promise<void>;
  remove(item: KeychainItem): Promise<boolean>;
}

const SECURITY = '/usr/bin/security';
const TIMEOUT_MS = 20_000;
const NOT_FOUND = 44;

function run(
  args: string[],
  input?: string
): Promise<{ code: number | null; stdout: string }> {
  return new Promise(done => {
    const child = execFile(
      SECURITY,
      args,
      { encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 1 << 20 },
      (error, stdout) => {
        const code = (error as { code?: unknown } | null)?.code;
        done({
          code: error ? (typeof code === 'number' ? code : null) : 0,
          stdout,
        });
      }
    );
    child.stdin?.end(input ?? '');
  });
}

function attributes(item: KeychainItem): string[] {
  return keychainArgs(item).slice(1, -1);
}

const systemKeychain: KeychainAccess = {
  async read(item) {
    const { code, stdout } = await run(keychainArgs(item));
    if (code === 0) return stdout.trim() || null;
    return code === NOT_FOUND ? null : undefined;
  },
  async exists(item) {
    const { code } = await run(['find-generic-password', ...attributes(item)]);
    return code === 0 ? true : code === NOT_FOUND ? false : undefined;
  },
  async addIfMissing(item, secret) {
    const [, service, , account] = attributes(item);
    if (!/^[A-Za-z0-9_.-]+$/.test(secret)) {
      throw new Error('That secret can’t be stored safely.');
    }
    await run(
      ['-i'],
      `add-generic-password -s "${service}" -a "${account}" -w "${secret}"\n`
    );
  },
  async remove(item) {
    const { code } = await run([
      'delete-generic-password',
      ...attributes(item),
    ]);
    return code === 0 || code === NOT_FOUND;
  },
};

let testAccess: KeychainAccess | undefined;

export function keychainAccess(): KeychainAccess | undefined {
  if (process.env.VERCEL_AGENT_SETUP_KEYCHAIN === '0') return undefined;
  if (testAccess) return testAccess;
  return isKeychainAvailable() ? systemKeychain : undefined;
}

export function setKeychainAccessForTests(access?: KeychainAccess): void {
  testAccess = access;
}
