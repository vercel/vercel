import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Callback = (error: unknown, stdout: string) => void;
const calls: Array<{
  args: string[];
  options: { timeout?: number };
  input: string;
}> = [];
let respond: (args: string[]) => { code: number | null; stdout?: string };
vi.mock('node:child_process', () => ({
  execFile: (
    _bin: string,
    args: string[],
    options: { timeout?: number },
    callback: Callback
  ) => {
    const call = { args, options, input: '' };
    calls.push(call);
    const { code, stdout = '' } = respond(args);
    setImmediate(() =>
      callback(
        code === 0 ? null : Object.assign(new Error('x'), { code }),
        stdout
      )
    );
    return { stdin: { end: (input: string) => (call.input = input) } };
  },
}));
vi.mock('node:fs', () => ({ existsSync: () => true }));

const { keychainAccess, setKeychainAccessForTests } = await import(
  '../src/keychain-access'
);
const platform = process.platform;
const item = { service: 'Vercel AI Gateway', account: 'vercel-ai-gateway' };

describe('Keychain access', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    delete process.env.VERCEL_AGENT_SETUP_KEYCHAIN;
    setKeychainAccessForTests(undefined);
    calls.length = 0;
  });
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform });
    process.env.VERCEL_AGENT_SETUP_KEYCHAIN = '0';
  });

  it('tells a missing item from a Keychain that did not answer, with a time limit', async () => {
    const access = keychainAccess()!;
    respond = () => ({ code: 0, stdout: 'vck_secret\n' });
    expect(await access.read(item)).toBe('vck_secret');
    respond = () => ({ code: 44 });
    expect(await access.read(item)).toBeNull();
    expect(await access.exists(item)).toBe(false);
    respond = () => ({ code: null });
    expect(await access.read(item)).toBeUndefined();
    expect(calls[0].args).toEqual([
      'find-generic-password',
      '-s',
      'Vercel AI Gateway',
      '-a',
      'vercel-ai-gateway',
      '-w',
    ]);
    expect(calls[0].options.timeout).toBeGreaterThan(0);
    expect(calls[2].args).not.toContain('-w');
  });

  it('adds without overwriting and keeps the secret out of the arguments', async () => {
    respond = () => ({ code: 0 });
    await keychainAccess()!.addIfMissing(item, 'c2VjcmV0LWtleQ');
    expect(calls[0].args).toEqual(['-i']);
    expect(calls[0].input).toBe(
      'add-generic-password -s "Vercel AI Gateway" -a "vercel-ai-gateway" -w "c2VjcmV0LWtleQ"\n'
    );
    await expect(
      keychainAccess()!.addIfMissing(item, 'a" -U')
    ).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });

  it('treats an item already gone as removed', async () => {
    respond = () => ({ code: 44 });
    expect(await keychainAccess()!.remove(item)).toBe(true);
    respond = () => ({ code: 1 });
    expect(await keychainAccess()!.remove(item)).toBe(false);
  });

  it('is off when VERCEL_AGENT_SETUP_KEYCHAIN=0', () => {
    process.env.VERCEL_AGENT_SETUP_KEYCHAIN = '0';
    expect(keychainAccess()).toBeUndefined();
  });
});
