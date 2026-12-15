import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs-extra';
import path from 'path';
import { tmpdir } from 'os';
import { discoverPackage, ensureUvProject } from '../src/install';
import { UvRunner } from '../src/uv';

const isWin = process.platform === 'win32';
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.removeSync(root);
});

function createRoot(): string {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(tmpdir(), 'vc-uv-workspace-member-'))
  );
  roots.push(root);
  return root;
}

/**
 * A uv workspace with services in `services/api` and `services/web`. The
 * workspace root is either virtual or a project of its own.
 */
function createWorkspace({
  rootProject,
  lockfile,
}: {
  rootProject: boolean;
  lockfile: boolean;
}): string {
  const root = createRoot();
  fs.outputFileSync(
    path.join(root, 'pyproject.toml'),
    [
      ...(rootProject
        ? ['[project]', 'name = "root"', 'version = "0.0.0"', '']
        : []),
      '[tool.uv.workspace]',
      'members = ["services/*"]',
      '',
    ].join('\n')
  );
  for (const name of ['api', 'web']) {
    fs.outputFileSync(
      path.join(root, 'services', name, 'pyproject.toml'),
      ['[project]', `name = "${name}"`, 'version = "0.0.0"', ''].join('\n')
    );
    fs.outputFileSync(path.join(root, 'services', name, 'main.py'), '');
  }
  if (lockfile) fs.outputFileSync(path.join(root, 'uv.lock'), 'version = 1\n');
  return root;
}

/** A stand-in for uv's lock command, which writes the workspace's lockfile. */
function fakeUv(lockDir: string): UvRunner {
  return {
    lock: async () => {
      fs.outputFileSync(path.join(lockDir, 'uv.lock'), 'version = 1\n');
    },
  } as unknown as UvRunner;
}

async function prepare(root: string, serviceDir: string, uvLockDir = root) {
  const workPath = path.join(root, serviceDir);
  const pythonPackage = await discoverPackage({
    entrypointDir: workPath,
    rootDir: root,
  });
  return ensureUvProject({
    workPath,
    rootDir: root,
    venvPath: path.join(workPath, '.venv'),
    pythonPackage,
    pythonVersion: '3.12',
    uv: fakeUv(uvLockDir),
  });
}

describe('ensureUvProject() for a uv workspace member', () => {
  it.each([
    { rootProject: false, lockfile: true },
    { rootProject: true, lockfile: true },
    { rootProject: false, lockfile: false },
    { rootProject: true, lockfile: false },
  ])('syncs the service itself, with the workspace lockfile (root project: $rootProject, lockfile committed: $lockfile)', async workspace => {
    const root = createWorkspace(workspace);

    const project = await prepare(root, 'services/api');

    expect(project.workspacePackage).toBe('api');
    expect(project.lockPath).toBe(path.join(root, 'uv.lock'));
  });

  it('syncs each service the same way whichever one locks the workspace first', async () => {
    const root = createWorkspace({ rootProject: true, lockfile: false });

    const first = await prepare(root, 'services/api');
    const second = await prepare(root, 'services/web');

    expect([first.workspacePackage, second.workspacePackage]).toEqual([
      'api',
      'web',
    ]);
    expect(second.lockPath).toBe(first.lockPath);
  });

  it('restores a cached lockfile next to the workspace root, where uv reads it', async () => {
    const root = createWorkspace({ rootProject: false, lockfile: false });
    const workPath = path.join(root, 'services/api');
    const cachedLockPath = path.join(root, 'cache', 'uv.lock.api');
    fs.outputFileSync(cachedLockPath, 'version = 1\n# cached\n');
    const restored: string[] = [];

    await ensureUvProject({
      workPath,
      rootDir: root,
      venvPath: path.join(workPath, '.venv'),
      pythonPackage: await discoverPackage({
        entrypointDir: workPath,
        rootDir: root,
      }),
      pythonVersion: '3.12',
      uv: {
        lock: async () => {
          restored.push(
            fs.readFileSync(path.join(root, 'uv.lock'), 'utf8'),
            String(fs.existsSync(path.join(workPath, 'uv.lock')))
          );
        },
      } as unknown as UvRunner,
      cachedLockPath,
    });

    expect(restored).toEqual(['version = 1\n# cached\n', 'false']);
  });

  it('uses the workspace lockfile, which uv installs from, over an old lockfile next to the member', async () => {
    const root = createWorkspace({ rootProject: false, lockfile: true });
    fs.outputFileSync(
      path.join(root, 'services/api/uv.lock'),
      'version = 1\n# from before the workspace\n'
    );

    const project = await prepare(root, 'services/api');

    expect(project.workspacePackage).toBe('api');
    expect(project.lockPath).toBe(path.join(root, 'uv.lock'));
  });

  it('syncs a project outside any workspace as its own project', async () => {
    const root = createRoot();
    fs.outputFileSync(
      path.join(root, 'pyproject.toml'),
      '[project]\nname = "app"\nversion = "0.0.0"\n'
    );

    const project = await prepare(root, '.');

    expect(project.workspacePackage).toBeUndefined();
    expect(project.lockPath).toBe(path.join(root, 'uv.lock'));
  });

  it('syncs a project that the workspace does not list as a member as its own project', async () => {
    const root = createWorkspace({ rootProject: false, lockfile: false });
    fs.outputFileSync(
      path.join(root, 'pyproject.toml'),
      '[tool.uv.workspace]\nmembers = ["services/web"]\n'
    );

    const project = await prepare(root, 'services/api');

    expect(project.workspacePackage).toBeUndefined();
  });

  it('syncs the workspace root project when it is the service', async () => {
    const root = createWorkspace({ rootProject: true, lockfile: true });

    const project = await prepare(root, '.');

    expect(project.workspacePackage).toBeUndefined();
  });
});

describe('UvRunner.sync()', () => {
  it('asks uv to sync the given workspace member', async () => {
    const dir = createRoot();
    const outputPath = path.join(dir, 'uv-call.json');
    const scriptPath = path.join(dir, 'record-uv.js');
    fs.writeFileSync(
      scriptPath,
      `require('fs').writeFileSync(${JSON.stringify(outputPath)}, JSON.stringify(process.argv.slice(2)));\n`
    );
    const uvBin = path.join(dir, `uv${isWin ? '.cmd' : ''}`);
    if (isWin) {
      fs.writeFileSync(
        uvBin,
        `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`
      );
    } else {
      fs.writeFileSync(
        uvBin,
        `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`
      );
      fs.chmodSync(uvBin, 0o755);
    }

    await new UvRunner(uvBin).sync({
      venvPath: path.join(dir, '.venv'),
      projectDir: dir,
      frozen: true,
      workspacePackage: 'api',
    });

    const args: string[] = fs.readJsonSync(outputPath);
    expect(
      args.slice(args.indexOf('--package'), args.indexOf('--package') + 2)
    ).toEqual(['--package', 'api']);
  });
});
