import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILDPACK_IMAGES } from '../src/buildpacks/distribution';
import {
  assertLinuxX64,
  PREBUILT_STATIC_GROUP,
  resolveNativeBuildUser,
  resolveStagingParent,
} from '../src/buildpacks/lifecycle/native';
import {
  ExecutableImageBuilder,
  type ExecutableImageBuilderDeps,
} from '../src/executable-image';
import { CONTAINER_OCI_LAYOUT_ENV } from '../src/oci-layout';
import {
  blobPath,
  layoutRefPath,
  OCI_CONFIG_MEDIA_TYPE,
  OCI_MANIFEST_MEDIA_TYPE,
  sha256Digest,
  verifyOciLayout,
} from '../src/oci-layout/layout';
import { writeValidLayout } from './oci-layout-fixture';

const sha256 = 'a'.repeat(64);
const digest = `sha256:${sha256}`;
const registry = 'vcr.vercel.com';
const fullRepository = 'team/project/next-go';
const claims = { owner_id: 'team_test', project_id: 'prj_test' };
const token = 'test-oidc-token';

function arg(args: string[], flag: string): string {
  const value = args.find(item => item.startsWith(`-${flag}=`));
  if (!value) throw new Error(`Missing creator flag: ${flag}`);
  return value.slice(flag.length + 2);
}

async function writeCreatorPushOutput(args: string[], command: string) {
  const configDir = join(arg(args, 'layers'), 'config');
  await mkdir(configDir, { recursive: true });
  await writeFile(
    join(configDir, 'metadata.toml'),
    `[[processes]]\ntype = "web"\ncommand = [${JSON.stringify(command)}]\ndirect = true\n`
  );
  await writeFile(arg(args, 'report'), `[image]\ndigest = "${digest}"\n`);
  return { stdout: '', stderr: '' };
}

describe('platform and build user checks', () => {
  it('accepts linux/x64 and rejects other platforms', () => {
    expect(() => assertLinuxX64('linux', 'x64')).not.toThrow();
    expect(() => assertLinuxX64('darwin', 'arm64')).toThrow(
      'Executable image builds require Linux x64 (current platform: darwin/arm64).'
    );
    expect(() => assertLinuxX64('linux', 'arm64')).toThrow(
      'Executable image builds require Linux x64 (current platform: linux/arm64).'
    );
    expect(() => assertLinuxX64('win32', 'x64')).toThrow(
      'Executable image builds require Linux x64 (current platform: win32/x64).'
    );
  });

  it('uses the current uid/gid when non-root', async () => {
    await expect(
      resolveNativeBuildUser({ getuid: () => 1001, getgid: () => 1001 })
    ).resolves.toEqual({ uid: 1001, gid: 1001, switchUser: false });
  });

  it('rejects a non-root user running in the root group', async () => {
    await expect(
      resolveNativeBuildUser({ getuid: () => 1001, getgid: () => 0 })
    ).rejects.toThrow('cannot run with the root group');
  });

  it('switches to nobody when running as root', async () => {
    await expect(
      resolveNativeBuildUser({
        getuid: () => 0,
        getgid: () => 0,
        readPasswd: async () =>
          'root:x:0:0:root:/root:/bin/bash\nnobody:x:65534:65534:nobody:/nonexistent:/usr/sbin/nologin\n',
      })
    ).resolves.toEqual({ uid: 65534, gid: 65534, switchUser: true });
  });

  it('rejects root when /etc/passwd has no valid nobody entry', async () => {
    await expect(
      resolveNativeBuildUser({
        getuid: () => 0,
        getgid: () => 0,
        readPasswd: async () => 'root:x:0:0:root:/root:/bin/bash\n',
      })
    ).rejects.toThrow('requires a non-root nobody account');
  });

  it.each([
    '/tmp',
    '/tmp/build',
    '/opt/vercel',
    '/opt/vercel/build',
  ])('rejects a staging parent resolving under Hive mount %s', async parent => {
    await expect(resolveStagingParent(async () => parent)).rejects.toThrow(
      'Hive mounts over that path at runtime'
    );
  });
});

