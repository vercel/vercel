import { readFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BuildOptions, FileBlob, Lambda } from '@vercel/build-utils';
import { getProxyBinaryPath } from '@vercel-internals/ipc-proxy';
import { buildStandaloneServer } from '../../src/standalone-server';
import { getCargoMetadata, resolveStandaloneBinary } from '../../src/lib/cargo';
import { compileCargoBinary } from '../../src/lib/compile';
import { getExecutableName } from '../../src/lib/utils';

// Cargo selection/compilation has its own tests. Keep the Rust builder's actual
// architecture selection, shared Lambda packager and ZIP creation here, without
// requiring Rust targets, running Linux binaries, or accessing the network.
vi.mock('../../src/lib/cargo', () => ({
  getCargoMetadata: vi.fn(),
  resolveStandaloneBinary: vi.fn(),
  assertStandaloneBinary: vi.fn(),
  findCargoWorkspace: vi.fn(async () => ({})),
  findCargoBuildConfiguration: vi.fn(async () => undefined),
}));

vi.mock('../../src/lib/compile', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/lib/compile')>()),
  compileCargoBinary: vi.fn(async () => {}),
}));

vi.mock('../../src/diagnostics', () => ({
  generateProjectManifest: vi.fn(async () => {}),
}));

let workPath: string | undefined;

afterEach(async () => {
  vi.clearAllMocks();
  if (workPath) {
    await rm(workPath, { recursive: true, force: true });
    workPath = undefined;
  }
});

describe('Rust standalone proxy packaging', () => {
  // Exercise the Rust builder's architecture and metadata wiring through the
  // shared packager. Consumer binaries and license copies are covered by the
  // build-dependent Go runtime integration suite.
  it.each([
    'x86_64',
    'arm64',
  ] as const)('ships the shared optimized proxy for %s while retaining Rust metadata', async architecture => {
    workPath = await mkdtemp(path.join(tmpdir(), 'rust-proxy-packaging-'));
    const targetDirectory = path.join(workPath, 'target');
    const release = path.join(targetDirectory, 'release');
    await mkdir(release, { recursive: true });
    const userServer = Buffer.from('compiled standalone Rust server');
    await writeFile(
      path.join(release, getExecutableName('server')),
      userServer
    );
    vi.mocked(getCargoMetadata).mockResolvedValue({
      target_directory: targetDirectory,
    } as Awaited<ReturnType<typeof getCargoMetadata>>);
    vi.mocked(resolveStandaloneBinary).mockReturnValue({
      name: 'server',
      packageName: 'app',
      packageId: 'app 0.1.0',
      srcPath: path.join(workPath, 'src/main.rs'),
    });

    const result = await buildStandaloneServer(
      {
        files: {},
        workPath,
        entrypoint: 'src/main.rs',
        config: {
          functions: { 'src/main.rs': { architecture } },
        },
      } as BuildOptions,
      {
        rustEnv: { PATH: '', RUSTFLAGS: '' },
        crossCompilation: false,
        verbose: false,
      }
    );
    expect(result.resultVersion).toBe(2);
    const lambda = (result.result as { output: Record<string, Lambda> }).output
      .rust;
    expect(lambda).toMatchObject({
      handler: 'executable',
      runtime: 'executable',
      runtimeLanguage: 'rust',
      architecture,
      supportsResponseStreaming: true,
    });
    expect(Buffer.isBuffer(lambda.zipBuffer)).toBe(true);
    expect(lambda.zipBuffer!.length).toBeGreaterThan(0);
    expect(compileCargoBinary).toHaveBeenCalledWith(
      expect.objectContaining({
        binaryName: 'server',
        release: true,
        targetTriple:
          architecture === 'arm64'
            ? 'aarch64-unknown-linux-gnu'
            : 'x86_64-unknown-linux-gnu',
      })
    );

    const executable = lambda.files.executable as FileBlob;
    const packagedServer = lambda.files['user-server'] as FileBlob;
    expect(executable.mode).toBe(0o755);
    expect(packagedServer.mode).toBe(0o755);
    expect(packagedServer.data).toEqual(userServer);
    expect(
      (executable.data as Buffer).equals(
        await readFile(getProxyBinaryPath(architecture))
      )
    ).toBe(true);
  });
});
