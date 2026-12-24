import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import { join } from 'path';
import { tmpdir } from 'os';
import { mkdtemp, realpath } from 'fs/promises';
import build from '../../../../src/commands/build';
import { client } from '../../../mocks/client';

vi.setConfig({ testTimeout: 2 * 60 * 1000 });

describe('build from a pnpm workspace subdirectory', () => {
  let monorepoRoot: string;
  let originalResolveRootDirectory: string | undefined;
  let originalCwd: string;

  beforeEach(async () => {
    originalCwd = process.cwd();
    delete process.env.__VERCEL_BUILD_RUNNING;
    originalResolveRootDirectory = process.env.VERCEL_RESOLVE_ROOT_DIRECTORY;
    // The fix used to be opt-in behind this flag; it must work without it.
    delete process.env.VERCEL_RESOLVE_ROOT_DIRECTORY;

    monorepoRoot = await realpath(
      await mkdtemp(join(tmpdir(), 'vc-build-monorepo-subdirectory-'))
    );
    const appDir = join(monorepoRoot, 'apps', 'web');
    await fs.outputFile(
      join(monorepoRoot, 'pnpm-workspace.yaml'),
      'packages:\n  - apps/*\n'
    );
    await fs.outputJSON(join(monorepoRoot, 'package.json'), {
      name: 'monorepo-subdirectory',
      private: true,
    });
    await fs.outputJSON(join(appDir, 'package.json'), {
      name: 'web',
      private: true,
    });
    await fs.outputFile(
      join(appDir, 'api', 'hello.js'),
      "module.exports = (_req, res) => res.end('hello');\n"
    );
    // Per-directory link at the app, as created by running `vc link` there.
    await fs.outputJSON(join(appDir, '.vercel', 'project.json'), {
      orgId: '.',
      projectId: '.',
      settings: {
        framework: null,
        rootDirectory: null,
        installCommand: '',
      },
    });
  });

  afterEach(async () => {
    if (originalResolveRootDirectory === undefined) {
      delete process.env.VERCEL_RESOLVE_ROOT_DIRECTORY;
    } else {
      process.env.VERCEL_RESOLVE_ROOT_DIRECTORY = originalResolveRootDirectory;
    }
    // `client.cwd = appDir` chdirs into the temp dir; Windows refuses to
    // remove the process cwd (EBUSY), so leave it before cleaning up.
    client.cwd = originalCwd;
    await fs.remove(monorepoRoot);
  });

  // https://github.com/vercel/vercel/issues/8794
  it('re-anchors the build to the workspace root by default when run from an app subdirectory', async () => {
    const appDir = join(monorepoRoot, 'apps', 'web');
    const output = join(appDir, '.vercel', 'output');

    client.cwd = appDir;
    client.setArgv('build', '--yes');
    const exitCode = await build(client);
    expect(exitCode).toEqual(0);

    // Functions are traced from the workspace root, so handler paths (and
    // traced files) are relative to the monorepo root, not the app dir.
    const funcDir = join(output, 'functions', 'api', 'hello.func');
    const vcConfig = await fs.readJSON(join(funcDir, '.vc-config.json'));
    expect(vcConfig.handler).toEqual('apps/web/api/hello.js');
    expect(await fs.pathExists(join(funcDir, 'apps/web/api/hello.js'))).toBe(
      true
    );

    const buildsJson = await fs.readJSON(join(output, 'builds.json'));
    expect(buildsJson.builds).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          src: 'api/hello.js',
          use: expect.stringContaining('@vercel/node'),
        }),
      ])
    );
  });
});
