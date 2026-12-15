import { join, resolve } from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { createGunzip } from 'zlib';
import fs from 'fs-extra';
import tar from 'tar-fs';
import { describe, expect, it } from 'vitest';
import { buildFileTree, prepareFiles } from '../src/utils';
import { createTgzFiles } from '../src/utils/archive';
import { hashes } from '../src/utils/hashes';
import { collectDeploymentFiles } from '../src/collect-deployment-files';

const sensitivePaths = [
  '.git/config',
  '.gitmodules',
  '.hg/hgrc',
  '.svn/entries',
  'CVS/Root',
  'nested/.git/config',
  'node_modules/example/.git/config',
  '.next/server/.git/config',
  '.GIT/config',
];
const safePaths = [
  'safe-handler.js',
  '.env',
  '.env.example',
  '.env.local',
  '.env.production.local',
  'nested/.env.development.local',
  '.next/server/.env.local',
  'node_modules/example/index.js',
  '.next/server/chunks/foo.js',
  '.yarn/cache/foo.zip',
  '.pnp.cjs',
  '.venv/lib/python.py',
  'venv/lib/python.py',
  '__pycache__/foo.pyc',
  'target/release/app',
];

async function removeEmptyTmpRoot(tmpRoot: string) {
  try {
    await fs.rmdir(tmpRoot);
  } catch (error) {
    if (
      !['ENOTEMPTY', 'ENOENT'].includes(
        (error as NodeJS.ErrnoException).code || ''
      )
    ) {
      throw error;
    }
  }
}

describe('prebuilt VCS source-upload defaults', () => {
  it.each([
    undefined,
    '.vercelignore',
    '.nowignore',
  ])('rejects VCS references and preserves env/dependency manifests and archives with ignore file %s', async ignoreFile => {
    const tmpRoot = resolve(__dirname, '../../../tmp');
    await fs.ensureDir(tmpRoot);
    const cwd = await fs.mkdtemp(join(tmpRoot, 'prebuilt-sensitive-'));
    const extracted = `${cwd}-extracted`;
    const outputDir = join(cwd, '.vercel/output');
    const configPath = join(
      outputDir,
      'functions/example.func/.vc-config.json'
    );
    try {
      for (const path of [...sensitivePaths, ...safePaths]) {
        await fs.outputFile(join(cwd, path), `fake fixture: ${path}\n`);
      }
      if (ignoreFile) {
        await fs.outputFile(
          join(cwd, ignoreFile),
          [
            ...sensitivePaths,
            ...sensitivePaths.map(path => `!${path}`),
            'node_modules',
            '.next',
            '.yarn/cache',
            '.pnp*',
            '.venv',
            'venv',
            '__pycache__',
            '/target',
          ].join('\n')
        );
      }
      const config = {
        runtime: 'nodejs22.x',
        handler: 'index.js',
        filePathMap: Object.fromEntries(safePaths.map(path => [path, path])),
      };
      const options = {
        isDirectory: true,
        prebuilt: true,
        vercelOutputDir: outputDir,
      };
      for (const path of [
        ...sensitivePaths,
        './nested/../.git/config',
        'nested/../nested/.git/config',
      ]) {
        await fs.outputJson(configPath, {
          ...config,
          filePathMap: { ...config.filePathMap, vcs: path },
        });
        const original = await fs.readFile(configPath, 'utf8');
        await expect(
          buildFileTree(cwd, options, () => {})
        ).rejects.toMatchObject({
          code: 'PREBUILT_FILEPATHMAP_VCS',
          message:
            'Prebuilt functions reference version-control files that cannot be uploaded. Exclude version-control files from tracing and rebuild the prebuilt output.',
        });
        for (const archive of [undefined, 'tgz'] as const) {
          await expect(
            collectDeploymentFiles(cwd, { ...options, archive }, () => {})
          ).rejects.toMatchObject({ code: 'PREBUILT_FILEPATHMAP_VCS' });
        }
        expect(await fs.readFile(configPath, 'utf8')).toBe(original);
      }
      // Rebuilt output has only valid references, including Next-style env files.
      await fs.outputJson(configPath, {
        ...config,
        filePathMap: { ...config.filePathMap, escaped: '../outside.txt' },
      });

      const { fileList } = await buildFileTree(
        cwd,
        { isDirectory: true, prebuilt: true, vercelOutputDir: outputDir },
        () => {}
      );
      const expected = [configPath, ...safePaths.map(path => join(cwd, path))];
      expect(fileList.sort()).toEqual(expected.sort());

      const files = await hashes(fileList);
      const manifest = prepareFiles(files, { isDirectory: true, path: cwd });
      expect(manifest.map(file => file.file).sort()).toEqual(
        [
          '.vercel/output/functions/example.func/.vc-config.json',
          ...safePaths,
        ].sort()
      );
      for (const file of files.values()) {
        for (const path of sensitivePaths) {
          expect(file.data?.toString()).not.toContain(`fake fixture: ${path}`);
        }
      }

      const archive = await createTgzFiles(cwd, fileList);
      await fs.ensureDir(extracted);
      await pipeline(
        Readable.from([...archive.values()].map(file => file.data!)),
        createGunzip(),
        tar.extract(extracted)
      );
      for (const path of sensitivePaths) {
        expect(await fs.pathExists(join(extracted, path))).toBe(false);
      }
      for (const path of safePaths) {
        expect(await fs.readFile(join(extracted, path), 'utf8')).toBe(
          `fake fixture: ${path}\n`
        );
      }
    } finally {
      await fs.remove(cwd);
      await fs.remove(extracted);
      await removeEmptyTmpRoot(tmpRoot);
    }
  });
});

