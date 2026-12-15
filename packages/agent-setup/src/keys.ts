import { createHash } from 'node:crypto';
import { detectShellRc } from './apply';
import {
  MANAGED_BLOCK_END,
  MANAGED_BLOCK_START,
  readFileOrNull,
} from './config-files';
import { DEFAULT_KEYCHAIN_ITEM, type KeychainItem } from './keychain';
import { keychainAccess } from './keychain-access';

export type GatewayKeySource =
  | { kind: 'keychain'; service: string; account: string; label?: string }
  | { kind: 'shell'; path: string }
  | { kind: 'environment'; name: string };

/** A key found on this machine, named by a fingerprint and its last four characters, never by the key. */
export interface GatewayKeyCandidate {
  readonly fingerprint: string;
  readonly last4: string;
  readonly sources: readonly GatewayKeySource[];
}

export interface DiscoverGatewayKeysOptions {
  home: string;
  env?: NodeJS.ProcessEnv;
  shellRcOverride?: string;
  /** Keychain items to look in besides the CLI's, such as a host's own. */
  keychainItems?: Array<KeychainItem & { label?: string }>;
}

const KEY = /\bvck_[A-Za-z0-9_-]{8,}/;

function keysIn(text: string): string[] {
  return [...new Set([...text.matchAll(new RegExp(KEY, 'g'))].map(m => m[0]))];
}

/** Lets a host match a key it holds against the candidates without passing the key around. */
export function gatewayKeyFingerprint(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

async function shellRcKeys(home: string, override?: string) {
  const path = detectShellRc(home, override);
  const text = await readFileOrNull(path).catch(() => null);
  const start = text?.indexOf(MANAGED_BLOCK_START) ?? -1;
  const end = text?.indexOf(MANAGED_BLOCK_END) ?? -1;
  if (!text || start === -1 || end <= start) return { path, keys: [] };
  return { path, keys: keysIn(text.slice(start, end)) };
}

export async function discoverGatewayKeys(
  options: DiscoverGatewayKeysOptions
): Promise<readonly GatewayKeyCandidate[]> {
  const found: Array<{ key: string; source: GatewayKeySource }> = [];
  const access = keychainAccess();
  const items: Array<KeychainItem & { label?: string }> = [
    DEFAULT_KEYCHAIN_ITEM,
    ...(options.keychainItems ?? []),
  ];
  const unique = items.filter(
    (item, i) =>
      items.findIndex(
        other =>
          other.service === item.service && other.account === item.account
      ) === i
  );
  const stored = access
    ? await Promise.all(unique.map(item => access.read(item)))
    : [];
  unique.forEach((item, i) => {
    const value = stored[i];
    for (const key of typeof value === 'string' ? keysIn(value) : [])
      found.push({
        key,
        source: {
          kind: 'keychain',
          service: item.service,
          account: item.account,
          ...(item.label ? { label: item.label } : {}),
        },
      });
  });
  const shell = await shellRcKeys(options.home, options.shellRcOverride);
  for (const key of shell.keys)
    found.push({ key, source: { kind: 'shell', path: shell.path } });
  for (const [name, value] of Object.entries(options.env ?? process.env)) {
    for (const key of keysIn(value ?? ''))
      found.push({ key, source: { kind: 'environment', name } });
  }
  const candidates = new Map<string, GatewayKeyCandidate>();
  for (const { key, source } of found) {
    const fingerprint = gatewayKeyFingerprint(key);
    const candidate = candidates.get(fingerprint);
    candidates.set(fingerprint, {
      fingerprint,
      last4: key.slice(-4),
      sources: [...(candidate?.sources ?? []), source],
    });
  }
  return [...candidates.values()];
}
