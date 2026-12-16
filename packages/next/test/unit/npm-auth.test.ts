import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withNpmAuth } from '../../src/npm-auth';

vi.mock('node:fs/promises', { spy: true });

const registryConfig = '@example:registry=https://packages.example.test/';
const token = 'test-token';
let directory: string;
let npmrc: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'next-npm-auth-'));
  npmrc = join(directory, '.npmrc');
});

afterEach(async () => {
  vi.resetAllMocks();
  await rm(directory, { recursive: true, force: true });
});

describe.each([true, false])('npm auth (command succeeds: %s)', succeeds => {
  it.each([
    registryConfig,
    '',
    undefined,
  ])('restores the original config: %s', async original => {
    if (original !== undefined) {
      await writeFile(npmrc, original);
    }
    const commandError = new Error('Command failed');
    const command = vi.fn(async () => {
      expect(await readFile(npmrc, 'utf8')).toBe(
        `${original ?? ''}\n//registry.npmjs.org/:_authToken=${token}\n`
      );
      if (!succeeds) throw commandError;
      return 'command result';
    });

    const result = withNpmAuth(directory, token, command);
    if (succeeds) {
      await expect(result).resolves.toBe('command result');
    } else {
      await expect(result).rejects.toBe(commandError);
    }

    expect(command).toHaveBeenCalledOnce();
    expect(await readdir(directory)).toEqual(
      original === undefined ? [] : ['.npmrc']
    );
    if (original !== undefined) {
      expect(await readFile(npmrc, 'utf8')).toBe(original);
    }
  });
});

it('preserves the config and stops before running the command on a read error', async () => {
  await writeFile(npmrc, registryConfig);
  const readError = Object.assign(new Error('Cannot read .npmrc'), {
    code: 'EACCES',
  });
  vi.mocked(readFile).mockRejectedValueOnce(readError);
  const command = vi.fn();

  await expect(withNpmAuth(directory, token, command)).rejects.toBe(readError);
  expect(command).not.toHaveBeenCalled();
  expect(await readFile(npmrc, 'utf8')).toBe(registryConfig);
  expect(await readdir(directory)).toEqual(['.npmrc']);
});

it('restores the config if writing the update fails', async () => {
  await writeFile(npmrc, registryConfig);
  const writeError = new Error('Cannot finish writing .npmrc');
  const fs =
    await vi.importActual<typeof import('node:fs/promises')>(
      'node:fs/promises'
    );
  vi.mocked(writeFile).mockImplementationOnce(async () => {
    await fs.writeFile(npmrc, 'incomplete configuration');
    throw writeError;
  });
  const command = vi.fn();

  await expect(withNpmAuth(directory, token, command)).rejects.toBe(writeError);
  expect(command).not.toHaveBeenCalled();
  expect(await readFile(npmrc, 'utf8')).toBe(registryConfig);
});

it('does not touch the config if no token is provided', async () => {
  const command = vi.fn().mockResolvedValue('command result');
  await expect(withNpmAuth(directory, undefined, command)).resolves.toBe(
    'command result'
  );
  expect(await readdir(directory)).toEqual([]);
});