describe('ExecutableImageBuilder', () => {
  let fixtureDir: string;
  let stagingParent: string;
  let executablePath: string;
  let fetchDistribution: ReturnType<typeof vi.fn>;
  let resolveRegistryTarget: ReturnType<typeof vi.fn>;
  let ensureRepository: ReturnType<typeof vi.fn>;
  let runCommand: ReturnType<typeof vi.fn>;
  let registryServer: Server | undefined;

  function makeDeps(
    overrides: Partial<ExecutableImageBuilderDeps> = {}
  ): ExecutableImageBuilderDeps {
    return {
      platform: 'linux',
      arch: 'x64',
      registry,
      resolveBuildUser: async () => ({
        uid: 1234,
        gid: 1234,
        switchUser: false,
      }),
      resolveStagingParent: async () => stagingParent,
      fetchDistribution: fetchDistribution as unknown as NonNullable<
        ExecutableImageBuilderDeps['fetchDistribution']
      >,
      resolveRegistryTarget: resolveRegistryTarget as unknown as NonNullable<
        ExecutableImageBuilderDeps['resolveRegistryTarget']
      >,
      ensureRepository: ensureRepository as unknown as NonNullable<
        ExecutableImageBuilderDeps['ensureRepository']
      >,
      runCommand: runCommand as unknown as NonNullable<
        ExecutableImageBuilderDeps['runCommand']
      >,
      ...overrides,
    };
  }

  async function startFixtureRunImageServer() {
    const layer = gzipSync(new TextEncoder().encode('run-static-layer'));
    const layerDigest = sha256Digest(layer);
    const config = Buffer.from(
      JSON.stringify({
        os: 'linux',
        architecture: 'amd64',
        config: { Env: ['PATH=/usr/bin:/bin'] },
        rootfs: { type: 'layers', diff_ids: [layerDigest] },
      })
    );
    const configDigest = sha256Digest(config);
    const manifest = Buffer.from(
      JSON.stringify({
        schemaVersion: 2,
        mediaType: OCI_MANIFEST_MEDIA_TYPE,
        config: {
          mediaType: OCI_CONFIG_MEDIA_TYPE,
          digest: configDigest,
          size: config.length,
        },
        layers: [
          {
            mediaType: 'application/vnd.oci.image.layer.v1.tar+zstd',
            digest: layerDigest,
            size: layer.length,
          },
        ],
      })
    );
    const manifestDigest = sha256Digest(manifest);
    const blobs = new Map<string, Buffer>([
      [configDigest, config],
      [layerDigest, layer],
    ]);
    let manifestRequests = 0;

    registryServer = createServer((req, res) => {
      if (
        req.url ===
        `/v2/vercel/buildpacks/run-static/manifests/${manifestDigest}`
      ) {
        manifestRequests += 1;
        res.writeHead(200, { 'content-type': OCI_MANIFEST_MEDIA_TYPE });
        res.end(manifest);
        return;
      }
      const prefix = '/v2/vercel/buildpacks/run-static/blobs/';
      const blob = req.url?.startsWith(prefix)
        ? blobs.get(req.url.slice(prefix.length))
        : undefined;
      if (blob) {
        res.writeHead(200).end(blob);
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>(resolve =>
      registryServer!.listen(0, '127.0.0.1', resolve)
    );
    const { port } = registryServer.address() as AddressInfo;
    return {
      baseUrl: `http://127.0.0.1:${port}`,
      runImage: `${registry}/vercel/buildpacks/run-static@${manifestDigest}`,
      getManifestRequests: () => manifestRequests,
    };
  }

  beforeEach(async () => {
    vi.stubEnv('VERCEL_TOKEN', 'host-secret-must-not-leak');
    fixtureDir = await mkdtemp(join(tmpdir(), 'vercel-exec-image-test-'));
    stagingParent = join(fixtureDir, 'var-tmp');
    await mkdir(stagingParent, { recursive: true });
    executablePath = join(fixtureDir, 'user-server');
    await writeFile(executablePath, 'fixture binary');
    await writeFile(join(fixtureDir, 'executable'), 'proxy-not-copied');

    fetchDistribution = vi.fn().mockResolvedValue(undefined);
    resolveRegistryTarget = vi.fn().mockResolvedValue({
      token,
      claims,
      username: 'team_test',
      fullRepository,
      imageRef: `${registry}/${fullRepository}:build`,
    });
    ensureRepository = vi.fn().mockResolvedValue(undefined);
    runCommand = vi.fn();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (registryServer) {
      await new Promise<void>((resolve, reject) =>
        registryServer!.close(err => (err ? reject(err) : resolve()))
      );
      registryServer = undefined;
    }
    await rm(fixtureDir, { recursive: true, force: true });
  });

  describe('push mode', () => {
    it.each([
      {},
      { [CONTAINER_OCI_LAYOUT_ENV]: '' },
      { [CONTAINER_OCI_LAYOUT_ENV]: '0' },
      { [CONTAINER_OCI_LAYOUT_ENV]: 'true' },
    ])('selects push mode when layout env is %j', async env => {
      runCommand.mockImplementationOnce(async (_cmd, args) =>
        writeCreatorPushOutput(args, join(arg(args, 'app'), 'user-server'))
      );

      const builder = await ExecutableImageBuilder.create(
        { repository: 'next-go', env },
        makeDeps()
      );
      try {
        const result = await builder.build({
          executablePath,
          layoutDir: join(fixtureDir, 'unused'),
        });
        expect(result).toEqual({
          kind: 'registry',
          reference: `${registry}/${fullRepository}@${digest}`,
        });
      } finally {
        await builder.close();
      }
      expect(ensureRepository).toHaveBeenCalledTimes(1);
    });

    it('fetches once in create() and pushes unique tags across multiple routes', async () => {
      const seenTags: string[] = [];
      const seenSharedCnbDirs = new Set<string>();
      const seenRunRoots: string[] = [];

      runCommand.mockImplementation(async (command, args, options) => {
        const workPath = arg(args, 'app');
        const runRoot = dirname(workPath);
        const executable = join(workPath, 'user-server');
        seenRunRoots.push(runRoot);
        seenSharedCnbDirs.add(dirname(arg(args, 'buildpacks')));

        expect(dirname(runRoot)).toBe(stagingParent);
        expect(command).toBe(
          join(dirname(arg(args, 'buildpacks')), 'lifecycle', 'creator')
        );
        expect(arg(args, 'layers')).toBe(join(runRoot, 'layers'));
        expect(arg(args, 'run-image')).toBe(BUILDPACK_IMAGES.runStatic);
        expect(arg(args, 'uid')).toBe('1234');
        expect(arg(args, 'gid')).toBe('1234');
        expect(args).toContain('-skip-restore');
        expect(args).not.toContain('-layout');
        expect(args).not.toContain('-daemon');
        const outRef = args.at(-1)!;
        expect(outRef).toMatch(
          new RegExp(`^${registry}/${fullRepository}:build-[0-9a-f-]+$`)
        );
        seenTags.push(outRef.split(':').at(-1)!);

        expect(await readdir(workPath)).toEqual(['user-server']);
        expect(await readFile(executable, 'utf8')).toBe('fixture binary');
        if (process.platform !== 'win32') {
          expect((await stat(workPath)).mode & 0o777).toBe(0o700);
          expect((await stat(arg(args, 'layers'))).mode & 0o777).toBe(0o700);
          expect((await stat(executable)).mode & 0o777).toBe(0o755);
        }

        expect(options?.cwd).toBe(workPath);
        expect(options?.env).not.toHaveProperty('VERCEL_TOKEN');
        expect(options?.env).not.toHaveProperty('CNB_EXPERIMENTAL_MODE');
        expect(options?.env?.CNB_PLATFORM_API).toBe('0.15');
        expect(options?.env?.CNB_REGISTRY_AUTH_KEYCHAIN_SKIP_AMAZON).toBe(
          'true'
        );
        expect(options?.env?.CNB_REGISTRY_AUTH_KEYCHAIN_SKIP_AZURE).toBe(
          'true'
        );
        expect(JSON.parse(options?.env?.CNB_REGISTRY_AUTH ?? '{}')).toEqual({
          [registry]: `Basic ${Buffer.from(`team_test:${token}`).toString('base64')}`,
        });

        return writeCreatorPushOutput(args, executable);
      });

      const builder = await ExecutableImageBuilder.create(
        { repository: 'next-go', env: {} },
        makeDeps()
      );
      try {
        const first = await builder.build({
          executablePath,
          layoutDir: join(fixtureDir, 'unused-1'),
        });
        const second = await builder.build({
          executablePath,
          layoutDir: join(fixtureDir, 'unused-2'),
        });

        expect(first).toEqual({
          kind: 'registry',
          reference: `${registry}/${fullRepository}@${digest}`,
        });
        expect(second).toEqual({
          kind: 'registry',
          reference: `${registry}/${fullRepository}@${digest}`,
        });
      } finally {
        await builder.close();
      }

      expect(fetchDistribution).toHaveBeenCalledTimes(1);
      expect(fetchDistribution).toHaveBeenCalledWith(
        PREBUILT_STATIC_GROUP,
        expect.stringMatching(/[\\/]cnb$/)
      );
      expect(ensureRepository).toHaveBeenCalledTimes(1);
      expect(ensureRepository).toHaveBeenCalledWith(
        'next-go',
        token,
        claims,
        undefined
      );
      expect(runCommand).toHaveBeenCalledTimes(2);
      expect(seenSharedCnbDirs.size).toBe(1);
      expect(new Set(seenTags).size).toBe(2);

      for (const dir of seenRunRoots) {
        await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
      }
      expect(await readdir(stagingParent)).toEqual([]);
    });

    it('cleans up shared staging root if create() fails', async () => {
      fetchDistribution.mockRejectedValueOnce(new Error('network down'));
      await expect(
        ExecutableImageBuilder.create(
          { repository: 'next-go', env: {} },
          makeDeps()
        )
      ).rejects.toThrow('network down');
      expect(await readdir(stagingParent)).toEqual([]);
    });

    it('rejects empty or non-regular executables before running creator', async () => {
      const emptyFile = join(fixtureDir, 'empty');
      await writeFile(emptyFile, '');
      const builder = await ExecutableImageBuilder.create(
        { repository: 'next-go', env: {} },
        makeDeps()
      );
      try {
        await expect(
          builder.build({
            executablePath: emptyFile,
            layoutDir: join(fixtureDir, 'unused'),
          })
        ).rejects.toThrow('nonempty regular file');
        expect(runCommand).not.toHaveBeenCalled();
      } finally {
        await builder.close();
      }
    });

    it('cleans up per-run staging and preserves exitCode when creator fails', async () => {
      runCommand.mockRejectedValueOnce(
        Object.assign(new Error('creator failed'), { exitCode: 62 })
      );
      const builder = await ExecutableImageBuilder.create(
        { repository: 'next-go', env: {} },
        makeDeps()
      );
      try {
        await expect(
          builder.build({
            executablePath,
            layoutDir: join(fixtureDir, 'unused'),
          })
        ).rejects.toMatchObject({
          exitCode: 62,
          message: expect.stringContaining('export phase failed'),
        });
      } finally {
        await builder.close();
      }
      expect(await readdir(stagingParent)).toEqual([]);
    });

    it('fails if report.toml has no digest', async () => {
      runCommand.mockImplementationOnce(async (_cmd, args) => {
        const workPath = arg(args, 'app');
        const configDir = join(arg(args, 'layers'), 'config');
        await mkdir(configDir, { recursive: true });
        await writeFile(
          join(configDir, 'metadata.toml'),
          `[[processes]]\ntype = "web"\ncommand = [${JSON.stringify(join(workPath, 'user-server'))}]\ndirect = true\n`
        );
        await writeFile(arg(args, 'report'), '[image]\ntags = ["a"]\n');
        return { stdout: '', stderr: '' };
      });

      const builder = await ExecutableImageBuilder.create(
        { repository: 'next-go', env: {} },
        makeDeps()
      );
      try {
        await expect(
          builder.build({
            executablePath,
            layoutDir: join(fixtureDir, 'unused'),
          })
        ).rejects.toThrow('did not report an image digest');
      } finally {
        await builder.close();
      }
    });

    it('rejects build() after close()', async () => {
      const builder = await ExecutableImageBuilder.create(
        { repository: 'next-go', env: {} },
        makeDeps()
      );
      await builder.close();
      await builder.close();
      await expect(
        builder.build({
          executablePath,
          layoutDir: join(fixtureDir, 'unused'),
        })
      ).rejects.toThrow('already been closed');
    });
  });

  describe('layout mode', () => {
    it('pulls run-static once, runs creator with -layout and no registry auth, verifies, and moves each layout', async () => {
      const server = await startFixtureRunImageServer();
      const exportedDigests: string[] = [];

      runCommand.mockImplementation(async (_cmd, args, options) => {
        const workPath = arg(args, 'app');
        const layers = arg(args, 'layers');
        const layoutDir = arg(args, 'layout-dir');
        const outRef = args.at(-1)!;

        expect(args).toContain('-layout');
        expect(args).toContain('-skip-restore');
        expect(arg(args, 'run-image')).toBe(server.runImage);
        expect(options?.env?.CNB_EXPERIMENTAL_MODE).toBe('quiet');
        expect(options?.env?.CNB_PLATFORM_API).toBe('0.15');
        expect(options?.env).not.toHaveProperty('CNB_REGISTRY_AUTH');
        expect(options?.env).not.toHaveProperty('DOCKER_CONFIG');
        expect(options?.env).not.toHaveProperty('VERCEL_TOKEN');

        // Confirm run-static is already staged inside layoutDir at the path
        // lifecycle's layout handler reads from.
        const pulledRunStaticDir = layoutRefPath(layoutDir, server.runImage);
        await expect(verifyOciLayout(pulledRunStaticDir)).resolves.toBeTruthy();

        const configDir = join(layers, 'config');
        await mkdir(configDir, { recursive: true });
        await writeFile(
          join(configDir, 'metadata.toml'),
          `[[processes]]\ntype = "web"\ncommand = [${JSON.stringify(join(workPath, 'user-server'))}]\ndirect = true\n`
        );
        await writeFile(
          arg(args, 'report'),
          `[image]\ntags = [${JSON.stringify(outRef)}]\n`
        );

        const outDir = layoutRefPath(layoutDir, outRef);
        exportedDigests.push(writeValidLayout(outDir).manifestDigest);
        return { stdout: '', stderr: '' };
      });

      const builder = await ExecutableImageBuilder.create(
        {
          repository: 'next-go',
          env: { [CONTAINER_OCI_LAYOUT_ENV]: '1' },
        },
        makeDeps({
          registryBaseUrl: server.baseUrl,
          runImage: server.runImage,
        })
      );

      const layout1 = join(fixtureDir, 'route-a.func', 'image');
      const layout2 = join(fixtureDir, 'route-b.func', 'image');
      try {
        const first = await builder.build({
          executablePath,
          layoutDir: layout1,
        });
        const second = await builder.build({
          executablePath,
          layoutDir: layout2,
        });

        expect(first).toEqual({
          kind: 'oci-layout',
          directory: layout1,
          manifestDigest: exportedDigests[0],
        });
        expect(second).toEqual({
          kind: 'oci-layout',
          directory: layout2,
          manifestDigest: exportedDigests[1],
        });
      } finally {
        await builder.close();
      }

      expect(server.getManifestRequests()).toBe(1);
      expect(fetchDistribution).toHaveBeenCalledTimes(1);
      expect(ensureRepository).not.toHaveBeenCalled();
      await expect(verifyOciLayout(layout1)).resolves.toEqual({
        manifestDigest: exportedDigests[0],
      });
      await expect(verifyOciLayout(layout2)).resolves.toEqual({
        manifestDigest: exportedDigests[1],
      });
      expect(await readdir(stagingParent)).toEqual([]);
    });

    it('pulls the run image from its own registry when the build pushes to another', async () => {
      const server = await startFixtureRunImageServer();

      // `registry` stands in for a `VERCEL_VCR_REGISTRY` override: the build
      // pushes there, while the run image stays on vcr.vercel.com.
      const builder = await ExecutableImageBuilder.create(
        {
          repository: 'next-go',
          env: { [CONTAINER_OCI_LAYOUT_ENV]: '1' },
        },
        makeDeps({
          registry: 'staging.vcr.vercel.com',
          registryBaseUrl: server.baseUrl,
          runImage: server.runImage,
        })
      );
      await builder.close();

      expect(server.getManifestRequests()).toBe(1);
    });

    it('fails and does not create layoutDir if creator exits 0 with a missing layer blob', async () => {
      const server = await startFixtureRunImageServer();

      runCommand.mockImplementationOnce(async (_cmd, args) => {
        const workPath = arg(args, 'app');
        const configDir = join(arg(args, 'layers'), 'config');
        await mkdir(configDir, { recursive: true });
        await writeFile(
          join(configDir, 'metadata.toml'),
          `[[processes]]\ntype = "web"\ncommand = [${JSON.stringify(join(workPath, 'user-server'))}]\ndirect = true\n`
        );
        const outDir = layoutRefPath(arg(args, 'layout-dir'), args.at(-1)!);
        const { layerDigests } = writeValidLayout(outDir);
        await rm(blobPath(outDir, layerDigests[0]));
        return { stdout: '', stderr: '' };
      });

      const builder = await ExecutableImageBuilder.create(
        {
          repository: 'next-go',
          env: { [CONTAINER_OCI_LAYOUT_ENV]: '1' },
        },
        makeDeps({
          registryBaseUrl: server.baseUrl,
          runImage: server.runImage,
        })
      );
      const layoutDir = join(fixtureDir, 'broken.func', 'image');
      try {
        await expect(
          builder.build({ executablePath, layoutDir })
        ).rejects.toThrow('missing layer[0] blob');
        await expect(stat(layoutDir)).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        await builder.close();
      }
      expect(await readdir(stagingParent)).toEqual([]);
    });
  });
});
