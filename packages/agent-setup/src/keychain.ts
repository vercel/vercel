import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

/**
 * Optional macOS Keychain storage for the AI Gateway key. When available the
 * secret stays in the login keychain and the shell rc resolves it at runtime,
 * so the plaintext key never lands in a config file. Everything here is a
 * no-op (or returns `false`) off macOS, so callers fall back to writing the key
 * directly.
 */
const SECURITY_BIN = '/usr/bin/security';

/** Which generic-password item holds the key. Hosts that keep their own item pass it in. */
export interface KeychainItem {
  service: string;
  account: string;
}

export const DEFAULT_KEYCHAIN_ITEM: KeychainItem = {
  service: 'Vercel AI Gateway',
  account: 'vercel-ai-gateway',
};

// The lookup is spliced into shell files inside single quotes.
const SAFE_ATTRIBUTE = /^[A-Za-z0-9 ._-]+$/;

function checkedItem(item: KeychainItem): KeychainItem {
  if (
    !SAFE_ATTRIBUTE.test(item.service) ||
    !SAFE_ATTRIBUTE.test(item.account)
  ) {
    throw new Error(
      'Keychain service and account may only contain letters, digits, spaces, ".", "_" and "-".'
    );
  }
  return item;
}

export function isKeychainAvailable(): boolean {
  return process.platform === 'darwin' && existsSync(SECURITY_BIN);
}

/**
 * Stores `key` without it ever being in a process's arguments, which other accounts can read while it runs:
 * `security -i` reads the command from stdin. A key with characters that could break out of its quotes is refused,
 * and since `-i` exits 0 even when the command fails, the item is read back to confirm.
 */
export function storeKeyInKeychain(
  key: string,
  item: KeychainItem = DEFAULT_KEYCHAIN_ITEM
): boolean {
  const { service, account } = checkedItem(item);
  if (!/^[A-Za-z0-9_.-]+$/.test(key)) return false;
  try {
    execFileSync(SECURITY_BIN, ['-i'], {
      input: `add-generic-password -U -s "${service}" -a "${account}" -w "${key}"\n`,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
  } catch {
    return false;
  }
  return readKeyFromKeychain(item) === key;
}

export function readKeyFromKeychain(
  item: KeychainItem = DEFAULT_KEYCHAIN_ITEM
): string | undefined {
  if (!isKeychainAvailable()) {
    return undefined;
  }
  const { service, account } = checkedItem(item);
  try {
    const out = execFileSync(
      SECURITY_BIN,
      ['find-generic-password', '-s', service, '-a', account, '-w'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    return out.trim() || undefined;
  } catch {
    return undefined;
  }
}

/** `security`'s arguments that print the key, for agents that run a command for it (Codex's provider `auth`). */
export function keychainArgs(
  item: KeychainItem = DEFAULT_KEYCHAIN_ITEM
): string[] {
  const { service, account } = checkedItem(item);
  return ['find-generic-password', '-s', service, '-a', account, '-w'];
}

/** The command and arguments that print the key, for agents that run one without a shell (Codex's provider `auth`). */
export function keychainAuthCommand(
  item: KeychainItem = DEFAULT_KEYCHAIN_ITEM
): { command: string; args: string[] } {
  return { command: SECURITY_BIN, args: keychainArgs(item) };
}

/** The shell command that prints the key, for agents that run one (Claude Code's `apiKeyHelper`, in /bin/sh). */
export function keychainCommand(
  item: KeychainItem = DEFAULT_KEYCHAIN_ITEM
): string {
  const { service, account } = checkedItem(item);
  return `${SECURITY_BIN} find-generic-password -s '${service}' -a '${account}' -w`;
}

/**
 * The item a key command reads, when it's one setup writes for one of `items` (as a shell command, or as a command
 * with arguments), so setup can take out its own and leave one the person wrote.
 */
export function keychainItemOfCommand(
  command: unknown,
  args: unknown,
  items: KeychainItem[]
): KeychainItem | undefined {
  return items.find(item =>
    args === undefined
      ? command === keychainCommand(item)
      : command === SECURITY_BIN &&
        Array.isArray(args) &&
        args.join('\0') === keychainArgs(item).join('\0')
  );
}

/** The command substitution a shell rc uses to read the key at startup. */
export function keychainLookup(
  opts: { fish?: boolean; item?: KeychainItem } = {}
): string {
  const { service, account } = checkedItem(opts.item ?? DEFAULT_KEYCHAIN_ITEM);
  const cmd = `${SECURITY_BIN} find-generic-password -s '${service}' -a '${account}' -w 2>/dev/null`;
  return opts.fish ? `(${cmd})` : `$(${cmd})`;
}

/**
 * With cached reads, the shell rc reads each item once into an exported variable that every variable holding the key
 * copies: one `security` call per item instead of one per variable, and none in a shell started from one that already
 * has it. An empty value (the item missing, the keychain locked) is read again, and so is any value inside tmux,
 * whose panes inherit the environment the tmux server started with, possibly from before the key last changed.
 */
export function keychainCacheVar(
  item: KeychainItem = DEFAULT_KEYCHAIN_ITEM
): string {
  const name = checkedItem(item)
    .account.toUpperCase()
    .replace(/[^A-Z0-9]/g, '_');
  return `_${name}${name.endsWith('KEY') ? '' : '_KEY'}`;
}

/** The rc line that fills the item's variable when it's empty: not an `export`/`set -gx` line, so the managed block
 * never carries it forward as one of the variables setup writes. */
export function keychainCacheLine(
  opts: { fish?: boolean; item?: KeychainItem } = {}
): string {
  const name = keychainCacheVar(opts.item);
  return opts.fish
    ? `test -n "$${name}"; and not set -q TMUX; or set -gx ${name} ${keychainLookup(opts)}`
    : `[ -n "\${${name}-}" ] && [ -z "\${TMUX-}" ] || export ${name}="${keychainLookup(opts)}"`;
}

/** The item a keychainCacheLine reads, so a block written for an item setup doesn't know keeps filling its variable. */
export function keychainItemOfCacheLine(
  line: string
): KeychainItem | undefined {
  const match = / -s '([A-Za-z0-9 ._-]+)' -a '([A-Za-z0-9 ._-]+)' /.exec(line);
  const item = match && { service: match[1], account: match[2] };
  return item &&
    [false, true].some(fish => keychainCacheLine({ fish, item }) === line)
    ? item
    : undefined;
}

/** The value a variable holding the item's key is given: its cached copy. */
export function keychainCacheRef(
  opts: { fish?: boolean; item?: KeychainItem } = {}
): string {
  const ref = `$${keychainCacheVar(opts.item)}`;
  return opts.fish ? ref : `"${ref}"`;
}

/** Which of `items` an rc assignment's value reads, as a cached copy or a lookup of its own, if any. */
export function keychainItemOfValue(
  value: string,
  items: KeychainItem[]
): KeychainItem | undefined {
  return items.find(item =>
    [false, true].some(
      fish =>
        value === keychainCacheRef({ fish, item }) ||
        value ===
          (fish
            ? keychainLookup({ fish, item })
            : `"${keychainLookup({ item })}"`)
    )
  );
}
