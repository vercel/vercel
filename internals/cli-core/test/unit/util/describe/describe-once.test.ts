import { beforeEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import fs from 'fs-extra';
import { readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { Lambda } from '@vercel/build-utils';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { prepareContinuation } from '../../../../src/util/describe/prepare-continuation';
import { prepareFunctions } from '../../../../src/util/describe/prepare-functions';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: vi.fn(actual.readFile),
    readdir: vi.fn(actual.readdir),
    writeFile: vi.fn(actual.writeFile),
  };
});

const FUNCTION_COUNT = 40;

const functionConfig = (i: number) => ({
  runtime: 'nodejs22.x',
  handler: 'index.js',
  launcherType: 'Nodejs',
  shouldAddHelpers: true,
  filePathMap: {
    'package.json': `packages/app-${i % 3}/package.json`,
    'lib/shared.js': 'lib/shared.js',
    'node_modules/dep/package.json': 'node_modules/dep/package.json',
  },
});

/** A repository with 40 functions that map files outside the build output. */
async function writeBuild(root: string) {
  const outputDir = join(root, '.vercel/output');
  await fs.outputJSON(join(outputDir, 'config.json'), { version: 3 });
  await fs.outputFile(join(outputDir, 'static/index.html'), 'static');
  await fs.outputJSON(join(root, 'package.json'), { name: 'root' });
  await fs.outputFile(join(root, 'lib/shared.js'), 'shared');
  await fs.outputJSON(join(root, 'node_modules/dep/package.json'), {
    name: 'dep',
  });
  for (let i = 0; i < 3; i++) {
    await fs.outputJSON(join(root, `packages/app-${i}/package.json`), {
      name: `app-${i}`,
    });
  }
  const directories: string[] = [];
  for (let i = 0; i < FUNCTION_COUNT; i++) {
    const directory = `functions/route-${i}.func`;
    directories.push(directory);
    await fs.outputJSON(
      join(outputDir, directory, '.vc-config.json'),
      functionConfig(i)
    );
    await fs.outputFile(join(outputDir, directory, 'index.js'), `// ${i}`);
  }
  // A function alias, and a directory link above a function.
  await fs.symlink('route-0.func', join(outputDir, 'functions/alias.func'));
  await fs.outputJSON(
    join(outputDir, 'functions/real/nested.func/.vc-config.json'),
    functionConfig(1)
  );
  await fs.outputFile(
    join(outputDir, 'functions/real/nested.func/index.js'),
    '// nested'
  );
  await fs.symlink('real', join(outputDir, 'functions/linked'));
  directories.push(
    'functions/alias.func',
    'functions/real/nested.func',
    'functions/linked/nested.func'
  );
  return { outputDir, directories };
}

/** Every file and link below `dir`, with its content or its link target. */
async function snapshot(dir: string, prefix = ''): Promise<string[]> {
  const entries: string[] = [];
  for (const name of (await fs.readdir(dir)).sort()) {
    const path = join(dir, name);
    const stats = await fs.lstat(path);
    if (stats.isSymbolicLink()) {
      entries.push(`${prefix}${name} -> ${await fs.readlink(path)}`);
    } else if (stats.isDirectory()) {
      entries.push(...(await snapshot(path, `${prefix}${name}/`)));
    } else {
      entries.push(`${prefix}${name} = ${await fs.readFile(path, 'utf8')}`);
    }
  }
  return entries;
}

const configReads = () =>
  vi
    .mocked(readFile)
    .mock.calls.map(([path]) => String(path))
    .filter(path => path.endsWith('.vc-config.json'));