describe('prebuilt Vercel CLI state files', () => {
  const stateFiles = [
    '.vercel/anonymous.json',
    '.vercel/project.json',
    '.vercel/repo.json',
    '.vercel/.env.production.local',
    'apps/web/.vercel/project.json',
    './.vercel/anonymous.json',
    'nested/../.vercel/anonymous.json',
    '.VERCEL/anonymous.json',
  ];
  const allowedFiles = [
    'safe-handler.js',
    '.env.local',
    '.vercel/python/.venv/lib/python3.12/site-packages/pkg/x.py',
    '.vercel/python/pycache/x.pyc',
  ];

  async function withFixture(
    fn: (cwd: string) => Promise<void>,
    ignoreFile?: string
  ) {
    const tmpRoot = resolve(__dirname, '../../../tmp');
    await fs.ensureDir(tmpRoot);
    const cwd = await fs.mkdtemp(join(tmpRoot, 'prebuilt-state-'));
    try {
      for (const path of stateFiles) {
        await fs.outputFile(join(cwd, path), 'fake state secret\n');
      }
      for (const path of allowedFiles) {
        await fs.outputFile(join(cwd, path), `fake fixture: ${path}\n`);
      }
      if (ignoreFile) {
        // User negations cannot re-include CLI state.
        await fs.outputFile(
          join(cwd, ignoreFile),
          ['!.vercel', '!.vercel/*', '!**/.vercel/project.json'].join('\n')
        );
      }
      await fn(cwd);
    } finally {
      await fs.remove(cwd);
      await removeEmptyTmpRoot(tmpRoot);
    }
  }

  async function writeConfig(outputDir: string, filePathMap: object) {
    const configPath = join(
      outputDir,
      'functions/example.func/.vc-config.json'
    );
    await fs.outputJson(configPath, {
      runtime: 'nodejs22.x',
      handler: 'index.js',
      filePathMap,
    });
    return configPath;
  }

  it.each([
    undefined,
    '.vercelignore',
  ])('excludes state files directly inside .vercel and keeps builder work dirs and .env files with ignore file %s', async ignoreFile => {
    await withFixture(async cwd => {
      const outputDir = join(cwd, '.vercel/output');
      const configPath = await writeConfig(
        outputDir,
        Object.fromEntries(
          [...stateFiles, ...allowedFiles].map((path, i) => [`f${i}`, path])
        )
      );
      const options = {
        isDirectory: true,
        prebuilt: true,
        vercelOutputDir: outputDir,
      };
      const expected = [
        configPath,
        ...allowedFiles.map(path => join(cwd, path)),
      ].sort();

      // On case-sensitive file systems `.VERCEL/` is a separate directory the
      // prebuilt walk lists as an (empty) entry; compare uploaded files only.
      const filesOnly = (list: string[]) =>
        list.filter(path => fs.statSync(path).isFile()).sort();

      const { fileList, warning } = await buildFileTree(cwd, options, () => {});
      expect(filesOnly(fileList)).toEqual(expected);
      expect(warning).toBeUndefined();

      for (const archive of [undefined, 'tgz'] as const) {
        const result = await collectDeploymentFiles(
          cwd,
          { ...options, archive },
          () => {}
        );
        expect(filesOnly(result.fileList)).toEqual(expected);
        expect(result.warning).toBeUndefined();
        if (!archive) {
          for (const file of result.filesMap.values()) {
            // Directory entries carry no data.
            expect(file.data?.toString() ?? '').not.toContain(
              'fake state secret'
            );
          }
        }
      }
    }, ignoreFile);
  });

  it('derives the output dir exception from vercelOutputDir', async () => {
    await withFixture(async cwd => {
      // A custom output dir named `.vercel` holds files whose parent is
      // `.vercel`; they are build output, not CLI state.
      const outputDir = join(cwd, 'dist/.vercel');
      const outputFile = join(outputDir, 'config.json');
      await fs.outputJson(outputFile, { version: 3 });
      const configPath = await writeConfig(outputDir, {
        'safe-handler.js': 'safe-handler.js',
        output: 'dist/.vercel/config.json',
        state: '.vercel/project.json',
      });
      const { fileList } = await buildFileTree(
        cwd,
        { isDirectory: true, prebuilt: true, vercelOutputDir: outputDir },
        () => {}
      );
      // Refs already found by the walk may repeat; hashing dedupes them.
      expect([...new Set(fileList)].sort()).toEqual(
        [configPath, outputFile, join(cwd, 'safe-handler.js')].sort()
      );
    });
  });
});
