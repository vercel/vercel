import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { FileBlob, FileFsRef, type Files } from '@vercel/build-utils';
import { Sema } from 'async-sema';
import fs from 'fs-extra';
import { afterEach, describe, expect, it } from 'vitest';
import { getNodeMiddleware } from '../../src/utils';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeFiles(
  root: string,
  entries: Record<string, string>
): Promise<void> {
  for (const [relPath, content] of Object.entries(entries)) {
    const fullPath = path.join(root, relPath);
    await fs.mkdirp(path.dirname(fullPath));
    await fs.writeFile(fullPath, content);
  }
}

async function materializeLambdaFiles(
  files: Files,
  targetDir: string
): Promise<void> {
  for (const [relPath, file] of Object.entries(files)) {
    const destPath = path.join(targetDir, relPath);
    await fs.mkdirp(path.dirname(destPath));
    if (file instanceof FileBlob) {
      await fs.writeFile(destPath, file.data);
    } else if (file instanceof FileFsRef) {
      await fs.copyFile(file.fsPath, destPath);
    } else {
      throw new Error(`Unexpected file entry type for ${relPath}`);
    }
  }
}

function defaultArgs(opts: {
  baseDir: string;
  entryPath: string;
  projectDir?: string;
  outputDirectory?: string;
}) {
  return {
    config: {},
    baseDir: opts.baseDir,
    entryPath: opts.entryPath,
    projectDir: opts.projectDir ?? opts.entryPath,
    outputDirectory: opts.outputDirectory ?? '.next',
    nextVersion: '16.0.0',
    nodeVersion: 'nodejs22.x',
    lstatSema: new Sema(10),
    lstatResults: {},
    pageExtensions: ['ts', 'tsx', 'js', 'jsx'],
    routesManifest: {
      version: 4,
      dynamicRoutes: [],
      pages404: false,
      redirects: [],
      rewrites: [],
      staticRoutes: [],
    },
    prerenderBypassToken: 'test-bypass-token',
    isCorrectMiddlewareOrder: true,
    functionsConfigManifest: {
      version: 1 as const,
      functions: {
        '/_middleware': {
          matchers: [{ regexp: '^/.*$', originalSource: '/:path*' }],
        },
      },
    },
    requiredServerFilesManifest: {
      files: [],
      ignore: [],
      config: {
        pageExtensions: ['ts', 'tsx', 'js', 'jsx'],
      },
    },
    instrumentationHookBuildTrace: undefined,
  };
}

const cjsMiddlewareSource = `const runtime = require('./chunks/runtime.js');
module.exports = async () => ({ response: runtime.ok() });
`;

const cjsChunkSource = `module.exports = { ok: () => 'ok' };
`;

