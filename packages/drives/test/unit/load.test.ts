import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { esbuild } from '../../../../utils/build.mjs';

const execFileAsync = promisify(execFile);
const packageDirectory = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../..'
);

// Undici 8 requires Node.js >=22.19.0 and fails to load on Node.js 20.
const isNode20 = process.versions.node.startsWith('20.');

describe.skipIf(isNode20)(
  'package loading with --no-experimental-require-module',
  () => {
    let outputDirectory: string;

    beforeAll(async () => {
      outputDirectory = await mkdtemp(join(packageDirectory, '.load-test-'));
      await esbuild({ outdir: outputDirectory }, packageDirectory);
    }, 30_000);

    afterAll(async () => {
      if (outputDirectory) {
        await rm(outputDirectory, { recursive: true, force: true });
      }
    });

    it('loads via CommonJS require()', async () => {
      const indexPath = JSON.stringify(join(outputDirectory, 'index.js'));
      const driveFsPath = JSON.stringify(join(outputDirectory, 'drive-fs.js'));
      const script = [
        `const mod = require(${indexPath});`,
        `const fsMod = require(${driveFsPath});`,
        "const ser = Symbol.for('workflow-serialize');",
        "const deser = Symbol.for('workflow-deserialize');",
        'console.log(JSON.stringify({',
        '  exports: Object.keys(mod).sort(),',
        '  hasDriveSerde: typeof mod.Drive[ser] === "function" && typeof mod.Drive[deser] === "function",',
        '  hasSnapshotSerde: typeof mod.DriveSnapshot[ser] === "function" && typeof mod.DriveSnapshot[deser] === "function",',
        '  hasDriveFsSerde: typeof fsMod.DriveFs[ser] === "function" && typeof fsMod.DriveFs[deser] === "function",',
        '}));',
      ].join('\n');

      const { stdout } = await execFileAsync(
        process.execPath,
        ['--no-experimental-require-module', '-e', script],
        { cwd: packageDirectory }
      );

      expect(JSON.parse(stdout)).toStrictEqual({
        exports: ['APIError', 'Drive', 'DriveSnapshot'],
        hasDriveSerde: true,
        hasSnapshotSerde: true,
        hasDriveFsSerde: true,
      });
    });

    it('loads via ESM import', async () => {
      const indexUrl = JSON.stringify(
        pathToFileURL(join(outputDirectory, 'index.js')).href
      );
      const driveFsUrl = JSON.stringify(
        pathToFileURL(join(outputDirectory, 'drive-fs.js')).href
      );
      const script = [
        `import * as mod from ${indexUrl};`,
        `import * as fsMod from ${driveFsUrl};`,
        "const ser = Symbol.for('workflow-serialize');",
        "const deser = Symbol.for('workflow-deserialize');",
        'console.log(JSON.stringify({',
        '  exports: Object.keys(mod).filter(k => k !== "default" && k !== "module.exports").sort(),',
        '  hasDriveSerde: typeof mod.Drive[ser] === "function" && typeof mod.Drive[deser] === "function",',
        '  hasSnapshotSerde: typeof mod.DriveSnapshot[ser] === "function" && typeof mod.DriveSnapshot[deser] === "function",',
        '  hasDriveFsSerde: typeof fsMod.DriveFs[ser] === "function" && typeof fsMod.DriveFs[deser] === "function",',
        '}));',
      ].join('\n');

      const { stdout } = await execFileAsync(
        process.execPath,
        [
          '--no-experimental-require-module',
          '--input-type=module',
          '-e',
          script,
        ],
        { cwd: packageDirectory }
      );

      expect(JSON.parse(stdout)).toStrictEqual({
        exports: ['APIError', 'Drive', 'DriveSnapshot'],
        hasDriveSerde: true,
        hasSnapshotSerde: true,
        hasDriveFsSerde: true,
      });
    });
  }
);
