import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const execFileSync = vi.fn();
vi.mock('node:child_process', () => ({ execFileSync }));
vi.mock('node:fs', () => ({ existsSync: () => true }));

const { storeKeyInKeychain } = await import('../src/keychain');
const platform = process.platform;

describe('storeKeyInKeychain', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    execFileSync.mockReset();
  });
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform });
  });

  it('passes the key on stdin, never in the arguments, and reads it back', () => {
    execFileSync.mockReturnValueOnce('').mockReturnValueOnce('vck_abc.1-2\n');
    expect(storeKeyInKeychain('vck_abc.1-2')).toBe(true);
    const [bin, args, opts] = execFileSync.mock.calls[0];
    expect(bin).toBe('/usr/bin/security');
    expect(args).toEqual(['-i']);
    expect(opts.input).toBe(
      'add-generic-password -U -s "Vercel AI Gateway" -a "vercel-ai-gateway" -w "vck_abc.1-2"\n'
    );
    expect(execFileSync.mock.calls[1][1]).not.toContain('vck_abc.1-2');
  });

  it('reports a store that did not land', () => {
    execFileSync.mockReturnValueOnce('').mockReturnValueOnce('older\n');
    expect(storeKeyInKeychain('vck_new')).toBe(false);
  });

  it('refuses a key that could break out of its quotes without running anything', () => {
    expect(storeKeyInKeychain('vck" ; rm -rf ~')).toBe(false);
    expect(execFileSync).not.toHaveBeenCalled();
  });
});
