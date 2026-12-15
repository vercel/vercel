import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import path from 'path';
import { tmpdir } from 'os';

vi.mock('../src/utils', async () => {
  const real =
    await vi.importActual<typeof import('../src/utils')>('../src/utils');
  return { ...real, ensureVenv: vi.fn(async () => {}) };
});

vi.mock('execa', () => ({ default: vi.fn() }));

import execa from 'execa';
import { FileBlob } from '@vercel/build-utils';
import { build } from '../src/index';
import { DependencyScanner } from '../src/dependency-scanner';
import { PypiMalwareCatalog } from '../src/malware-catalog';

const BLOCKED_UV_LOCK = `version = 1
[[package]]
name = "litellm"
version = "1.82.7"
source = { registry = "https://pypi.org/simple" }
`;

const PYPROJECT = `[project]
name = "app"
version = "0.1.0"
dependencies = ["litellm==1.82.7"]
`;

describe('build() dependency scanning', () => {
  let workPath: string;
  let installMarker: string;
  let scanner: DependencyScanner;

  beforeEach(async () => {
    workPath = await fs.mkdtemp(path.join(tmpdir(), 'vc-test-scan-build-'));
    installMarker = path.join(workPath, 'install-command-ran');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    scanner = new DependencyScanner(
      new PypiMalwareCatalog([
        { id: 'pypi-litellm', name: 'litellm', version: '==1.82.7' },
      ]),
      true
    );
    vi.spyOn(DependencyScanner, 'load').mockResolvedValue(scanner);
    // Fake `uv lock` writing a blocked lockfile.
    vi.mocked(execa).mockImplementation((async (
      _file: string,
      args: string[],
      options: { cwd?: string }
    ) => {
      if (args[0] === 'lock' && options.cwd) {
        await fs.writeFile(path.join(options.cwd, 'uv.lock'), BLOCKED_UV_LOCK);
      }
      return { stdout: '', stderr: '' };
    }) as any);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.mocked(execa).mockReset();
    await fs.remove(workPath);
  });

  function uvCommands() {
    return vi
      .mocked(execa)
      .mock.calls.map(([, args]) => (args as string[] | undefined)?.[0]);
  }

  function toFiles(files: Record<string, string>) {
    return Object.fromEntries(
      Object.entries(files).map(([name, data]) => [
        name,
        new FileBlob({ data }),
      ])
    );
  }

  function runBuild(
    files: Record<string, string>,
    installCommand?: string
  ): Promise<unknown> {
    return build({
      workPath,
      repoRootPath: workPath,
      files: toFiles({
        'main.py': 'def app(environ, start_response): pass\n',
        ...files,
      }),
      entrypoint: 'main.py',
      meta: { isDev: false },
      config: {
        framework: 'fastapi',
        projectSettings: installCommand ? { installCommand } : {},
      },
    });
  }

  function runProxyBuild(files: Record<string, string>): Promise<unknown> {
    return build({
      workPath,
      repoRootPath: workPath,
      files: toFiles({
        'proxy.py': 'def proxy(request):\n    return None\n',
        ...files,
      }),
      entrypoint: 'proxy.py',
      meta: { isDev: false },
      config: { middleware: true, handlerFunction: 'proxy' },
    });
  }

  it('blocks a committed lockfile before a custom install command runs', async () => {
    await expect(
      runBuild(
        { 'pyproject.toml': PYPROJECT, 'uv.lock': BLOCKED_UV_LOCK },
        `touch "${installMarker}"`
      )
    ).rejects.toMatchObject({ code: 'BLOCKED_PACKAGE' });
    expect(await fs.pathExists(installMarker)).toBe(false);
  });

  it('blocks a committed lockfile before uv installs it', async () => {
    await expect(
      runBuild({ 'pyproject.toml': PYPROJECT, 'uv.lock': BLOCKED_UV_LOCK })
    ).rejects.toMatchObject({ code: 'BLOCKED_PACKAGE' });
    expect(uvCommands()).not.toContain('sync');
  });

  it('blocks a pinned requirement before a custom install command runs', async () => {
    await expect(
      runBuild(
        { 'requirements.txt': 'litellm==1.82.7\n' },
        `touch "${installMarker}"`
      )
    ).rejects.toMatchObject({ code: 'BLOCKED_PACKAGE' });
    expect(await fs.pathExists(installMarker)).toBe(false);
  });

  it('blocks a pinned requirement when the install command uses a mirror index', async () => {
    vi.stubEnv('PIP_INDEX_URL', 'https://mirror.example.com/simple');
    await expect(
      runBuild(
        { 'requirements.txt': 'litellm==1.82.7\n' },
        `touch "${installMarker}"`
      )
    ).rejects.toMatchObject({ code: 'BLOCKED_PACKAGE' });
    expect(await fs.pathExists(installMarker)).toBe(false);
  });

  it('blocks the uv.lock translated from requirements.txt before uv installs it', async () => {
    await expect(
      runBuild({ 'requirements.txt': 'litellm\n' })
    ).rejects.toMatchObject({ code: 'BLOCKED_PACKAGE' });
    expect(uvCommands()).toContain('lock');
    expect(uvCommands()).not.toContain('sync');
  });

  it('blocks a committed lockfile before the proxy installs its dependency group', async () => {
    await expect(
      runProxyBuild({
        'pyproject.toml': `${PYPROJECT}[dependency-groups]\nvercel-proxy = ["litellm==1.82.7"]\n`,
        'uv.lock': BLOCKED_UV_LOCK,
      })
    ).rejects.toMatchObject({ code: 'BLOCKED_PACKAGE' });
    expect(uvCommands()).not.toContain('sync');
  });

  it('does not scan for a proxy that installs no dependencies', async () => {
    const committedScan = vi.spyOn(scanner, 'scanCommittedLockfiles');
    const generatedScan = vi.spyOn(scanner, 'scanGeneratedLockfile');

    // Later build failures are unrelated; only scanning matters.
    const error = await runProxyBuild({
      'pyproject.toml': PYPROJECT,
      'uv.lock': BLOCKED_UV_LOCK,
    }).then(
      () => undefined,
      (err: { code?: string }) => err
    );
    expect(error?.code).not.toBe('BLOCKED_PACKAGE');
    expect(committedScan).not.toHaveBeenCalled();
    expect(generatedScan).not.toHaveBeenCalled();
  });
});
