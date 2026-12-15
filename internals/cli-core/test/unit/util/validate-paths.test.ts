import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import validatePaths, {
  repoRootContains,
  repoRootOutsideMessage,
  resolvesInside,
  resolvesToDirectoryInside,
  validateRootDirectory,
  validateUploadRoot,
} from '../../../src/util/validate-paths';
import type Client from '../../../src/util/client';
import output from '../../../src/output-manager';
import { outputActionRequired } from '../../../src/util/agent-output';

vi.mock('../../../src/output-manager', () => ({
  default: {
    initialize: vi.fn(),
    error: vi.fn(),
    print: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock('../../../src/util/agent-output', () => ({
  outputActionRequired: vi.fn(),
}));

describe('validatePaths home-directory confirmation', () => {
  let client: Client;

  beforeEach(() => {
    vi.clearAllMocks();
    client = {
      nonInteractive: false,
      stdin: { isTTY: true },
      input: { confirm: vi.fn().mockResolvedValue(false) },
      argv: ['node', 'vercel', 'deploy'],
    } as unknown as Client;
  });

  it.each([
    { nonInteractive: true, isTTY: true },
    { nonInteractive: true, isTTY: false },
    { nonInteractive: false, isTTY: false },
    { nonInteractive: false, isTTY: undefined },
  ])('refuses without prompting for %j', async ({ nonInteractive, isTTY }) => {
    client.nonInteractive = nonInteractive;
    Object.defineProperty(client.stdin, 'isTTY', { value: isTTY });

    await expect(validatePaths(client, [homedir()])).resolves.toEqual({
      valid: false,
      exitCode: 2,
    });

    expect(client.input.confirm).not.toHaveBeenCalled();
    expect(outputActionRequired).toHaveBeenCalledWith(
      client,
      {
        status: 'action_required',
        reason: 'interactive_confirmation_required',
        message: expect.stringContaining('Run from your project directory'),
        userActionRequired: true,
      },
      2
    );
    expect(output.error).toHaveBeenCalledWith(
      expect.stringContaining("Can't deploy your home directory")
    );
    expect(output.print).not.toHaveBeenCalled();
  });

  it.each([
    '--yes',
    '-y',
    '--force',
    '--confirm',
  ])('does not treat %s as consent to deploy the home directory', async flag => {
    client.nonInteractive = true;
    client.argv.push(flag);

    await expect(validatePaths(client, [homedir()])).resolves.toEqual({
      valid: false,
      exitCode: 2,
    });
    expect(client.input.confirm).not.toHaveBeenCalled();
  });

  it('preserves the interactive prompt and defaults to no', async () => {
    await expect(validatePaths(client, [homedir()])).resolves.toEqual({
      valid: false,
      exitCode: 0,
    });
    expect(client.input.confirm).toHaveBeenCalledWith(
      'You are deploying your home directory. Do you want to continue?',
      false
    );
    expect(output.print).toHaveBeenCalledWith('Canceled\n');
    expect(outputActionRequired).not.toHaveBeenCalled();
  });

  it('accepts an interactive confirmation', async () => {
    vi.mocked(client.input.confirm).mockResolvedValue(true);

    await expect(validatePaths(client, [homedir()])).resolves.toEqual({
      valid: true,
      path: homedir(),
      isFile: false,
    });
    expect(output.error).not.toHaveBeenCalled();
    expect(outputActionRequired).not.toHaveBeenCalled();
  });

  it('does not require confirmation for another directory in non-interactive mode', async () => {
    client.nonInteractive = true;
    client.stdin.isTTY = false;
    const directory = mkdtempSync(join(tmpdir(), 'vc-deploy-'));
    try {
      await expect(validatePaths(client, [directory])).resolves.toEqual({
        valid: true,
        path: directory,
        isFile: false,
      });
      expect(client.input.confirm).not.toHaveBeenCalled();
      expect(outputActionRequired).not.toHaveBeenCalled();
      expect(output.error).not.toHaveBeenCalled();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('home directory reached through a symbolic link', () => {
  let client: Client;
  let directory: string;
  let homeThroughLink: string;

  beforeEach(() => {
    vi.clearAllMocks();
    client = {
      nonInteractive: true,
      stdin: { isTTY: false },
      input: { confirm: vi.fn().mockResolvedValue(false) },
      argv: ['node', 'vercel', 'deploy'],
    } as unknown as Client;
    directory = realpathSync(mkdtempSync(join(tmpdir(), 'vc-home-link-')));
    // `<directory>/parent` is a link to the parent of the home directory.
    symlinkSync(dirname(homedir()), join(directory, 'parent'), 'junction');
    homeThroughLink = join(directory, 'parent', basename(homedir()));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('requires confirmation for a selected path', async () => {
    await expect(validatePaths(client, [homeThroughLink])).resolves.toEqual({
      valid: false,
      exitCode: 2,
    });
    expect(output.error).toHaveBeenCalledWith(
      expect.stringContaining("Can't deploy your home directory")
    );
  });

  it('requires confirmation for a repository root', async () => {
    await expect(
      validateUploadRoot(client, join(homeThroughLink, 'app'), homeThroughLink)
    ).resolves.toEqual({ valid: false, exitCode: 2 });
    expect(output.error).toHaveBeenCalledWith(
      expect.stringContaining("Can't deploy your home directory")
    );
  });

  it('does not ask again when the root resolves to the selected path', async () => {
    // `validatePaths()` asked the question for the selected path.
    await expect(
      validateUploadRoot(client, homedir(), homeThroughLink)
    ).resolves.toEqual({ valid: true, path: homeThroughLink });
    expect(output.error).not.toHaveBeenCalled();
    expect(outputActionRequired).not.toHaveBeenCalled();
  });
});

describe('validateUploadRoot', () => {
  let client: Client;
  let repoRoot: string;
  let selected: string;
  // A path in the home directory. The tests do not create it.
  const inHome = join(homedir(), 'vc-upload-root-test-project');
  const repoLink = join('~', '.vercel', 'repo.json');

  beforeEach(() => {
    vi.clearAllMocks();
    client = {
      nonInteractive: false,
      stdin: { isTTY: true },
      input: { confirm: vi.fn().mockResolvedValue(false) },
      argv: ['node', 'vercel', 'deploy'],
    } as unknown as Client;
    repoRoot = realpathSync(mkdtempSync(join(tmpdir(), 'vc-repo-')));
    selected = join(repoRoot, 'apps', 'web');
    mkdirSync(selected, { recursive: true });
  });

  afterEach(() => {
    rmSync(repoRoot, { recursive: true, force: true });
    rmSync(`${repoRoot}-link`, { force: true });
    rmSync(`${repoRoot}-other`, { recursive: true, force: true });
  });

  function expectNoQuestionAndNoOutput() {
    expect(client.input.confirm).not.toHaveBeenCalled();
    expect(outputActionRequired).not.toHaveBeenCalled();
    expect(output.error).not.toHaveBeenCalled();
    expect(output.warning).not.toHaveBeenCalled();
  }

  it('keeps the selected path when there is no repository root', async () => {
    await expect(
      validateUploadRoot(client, selected, undefined)
    ).resolves.toEqual({ valid: true, path: selected });
    expectNoQuestionAndNoOutput();
  });

  it('does not ask again when the root is the selected path', async () => {
    // `validatePaths()` asked the question for the selected path.
    await expect(
      validateUploadRoot(client, homedir(), homedir())
    ).resolves.toEqual({ valid: true, path: homedir() });
    expectNoQuestionAndNoOutput();
  });

  it('accepts a repository root that contains the selected path', async () => {
    await expect(
      validateUploadRoot(client, selected, repoRoot)
    ).resolves.toEqual({ valid: true, path: repoRoot });
    expectNoQuestionAndNoOutput();
  });

  it('accepts a repository root that is a symbolic link to a directory', async () => {
    const link = `${repoRoot}-link`;
    symlinkSync(repoRoot, link, 'junction');

    await expect(
      validateUploadRoot(client, join(link, 'apps', 'web'), link)
    ).resolves.toEqual({ valid: true, path: link });
    expectNoQuestionAndNoOutput();
  });

  it('accepts a resolved root for a selected path that has a symbolic link', async () => {
    // Git reports the resolved root. The selected path goes through a link.
    const link = `${repoRoot}-link`;
    symlinkSync(repoRoot, link, 'junction');

    await expect(
      validateUploadRoot(client, join(link, 'apps', 'web'), repoRoot)
    ).resolves.toEqual({ valid: true, path: repoRoot });
    expectNoQuestionAndNoOutput();
  });

  it('accepts a root above a selected path that resolves to another place', async () => {
    // `<root>/apps/linked` is a link to a directory that is not in the root.
    const other = `${repoRoot}-other`;
    mkdirSync(join(other, 'web'), { recursive: true });
    symlinkSync(other, join(repoRoot, 'apps', 'linked'), 'junction');

    await expect(
      validateUploadRoot(
        client,
        join(repoRoot, 'apps', 'linked', 'web'),
        repoRoot
      )
    ).resolves.toEqual({ valid: true, path: repoRoot });
    expectNoQuestionAndNoOutput();
  });

  it.each([
    {
      name: 'a directory beside the selected path',
      root: (base: string) => join(base, 'apps', 'docs'),
    },
    {
      name: 'a directory that has the selected path as a prefix of its name',
      root: (base: string) => join(base, 'apps', 'web-other'),
    },
    {
      name: 'a directory in the selected path',
      root: (base: string) => join(base, 'apps', 'web', 'nested'),
    },
    {
      name: 'a directory that does not exist',
      root: (base: string) => join(`${base}-other`, 'missing'),
    },
  ])('refuses a repository root that is $name', async ({ root }) => {
    const outside = root(repoRoot);
    if (!outside.endsWith('missing')) {
      mkdirSync(outside, { recursive: true });
    }

    await expect(
      validateUploadRoot(client, selected, outside)
    ).resolves.toEqual({ valid: false, exitCode: 1 });
    expect(output.error).toHaveBeenCalledTimes(1);
    expect(output.error).toHaveBeenCalledWith(
      expect.stringMatching(
        /^Can't deploy .+\. Git reports the repository root .+, which does not contain this directory\. Check `core\.worktree` in the Git configuration and the `GIT_WORK_TREE` environment variable\.$/
      )
    );
    expect(client.input.confirm).not.toHaveBeenCalled();
  });

  it('refuses the home directory when it does not contain the selected path', async () => {
    // A path beside the home directory. The temporary directory is not such a
    // path: on Windows it is in the home directory.
    const besideHome = join(dirname(homedir()), 'vc-upload-root-not-in-home');

    // No question: an answer can't make this root the root of the path.
    await expect(
      validateUploadRoot(client, besideHome, homedir())
    ).resolves.toEqual({ valid: false, exitCode: 1 });
    expect(client.input.confirm).not.toHaveBeenCalled();
  });

  it.each([
    { nonInteractive: true, isTTY: true },
    { nonInteractive: false, isTTY: false },
  ])('refuses the home directory without a question for %j', async ({
    nonInteractive,
    isTTY,
  }) => {
    client.nonInteractive = nonInteractive;
    client.stdin.isTTY = isTTY;
    client.argv.push('--yes');
    const message = `Can't deploy your home directory without interactive confirmation. The repository link ${repoLink} makes your home directory the directory to deploy. Run in a terminal to confirm deploying your home directory.`;

    await expect(
      validateUploadRoot(client, inHome, homedir())
    ).resolves.toEqual({ valid: false, exitCode: 2 });

    expect(client.input.confirm).not.toHaveBeenCalled();
    expect(outputActionRequired).toHaveBeenCalledWith(
      client,
      {
        status: 'action_required',
        reason: 'interactive_confirmation_required',
        message,
        userActionRequired: true,
      },
      2
    );
    expect(output.error).toHaveBeenCalledWith(message);
    expect(output.warning).not.toHaveBeenCalled();
  });

  it('names the repository link, asks, and defaults to no', async () => {
    await expect(
      validateUploadRoot(client, inHome, homedir())
    ).resolves.toEqual({ valid: false, exitCode: 0 });

    expect(output.warning).toHaveBeenCalledWith(
      `The repository link ${repoLink} makes your home directory the directory to deploy.`
    );
    expect(client.input.confirm).toHaveBeenCalledWith(
      'You are deploying your home directory. Do you want to continue?',
      false
    );
    expect(output.print).toHaveBeenCalledWith('Canceled\n');
    expect(output.error).not.toHaveBeenCalled();
  });

  it('accepts the home directory after an interactive confirmation', async () => {
    vi.mocked(client.input.confirm).mockResolvedValue(true);

    await expect(
      validateUploadRoot(client, inHome, homedir())
    ).resolves.toEqual({ valid: true, path: homedir() });
    expect(output.error).not.toHaveBeenCalled();
  });
});

describe('validateRootDirectory', () => {
  let base: string;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'vc-root-'));
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
    // The sibling-prefix dir lives next to `base`, not inside it.
    rmSync(`${base}-evil`, { recursive: true, force: true });
  });

  it('accepts the project root itself', async () => {
    expect(await validateRootDirectory(base, base)).toBe(true);
  });

  it('accepts a directory inside the project root', async () => {
    const sub = join(base, 'apps', 'web');
    mkdirSync(sub, { recursive: true });
    expect(await validateRootDirectory(base, sub)).toBe(true);
  });

  it('rejects a sibling directory that shares the root as a string prefix', async () => {
    // A raw `startsWith(cwd)` would wrongly accept this.
    const sibling = `${base}-evil`;
    mkdirSync(sibling, { recursive: true });
    expect(await validateRootDirectory(base, sibling)).toBe(false);
  });

  it('rejects a path that escapes the root via ..', async () => {
    const outside = join(base, '..');
    expect(await validateRootDirectory(base, outside)).toBe(false);
  });

  it('rejects a symlinked parent that resolves outside the root', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'vc-root-outside-'));
    mkdirSync(join(outside, 'sub'));
    symlinkSync(outside, join(base, 'link'), 'junction');
    try {
      expect(await validateRootDirectory(base, join(base, 'link', 'sub'))).toBe(
        false
      );
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('repoRootContains', () => {
  let root: string;
  let selected: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'vc-repo-')));
    selected = join(root, 'apps', 'web');
    mkdirSync(selected, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(`${root}-link`, { force: true });
    rmSync(`${root}-other`, { recursive: true, force: true });
  });

  it('accepts the root itself and a path in it', async () => {
    await expect(repoRootContains(root, root)).resolves.toBe(true);
    await expect(repoRootContains(root, selected)).resolves.toBe(true);
  });

  it('accepts a resolved root for a path that has a symbolic link', async () => {
    // Git reports the resolved root. The selected path goes through a link.
    const link = `${root}-link`;
    symlinkSync(root, link, 'junction');

    await expect(
      repoRootContains(root, join(link, 'apps', 'web'))
    ).resolves.toBe(true);
  });

  it.each([
    {
      name: 'a directory beside the path',
      other: (base: string) => join(base, 'apps', 'docs'),
    },
    {
      name: 'a directory that has the path as a prefix of its name',
      other: (base: string) => join(base, 'apps', 'web-other'),
    },
    {
      name: 'a directory in the path',
      other: (base: string) => join(base, 'apps', 'web', 'nested'),
    },
    {
      name: 'a directory that does not exist',
      other: (base: string) => join(`${base}-other`, 'missing'),
    },
  ])('refuses a root that is $name', async ({ other }) => {
    const outside = other(root);
    if (!outside.endsWith('missing')) {
      mkdirSync(outside, { recursive: true });
    }

    await expect(repoRootContains(outside, selected)).resolves.toBe(false);
  });
});

describe('repoRootOutsideMessage', () => {
  it('names the action, the path and the root', () => {
    const base = join(tmpdir(), 'vc-message');

    expect(
      repoRootOutsideMessage('pull into', join(base, 'app'), join(base, 'root'))
    ).toMatch(
      /^Can't pull into .+app\. Git reports the repository root .+root, which does not contain this directory\. Check `core\.worktree` in the Git configuration and the `GIT_WORK_TREE` environment variable\.$/
    );
  });
});

describe('resolvesInside', () => {
  let base: string;
  let outside: string;

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'vc-inside-')));
    outside = realpathSync(mkdtempSync(join(tmpdir(), 'vc-inside-other-')));
    mkdirSync(join(base, 'apps', 'web'), { recursive: true });
    mkdirSync(join(outside, 'sub'));
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
    rmSync(`${base}-link`, { force: true });
    rmSync(`${base}-evil`, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('accepts the directory itself and a path in it', async () => {
    await expect(resolvesInside(base, base)).resolves.toBe(true);
    await expect(resolvesInside(base, join(base, 'apps', 'web'))).resolves.toBe(
      true
    );
  });

  it('accepts a symbolic link to a directory in the directory', async () => {
    symlinkSync(join(base, 'apps', 'web'), join(base, 'linked'), 'junction');

    await expect(resolvesInside(base, join(base, 'linked'))).resolves.toBe(
      true
    );
  });

  it('accepts a path in a directory that is a symbolic link', async () => {
    const link = `${base}-link`;
    symlinkSync(base, link, 'junction');

    await expect(resolvesInside(link, join(link, 'apps', 'web'))).resolves.toBe(
      true
    );
    await expect(resolvesInside(link, join(base, 'apps', 'web'))).resolves.toBe(
      true
    );
  });

  it('refuses a symbolic link to a directory that is not in the directory', async () => {
    symlinkSync(outside, join(base, 'linked'), 'junction');

    await expect(resolvesInside(base, join(base, 'linked'))).resolves.toBe(
      false
    );
  });

  it('refuses a path that a symbolic link in a parent takes out of the directory', async () => {
    symlinkSync(outside, join(base, 'linked'), 'junction');

    await expect(
      resolvesInside(base, join(base, 'linked', 'sub'))
    ).resolves.toBe(false);
  });

  it('refuses a directory that has the directory as a prefix of its name', async () => {
    const sibling = `${base}-evil`;
    mkdirSync(sibling);

    await expect(resolvesInside(base, sibling)).resolves.toBe(false);
  });

  it('refuses a path that does not exist', async () => {
    await expect(resolvesInside(base, join(base, 'missing'))).resolves.toBe(
      false
    );
  });

  it('refuses each path when the directory does not exist', async () => {
    await expect(
      resolvesInside(join(base, 'missing'), join(base, 'missing', 'app'))
    ).resolves.toBe(false);
  });
});

describe('resolvesToDirectoryInside', () => {
  let base: string;
  let outside: string;

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'vc-inside-dir-')));
    outside = realpathSync(mkdtempSync(join(tmpdir(), 'vc-inside-dir-other-')));
    mkdirSync(join(base, 'apps', 'web'), { recursive: true });
    writeFileSync(join(base, 'apps', 'file.txt'), 'text');
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('accepts the directory itself and a directory in it', async () => {
    await expect(resolvesToDirectoryInside(base, base)).resolves.toBe(true);
    await expect(
      resolvesToDirectoryInside(base, join(base, 'apps', 'web'))
    ).resolves.toBe(true);
  });

  it('accepts a symbolic link to a directory in the directory', async () => {
    symlinkSync(join(base, 'apps', 'web'), join(base, 'linked'), 'junction');

    await expect(
      resolvesToDirectoryInside(base, join(base, 'linked'))
    ).resolves.toBe(true);
  });

  it('refuses a file in the directory', async () => {
    await expect(
      resolvesToDirectoryInside(base, join(base, 'apps', 'file.txt'))
    ).resolves.toBe(false);
  });

  it('refuses a symbolic link to a directory that is not in the directory', async () => {
    symlinkSync(outside, join(base, 'linked'), 'junction');

    await expect(
      resolvesToDirectoryInside(base, join(base, 'linked'))
    ).resolves.toBe(false);
  });

  it('refuses a path that does not exist', async () => {
    await expect(
      resolvesToDirectoryInside(base, join(base, 'missing'))
    ).resolves.toBe(false);
  });
});
