import { describe, expect, it } from 'vitest';
import fs from 'fs-extra';
import { join } from 'path';
import {
  clearAnonymousState,
  readAnonymousState,
  writeAnonymousState,
  type AnonymousState,
} from '../../../../src/util/deploy/anonymous';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';

const state: AnonymousState = {
  projectId: 'prj_anon',
  token: 'vcn_test',
  claimUrl: 'https://vercel.com/claim-deployment?code=claim_dummy',
  expiresAt: Date.now() + 3600_000,
};

// Creating symlinks on Windows needs elevated privileges.
const describeSymlinks =
  process.platform === 'win32' ? describe.skip : describe;

describeSymlinks('anonymous state file symlinks', () => {
  function setup() {
    const cwd = setupTmpDir();
    const outside = setupTmpDir();
    return { cwd, outside };
  }

  it('does not write through a symlinked state file', async () => {
    const { cwd, outside } = setup();
    const target = join(outside, 'target.txt');
    await fs.writeFile(target, 'original');
    await fs.mkdirp(join(cwd, '.vercel'));
    await fs.symlink(target, join(cwd, '.vercel', 'anonymous.json'));

    await writeAnonymousState(cwd, state);

    expect(await fs.readFile(target, 'utf8')).toEqual('original');
    const written = join(cwd, '.vercel', 'anonymous.json');
    const stat = await fs.lstat(written);
    expect(stat.isFile()).toBe(true);
    expect(stat.mode & 0o777).toEqual(0o600);
    expect(await fs.readJSON(written)).toEqual(state);
  });

  it('does not write into a symlinked .vercel directory', async () => {
    const { cwd, outside } = setup();
    await fs.symlink(outside, join(cwd, '.vercel'));

    await expect(writeAnonymousState(cwd, state)).rejects.toThrow(
      /symbolic link/
    );
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it('refuses to read a symlinked state file', async () => {
    const { cwd, outside } = setup();
    const target = join(outside, 'anonymous.json');
    await fs.writeJSON(target, state);
    await fs.mkdirp(join(cwd, '.vercel'));
    await fs.symlink(target, join(cwd, '.vercel', 'anonymous.json'));

    await expect(readAnonymousState(cwd)).rejects.toThrow(/symbolic link/);
  });

  it('refuses to read through a symlinked .vercel directory', async () => {
    const { cwd, outside } = setup();
    await fs.writeJSON(join(outside, 'anonymous.json'), state);
    await fs.symlink(outside, join(cwd, '.vercel'));

    await expect(readAnonymousState(cwd)).rejects.toThrow(/symbolic link/);
  });

  it('does not remove files through a symlinked .vercel directory', async () => {
    const { cwd, outside } = setup();
    const target = join(outside, 'anonymous.json');
    await fs.writeJSON(target, state);
    await fs.symlink(outside, join(cwd, '.vercel'));

    await clearAnonymousState(cwd);

    expect(await fs.pathExists(target)).toBe(true);
  });

  it('removes only the link when the state file is a symlink', async () => {
    const { cwd, outside } = setup();
    const target = join(outside, 'target.txt');
    await fs.writeFile(target, 'original');
    await fs.mkdirp(join(cwd, '.vercel'));
    const link = join(cwd, '.vercel', 'anonymous.json');
    await fs.symlink(target, link);

    await clearAnonymousState(cwd);

    expect(await fs.readFile(target, 'utf8')).toEqual('original');
    expect(await fs.pathExists(link)).toBe(false);
  });
});

describe('anonymous state file', () => {
  it('round-trips state with owner-only permissions', async () => {
    const cwd = setupTmpDir();
    await writeAnonymousState(cwd, state);

    expect(await readAnonymousState(cwd)).toEqual(state);
    if (process.platform !== 'win32') {
      const stat = await fs.stat(join(cwd, '.vercel', 'anonymous.json'));
      expect(stat.mode & 0o777).toEqual(0o600);
    }
    expect(await fs.readdir(join(cwd, '.vercel'))).toEqual(['anonymous.json']);
  });

  it('replaces existing state', async () => {
    const cwd = setupTmpDir();
    await writeAnonymousState(cwd, { ...state, token: 'vcn_old' });
    await writeAnonymousState(cwd, state);

    expect(await readAnonymousState(cwd)).toEqual(state);
  });

  it('treats missing or invalid state as absent', async () => {
    const cwd = setupTmpDir();
    expect(await readAnonymousState(cwd)).toBeNull();

    await fs.outputFile(join(cwd, '.vercel', 'anonymous.json'), '{');
    expect(await readAnonymousState(cwd)).toBeNull();
  });

  it('does not recursively delete a directory named anonymous.json', async () => {
    const cwd = setupTmpDir();
    const dir = join(cwd, '.vercel', 'anonymous.json');
    await fs.outputFile(join(dir, 'keep.txt'), 'keep');

    await clearAnonymousState(cwd);

    expect(await fs.pathExists(join(dir, 'keep.txt'))).toBe(true);
  });
});
