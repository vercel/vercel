import {
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  close,
  prepareGoFunction,
  version,
} from '../../src/go-runtime/packager';
import { buildGoRouteServer } from './go-adapter-fixture';

const { createBuilder, buildImage, closeBuilder } = vi.hoisted(() => ({
  createBuilder: vi.fn(),
  buildImage: vi.fn(),
  closeBuilder: vi.fn(),
}));
vi.mock('@vercel/container', () => ({
  ExecutableImageBuilder: { create: createBuilder },
}));

const imageRef = (marker = 'a') =>
  `vcr.vercel.com/team/project/next-go@sha256:${marker.repeat(64)}`;
const layoutDigest = `sha256:${'b'.repeat(64)}`;

// A complete Linux x86_64 ELF containing `exit(0)`, with one executable load
// segment. Optional dynamic metadata represents a static PIE or library import.
function linuxExecutable(options: { dynamicTag?: bigint; pie?: boolean } = {}) {
  const code = Buffer.from('b83c00000031ff0f05', 'hex');
  const programCount = options.dynamicTag === undefined ? 1 : 2;
  const codeOffset = 64 + programCount * 56;
  const buffer = Buffer.alloc(
    codeOffset + code.length + (programCount === 2 ? 32 : 0)
  );
  const base = options.pie ? BigInt(0) : BigInt(0x400000);
  buffer.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
  buffer.writeUInt16LE(options.pie ? 3 : 2, 16);
  buffer.writeUInt16LE(62, 18);
  buffer.writeUInt32LE(1, 20);
  buffer.writeBigUInt64LE(base + BigInt(codeOffset), 24);
  buffer.writeBigUInt64LE(BigInt(64), 32);
  buffer.writeUInt16LE(64, 52);
  buffer.writeUInt16LE(56, 54);
  buffer.writeUInt16LE(programCount, 56);
  buffer.writeUInt32LE(1, 64); // PT_LOAD
  buffer.writeUInt32LE(5, 68); // Read + execute.
  buffer.writeBigUInt64LE(base, 80);
  buffer.writeBigUInt64LE(BigInt(buffer.length), 96);
  buffer.writeBigUInt64LE(BigInt(buffer.length), 104);
  buffer.writeBigUInt64LE(BigInt(4096), 112);
  code.copy(buffer, codeOffset);
  if (options.dynamicTag !== undefined) {
    const dynamicOffset = codeOffset + code.length;
    buffer.writeUInt32LE(2, 120); // PT_DYNAMIC
    buffer.writeBigUInt64LE(BigInt(dynamicOffset), 128);
    buffer.writeBigUInt64LE(base + BigInt(dynamicOffset), 136);
    buffer.writeBigUInt64LE(BigInt(32), 152);
    buffer.writeBigUInt64LE(BigInt(32), 160);
    buffer.writeBigUInt64LE(options.dynamicTag, dynamicOffset);
    // Second dynamic entry is DT_NULL, terminating the table.
  }
  return buffer;
}

