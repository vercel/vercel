import { describe, expect, it } from 'vitest';
import {
  DEFAULT_KEYCHAIN_ITEM,
  keychainArgs,
  keychainCacheLine,
  keychainCacheRef,
  keychainCacheVar,
  keychainCommand,
  keychainItemOfCommand,
  keychainItemOfValue,
  keychainLookup,
} from '../src/keychain';

const DESKTOP_ITEM = {
  service: 'Vercel AI Gateway',
  account: 'vercel-desktop-key',
};

describe('keychainLookup', () => {
  it('reads the CLI item by default', () => {
    expect(keychainLookup()).toBe(
      "$(/usr/bin/security find-generic-password -s 'Vercel AI Gateway' -a 'vercel-ai-gateway' -w 2>/dev/null)"
    );
    expect(DEFAULT_KEYCHAIN_ITEM.account).toBe('vercel-ai-gateway');
  });

  it('reads a host item, in fish syntax too', () => {
    expect(
      keychainLookup({
        fish: true,
        item: { service: 'Vercel AI Gateway', account: 'vercel-desktop-key' },
      })
    ).toBe(
      "(/usr/bin/security find-generic-password -s 'Vercel AI Gateway' -a 'vercel-desktop-key' -w 2>/dev/null)"
    );
  });

  it("refuses attributes that would break out of the shell's quotes", () => {
    expect(() =>
      keychainLookup({ item: { service: "x' ; rm -rf ~ ; '", account: 'a' } })
    ).toThrow();
  });
});

describe('key commands', () => {
  it('prints the key the way agents that run a command expect', () => {
    expect(keychainCommand(DESKTOP_ITEM)).toBe(
      "/usr/bin/security find-generic-password -s 'Vercel AI Gateway' -a 'vercel-desktop-key' -w"
    );
    expect(keychainArgs()).toEqual([
      'find-generic-password',
      '-s',
      'Vercel AI Gateway',
      '-a',
      'vercel-ai-gateway',
      '-w',
    ]);
  });

  it('recognizes only the commands setup writes', () => {
    const items = [DEFAULT_KEYCHAIN_ITEM, DESKTOP_ITEM];
    expect(
      keychainItemOfCommand(keychainCommand(DESKTOP_ITEM), undefined, items)
    ).toBe(DESKTOP_ITEM);
    expect(
      keychainItemOfCommand('/usr/bin/security', keychainArgs(), items)
    ).toBe(DEFAULT_KEYCHAIN_ITEM);
    expect(
      keychainItemOfCommand('op read op://me/key', undefined, items)
    ).toBeUndefined();
    expect(
      keychainItemOfCommand(
        '/usr/bin/security',
        [...keychainArgs(), '-g'],
        items
      )
    ).toBeUndefined();
  });
});

describe('cached keychain reads', () => {
  it('names the cache after the item, as earlier Vercel Desktop setups wrote it', () => {
    expect(keychainCacheVar()).toBe('_VERCEL_AI_GATEWAY_KEY');
    expect(keychainCacheVar(DESKTOP_ITEM)).toBe('_VERCEL_DESKTOP_KEY');
  });

  it('fills the cache once, and again when empty or inside tmux', () => {
    expect(keychainCacheLine({ item: DESKTOP_ITEM })).toBe(
      `[ -n "\${_VERCEL_DESKTOP_KEY-}" ] && [ -z "\${TMUX-}" ] || export _VERCEL_DESKTOP_KEY="$(/usr/bin/security find-generic-password -s 'Vercel AI Gateway' -a 'vercel-desktop-key' -w 2>/dev/null)"`
    );
    expect(keychainCacheLine({ fish: true })).toBe(
      `test -n "$_VERCEL_AI_GATEWAY_KEY"; and not set -q TMUX; or set -gx _VERCEL_AI_GATEWAY_KEY (/usr/bin/security find-generic-password -s 'Vercel AI Gateway' -a 'vercel-ai-gateway' -w 2>/dev/null)`
    );
  });

  it('recognizes a value that reads an item, cached or looked up', () => {
    const items = [DEFAULT_KEYCHAIN_ITEM, DESKTOP_ITEM];
    expect(
      keychainItemOfValue(keychainCacheRef({ item: DESKTOP_ITEM }), items)
    ).toBe(DESKTOP_ITEM);
    expect(keychainItemOfValue(keychainCacheRef({ fish: true }), items)).toBe(
      DEFAULT_KEYCHAIN_ITEM
    );
    expect(keychainItemOfValue(`"${keychainLookup()}"`, items)).toBe(
      DEFAULT_KEYCHAIN_ITEM
    );
    expect(keychainItemOfValue("'vck_plain'", items)).toBeUndefined();
  });
});
