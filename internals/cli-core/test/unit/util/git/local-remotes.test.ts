import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { readLocalRemoteUrls } from '../../../../src/util/git/local-remotes';

describe('readLocalRemoteUrls()', () => {
  let root: string;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'local-remotes-')));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  /** Writes `<dir>/.git/config` with the given text. */
  async function writeConfig(dir: string, config: string) {
    await mkdir(join(dir, '.git'), { recursive: true });
    await writeFile(join(dir, '.git', 'config'), config);
  }

  it('reads the fetch and push URLs of each remote, in order', async () => {
    await writeConfig(
      root,
      [
        '[core]',
        '\trepositoryformatversion = 0',
        '[remote "origin"]',
        '\turl = https://github.com/acme/web.git',
        '\tfetch = +refs/heads/*:refs/remotes/origin/*',
        '\tpushurl = git@github.com:acme/web.git',
        '[branch "main"]',
        '\tremote = origin',
        '[remote "up.stream"]',
        '\turl = https://github.com/vercel/web.git',
      ].join('\n')
    );

    expect(readLocalRemoteUrls(root)).toEqual([
      { remote: 'origin', url: 'https://github.com/acme/web.git' },
      { remote: 'origin', url: 'git@github.com:acme/web.git' },
      { remote: 'up.stream', url: 'https://github.com/vercel/web.git' },
    ]);
  });

  it('reads each URL of a remote that has several', async () => {
    await writeConfig(
      root,
      '[remote "origin"]\n\turl = https://github.com/acme/web.git\n\turl = https://github.com/mirror/web.git\n'
    );

    expect(readLocalRemoteUrls(root)?.map(({ url }) => url)).toEqual([
      'https://github.com/acme/web.git',
      'https://github.com/mirror/web.git',
    ]);
  });

  it('reads the config from a subdirectory of the repository', async () => {
    await writeConfig(
      root,
      '[remote "origin"]\n\turl = https://github.com/acme/web.git\n'
    );
    const nested = join(root, 'apps', 'site');
    await mkdir(nested, { recursive: true });

    expect(readLocalRemoteUrls(nested)).toEqual([
      { remote: 'origin', url: 'https://github.com/acme/web.git' },
    ]);
  });

  it.each([
    ['quotes', 'url = "https://github.com/acme/web.git"'],
    [
      'a comment after the value',
      'url = https://github.com/acme/web.git # main',
    ],
    ['Windows line ends', 'url = https://github.com/acme/web.git\r'],
    ['an uppercase key and no spaces', 'URL=https://github.com/acme/web.git'],
  ])('reads a value with %s', async (_name, line) => {
    await writeConfig(root, `[remote "origin"]\n\t${line}\n`);

    expect(readLocalRemoteUrls(root)).toEqual([
      { remote: 'origin', url: 'https://github.com/acme/web.git' },
    ]);
  });

  it('reads a section name in any letter case, and keeps the case of the remote name', async () => {
    await writeConfig(
      root,
      '[Remote "Origin"]\n\turl = https://github.com/acme/web.git\n[REMOTE "up"]\n\tURL = https://github.com/vercel/web.git\n'
    );

    expect(readLocalRemoteUrls(root)).toEqual([
      { remote: 'Origin', url: 'https://github.com/acme/web.git' },
      { remote: 'up', url: 'https://github.com/vercel/web.git' },
    ]);
  });

  it('reads a key on the line of the section header', async () => {
    await writeConfig(
      root,
      '[remote "origin"] url = https://github.com/acme/web.git\n'
    );

    expect(readLocalRemoteUrls(root)).toEqual([
      { remote: 'origin', url: 'https://github.com/acme/web.git' },
    ]);
  });

  it('ignores the URLs of sections that are not remotes', async () => {
    await writeConfig(
      root,
      [
        '[submodule "libs/remote-utils"]',
        '\turl = https://github.com/other/remote-utils.git',
        '[url "git@github.com:"]',
        '\tinsteadOf = gh:',
        '[remote]',
        '\tpushDefault = origin',
      ].join('\n')
    );

    expect(readLocalRemoteUrls(root)).toEqual([]);
  });

  it('returns null for a URL that it cannot read', async () => {
    await writeConfig(
      root,
      '[remote "origin"]\n\turl = "https://github.com/acme/we\\"b.git"\n'
    );

    expect(readLocalRemoteUrls(root)).toBeNull();
  });

  it.each([
    ['include', '[include]\n\tpath = ../remotes.inc'],
    ['includeIf', '[includeIf "gitdir:~/work/"]\n\tpath = ~/work/.gitconfig'],
  ])('returns null for a config with an %s section, which can add remotes', async (_name, section) => {
    await writeConfig(
      root,
      `[remote "origin"]\n\turl = https://github.com/acme/new.git\n${section}\n`
    );

    expect(readLocalRemoteUrls(root)).toBeNull();
  });

  it('reads the shared config of a worktree', async () => {
    const main = join(root, 'main');
    await writeConfig(
      main,
      '[remote "origin"]\n\turl = https://github.com/acme/web.git\n'
    );
    const gitDir = join(main, '.git', 'worktrees', 'feature');
    await mkdir(gitDir, { recursive: true });
    await writeFile(join(gitDir, 'commondir'), '../..\n');
    const worktree = join(root, 'feature');
    await mkdir(worktree);
    await writeFile(join(worktree, '.git'), `gitdir: ${gitDir}\n`);

    expect(readLocalRemoteUrls(worktree)).toEqual([
      { remote: 'origin', url: 'https://github.com/acme/web.git' },
    ]);
  });

  it('reads the config of a submodule, not of its superproject', async () => {
    await writeConfig(
      root,
      '[remote "origin"]\n\turl = https://github.com/acme/super.git\n'
    );
    const gitDir = join(root, '.git', 'modules', 'lib');
    await mkdir(gitDir, { recursive: true });
    await writeFile(
      join(gitDir, 'config'),
      '[remote "origin"]\n\turl = https://github.com/acme/lib.git\n'
    );
    const submodule = join(root, 'lib');
    await mkdir(submodule);
    await writeFile(join(submodule, '.git'), 'gitdir: ../.git/modules/lib\n');

    expect(readLocalRemoteUrls(submodule)).toEqual([
      { remote: 'origin', url: 'https://github.com/acme/lib.git' },
    ]);
  });

  it('returns an empty list outside a Git repository', async () => {
    expect(readLocalRemoteUrls(root)).toEqual([]);
  });

  it('does not read a repository in the home directory', async () => {
    // Dotfiles in a repository at $HOME, and a project in ~/site.
    await writeConfig(
      root,
      '[remote "origin"]\n\turl = https://github.com/me/dotfiles.git\n'
    );
    const site = join(root, 'site');
    await mkdir(site);
    vi.stubEnv('HOME', root);
    vi.stubEnv('USERPROFILE', root);

    expect(readLocalRemoteUrls(site)).toEqual([]);
  });
});
