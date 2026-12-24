import { existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  type Builder,
  ContainerImage,
  FileBlob,
  FileFsRef,
  type Files,
  Lambda,
} from '@vercel/build-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWriteBuildResult } from '../../src/write-build-result';

const layoutFiles = ['oci-layout', 'index.json', 'blobs/sha256/abc'];
const digest = `sha256:${'a'.repeat(64)}`;

describe('writeBuildResult() for an OCI layout container image', () => {
  let workPath: string;
  let outputDir: string;
  let layoutDir: string;
  let functionDir: string;

  beforeEach(async () => {
    workPath = await mkdtemp(join(tmpdir(), 'write-build-result-'));
    outputDir = join(workPath, '.vercel', 'output');
    layoutDir = join(workPath, 'layout');
    functionDir = join(outputDir, 'functions', 'container.func');
    for (const name of layoutFiles) {
      await mkdir(dirname(join(layoutDir, name)), { recursive: true });
      await writeFile(join(layoutDir, name), name);
    }
  });

  afterEach(async () => {
    await rm(workPath, { recursive: true, force: true });
  });

  function layoutFileRefs(): Files {
    return Object.fromEntries(
      layoutFiles.map(name => [
        name,
        new FileFsRef({ fsPath: join(layoutDir, name) }),
      ])
    );
  }

  function write(path: string, files: Files, outputPaths = ['container']) {
    const { writeBuildResult } = createWriteBuildResult({
      debug() {},
      error() {},
    });
    const image = new ContainerImage({
      files,
      handler: digest,
      runtime: 'container',
      image: { type: 'oci-layout', path },
    });
    return writeBuildResult({
      repoRootPath: workPath,
      outputDir,
      buildResult: {
        output: Object.fromEntries(outputPaths.map(p => [p, image])),
      },
      build: { use: '@vercel/container', src: 'Dockerfile.vercel' },
      builder: { version: 2, build: async () => ({ output: {} }) },
      builderPkg: { name: '@vercel/container' },
      vercelConfig: null,
      standalone: false,
      workPath,
    });
  }

  function expectLayoutUntouched() {
    for (const name of layoutFiles) {
      expect(existsSync(join(layoutDir, name))).toBe(true);
    }
    expect(existsSync(join(functionDir, '.vc-config.json'))).toBe(false);
  }

  it("moves the layout into the function's directory", async () => {
    await write('image', layoutFileRefs());

    expect(
      JSON.parse(await readFile(join(functionDir, '.vc-config.json'), 'utf8'))
    ).toEqual({
      handler: digest,
      runtime: 'container',
      image: { type: 'oci-layout', path: 'image' },
      environment: {},
    });
    for (const name of layoutFiles) {
      expect(await readFile(join(functionDir, 'image', name), 'utf8')).toBe(
        name
      );
      expect(existsSync(join(layoutDir, name))).toBe(false);
    }
  });

  it('links a second output path to a layout it shares with the first', async () => {
    await write('image', layoutFileRefs(), ['container', 'other']);

    const otherDir = join(outputDir, 'functions', 'other.func');
    expect((await lstat(otherDir)).isSymbolicLink()).toBe(true);
    expect(await readlink(otherDir)).toBe('container.func');
    for (const name of layoutFiles) {
      expect(await readFile(join(functionDir, 'image', name), 'utf8')).toBe(
        name
      );
    }
  });

  it.each([
    '',
    '.',
    '..',
    '../image',
    '/tmp/image',
  ])('rejects layout path %j without moving anything', async path => {
    await expect(write(path, layoutFileRefs())).rejects.toThrow(
      "must be a directory inside the function's directory"
    );
    expectLayoutUntouched();
  });

  it('rejects a layout file that is not on disk without moving anything', async () => {
    await expect(
      write('image', {
        ...layoutFileRefs(),
        'extra.json': new FileBlob({ data: '{}' }),
      })
    ).rejects.toThrow('Layout files must be FileFsRefs');
    expectLayoutUntouched();
  });
});

describe('writeBuildResult() for a v3 Python service with .vercel/routes.json', () => {
  let workPath: string;
  let outputDir: string;

  beforeEach(async () => {
    workPath = await mkdtemp(join(tmpdir(), 'write-build-result-'));
    outputDir = join(workPath, '.vercel', 'output');
    await mkdir(join(workPath, '.vercel'), { recursive: true });
    await writeFile(
      join(workPath, '.vercel', 'routes.json'),
      JSON.stringify({ routes: [{ source: '/' }, { source: '/users' }] })
    );
  });

  afterEach(async () => {
    await rm(workPath, { recursive: true, force: true });
  });

  function write(build: Builder) {
    const { writeBuildResult } = createWriteBuildResult({
      debug() {},
      error() {},
    });
    return writeBuildResult({
      repoRootPath: workPath,
      outputDir,
      buildResult: {
        output: new Lambda({
          files: { 'main.py': new FileBlob({ data: '' }) },
          handler: 'main.py',
          runtime: 'python3.12',
        }),
      },
      build,
      builder: { version: 3, build: async () => ({ output: {} as Lambda }) },
      builderPkg: { name: '@vercel/python' },
      vercelConfig: null,
      standalone: false,
      workPath,
      service: {
        schema: 'experimentalServicesV2',
        name: 'api',
        root: 'api',
        builder: { use: '@vercel/python', src: 'api/main.py' },
      },
    });
  }

  function functionExists(name: string) {
    return existsSync(join(outputDir, 'functions', `${name}.func`));
  }

  it("writes the app's function at each introspected route", async () => {
    await write({ use: '@vercel/python', src: 'api/main.py' });

    expect(functionExists('index')).toBe(true);
    expect(functionExists('users')).toBe(true);
  });

  it('writes a proxy only at its own path', async () => {
    await write({
      use: '@vercel/python',
      src: 'api/proxy.py',
      config: { zeroConfig: true, middleware: true },
    });

    expect(functionExists('proxy')).toBe(true);
    expect(functionExists('index')).toBe(false);
    expect(functionExists('users')).toBe(false);
  });
});