describe('getNodeMiddleware', () => {
  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await fs.remove(dir);
      }
    }
  });

  it('includes <distDir>/package.json so CJS middleware loads when root package.json is ESM', async () => {
    const dir = await makeTempDir('next-node-middleware-esm-');
    await writeFiles(dir, {
      'package.json': JSON.stringify({ name: 'esm-app', type: 'module' }),
      '.next/package.json': JSON.stringify({ type: 'commonjs' }),
      '.next/server/middleware.js': cjsMiddlewareSource,
      '.next/server/chunks/runtime.js': cjsChunkSource,
      '.next/server/middleware.js.nft.json': JSON.stringify({
        version: 1,
        files: ['../../package.json', './chunks/runtime.js'],
      }),
    });

    const result = await getNodeMiddleware(
      defaultArgs({ baseDir: dir, entryPath: dir })
    );

    expect(result).not.toBeNull();
    const files = result!.lambdas._middleware.files!;
    const pkgKey = path.join('.next', 'package.json');
    expect(files[pkgKey]).toBeInstanceOf(FileFsRef);
    expect((files[pkgKey] as FileFsRef).fsPath).toBe(
      path.join(dir, '.next', 'package.json')
    );

    const lambdaDir = await makeTempDir('next-node-middleware-lambda-');
    await materializeLambdaFiles(files, lambdaDir);

    const output = execFileSync(
      process.execPath,
      [
        '-e',
        'const handler = require("./___next_launcher.cjs"); console.log(typeof handler);',
      ],
      { cwd: lambdaDir, encoding: 'utf8' }
    );
    expect(output.trim()).toBe('function');
  });

  it('includes <distDir>/package.json for a custom distDir', async () => {
    const dir = await makeTempDir('next-node-middleware-custom-dist-');
    await writeFiles(dir, {
      'package.json': JSON.stringify({ name: 'custom-dist', type: 'module' }),
      'build/.next/package.json': JSON.stringify({ type: 'commonjs' }),
      'build/.next/server/middleware.js': cjsMiddlewareSource,
      'build/.next/server/chunks/runtime.js': cjsChunkSource,
      'build/.next/server/middleware.js.nft.json': JSON.stringify({
        version: 1,
        files: ['../../../package.json', './chunks/runtime.js'],
      }),
    });

    const result = await getNodeMiddleware(
      defaultArgs({
        baseDir: dir,
        entryPath: dir,
        outputDirectory: 'build/.next',
      })
    );

    expect(result).not.toBeNull();
    const files = result!.lambdas._middleware.files!;
    const pkgKey = path.join('build', '.next', 'package.json');
    expect(files[pkgKey]).toBeInstanceOf(FileFsRef);
    expect((files[pkgKey] as FileFsRef).fsPath).toBe(
      path.join(dir, 'build', '.next', 'package.json')
    );
  });

  it('includes <distDir>/package.json at the relative path in a monorepo', async () => {
    const repoRoot = await makeTempDir('next-node-middleware-monorepo-');
    const appDir = path.join(repoRoot, 'apps', 'web');
    await writeFiles(repoRoot, {
      'package.json': JSON.stringify({ name: 'monorepo', type: 'module' }),
      'apps/web/package.json': JSON.stringify({
        name: 'web',
        type: 'module',
      }),
      'apps/web/.next/package.json': JSON.stringify({ type: 'commonjs' }),
      'apps/web/.next/server/middleware.js': cjsMiddlewareSource,
      'apps/web/.next/server/chunks/runtime.js': cjsChunkSource,
      'apps/web/.next/server/middleware.js.nft.json': JSON.stringify({
        version: 1,
        files: [
          '../../../../package.json',
          '../../package.json',
          './chunks/runtime.js',
        ],
      }),
    });

    const result = await getNodeMiddleware(
      defaultArgs({
        baseDir: repoRoot,
        entryPath: appDir,
        projectDir: appDir,
      })
    );

    expect(result).not.toBeNull();
    const files = result!.lambdas._middleware.files!;
    const pkgKey = path.join('apps', 'web', '.next', 'package.json');
    expect(files[pkgKey]).toBeInstanceOf(FileFsRef);
    expect((files[pkgKey] as FileFsRef).fsPath).toBe(
      path.join(appDir, '.next', 'package.json')
    );

    const lambdaDir = await makeTempDir('next-node-middleware-mono-lambda-');
    await materializeLambdaFiles(files, lambdaDir);

    const output = execFileSync(
      process.execPath,
      [
        '-e',
        'const handler = require("./apps/web/___next_launcher.cjs"); console.log(typeof handler);',
      ],
      { cwd: lambdaDir, encoding: 'utf8' }
    );
    expect(output.trim()).toBe('function');
  });

  it('succeeds without crashing when <distDir>/package.json does not exist', async () => {
    const dir = await makeTempDir('next-node-middleware-no-pkg-');
    await writeFiles(dir, {
      '.next/server/middleware.js': cjsMiddlewareSource,
      '.next/server/chunks/runtime.js': cjsChunkSource,
      '.next/server/middleware.js.nft.json': JSON.stringify({
        version: 1,
        files: ['./chunks/runtime.js'],
      }),
    });

    const result = await getNodeMiddleware(
      defaultArgs({ baseDir: dir, entryPath: dir })
    );

    expect(result).not.toBeNull();
    const files = result!.lambdas._middleware.files!;
    expect(files[path.join('.next', 'package.json')]).toBeUndefined();
    expect(files[path.join('.next', 'server', 'middleware.js')]).toBeInstanceOf(
      FileFsRef
    );
  });

  it('handles <distDir>/package.json already listed in middleware.js.nft.json', async () => {
    const dir = await makeTempDir('next-node-middleware-already-traced-');
    await writeFiles(dir, {
      '.next/package.json': JSON.stringify({ type: 'commonjs' }),
      '.next/server/middleware.js': cjsMiddlewareSource,
      '.next/server/chunks/runtime.js': cjsChunkSource,
      '.next/server/middleware.js.nft.json': JSON.stringify({
        version: 1,
        files: ['../package.json', './chunks/runtime.js'],
      }),
    });

    const result = await getNodeMiddleware(
      defaultArgs({ baseDir: dir, entryPath: dir })
    );

    expect(result).not.toBeNull();
    const files = result!.lambdas._middleware.files!;
    const pkgKey = path.join('.next', 'package.json');
    expect(files[pkgKey]).toBeInstanceOf(FileFsRef);
    expect((files[pkgKey] as FileFsRef).fsPath).toBe(
      path.join(dir, '.next', 'package.json')
    );
  });
});