describe.skipIf(process.platform === 'win32')('describe steps', () => {
  beforeEach(() => {
    vi.mocked(readFile).mockClear();
    vi.mocked(readdir).mockClear();
  });

  it('reads each function config two times and walks the output one time', async () => {
    const root = setupTmpDir();
    const { outputDir, directories } = await writeBuild(root);
    const tree = { directory: root, outputDir, repoRootPath: root };

    const { validation } = await prepareFunctions(tree);
    await prepareContinuation({
      ...tree,
      destination: join(root, 'continuation'),
      functions: directories.map(directory => ({ directory })),
      manifest: {},
      validation,
    });

    // The validation reads each config file one time: 40 routes and the
    // nested function. The function reader reads each function directory that
    // is not an alias one time: the same 41, and the nested function again
    // through the directory link. The Hive check, the continuation and the
    // config rewrite read nothing.
    expect(configReads()).toHaveLength(FUNCTION_COUNT + 1 + FUNCTION_COUNT + 2);
    // Only the validation lists the output directory.
    const output = await realpath(outputDir);
    expect(
      vi.mocked(readdir).mock.calls.filter(([path]) => path === output)
    ).toHaveLength(1);
  });

  it('writes the same continuation with and without the validation of the function step', async () => {
    const root = setupTmpDir();
    const { outputDir, directories } = await writeBuild(root);
    const tree = { directory: root, outputDir, repoRootPath: root };
    const functions = directories.map(directory => ({ directory }));
    const manifest = { route: { digest: 'abc' } };

    const { validation } = await prepareFunctions(tree);
    const shared = join(root, 'with-validation');
    await prepareContinuation({
      ...tree,
      destination: shared,
      functions,
      manifest,
      validation,
    });
    const alone = join(root, 'without-validation');
    await prepareContinuation({
      ...tree,
      destination: alone,
      functions,
      manifest,
    });

    expect(await snapshot(shared)).toEqual(await snapshot(alone));

    // Each config keeps its key order, loses its file map and gets the
    // architecture, in the copy of the alias target and of the linked directory.
    const { filePathMap, ...config } = functionConfig(1);
    const rewritten = JSON.stringify({
      ...config,
      architecture: new Lambda({ ...config, files: {} }).architecture,
    });
    expect(filePathMap).toBeDefined();
    for (const directory of [
      'functions/route-1.func',
      'functions/real/nested.func',
      'functions/linked/nested.func',
    ]) {
      expect(
        await fs.readFile(join(shared, directory, '.vc-config.json'), 'utf8')
      ).toBe(rewritten);
    }
    expect(
      (await fs.lstat(join(shared, 'functions/alias.func'))).isSymbolicLink()
    ).toBe(true);
    expect(
      await fs.readJSON(join(shared, 'functions/alias.func/.vc-config.json'))
    ).not.toHaveProperty('filePathMap');
    for (const directory of directories) {
      expect(await fs.pathExists(join(shared, directory, 'index.js'))).toBe(
        false
      );
    }

    // Project manifests first, then the mapped manifests in function order.
    const security = join(shared, directories[0], '__byoc_security__');
    const names = [];
    for (let i = 0; await fs.pathExists(join(security, String(i))); i++) {
      names.push(
        (await fs.readJSON(join(security, String(i), 'package.json'))).name
      );
    }
    expect(names).toEqual(['root', 'dep', 'app-0', 'app-1', 'app-2']);
  });

  it('validates the tree again when the validation is for another tree', async () => {
    const safe = setupTmpDir();
    const { validation } = await prepareFunctions({
      directory: safe,
      outputDir: (await writeBuild(safe)).outputDir,
      repoRootPath: safe,
    });
    // The other tree has the same function directories, and one function maps
    // a version control file. Only a validation of this tree sees it.
    const unsafe = setupTmpDir();
    const { outputDir, directories } = await writeBuild(unsafe);
    await fs.outputFile(join(unsafe, '.git/config'), '');
    await fs.outputJSON(
      join(outputDir, 'functions/route-3.func/.vc-config.json'),
      { ...functionConfig(3), filePathMap: { 'x.js': '.git/config' } }
    );

    await expect(
      prepareContinuation({
        directory: unsafe,
        outputDir,
        repoRootPath: unsafe,
        destination: join(unsafe, 'continuation'),
        functions: directories.map(directory => ({ directory })),
        manifest: {},
        validation,
      })
    ).rejects.toMatchObject({ reason: 'invalid_build_output' });
    // The validation of this tree rejects it before the copy starts.
    expect(await fs.pathExists(join(unsafe, 'continuation'))).toBe(false);
  });

  it('rejects a link out of the output that appears after the validation', async () => {
    const root = setupTmpDir();
    const { outputDir, directories } = await writeBuild(root);
    const tree = { directory: root, outputDir, repoRootPath: root };
    const { validation } = await prepareFunctions(tree);
    await fs.outputFile(join(root, 'secret.txt'), 'secret');
    await fs.symlink(
      join(root, 'secret.txt'),
      join(outputDir, 'static/leak.txt')
    );

    await expect(
      prepareContinuation({
        ...tree,
        destination: join(root, 'continuation'),
        functions: directories.map(directory => ({ directory })),
        manifest: {},
        validation,
      })
    ).rejects.toMatchObject({ reason: 'invalid_build_output' });
    expect(
      await fs.pathExists(join(root, 'continuation/static/leak.txt'))
    ).toBe(false);
  });

  it('rejects an output directory that becomes a link to another tree after the validation', async () => {
    const root = setupTmpDir();
    const { outputDir, directories } = await writeBuild(root);
    const tree = { directory: root, outputDir, repoRootPath: root };
    const { validation } = await prepareFunctions(tree);
    // A complete copy of the output outside the repository, with one more file.
    const other = join(setupTmpDir(), 'other-output');
    await fs.copy(outputDir, other);
    await fs.outputFile(join(other, 'static/secret.txt'), 'secret');
    await fs.remove(outputDir);
    await fs.symlink(other, outputDir);
    const destination = join(root, 'continuation');

    await expect(
      prepareContinuation({
        ...tree,
        destination,
        functions: directories.map(directory => ({ directory })),
        manifest: {},
        validation,
      })
    ).rejects.toMatchObject({ reason: 'invalid_build_output' });
    expect(await fs.pathExists(join(destination, 'static/secret.txt'))).toBe(
      false
    );
  });

  it('rejects a mapped manifest that becomes a link out of the repository after the validation', async () => {
    const root = setupTmpDir();
    const { outputDir, directories } = await writeBuild(root);
    const tree = { directory: root, outputDir, repoRootPath: root };
    const { validation } = await prepareFunctions(tree);
    const outside = join(setupTmpDir(), 'secret.json');
    await fs.outputJSON(outside, { name: 'secret' });
    const manifest = join(root, 'packages/app-1/package.json');
    await fs.remove(manifest);
    await fs.symlink(outside, manifest);
    const destination = join(root, 'continuation');

    await expect(
      prepareContinuation({
        ...tree,
        destination,
        functions: directories.map(directory => ({ directory })),
        manifest: {},
        validation,
      })
    ).rejects.toMatchObject({ reason: 'invalid_build_output' });
    // The copy stopped at the changed manifest. No copy holds its content.
    const security = join(destination, directories[0], '__byoc_security__');
    for (const name of await fs.readdir(security)) {
      const copy = join(security, name, 'package.json');
      if (await fs.pathExists(copy)) {
        expect((await fs.readJSON(copy)).name).not.toBe('secret');
      }
    }
  });

  it('completes all config writes before it reports a failed write', async () => {
    const root = setupTmpDir();
    const { outputDir, directories } = await writeBuild(root);
    const tree = { directory: root, outputDir, repoRootPath: root };
    const { validation } = await prepareFunctions(tree);
    const destination = join(root, 'continuation');
    // The write of one config fails. A read-only file does not stop a write
    // by the root user, so the test does not use the file mode.
    const failed = 'functions/route-3.func';
    const failedPath = join(destination, failed, '.vc-config.json');
    const { writeFile: write } =
      await vi.importActual<typeof import('node:fs/promises')>(
        'node:fs/promises'
      );
    vi.mocked(writeFile).mockImplementation(
      async (...args: Parameters<typeof writeFile>) => {
        if (args[0] === failedPath) {
          throw Object.assign(new Error('write failed'), { code: 'EIO' });
        }
        return write(...args);
      }
    );

    try {
      await expect(
        prepareContinuation({
          ...tree,
          destination,
          functions: directories.map(directory => ({ directory })),
          manifest: {},
          validation,
        })
      ).rejects.toMatchObject({ code: 'EIO' });

      // No write is in progress or in the queue. Read without a wait, so that
      // a write that is not complete cannot complete before this check.
      const incomplete = directories.filter(
        directory =>
          directory !== failed &&
          'filePathMap' in
            JSON.parse(
              fs.readFileSync(
                join(destination, directory, '.vc-config.json'),
                'utf8'
              )
            )
      );
      expect(incomplete).toEqual([]);
    } finally {
      vi.mocked(writeFile).mockImplementation(write);
    }
  });

  it('gives out only a function config that is in the output', async () => {
    const root = setupTmpDir();
    const { outputDir } = await writeBuild(root);
    await fs.outputJSON(
      join(root, 'outside.func/.vc-config.json'),
      functionConfig(0)
    );
    const { validation } = await prepareFunctions({
      directory: root,
      outputDir,
      repoRootPath: root,
    });

    await expect(
      validation.functionConfig('../../outside.func')
    ).rejects.toMatchObject({ reason: 'invalid_build_output' });
    await expect(
      validation.functionConfig('functions/linked/nested.func')
    ).resolves.toMatchObject({ config: { handler: 'index.js' } });
  });
});
