import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ platform: vi.fn(), access: vi.fn() }));
vi.mock('node:os', () => ({ platform: mocks.platform }));
vi.mock(
  'node:path',
  async () =>
    (await vi.importActual<typeof import('node:path')>('node:path')).posix
);
vi.mock('node:fs', () => ({
  accessSync: mocks.access,
  constants: { X_OK: 1 },
}));

describe('resolveExecutablePath', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.resetAllMocks();
    mocks.platform.mockReturnValue('linux');
    vi.stubEnv('PATH', '/usr/bin:/bin');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('returns the absolute path of an installed executable', async () => {
    const { resolveExecutablePath } = await import(
      '../../../src/util/executable-path'
    );
    mocks.access.mockImplementation((path: string) => {
      if (path !== '/usr/bin/tool') throw new Error('missing');
    });
    expect(resolveExecutablePath('tool')).toBe('/usr/bin/tool');
    expect(mocks.access).toHaveBeenCalledWith('/usr/bin/tool', 1);
  });

  it('skips relative and empty PATH entries', async () => {
    const { resolveExecutablePath } = await import(
      '../../../src/util/executable-path'
    );
    vi.stubEnv('PATH', '.:bin:/usr/bin:');
    mocks.access.mockImplementation(() => {});
    expect(resolveExecutablePath('tool')).toBe('/usr/bin/tool');
  });

  it('returns undefined when only relative entries can match', async () => {
    const { resolveExecutablePath } = await import(
      '../../../src/util/executable-path'
    );
    vi.stubEnv('PATH', '.:bin:');
    mocks.access.mockImplementation(() => {});
    expect(resolveExecutablePath('tool')).toBeUndefined();
  });

  it('tries the Windows executable extensions in order', async () => {
    const { resolveExecutablePath } = await import(
      '../../../src/util/executable-path'
    );
    mocks.platform.mockReturnValue('win32');
    vi.stubEnv('PATH', '/npm');
    vi.stubEnv('PATHEXT', '.COM;.EXE;.BAT;.CMD');
    mocks.access.mockImplementation((path: string) => {
      if (path !== '/npm/claude.CMD') throw new Error('missing');
    });
    expect(resolveExecutablePath('claude')).toBe('/npm/claude.CMD');
  });

  it('resolves a quoted absolute Windows PATH entry', async () => {
    const { resolveExecutablePath } = await import(
      '../../../src/util/executable-path'
    );
    mocks.platform.mockReturnValue('win32');
    vi.stubEnv('PATH', '"/Program Files/Git/cmd":/windows');
    vi.stubEnv('PATHEXT', '.EXE');
    mocks.access.mockImplementation((path: string) => {
      if (path !== '/Program Files/Git/cmd/git.EXE') {
        throw new Error('missing');
      }
    });
    expect(resolveExecutablePath('git')).toBe('/Program Files/Git/cmd/git.EXE');
  });

  it('skips quoted relative and empty Windows PATH entries', async () => {
    const { resolveExecutablePath } = await import(
      '../../../src/util/executable-path'
    );
    mocks.platform.mockReturnValue('win32');
    vi.stubEnv('PATH', '".":bin:"":');
    vi.stubEnv('PATHEXT', '.EXE');
    mocks.access.mockImplementation(() => {});
    expect(resolveExecutablePath('tool')).toBeUndefined();
  });
});

describe('withTrustedPath', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.resetAllMocks();
    mocks.platform.mockReturnValue('linux');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('keeps only absolute PATH entries and the rest of the environment', async () => {
    const { withTrustedPath } = await import(
      '../../../src/util/executable-path'
    );
    const env = withTrustedPath({
      PATH: '.:bin:/usr/bin',
      HOME: '/home/user',
    });
    expect(env.PATH).toBe('/usr/bin');
    expect(env.HOME).toBe('/home/user');
  });

  it('replaces a Windows Path key with unquoted absolute entries', async () => {
    const { withTrustedPath } = await import(
      '../../../src/util/executable-path'
    );
    mocks.platform.mockReturnValue('win32');
    const env = withTrustedPath({
      Path: '.::/usr/bin:"/Program Files/Git/cmd"',
      TEMP: '/tmp',
    });
    expect(env).not.toHaveProperty('Path');
    expect(env.PATH).toBe('/usr/bin:/Program Files/Git/cmd');
    expect(env.TEMP).toBe('/tmp');
  });
});

describe('resolveCommandInterpreter', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.resetAllMocks();
    mocks.platform.mockReturnValue('win32');
    vi.stubEnv('PATH', '/usr/bin:/bin');
    vi.stubEnv('ComSpec', '');
    vi.stubEnv('SystemRoot', '');
    vi.stubEnv('windir', '');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('uses an absolute ComSpec', async () => {
    const { resolveCommandInterpreter } = await import(
      '../../../src/util/executable-path'
    );
    vi.stubEnv('ComSpec', '/win/system32/cmd.exe');
    expect(resolveCommandInterpreter()).toBe('/win/system32/cmd.exe');
  });

  it('falls back to System32 under SystemRoot', async () => {
    const { resolveCommandInterpreter } = await import(
      '../../../src/util/executable-path'
    );
    vi.stubEnv('SystemRoot', '/Windows');
    mocks.access.mockImplementation((path: string) => {
      if (path !== '/Windows/System32/cmd.exe') throw new Error('missing');
    });
    expect(resolveCommandInterpreter()).toBe('/Windows/System32/cmd.exe');
  });

  it('returns undefined when no absolute interpreter exists', async () => {
    const { resolveCommandInterpreter } = await import(
      '../../../src/util/executable-path'
    );
    vi.stubEnv('PATH', '.:bin:');
    mocks.access.mockImplementation(() => {});
    expect(resolveCommandInterpreter()).toBeUndefined();
  });
});