describe('Next.js Go function packager', () => {
  let directory: string;
  let userServerPath: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'next-go-packager-'));
    userServerPath = join(directory, 'route');
    closeBuilder.mockReset().mockResolvedValue(undefined);
    buildImage
      .mockReset()
      .mockResolvedValue({ kind: 'registry', reference: imageRef() });
    createBuilder
      .mockReset()
      .mockResolvedValue({ build: buildImage, close: closeBuilder });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await close();
    await rm(directory, { recursive: true, force: true });
  });

  it('uses protocol version 2', () => {
    expect(version).toBe(2);
  });

  describe('a real Go executable', () => {
    let work: string;
    let realServerPath: string;

    beforeAll(async () => {
      work = await mkdtemp(join(tmpdir(), 'next-go-packager-real-'));
      realServerPath = await buildGoRouteServer(work);
    });

    afterAll(async () => {
      if (work) await rm(work, { recursive: true, force: true });
    });

    it('packages a statically linked Go server as a registry image', async () => {
      await expect(
        prepareGoFunction({ userServerPath: realServerPath, type: 'route' })
      ).resolves.toEqual({ handler: imageRef() });
      expect(createBuilder).toHaveBeenCalledWith({
        repository: 'next-go',
        env: expect.objectContaining({ PATH: process.env.PATH }),
      });
      expect(buildImage).toHaveBeenCalledWith({
        executablePath: await realpath(realServerPath),
        layoutDir: expect.stringContaining('next-go-images-'),
      });
    });
  });

  it('builds one image per unique executable and one builder per build', async () => {
    const otherPath = join(directory, 'other-route');
    const samePath = join(directory, 'same-route');
    const elf = linuxExecutable();
    const otherElf = linuxExecutable();
    otherElf[otherElf.length - 1] = 1;
    await Promise.all([
      writeFile(userServerPath, elf),
      writeFile(samePath, elf),
      writeFile(otherPath, otherElf),
    ]);
    // Routes resolve concurrently, so either identical executable may build
    // the shared image; key the mock on the executable, not the call order.
    const resolvedOther = await realpath(otherPath);
    buildImage.mockImplementation(async ({ executablePath }) => ({
      kind: 'registry',
      reference: imageRef(executablePath === resolvedOther ? 'c' : 'a'),
    }));

    const results = await Promise.all(
      [userServerPath, otherPath, samePath].map(path =>
        prepareGoFunction({ userServerPath: path, type: 'route' })
      )
    );

    expect(results).toEqual([
      { handler: imageRef('a') },
      { handler: imageRef('c') },
      { handler: imageRef('a') },
    ]);
    expect(createBuilder).toHaveBeenCalledTimes(1);
    const built = buildImage.mock.calls.map(
      ([options]) => options.executablePath
    );
    expect(built).toHaveLength(2);
    expect(built).toContain(resolvedOther);
    expect([
      await realpath(userServerPath),
      await realpath(samePath),
    ]).toContain(built.find(path => path !== resolvedOther));
  });

  it('returns the manifest digest and staged layout when OCI layouts are enabled, and removes it on close', async () => {
    vi.stubEnv('VERCEL_CONTAINER_OCI_LAYOUT', '1');
    await writeFile(userServerPath, linuxExecutable());
    buildImage.mockImplementation(async ({ layoutDir }) => {
      await mkdir(join(layoutDir, 'blobs'), { recursive: true });
      return {
        kind: 'oci-layout',
        directory: layoutDir,
        manifestDigest: layoutDigest,
      };
    });

    const prepared = await prepareGoFunction({ userServerPath, type: 'route' });

    expect(createBuilder).toHaveBeenCalledWith({
      repository: 'next-go',
      env: expect.objectContaining({ VERCEL_CONTAINER_OCI_LAYOUT: '1' }),
    });
    expect(prepared).toEqual({
      handler: layoutDigest,
      image: { type: 'oci-layout', directory: expect.any(String) },
    });
    if (!prepared.image) throw new Error('expected a layout');
    const layoutDir = prepared.image.directory;
    expect(await readdir(layoutDir)).toEqual(['blobs']);
    await close();
    expect(closeBuilder).toHaveBeenCalledTimes(1);
    await expect(stat(layoutDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([
    'vcr.vercel.com/team/project/next-go:latest',
    `example.com/team/project/next-go@sha256:${'a'.repeat(64)}`,
  ])('rejects a registry image that is not digest-pinned on a Vercel registry (%s)', async reference => {
    await writeFile(userServerPath, linuxExecutable());
    buildImage.mockResolvedValue({ kind: 'registry', reference });
    await expect(
      prepareGoFunction({ userServerPath, type: 'route' })
    ).rejects.toThrow(
      'Expected a digest-pinned Vercel Container Registry image'
    );
  });

  it('rejects an image on a registry the platform cannot resolve', async () => {
    await writeFile(userServerPath, linuxExecutable());
    buildImage.mockResolvedValue({
      kind: 'registry',
      reference: `vcr.staging.vercel.com/team/project/next-go@sha256:${'a'.repeat(64)}`,
    });
    await expect(
      prepareGoFunction({ userServerPath, type: 'route' })
    ).rejects.toThrow(
      'Expected a digest-pinned Vercel Container Registry image'
    );
  });

  describe('middleware', () => {
    it('packages proxy.go as a container image', async () => {
      await writeFile(userServerPath, linuxExecutable());

      await expect(
        prepareGoFunction({ userServerPath, type: 'middleware' })
      ).resolves.toEqual({ handler: imageRef() });
      expect(buildImage).toHaveBeenCalledWith({
        executablePath: await realpath(userServerPath),
        layoutDir: expect.stringContaining('next-go-images-'),
      });
    });

    it('validates the middleware executable', async () => {
      await writeFile(userServerPath, 'package main');
      await expect(
        prepareGoFunction({ userServerPath, type: 'middleware' })
      ).rejects.toThrow('Invalid Go server executable');
    });

    it('reuses the image for identical route and middleware executables', async () => {
      const middlewarePath = join(directory, 'proxy');
      await Promise.all([
        writeFile(userServerPath, linuxExecutable()),
        writeFile(middlewarePath, linuxExecutable()),
      ]);
      const [route, middleware] = await Promise.all([
        prepareGoFunction({ userServerPath, type: 'route' }),
        prepareGoFunction({
          userServerPath: middlewarePath,
          type: 'middleware',
        }),
      ]);
      expect(route).toEqual({ handler: imageRef() });
      expect(middleware).toEqual(route);
      expect(buildImage).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    undefined,
    'edge',
  ])('rejects an unknown function type (%s)', async type => {
    await writeFile(userServerPath, linuxExecutable());
    await expect(
      prepareGoFunction({ userServerPath, type: type as never })
    ).rejects.toThrow('Unsupported Go function type');
    expect(createBuilder).not.toHaveBeenCalled();
  });

  it('rejects an OCI layout without a valid manifest digest', async () => {
    await writeFile(userServerPath, linuxExecutable());
    buildImage.mockImplementation(async ({ layoutDir }) => {
      await mkdir(layoutDir, { recursive: true });
      return {
        kind: 'oci-layout',
        directory: layoutDir,
        manifestDigest: 'sha256:not-valid',
      };
    });
    await expect(
      prepareGoFunction({ userServerPath, type: 'route' })
    ).rejects.toThrow('Expected a verified OCI image layout');
  });

  it('validates the executable before creating an image builder', async () => {
    await writeFile(userServerPath, 'package main');
    await expect(
      prepareGoFunction({ userServerPath, type: 'route' })
    ).rejects.toThrow('Invalid Go server executable');
    expect(createBuilder).not.toHaveBeenCalled();
  });

  it('removes staged layouts when closing the builder fails', async () => {
    await writeFile(userServerPath, linuxExecutable());
    buildImage.mockImplementation(async ({ layoutDir }) => {
      await mkdir(layoutDir, { recursive: true });
      return {
        kind: 'oci-layout',
        directory: layoutDir,
        manifestDigest: layoutDigest,
      };
    });
    const prepared = await prepareGoFunction({ userServerPath, type: 'route' });
    if (!prepared.image) throw new Error('expected a layout');
    const layoutDir = prepared.image.directory;
    closeBuilder.mockRejectedValue(new Error('busy'));
    await expect(close()).rejects.toThrow('busy');
    await expect(stat(layoutDir)).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('reports a builder that could not be created, and still closes', async () => {
    await writeFile(userServerPath, linuxExecutable());
    createBuilder.mockRejectedValue(
      new Error('Executable image builds require Linux x64')
    );
    await expect(
      prepareGoFunction({ userServerPath, type: 'route' })
    ).rejects.toThrow('require Linux x64');
    await expect(close()).resolves.toBeUndefined();
  });

  it('accepts a static PIE without library dependencies', async () => {
    await writeFile(
      userServerPath,
      linuxExecutable({ pie: true, dynamicTag: BigInt(0) })
    );
    await expect(
      prepareGoFunction({ userServerPath, type: 'route' })
    ).resolves.toEqual({
      handler: imageRef(),
    });
  });

  it('accepts producer output referenced by a symlink', async () => {
    const target = join(directory, 'actual-route');
    await writeFile(target, linuxExecutable());
    await symlink(target, userServerPath);
    await expect(
      prepareGoFunction({ userServerPath, type: 'route' })
    ).resolves.toEqual({
      handler: imageRef(),
    });
    // The native lifecycle rejects symlinks, so build from the target file.
    expect(buildImage).toHaveBeenCalledWith({
      executablePath: await realpath(target),
      layoutDir: expect.stringContaining('next-go-images-'),
    });
  });

  it.each([
    ['a source file', Buffer.from('package main\nfunc main() {}')],
    ['a truncated header', linuxExecutable().subarray(0, 63)],
    [
      'the wrong architecture',
      (() => {
        const elf = linuxExecutable();
        elf.writeUInt16LE(183, 18); // EM_AARCH64
        return elf;
      })(),
    ],
    [
      'a relocatable object',
      (() => {
        const elf = linuxExecutable();
        elf.writeUInt16LE(1, 16); // ET_REL
        return elf;
      })(),
    ],
    [
      'a big-endian executable',
      (() => {
        const elf = linuxExecutable();
        elf[5] = 2;
        return elf;
      })(),
    ],
    [
      'a foreign operating system ABI',
      (() => {
        const elf = linuxExecutable();
        elf[7] = 9; // ELFOSABI_FREEBSD
        return elf;
      })(),
    ],
    [
      'a truncated program table',
      (() => {
        const elf = linuxExecutable();
        elf.writeUInt16LE(10, 56);
        return elf;
      })(),
    ],
    [
      'an out-of-bounds program table',
      (() => {
        const elf = linuxExecutable();
        elf.writeBigUInt64LE(BigInt('0xffffffffffffffff'), 32);
        return elf;
      })(),
    ],
    [
      'a truncated load segment',
      (() => {
        const elf = linuxExecutable();
        elf.writeBigUInt64LE(BigInt(elf.length + 1), 96);
        return elf;
      })(),
    ],
    [
      'an entrypoint outside its load segment',
      (() => {
        const elf = linuxExecutable();
        elf.writeBigUInt64LE(BigInt(0), 24);
        return elf;
      })(),
    ],
  ])('rejects %s with an actionable target error', async (_name, data) => {
    await writeFile(userServerPath, data);
    await expect(
      prepareGoFunction({ userServerPath, type: 'route' })
    ).rejects.toThrow(
      'requires a statically linked Linux x86_64 executable (CGO_ENABLED=0)'
    );
  });

  it('rejects a dynamic ELF interpreter', async () => {
    const elf = linuxExecutable({ dynamicTag: BigInt(0) });
    elf.writeUInt32LE(3, 120); // PT_INTERP
    await writeFile(userServerPath, elf);
    await expect(
      prepareGoFunction({ userServerPath, type: 'route' })
    ).rejects.toThrow('dynamic ELF interpreters are unsupported');
  });

  it('rejects dynamic library dependencies even without an interpreter', async () => {
    await writeFile(
      userServerPath,
      linuxExecutable({ dynamicTag: BigInt(1) }) // DT_NEEDED
    );
    await expect(
      prepareGoFunction({ userServerPath, type: 'route' })
    ).rejects.toThrow('dynamic library dependencies are unsupported');
  });

  it('reports a missing producer binary', async () => {
    await expect(
      prepareGoFunction({ userServerPath, type: 'route' })
    ).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});
