import { EventEmitter } from 'events';
import path from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runPipInstall } from '../src';

type MockBehavior = {
  code?: number;
  error?: Error;
  stdout?: string;
};

let spawnBehaviors: Record<string, MockBehavior> = {};
const spawnMock = vi.fn();
const originalUvPython = process.env.UV_PYTHON;

vi.mock('cross-spawn', () => {
  const spawn = (command: string, args: string[], opts: unknown) => {
    spawnMock(command, args, opts);
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
    };
    child.stdout = new EventEmitter();

    const behavior = spawnBehaviors[command] ?? { code: 0 };
    queueMicrotask(() => {
      if (behavior.error) {
        child.emit('error', behavior.error);
        return;
      }
      if (behavior.stdout) {
        child.stdout.emit('data', Buffer.from(behavior.stdout));
      }
      child.emit('close', behavior.code ?? 0);
    });

    return child;
  };
  return { default: spawn };
});

beforeEach(() => {
  delete process.env.UV_PYTHON;
});

afterEach(() => {
  spawnBehaviors = {};
  spawnMock.mockClear();
  if (originalUvPython === undefined) {
    delete process.env.UV_PYTHON;
  } else {
    process.env.UV_PYTHON = originalUvPython;
  }
});

it('passes the active python3 executable path to uv pip install', async () => {
  spawnBehaviors = {
    python3: { stdout: '/uv/python/bin/python3\n' },
  };
  const destPath = path.resolve('/tmp/project');

  const result = await runPipInstall(destPath, ['-r', 'requirements.txt']);

  expect(result).toEqual({
    installed: true,
    targetDir: path.join(destPath, '.vercel_python_packages'),
  });
  expect(spawnMock).toHaveBeenCalledWith(
    'uv',
    [
      'pip',
      'install',
      '--python',
      '/uv/python/bin/python3',
      '--target',
      path.join(destPath, '.vercel_python_packages'),
      '-r',
      'requirements.txt',
    ],
    expect.objectContaining({
      cwd: destPath,
      prettyCommand: 'uv pip install',
    })
  );
});

it('falls back to python when python3 is unavailable', async () => {
  spawnBehaviors = {
    python3: { error: new Error('ENOENT') },
    python: { stdout: 'C:\\Python312\\python.exe\r\n' },
  };
  const destPath = path.resolve('/tmp/project');

  await runPipInstall(destPath, ['-r', 'requirements.txt']);

  expect(spawnMock).toHaveBeenCalledWith(
    'uv',
    [
      'pip',
      'install',
      '--python',
      'C:\\Python312\\python.exe',
      '--target',
      path.join(destPath, '.vercel_python_packages'),
      '-r',
      'requirements.txt',
    ],
    expect.any(Object)
  );
});

it('omits --python when neither python3 nor python can be resolved', async () => {
  spawnBehaviors = {
    python3: { code: 1 },
    python: { error: new Error('ENOENT') },
  };
  const destPath = path.resolve('/tmp/project');

  await runPipInstall(destPath, ['-r', 'requirements.txt']);

  expect(spawnMock).toHaveBeenCalledWith(
    'uv',
    [
      'pip',
      'install',
      '--target',
      path.join(destPath, '.vercel_python_packages'),
      '-r',
      'requirements.txt',
    ],
    expect.any(Object)
  );
});

it('preserves an explicit --python argument passed by the caller', async () => {
  const destPath = path.resolve('/tmp/project');

  await runPipInstall(destPath, ['--python', '3.13', '-r', 'requirements.txt']);

  expect(spawnMock).toHaveBeenCalledTimes(1);
  expect(spawnMock).toHaveBeenCalledWith(
    'uv',
    [
      'pip',
      'install',
      '--target',
      path.join(destPath, '.vercel_python_packages'),
      '--python',
      '3.13',
      '-r',
      'requirements.txt',
    ],
    expect.any(Object)
  );
});

it('preserves an attached -p argument passed by the caller', async () => {
  const destPath = path.resolve('/tmp/project');

  await runPipInstall(destPath, ['-p3.13', '-r', 'requirements.txt']);

  expect(spawnMock).toHaveBeenCalledTimes(1);
  expect(spawnMock).toHaveBeenCalledWith(
    'uv',
    [
      'pip',
      'install',
      '--target',
      path.join(destPath, '.vercel_python_packages'),
      '-p3.13',
      '-r',
      'requirements.txt',
    ],
    expect.any(Object)
  );
});

it('preserves UV_PYTHON from the environment instead of injecting --python', async () => {
  spawnBehaviors = {
    python3: { stdout: '/uv/python/bin/python3\n' },
  };
  const destPath = path.resolve('/tmp/project');

  await runPipInstall(destPath, ['-r', 'requirements.txt'], {
    env: { ...process.env, UV_PYTHON: '3.13' },
  });

  expect(spawnMock).toHaveBeenCalledTimes(1);
  expect(spawnMock).toHaveBeenCalledWith(
    'uv',
    [
      'pip',
      'install',
      '--target',
      path.join(destPath, '.vercel_python_packages'),
      '-r',
      'requirements.txt',
    ],
    expect.any(Object)
  );
});

it('still resolves python3 when UV_PYTHON is empty', async () => {
  spawnBehaviors = {
    python3: { stdout: '/uv/python/bin/python3\n' },
  };
  const destPath = path.resolve('/tmp/project');

  await runPipInstall(destPath, ['-r', 'requirements.txt'], {
    env: { ...process.env, UV_PYTHON: '' },
  });

  expect(spawnMock).toHaveBeenCalledWith(
    'uv',
    [
      'pip',
      'install',
      '--python',
      '/uv/python/bin/python3',
      '--target',
      path.join(destPath, '.vercel_python_packages'),
      '-r',
      'requirements.txt',
    ],
    expect.any(Object)
  );
});
