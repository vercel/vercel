import { describe, expect, test } from 'vitest';
import type { NodejsLambda } from '@vercel/build-utils';
import { build } from '../../src';
import { normalizePath, prepareFilesystem } from './test-utils';

async function buildBunFunction(files: Record<string, string>) {
  const filesystem = await prepareFilesystem(
    files,
    'vercel-node-bun-conditions'
  );
  const result = await build({
    ...filesystem,
    entrypoint: 'api/index.js',
    considerBuildCommand: true,
    config: {
      bunVersion: '1.x',
      projectSettings: { installCommand: '' },
    },
    meta: { skipDownload: true },
  });
  const lambda = result.output as NodejsLambda;
  return {
    lambda,
    files: Object.keys(lambda.files ?? {}).map(normalizePath),
  };
}

describe('Bun runtime tracing', () => {
  test('uses the node condition branch for package imports', async () => {
    const { lambda, files } = await buildBunFunction({
      'package.json': JSON.stringify({
        name: 'bun-imports-condition',
        type: 'module',
        dependencies: { 'platform-pkg': '1.0.0' },
      }),
      'node_modules/platform-pkg/package.json': JSON.stringify({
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
      }),
      'node_modules/platform-pkg/index.js': `
        import platform from '#platform';
        export default platform;
      `,
      'node_modules/platform-pkg/dist/node.js': `export default 'node';`,
      'node_modules/platform-pkg/dist/browser.js': `export default 'browser';`,
      'api/index.js': `
        import platform from 'platform-pkg';
        export default function handler(req, res) {
          res.end(platform);
        }
      `,
    });

    expect(lambda.runtime).toBe('bun1.x');
    expect(files).toContain('node_modules/platform-pkg/dist/node.js');
    expect(files).not.toContain('node_modules/platform-pkg/dist/browser.js');
  });

  test('preserves the bun condition branch when both bun and node exist', async () => {
    const { files } = await buildBunFunction({
      'package.json': JSON.stringify({
        name: 'bun-exports-condition',
        type: 'module',
        dependencies: { 'platform-pkg': '1.0.0' },
      }),
      'node_modules/platform-pkg/package.json': JSON.stringify({
        name: 'platform-pkg',
        version: '1.0.0',
        type: 'module',
        exports: {
          '.': {
            bun: './dist/bun.js',
            node: './dist/node.js',
            default: './dist/browser.js',
          },
        },
      }),
      'node_modules/platform-pkg/dist/bun.js': `export default 'bun';`,
      'node_modules/platform-pkg/dist/node.js': `export default 'node';`,
      'node_modules/platform-pkg/dist/browser.js': `export default 'browser';`,
      'api/index.js': `
        import platform from 'platform-pkg';
        export default function handler(req, res) {
          res.end(platform);
        }
      `,
    });

    expect(files).toContain('node_modules/platform-pkg/dist/bun.js');
    expect(files).not.toContain('node_modules/platform-pkg/dist/node.js');
    expect(files).not.toContain('node_modules/platform-pkg/dist/browser.js');
  });
});
