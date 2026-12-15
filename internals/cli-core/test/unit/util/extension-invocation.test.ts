import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  findCommandToken,
  findExtensionInvocation,
} from '../../../src/util/extension/invocation';

const argv = (...args: string[]) => ['node', 'vercel', ...args];

describe('findCommandToken', () => {
  it('skips global options and their values before the command', () => {
    expect(
      findCommandToken(
        argv('--scope', 'acme', '--cwd=./app', '-d', 'ext', 'a', '--help')
      )
    ).toEqual({ index: 6, name: 'ext', rest: ['a', '--help'] });
  });

  it('treats a value that names the command as the value', () => {
    expect(findCommandToken(argv('--scope', 'ext', 'ext', 'x'))).toEqual({
      index: 4,
      name: 'ext',
      rest: ['x'],
    });
  });

  it('reads a cluster of short global options before the command', () => {
    expect(
      findCommandToken(argv('-dt', 'TOKEN', 'ext', 'cancel', '--help'))
    ).toEqual({ index: 4, name: 'ext', rest: ['cancel', '--help'] });
    expect(findCommandToken(argv('-dS', 'acme', 'ext'))).toMatchObject({
      index: 4,
    });
    expect(findCommandToken(argv('-dh', 'ext'))).toMatchObject({ index: 3 });
  });

  it('finds no command after a cluster the parser would reject', () => {
    // Only the last letter of a cluster can take a value.
    expect(findCommandToken(argv('-td', 'TOKEN', 'ext'))).toBeUndefined();
    // Every letter must be a global option.
    expect(findCommandToken(argv('-dx', 'ext'))).toBeUndefined();
  });

  it('finds no command after `--` or an unknown option', () => {
    expect(findCommandToken(argv('--no-debug', 'ext'))).toMatchObject({
      index: 3,
    });
    expect(findCommandToken(argv('--', 'ext'))).toBeUndefined();
    expect(findCommandToken(argv('--prod', 'ext'))).toBeUndefined();
    expect(findCommandToken(argv('--help'))).toBeUndefined();
  });
});

describe('findExtensionInvocation', () => {
  let cwd: string;
  const find = vi.fn(async (name: string) =>
    name === 'ext' ? '/bin/vercel-ext' : null
  );
  const options = () => ({
    cwd,
    find,
    isBuiltin: (name: string) => name === 'deploy' || name === 'help',
  });

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'extension-invocation-'));
    find.mockClear();
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it.each([
    ['--help', ['cancel', 'run_1', '--help']],
    ['-h', ['cancel', '-h']],
    ['--team', ['inspect', '--team', 'team_1']],
    ['--scope and --token', ['inspect', '--scope', 'acme', '--token', 't']],
    ['-v', ['inspect', '-v']],
    ['--version', ['--version']],
    ['--debug and -d', ['--debug', '-d']],
    ['--no-foo', ['inspect', '--no-foo', '--no-debug']],
    ['--cwd', ['inspect', '--cwd', 'elsewhere']],
  ])('passes %s after the name to the extension as typed', async (_, rest) => {
    expect(
      await findExtensionInvocation(argv('ext', ...rest), options())
    ).toEqual({ name: 'ext', path: '/bin/vercel-ext', index: 2, args: rest });
  });

  it('leaves global options before the name to the CLI', async () => {
    const invocation = await findExtensionInvocation(
      argv('--scope', 'acme', '--debug', 'ext', 'a', '--json'),
      options()
    );
    expect(invocation).toMatchObject({ index: 5, args: ['a', '--json'] });
  });

  it('gives isBuiltin only the options before the name', async () => {
    const isBuiltin = vi.fn(() => false);
    await findExtensionInvocation(
      argv('-dt', 'TOKEN', 'ext', '--global-config', 'elsewhere', '--team'),
      { cwd, find, isBuiltin }
    );
    expect(isBuiltin).toHaveBeenCalledWith('ext', ['-dt', 'TOKEN']);
  });

  it('looks the extension up from a --cwd given before the name', async () => {
    mkdirSync(join(cwd, 'app'));
    await findExtensionInvocation(argv('--cwd', 'app', 'ext'), options());
    expect(find).toHaveBeenCalledWith('ext', join(cwd, 'app'));
  });

  it('leaves built-in commands, `help` and missing extensions alone', async () => {
    for (const args of [
      ['deploy', '--help'],
      ['help', 'ext', 'cancel'],
      ['missing', '--help'],
      [],
    ]) {
      expect(
        await findExtensionInvocation(argv(...args), options())
      ).toBeUndefined();
    }
  });

  it('deploys an existing path named like an extension', async () => {
    mkdirSync(join(cwd, 'ext'));
    expect(
      await findExtensionInvocation(argv('ext', '--prod'), options())
    ).toBeUndefined();
    expect(find).not.toHaveBeenCalled();
  });
});
