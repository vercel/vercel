import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BuildResultV2Typical, NodejsLambda } from '@vercel/build-utils';
import { build } from '../src/index';

const meta = { skipDownload: true };

async function writePlatformPackage(workDir: string) {
  const packageDir = join(workDir, 'node_modules/platform-pkg');
  await mkdir(join(packageDir, 'dist'), { recursive: true });
  await writeFile(
    join(packageDir, 'package.json'),
    JSON.stringify({
      name: 'platform-pkg',
      version: '1.0.0',
      type: 'module',
      main: './index.js',
      imports: {
        '#platform': {
          node: './dist/node.js',
          default: './dist/browser.js',
        },
      },
    })
  );
  await writeFile(
    join(packageDir, 'index.js'),
    "import platform from '#platform';\nexport default platform;\n"
  );
  await writeFile(join(packageDir, 'dist/node.js'), "export default 'node';\n");
  await writeFile(
    join(packageDir, 'dist/browser.js'),
    "export default 'browser';\n"
  );
}

async function writeMinimalHono(workDir: string) {
  const honoDir = join(workDir, 'node_modules/hono');
  await mkdir(honoDir, { recursive: true });
  await writeFile(
    join(honoDir, 'package.json'),
    JSON.stringify({
      name: 'hono',
      version: '4.10.0',
      type: 'module',
      main: 'index.js',
    })
  );
  await writeFile(
    join(honoDir, 'index.js'),
    'export class Hono { get() {} }\n'
  );
}

describe.skipIf(process.platform === 'win32')('Bun runtime tracing', () => {
  it('uses the node condition branch for Bun apps', async () => {
    const workDir = await realpath(
      await mkdtemp(join(tmpdir(), 'backends-bun-app-'))
    );
    try {
      await writeFile(
        join(workDir, 'package.json'),
        JSON.stringify({
          name: 'bun-app',
          version: '1.0.0',
          type: 'module',
          dependencies: { hono: '4.10.0', 'platform-pkg': '1.0.0' },
        })
      );
      await writeMinimalHono(workDir);
      await writePlatformPackage(workDir);
      await writeFile(
        join(workDir, 'index.js'),
        [
          "import { Hono } from 'hono';",
          "import platform from 'platform-pkg';",
          'const app = new Hono();',
          "app.get('/', c => c.text(platform));",
          'export default app;',
        ].join('\n')
      );

      const result = (await build({
        files: {},
        workPath: workDir,
        repoRootPath: workDir,
        entrypoint: 'index.js',
        meta,
        config: {
          zeroConfig: true,
          bunVersion: '1.x',
          projectSettings: { installCommand: '' },
        },
      })) as BuildResultV2Typical;

      const lambda = result.output.index as unknown as NodejsLambda;
      const files = Object.keys(lambda.files ?? {});
      expect(lambda.runtime).toBe('bun1.x');
      expect(files).toContain('node_modules/platform-pkg/dist/node.js');
      expect(files).not.toContain('node_modules/platform-pkg/dist/browser.js');
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }, 60000);

  it('uses the node condition branch for Bun schedules', async () => {
    const workDir = await realpath(
      await mkdtemp(join(tmpdir(), 'backends-bun-schedule-'))
    );
    try {
      await writeFile(
        join(workDir, 'package.json'),
        JSON.stringify({
          name: 'bun-jobs',
          version: '1.0.0',
          type: 'module',
          dependencies: { 'platform-pkg': '1.0.0' },
        })
      );
      await writePlatformPackage(workDir);
      await writeFile(
        join(workDir, 'cleanup.js'),
        [
          "import platform from 'platform-pkg';",
          "export const config = { schedule: '0 3 * * *' };",
          'export default async function () { return platform; }',
        ].join('\n')
      );

      const result = (await build({
        files: {},
        workPath: workDir,
        repoRootPath: workDir,
        entrypoint: 'cleanup.js',
        meta,
        config: {
          zeroConfig: true,
          bunVersion: '1.x',
          serviceName: 'jobs',
          schedulesEntrypoint: { files: ['cleanup.js'] },
          functions: {},
          projectSettings: { installCommand: '' },
        },
        service: { name: 'jobs', type: 'job', trigger: 'schedule' },
      })) as BuildResultV2Typical;

      const lambda = Object.values(result.output)[0] as NodejsLambda;
      const files = Object.keys(lambda.files ?? {});
      expect(lambda.runtime).toBe('bun1.x');
      expect(files).toContain('node_modules/platform-pkg/dist/node.js');
      expect(files).not.toContain('node_modules/platform-pkg/dist/browser.js');
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }, 60000);
});
