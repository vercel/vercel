import { afterEach, describe, expect, it, vi } from 'vitest';

const { mockExecFile, mockSpawnSync } = vi.hoisted(() => ({
  mockExecFile: vi.fn(),
  mockSpawnSync: vi.fn(),
}));
vi.mock('child_process', () => ({
  execFile: mockExecFile,
  spawnSync: mockSpawnSync,
}));

import {
  execPackageManager,
  packageManagerInvocation,
} from '../../../src/util/package-manager-invocation';

describe('packageManagerInvocation', () => {
  it.each([
    'darwin',
    'linux',
  ] as const)('starts the package manager directly on %s', platform => {
    expect(
      packageManagerInvocation('npm', ['root', '-g'], {}, platform)
    ).toEqual({ file: 'npm', args: ['root', '-g'] });
  });

  it('runs it through cmd.exe on Windows, where it is a .cmd launcher', () => {
    expect(
      packageManagerInvocation(
        'pnpm',
        [
          'i',
          '-g',
          'vercel@65.10.0-snapshot-c80a43d75dc7',
          '--allow-build=esbuild',
        ],
        { ComSpec: 'C:\\Windows\\system32\\cmd.exe' },
        'win32'
      )
    ).toEqual({
      file: 'C:\\Windows\\system32\\cmd.exe',
      args: [
        '/d',
        '/s',
        '/c',
        '"pnpm i -g vercel@65.10.0-snapshot-c80a43d75dc7 --allow-build=esbuild"',
      ],
      windowsVerbatimArguments: true,
    });
  });

  it('finds ComSpec in any case, then falls back to SystemRoot and cmd.exe', () => {
    const cmd = (env: NodeJS.ProcessEnv) =>
      packageManagerInvocation('npm', ['root', '-g'], env, 'win32').file;
    expect(cmd({ COMSPEC: 'D:\\cmd.exe' })).toBe('D:\\cmd.exe');
    expect(cmd({ SystemRoot: 'C:\\Windows' })).toBe(
      'C:\\Windows\\System32\\cmd.exe'
    );
    expect(cmd({})).toBe('cmd.exe');
  });

  it.each([
    'vercel@latest & calc',
    'vercel@latest|more',
    '%PATH%',
    '"quoted"',
    'has space',
    '^',
    '!x!',
    '(x)',
    'a>b',
  ])('refuses %j on Windows instead of passing it to cmd.exe', arg => {
    expect(() =>
      packageManagerInvocation('npm', ['i', '-g', arg], {}, 'win32')
    ).toThrow('Refusing to pass');
  });

  it('starts a package manager given by its absolute path directly', () => {
    expect(
      packageManagerInvocation(
        '/usr/local/bin/npm',
        ['root', '-g'],
        {},
        'linux'
      )
    ).toEqual({ file: '/usr/local/bin/npm', args: ['root', '-g'] });
  });

  it.each([
    'C:\\Program Files\\nodejs\\npm.CMD',
    'C:\\Program Files (x86)\\Yarn\\bin\\yarn.CMD',
    'C:\\Users\\Jörg\\AppData\\Roaming\\npm\\pnpm.CMD',
  ])('quotes the absolute path %j for cmd.exe on Windows', command => {
    expect(
      packageManagerInvocation(command, ['root', '-g'], {}, 'win32').args
    ).toEqual(['/d', '/s', '/c', `""${command}" root -g"`]);
  });

  it.each([
    'C:\\Users\\%USERNAME%\\npm.CMD',
    'C:\\tools\\a"b\\npm.CMD',
    'C:\\tools\\!x!\\npm.CMD',
    'C:\\tools\\a&b\\npm.CMD',
    'C:\\tools\\a^b\\npm.CMD',
    'C:\\tools\\a\nb\\npm.CMD',
  ])('refuses the absolute path %j on Windows', command => {
    expect(() =>
      packageManagerInvocation(command, ['root', '-g'], {}, 'win32')
    ).toThrow('Refusing to pass');
  });

  it('still refuses an unsafe argument after an absolute path on Windows', () => {
    expect(() =>
      packageManagerInvocation(
        'C:\\Program Files\\nodejs\\npm.CMD',
        ['i', '-g', 'has space'],
        {},
        'win32'
      )
    ).toThrow('Refusing to pass');
  });
});

describe('execPackageManager', () => {
  type Callback = (error: Error | null, stdout?: string) => void;
  let finish: Callback;
  const windowsEnv = {
    ComSpec: 'C:\\Windows\\system32\\cmd.exe',
    SystemRoot: 'C:\\Windows',
  };

  function startChild() {
    mockExecFile.mockImplementation(
      (
        _file: string,
        _args: string[],
        _options: object,
        callback: Callback
      ) => {
        finish = callback;
        return { pid: 4321 };
      }
    );
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  it("uses Node's own timeout and abort on macOS and Linux", async () => {
    startChild();
    const signal = new AbortController().signal;
    const result = execPackageManager(
      'npm',
      ['root', '-g'],
      { cwd: '/tmp', env: {}, timeout: 15000, signal },
      'linux'
    );
    finish(null, '/global/npm\n');
    await expect(result).resolves.toBe('/global/npm\n');
    expect(mockExecFile).toHaveBeenCalledWith(
      'npm',
      ['root', '-g'],
      expect.objectContaining({ timeout: 15000, signal }),
      expect.any(Function)
    );
  });

  it('stops the whole cmd.exe tree on Windows when it times out', async () => {
    vi.useFakeTimers();
    startChild();
    mockSpawnSync.mockImplementation(() => {
      finish(new Error('killed'));
      return { status: 0 };
    });
    const result = execPackageManager(
      'npm',
      ['root', '-g'],
      { env: windowsEnv, timeout: 15000 },
      'win32'
    );
    const options = mockExecFile.mock.calls[0][2];
    // Node would kill only cmd.exe, leaving npm holding the output pipes.
    expect(options).not.toHaveProperty('timeout');
    expect(options).not.toHaveProperty('signal');
    expect(mockSpawnSync).not.toHaveBeenCalled();

    vi.advanceTimersByTime(15000);
    await expect(result).rejects.toThrow('killed');
    expect(mockSpawnSync).toHaveBeenCalledWith(
      'C:\\Windows\\System32\\taskkill.exe',
      ['/pid', '4321', '/T', '/F'],
      expect.objectContaining({ windowsHide: true })
    );
  });

  it('stops the whole cmd.exe tree on Windows when aborted', async () => {
    startChild();
    mockSpawnSync.mockImplementation(() => {
      finish(new Error('killed'));
      return { status: 0 };
    });
    const controller = new AbortController();
    const result = execPackageManager(
      'npm',
      ['root', '-g'],
      { env: windowsEnv, timeout: 15000, signal: controller.signal },
      'win32'
    );
    controller.abort();
    await expect(result).rejects.toThrow('killed');
    expect(mockSpawnSync).toHaveBeenCalledWith(
      'C:\\Windows\\System32\\taskkill.exe',
      ['/pid', '4321', '/T', '/F'],
      expect.any(Object)
    );
  });

  it('resolves with stdout on Windows and clears its timer', async () => {
    vi.useFakeTimers();
    startChild();
    const result = execPackageManager(
      'npm',
      ['root', '-g'],
      { env: windowsEnv, timeout: 15000 },
      'win32'
    );
    finish(null, 'C:\\npm\\node_modules\r\n');
    await expect(result).resolves.toBe('C:\\npm\\node_modules\r\n');
    vi.advanceTimersByTime(15000);
    expect(mockSpawnSync).not.toHaveBeenCalled();
  });
});
